/**
 * What the service layer answers with. Errors are codes, not HTTP statuses:
 * REST and the future MCP surface (#15) call the same functions and map the
 * code to whatever their own protocol says, so a service that returned a 404
 * would have already made that choice for both of them.
 */
export type Result<T, E extends string> = { ok: true; value: T } | { ok: false; error: E; key?: string; rules?: number[] }

export function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

export function err<E extends string>(error: E): { ok: false; error: E } {
  return { ok: false, error }
}

/** A refusal about one named thing — a field key — so the caller can say which. */
export function errKey<E extends string>(error: E, key: string): { ok: false; error: E; key: string } {
  return { ok: false, error, key }
}

/** A refusal because rules name the thing — ADR-0014, ADR-0016 — so the caller can say which. */
export function errRules<E extends string>(error: E, rules: number[]): { ok: false; error: E; rules: number[] } {
  return { ok: false, error, rules }
}
