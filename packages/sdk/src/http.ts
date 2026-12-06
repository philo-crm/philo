/**
 * The API answers every error as `{ error: "<code>" }`, so a caller only ever
 * looks at `status` and `code`. The human sentence is the caller's business,
 * because the same code reads differently on a login screen and on a lead.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  /** Sent by the throttled endpoints. */
  readonly retryAfterSeconds: number | undefined
  /**
   * A sentence from something the server was talking to, when the code alone
   * cannot say what went wrong — the SMTP test-send, or a template Handlebars
   * refused.
   */
  readonly detail: string | undefined
  /**
   * The response's `WWW-Authenticate` challenge, when it sent one — with an
   * external IdP, a 403 names the scope the token lacks (ADR-0012), which a
   * client can go and ask for.
   */
  readonly challenge: string | undefined
  /**
   * Anything else the error body carried beside `error`, `detail` and
   * `retryAfterSeconds` — e.g. `count` on `preview_changed`, `rules` on
   * `stage_in_use` (ADR-0014). Empty when there was none.
   */
  readonly extra: Readonly<Record<string, unknown>>

  constructor(
    status: number,
    code: string,
    retryAfterSeconds?: number,
    detail?: string,
    challenge?: string,
    extra: Record<string, unknown> = {},
  ) {
    super(`HTTP ${status}${code === '' ? '' : ` (${code})`}`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
    this.detail = detail
    this.challenge = challenge
    this.extra = extra
  }
}

/** True for the one failure every authenticated caller has to handle itself. */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401
}

/** The call needs the admin role and the credential's user is not an admin — ADR-0012. */
export function isAdminRequired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'admin_required'
}

/**
 * The token verified but does not let its person in at all — ADR-0012: an
 * external IdP's token holding neither role scope, or a deactivated account.
 * Signing in again unchanged will not help.
 */
export function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    (error.code === 'insufficient_scope' || error.code === 'account_disabled')
  )
}

export type FetchLike = (input: string, init?: RequestInit) => Response | Promise<Response>

/** Where a bearer token comes from. Undefined means "send the request without one". */
export type AccessTokenSource = () => string | undefined | Promise<string | undefined>

export interface TransportOptions {
  /** The server's origin, e.g. `https://philo.example.com`. Empty for same-origin. */
  baseUrl?: string | undefined
  /**
   * Defaults to the global `fetch`, looked up per call so a test that stubs it
   * after the client was built still takes effect. A host that runs the server
   * in-process passes the app's own `fetch` here.
   */
  fetch?: FetchLike | undefined
  accessToken?: AccessTokenSource | undefined
}

interface ErrorBody {
  error?: unknown
  retryAfterSeconds?: unknown
  detail?: unknown
}

async function toApiError(res: Response): Promise<ApiError> {
  let body: ErrorBody = {}
  try {
    body = (await res.json()) as ErrorBody
  } catch {
    // A non-JSON error body (a proxy's 502 page, say) leaves the code empty.
  }
  const code = typeof body.error === 'string' ? body.error : ''
  const retryAfter = typeof body.retryAfterSeconds === 'number' ? body.retryAfterSeconds : undefined
  const detail = typeof body.detail === 'string' && body.detail !== '' ? body.detail : undefined
  const challenge = res.headers.get('www-authenticate') ?? undefined
  const { error: _error, retryAfterSeconds: _retry, detail: _detail, ...extra } =
    typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  return new ApiError(res.status, code, retryAfter, detail, challenge, extra)
}

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

export class Transport {
  readonly #options: TransportOptions

  constructor(options: TransportOptions = {}) {
    this.#options = options
  }

  get baseUrl(): string {
    return (this.#options.baseUrl ?? '').replace(/\/+$/, '')
  }

  async request<T>(method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const payload =
      method === 'GET' ? undefined : { data: JSON.stringify(body ?? {}), contentType: 'application/json' }
    const res = await this.send(method, path, payload, signal)
    if (res.status === 204) return undefined as T
    return (await res.json()) as T
  }

  /** A GET whose body is read as it arrives rather than parsed whole. */
  async stream(path: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const res = await this.send('GET', path, undefined, signal, 'text/event-stream')
    if (res.body === null) throw new ApiError(res.status, '')
    return res.body
  }

  /** The response itself, for a body that is not JSON either way. Throws on a non-2xx. */
  async send(
    method: Method,
    path: string,
    body?: { data: NonNullable<RequestInit['body']>; contentType: string },
    signal?: AbortSignal,
    accept = 'application/json',
  ): Promise<Response> {
    const headers: Record<string, string> = { accept }
    const token = await this.#options.accessToken?.()
    if (token !== undefined) headers['authorization'] = `Bearer ${token}`
    const init: RequestInit = { method, headers }
    if (body !== undefined) {
      headers['content-type'] = body.contentType
      init.body = body.data
    }
    if (signal !== undefined) init.signal = signal

    const fetchImpl = this.#options.fetch ?? ((input, requestInit) => fetch(input, requestInit))
    const res = await fetchImpl(`${this.baseUrl}${path}`, init)
    if (!res.ok) throw await toApiError(res)
    return res
  }
}
