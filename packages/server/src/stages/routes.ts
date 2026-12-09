import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { actorOf, type AuthEnv } from '../auth/middleware.ts'
import type { Db } from '../db/index.ts'
import type { ChangeFeed } from '../events/feed.ts'
import { parseFunnelParam, resolveFunnelId } from '../funnels/service.ts'
import { readJsonBody } from '../json-body.ts'
import { rulesNamingStage } from '../rules/service.ts'
import type { Result } from '../result.ts'
import {
  createStage,
  deleteStage,
  funnelOfStage,
  listStages,
  reorderStages,
  updateStage,
  type StageError,
  type StageRecord,
} from './service.ts'

export interface StageRoutesDeps {
  db: Db
  /** Told when a funnel's stages change, so an open board redraws — ADR-0010. */
  changes: ChangeFeed
}

/**
 * Service error codes to HTTP. A table rather than inline `if`s so a code added
 * to the service has exactly one place it can be forgotten, and TypeScript
 * points at it.
 */
const STAGE_STATUS: Record<StageError, ContentfulStatusCode> = {
  not_found: 404,
  invalid_name: 400,
  invalid_terminal: 400,
  invalid_ask_field: 400,
  invalid_order: 400,
  // The request was well-formed and the funnel's state is what refused it.
  stage_not_empty: 409,
  stage_in_use: 409,
  last_stage: 409,
  too_many_stages: 409,
  no_pipeline: 503,
  funnel_not_found: 404,
}

function fail(c: Context, error: StageError) {
  return c.json({ error }, STAGE_STATUS[error])
}

function parseId(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

export function createStageRoutes(deps: StageRoutesDeps): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>()

  function changed(c: Context<AuthEnv>, funnelId: number | undefined): void {
    if (funnelId !== undefined) deps.changes.publish('funnel.changed', funnelId, actorOf(c))
  }

  function respondStage(c: Context<AuthEnv>, result: Result<StageRecord, StageError>, funnelId: number | undefined) {
    if (!result.ok) return fail(c, result.error)
    changed(c, funnelId)
    return c.json({ stage: result.value })
  }

  function respondList(c: Context<AuthEnv>, result: Result<StageRecord[], StageError>, funnelId: number | undefined) {
    if (!result.ok) return fail(c, result.error)
    changed(c, funnelId)
    return c.json({ stages: result.value })
  }

  // `?funnel=<id>` scopes the collection routes — ADR-0009. Absent means the
  // default funnel, which is every route's behavior from before funnels.
  routes.get('/', (c) => {
    const funnel = parseFunnelParam(c.req.query('funnel'))
    if (funnel === null) return c.json({ error: 'invalid_request' }, 400)
    const result = listStages(deps.db, funnel)
    return result.ok ? c.json({ stages: result.value }) : fail(c, result.error)
  })

  routes.post('/', async (c) => {
    const funnel = parseFunnelParam(c.req.query('funnel'))
    if (funnel === null) return c.json({ error: 'invalid_request' }, 400)
    const body = await readJsonBody(c)
    if (body === undefined) return c.json({ error: 'invalid_request' }, 400)
    const result = createStage(deps.db, body, funnel)
    if (!result.ok) return fail(c, result.error)
    changed(c, resolveFunnelId(deps.db, funnel))
    return c.json({ stage: result.value }, 201)
  })

  /**
   * A named action rather than a PATCH on the collection, because it takes the
   * whole funnel at once — see reorderStages for why a partial order is refused.
   *
   * Nothing else answers POST under this router besides `/`, so it is not
   * competing with `/:id` for the path; keep it above them anyway, so adding a
   * `POST /:id/...` route later cannot quietly turn "reorder" into an id.
   */
  routes.post('/reorder', async (c) => {
    const funnel = parseFunnelParam(c.req.query('funnel'))
    if (funnel === null) return c.json({ error: 'invalid_request' }, 400)
    const body = await readJsonBody(c)
    if (body === undefined) return c.json({ error: 'invalid_request' }, 400)
    return respondList(c, reorderStages(deps.db, body['stageIds'], funnel), resolveFunnelId(deps.db, funnel))
  })

  routes.patch('/:id', async (c) => {
    const id = parseId(c.req.param('id'))
    if (id === undefined) return c.json({ error: 'invalid_request' }, 400)
    const body = await readJsonBody(c)
    if (body === undefined) return c.json({ error: 'invalid_request' }, 400)
    return respondStage(c, updateStage(deps.db, id, body), funnelOfStage(deps.db, id))
  })

  /**
   * Answers with the whole funnel rather than 204: a delete renumbers nothing
   * but does change what the board may show next, and one round trip is cheaper
   * than the refetch every caller would otherwise make.
   */
  routes.delete('/:id', (c) => {
    const id = parseId(c.req.param('id'))
    if (id === undefined) return c.json({ error: 'invalid_request' }, 400)
    // Read first: once it is gone, nothing says which funnel it was in.
    const funnelId = funnelOfStage(deps.db, id)
    const result = deleteStage(deps.db, id)
    // ADR-0014: the refusal names the rules, so the operator knows what to fix.
    if (!result.ok && result.error === 'stage_in_use') {
      return c.json({ error: 'stage_in_use', rules: rulesNamingStage(deps.db, id) }, 409)
    }
    return respondList(c, result, funnelId)
  })

  return routes
}
