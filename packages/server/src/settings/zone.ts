import { eq } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { settings } from '../db/schema.ts'

/**
 * The business's time zone — ADR-0017. It decides which next steps are due and
 * overdue, and when the daily digest goes out. It changes what is due, never
 * what is stored: a next step is kept as the local wall-clock text a person
 * chose.
 */
export const DEFAULT_TIMEZONE = 'UTC'

const TIMEZONE_KEY = 'schedule.timezone'

/** True for a zone name this runtime's Intl knows (IANA names, plus `UTC`). */
export function isTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 100) return false
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone.length > 0
  } catch {
    return false
  }
}

/**
 * The stored zone, or UTC. A stored name this runtime no longer knows (a zone
 * retired from a later tz database) reads as UTC rather than failing every
 * lead read.
 */
export function readTimezone(db: Db): string {
  const [row] = db.select({ value: settings.value }).from(settings).where(eq(settings.key, TIMEZONE_KEY)).limit(1).all()
  return row !== undefined && isTimezone(row.value) ? row.value : DEFAULT_TIMEZONE
}

export function writeTimezone(db: Db, timezone: string): void {
  db.insert(settings)
    .values({ key: TIMEZONE_KEY, value: timezone })
    .onConflictDoUpdate({ target: settings.key, set: { value: timezone, updatedAt: new Date() } })
    .run()
}

/** "Now" as the business's wall clock reads it. */
export interface LocalClock {
  /** `YYYY-MM-DD`. */
  today: string
  /** `YYYY-MM-DDTHH:MM`. */
  now: string
  /** The local hour, 0 to 23. */
  hour: number
}

export function localClock(timezone: string, at: Date = new Date()): LocalClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '00'
  const today = `${part('year')}-${part('month')}-${part('day')}`
  const hour = part('hour')
  return { today, now: `${today}T${hour}:${part('minute')}`, hour: Number(hour) }
}
