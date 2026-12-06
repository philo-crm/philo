import type { Context, Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { actorOf, type AuthEnv } from '../auth/middleware.ts'
import type { Db } from '../db/index.ts'
import { parseFunnelParam } from '../funnels/service.ts'
import { readJsonBody } from '../json-body.ts'
import { testConnection, type ConversionTuning } from './dispatch.ts'
import {
  createConnection,
  deleteConnection,
  findTarget,
  listConnections,
  updateConnection,
  type ConversionError,
} from './service.ts'

const CONVERSION_STATUS: Record<ConversionError, ContentfulStatusCode> = {
  funnel_not_found: 404,
  connection_not_found: 404,
  invalid_provider: 400,
  provider_exists: 409,
  invalid_config: 400,
  invalid_secret: 400,
  invalid_stage_events: 400,
  invalid_click_id_keys: 400,
  invalid_consent_key: 400,
  invalid_phone_country_code: 400,
  invalid_flag: 400,
  // Well-formed, but it cannot be on without credentials and a stage to report.
  incomplete: 422,
}

function parseId(raw: string | undefined): number | undefined {
  const id = parseFunnelParam(raw)
  return id === null ? undefined : id
}

function fail(c: Context, error: ConversionError) {
  return c.json({ error }, CONVERSION_STATUS[error])
}

/**
 * A funnel's conversion tracking connections — ADR-0015, under
 * `/funnels/{id}/conversions`. Reading the list is open to every user, without
 * credentials; everything else is configuration, left off USER_API_ROUTES in
 * app.ts so it needs an admin (ADR-0012).
 */
export function registerConversionRoutes(
  routes: Hono<AuthEnv>,
  deps: { db: Db; conversionTuning?: ConversionTuning | undefined },
): void {
  routes.get('/:id/conversions', (c) => {
    const funnelId = parseId(c.req.param('id'))
    if (funnelId === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = listConnections(deps.db, funnelId)
    return result.ok ? c.json({ connections: result.value }) : fail(c, result.error)
  })

  routes.post('/:id/conversions', async (c) => {
    const funnelId = parseId(c.req.param('id'))
    const body = await readJsonBody(c)
    if (funnelId === undefined || body === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = createConnection(deps.db, funnelId, body, actorOf(c))
    return result.ok ? c.json({ connection: result.value }, 201) : fail(c, result.error)
  })

  routes.patch('/:id/conversions/:connectionId', async (c) => {
    const funnelId = parseId(c.req.param('id'))
    const id = parseId(c.req.param('connectionId'))
    const body = await readJsonBody(c)
    if (funnelId === undefined || id === undefined || body === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = updateConnection(deps.db, funnelId, id, body)
    return result.ok ? c.json({ connection: result.value }) : fail(c, result.error)
  })

  /** Answers with the connections that remain. */
  routes.delete('/:id/conversions/:connectionId', (c) => {
    const funnelId = parseId(c.req.param('id'))
    const id = parseId(c.req.param('connectionId'))
    if (funnelId === undefined || id === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = deleteConnection(deps.db, funnelId, id)
    return result.ok ? c.json({ connections: result.value }) : fail(c, result.error)
  })

  /** One call to the platform now, answered with how it went — a refused one is still a 200. */
  routes.post('/:id/conversions/:connectionId/test', async (c) => {
    const funnelId = parseId(c.req.param('id'))
    const id = parseId(c.req.param('connectionId'))
    if (funnelId === undefined || id === undefined) return c.json({ error: 'invalid_request' }, 400)
    const target = findTarget(deps.db, funnelId, id)
    if (!target.ok) return fail(c, target.error)
    const outcome = await testConnection(deps.db, target.value, deps.conversionTuning)
    return c.json({ outcome: { at: new Date().toISOString(), status: outcome.status, ok: outcome.ok, error: outcome.error } })
  })
}
