import { useCallback, useState, type FormEvent } from 'react'
import {
  conversionErrorMessage,
  createMetaConnection,
  deleteConversionConnection,
  fetchConversionConnections,
  fetchStages,
  testConversionConnection,
  updateConversionConnection,
  MAX_CONVERSION_INTAKE_KEY_LENGTH,
  MAX_META_EVENT_NAME_LENGTH,
  type ConversionConnection,
  type ConversionOutcome,
  type StageRecord,
} from './api.ts'
import { formatDateTime } from './format.ts'
import { SettingsSection } from './SettingsLayout.tsx'
import { useResource, useSessionGuard } from './useResource.ts'

/** What turning a connection on means, said before it happens. */
export const SHARING_NOTICE =
  'Leads entering the chosen stages will be sent to Meta: the lead and click IDs Meta issued, and SHA-256 hashes of the email and phone. Names, details and field values are never sent. Hashed contact details are still personal data, and Meta keeps what it receives: deleting a lead in Philo does not remove it there.'

function outcomeText(outcome: ConversionOutcome): string {
  const when = formatDateTime(outcome.at)
  if (outcome.ok) return `Last call ${when}: accepted.`
  return `Last call ${when}: ${outcome.error ?? 'failed'}.`
}

/**
 * Ad-platform conversion tracking for a funnel — ADR-0015. Meta is the only
 * platform for now. A connection is created off; the person picks stages,
 * then turns it on after being told what will be shared.
 */
export function FunnelConversions({ funnelId, onSessionExpired }: { funnelId: number; onSessionExpired: () => void }) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [connections, stages] = await Promise.all([
        fetchConversionConnections(funnelId, signal),
        fetchStages(signal, funnelId),
      ])
      return { connections, stages }
    },
    [funnelId],
  )
  const data = useResource(load)
  const [error, setError] = useState<unknown>(undefined)
  const [status, setStatus] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  useSessionGuard(data.error ?? error, onSessionExpired)

  async function run(action: () => Promise<string | undefined>): Promise<boolean> {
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

  const meta = data.data?.connections.find((connection) => connection.provider === 'meta')
  const stages = data.data?.stages ?? []

  return (
    <SettingsSection
      title="Ad tracking"
      description="Tell Meta when leads from its ads reach a stage, so its ads optimize toward qualified or hired leads instead of form fills. Off until you turn it on. By default only leads that came from Meta are sent."
    >
      {(error ?? data.error) !== undefined && (
        <p className="notice notice-error" role="alert">
          {conversionErrorMessage(error ?? data.error)}
        </p>
      )}
      {status !== undefined && (
        <p className="notice notice-ok" role="status">
          {status}
        </p>
      )}
      {data.data !== undefined &&
        (meta === undefined ? (
          <ConnectForm
            busy={busy}
            onConnect={(datasetId, accessToken) =>
              run(async () => {
                await createMetaConnection(funnelId, { config: { datasetId }, secret: { accessToken } })
                return 'Connected to Meta. Pick the stages to report, then turn it on.'
              })
            }
          />
        ) : (
          <MetaConnection
            key={meta.id}
            connection={meta}
            stages={stages}
            busy={busy}
            run={run}
            funnelId={funnelId}
          />
        ))}
    </SettingsSection>
  )
}

