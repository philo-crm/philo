import { useCallback, useState, type FormEvent } from 'react'
import {
  createRule,
  deleteRule,
  enableRule,
  fetchRules,
  fetchStages,
  previewRule,
  ruleErrorMessage,
  updateRule,
  MAX_RULE_HOURS,
  type RuleCondition,
  type StageRecord,
  type StageRule,
  type StageRulePreview,
} from './api.ts'
import { formatElapsed } from './format.ts'
import { ApiError } from './http.ts'
import { SettingsSection } from './SettingsLayout.tsx'
import { useResource, useSessionGuard } from './useResource.ts'

const CONDITION_LABELS: Record<RuleCondition, string> = {
  time_in_stage: 'in the stage',
  no_contact: 'with no contact',
}

function hoursText(hours: number): string {
  return hours === 1 ? '1 hour' : `${hours.toLocaleString('en-US')} hours`
}

function answersText(count: number): string {
  return count === 1 ? '1 answer condition holds' : `${count} answer conditions hold`
}

/**
 * "After 48 hours with no contact in New, move to Contacted." A rule with
 * conditions on fields or the checklist (ADR-0016) says how many; the editor
 * for them comes later.
 */
export function ruleSentence(
  rule: Pick<StageRule, 'fromStageId' | 'toStageId' | 'condition' | 'hours'> & { answers?: StageRule['answers'] },
  stages: readonly StageRecord[],
): string {
  const name = (id: number) => stages.find((stage) => stage.id === id)?.name ?? 'a deleted stage'
  const answers = rule.answers?.length ?? 0
  const move = `move to ${name(rule.toStageId)}`
  if (rule.condition === null || rule.hours === null) return `When ${answersText(answers)} in ${name(rule.fromStageId)}, ${move}.`
  const when = `After ${hoursText(rule.hours)} ${CONDITION_LABELS[rule.condition]} in ${name(rule.fromStageId)}`
  return answers === 0 ? `${when}, ${move}.` : `${when}, if ${answersText(answers)}, ${move}.`
}

/**
 * A funnel's stage-timer rules — ADR-0014. A rule is created off, and turned
 * on only from a preview of the leads it would move straight away: the count
 * the person saw goes to the server, which refuses if more would move now.
 */
