import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startConversionDelivery } from '../src/conversions/dispatch.ts'
import {
  clearGoogleTokens,
  DATA_MANAGER_SCOPE,
  googleProvider,
  INGEST_URL,
  serviceAccountAssertion,
  TOKEN_URL,
} from '../src/conversions/google.ts'
import { ChangeFeed } from '../src/events/feed.ts'
import { cleanupTestApps, createTestApp, defaultFormKey, jsonPost, setupAdmin, type TestApp } from './support/app.ts'

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  clearGoogleTokens()
})

afterEach(() => {
  cleanupTestApps()
  vi.restoreAllMocks()
})

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

const { privateKey: PRIVATE_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const CLIENT_EMAIL = 'philo-sender@example-project.iam.gserviceaccount.com'
const KEY_FILE = JSON.stringify({
  type: 'service_account',
  project_id: 'example-project',
  private_key_id: 'abc123',
  private_key: PRIVATE_KEY,
  client_email: CLIENT_EMAIL,
})
const GCLID = 'Cj0KCQiA-example_gclid.123'
const ACCESS_TOKEN = 'ya29.example-access-token'

interface Call {
  url: string
  init: RequestInit
  body: Record<string, unknown> | undefined
  form: URLSearchParams | undefined
}

type Answer = number | [number, unknown]

/** Stand-ins for Google's token endpoint and the Data Manager API. */
function google(ingestAnswers: Answer[] = [200], tokenAnswers: Answer[] = [200]) {
  const calls: Call[] = []
  let ingests = 0
  let tokens = 0
  const fetch = async (url: string, init: RequestInit) => {
    const raw = typeof init.body === 'string' ? init.body : ''
    if (url === TOKEN_URL) {
      calls.push({ url, init, body: undefined, form: new URLSearchParams(raw) })
      const next = tokenAnswers[Math.min(tokens++, tokenAnswers.length - 1)]!
      const [status, answer] = Array.isArray(next)
        ? next
        : [next, { access_token: ACCESS_TOKEN, expires_in: 3599, token_type: 'Bearer' }]
      return new Response(JSON.stringify(answer), { status })
    }
    calls.push({ url, init, body: raw === '' ? undefined : (JSON.parse(raw) as Record<string, unknown>), form: undefined })
    const next = ingestAnswers[Math.min(ingests++, ingestAnswers.length - 1)]!
    const [status, answer] = Array.isArray(next) ? next : [next, { requestId: 'req-1' }]
    return new Response(JSON.stringify(answer), { status })
  }
  return { calls, fetch, ingestCalls: () => calls.filter((call) => call.url === INGEST_URL) }
}

interface Harness {
  testApp: TestApp
  calls: Call[]
  ingestCalls: () => Call[]
  api: (path: string, init?: RequestInit) => Response | Promise<Response>
  stages: Array<{ id: number; name: string }>
  funnelId: number
}

async function harness(ingestAnswers?: Answer[], tokenAnswers?: Answer[], batchWindowMs = 1): Promise<Harness> {
  const feed = new ChangeFeed()
  const { calls, fetch, ingestCalls } = google(ingestAnswers, tokenAnswers)
  const testApp = createTestApp({ changeFeed: feed, conversionTuning: { fetch } })
  startConversionDelivery(testApp.db, feed, { fetch, batchWindowMs, retryDelaysMs: [1, 1] })
  const authorization = await setupAdmin(testApp)
  const api = (path: string, init: RequestInit = {}) =>
    testApp.app.request(`/api/v1${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), authorization },
    })
  const funnels = ((await (await api('/funnels')).json()) as { funnels: Array<{ id: number }> }).funnels
  const stages = ((await (await api('/stages')).json()) as { stages: Array<{ id: number; name: string }> }).stages
  return { testApp, calls, ingestCalls, api, stages, funnelId: funnels[0]!.id }
}

async function connect(h: Harness, body: Record<string, unknown>) {
  const res = await h.api(`/funnels/${h.funnelId}/conversions`, jsonPost({ provider: 'google', ...body }))
  return { status: res.status, body: (await res.json()) as { connection: Record<string, unknown> & { id: number }; error?: string } }
}

async function patch(h: Harness, id: number, body: Record<string, unknown>) {
  const res = await h.api(`/funnels/${h.funnelId}/conversions/${id}`, { ...jsonPost(body), method: 'PATCH' })
  return { status: res.status, body: (await res.json()) as { connection: Record<string, unknown>; error?: string } }
}

/** A Google connection reporting the first stage as conversion action 555, enabled. */
async function enabled(h: Harness, overrides: Record<string, unknown> = {}) {
  const created = await connect(h, {
    config: { customerId: '123-456-7890' },
    secret: { serviceAccountKey: KEY_FILE },
    stageEvents: [{ stageId: h.stages[0]!.id, eventName: '555' }],
    clickIdKeys: { gclid: 'gclid_field' },
    ...overrides,
  })
  expect(created.status).toBe(201)
  const on = await patch(h, created.body.connection.id, { enabled: true })
  expect(on.status).toBe(200)
  return created.body.connection.id
}

async function submit(h: Harness, payload: Record<string, unknown>): Promise<number> {
  const res = await h.testApp.app.request(`/api/intake/${defaultFormKey(h.testApp)}`, jsonPost(payload))
  if (res.status !== 201) throw new Error(`intake failed: ${res.status}`)
  const leads = (await (await h.api('/leads?limit=1')).json()) as { leads: Array<{ id: number }> }
  return leads.leads[0]!.id
}

async function settle(predicate: () => boolean) {
  for (let i = 0; i < 200 && !predicate(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
}

const pause = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

describe('Google normalization', () => {
  it('drops dots and a +suffix only for Google mail domains', () => {
    expect(googleProvider.normalizeEmail!('jo.smith+ads@gmail.com')).toBe('josmith@gmail.com')
    expect(googleProvider.normalizeEmail!('j.o@googlemail.com')).toBe('jo@googlemail.com')
    expect(googleProvider.normalizeEmail!('jo.smith+ads@example.com')).toBe('jo.smith+ads@example.com')
  })

  it('hashes the phone with its plus sign', () => {
    expect(googleProvider.normalizePhone!('16505551212')).toBe('+16505551212')
  })

  it('takes click ids of the attribution shape, and customer ids with or without dashes', () => {
    expect(googleProvider.normalizeId('gclid', ` ${GCLID} `)).toBe(GCLID)
    expect(googleProvider.normalizeId('gclid', 'has space')).toBeUndefined()
    expect(googleProvider.normalizeId('fbc', GCLID)).toBeUndefined()
    expect(googleProvider.parseConfig({ customerId: '123-456-7890' })).toEqual({
      ok: true,
      value: { customerId: '1234567890', loginCustomerId: '', auth: 'service_account' },
    })
    expect(googleProvider.parseConfig({ customerId: '12345' }).ok).toBe(false)
    expect(googleProvider.parseConfig({ customerId: '1234567890', loginCustomerId: 'x' }).ok).toBe(false)
    expect(googleProvider.parseConfig({ customerId: '1234567890', auth: 'oauth' }).ok).toBe(false)
  })

  it('keeps only the email and key from a key file, and refuses anything else', () => {
    const parsed = googleProvider.parseSecret({ serviceAccountKey: KEY_FILE })
    expect(parsed.ok && Object.keys(parsed.value)).toEqual(['clientEmail', 'privateKey'])
    // What is stored parses back to itself.
    if (!parsed.ok) throw new Error('unparsed')
    expect(googleProvider.parseSecret(JSON.parse(JSON.stringify(parsed.value)))).toEqual(parsed)
    expect(googleProvider.parseSecret({ serviceAccountKey: '{not json' }).ok).toBe(false)
    expect(googleProvider.parseSecret({ serviceAccountKey: { ...JSON.parse(KEY_FILE), type: 'authorized_user' } }).ok).toBe(false)
    expect(googleProvider.parseSecret({ serviceAccountKey: { client_email: CLIENT_EMAIL, private_key: 'nope' } }).ok).toBe(false)
    const { privateKey: ecKey } = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
    expect(googleProvider.parseSecret({ serviceAccountKey: { client_email: CLIENT_EMAIL, private_key: ecKey } }).ok).toBe(false)
  })

  it('signs a JWT Google can check with the key', () => {
    const parsed = googleProvider.parseSecret({ serviceAccountKey: KEY_FILE })
    if (!parsed.ok) throw new Error('unparsed')
    const jwt = serviceAccountAssertion(parsed.value, 1_700_000_000_000)
    const [header, claims, signature] = jwt.split('.')
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toEqual({
      iss: CLIENT_EMAIL,
      scope: DATA_MANAGER_SCOPE,
      aud: TOKEN_URL,
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    })
    const publicKey = createPublicKey(PRIVATE_KEY)
    expect(verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature!, 'base64url'))).toBe(true)
  })
})

describe('Google connections', () => {
  it('never answers the key, only which service account it is', async () => {
    const h = await harness()
    const created = await connect(h, { config: { customerId: '1234567890' }, secret: { serviceAccountKey: KEY_FILE } })
    expect(created.status).toBe(201)
    expect(created.body.connection).toMatchObject({ provider: 'google', hasSecret: true, credentialLabel: CLIENT_EMAIL })
    expect(JSON.stringify(created.body)).not.toContain('PRIVATE KEY')
  })

  it('needs a conversion action ID for every stage', async () => {
    const h = await harness()
    const missing = await connect(h, { config: { customerId: '1234567890' }, stageEvents: [{ stageId: h.stages[0]!.id }] })
    expect(missing).toMatchObject({ status: 400, body: { error: 'invalid_stage_events' } })
    const named = await connect(h, { config: { customerId: '1234567890' }, stageEvents: [{ stageId: h.stages[0]!.id, eventName: 'Qualified' }] })
    expect(named).toMatchObject({ status: 400, body: { error: 'invalid_stage_events' } })
  })

  it('clears the key when the ads account changes', async () => {
    const h = await harness()
    const id = await enabled(h)
    const moved = await patch(h, id, { enabled: false, config: { customerId: '9999999999' } })
    expect(moved.body.connection).toMatchObject({ hasSecret: false, credentialLabel: null })
  })
})

describe('sending to Google', () => {
  it('signs in once and sends a click id and hashes, nothing else', async () => {
    const h = await harness()
    await enabled(h, { phoneCountryCode: '1' })
    const leadId = await submit(h, {
      name: 'Jo Smith',
      email: ' Jo.Smith@Gmail.com ',
      phone: '650 555 1212',
      gclid_field: GCLID,
      licence: 'secret-licence-number',
    })
    await settle(() => h.ingestCalls().length > 0)
    const token = h.calls.find((call) => call.url === TOKEN_URL)!
    expect(token.form?.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const [call] = h.ingestCalls()
    expect((call!.init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${ACCESS_TOKEN}`)
    expect(call!.body).toEqual({
      destinations: [
        { reference: '555', operatingAccount: { accountType: 'GOOGLE_ADS', accountId: '1234567890' }, productDestinationId: '555' },
      ],
      encoding: 'HEX',
      events: [
        {
          destinationReferences: ['555'],
          transactionId: expect.stringMatching(new RegExp(`^philo-${leadId}-`)),
          eventTimestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          eventSource: 'OTHER',
          adIdentifiers: { gclid: GCLID },
          userData: { userIdentifiers: [{ emailAddress: sha256('josmith@gmail.com') }, { phoneNumber: sha256('+16505551212') }] },
        },
      ],
    })
    const sent = JSON.stringify(call!.body)
    for (const plain of ['Jo Smith', 'gmail.com', '555 1212', 'secret-licence-number']) expect(sent).not.toContain(plain)

    // A second lead reuses the access token.
    await submit(h, { email: 'second@example.com', gclid_field: `${GCLID}2` })
    await settle(() => h.ingestCalls().length > 1)
    expect(h.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(1)
  })

  it('reads a captured gclid, sends one click id, and passes a manager account and consent', async () => {
    const h = await harness()
    await enabled(h, {
      config: { customerId: '1234567890', loginCustomerId: '111-222-3333' },
      clickIdKeys: {},
      consentKey: 'ads_ok',
    })
    await submit(h, { email: 'clicked@example.com', gclid: GCLID, wbraid: 'wb-123', ads_ok: 'yes' })
    await settle(() => h.ingestCalls().length > 0)
    const body = h.ingestCalls()[0]!.body!
    expect((body['destinations'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      loginAccount: { accountType: 'GOOGLE_ADS', accountId: '1112223333' },
    })
    expect((body['events'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      adIdentifiers: { gclid: GCLID },
      consent: { adUserData: 'CONSENT_GRANTED' },
    })
  })

  it('skips a lead without a Google click id by default', async () => {
    const h = await harness()
    await enabled(h)
    await submit(h, { email: 'word-of-mouth@example.com' })
    await pause()
    expect(h.calls).toHaveLength(0)
  })

  it('resends one by one when one event refuses the batch, and keeps it from retrying', async () => {
    const refusal: Answer = [400, { error: { code: 400, message: 'Invalid gclid', status: 'INVALID_ARGUMENT' } }]
    const h = await harness([refusal, 200, refusal], undefined, 150)
    await enabled(h)
    // Two leads inside one batch window.
    await submit(h, { email: 'a@example.com', gclid_field: 'good' })
    await submit(h, { email: 'b@example.com', gclid_field: 'bad' })
    await settle(() => h.ingestCalls().length >= 3)
    await pause()
    const calls = h.ingestCalls()
    expect(calls.map((call) => (call.body!['events'] as unknown[]).length)).toEqual([2, 1, 1])
    const listed = (await (await h.api(`/funnels/${h.funnelId}/conversions`)).json()) as {
      connections: Array<{ lastOutcome: { ok: boolean; error: string }; sentSinceBoot: number }>
    }
    expect(listed.connections[0]!.lastOutcome).toMatchObject({ ok: false, error: expect.stringContaining('1 of 2 refused') })
  })

  it('stops on a refused key without retrying', async () => {
    const h = await harness([200], [[400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }]])
    await enabled(h)
    await submit(h, { email: 'a@example.com', gclid_field: GCLID })
    await settle(() => h.calls.length > 0)
    await pause()
    expect(h.calls).toHaveLength(1)
    expect(h.ingestCalls()).toHaveLength(0)
    const listed = (await (await h.api(`/funnels/${h.funnelId}/conversions`)).json()) as {
      connections: Array<{ lastOutcome: { ok: boolean; error: string } }>
    }
    expect(listed.connections[0]!.lastOutcome).toMatchObject({ ok: false, error: expect.stringContaining('Invalid JWT Signature') })
  })

  it('retries a server error', async () => {
    const h = await harness([503, 200])
    await enabled(h)
    await submit(h, { email: 'a@example.com', gclid_field: GCLID })
    await settle(() => h.ingestCalls().length > 1)
    expect(h.ingestCalls()).toHaveLength(2)
  })
})

