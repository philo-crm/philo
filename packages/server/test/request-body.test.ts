import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { declaredLength, discardUnreadBody, readCapped } from '../src/request-body.ts'

/** A body of `chunks`, each produced only when read, counting the reads. */
function pulled(chunks: Uint8Array[]): { body: ReadableStream<Uint8Array>; pulls: () => number } {
  let pulls = 0
  const queue = [...chunks]
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls += 1
        const next = queue.shift()
        if (next === undefined) controller.close()
        else controller.enqueue(next)
      },
    },
    { highWaterMark: 0 },
  )
  return { body, pulls: () => pulls }
}

const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill)

describe('readCapped', () => {
  it('answers an empty buffer for no body at all', async () => {
    const data = await readCapped(null, 10)
    expect(data).toBeInstanceOf(Buffer)
    expect(data?.byteLength).toBe(0)
  })

  it('joins every chunk of a body within the cap, in order', async () => {
    const { body } = pulled([bytes(3, 1), bytes(2, 2), bytes(1, 3)])
    const data = await readCapped(body, 10)
    expect(data && [...data]).toEqual([1, 1, 1, 2, 2, 3])
  })

  it('accepts a body of exactly the cap', async () => {
    const { body } = pulled([bytes(4), bytes(6)])
    const data = await readCapped(body, 10)
    expect(data?.byteLength).toBe(10)
  })

  it('refuses one byte over the cap', async () => {
    const { body } = pulled([bytes(4), bytes(7)])
    expect(await readCapped(body, 10)).toBeUndefined()
  })

  it('stops reading at the chunk that crosses the cap', async () => {
    const { body, pulls } = pulled([bytes(6), bytes(6), bytes(6), bytes(6)])
    expect(await readCapped(body, 10)).toBeUndefined()
    // The first two chunks only: nothing after the one that crossed was asked for.
    expect(pulls()).toBe(2)
  })

  it('refuses a cap of zero for any byte, and accepts an empty body', async () => {
    expect(await readCapped(pulled([bytes(1)]).body, 0)).toBeUndefined()
    expect((await readCapped(pulled([]).body, 0))?.byteLength).toBe(0)
  })

  it('passes on an error from the body, so the caller can release what it holds', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes(2))
        controller.error(new Error('client went away'))
      },
    })
    await expect(readCapped(body, 10)).rejects.toThrow('client went away')
  })
})

describe('declaredLength', () => {
  const app = new Hono()
  app.post('/', (c) => c.json({ declared: declaredLength(c) ?? null }))

  async function declared(headers: Record<string, string>): Promise<number | null> {
    // A Request built by hand keeps whatever headers it is given, as the
    // socket listener's does; `app.request(path, init)` would recompute them.
    const res = await app.fetch(new Request('http://localhost/', { method: 'POST', headers }))
    return ((await res.json()) as { declared: number | null }).declared
  }

  it('reads a plain Content-Length', async () => {
    expect(await declared({ 'content-length': '1234' })).toBe(1234)
    expect(await declared({ 'content-length': '0' })).toBe(0)
  })

  it('ignores a missing or malformed Content-Length', async () => {
    expect(await declared({})).toBeNull()
    expect(await declared({ 'content-length': '-1' })).toBeNull()
    expect(await declared({ 'content-length': '12abc' })).toBeNull()
    expect(await declared({ 'content-length': '1e3' })).toBeNull()
  })

  it('ignores Content-Length when Transfer-Encoding frames the body', async () => {
    expect(await declared({ 'content-length': '10', 'transfer-encoding': 'chunked' })).toBeNull()
  })
})

describe('discardUnreadBody', () => {
  it('cancels a body an in-process caller supplied, so its producer stops', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true
      },
    })
    const app = new Hono()
    app.post('/', (c) => {
      discardUnreadBody(c)
      return c.body(null, 204)
    })
    const res = await app.request('/', { method: 'POST', body, duplex: 'half' } as RequestInit)
    expect(res.status).toBe(204)
    await Promise.resolve()
    expect(cancelled).toBe(true)
  })

  it('leaves a socket body for the listener to drain', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true
      },
    })
    const app = new Hono()
    app.post('/', (c) => {
      discardUnreadBody(c)
      return c.body(null, 204)
    })
    const req = new Request('http://localhost/', { method: 'POST', body, duplex: 'half' } as RequestInit)
    const res = await app.fetch(req, { incoming: {} })
    expect(res.status).toBe(204)
    await Promise.resolve()
    expect(cancelled).toBe(false)
  })
})
