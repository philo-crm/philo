import { createHash } from 'node:crypto'

/** SHA-256 of the UTF-8 bytes, as 64 lowercase hex digits — what every platform matches on. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** Trimmed and lowercased; undefined when it is plainly not an address. */
export function normalizeEmail(raw: string | null): string | undefined {
  if (raw === null) return undefined
  const email = raw.trim().toLowerCase()
  const at = email.indexOf('@')
  if (at < 1 || at === email.length - 1 || /\s/.test(email)) return undefined
  return email
}

/**
 * Google's rule for its own mail domains: no dots, nothing after a `+`. The
 * Google adapter applies it before hashing, and the opt-out list always does —
 * ADR-0021, ADR-0023.
 */
export function gmailRule(email: string): string {
  const at = email.lastIndexOf('@')
  const domain = email.slice(at + 1)
  if (domain !== 'gmail.com' && domain !== 'googlemail.com') return email
  const local = email.slice(0, at).split('+')[0]!.replace(/\./g, '')
  return `${local}@${domain}`
}

/** E.164 allows at most 15 digits; fewer than 8 with a country code is not a reachable number. */
const MIN_PHONE_DIGITS = 8
const MAX_PHONE_DIGITS = 15

/**
 * The number as E.164 digits, without the `+`: what Meta and Google hash. A
 * number written with `+` already carries its country code. One written without
 * gets `countryCode` in front, after its leading zeros (a trunk prefix) are
 * dropped, and is not sent at all when there is no country code to give it.
 */
export function normalizePhone(raw: string | null, countryCode: string): string | undefined {
  if (raw === null) return undefined
  const trimmed = raw.trim()
  const international = trimmed.startsWith('+') || trimmed.startsWith('00')
  let digits = trimmed.replace(/\D/g, '')
  if (trimmed.startsWith('00')) digits = digits.slice(2)
  if (!international) {
    if (countryCode === '') return undefined
    digits = countryCode + digits.replace(/^0+/, '')
  }
  if (digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS || digits.startsWith('0')) return undefined
  return digits
}

/** What a consent answer reads as true from: a checkbox, a yes, a flag. */
export function isConsent(value: unknown): boolean {
  if (value === true || value === 1) return true
  if (typeof value !== 'string') return false
  return ['true', 'yes', 'on', '1'].includes(value.trim().toLowerCase())
}