describe('Google Test', () => {
  it('validates each listed conversion action without recording anything', async () => {
    const h = await harness()
    const id = await enabled(h, {
      stageEvents: [
        { stageId: h.stages[0]!.id, eventName: '555' },
        { stageId: h.stages[1]!.id, eventName: '777' },
      ],
    })
    const res = await h.api(`/funnels/${h.funnelId}/conversions/${id}/test`, { method: 'POST' })
    expect(await res.json()).toMatchObject({ outcome: { ok: true, status: 200, error: null } })
    const body = h.ingestCalls()[0]!.body!
    expect(body['validateOnly']).toBe(true)
    expect((body['destinations'] as Array<{ productDestinationId: string }>).map((d) => d.productDestinationId)).toEqual(['555', '777'])
    expect((body['events'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      userData: { userIdentifiers: [{ emailAddress: sha256('philo-test@example.com') }] },
    })
  })

  it('only checks the key when no stage is listed yet', async () => {
    const h = await harness()
    const id = (await connect(h, { config: { customerId: '1234567890' }, secret: { serviceAccountKey: KEY_FILE } })).body.connection.id
    const res = await h.api(`/funnels/${h.funnelId}/conversions/${id}/test`, { method: 'POST' })
    expect(await res.json()).toMatchObject({ outcome: { ok: true } })
    expect(h.calls.map((call) => call.url)).toEqual([TOKEN_URL])
  })
})
