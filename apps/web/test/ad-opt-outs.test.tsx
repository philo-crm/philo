import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AdOptOuts } from '../src/AdOptOuts.tsx'
import { LeadDetail } from '../src/LeadDetail.tsx'
import { installFakeApi, makeLead, TEST_USER } from './support/fake-api.ts'

function form() {
  return screen.getByRole('form', { name: 'Add an opt-out' })
}

describe('Ad opt-outs — ADR-0023', () => {
  it('adds an email or a phone, and lists only kinds and hashes', async () => {
    const api = installFakeApi()
    render(<AdOptOuts onSessionExpired={vi.fn()} />)
    await screen.findByText('Nobody has opted out yet.')

    fireEvent.change(within(form()).getByLabelText('Email or phone'), { target: { value: ' Opt.Out@example.com ' } })
    fireEvent.click(within(form()).getByRole('button', { name: 'Add' }))
    expect(await screen.findByText(/Nothing more will be sent/)).toBeDefined()
    fireEvent.change(within(form()).getByLabelText('Email or phone'), { target: { value: '+1 650 555 1212' } })
    fireEvent.click(within(form()).getByRole('button', { name: 'Add' }))
    await screen.findByText('Phone')

    const posts = api.calls.filter((call) => call.method === 'POST').map((call) => call.body)
    expect(posts).toEqual([{ email: 'Opt.Out@example.com' }, { phone: '+1 650 555 1212' }])
    expect(screen.getByText('Email')).toBeDefined()
    expect(screen.queryByText(/example\.com/)).toBeNull()
  })

  it('explains a local number, and removes an entry after a confirm', async () => {
    const api = installFakeApi()
    render(<AdOptOuts onSessionExpired={vi.fn()} />)
    await screen.findByText('Nobody has opted out yet.')
    fireEvent.change(within(form()).getByLabelText('Email or phone'), { target: { value: '650 555 1212' } })
    fireEvent.click(within(form()).getByRole('button', { name: 'Add' }))
    expect(await screen.findByText(/Write the number with its country code/)).toBeDefined()

    fireEvent.change(within(form()).getByLabelText('Email or phone'), { target: { value: 'a@example.com' } })
    fireEvent.click(within(form()).getByRole('button', { name: 'Add' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove entry 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing entry 1' }))
    expect(await screen.findByText('Nobody has opted out yet.')).toBeDefined()
    expect(api.suppressions).toEqual([])
  })

  it("puts a lead's email and phone on the list from its page, in one action", async () => {
    const api = installFakeApi({ leads: [makeLead({ id: 5, phone: '+1 650 555 1212' })] })
    render(<LeadDetail leadId={5} currentUserId={TEST_USER.id} onSessionExpired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Don’t share with ad platforms' }))
    expect(await screen.findByText(/are on the opt-out list/)).toBeDefined()
    expect(api.calls.find((call) => call.path === '/api/v1/conversions/suppressions')?.body).toEqual({ leadId: 5 })
  })
})
