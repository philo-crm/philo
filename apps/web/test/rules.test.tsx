import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { StageRule } from '../src/api.ts'
import { actorLabel } from '../src/format.ts'
import { FunnelSettings } from '../src/FunnelSettings.tsx'
import { ruleSentence } from '../src/FunnelRules.tsx'
import { installFakeApi, makeLead } from './support/fake-api.ts'

const HOUR = 3_600_000

function ago(hours: number): string {
  return new Date(Date.now() - hours * HOUR).toISOString()
}

function stageRule(overrides: Partial<StageRule> = {}): StageRule {
  return {
    id: 1,
    funnelId: 1,
    fromStageId: 1,
    toStageId: 2,
    condition: 'no_contact',
    hours: 48,
    answers: [],
    enabled: false,
    createdAt: '2026-07-01T12:00:00.000Z',
    actor: 'user:1',
    ...overrides,
  }
}

describe('funnel rules settings', () => {
  it('adds a rule off, previews who would move, and turns it on against that count', async () => {
    const api = installFakeApi({
      leads: [
        makeLead({ id: 5, name: 'Dana Okafor', stageId: 1, stageEnteredAt: ago(60), lastContactAt: null }),
        makeLead({ id: 6, name: 'Sam Lee', stageId: 1, stageEnteredAt: ago(2), lastContactAt: null }),
      ],
    })
    render(<FunnelSettings section="rules" onSessionExpired={vi.fn()} />)
    expect(await screen.findByText('This funnel has no rules yet.')).toBeDefined()

    const form = screen.getByRole('form', { name: 'Add a rule' })
    fireEvent.click(within(form).getByRole('button', { name: 'Add rule' }))
    expect(await screen.findByText('Rule added. It is off until you turn it on.')).toBeDefined()
    expect(api.rules).toMatchObject([{ fromStageId: 1, toStageId: 2, condition: 'no_contact', hours: 48, enabled: false }])
    expect(await screen.findByText('After 48 hours with no contact in New, move to Contacted.')).toBeDefined()

    const preview = await screen.findByRole('region', { name: 'Rule preview' })
    expect(within(preview).getByText('1 lead would move as soon as you turn this on:')).toBeDefined()
    expect(within(preview).getByText(/Dana Okafor/)).toBeDefined()
    expect(within(preview).queryByText(/Sam Lee/)).toBeNull()

    fireEvent.click(within(preview).getByRole('button', { name: 'Turn on and move 1' }))
    expect(await screen.findByText('Rule turned on. It checks every minute.')).toBeDefined()
    expect(api.rules[0]!.enabled).toBe(true)

    fireEvent.click(await screen.findByRole('button', { name: /^Turn off:/ }))
    expect(await screen.findByText('Rule turned off.')).toBeDefined()
    expect(api.rules[0]!.enabled).toBe(false)
  })

  it('refuses to turn on when more leads would move than the preview showed, and refreshes it', async () => {
    const api = installFakeApi({
      rules: [stageRule()],
      leads: [makeLead({ id: 5, name: 'Dana Okafor', stageId: 1, stageEnteredAt: ago(60), lastContactAt: null })],
    })
    render(<FunnelSettings section="rules" onSessionExpired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Preview:/ }))
    const preview = await screen.findByRole('region', { name: 'Rule preview' })
    expect(within(preview).getByText('1 lead would move as soon as you turn this on:')).toBeDefined()

    api.leads.push(makeLead({ id: 7, name: 'Ari Moss', stageId: 1, stageEnteredAt: ago(70), lastContactAt: null }))
    fireEvent.click(within(preview).getByRole('button', { name: 'Turn on and move 1' }))
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'More leads would move now than the preview showed. Check the new preview before turning it on.',
    )
    await waitFor(() => expect(screen.getByText('2 leads would move as soon as you turn this on:')).toBeDefined())
    expect(api.rules[0]!.enabled).toBe(false)
  })

  it('deletes a rule', async () => {
    const api = installFakeApi({ rules: [stageRule({ enabled: true })] })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<FunnelSettings section="rules" onSessionExpired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Delete:/ }))
    expect(await screen.findByText('Rule deleted.')).toBeDefined()
    expect(api.rules).toEqual([])
  })

  it('names a rule on the timeline as an automatic rule', () => {
    expect(actorLabel('rule:3', 1)).toBe('Automatic rule')
  })
})

describe('rule sentences', () => {
  const stages = [
    { id: 1, name: 'New' },
    { id: 2, name: 'Declined' },
  ] as unknown as Parameters<typeof ruleSentence>[1]

  it('says how many answer conditions a rule tests, with or without a wait — ADR-0016', () => {
    const answers = [{ field: 'years', op: 'lt' as const, value: 2 }]
    expect(ruleSentence(stageRule({ condition: null, hours: null, answers }), stages)).toBe('When 1 answer condition holds in New, move to Declined.')
    expect(ruleSentence(stageRule({ condition: 'time_in_stage', hours: 24, answers: [...answers, ...answers] }), stages)).toBe(
      'After 24 hours in the stage in New, if 2 answer conditions hold, move to Declined.',
    )
    expect(ruleSentence(stageRule(), stages)).toBe('After 48 hours with no contact in New, move to Declined.')
  })
})
