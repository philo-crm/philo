import { describe, expect, it, vi } from 'vitest'
import { ApiError, PhiloClient, isAccessDenied, isAdminRequired, isUnauthorized } from '../src/index.ts'

interface Call {
  url: string
  init: RequestInit | undefined
}

function recorder(response: () => Response) {
  const calls: Call[] = []
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    return response()
  })
  return { calls, fetch }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function header(call: Call | undefined, name: string): string | undefined {
  return (call?.init?.headers as Record<string, string> | undefined)?.[name]
}

describe('PhiloClient', () => {
  it('sends the bearer token and joins the base url without doubling slashes', async () => {
    const { calls, fetch } = recorder(() => json({ stages: [] }))
    const client = new PhiloClient({ baseUrl: 'https://philo.example.com/', fetch, accessToken: () => 'tok' })
    await client.stages.list()
    expect(calls[0]?.url).toBe('https://philo.example.com/api/v1/stages')
    expect(header(calls[0], 'authorization')).toBe('Bearer tok')
    expect(calls[0]?.init?.method).toBe('GET')
    expect(calls[0]?.init?.body).toBeUndefined()
  })

  it('omits the authorization header when there is no token', async () => {
    const { calls, fetch } = recorder(() => json({ stages: [] }))
    await new PhiloClient({ fetch, accessToken: async () => undefined }).stages.list()
    expect(header(calls[0], 'authorization')).toBeUndefined()
    expect(calls[0]?.url).toBe('/api/v1/stages')
  })

  it('reads the web config without a token', async () => {
    const config = { hostScriptUrl: '/host.js', hostConfig: { a: 1 }, hostTokenResources: ['https://feed.example.com'] }
    const { calls, fetch } = recorder(() => json(config))
    expect(await new PhiloClient({ fetch }).web.config()).toEqual(config)
    expect(calls[0]?.url).toBe('/api/v1/web/config')
    expect(calls[0]?.init?.method).toBe('GET')
  })

  it('sends JSON on every state change', async () => {
    const { calls, fetch } = recorder(() => json({ lead: { id: 3 } }))
    const lead = await new PhiloClient({ fetch }).leads.moveStage(3, 7)
    expect(lead).toEqual({ id: 3 })
    expect(calls[0]?.url).toBe('/api/v1/leads/3/stage')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(header(calls[0], 'content-type')).toBe('application/json')
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ stageId: 7 })
  })

  it('uploads an attachment as the raw body, typed and named', async () => {
    const { calls, fetch } = recorder(() => json({ lead: { id: 3 } }, 201))
    const data = new Uint8Array([1, 2, 3])
    const lead = await new PhiloClient({ fetch }).leads.attachments.upload(3, { data, filename: 'my résumé.pdf' })
    expect(lead).toEqual({ id: 3 })
    expect(calls[0]?.url).toBe('/api/v1/leads/3/attachments?filename=my%20r%C3%A9sum%C3%A9.pdf')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(header(calls[0], 'content-type')).toBe('application/octet-stream')
    expect(calls[0]?.init?.body).toBe(data)
  })

  it('takes a Blob’s own type when none is given', async () => {
    const { calls, fetch } = recorder(() => json({ lead: { id: 3 } }, 201))
    const data = new Blob(['x'], { type: 'image/png' })
    await new PhiloClient({ fetch }).leads.attachments.upload(3, { data, filename: 'a.png' })
    expect(header(calls[0], 'content-type')).toBe('image/png')
  })

  it('downloads an attachment as a Blob, and throws the API error on a miss', async () => {
    const { fetch } = recorder(() => new Response('bytes', { headers: { 'content-type': 'text/plain' } }))
    const blob = await new PhiloClient({ fetch }).leads.attachments.download(3, 9)
    await expect(blob.text()).resolves.toBe('bytes')

    const missing = recorder(() => json({ error: 'attachment_not_found' }, 404))
    await expect(new PhiloClient({ fetch: missing.fetch }).leads.attachments.download(3, 9)).rejects.toMatchObject({
      status: 404,
      code: 'attachment_not_found',
    })
  })

  it('builds the lead query from only the filters that were given', async () => {
    const { calls, fetch } = recorder(() => json({ leads: [], total: 0, limit: 5, offset: 0 }))
    const client = new PhiloClient({ fetch })
    await client.leads.list({ isSpam: false, stageId: 2, search: '  ', limit: 5, createdAfter: new Date(0) })
    await client.leads.list()
    expect(calls[0]?.url).toBe(
      '/api/v1/leads?spam=false&stage=2&createdAfter=1970-01-01T00%3A00%3A00.000Z&limit=5',
    )
    expect(calls[1]?.url).toBe('/api/v1/leads')
  })

  it('sends the timer filters and sort — ADR-0014', async () => {
    const { calls, fetch } = recorder(() => json({ leads: [], total: 0, limit: 50, offset: 0 }))
    await new PhiloClient({ fetch }).leads.list({ inStageOver: 48, noContactOver: 24, sort: 'lastContact', order: 'asc' })
    expect(calls[0]?.url).toBe('/api/v1/leads?inStageOver=48&noContactOver=24&sort=lastContact&order=asc')
  })

  it('pages a lead\'s timeline, narrowed to the types given', async () => {
    const { calls, fetch } = recorder(() => json({ events: [], total: 0, limit: 10, offset: 0 }))
    const client = new PhiloClient({ fetch })
    await client.leads.events(4, { types: ['note_added', 'stage_changed'], limit: 10, offset: 20 })
    await client.leads.events(4, { types: [] })
    expect(calls[0]?.url).toBe('/api/v1/leads/4/events?types=note_added%2Cstage_changed&limit=10&offset=20')
    expect(calls[1]?.url).toBe('/api/v1/leads/4/events')
  })

  it('adds a plain note from a string, and a contact note with its time', async () => {
    const { calls, fetch } = recorder(() => json({ lead: { id: 3 } }))
    const client = new PhiloClient({ fetch })
    await client.leads.addNote(3, 'Plain.')
    await client.leads.addNote(3, { note: 'Called.', contact: 'call', contactedAt: new Date(0) })
    await client.leads.addNote(3, { note: 'Met.', contact: 'meeting', contactedAt: '2026-12-01' })
    expect(calls.map((call) => JSON.parse(String(call.init?.body)))).toEqual([
      { note: 'Plain.' },
      { note: 'Called.', contact: 'call', contactedAt: '1970-01-01T00:00:00.000Z' },
      { note: 'Met.', contact: 'meeting', contactedAt: '2026-12-01' },
    ])
  })

  it('sends typed-field filters, the issue filter and a field sort — ADR-0014', async () => {
    const { calls, fetch } = recorder(() => json({ leads: [], total: 0, limit: 50, offset: 0 }))
    await new PhiloClient({ fetch }).leads.list({
      funnelId: 2,
      fields: [
        { key: 'cdl_class', equals: 'A' },
        { key: 'years', gte: 2 },
        { key: 'start', lte: '2027-01-01' },
        { key: 'endorsements', in: ['hazmat', 'tanker'] },
        { key: 'notes', empty: true },
      ],
      fieldIssues: true,
      sortField: 'years',
      sort: 'created',
    })
    const url = new URL(calls[0]!.url, 'http://x')
    expect([...url.searchParams]).toEqual([
      ['funnel', '2'],
      ['f.cdl_class', 'A'],
      ['f.years.gte', '2'],
      ['f.start.lte', '2027-01-01'],
      ['f.endorsements.in', 'hazmat,tanker'],
      ['f.notes.empty', 'true'],
      ['fieldIssues', 'true'],
      ['sort', 'field:years'],
    ])
  })

  it('manages a funnel\'s fields', async () => {
    const { calls, fetch } = recorder(() => json({ field: { id: 9 }, fields: [], filled: 1, issues: 0 }))
    const fields = new PhiloClient({ fetch }).funnels.fields
    await fields.list(2)
    await fields.create(2, { key: 'cdl_class', label: 'CDL class', type: 'select', options: ['A', 'B'] })
    await fields.update(2, 9, { label: 'Licence class' })
    await fields.reorder(2, [9])
    await fields.delete(2, 9)
    await expect(fields.fillFromIntake(2, 9)).resolves.toMatchObject({ filled: 1, issues: 0 })
    expect(calls.map((call) => `${call.init?.method ?? 'GET'} ${call.url}`)).toEqual([
      'GET /api/v1/funnels/2/fields',
      'POST /api/v1/funnels/2/fields',
      'PATCH /api/v1/funnels/2/fields/9',
      'POST /api/v1/funnels/2/fields/reorder',
      'DELETE /api/v1/funnels/2/fields/9',
      'POST /api/v1/funnels/2/fields/9/fill',
    ])
  })

  it('sends the checklist filters and manages a funnel\'s checklist — ADR-0014', async () => {
    const { calls, fetch } = recorder(() => json({ leads: [], total: 0, limit: 50, offset: 0, item: { id: 4 }, items: [] }))
    const client = new PhiloClient({ fetch })
    await client.leads.list({ funnelId: 2, checklist: 'flag', checks: [{ key: 'licence', result: 'pass' }] })
    expect([...new URL(calls[0]!.url, 'http://x').searchParams]).toEqual([
      ['funnel', '2'],
      ['checklist', 'flag'],
      ['check.licence', 'pass'],
    ])
    const checklist = client.funnels.checklist
    await checklist.list(2)
    await checklist.create(2, { key: 'licence', question: 'Valid licence?' })
    await checklist.update(2, 4, { question: 'Licence?' })
    await checklist.reorder(2, [4])
    await checklist.delete(2, 4)
    expect(calls.slice(1).map((call) => `${call.init?.method ?? 'GET'} ${call.url}`)).toEqual([
      'GET /api/v1/funnels/2/checklist',
      'POST /api/v1/funnels/2/checklist',
      'PATCH /api/v1/funnels/2/checklist/4',
      'POST /api/v1/funnels/2/checklist/reorder',
      'DELETE /api/v1/funnels/2/checklist/4',
    ])
  })

  it('manages a funnel\'s stage-timer rules — ADR-0014', async () => {
    const { calls, fetch } = recorder(() => json({ rule: { id: 3 }, rules: [], total: 0, leads: [] }))
    const rules = new PhiloClient({ fetch }).funnels.rules
    await rules.list(2)
    await rules.create(2, { fromStageId: 1, condition: 'no_contact', hours: 48, toStageId: 5 })
    await rules.preview(2, 3, { hours: 24 })
    await rules.enable(2, 3, 7)
    await rules.update(2, 3, { enabled: false })
    await rules.delete(2, 3)
    expect(calls.map((call) => `${call.init?.method ?? 'GET'} ${call.url}`)).toEqual([
      'GET /api/v1/funnels/2/rules',
      'POST /api/v1/funnels/2/rules',
      'POST /api/v1/funnels/2/rules/3/preview',
      'POST /api/v1/funnels/2/rules/3/enable',
      'PATCH /api/v1/funnels/2/rules/3',
      'DELETE /api/v1/funnels/2/rules/3',
    ])
    expect(JSON.parse(String(calls[3]!.init?.body))).toEqual({ expectedCount: 7 })
  })

  it('throws ApiError with the code, detail and retry hint the server sent', async () => {
    const { fetch } = recorder(() => json({ error: 'send_failed', detail: '535 nope', retryAfterSeconds: 4 }, 502))
    const failure = await new PhiloClient({ fetch }).emailSettings.sendTest('a@example.com').catch((e) => e)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure).toMatchObject({ status: 502, code: 'send_failed', detail: '535 nope', retryAfterSeconds: 4 })
  })

  it('keeps the other fields of an error body on extra', async () => {
    const { fetch } = recorder(() => json({ error: 'preview_changed', count: 3 }, 409))
    const failure = await new PhiloClient({ fetch }).funnels.rules.enable(1, 2, 1).catch((e) => e)
    expect(failure).toMatchObject({ status: 409, code: 'preview_changed', extra: { count: 3 } })
  })

  it('leaves the code empty for a non-JSON error body', async () => {
    const { fetch } = recorder(() => new Response('<html>bad gateway</html>', { status: 401 }))
    const failure = await new PhiloClient({ fetch }).auth.session().catch((e) => e)
    expect(failure).toMatchObject({ status: 401, code: '' })
    expect(isUnauthorized(failure)).toBe(true)
  })

  it('tells an admin-only refusal apart from other 403s', async () => {
    const adminOnly = await new PhiloClient({ fetch: recorder(() => json({ error: 'admin_required' }, 403)).fetch })
      .webhooks.list()
      .catch((e) => e)
    expect(isAdminRequired(adminOnly)).toBe(true)
    expect(isUnauthorized(adminOnly)).toBe(false)
    const other = await new PhiloClient({ fetch: recorder(() => json({ error: 'insufficient_scope' }, 403)).fetch })
      .webhooks.list()
      .catch((e) => e)
    expect(isAdminRequired(other)).toBe(false)
  })

  it('keeps the challenge of a refusal, and tells a token that lets nobody in apart', async () => {
    const challenge = 'Bearer realm="philo", error="insufficient_scope", scope="crm:user"'
    const respond = (code: string) => () =>
      new Response(JSON.stringify({ error: code }), {
        status: 403,
        headers: { 'content-type': 'application/json', 'www-authenticate': challenge },
      })
    const scope = await new PhiloClient({ fetch: recorder(respond('insufficient_scope')).fetch }).auth.session().catch((e) => e)
    expect(scope).toMatchObject({ status: 403, code: 'insufficient_scope', challenge })
    expect(isAccessDenied(scope)).toBe(true)
    const disabled = await new PhiloClient({ fetch: recorder(respond('account_disabled')).fetch }).auth.session().catch((e) => e)
    expect(isAccessDenied(disabled)).toBe(true)
    const adminOnly = await new PhiloClient({ fetch: recorder(respond('admin_required')).fetch }).auth.session().catch((e) => e)
    expect(isAccessDenied(adminOnly)).toBe(false)
    const plain = await new PhiloClient({ fetch: recorder(() => json({ error: 'not_found' }, 404)).fetch }).auth.session().catch((e) => e)
    expect(plain.challenge).toBeUndefined()
  })

  it('returns the role with the principal', async () => {
    const principal = { user: { id: 1, email: 'a@example.com', name: null, role: 'user' }, role: 'user', actor: 'api_key:3' }
    const { fetch } = recorder(() => json(principal))
    await expect(new PhiloClient({ fetch }).auth.principal()).resolves.toEqual(principal)
  })

  it('deletes a lead', async () => {
    const { calls, fetch } = recorder(() => new Response(null, { status: 204 }))
    await expect(new PhiloClient({ fetch }).leads.delete(4)).resolves.toBeUndefined()
    expect(calls[0]?.url).toBe('/api/v1/leads/4')
    expect(calls[0]?.init?.method).toBe('DELETE')
  })

  it('treats 204 as an empty success', async () => {
    const { fetch } = recorder(() => new Response(null, { status: 204 }))
    await expect(new PhiloClient({ fetch }).apiKeys.revoke(1)).resolves.toBeUndefined()
  })

  it('encodes template triggers into the path', async () => {
    const { calls, fetch } = recorder(() => json({ template: {} }))
    await new PhiloClient({ fetch }).emailTemplates.get('a/b')
    expect(calls[0]?.url).toBe('/api/v1/settings/email/templates/a%2Fb')
  })

  it('points the template preview frame at the server, wherever it is', () => {
    expect(new PhiloClient().emailTemplates.previewFrameUrl()).toBe('/api/email-preview')
    expect(new PhiloClient({ baseUrl: 'https://api.example.com/' }).emailTemplates.previewFrameUrl()).toBe(
      'https://api.example.com/api/email-preview',
    )
  })

  it('scopes stages, templates and leads to a funnel when one is named', async () => {
    const { calls, fetch } = recorder(() => json({ stages: [], templates: [], template: {}, leads: [] }))
    const client = new PhiloClient({ fetch })
    await client.stages.list(undefined, 4)
    await client.stages.reorder([1, 2], 4)
    await client.emailTemplates.list(undefined, 4)
    await client.emailTemplates.update('new_lead_ack', { subject: 'Hi' }, 4)
    await client.leads.list({ funnelId: 4 })
    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/stages?funnel=4',
      '/api/v1/stages/reorder?funnel=4',
      '/api/v1/settings/email/templates?funnel=4',
      '/api/v1/settings/email/templates/new_lead_ack?funnel=4',
      '/api/v1/leads?funnel=4',
    ])
  })

  it('manages funnels', async () => {
    const { calls, fetch } = recorder(() => json({ funnel: { id: 2 }, funnels: [] }))
    const client = new PhiloClient({ fetch })
    expect(await client.funnels.create('Sales')).toEqual({ id: 2 })
    await client.funnels.update(2, { notifyRecipients: [] })
    await client.funnels.delete(2)
    expect(calls.map((call) => `${call.init?.method} ${call.url}`)).toEqual([
      'POST /api/v1/funnels',
      'PATCH /api/v1/funnels/2',
      'DELETE /api/v1/funnels/2',
    ])
  })

  it('looks up the global fetch per call', async () => {
    const client = new PhiloClient()
    const stub = vi.fn(async () => json({ name: 'philo', version: '9.9.9' }))
    vi.stubGlobal('fetch', stub)
    expect(await client.version()).toEqual({ name: 'philo', version: '9.9.9' })
    expect(stub).toHaveBeenCalledOnce()
  })
})

