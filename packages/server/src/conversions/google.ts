/*
 * Google Ads through the Data Manager API — ADR-0021, the second adapter.
 * Each stage a lead enters becomes an event for one conversion action, matched
 * by Google's click id and by hashed email and phone. The operator brings
 * their own Google Cloud project: Philo signs in as a service account whose
 * email they added to the Google Ads account, with the key they pasted.
 */

import { createHash, createPrivateKey, sign } from 'node:crypto'
import { err, ok, type Result } from '../result.ts'
import { sha256Hex } from './hashing.ts'
import type { Conversion, ConversionProvider, SendContext, SendOutcome } from './provider.ts'

/** The Data Manager API version events go to. Moved forward in an ordinary PR. */
export const DATA_MANAGER_VERSION = 'v1'
export const INGEST_URL = `https://datamanager.googleapis.com/${DATA_MANAGER_VERSION}/events:ingest`
export const TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const DATA_MANAGER_SCOPE = 'https://www.googleapis.com/auth/datamanager'

export interface GoogleConfig {
  /** The Google Ads account conversions are recorded in: 10 digits. */
  customerId: string
  /** A manager account the credentials reach `customerId` through, or ''. */
  loginCustomerId: string
  /** How Philo gets an access token. Only service accounts until the hosted sign-in (ROADMAP 2.5). */
  auth: 'service_account'
}

export interface GoogleSecret {
  clientEmail: string
  privateKey: string
}

/** Stored per attempt; enough to say what went wrong, not a copy of the response. */
const MAX_ERROR_LENGTH = 300
const MAX_KEY_LENGTH = 10_000
const MAX_EMAIL_LENGTH = 320
/** The attribution shape (ADR-0018): what Google's click ids are made of. */
const CLICK_ID = /^[A-Za-z0-9._~-]{1,500}$/
/** A fixed address, hashed, for the validate-only Test: never a real person. */
const TEST_EMAIL = 'philo-test@example.com'
/** Refresh an access token this long before Google says it expires. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000
const TOKEN_LIFE_S = 3600

/** Google takes one click id per event; the web click id first. */
const ID_PRIORITY = ['gclid', 'wbraid', 'gbraid'] as const

function customerIdOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const digits = raw.trim().replace(/[\s-]/g, '')
  return /^\d{10}$/.test(digits) ? digits : undefined
}

function isRsaPrivateKey(pem: string): boolean {
  try {
    return createPrivateKey(pem).asymmetricKeyType === 'rsa'
  } catch {
    return false
  }
}

function secretFrom(clientEmail: unknown, privateKey: unknown): Result<GoogleSecret, 'invalid_secret'> {
  if (typeof clientEmail !== 'string' || typeof privateKey !== 'string') return err('invalid_secret')
  const email = clientEmail.trim()
  const key = privateKey.trim().replace(/\\n/g, '\n')
  if (email.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+$/.test(email)) return err('invalid_secret')
  if (key.length > MAX_KEY_LENGTH || !key.startsWith('-----BEGIN PRIVATE KEY-----') || !isRsaPrivateKey(key)) {
    return err('invalid_secret')
  }
  return ok({ clientEmail: email, privateKey: `${key}\n` })
}

const base64url = (data: string | Buffer) => Buffer.from(data).toString('base64url')

