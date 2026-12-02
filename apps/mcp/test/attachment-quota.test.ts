import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { Hono } from 'hono'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { createApiKey } from '../../../packages/server/src/auth/api-keys.ts'
import { MAX_ATTACHMENT_BYTES } from '../../../packages/server/src/leads/attachments.ts'
import {
  ATTACHMENT_BUSY_ERROR,
  ATTACHMENT_QUOTA_ERROR,
  MAX_CONCURRENT_ATTACHMENT_UPLOADS,
  MAX_INSTANCE_ATTACHMENT_BYTES,
} from '../../../packages/server/test/attachment-quota.ts'
import {
  cleanupTestApps,
  createPerson,
  createTestApp as createServerTestApp,
  operatorAuth,
  setupAdmin,
  withServer,
  TEST_PUBLIC_BASE_URL,
  type TestApp,
} from '../../../packages/server/test/support/app.ts'
import { createMcpApp } from '../src/app.ts'

afterEach(() => {
  cleanupTestApps()
})

/**
 * Standalone's wiring: the MCP app and the API in one process, MCP reaching
 * the API through the server's own request handling.
 */
function createTestApp(): TestApp {
  const server = createServerTestApp()
  const mcp = createMcpApp({
    apiBaseUrl: TEST_PUBLIC_BASE_URL,
    publicUrl: `${TEST_PUBLIC_BASE_URL}/mcp`,
    fetch: (input, init) => server.app.request(input, init),
  })
  const app = new Hono()
  app.route('/', mcp)
  app.route('/', server.app)
  return { ...server, app: app as unknown as TestApp['app'] }
}

interface CountRow {
  n: number
}

function storedBytes(testApp: TestApp): number {
  const row = testApp.db.$client
    .prepare('SELECT coalesce(sum(length(data)), 0) AS n FROM lead_attachment_blobs')
    .get() as CountRow
  return row.n
}

async function setup() {
  const testApp = createTestApp()
  await setupAdmin(testApp)
  const userId = createPerson(testApp, { email: 'worker@example.com', role: 'user' })
  const authorization = operatorAuth(testApp, userId)
  const key = createApiKey(testApp.db, userId, 'worker').key
  return { testApp, authorization, key }
}

async function createLead(testApp: TestApp, authorization: string, email: string): Promise<number> {
  const res = await testApp.app.request('/api/v1/leads', {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  })
  if (res.status !== 201) throw new Error(`create lead failed: ${res.status} ${await res.text()}`)
  const body = (await res.json()) as { lead: { id: number } }
  return body.lead.id
}

async function uploadFile(testApp: TestApp, authorization: string, id: number, filename: string): Promise<void> {
  const res = await testApp.app.request(`/api/v1/leads/${id}/attachments?filename=${filename}`, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/octet-stream' },
    body: new Uint8Array(MAX_ATTACHMENT_BYTES).fill(1),
  })
  if (res.status !== 201) throw new Error(`upload failed: ${res.status} ${await res.text()}`)
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolvePromise!: () => void
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve
  })
  return { promise, resolve: () => resolvePromise() }
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for in-flight MCP bodies')
    await sleep(10)
  }
}

async function withMcp<T>(
  testApp: TestApp,
  key: string,
  body: (call: (name: string, args: Record<string, unknown>) => Promise<{ isError: boolean; data: Record<string, unknown> }>) => Promise<T>,
): Promise<T> {
  return withServer(testApp, async (baseUrl) => {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    })
    const client = new Client({ name: 'philo-tests', version: '0' })
    await client.connect(transport as unknown as Transport)
    try {
      return await body(async (name, args) => {
        const result = await client.callTool({ name, arguments: args })
        const [first] = result.content as { type: string; text: string }[]
        if (first?.type !== 'text') throw new Error(`${name} answered with no text content`)
        return { isError: result.isError === true, data: JSON.parse(first.text) as Record<string, unknown> }
      })
    } finally {
      await client.close()
    }
  })
}

describe('attachment uploads through MCP', () => {
  it('refuses add_lead_attachment once the instance cap is reached and stores nothing', async () => {
    const { testApp, authorization, key } = await setup()
    const leadA = await createLead(testApp, authorization, 'a@example.com')
    const leadB = await createLead(testApp, authorization, 'b@example.com')
    // Two files fill lead A. The third fills the instance while lead B is still under its own cap.
    await uploadFile(testApp, authorization, leadA, 'a1.bin')
    await uploadFile(testApp, authorization, leadA, 'a2.bin')
    await uploadFile(testApp, authorization, leadB, 'b1.bin')
    expect(storedBytes(testApp)).toBe(MAX_INSTANCE_ATTACHMENT_BYTES)

    const before = storedBytes(testApp)
    const added = await withMcp(testApp, key, (call) =>
      call('add_lead_attachment', {
        leadId: leadB,
        filename: 'one-more.bin',
        contentType: 'application/octet-stream',
        data: Buffer.from([1]).toString('base64'),
      }),
    )
    expect(added).toEqual({ isError: true, data: { error: ATTACHMENT_QUOTA_ERROR } })
    expect(storedBytes(testApp)).toBe(before)
  }, 60_000)

  it('buffers only two MCP bodies at a time and refuses the rest unread', async () => {
    const { testApp, key } = await setup()
    expect(MAX_CONCURRENT_ATTACHMENT_UPLOADS).toBe(2)
    const gate = deferred()
    const pulls: string[] = []
    const held = (name: string) => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls.push(name)
          return gate.promise.then(() => {
            controller.enqueue(new Uint8Array([1]))
            controller.close()
          })
        },
      })
      return testApp.app.request('/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          'content-length': '1',
        },
        body,
        duplex: 'half',
      })
    }
    const first = held('a')
    const second = held('b')
    let thirdPulls = 0
    let third: Promise<Response> | undefined
    try {
      await until(() => pulls.length >= 2)
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          thirdPulls += 1
          controller.enqueue(new Uint8Array([1]))
          controller.close()
        },
      })
      third = testApp.app.request('/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          'content-length': '1',
        },
        body,
        duplex: 'half',
      })
      const outcome = await Promise.race([
        third.then((res) => ({ kind: 'response' as const, res })),
        sleep(1_000).then(() => ({ kind: 'blocked' as const })),
      ])
      expect(outcome.kind).toBe('response')
      if (outcome.kind !== 'response') return
      expect(outcome.res.status).toBe(429)
      await expect(outcome.res.json()).resolves.toEqual({ error: ATTACHMENT_BUSY_ERROR })
      expect(thirdPulls).toBe(0)
    } finally {
      gate.resolve()
      await Promise.allSettled([first, second, ...(third === undefined ? [] : [third])])
    }
  }, 30_000)
})