/** A response whose body arrives in exactly these chunks. */
function chunked(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } })
}

describe('push.live', () => {
  const NOTIFICATION = { title: 'New lead: Dana', body: 'dana@example.com', navigate: 'https://philo.example.com/leads/4', tag: 'philo-lead-4' }

  it('hands over each lead event, however the bytes are split, and skips comments', async () => {
    const event = `event: lead\ndata: ${JSON.stringify(NOTIFICATION)}\n\n`
    const { calls, fetch } = recorder(() =>
      chunked([': connected\n\n', event.slice(0, 17), event.slice(17), ': keep-alive\r\n\r\n', event]),
    )
    const received: unknown[] = []

    await new PhiloClient({ fetch, accessToken: () => 'tok' }).push.live((notification) => received.push(notification))

    expect(received).toEqual([NOTIFICATION, NOTIFICATION])
    expect(calls[0]?.url).toBe('/api/v1/push/live')
    expect(header(calls[0], 'authorization')).toBe('Bearer tok')
    expect(header(calls[0], 'accept')).toBe('text/event-stream')
  })

  it('ignores events it does not know', async () => {
    const { fetch } = recorder(() => chunked(['event: something-new\ndata: {}\n\n']))
    const received: unknown[] = []

    await new PhiloClient({ fetch }).push.live((notification) => received.push(notification))

    expect(received).toEqual([])
  })

  it('throws the API error for a refused stream', async () => {
    const { fetch } = recorder(() => json({ error: 'unauthorized' }, 401))

    const failure = new PhiloClient({ fetch }).push.live(() => undefined)

    await expect(failure).rejects.toSatisfy(isUnauthorized)
  })
})

