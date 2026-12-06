import { useState, type FormEvent } from 'react'
import {
  CHECKLIST_RESULTS,
  MAX_CHECKLIST_TEXT_LENGTH,
  type ChecklistEntry,
  type ChecklistItem,
  type ChecklistPatchEntry,
  type ChecklistResult,
  type ChecklistStatus,
} from './api.ts'
import { actorLabel, formatDateTime, humanizeKey } from './format.ts'

export const RESULT_LABELS: Record<ChecklistResult, string> = {
  pass: 'Pass',
  flag: 'Flag',
  unknown: 'Not sure',
}

export const STATUS_LABELS: Record<ChecklistStatus, string> = {
  pass: 'Passed',
  flag: 'Flagged',
  pending: 'In progress',
  none: 'No checklist',
}

interface Draft {
  result: ChecklistResult | ''
  answer: string
}

export interface LeadChecklistPanelProps {
  /** The lead's funnel's items, in order; undefined while they load. */
  items: ChecklistItem[] | undefined
  checklist: Record<string, ChecklistEntry>
  status: ChecklistStatus
  busy: boolean
  currentUserId: number
  people: ReadonlyMap<number, string> | undefined
  onSave: (patch: Record<string, ChecklistPatchEntry | null>) => Promise<boolean>
}

/**
 * A lead's screening checklist — ADR-0014. One row per item: a result and an
 * optional note on what was found. Save sends only the rows that changed.
 * Results for items no longer on the checklist are shown apart, to clear.
 */
export function LeadChecklistPanel({ items, checklist, status, busy, currentUserId, people, onSave }: LeadChecklistPanelProps) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})

  if (items === undefined) return null
  const current = new Set(items.map((item) => item.key))
  const stale = Object.entries(checklist).filter(([key]) => !current.has(key))
  if (items.length === 0 && stale.length === 0) return null

  function draftOf(key: string): Draft {
    const stored = checklist[key]
    return drafts[key] ?? { result: stored?.result ?? '', answer: stored?.answer ?? '' }
  }

  function setDraft(key: string, next: Partial<Draft>) {
    setDrafts((existing) => {
      const stored = checklist[key]
      const base = existing[key] ?? { result: stored?.result ?? '', answer: stored?.answer ?? '' }
      return { ...existing, [key]: { ...base, ...next } }
    })
  }

  const patch: Record<string, ChecklistPatchEntry | null> = {}
  for (const item of items) {
    const draft = drafts[item.key]
    if (draft === undefined) continue
    const stored = checklist[item.key]
    const answer = draft.answer.trim() === '' ? null : draft.answer.trim()
    if (draft.result === '') {
      if (stored !== undefined) patch[item.key] = null
      continue
    }
    if (stored?.result === draft.result && (stored.answer ?? null) === answer) continue
    patch[item.key] = { result: draft.result, answer }
  }
  const changed = Object.keys(patch).length > 0

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !changed) return
    if (await onSave(patch)) setDrafts({})
  }

  return (
    <div className="panel">
      <h2>
        Screening checklist{' '}
        {items.length > 0 && <span className={`tag checklist-${status}`}>{STATUS_LABELS[status]}</span>}
      </h2>
      {items.length > 0 && (
        <form className="checklist" aria-label="Screening checklist" onSubmit={handleSubmit}>
          {items.map((item) => {
            const draft = draftOf(item.key)
            const stored = checklist[item.key]
            return (
              <fieldset key={item.id} className="field checklist-item">
                <legend className="field-label">{item.question}</legend>
                <div className="row-actions">
                  {CHECKLIST_RESULTS.map((result) => (
                    <label key={result} className="check">
                      <input
                        type="radio"
                        name={`check-${item.key}`}
                        checked={draft.result === result}
                        onChange={() => setDraft(item.key, { result })}
                      />
                      {RESULT_LABELS[result]}
                    </label>
                  ))}
                  {draft.result !== '' && (
                    <button type="button" className="link-button" onClick={() => setDraft(item.key, { result: '', answer: '' })}>
                      Clear
                    </button>
                  )}
                </div>
                {draft.result !== '' && (
                  <input
                    aria-label={`What you found: ${item.question}`}
                    placeholder="What you found (optional)"
                    value={draft.answer}
                    maxLength={MAX_CHECKLIST_TEXT_LENGTH}
                    onChange={(event) => setDraft(item.key, { answer: event.target.value })}
                  />
                )}
                {stored !== undefined && (
                  <span className="hint">
                    {RESULT_LABELS[stored.result]} · {actorLabel(stored.by, currentUserId, people)}
                    {stored.at === '' ? '' : `, ${formatDateTime(stored.at)}`}
                  </span>
                )}
              </fieldset>
            )
          })}
          <div className="form-footer">
            <button type="submit" disabled={busy || !changed}>
              Save checklist
            </button>
          </div>
        </form>
      )}
      {stale.length > 0 && (
        <>
          <h3>Removed items</h3>
          <p className="hint">Results kept from items no longer on this funnel's checklist. They do not count.</p>
          <dl className="pairs">
            {stale.map(([key, entry]) => (
              <div key={key} className="pair">
                <dt>{humanizeKey(key)}</dt>
                <dd className="pair-value">
                  <span>
                    {RESULT_LABELS[entry.result]}
                    {entry.answer === null ? '' : ` · ${entry.answer}`}
                  </span>
                  <button
                    type="button"
                    className="link-button"
                    disabled={busy}
                    aria-label={`Remove ${humanizeKey(key)}`}
                    onClick={() => void onSave({ [key]: null })}
                  >
                    Remove
                  </button>
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  )
}
