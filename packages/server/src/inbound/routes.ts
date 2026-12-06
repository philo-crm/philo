import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { actorOf, type AuthEnv } from '../auth/middleware.ts'
import type { Db } from '../db/index.ts'
import type { ChangeFeed } from '../events/feed.ts'
import { readJsonBody } from '../json-body.ts'
import {
  approveDraft,
  discardDraft,
  listDrafts,
  sendMessage,
  updateDraft,
  type MessageDeps,
  type MessageError,
} from '../messages/service.ts'
import { assignUnmatched, discardUnmatched, listUnmatched, type QueueError } from './queue.ts'

/**
 * Mail waiting on a person — ADR-0019: the review queue of unmatched inbound
 * mail, and drafts held for approval. Every route is open to any user
 * (ADR-0012); approving takes the PWA's own credential.
 */
export interface MessageQueueRoutesDeps {
  db: Db
  changes: ChangeFeed
  messages: MessageDeps
}

const DRAFT_STATUS: Partial<Record<MessageError, ContentfulStatusCode>> = {
  invalid_query: 400,
  invalid_subject: 400,
  invalid_body: 400,
  message_not_found: 404,
  approval_needs_person: 403,
  spam: 422,
  not_configured: 409,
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

  routes.get('/drafts', (c) => {
    const result = listDrafts(deps.db, { limit: c.req.query('limit') })
    return result.ok ? c.json(result.value) : c.json({ error: result.error }, DRAFT_STATUS[result.error] ?? 400)
  })

  /** Edits a draft's subject or body. */
  routes.patch('/:id', async (c) => {
    const id = parseId(c.req.param('id'))
    if (id === undefined) return c.json({ error: 'message_not_found' }, 404)
    const body = await readJsonBody(c)
    if (body === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = updateDraft(deps.db, id, { subject: body['subject'], body: body['body'] })
    return result.ok
      ? c.json({ message: result.value })
      : c.json({ error: result.error }, DRAFT_STATUS[result.error] ?? 400)
  })

  /** A person's approval sends the draft. An API key or connector gets 403. */
  routes.post('/:id/approve', (c) => {
    const id = parseId(c.req.param('id'))
    if (id === undefined) return c.json({ error: 'message_not_found' }, 404)
    const result = approveDraft(deps.db, id, actorOf(c))
    if (!result.ok) return c.json({ error: result.error }, DRAFT_STATUS[result.error] ?? 400)
    void sendMessage(deps.messages, result.value.id)
    return c.json({ message: result.value })
  })

  /** Discards a draft, or a message waiting in the review queue. */
  routes.delete('/:id', (c) => {
    const id = parseId(c.req.param('id'))
    if (id === undefined || !(discardDraft(deps.db, id) || discardUnmatched(deps.db, id))) {
      return c.json({ error: 'message_not_found' }, 404)
    }
    return c.body(null, 204)
  })

  return routes
}
