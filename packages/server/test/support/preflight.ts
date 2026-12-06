import net from 'node:net'

/**
 * Spaces inside `Access-Control-Request-Headers`. 15_000 keeps the whole
 * request under Node's default 16KiB header block (the listener these tests
 * use is `serve()` with no `maxHeaderSize`) and is long enough that a
 * quadratic comma-split cannot hide inside timer noise.
 */
export const PREFLIGHT_SPACES = 15_000

/**
 * A no-comma preflight may be this much slower than the same-length header
 * that contains one comma. The comma form is what a linear split costs; the
 * slack is a pause, not the quadratic gap.
 */
export const PREFLIGHT_SLACK_MS = 40

/**
 * Leading and trailing whitespace never reaches the app: the HTTP parser
 * drops it. Characters on both ends keep the run of spaces, and there is no
 * comma for a comma-split to land on.
 */
export function preflightHeaderValue(comma: boolean): string {
  if (!comma) return `x${' '.repeat(PREFLIGHT_SPACES)}y`
  const left = Math.floor(PREFLIGHT_SPACES / 2)
  return `x${' '.repeat(left)},${' '.repeat(PREFLIGHT_SPACES - left)}y`
}

export function preflightRequest(path: string, host: string, headerValue: string): string {
  return (
    `OPTIONS ${path} HTTP/1.1\r\n` +
    `Host: ${host}\r\n` +
    `Origin: https://attacker.example\r\n` +
    `Access-Control-Request-Method: POST\r\n` +
    `Access-Control-Request-Headers: ${headerValue}\r\n` +
    `Connection: close\r\n` +
    `\r\n`
  )
}

/** One raw preflight, the way a client that is not a browser would send it. */
export function sendPreflight(
  baseUrl: string,
  path: string,
  headerValue: string,
): Promise<{ status: string; ms: number }> {
  const url = new URL(baseUrl)
  const raw = preflightRequest(path, url.host, headerValue)
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const socket = net.connect({ host: url.hostname, port: Number(url.port) }, () => {
      socket.write(raw)
    })
    socket.setTimeout(5_000, () => {
      socket.destroy()
      reject(new Error(`preflight to ${path} timed out`))
    })
    const chunks: Buffer[] = []
    socket.on('data', (chunk) => {
      chunks.push(chunk)
    })
    socket.on('end', () => {
      const text = Buffer.concat(chunks).toString('latin1')
      resolve({ status: text.split('\r\n', 1)[0] ?? '', ms: performance.now() - started })
    })
    socket.on('error', reject)
  })
}