describe('events.stream', () => {
  const CHANGE = { id: 'e1', type: 'lead.deleted', occurredAt: '2026-10-25T00:00:00.000Z', actor: 'user:1', funnelId: 2, data: { leadId: 4 } }

  it('hands over every change, scoped to a funnel when asked', async () => {
    const event = `event: lead.deleted\ndata: ${JSON.stringify(CHANGE)}\n\n`
    const { calls, fetch } = recorder(() => chunked([': connected\n\n', event.slice(0, 9), event.slice(9)]))
    const received: unknown[] = []

    await new PhiloClient({ fetch, accessToken: () => 'tok' }).events.stream((change) => received.push(change), undefined, 2)

    expect(received).toEqual([CHANGE])
    expect(calls[0]?.url).toBe('/api/v1/events?funnel=2')
    expect(header(calls[0], 'authorization')).toBe('Bearer tok')
  })
})

describe('webhooks', () => {
  it('creates with the url, scope and types given, and answers the secret', async () => {
    const answer = { webhook: { id: 1 }, secret: 'whsec_x' }
    const { calls, fetch } = recorder(() => json(answer, 201))

    const created = await new PhiloClient({ fetch }).webhooks.create({
      url: 'https://hooks.example.com/',
      funnelId: 2,
      events: ['lead.created'],
    })

    expect(created).toEqual(answer)
    expect(calls[0]?.url).toBe('/api/v1/webhooks')
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      url: 'https://hooks.example.com/',
      funnelId: 2,
      events: ['lead.created'],
    })
  })

  it('sets the auth header with a PATCH and answers the webhook', async () => {
    const webhook = { id: 3, authHeaderName: 'Authorization' }
    const { calls, fetch } = recorder(() => json({ webhook }))

    const updated = await new PhiloClient({ fetch }).webhooks.update(3, {
      authHeader: { name: 'Authorization', value: 'Bearer x' },
    })

    expect(updated).toEqual(webhook)
    expect(calls[0]?.url).toBe('/api/v1/webhooks/3')
    expect(calls[0]?.init?.method).toBe('PATCH')
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ authHeader: { name: 'Authorization', value: 'Bearer x' } })
  })

  it('answers the outcome of a test', async () => {
    const delivery = { at: 'now', status: 500, ok: false, error: 'HTTP 500' }
    const { calls, fetch } = recorder(() => json({ delivery }))

    expect(await new PhiloClient({ fetch }).webhooks.test(3)).toEqual(delivery)
    expect(calls[0]?.url).toBe('/api/v1/webhooks/3/test')
    expect(calls[0]?.init?.method).toBe('POST')
  })
})

