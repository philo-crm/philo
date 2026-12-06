import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { actorOf, type AuthEnv } from '../auth/middleware.ts'
import type { Db } from '../db/index.ts'
import type { ChangeFeed } from '../events/feed.ts'
import { readJsonBody } from '../json-body.ts'
import { assignUnmatched, discardUnmatched, listUnmatched, type QueueError } from './queue.ts'

/** The review queue — ADR-0019. Every route is open to any user (ADR-0012). */
export interface MessageQueueRoutesDeps {
  db: Db
  changes: ChangeFeed
}

const STATUS: Record<QueueError, ContentfulStatusCode> = {
  invalid_query: 400,
  invalid_lead: 400,
  message_not_found: 404,
  lead_not_found: 404,
}

function parseId(raw: string): number | undefined {
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) return undefined
  const id = Number(raw)
  return Number.isSafeInteger(id) ? id : undefined
}

export function createMessageQueueRoutes(deps: MessageQueueRoutesDeps): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>()

  routes.get('/unmatched', (c) => {
    const result = listUnmatched(deps.db, { limit: c.req.query('limit'), before: c.req.query('before') })
    return result.ok ? c.json(result.value) : c.json({ error: result.error }, STATUS[result.error])
  })

  routes.post('/:id/assign', async (c) => {
    const id = parseId(c.req.param('id'))
    if (id === undefined) return c.json({ error: 'message_not_found' }, 404)
    const body = await readJsonBody(c)
    if (body === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = assignUnmatched(deps.db, id, body['leadId'], actorOf(c))
    if (!result.ok) return c.json({ error: result.error }, STATUS[result.error])
    if (result.value.leadId !== null) deps.changes.publishLead(deps.db, 'lead.updated', result.value.leadId, actorOf(c))
    return c.json({ message: result.value })
  })

  routes.delete('/:id', (c) => {
    const id = parseId(c.req.param('id'))
    if (id === undefined || !discardUnmatched(deps.db, id)) return c.json({ error: 'message_not_found' }, 404)
    return c.body(null, 204)
  })

  return routes
}
