import { useCallback, useState, type FormEvent } from 'react'
import { fetchScheduleSettings, settingsErrorMessage, updateScheduleSettings, type ScheduleSettings as Schedule } from './api.ts'
import { SettingsCard, SettingsSection } from './SettingsLayout.tsx'
import { useResource, useSessionGuard } from './useResource.ts'

/** The browser's own zone, offered while the instance is still on the default. */
function browserZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

/** Every zone this browser knows, with the current one kept even if it does not. */
function zoneOptions(current: string): string[] {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  const all = new Set(['UTC', ...zones])
  all.add(current)
  return [...all].toSorted()
}

/**
 * The business's clock — ADR-0017. It decides which next steps are due today
 * and overdue. Changing it never moves a stored date.
 */
export function ScheduleSettings({ onSessionExpired }: { onSessionExpired: () => void }) {
  const load = useCallback((signal: AbortSignal) => fetchScheduleSettings(signal), [])
  const settings = useResource(load)
  useSessionGuard(settings.error, onSessionExpired)

  if (settings.data !== undefined) return <ScheduleForm initial={settings.data} onSaved={settings.set} />
  return (
    <SettingsSection title="Time zone">
      {settings.error === undefined ? (
        <p className="empty">Loading…</p>
      ) : (
        <p className="notice notice-error" role="alert">
          {settingsErrorMessage(settings.error)}
        </p>
      )}
    </SettingsSection>
  )
}

function ScheduleForm({ initial, onSaved }: { initial: Schedule; onSaved: (settings: Schedule) => void }) {
  const suggested = browserZone()
  const [timezone, setTimezone] = useState(
    initial.timezone === 'UTC' && suggested !== undefined ? suggested : initial.timezone,
  )
  const [digestHour, setDigestHour] = useState(initial.digestHour)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(undefined)
  const [saved, setSaved] = useState(false)

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    setSaved(false)
    try {
      onSaved(await updateScheduleSettings({ timezone, digestHour }))
      setSaved(true)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  const unsaved = timezone !== initial.timezone || digestHour !== initial.digestHour
  return (
    <SettingsSection
      title="Time zone"
      description="The business's clock: it decides which follow-ups are due today, and when the daily digest goes out."
    >
      {error !== undefined && (
        <p className="notice notice-error" role="alert">
          {settingsErrorMessage(error)}
        </p>
      )}
      {saved && !unsaved && (
        <p className="notice notice-ok" role="status">
          Saved.
        </p>
      )}
      <form className="panel settings-cards" aria-label="Time zone" onSubmit={handleSave}>
        <SettingsCard
          title="Time zone"
          description={
            initial.timezone === 'UTC' && unsaved
              ? 'Still the default, UTC. This browser\'s zone is filled in: save to use it.'
              : 'Next-step dates are kept as written; this only changes when they fall due.'
          }
        >
          <label className="field">
            <span className="field-label">Zone</span>
            <select value={timezone} onChange={(event) => setTimezone(event.target.value)}>
              {zoneOptions(timezone).map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </label>
        </SettingsCard>
        <SettingsCard
          title="Daily digest"
          description="When the day's due follow-ups are emailed and pushed to everyone who has not turned the digest off. Nothing is sent on a day with nothing due."
        >
          <label className="field">
            <span className="field-label">Send at</span>
            <select value={String(digestHour)} onChange={(event) => setDigestHour(Number(event.target.value))}>
              {Array.from({ length: 24 }, (_, hour) => (
                <option key={hour} value={String(hour)}>
                  {new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                </option>
              ))}
            </select>
          </label>
        </SettingsCard>
        <div className="form-footer">
          <button type="submit" disabled={busy || !unsaved}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </SettingsSection>
  )
}