describe('people and account — ADR-0012', () => {
  it('calls the people routes with the right method and body', async () => {
    const person = { id: 2, name: null, email: 'sam@example.com', role: 'user', status: 'invited' }
    const { calls, fetch } = recorder(() => json({ user: person, inviteUrl: 'u', expiresAt: 'e', resetUrl: 'r' }))
    const client = new PhiloClient({ baseUrl: 'https://philo.example.com', fetch })

    await client.users.invite({ email: 'sam@example.com', role: 'user' })
    expect(await client.users.update(2, { disabled: true })).toEqual(person)
    await client.users.reinvite(2)
    await client.users.resetLink(2)
    expect(calls.map((call) => [call.init?.method, call.url])).toEqual([
      ['POST', 'https://philo.example.com/api/v1/users'],
      ['PATCH', 'https://philo.example.com/api/v1/users/2'],
      ['POST', 'https://philo.example.com/api/v1/users/2/invite'],
      ['POST', 'https://philo.example.com/api/v1/users/2/reset-link'],
    ])
    expect(JSON.parse(calls[1]!.init!.body as string)).toEqual({ disabled: true })
  })

  it('reads and changes your own account', async () => {
    const account = { id: 2, name: 'Sam', email: 'sam@example.com', role: 'user', managedByIdp: false }
    const { calls, fetch } = recorder(() => json({ account }))
    const client = new PhiloClient({ baseUrl: 'https://philo.example.com', fetch })
    expect(await client.account.get()).toEqual(account)
    expect(await client.account.update({ name: 'Sam' })).toEqual(account)

    const changed = recorder(() => new Response(null, { status: 204 }))
    await new PhiloClient({ baseUrl: 'https://philo.example.com', fetch: changed.fetch }).account.changePassword('old', 'new')
    expect(changed.calls[0]?.url).toBe('https://philo.example.com/api/v1/account/password')
    expect(JSON.parse(changed.calls[0]!.init!.body as string)).toEqual({ currentPassword: 'old', newPassword: 'new' })
    expect(calls[1]?.init?.method).toBe('PATCH')
  })
})
