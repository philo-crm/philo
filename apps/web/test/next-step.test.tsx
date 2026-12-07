import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { formatNextStep } from '../src/format.ts'
import { Account } from '../src/Account.tsx'
import { LeadDetail } from '../src/LeadDetail.tsx'
import { LeadList } from '../src/LeadList.tsx'
import { noteNextStep, EMPTY_NOTE_NEXT_STEP } from '../src/LeadNextStep.tsx'
import { ScheduleSettings } from '../src/ScheduleSettings.tsx'
import { fakeNextStep, installFakeApi, makeLead, TEST_USER } from './support/fake-api.ts'

// ADR-0017 in the PWA: a column, a control on the lead, the follow-up view.

const DAY_MS = 86_400_000
const day = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)

describe('formatNextStep', () => {
  it('shows the wall-clock value as written, with the year only when it differs', () => {
    const now = new Date(2026, 11, 6)
    expect(formatNextStep('2026-12-08', now)).toContain('8')
    expect(formatNextStep('2026-12-08', now)).not.toContain('2026')
    expect(formatNextStep('2027-01-04', now)).toContain('2027')
    expect(formatNextStep('2026-12-08T14:00', now)).toMatch(/2:00|14:00/)
    expect(formatNextStep('not a date', now)).toBe('not a date')
  })
})

describe('noteNextStep', () => {
  const current = fakeNextStep(day(0), 'Call back')

  it('clears the current step by default, and replaces it when a date is given', () => {
    expect(noteNextStep(EMPTY_NOTE_NEXT_STEP, current)).toBeNull()
    expect(noteNextStep({ ...EMPTY_NOTE_NEXT_STEP, date: '2026-12-10', time: '09:30', note: ' Send forms ' }, current)).toEqual({
      at: '2026-12-10T09:30',
      note: 'Send forms',
    })
  })

  it('leaves it alone when unticked, and sends nothing when there is none', () => {
    expect(noteNextStep({ ...EMPTY_NOTE_NEXT_STEP, clear: false }, current)).toBeUndefined()
    expect(noteNextStep(EMPTY_NOTE_NEXT_STEP, null)).toBeUndefined()
  })
})

describe('the lead list', () => {
  it('shows each next step with an overdue or today badge', async () => {
    installFakeApi({
      leads: [
        makeLead({ id: 1, name: 'Late', nextStep: fakeNextStep(day(-2)) }),
        makeLead({ id: 2, name: 'Today', nextStep: fakeNextStep(day(0)) }),
        makeLead({ id: 3, name: 'Free' }),
      ],
    })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)
    const table = await screen.findByRole('table')
    await within(table).findByText('Late')

    const rows = within(table).getAllByRole('row')
    expect(rows[1]?.textContent).toContain('Overdue')
    expect(rows[2]?.textContent).toContain('Today')
    expect(rows[3]?.textContent).toContain('—')
  })

  it('the follow-up view asks for due steps, soonest first', async () => {
    const api = installFakeApi({
      leads: [makeLead({ id: 1, name: 'Late', nextStep: fakeNextStep(day(-1)) }), makeLead({ id: 2, name: 'Later', nextStep: fakeNextStep(day(4)) })],
    })
    render(<LeadList isSpam={false} followUps onSessionExpired={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: 'Follow-ups' })).toBeDefined()
    await screen.findByText('Late')
    expect(screen.queryByText('Later')).toBeNull()
    const call = api.calls.findLast((entry) => entry.path === '/api/v1/leads')
    expect(call?.query.get('nextStep')).toBe('due')
    expect(call?.query.get('sort')).toBe('nextStep')
    expect(call?.query.get('order')).toBe('asc')
  })

  it('says so when nothing is due', async () => {
    installFakeApi({ leads: [makeLead({ id: 1, name: 'Later', nextStep: fakeNextStep(day(4)) })] })
    render(<LeadList isSpam={false} followUps onSessionExpired={vi.fn()} />)
    expect(await screen.findByText(/Nothing is due/)).toBeDefined()
  })

  it('filters by next step from the search box', async () => {
    const api = installFakeApi({ leads: [makeLead({ id: 1, name: 'Free' })] })
    render(<LeadList isSpam={false} onSessionExpired={vi.fn()} />)
    await screen.findByText('Free')

    fireEvent.change(screen.getByRole('combobox', { name: 'Search' }), { target: { value: 'next:overdue' } })
    await waitFor(() => expect(api.calls.findLast((entry) => entry.path === '/api/v1/leads')?.query.get('nextStep')).toBe('overdue'))
  })
})

function renderDetail() {
  return render(<LeadDetail leadId={5} currentUserId={TEST_USER.id} onSessionExpired={vi.fn()} />)
}

