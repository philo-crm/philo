import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ChecklistItem } from '../src/api.ts'
import { FunnelSettings } from '../src/FunnelSettings.tsx'
import { LeadDetail } from '../src/LeadDetail.tsx'
import { installFakeApi, makeLead, TEST_USER } from './support/fake-api.ts'

function checkItem(id: number, key: string, question: string): ChecklistItem {
  return { id, funnelId: 1, key, question, position: id, createdAt: '2026-07-01T12:00:00.000Z' }
}

const LICENCE = checkItem(1, 'licence', 'Holds a valid licence?')
const NIGHTS = checkItem(2, 'nights', 'Can work nights?')

describe('funnel checklist settings', () => {
  it('adds an item with a suggested key, rewords it, reorders and deletes', async () => {
    const api = installFakeApi({ checklistItems: [LICENCE] })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<FunnelSettings section="checklist" onSessionExpired={vi.fn()} />)
    await screen.findByText('Holds a valid licence?')

    const form = screen.getByRole('form', { name: 'Add a checklist item' })
    fireEvent.change(within(form).getByLabelText('Question'), { target: { value: 'Can work nights?' } })
    expect((within(form).getByLabelText('Key (cannot change later)') as HTMLInputElement).value).toBe('can_work_nights')
    fireEvent.click(within(form).getByRole('button', { name: 'Add item' }))
    expect(await screen.findByText('Item added.')).toBeDefined()
    expect(api.checklistItems.map((item) => item.key)).toEqual(['licence', 'can_work_nights'])

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Can work nights?' }))
    const editor = screen.getByRole('form', { name: 'Edit Can work nights?' })
    fireEvent.change(within(editor).getByLabelText('Question'), { target: { value: 'Can work some nights?' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Save question' }))
    expect(await screen.findByText('Question saved.')).toBeDefined()

    fireEvent.click(await screen.findByRole('button', { name: 'Move Can work some nights? up' }))
    await waitFor(() => expect(api.checklistItems.find((item) => item.key === 'can_work_nights')?.position).toBe(0))

    fireEvent.click(screen.getByRole('button', { name: 'Delete Holds a valid licence?' }))
    expect(await screen.findByText('Item deleted. Results already recorded on leads are kept.')).toBeDefined()
    expect(api.checklistItems.map((item) => item.key)).toEqual(['can_work_nights'])
  })
})

function renderDetail() {
  return render(<LeadDetail leadId={5} currentUserId={TEST_USER.id} onSessionExpired={vi.fn()} />)
}

describe('lead checklist panel', () => {
  it('stays out of the way when the funnel has no checklist', async () => {
    installFakeApi({ leads: [makeLead({ id: 5, name: 'Dana Okafor' })] })
    renderDetail()
    await screen.findByRole('heading', { name: 'Dana Okafor' })
    expect(screen.queryByRole('form', { name: 'Screening checklist' })).toBeNull()
  })

  it('records results, sends only what changed, and shows the overall result', async () => {
    const api = installFakeApi({
      checklistItems: [LICENCE, NIGHTS],
      leads: [
        makeLead({
          id: 5,
          checklist: { licence: { result: 'pass', answer: 'Class A', at: '2026-07-02T09:00:00.000Z', by: `user:${TEST_USER.id}` } },
        }),
      ],
    })
    renderDetail()
    const form = await screen.findByRole('form', { name: 'Screening checklist' })
    expect(screen.getByText('In progress')).toBeDefined()
    expect(within(form).getByText(/Pass · You/)).toBeDefined()
    const save = within(form).getByRole('button', { name: 'Save checklist' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)

    const nights = within(form).getByRole('group', { name: 'Can work nights?' })
    fireEvent.click(within(nights).getByLabelText('Flag'))
    fireEvent.change(within(form).getByLabelText('What you found: Can work nights?'), { target: { value: 'Days only' } })
    fireEvent.click(save)

    await waitFor(() => expect(api.leads[0]?.checklist['nights']).toMatchObject({ result: 'flag', answer: 'Days only' }))
    const patch = api.calls.findLast((call) => call.method === 'PATCH')
    expect(patch?.body).toEqual({ checklist: { nights: { result: 'flag', answer: 'Days only' } } })
    expect(await screen.findByText('Flagged')).toBeDefined()
    expect(await screen.findByText('Nights: flagged')).toBeDefined()
  })

  it('clears a result', async () => {
    const api = installFakeApi({
      checklistItems: [LICENCE],
      leads: [makeLead({ id: 5, checklist: { licence: { result: 'pass', answer: null, at: '', by: 'api_key:1' } } })],
    })
    renderDetail()
    const form = await screen.findByRole('form', { name: 'Screening checklist' })
    expect(screen.getByText('Passed')).toBeDefined()
    fireEvent.click(within(form).getByRole('button', { name: 'Clear' }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save checklist' }))
    await waitFor(() => expect(api.leads[0]?.checklist).toEqual({}))
    expect(await screen.findByText('In progress')).toBeDefined()
  })

  it('shows results from removed items apart, and removes one', async () => {
    const api = installFakeApi({
      checklistItems: [LICENCE],
      leads: [
        makeLead({
          id: 5,
          checklist: { old_check: { result: 'flag', answer: 'Kept', at: '', by: 'api_key:1' } },
        }),
      ],
    })
    renderDetail()
    expect(await screen.findByText('Removed items')).toBeDefined()
    expect(screen.getByText('Flag · Kept')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Old check' }))
    await waitFor(() => expect(api.leads[0]?.checklist).toEqual({}))
  })
})
