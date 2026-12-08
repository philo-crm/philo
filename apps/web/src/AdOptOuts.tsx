import { useCallback, useState, type FormEvent } from 'react'
import { addSuppression, deleteSuppression, fetchSuppressions, suppressionErrorMessage, type ConversionSuppression } from './api.ts'
import { formatDateTime } from './format.ts'
import { SettingsSection } from './SettingsLayout.tsx'
import { useResource, useSessionGuard } from './useResource.ts'

export interface AdOptOutsProps {
  onSessionExpired: () => void
}

/**
 * The opt-out list — ADR-0023: people who asked not to be shared with ad
 * platforms. Stored as hashes, so the list can say what kind of entry each is
 * and who added it, never whose it is.
 */
export function AdOptOuts({ onSessionExpired }: AdOptOutsProps) {
  const load = useCallback((signal: AbortSignal) => fetchSuppressions(signal), [])
  const list = useResource(load)
  const [value, setValue] = useState('')
  const [confirming, setConfirming] = useState<number | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(undefined)
  const [status, setStatus] = useState<string | undefined>(undefined)
  useSessionGuard(list.error ?? error, onSessionExpired)

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    setStatus(undefined)
    try {
      await action()
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const entry = value.trim()
    if (entry === '') return
    void run(async () => {
      await addSuppression(entry.includes('@') ? { email: entry } : { phone: entry })
      setValue('')
      setStatus('Added. Nothing more will be sent to ad platforms for it.')
      list.reload()
    })
  }

  function handleDelete(entry: ConversionSuppression) {
    if (confirming !== entry.id) {
      setConfirming(entry.id)
      return
    }
    setConfirming(undefined)
    void run(async () => {
      list.set(await deleteSuppression(entry.id))
    })
  }

  return (
    <SettingsSection
      title="Ad opt-outs"
      description="People who asked not to be shared with ad platforms. No conversion is sent for a lead with a listed email or phone, on any funnel, whatever its consent answer, and an entry stays after the lead is deleted. Philo keeps only a hash of each, so the list cannot show whose it is. Anyone can add a lead from its page."
    >
      {error !== undefined && (
        <p className="notice notice-error" role="alert">
          {suppressionErrorMessage(error)}
        </p>
      )}
      {status !== undefined && (
        <p className="notice notice-ok" role="status">
          {status}
        </p>
      )}

      <form className="panel" aria-label="Add an opt-out" onSubmit={handleAdd}>
        <div className="field-row field-row-end">
          <label className="field field-grow">
            <span className="field-label">Email or phone</span>
            <input
              value={value}
              autoComplete="off"
              placeholder="name@example.com or +1 650 555 1212"
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || value.trim() === ''}>
            {busy ? 'Working…' : 'Add'}
          </button>
        </div>
      </form>

      {list.data === undefined ? (
        list.error === undefined ? (
          <p className="empty">Loading…</p>
        ) : (
          <p className="notice notice-error" role="alert">
            {suppressionErrorMessage(list.error)}
          </p>
        )
      ) : list.data.length === 0 ? (
        <p className="empty">Nobody has opted out yet.</p>
      ) : (
        <div className="grid-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">Hash</th>
                <th scope="col">Added</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.kind === 'email' ? 'Email' : 'Phone'}</td>
                  <td>
                    <code title={entry.hash}>{entry.hash.slice(0, 12)}…</code>
                  </td>
                  <td>
                    {formatDateTime(entry.createdAt)}
                    <p className="hint">by {entry.actor}</p>
                  </td>
                  <td className="row-actions">
                    <button
                      type="button"
                      aria-label={confirming === entry.id ? `Confirm removing entry ${entry.id}` : `Remove entry ${entry.id}`}
                      disabled={busy}
                      onClick={() => handleDelete(entry)}
                    >
                      {confirming === entry.id ? 'Confirm remove' : 'Remove'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SettingsSection>
  )
}
