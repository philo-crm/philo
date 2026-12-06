import type { Context } from 'hono'

/**
 * The declared body size, when the framing is Content-Length. With
 * Transfer-Encoding present that header does not describe the body, so it is
 * ignored, as `hono/body-limit` ignores it.
 */
export function declaredLength(c: Context): number | undefined {
  if (c.req.header('transfer-encoding') !== undefined) return undefined
  const raw = c.req.header('content-length')
  return raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : undefined
}

/**
 * The whole body, or undefined as soon as it passes `cap` — nothing past the
 * chunk that crossed it is read. Counted as it arrives rather than trusting
 * Content-Length. Bytes land in one growing buffer so a chunked body under the
 * cap cannot pin a separate heap object per chunk until the stream ends.
 */
export async function readCapped(body: ReadableStream<Uint8Array> | null, cap: number): Promise<Buffer | undefined> {
  if (body === null) return Buffer.alloc(0)
  const reader = body.getReader()
  let buf = Buffer.alloc(0)
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const next = size + value.byteLength
    if (next > cap) return undefined
    if (buf.byteLength < next) {
      const grown = Buffer.allocUnsafe(Math.min(cap, Math.max(next, buf.byteLength * 2 || next)))
      if (size > 0) buf.copy(grown, 0, 0, size)
      buf = grown
    }
    buf.set(value, size)
    size = next
  }
  return size === buf.byteLength ? buf : buf.subarray(0, size)
}

/**
 * For a refusal sent before the body is read. A socket's body is left alone:
 * `@hono/node-server` drains it once the answer is out, and cancelling it would
 * close the connection before the answer could be sent. Any other stream — an
 * in-process caller's — is cancelled, so whatever produces it stops.
 */
export function discardUnreadBody(c: Context): void {
  const env = c.env as { incoming?: unknown } | undefined
  if (env?.incoming !== undefined) return
  c.req.raw.body?.cancel().catch(() => {})
}
