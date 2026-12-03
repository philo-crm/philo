import type { MiddlewareHandler } from 'hono'

const FRAME_ANCESTORS_NONE = "frame-ancestors 'none'"

/**
 * Keeps the built-in IdP's pages out of other sites' frames. They take a
 * password and turn one click into an authorization code, and a framed copy
 * still posts as this origin — so `csrf()` cannot tell it from the real thing,
 * and an overlay can hide which client the code goes to.
 *
 * Nothing frames these pages legitimately: the PWA signs in at the top level,
 * and its hidden extra-token frame is for an external IdP only.
 *
 * Every HTML response, whichever handler or middleware produced it, so it is
 * registered before anything else on the routes it guards. Safe to run twice,
 * as it does on `/oauth/link`, which sits under `/oauth`. The CSP is appended
 * rather than set: a second policy is enforced alongside any a handler sends,
 * and can only narrow it.
 */
export const refuseFraming: MiddlewareHandler = async (c, next) => {
  await next()
  if (!c.res.headers.get('Content-Type')?.toLowerCase().startsWith('text/html')) return
  const policy = c.res.headers.get('Content-Security-Policy')
  if (policy === null || !policy.includes(FRAME_ANCESTORS_NONE)) {
    c.res.headers.append('Content-Security-Policy', FRAME_ANCESTORS_NONE)
  }
  c.res.headers.set('X-Frame-Options', 'DENY')
}
