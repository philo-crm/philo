import { setTimeout as sleep } from 'node:timers/promises'

/** Most keys tracked at once. Reaching it sweeps closed windows; open ones are never dropped. */
const MAX_TRACKED_KEYS = 1024

interface Window {
  attempts: number
  resetAt: number
}

export interface ThrottleOptions {
  /** How long a key's attempts are remembered. */
  windowMs: number
  /** Attempts within the window that cost nothing, so ordinary typos do not sting. */
  freeAttempts: number
  /** Delay after the first non-free attempt; doubles per attempt after that. */
  baseDelayMs: number
  /** Ceiling on the delay, so a legitimate sign-in is never worse than this. */
  maxDelayMs: number
}

/**
 * Per-key attempt tracker that answers with a *delay*, never a refusal.
 *
 * Refusing outright is the obvious design and it is wrong here: the deployment in
 * DESIGN.md (Architecture) sits behind a TLS-terminating proxy, and unless the
 * operator sets `PHILO_TRUSTED_PROXY` every request arrives from one address and
 * shares one key. A hard cap on that key would let any unauthenticated caller
 * spend ten junk requests to deny the operator the only credential Philo has —
 * indefinitely, since the cap outlives the attempts that tripped it. Slowing an
 * attacker to a crawl costs them everything and costs the operator a couple of
 * seconds. The delay is right either way, so nothing here depends on that setting
 * being on.
 *
 * Counting *attempts* rather than failures, before the work rather than after, is
 * what makes the delay bite under load. Counting failures afterwards would let
 * every request in a concurrent burst read the same low count and pay the same
 * small delay — turning a half-per-second serial limit into hundreds per second.
 * A success calls `reset`, so a legitimate user never accumulates anything.
 */
export class FailureThrottle {
  readonly #options: ThrottleOptions
  readonly #windows = new Map<string, Window>()

  constructor(options: ThrottleOptions) {
    this.#options = options
  }

  /** Milliseconds the next piece of real work on this key would wait. Records nothing. */
  delayFor(key: string, now = Date.now()): number {
    const window = this.#openWindow(key, now)
    if (window !== undefined) return this.#delayAfter(window.attempts)
    return this.#isFull(now) ? this.#options.maxDelayMs : 0
  }

  /**
   * Counts an attempt and returns how long it must wait. Call before the
   * expensive work, so concurrent callers see each other.
   */
  recordAttempt(key: string, now = Date.now()): number {
    const window = this.#openWindow(key, now)
    if (window !== undefined) {
      window.attempts += 1
      // Each attempt restarts the window: an attacker pacing themselves to just
      // outside it should not get their budget back for free.
      window.resetAt = now + this.#options.windowMs
      return this.#delayAfter(window.attempts)
    }
    if (this.#isFull(now)) return this.#options.maxDelayMs
    this.#windows.set(key, { attempts: 1, resetAt: now + this.#options.windowMs })
    return this.#delayAfter(1)
  }

  reset(key: string): void {
    this.#windows.delete(key)
  }

  #openWindow(key: string, now: number): Window | undefined {
    const window = this.#windows.get(key)
    return window === undefined || window.resetAt <= now ? undefined : window
  }

  #delayAfter(attempts: number): number {
    const overage = attempts - this.#options.freeAttempts
    if (overage <= 0) return 0
    const wait = this.#options.baseDelayMs * 2 ** (overage - 1)
    return Math.min(wait, this.#options.maxDelayMs)
  }

  /**
   * Keys are attacker-supplied (one per email tried), so the map needs a bound —
   * but an open window is never dropped to make room. Dropping one forgives
   * attempts, and the keys an attacker would most like forgiven are their own
   * address and the account they are guessing, both of which they can push to
   * the front of any eviction order by flooding throwaway emails behind them.
   *
   * So once every slot holds an open window, a key without one is charged the
   * ceiling instead of a fresh free budget. That fails in the direction the class
   * already accepts: during such a flood a newcomer waits `maxDelayMs`, never
   * longer, and is never refused.
   */
  #isFull(now: number): boolean {
    if (this.#windows.size < MAX_TRACKED_KEYS) return false
    // Deleting during iteration is defined behaviour for a Map: a removed entry
    // is simply not visited again.
    for (const [key, window] of this.#windows) {
      if (window.resetAt <= now) this.#windows.delete(key)
    }
    return this.#windows.size >= MAX_TRACKED_KEYS
  }
}

/**
 * Caps how many password hashes run at once. argon2id is deliberately expensive
 * in memory, so an unauthenticated endpoint that hashes on demand is an
 * amplifier: without this, one burst of concurrent logins reserves 19 MiB apiece.
 *
 * Unlike a cap on attempts this cannot lock anyone out — a slot frees as soon as
 * a hash finishes, in tens of milliseconds — so refusing here is safe.
 *
 * Admission is a scramble rather than a queue, so a login arriving mid-flood can
 * be shed and have to retry. Reviewed and accepted for now: it outlasts no flood,
 * and because callers are throttled before they reach this point a slot is
 * usually free anyway. A bounded FIFO queue is the upgrade if real deployments
 * ever see it.
 */
export class ConcurrencyGate {
  readonly #limit: number
  #inFlight = 0

  constructor(limit: number) {
    this.#limit = limit
  }

  get full(): boolean {
    return this.#inFlight >= this.#limit
  }

  tryAcquire(): boolean {
    if (this.full) return false
    this.#inFlight += 1
    return true
  }

  release(): void {
    this.#inFlight = Math.max(0, this.#inFlight - 1)
  }
}

/**
 * Waits out a `FailureThrottle` delay, but stops early if the caller hangs up.
 * Without the signal an attacker could fire and forget: they release everything
 * while the server keeps a request context and a timer alive for the full delay,
 * once per guess.
 *
 * Resolves `false` when the caller hung up, and the caller must then stop before
 * any work the delay was guarding. Hanging up ends the wait early, so carrying on
 * would turn the delay into a free pass: guess, disconnect at once, and read the
 * outcome from a later request.
 */
export async function waitOut(ms: number, signal: AbortSignal): Promise<boolean> {
  if (ms > 0) {
    try {
      await sleep(ms, undefined, { signal })
    } catch {
      return false
    }
  }
  return !signal.aborted
}
