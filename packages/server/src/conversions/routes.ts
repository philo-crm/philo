import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { actorOf, type AuthEnv } from '../auth/middleware.ts'
import type { Db } from '../db/index.ts'
import { parseFunnelParam } from '../funnels/service.ts'
import { readJsonBody } from '../json-body.ts'
import { sendContext, testConnection, type ConversionTuning } from './dispatch.ts'
import { finishGoogleSignIn, startGoogleSignIn, trimTrailingSlashes } from './google-signin.ts'
import {
  createConnection,
  deleteConnection,
  findTarget,
  listConnections,
  storedSecret,
  updateConnection,
  type ConversionError,
} from './service.ts'
import { addSuppressions, deleteSuppression, listSuppressions, type SuppressionError } from './suppressions.ts'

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
  invalid_contact_fields: 400,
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
 * Credentials Philo stopped keeping — cleared, replaced or deleted with the
 * connection — are handed back to the platform to forget, where it has a way
 * (Google's refresh tokens, ADR-0021). Best effort, after the answer.
 */
function revokeDropped(
  before: ReturnType<typeof storedSecret>,
  after: ReturnType<typeof storedSecret>,
  tuning: ConversionTuning | undefined,
): void {
  if (before === null || before.provider.revoke === undefined) return
  if (after !== null && JSON.stringify(after.secret) === JSON.stringify(before.secret)) return
  const parsed = before.provider.parseSecret(before.secret)
  if (!parsed.ok) return
  void before.provider.revoke(parsed.value, sendContext(tuning ?? {})).catch(() => undefined)
}

/**
 * A funnel's conversion tracking connections — ADR-0015, under
 * `/funnels/{id}/conversions`. Reading the list is open to every user, without
 * credentials; everything else is configuration, left off USER_API_ROUTES in
 * app.ts so it needs an admin (ADR-0012).
 */
export function registerConversionRoutes(
  routes: Hono<AuthEnv>,
  deps: { db: Db; publicBaseUrl: string; conversionTuning?: ConversionTuning | undefined },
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
    const before = storedSecret(deps.db, funnelId, id)
    const result = updateConnection(deps.db, funnelId, id, body)
    if (!result.ok) return fail(c, result.error)
    revokeDropped(before, storedSecret(deps.db, funnelId, id), deps.conversionTuning)
    return c.json({ connection: result.value })
  })

  /** Answers with the connections that remain. */
  routes.delete('/:id/conversions/:connectionId', (c) => {
    const funnelId = parseId(c.req.param('id'))
    const id = parseId(c.req.param('connectionId'))
    if (funnelId === undefined || id === undefined) return c.json({ error: 'invalid_request' }, 400)
    const before = storedSecret(deps.db, funnelId, id)
    const result = deleteConnection(deps.db, funnelId, id)
    if (!result.ok) return fail(c, result.error)
    revokeDropped(before, null, deps.conversionTuning)
    return c.json({ connections: result.value })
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

  /**
   * Google's consent page for a connection that signs in with the operator's
   * OAuth client — ADR-0021. The PWA sends the browser there; Google sends it
   * back to the callback, outside the API (google-signin.ts).
   */
  routes.post('/:id/conversions/:connectionId/google/authorize', (c) => {
    const funnelId = parseId(c.req.param('id'))
    const id = parseId(c.req.param('connectionId'))
    if (funnelId === undefined || id === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = startGoogleSignIn(deps.db, funnelId, id, deps.publicBaseUrl)
    return result.ok ? c.json(result.value) : fail(c, result.error)
  })
}

/**
 * Where Google sends the browser back after "Sign in with Google" — ADR-0021.
 * Reached without a Philo credential: it acts only on a state Philo issued to
 * an admin minutes ago, once, and answers with a redirect to the funnel's Ad
 * tracking screen carrying a result code, never a token.
 */
export function createGoogleCallbackRoutes(deps: {
  db: Db
  publicBaseUrl: string
  appUrl: string
  conversionTuning?: ConversionTuning | undefined
}): Hono {
  const routes = new Hono()
  routes.get('/callback', async (c) => {
    const { result } = await finishGoogleSignIn(
      deps.db,
      { state: c.req.query('state'), code: c.req.query('code'), error: c.req.query('error') },
      deps.publicBaseUrl,
      sendContext(deps.conversionTuning ?? {}),
    )
    c.header('Cache-Control', 'no-store')
    // The code was in this request's URL: the next page must not be told it.
    c.header('Referrer-Policy', 'no-referrer')
    return c.redirect(`${trimTrailingSlashes(deps.appUrl)}/funnel/tracking?google=${result}`, 303)
  })
  return routes
}

const SUPPRESSION_STATUS: Record<SuppressionError, ContentfulStatusCode> = {
  invalid_request: 400,
  invalid_email: 400,
  invalid_phone: 400,
  phone_needs_country_code: 400,
  invalid_phone_country_code: 400,
  lead_not_found: 404,
  nothing_to_suppress: 422,
  suppression_not_found: 404,
}

/**
 * The opt-out list — ADR-0023, under `/conversions/suppressions`. Adding is
 * open to every user (POST is on USER_API_ROUTES), since an entry only narrows
 * what leaves. Listing and removing are left to admins.
 */
export function createSuppressionRoutes(deps: { db: Db }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>()

  routes.get('/', (c) => c.json({ suppressions: listSuppressions(deps.db) }))

  /** Answers the entries that now cover what was given. */
  routes.post('/', async (c) => {
    const body = await readJsonBody(c)
    if (body === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = addSuppressions(deps.db, body, actorOf(c))
    return result.ok
      ? c.json({ suppressions: result.value }, 201)
      : c.json({ error: result.error }, SUPPRESSION_STATUS[result.error])
  })

  /** Answers with the entries that remain. */
  routes.delete('/:id', (c) => {
    const id = parseId(c.req.param('id'))
    if (id === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = deleteSuppression(deps.db, id)
    return result.ok
      ? c.json({ suppressions: result.value })
      : c.json({ error: result.error }, SUPPRESSION_STATUS[result.error])
  })

  return routes
}