/** The signed JWT a service account trades for an access token. */
export function serviceAccountAssertion(secret: GoogleSecret, now = Date.now()): string {
  const iat = Math.floor(now / 1000)
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64url(
    JSON.stringify({ iss: secret.clientEmail, scope: DATA_MANAGER_SCOPE, aud: TOKEN_URL, iat, exp: iat + TOKEN_LIFE_S }),
  )
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${claims}`), secret.privateKey)
  return `${header}.${claims}.${base64url(signature)}`
}

interface CachedToken {
  token: string
  expiresAt: number
}

/** Access tokens, in memory, by credential: a restart or a new key starts over. */
const tokens = new Map<string, CachedToken>()

const credentialKey = (secret: GoogleSecret) =>
  createHash('sha256').update(`${secret.clientEmail}\n${secret.privateKey}`).digest('hex')

/** Forget every cached access token. For tests. */
export function clearGoogleTokens(): void {
  tokens.clear()
}

function failure(status: number | null, permanent: boolean, error: string): SendOutcome {
  return { status, ok: false, permanent, error: error.slice(0, MAX_ERROR_LENGTH) }
}

async function request(url: string, init: RequestInit, context: SendContext): Promise<{ response: Response; body: unknown } | SendOutcome> {
  let response: Response
  try {
    response = await context.fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(context.timeoutMs) })
  } catch (caught: unknown) {
    return failure(null, false, caught instanceof Error ? caught.message : String(caught))
  }
  const text = await response.text().catch(() => '')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  return { response, body }
}

const isOutcome = (value: unknown): value is SendOutcome =>
  typeof value === 'object' && value !== null && 'permanent' in value

/** An access token, or why there is none. A refused credential is permanent. */
async function accessToken(secret: GoogleSecret, context: SendContext): Promise<string | SendOutcome> {
  const key = credentialKey(secret)
  const cached = tokens.get(key)
  if (cached !== undefined && cached.expiresAt - TOKEN_MARGIN_MS > Date.now()) return cached.token
  const answer = await request(
    TOKEN_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: serviceAccountAssertion(secret),
      }).toString(),
    },
    context,
  )
  if (isOutcome(answer)) return answer
  const { response, body } = answer
  const fields = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  if (!response.ok) {
    const status = response.status
    const transient = status === 429 || status >= 500
    const reason = typeof fields['error_description'] === 'string' ? fields['error_description'] : fields['error']
    const detail = typeof reason === 'string' ? `: ${reason}` : ''
    return failure(status, !transient, `Google sign-in refused the service account key (HTTP ${status}${detail})`)
  }
  const token = fields['access_token']
  const expiresIn = typeof fields['expires_in'] === 'number' ? fields['expires_in'] : TOKEN_LIFE_S
  if (typeof token !== 'string' || token === '') return failure(response.status, false, 'Google sign-in answered no access token')
  tokens.set(key, { token, expiresAt: Date.now() + expiresIn * 1000 })
  return token
}

function googleError(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const error = (body as { error?: unknown }).error
  if (typeof error !== 'object' || error === null) return undefined
  const { message } = error as Record<string, unknown>
  return typeof message === 'string' ? message : undefined
}

function destinationsOf(config: GoogleConfig, actions: readonly string[]): Record<string, unknown>[] {
  return actions.map((action) => {
    const destination: Record<string, unknown> = {
      reference: action,
      operatingAccount: { accountType: 'GOOGLE_ADS', accountId: config.customerId },
      productDestinationId: action,
    }
    if (config.loginCustomerId !== '') {
      destination['loginAccount'] = { accountType: 'GOOGLE_ADS', accountId: config.loginCustomerId }
    }
    return destination
  })
}

export function toEvent(conversion: Conversion): Record<string, unknown> {
  const event: Record<string, unknown> = {
    destinationReferences: [conversion.eventName],
    transactionId: conversion.eventId,
    eventTimestamp: conversion.occurredAt.toISOString(),
    eventSource: 'OTHER',
  }
  const idType = ID_PRIORITY.find((type) => conversion.ids[type] !== undefined)
  if (idType !== undefined) event['adIdentifiers'] = { [idType]: conversion.ids[idType] }
  const identifiers: Record<string, string>[] = []
  if (conversion.emailHash !== undefined) identifiers.push({ emailAddress: conversion.emailHash })
  if (conversion.phoneHash !== undefined) identifiers.push({ phoneNumber: conversion.phoneHash })
  if (identifiers.length > 0) event['userData'] = { userIdentifiers: identifiers }
  // The core only sends a lead whose consent answer is true.
  if (conversion.consent === true) event['consent'] = { adUserData: 'CONSENT_GRANTED' }
  return event
}

async function ingest(
  config: GoogleConfig,
  secret: GoogleSecret,
  events: Record<string, unknown>[],
  validateOnly: boolean,
  context: SendContext,
): Promise<SendOutcome> {
  const token = await accessToken(secret, context)
  if (typeof token !== 'string') return token
  const actions = [...new Set(events.flatMap((event) => event['destinationReferences'] as string[]))]
  const body: Record<string, unknown> = { destinations: destinationsOf(config, actions), encoding: 'HEX', events }
  if (validateOnly) body['validateOnly'] = true
  const answer = await request(
    INGEST_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    },
    context,
  )
  if (isOutcome(answer)) return answer
  const { response } = answer
  const status = response.status
  if (response.ok) return { status, ok: true, permanent: false, error: null }
  // A token Google no longer takes: forget it, and the retry signs in afresh.
  if (status === 401) tokens.delete(credentialKey(secret))
  const message = googleError(answer.body)
  const transient = status === 401 || status === 429 || status >= 500
  return failure(status, !transient, message === undefined ? `HTTP ${status}` : `HTTP ${status}: ${message}`)
}

export const googleProvider: ConversionProvider<GoogleConfig, GoogleSecret> = {
  id: 'google',
  idTypes: ID_PRIORITY,
  maxBatch: 2_000,
  // Google's longest click-through window.
  maxAgeMs: 90 * 24 * 60 * 60 * 1000,

  parseConfig(raw): Result<GoogleConfig, 'invalid_config'> {
    const { customerId, loginCustomerId = '', auth = 'service_account' } = raw
    const customer = customerIdOf(customerId)
    if (customer === undefined || auth !== 'service_account') return err('invalid_config')
    if (typeof loginCustomerId !== 'string') return err('invalid_config')
    const login = loginCustomerId.trim() === '' ? '' : customerIdOf(loginCustomerId)
    if (login === undefined) return err('invalid_config')
    return ok({ customerId: customer, loginCustomerId: login, auth })
  },

  /**
   * Takes the key file as Google gives it (`{ serviceAccountKey }`, its JSON as
   * text or parsed), or the stored `{ clientEmail, privateKey }`. Only those
   * two are kept: the key's id, project and the rest are not needed to sign.
   */
  parseSecret(raw): Result<GoogleSecret, 'invalid_secret'> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return err('invalid_secret')
    const fields = raw as Record<string, unknown>
    if (fields['serviceAccountKey'] === undefined) return secretFrom(fields['clientEmail'], fields['privateKey'])
    let file: unknown = fields['serviceAccountKey']
    if (typeof file === 'string') {
      if (file.length > 4 * MAX_KEY_LENGTH) return err('invalid_secret')
      try {
        file = JSON.parse(file) as unknown
      } catch {
        return err('invalid_secret')
      }
    }
    if (typeof file !== 'object' || file === null || Array.isArray(file)) return err('invalid_secret')
    const key = file as Record<string, unknown>
    if (key['type'] !== undefined && key['type'] !== 'service_account') return err('invalid_secret')
    return secretFrom(key['client_email'], key['private_key'])
  },

  accountOf: (config) => config.customerId,

  credentialLabel: (secret) => secret.clientEmail,

  // A conversion action has an ID, not a name: every listed stage must give one.
  defaultEventName: () => '',

  normalizeEventName(raw) {
    const id = raw.trim()
    return /^\d{1,20}$/.test(id) ? id : undefined
  },

  normalizeId(type, raw) {
    if (!(ID_PRIORITY as readonly string[]).includes(type) || typeof raw !== 'string') return undefined
    const value = raw.trim()
    return CLICK_ID.test(value) ? value : undefined
  },

  idsFromAttribution(attribution) {
    const ids: Record<string, string> = {}
    for (const type of ID_PRIORITY) {
      const value = attribution[type]
      if (value !== undefined) ids[type] = value
    }
    return ids
  },

  // Google's rule for its own mail domains: no dots, nothing after a `+`.
  normalizeEmail(email) {
    const at = email.lastIndexOf('@')
    const domain = email.slice(at + 1)
    if (domain !== 'gmail.com' && domain !== 'googlemail.com') return email
    const local = email.slice(0, at).split('+')[0]!.replace(/\./g, '')
    return `${local}@${domain}`
  },

  // E.164 with its `+`, as Google hashes it.
  normalizePhone: (digits) => `+${digits}`,

  async send(conversions, config, secret, context) {
    const events = conversions.map(toEvent)
    const outcome = await ingest(config, secret, events, false, context)
    // One bad event refuses the whole request: send each alone, so only it is lost.
    if (outcome.ok || outcome.status !== 400 || events.length < 2) return outcome
    const singles: SendOutcome[] = []
    for (const event of events) singles.push(await ingest(config, secret, [event], false, context))
    const refused = singles.filter((single) => !single.ok)
    if (refused.length === 0) return singles[0]!
    // A retry resends the lot; `transactionId` keeps Google from counting the rest twice.
    const transient = refused.find((single) => !single.permanent)
    const first = transient ?? refused[0]!
    return failure(first.status, transient === undefined, `${refused.length} of ${events.length} refused. ${first.error ?? ''}`)
  },

  async test(config, secret, context, eventNames = []) {
    if (eventNames.length === 0) {
      // No conversion action yet: check the key is accepted.
      const token = await accessToken(secret, context)
      return typeof token === 'string' ? { status: 200, ok: true, permanent: false, error: null } : token
    }
    const emailHash = sha256Hex(TEST_EMAIL)
    const events = [...new Set(eventNames)].map((action) => ({
      destinationReferences: [action],
      transactionId: `philo-test-${Date.now()}-${action}`,
      eventTimestamp: new Date().toISOString(),
      eventSource: 'OTHER',
      userData: { userIdentifiers: [{ emailAddress: emailHash }] },
    }))
    return ingest(config, secret, events, true, context)
  },
}
