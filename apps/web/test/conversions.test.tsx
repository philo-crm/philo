import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ConversionConnection } from '../src/api.ts'
import { FunnelSettings } from '../src/FunnelSettings.tsx'
import { installFakeApi } from './support/fake-api.ts'

function metaConnection(overrides: Partial<ConversionConnection> = {}): ConversionConnection {
  return {
    id: 1,
    funnelId: 1,
    provider: 'meta',
    enabled: false,
    config: { datasetId: '987654321', testEventCode: '' },
    hasSecret: true,
    credentialLabel: null,
    stageEvents: [],
    clickIdKeys: {},
    sendContact: true,
    requirePlatformId: true,
    consentKey: '',
    phoneCountryCode: '',
    actor: 'user:1',
    createdAt: '2026-07-01T12:00:00.000Z',
    lastOutcome: null,
    sentSinceBoot: 0,
    skippedSinceBoot: 0,
    ...overrides,
  }
}

describe('funnel ad tracking settings', () => {
  it('connects Meta off, without ever showing the token back', async () => {
    const api = installFakeApi()
    render(<FunnelSettings section="tracking" onSessionExpired={vi.fn()} />)
    const form = await screen.findByRole('form', { name: 'Connect Meta' })
    fireEvent.change(within(form).getByLabelText('Dataset ID'), { target: { value: '987654321' } })
    fireEvent.change(within(form).getByLabelText('Access token'), { target: { value: 'EAA-secret' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Connect' }))

    expect(await screen.findByText('Connected to Meta. Pick the stages to report, then turn it on.')).toBeDefined()
    expect(api.conversions).toMatchObject([{ provider: 'meta', enabled: false, config: { datasetId: '987654321' } }])
    expect(api.conversionSecrets[1]).toBe('EAA-secret')
    expect(await screen.findByText(/Meta/, { selector: 'strong' })).toBeDefined()
    expect(document.body.textContent).not.toContain('EAA-secret')
    const token = screen.getByLabelText(/^Access token/) as HTMLInputElement
    expect(token.value).toBe('')
    expect(token.placeholder).toBe('Saved. Enter a new one to replace it.')
  })

  it('saves the stages, names and matching settings', async () => {
    const api = installFakeApi({ conversions: [metaConnection()] })
    render(<FunnelSettings section="tracking" onSessionExpired={vi.fn()} />)
    const form = await screen.findByRole('form', { name: 'Meta settings' })
    fireEvent.click(within(form).getByLabelText('Contacted'))
    fireEvent.change(within(form).getByLabelText('Event name for Contacted'), { target: { value: 'QualifiedLead' } })
    fireEvent.click(within(form).getByLabelText('Closed'))
    fireEvent.change(within(form).getByLabelText(/^Form field with the Meta lead ID/), { target: { value: 'meta_lead_id' } })
    fireEvent.change(within(form).getByLabelText(/^Phone country code/), { target: { value: '1' } })
    fireEvent.click(within(form).getByLabelText(/Only send leads that came from Meta/))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Saved.')).toBeDefined()
    expect(api.conversions[0]).toMatchObject({
      stageEvents: [
        { stageId: 2, eventName: 'QualifiedLead' },
        { stageId: 3, eventName: 'Closed' },
      ],
      clickIdKeys: { lead_id: 'meta_lead_id', fbc: '' },
      phoneCountryCode: '1',
      requirePlatformId: false,
      hasSecret: true,
    })
    const patch = api.calls.find((call) => call.method === 'PATCH')!.body as Record<string, unknown>
    expect(patch).not.toHaveProperty('secret')
  })

  it('turns on only after saying what will be shared', async () => {
    const api = installFakeApi({ conversions: [metaConnection({ stageEvents: [{ stageId: 2, eventName: 'Contacted' }] })] })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(<FunnelSettings section="tracking" onSessionExpired={vi.fn()} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('SHA-256 hashes of the email and phone'))
    expect(api.conversions[0]!.enabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }))
    expect(await screen.findByText(/Meta tracking is on/)).toBeDefined()
    expect(api.conversions[0]!.enabled).toBe(true)

    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
    expect(await screen.findByText('Meta tracking turned off.')).toBeDefined()
    expect(api.conversions[0]!.enabled).toBe(false)
  })

  it('says why it cannot turn on without a stage', async () => {
    installFakeApi({ conversions: [metaConnection()] })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<FunnelSettings section="tracking" onSessionExpired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }))
    expect(await screen.findByText('It needs an access token and at least one stage before it can be on.')).toBeDefined()
  })

  it('tests the connection and shows how it went', async () => {
    installFakeApi({
      conversions: [metaConnection()],
      conversionTestResult: { at: '2026-07-01T12:00:00.000Z', status: 400, ok: false, error: 'HTTP 400: Invalid OAuth access token' },
    })
    render(<FunnelSettings section="tracking" onSessionExpired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }))
    expect(await screen.findByText('Test failed: HTTP 400: Invalid OAuth access token.')).toBeDefined()
  })

  it('warns that a new dataset clears the saved token', async () => {
    installFakeApi({ conversions: [metaConnection()] })
    render(<FunnelSettings section="tracking" onSessionExpired={vi.fn()} />)
    const form = await screen.findByRole('form', { name: 'Meta settings' })
    fireEvent.change(within(form).getByLabelText('Dataset ID'), { target: { value: '111' } })
    expect(within(form).getByText('A new dataset needs its own access token. The saved one will be cleared.')).toBeDefined()
  })

  it('disconnects after a confirm', async () => {
    const api = installFakeApi({ conversions: [metaConnection()] })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<FunnelSettings section="tracking" onSessionExpired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByText('Disconnected from Meta.')).toBeDefined()
    expect(api.conversions).toEqual([])
    expect(await screen.findByRole('form', { name: 'Connect Meta' })).toBeDefined()
  })
})
