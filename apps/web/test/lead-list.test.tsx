import { fireEvent, render, screen, waitFor, waitForElementToBeRemoved, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LeadList } from '../src/LeadList.tsx'
import { installFakeApi, makeLead } from './support/fake-api.ts'

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()

/** Comfortably past the list's 250ms search debounce. */
const SETTLE_MS = 400

function leads() {
  return [
    makeLead({ id: 1, name: 'Dana Okafor', phone: '555-0100', fields: { endorsements: 'hazmat' } }),
    makeLead({ id: 2, name: 'Sam Reyes', stageId: 2, stageName: 'Contacted' }),
  ]
}

describe('LeadList', () => {
  it('lists leads with their contact details and stage', async () => {
    installFakeApi({ leads: leads() })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)

    expect(await screen.findByText('Dana Okafor')).toBeDefined()
    expect(screen.getByText('lead1@example.com · 555-0100')).toBeDefined()
    // Scoped to the table: the stage filter lists every stage name too.
    expect(within(screen.getByRole('table')).getByText('Contacted')).toBeDefined()
    expect(screen.getByText('2 leads')).toBeDefined()
  })

  it('searches the API rather than filtering what it already has', async () => {
    const api = installFakeApi({ leads: leads() })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)
    await screen.findByText('Sam Reyes')

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'hazmat' } })

    await waitForElementToBeRemoved(() => screen.queryByText('Sam Reyes'))
    expect(screen.getByText('Dana Okafor')).toBeDefined()
    const searched = api.calls.filter((call) => call.query.get('search') === 'hazmat')
    expect(searched.length).toBeGreaterThan(0)
    expect(searched[0]?.query.get('spam')).toBe('false')
  })

  it('filters by stage', async () => {
    const api = installFakeApi({ leads: leads() })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)
    await screen.findByText('Dana Okafor')

    fireEvent.change(await screen.findByLabelText('Stage'), { target: { value: '2' } })

    await waitForElementToBeRemoved(() => screen.queryByText('Dana Okafor'))
    expect(screen.getByText('Sam Reyes')).toBeDefined()
    expect(api.calls.some((call) => call.query.get('stage') === '2')).toBe(true)
  })

  it('shows time in stage and last contact, and filters by time without contact — ADR-0014', async () => {
    const api = installFakeApi({
      leads: [
        makeLead({ id: 1, name: 'Dana Okafor', stageEnteredAt: hoursAgo(30), lastContactAt: hoursAgo(2), lastReplyAt: hoursAgo(5) }),
        makeLead({ id: 2, name: 'Sam Reyes', stageEnteredAt: hoursAgo(24 * 9), lastContactAt: null }),
      ],
    })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)
    await screen.findByText('Dana Okafor')
    const table = within(screen.getByRole('table'))
    expect(table.getByText('30h')).toBeDefined()
    expect(table.getByText('2h ago')).toBeDefined()
    expect(table.getByText('9d')).toBeDefined()
    // Sam has neither a contact nor a reply; Dana replied five hours ago (ADR-0019).
    expect(table.getAllByText('None')).toHaveLength(2)
    expect(table.getByText('5h ago')).toBeDefined()

    fireEvent.change(screen.getByLabelText('Waiting'), { target: { value: 'noContact24' } })
    await waitForElementToBeRemoved(() => screen.queryByText('Dana Okafor'))
    expect(screen.getByText('Sam Reyes')).toBeDefined()
    expect(api.calls.some((call) => call.query.get('noContactOver') === '24')).toBe(true)

    fireEvent.change(screen.getByLabelText('Waiting'), { target: { value: 'noReply48' } })
    await waitFor(() => expect(api.calls.some((call) => call.query.get('noReplyOver') === '48')).toBe(true))

    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'longestInStage' } })
    await waitFor(() =>
      expect(api.calls.some((call) => call.query.get('sort') === 'stageEntered' && call.query.get('order') === 'asc')).toBe(true),
    )
  })

  it('promotes a quarantined lead out of the spam view', async () => {
    const api = installFakeApi({
      leads: [makeLead({ id: 3, name: 'Bot Submission', isSpam: true })],
    })
    render(<LeadList isSpam onSessionExpired={vi.fn()} />)
    await screen.findByText('Bot Submission')

    fireEvent.click(screen.getByRole('button', { name: 'Not spam' }))

    await waitForElementToBeRemoved(() => screen.queryByText('Bot Submission'))
    expect(api.leads[0]?.isSpam).toBe(false)
    expect(screen.getByText('Nothing is quarantined.')).toBeDefined()
  })

  it('pages through a list longer than one screenful', async () => {
    const many = Array.from({ length: 60 }, (_, index) => makeLead({ id: index + 1 }))
    const api = installFakeApi({ leads: many })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)

    expect(await screen.findByText('1–50 of 60')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Previous' }).hasAttribute('disabled')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(await screen.findByText('51–60 of 60')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(true)
    expect(api.calls.some((call) => call.query.get('offset') === '50')).toBe(true)
  })

  it('steps back a page when promoting empties the one being read', async () => {
    const many = Array.from({ length: 51 }, (_, index) => makeLead({ id: index + 1, isSpam: true }))
    installFakeApi({ leads: many })
    render(<LeadList isSpam onSessionExpired={vi.fn()} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
    expect(await screen.findByText('51–51 of 51')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Not spam' }))

    // The last row on page two is gone, so page two is gone with it — without
    // the step-back the reader would be left looking at an empty table.
    expect(await screen.findByText('Lead 1')).toBeDefined()
    expect(screen.getByText('50 leads')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
  })

  it('stays on the page being read once the debounce has settled', async () => {
    const many = Array.from({ length: 60 }, (_, index) => makeLead({ id: index + 1 }))
    installFakeApi({ leads: many })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)
    await screen.findByText('1–50 of 60')

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('51–60 of 60')

    // The search debounce must not fire on mount; if it does, it resets the
    // page under the reader a quarter-second after they turned it.
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    expect(screen.getByText('51–60 of 60')).toBeDefined()
  })

  it('labels the rows on screen, not the page being fetched', async () => {
    const many = Array.from({ length: 60 }, (_, index) => makeLead({ id: index + 1 }))
    const api = installFakeApi({ leads: many })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)
    await screen.findByText('1–50 of 60')

    let release: (() => void) | undefined
    api.hold = new Promise<void>((resolve) => {
      release = resolve
    })
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    // Page two is still in flight, so the label must still describe page one.
    expect(screen.getByText('1–50 of 60')).toBeDefined()
    api.hold = undefined
    release?.()
    expect(await screen.findByText('51–60 of 60')).toBeDefined()
  })

  it('says so when the funnel itself fails to load', async () => {
    installFakeApi({ leads: leads(), offline: /\/stages$/ })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)

    expect(await screen.findByRole('alert')).toBeDefined()
    // The leads themselves still arrived; it is the filter that is broken.
    expect(await screen.findByText('Dana Okafor')).toBeDefined()
  })

  it('does not fetch the funnel for a view that has no stage filter', async () => {
    const api = installFakeApi({ leads: [makeLead({ id: 3, isSpam: true })] })
    render(<LeadList isSpam onSessionExpired={vi.fn()} />)
    await screen.findByRole('button', { name: 'Not spam' })

    expect(api.calls.some((call) => call.path === '/api/v1/stages')).toBe(false)
  })

  it('hands back to the login screen when the session has expired', async () => {
    const onSessionExpired = vi.fn()
    installFakeApi({ leads: leads(), expired: true })
    render(<LeadList isSpam={false} onSessionExpired={onSessionExpired} />)

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalled())
  })

  it('filters by ad source and campaign through the API — ADR-0018', async () => {
    const api = installFakeApi({
      leads: [
        makeLead({ id: 1, name: 'Dana Okafor', attribution: { utmSource: 'Facebook', utmCampaign: 'winter' } }),
        makeLead({ id: 2, name: 'Sam Reyes', attribution: { utmSource: 'google', utmCampaign: 'winter' } }),
        makeLead({ id: 3, name: 'Kim Lee' }),
      ],
    })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)
    await screen.findByText('Kim Lee')

    fireEvent.change(screen.getByLabelText('Ad source'), { target: { value: ' facebook ' } })
    await waitForElementToBeRemoved(() => screen.queryByText('Sam Reyes'), { timeout: SETTLE_MS * 3 })
    expect(screen.getByText('Dana Okafor')).toBeDefined()
    expect(screen.queryByText('Kim Lee')).toBeNull()
    expect(api.calls.some((call) => call.query.get('utmSource') === 'facebook')).toBe(true)

    fireEvent.change(screen.getByLabelText('Ad source'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Campaign'), { target: { value: 'WINTER' } })
    expect(await screen.findByText('Sam Reyes', {}, { timeout: SETTLE_MS * 3 })).toBeDefined()
    expect(screen.queryByText('Kim Lee')).toBeNull()
    expect(api.calls.some((call) => call.query.get('utmCampaign') === 'WINTER' && !call.query.has('utmSource'))).toBe(true)
  })
})
