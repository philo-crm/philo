import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LeadMessage } from '../src/api.ts'
import { UnfiledEmail } from '../src/UnfiledEmail.tsx'
import { installFakeApi, makeLead } from './support/fake-api.ts'

function queued(id: number, from: string, subject: string): LeadMessage {
  return {
    id,
    leadId: null,
    direction: 'in',
    status: 'unmatched',
    kind: 'reply',
    from,
    to: 'inbox@reply.example.com',
    subject,
    bodyText: `Body of ${subject}`,
    bodyHtml: null,
    attempts: 0,
    lastError: null,
    auto: false,
    flags: [],
    actor: 'system',
    approvedBy: null,
    approvedAt: null,
    createdAt: '2026-12-06T10:00:00.000Z',
    sentAt: '2026-12-06T10:00:00.000Z',
  }
}

describe('Unfiled email (ADR-0019 review queue)', () => {
  it('files a queued email on the suggested lead', async () => {
    const api = installFakeApi({
      leads: [makeLead({ id: 7, email: 'dana@example.com' })],
      messages: [queued(1, 'dana@example.com', 'Question about the job')],
    })
    render(<UnfiledEmail onSessionExpired={vi.fn()} />)

    const form = await screen.findByRole('form', { name: 'File “Question about the job”' })
    expect(screen.getByText('Body of Question about the job')).toBeDefined()
    expect((within(form).getByLabelText('Lead number') as HTMLInputElement).value).toBe('7')
    fireEvent.click(within(form).getByRole('button', { name: 'File on lead' }))

    expect(await screen.findByText('Nothing waiting to be filed.')).toBeDefined()
    expect(api.messages[0]).toMatchObject({ leadId: 7, status: 'received' })
  })

  it('discards only after a second click', async () => {
    const api = installFakeApi({ messages: [queued(1, 'someone@example.com', 'Newsletter')] })
    render(<UnfiledEmail onSessionExpired={vi.fn()} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    expect(api.messages).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Discard for good' }))
    await waitFor(() => expect(api.messages).toHaveLength(0))
  })

  it('says when the number names no lead', async () => {
    installFakeApi({ messages: [queued(1, 'someone@example.com', 'Hello')] })
    render(<UnfiledEmail onSessionExpired={vi.fn()} />)

    const form = await screen.findByRole('form', { name: 'File “Hello”' })
    fireEvent.change(within(form).getByLabelText('Lead number'), { target: { value: '99' } })
    fireEvent.click(within(form).getByRole('button', { name: 'File on lead' }))
    expect((await screen.findByRole('alert')).textContent).toBe('There is no lead with that number.')
  })
})