function ConnectForm({ busy, onConnect }: { busy: boolean; onConnect: (datasetId: string, token: string) => Promise<boolean> }) {
  const [datasetId, setDatasetId] = useState('')
  const [token, setToken] = useState('')
  const valid = /^\d{1,20}$/.test(datasetId.trim()) && token.trim() !== ''

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !valid) return
    await onConnect(datasetId.trim(), token.trim())
  }

  return (
    <form className="panel fields" aria-label="Connect Meta" onSubmit={handleSubmit}>
      <h3>Connect Meta</h3>
      <p className="hint">
        In Meta Events Manager, open your dataset (pixel), copy its ID, and generate a Conversions API access token
        under its settings.
      </p>
      <label className="field">
        <span className="field-label">Dataset ID</span>
        <input value={datasetId} inputMode="numeric" onChange={(event) => setDatasetId(event.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">Access token</span>
        <input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
      </label>
      <div className="form-footer">
        <button type="submit" disabled={busy || !valid}>
          Connect
        </button>
      </div>
    </form>
  )
}

interface StageChoice {
  on: boolean
  eventName: string
}

function MetaConnection({
  connection,
  stages,
  busy,
  run,
  funnelId,
}: {
  connection: ConversionConnection
  stages: readonly StageRecord[]
  busy: boolean
  run: (action: () => Promise<string | undefined>) => Promise<boolean>
  funnelId: number
}) {
  const config = connection.config as { datasetId?: string; testEventCode?: string }
  const [datasetId, setDatasetId] = useState(config.datasetId ?? '')
  const [testEventCode, setTestEventCode] = useState(config.testEventCode ?? '')
  const [token, setToken] = useState('')
  const [choices, setChoices] = useState<Record<number, StageChoice>>(() =>
    Object.fromEntries(
      stages.map((stage) => {
        const listed = connection.stageEvents.find((entry) => entry.stageId === stage.id)
        return [stage.id, { on: listed !== undefined, eventName: listed?.eventName ?? stage.name }]
      }),
    ),
  )
  const [leadIdKey, setLeadIdKey] = useState(connection.clickIdKeys['lead_id'] ?? '')
  const [clickIdKey, setClickIdKey] = useState(connection.clickIdKeys['fbc'] ?? '')
  const [sendContact, setSendContact] = useState(connection.sendContact)
  const [requirePlatformId, setRequirePlatformId] = useState(connection.requirePlatformId)
  const [consentKey, setConsentKey] = useState(connection.consentKey)
  const [phoneCountryCode, setPhoneCountryCode] = useState(connection.phoneCountryCode)
  const [testOutcome, setTestOutcome] = useState<ConversionOutcome | undefined>(undefined)

  const datasetChanged = datasetId.trim() !== (config.datasetId ?? '')

  function choice(stage: StageRecord): StageChoice {
    return choices[stage.id] ?? { on: false, eventName: stage.name }
  }

  function setChoice(stageId: number, next: Partial<StageChoice>, stage: StageRecord) {
    setChoices((current) => ({ ...current, [stageId]: { ...(current[stageId] ?? { on: false, eventName: stage.name }), ...next } }))
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await run(async () => {
      await updateConversionConnection(funnelId, connection.id, {
        config: { datasetId: datasetId.trim(), testEventCode: testEventCode.trim() },
        ...(token.trim() === '' ? {} : { secret: { accessToken: token.trim() } }),
        stageEvents: stages
          .filter((stage) => choice(stage).on)
          .map((stage) => ({ stageId: stage.id, eventName: choice(stage).eventName.trim() })),
        clickIdKeys: { lead_id: leadIdKey.trim(), fbc: clickIdKey.trim() },
        sendContact,
        requirePlatformId,
        consentKey: consentKey.trim(),
        phoneCountryCode: phoneCountryCode.trim(),
      })
      setToken('')
      return 'Saved.'
    })
  }

  const reported = connection.stageEvents.length

  return (
    <div className="panel">
      <div className="fielddef-row">
        <div>
          <p className="fielddef-title">
            <strong>Meta</strong> {connection.enabled ? 'On' : 'Off'}
          </p>
          <p className="hint">
            {reported === 0 ? 'No stages reported yet.' : `${reported} ${reported === 1 ? 'stage' : 'stages'} reported.`}{' '}
            Since the server started: {connection.sentSinceBoot} sent, {connection.skippedSinceBoot} skipped.
          </p>
          {connection.lastOutcome !== null && <p className="hint">{outcomeText(connection.lastOutcome)}</p>}
        </div>
        <div className="row-actions">
          {connection.enabled ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await updateConversionConnection(funnelId, connection.id, { enabled: false })
                  return 'Meta tracking turned off.'
                })
              }
            >
              Turn off
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`${SHARING_NOTICE}\n\nTurn on Meta tracking for this funnel?`)) return
                void run(async () => {
                  await updateConversionConnection(funnelId, connection.id, { enabled: true })
                  return 'Meta tracking is on. Leads entering the chosen stages will be sent from now on.'
                })
              }}
            >
              Turn on
            </button>
          )}
          <button
            type="button"
            disabled={busy || !connection.hasSecret}
            onClick={() =>
              void run(async () => {
                const outcome = await testConversionConnection(funnelId, connection.id)
                setTestOutcome(outcome)
                return undefined
              })
            }
          >
            Test
          </button>
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() => {
              if (!window.confirm('Disconnect Meta? Nothing more is sent. What Meta already received stays there.')) return
              void run(async () => {
                await deleteConversionConnection(funnelId, connection.id)
                return 'Disconnected from Meta.'
              })
            }}
          >
            Disconnect
          </button>
        </div>
      </div>

      {testOutcome !== undefined && (
        <p className={testOutcome.ok ? 'notice notice-ok' : 'notice notice-error'} role="status">
          {testOutcome.ok
            ? testEventCode.trim() === ''
              ? 'Test passed: the token can reach this dataset.'
              : 'Test event sent. Look for PhiloTest in Events Manager, Test events.'
            : `Test failed: ${testOutcome.error ?? 'no answer'}.`}
        </p>
      )}

      <p className="hint">{SHARING_NOTICE}</p>

      <form className="fields" aria-label="Meta settings" onSubmit={handleSave}>
        <h3>Stages to report</h3>
        <p className="hint">Meta receives an event each time a lead enters a checked stage, named as you set here.</p>
        {stages.map((stage) => (
          <div key={stage.id} className="field">
            <label className="check">
              <input
                type="checkbox"
                checked={choice(stage).on}
                onChange={(event) => setChoice(stage.id, { on: event.target.checked }, stage)}
              />{' '}
              {stage.name}
            </label>
            {choice(stage).on && (
              <input
                aria-label={`Event name for ${stage.name}`}
                value={choice(stage).eventName}
                maxLength={MAX_META_EVENT_NAME_LENGTH}
                onChange={(event) => setChoice(stage.id, { eventName: event.target.value }, stage)}
              />
            )}
          </div>
        ))}

        <h3>Matching</h3>
        <label className="field">
          <span className="field-label">Form field with the Meta lead ID</span>
          <input
            value={leadIdKey}
            maxLength={MAX_CONVERSION_INTAKE_KEY_LENGTH}
            placeholder="e.g. meta_lead_id"
            onChange={(event) => setLeadIdKey(event.target.value)}
          />
          <span className="hint">For leads from Meta's instant forms, the leadgen ID your integration passes in.</span>
        </label>
        <label className="field">
          <span className="field-label">Form field with the Meta click ID (fbc)</span>
          <input
            value={clickIdKey}
            maxLength={MAX_CONVERSION_INTAKE_KEY_LENGTH}
            placeholder="e.g. fbc"
            onChange={(event) => setClickIdKey(event.target.value)}
          />
          <span className="hint">For website forms: the _fbc cookie, sent as a hidden field.</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={requirePlatformId} onChange={(event) => setRequirePlatformId(event.target.checked)} />{' '}
          Only send leads that came from Meta (they carry a lead ID or click ID)
        </label>
        <label className="check">
          <input type="checkbox" checked={sendContact} onChange={(event) => setSendContact(event.target.checked)} /> Send
          hashed email and phone to improve matching
        </label>
        <label className="field">
          <span className="field-label">Phone country code</span>
          <input
            value={phoneCountryCode}
            inputMode="numeric"
            placeholder="e.g. 1"
            onChange={(event) => setPhoneCountryCode(event.target.value)}
          />
          <span className="hint">Added to numbers written without +. Leave empty to send only numbers written with +.</span>
        </label>
        <label className="field">
          <span className="field-label">Consent form field (optional)</span>
          <input
            value={consentKey}
            maxLength={MAX_CONVERSION_INTAKE_KEY_LENGTH}
            onChange={(event) => setConsentKey(event.target.value)}
          />
          <span className="hint">If set, a lead is sent only when this answer is yes, true or checked.</span>
        </label>

        <h3>Account</h3>
        <label className="field">
          <span className="field-label">Dataset ID</span>
          <input value={datasetId} inputMode="numeric" onChange={(event) => setDatasetId(event.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Access token</span>
          <input
            type="password"
            autoComplete="off"
            value={token}
            placeholder={connection.hasSecret ? 'Saved. Enter a new one to replace it.' : 'Not set'}
            onChange={(event) => setToken(event.target.value)}
          />
          {datasetChanged && token.trim() === '' && (
            <span className="hint" role="status">
              A new dataset needs its own access token. The saved one will be cleared.
            </span>
          )}
        </label>
        <label className="field">
          <span className="field-label">Test event code (optional)</span>
          <input value={testEventCode} onChange={(event) => setTestEventCode(event.target.value)} />
          <span className="hint">From Events Manager, Test events. While set, events show there. Clear it when you are done.</span>
        </label>

        <div className="form-footer">
          <button type="submit" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </div>
  )
}
