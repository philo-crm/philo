/*
 * Where a lead came from — ADR-0018. A fixed record filled once at intake from
 * fixed intake keys, read-only after. Every value is cleaned here; one that
 * does not fit is dropped, never a reason to refuse the lead. The same keys
 * stay in `fields` as the site sent them.
 */

/** UTM tag values, trimmed. */
export const MAX_UTM_LENGTH = 200
/** A DNS name's ceiling. */
export const MAX_REFERRER_HOST_LENGTH = 253
export const MAX_LANDING_PATH_LENGTH = 500
export const MAX_CLICK_ID_LENGTH = 500

export interface Attribution {
  utmSource?: string
  utmMedium?: string
  utmCampaign?: string
  utmTerm?: string
  utmContent?: string
  /** The referring site's hostname only: a full URL can carry personal data in its query. */
  referrerHost?: string
  /** The landing page's path, without query or fragment. */
  landingPath?: string
  fbclid?: string
  gclid?: string
  gbraid?: string
  wbraid?: string
  ttclid?: string
  liFatId?: string
}

export type AttributionKey = keyof Attribution

/** Every key, in the order reads show them. */
export const ATTRIBUTION_KEYS = [
  'utmSource',
  'utmMedium',
  'utmCampaign',
  'utmTerm',
  'utmContent',
  'referrerHost',
  'landingPath',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'liFatId',
] as const satisfies readonly AttributionKey[]

const UTM_INTAKE_KEYS = {
  utmSource: 'utm_source',
  utmMedium: 'utm_medium',
  utmCampaign: 'utm_campaign',
  utmTerm: 'utm_term',
  utmContent: 'utm_content',
} as const

const CLICK_ID_INTAKE_KEYS = {
  fbclid: 'fbclid',
  gclid: 'gclid',
  gbraid: 'gbraid',
  wbraid: 'wbraid',
  ttclid: 'ttclid',
  liFatId: 'li_fat_id',
} as const

/**
 * Philo's own names for the two values only the website can see. Underscored,
 * like the honeypot, because a plain `referrer` is a likely real question on a
 * form ("who referred you?").
 */
export const REFERRER_INTAKE_KEY = '_referrer'
export const LANDING_PAGE_INTAKE_KEY = '_landing_page'

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/
const CLICK_ID = /^[A-Za-z0-9._~-]+$/
const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

/** The first non-empty trimmed string; a repeated key arrives as a list. */
function firstString(value: unknown): string | undefined {
  const candidates = Array.isArray(value) ? value : [value]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const trimmed = candidate.trim()
    if (trimmed !== '') return trimmed
  }
  return undefined
}

function utm(value: unknown): string | undefined {
  const text = firstString(value)
  if (text === undefined || text.length > MAX_UTM_LENGTH || CONTROL.test(text)) return undefined
  return text
}

function clickId(value: unknown): string | undefined {
  const text = firstString(value)
  if (text === undefined || text.length > MAX_CLICK_ID_LENGTH || !CLICK_ID.test(text)) return undefined
  return text
}

function parseUrl(text: string, base?: string): URL | undefined {
  try {
    return new URL(text, base)
  } catch {
    return undefined
  }
}

/** A host, or a whole URL reduced to its host. Anything else is dropped. */
function referrerHost(value: unknown): string | undefined {
  const text = firstString(value)
  if (text === undefined || text.length > 2_048 || CONTROL.test(text)) return undefined
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? parseUrl(text) : parseUrl(`https://${text}`)
  if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:')) return undefined
  // URL lowercases and punycodes the hostname; a trailing root dot is the same host.
  const host = url.hostname.replace(/\.$/, '')
  if (host === '' || host.length > MAX_REFERRER_HOST_LENGTH || !HOSTNAME.test(host)) return undefined
  return host
}

/** A path, or a whole URL reduced to its path. Query and fragment never kept. */
function landingPath(value: unknown): string | undefined {
  const text = firstString(value)
  if (text === undefined || text.length > 2_048 || CONTROL.test(text)) return undefined
  let url: URL | undefined
  if (text.startsWith('/') && !text.startsWith('//')) url = parseUrl(text, 'https://landing.invalid')
  else if (/^https?:\/\//i.test(text)) url = parseUrl(text)
  if (url === undefined) return undefined
  const path = url.pathname
  return path.length > MAX_LANDING_PATH_LENGTH ? undefined : path
}

/**
 * The attribution record for a submission's non-reserved keys. Only fixed
 * keys are read, and the result holds only the keys that passed.
 */
export function extractAttribution(fields: Record<string, unknown>): Attribution {
  const result: Attribution = {}
  for (const [key, intakeKey] of Object.entries(UTM_INTAKE_KEYS) as [keyof typeof UTM_INTAKE_KEYS, string][]) {
    const value = utm(fields[intakeKey])
    if (value !== undefined) result[key] = value
  }
  const host = referrerHost(fields[REFERRER_INTAKE_KEY])
  if (host !== undefined) result.referrerHost = host
  const path = landingPath(fields[LANDING_PAGE_INTAKE_KEY])
  if (path !== undefined) result.landingPath = path
  for (const [key, intakeKey] of Object.entries(CLICK_ID_INTAKE_KEYS) as [keyof typeof CLICK_ID_INTAKE_KEYS, string][]) {
    const value = clickId(fields[intakeKey])
    if (value !== undefined) result[key] = value
  }
  return result
}

/**
 * A stored record, read back. Keeps only known keys holding strings, so a row
 * written by hand or by an older build cannot put anything else in a read.
 */
export function parseAttribution(raw: string): Attribution {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
  const source = parsed as Record<string, unknown>
  const result: Attribution = {}
  for (const key of ATTRIBUTION_KEYS) {
    const value = Object.hasOwn(source, key) ? source[key] : undefined
    if (typeof value === 'string') result[key] = value
  }
  return result
}