describe('the lead', () => {
  it('sets a next step with a time and a note, and the timeline says when', async () => {
    const api = installFakeApi({ leads: [makeLead({ id: 5, name: 'Dana' })] })
    renderDetail()
    await screen.findByRole('heading', { name: 'Dana' })

    fireEvent.click(screen.getByRole('button', { name: 'Set a next step' }))
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: day(3) } })
    fireEvent.change(screen.getByLabelText('Time (optional)'), { target: { value: '14:00' } })
    fireEvent.change(screen.getByLabelText('What is owed'), { target: { value: 'Call about start date' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Call about start date')).toBeDefined()
    const patch = api.calls.findLast((entry) => entry.method === 'PATCH')
    expect(patch?.body).toEqual({ nextStep: { at: `${day(3)}T14:00`, note: 'Call about start date' } })
    expect(screen.getAllByText('Next step').length).toBeGreaterThan(0)
    expect(document.body.textContent).toContain('set for')
  })

  it('"Done, clear it" clears the step', async () => {
    const api = installFakeApi({ leads: [makeLead({ id: 5, name: 'Dana', nextStep: fakeNextStep(day(-1), 'Call back') })] })
    renderDetail()
    expect(await screen.findByText('Overdue')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Done, clear it' }))
    expect(await screen.findByText('Nothing promised yet.')).toBeDefined()
    expect(api.calls.findLast((entry) => entry.method === 'PATCH')?.body).toEqual({ nextStep: null })
  })

  it('a contact note clears the step unless told otherwise', async () => {
    const api = installFakeApi({ leads: [makeLead({ id: 5, name: 'Dana', nextStep: fakeNextStep(day(0), 'Call back') })] })
    renderDetail()
    await screen.findByRole('heading', { name: 'Dana' })

    fireEvent.change(screen.getByLabelText('Add a note'), { target: { value: 'Called, all set.' } })
    fireEvent.change(screen.getByLabelText('Contact'), { target: { value: 'call' } })
    expect((screen.getByLabelText(/Done, clear/) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }))

    expect(await screen.findByText('Nothing promised yet.')).toBeDefined()
    const note = api.calls.findLast((entry) => entry.path === '/api/v1/leads/5/notes')
    expect(note?.body).toMatchObject({ contact: 'call', nextStep: null })
  })

  it('a plain note never touches the step', async () => {
    const api = installFakeApi({ leads: [makeLead({ id: 5, name: 'Dana', nextStep: fakeNextStep(day(1), 'Call back') })] })
    renderDetail()
    await screen.findByRole('heading', { name: 'Dana' })

    expect(screen.queryByLabelText(/Done, clear/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Add a note'), { target: { value: 'Seems keen.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }))
    await screen.findByText('Seems keen.')
    expect(api.calls.findLast((entry) => entry.path === '/api/v1/leads/5/notes')?.body).toEqual({ note: 'Seems keen.' })
    expect(screen.getAllByText('Call back').length).toBeGreaterThan(0)
  })
})

describe('the time zone setting', () => {
  it('offers the browser zone while the instance is on UTC, and saves it', async () => {
    const api = installFakeApi()
    render(<ScheduleSettings onSessionExpired={vi.fn()} />)
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const select = (await screen.findByLabelText('Zone')) as HTMLSelectElement
    expect(select.value).toBe(zone)

    fireEvent.change(select, { target: { value: 'America/Chicago' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved.')).toBeDefined()
    expect(api.timezone).toBe('America/Chicago')
  })
})

describe('the daily digest', () => {
  it('an admin sets the hour it goes out', async () => {
    const api = installFakeApi({ timezone: 'America/Chicago' })
    render(<ScheduleSettings onSessionExpired={vi.fn()} />)
    const hour = (await screen.findByLabelText('Send at')) as HTMLSelectElement
    expect(hour.value).toBe('8')

    fireEvent.change(hour, { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved.')).toBeDefined()
    expect(api.digestHour).toBe(7)
    expect(api.timezone).toBe('America/Chicago')
  })

  it('each person turns it off for themselves on their account', async () => {
    const api = installFakeApi()
    render(<Account onAccountChanged={vi.fn()} onSessionExpired={vi.fn()} />)
    const toggle = (await screen.findByLabelText('Send me the daily follow-up digest')) as HTMLInputElement
    expect(toggle.checked).toBe(true)

    fireEvent.click(toggle)
    await waitFor(() => expect(api.followUpDigest).toBe(false))
    await waitFor(() => expect((screen.getByLabelText('Send me the daily follow-up digest') as HTMLInputElement).checked).toBe(false))
  })
})
