import { serve, type ServerType } from '@hono/node-server'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PREFLIGHT_SLACK_MS,
  preflightHeaderValue,
  sendPreflight,
} from '../../../packages/server/test/support/preflight.ts'
import { createMcpApp, PROTECTED_RESOURCE_METADATA_PATH } from '../src/app.ts'

/**
 * The agent metadata document is public and mounted with `cors()` and no
 * allow-headers list, the same split as the OAuth preflights. This assertion
 * fails while a long run of spaces and no comma in
 * `Access-Control-Request-Headers` still costs the quadratic gap.
 */
describe('MCP protected-resource preflight', () => {
  let server: ServerType | undefined

  afterEach(async () => {
    const running = server
    server = undefined
    if (running !== undefined) {
      await new Promise<void>((resolve) => running.close(() => resolve()))
    }
  })

  it('stays within the cost of a linear header split', async () => {
    const mcp = createMcpApp({
      apiBaseUrl: 'http://127.0.0.1:9',
      publicUrl: 'http://127.0.0.1:9/mcp',
    })
    const { port } = await new Promise<{ port: number }>((resolve) => {
      const started = serve({ fetch: mcp.fetch, port: 0, hostname: '127.0.0.1' }, (info) => {
        resolve({ port: info.port })
      })
      server = started
    })
    const baseUrl = `http://127.0.0.1:${port}`
    const comma = await sendPreflight(baseUrl, PROTECTED_RESOURCE_METADATA_PATH, preflightHeaderValue(true))
    const plain = await sendPreflight(baseUrl, PROTECTED_RESOURCE_METADATA_PATH, preflightHeaderValue(false))
    expect(comma.status).toBe('HTTP/1.1 204 No Content')
    expect(plain.status).toBe('HTTP/1.1 204 No Content')
    expect(plain.ms - comma.ms).toBeLessThan(PREFLIGHT_SLACK_MS)
  })
})