export function FunnelRules({ funnelId, onSessionExpired }: { funnelId: number; onSessionExpired: () => void }) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [rules, stages] = await Promise.all([fetchRules(funnelId, signal), fetchStages(signal, funnelId)])
      return { rules, stages }
    },
    [funnelId],
  )
  const data = useResource(load)
  const [error, setError] = useState<unknown>(undefined)
  const [status, setStatus] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<{ ruleId: number; result: StageRulePreview } | undefined>(undefined)
  useSessionGuard(data.error ?? error, onSessionExpired)

  async function run(action: () => Promise<string | undefined>) {
    if (busy) return false
    setBusy(true)
    setError(undefined)
    setStatus(undefined)
    try {
      setStatus(await action())
      data.reload()
      return true
    } catch (caught) {
      setError(caught)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function showPreview(ruleId: number) {
    await run(async () => {
      setPreview({ ruleId, result: await previewRule(funnelId, ruleId) })
      return undefined
    })
  }

  const rules = data.data?.rules ?? []
  const stages = data.data?.stages ?? []

  return (
    <SettingsSection
      title="Rules"
      description="Move leads automatically after a while in a stage, or after a while with no contact. Time without contact counts from the later of the last contact and when the lead entered the stage. A rule starts off: preview who it would move right away, then turn it on."
    >
      {(error ?? data.error) !== undefined && (
        <p className="notice notice-error" role="alert">
          {ruleErrorMessage(error ?? data.error)}
        </p>
      )}
      {status !== undefined && (
        <p className="notice notice-ok" role="status">
          {status}
        </p>
      )}

      {data.data !== undefined && rules.length === 0 && <p className="empty">This funnel has no rules yet.</p>}
      {rules.length > 0 && (
        <ul className="fielddef-list">
          {rules.map((rule) => {
            const sentence = ruleSentence(rule, stages)
            const shown = preview?.ruleId === rule.id ? preview.result : undefined
            return (
              <li key={rule.id} className="panel">
                <div className="fielddef-row">
                  <div>
                    <p className="fielddef-title">
                      <strong>{sentence}</strong>
                    </p>
                    <p className="hint">{rule.enabled ? 'On' : 'Off'}</p>
                  </div>
                  <div className="row-actions">
                    {rule.enabled ? (
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Turn off: ${sentence}`}
                        onClick={() =>
                          void run(async () => {
                            await updateRule(funnelId, rule.id, { enabled: false })
                            return 'Rule turned off.'
                          })
                        }
                      >
                        Turn off
                      </button>
                    ) : (
                      <button type="button" disabled={busy} aria-label={`Preview: ${sentence}`} onClick={() => void showPreview(rule.id)}>
                        Preview
                      </button>
                    )}
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      aria-label={`Delete: ${sentence}`}
                      onClick={() => {
                        if (!window.confirm(`Delete this rule? Moves it already made stay.\n\n${sentence}`)) return
                        void run(async () => {
                          await deleteRule(funnelId, rule.id)
                          if (preview?.ruleId === rule.id) setPreview(undefined)
                          return 'Rule deleted.'
                        })
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
                {shown !== undefined && !rule.enabled && (
                  <PreviewPanel
                    preview={shown}
                    busy={busy}
                    onCancel={() => setPreview(undefined)}
                    onEnable={() =>
                      void run(async () => {
                        try {
                          await enableRule(funnelId, rule.id, shown.total)
                        } catch (caught) {
                          // Refreshed so the person sees who would move now.
                          if (caught instanceof ApiError && caught.code === 'preview_changed') {
                            setPreview({ ruleId: rule.id, result: await previewRule(funnelId, rule.id) })
                          }
                          throw caught
                        }
                        setPreview(undefined)
                        return 'Rule turned on. It checks every minute.'
                      })
                    }
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}

      {stages.length >= 2 && (
        <NewRuleForm
          stages={stages}
          busy={busy}
          onCreate={(rule) =>
            run(async () => {
              const created = await createRule(funnelId, rule)
              setPreview({ ruleId: created.id, result: await previewRule(funnelId, created.id) })
              return 'Rule added. It is off until you turn it on.'
            })
          }
        />
      )}
    </SettingsSection>
  )
}

function PreviewPanel({
  preview,
  busy,
  onEnable,
  onCancel,
}: {
  preview: StageRulePreview
  busy: boolean
  onEnable: () => void
  onCancel: () => void
}) {
  const more = preview.total - preview.leads.length
  return (
    <section className="fields" aria-label="Rule preview">
      <p>
        {preview.total === 0
          ? 'No leads would move right now.'
          : preview.total === 1
            ? '1 lead would move as soon as you turn this on:'
            : `${preview.total.toLocaleString('en-US')} leads would move as soon as you turn this on:`}
      </p>
      {preview.leads.length > 0 && (
        <ul>
          {preview.leads.map((lead) => (
            <li key={lead.id}>
              {lead.name ?? 'Unnamed lead'} <span className="hint">({formatElapsed(lead.stageEnteredAt)} in the stage)</span>
            </li>
          ))}
          {more > 0 && <li className="hint">and {more.toLocaleString('en-US')} more</li>}
        </ul>
      )}
      <div className="form-footer">
        <button type="button" onClick={onCancel}>
          Not now
        </button>
        <button type="button" disabled={busy} onClick={onEnable}>
          {preview.total === 0 ? 'Turn on' : `Turn on and move ${preview.total.toLocaleString('en-US')}`}
        </button>
      </div>
    </section>
  )
}

function NewRuleForm({
  stages,
  busy,
  onCreate,
}: {
  stages: readonly StageRecord[]
  busy: boolean
  onCreate: (rule: { fromStageId: number; toStageId: number; condition: RuleCondition; hours: number }) => Promise<boolean>
}) {
  const [fromStageId, setFrom] = useState(stages[0]!.id)
  const [toStageId, setTo] = useState(stages[1]!.id)
  const [condition, setCondition] = useState<RuleCondition>('no_contact')
  const [hours, setHours] = useState('48')
  const parsed = /^\d+$/.test(hours.trim()) ? Number(hours.trim()) : Number.NaN
  const hoursValid = Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_RULE_HOURS
  const valid = hoursValid && fromStageId !== toStageId

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !valid) return
    await onCreate({ fromStageId, toStageId, condition, hours: parsed })
  }

  return (
    <form className="panel fields" aria-label="Add a rule" onSubmit={handleSubmit}>
      <h3>Add a rule</h3>
      <label className="field">
        <span className="field-label">For leads in</span>
        <select value={fromStageId} onChange={(event) => setFrom(Number(event.target.value))}>
          {stages.map((stage) => (
            <option key={stage.id} value={stage.id}>
              {stage.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">After</span>
        <select value={condition} onChange={(event) => setCondition(event.target.value as RuleCondition)}>
          <option value="no_contact">Hours with no contact</option>
          <option value="time_in_stage">Hours in the stage</option>
        </select>
      </label>
      <label className="field">
        <span className="field-label">Hours</span>
        <input value={hours} inputMode="numeric" onChange={(event) => setHours(event.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">Move to</span>
        <select value={toStageId} onChange={(event) => setTo(Number(event.target.value))}>
          {stages.map((stage) => (
            <option key={stage.id} value={stage.id}>
              {stage.name}
            </option>
          ))}
        </select>
      </label>
      {!hoursValid && (
        <p className="hint" role="status">
          Hours must be a whole number from 1 to {MAX_RULE_HOURS.toLocaleString('en-US')}.
        </p>
      )}
      {fromStageId === toStageId && (
        <p className="hint" role="status">
          Pick a different stage to move to.
        </p>
      )}
      <div className="form-footer">
        <button type="submit" disabled={busy || !valid}>
          Add rule
        </button>
      </div>
    </form>
  )
}
