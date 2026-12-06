import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  deleteEmailTemplate,
  emailPreviewFrameUrl,
  fetchEmailTemplates,
  fetchStages,
  previewEmailTemplate,
  sendTemplateTestEmail,
  settingsErrorMessage,
  updateEmailTemplate,
  MAX_TEMPLATE_BODY_LENGTH,
  MAX_TEMPLATE_SUBJECT_LENGTH,
  type EmailTemplate,
  type EmailTemplateDraft,
  type EmailTemplatePreview,
  type StageRecord,
} from './api.ts'
import { SettingsSection } from './SettingsLayout.tsx'
import { useResource, useSessionGuard } from './useResource.ts'

/**
 * What each trigger is, in the words of someone who has to decide whether to
 * switch it off. Stage emails are labelled from their stage (`labelOf`), and
 * an unknown trigger falls back to its own name rather than vanishing.
 */
const TEMPLATE_LABELS: Record<string, { title: string; when: string }> = {
  new_lead_notify: {
    title: 'New lead notification',
    when: "Sent as soon as a lead arrives, to the funnel's notification recipients — every admin, unless the funnel names its own.",
  },
  new_lead_ack: {
    title: 'Applicant acknowledgment',
    when: 'Sent to the lead, when they left an email address. Replies go to your reply-to address.',
  },
}

/** The variables a template may use — DESIGN.md (Email). Anything else renders empty. */
const VARIABLES = [
  '{{lead.name}}',
  '{{lead.email}}',
  '{{lead.phone}}',
  '{{lead.source}}',
  '{{lead.fields.<answer>}}',
  '{{business.name}}',
  '{{funnel.name}}',
  '{{lead_url}}',
]

const STAGE_PREFIX = 'stage_changed:'

function stageIdOf(trigger: string): number | undefined {
  if (!trigger.startsWith(STAGE_PREFIX)) return undefined
  const id = Number(trigger.slice(STAGE_PREFIX.length))
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

function labelOf(trigger: string, stages: StageRecord[]): { title: string; when: string } {
  const stageId = stageIdOf(trigger)
  if (stageId === undefined) return TEMPLATE_LABELS[trigger] ?? { title: trigger, when: '' }
  const name = stages.find((stage) => stage.id === stageId)?.name ?? `Stage ${stageId}`
  return {
    title: `${name} stage email`,
    when:
      `Offered to whoever moves a lead into ${name}, with a preview; it goes to the lead only if they ` +
      'choose to send it. A stage rule never sends it. Replies go to your reply-to address.',
  }
}

/** A stage email added on this screen and not saved yet. */
function blankTemplate(trigger: string): EmailTemplate {
  return { trigger, subject: '', body: '', enabled: true, updatedAt: '' }
}

export interface EmailTemplatesProps {
  /** Whose templates. Omitted, the server answers for the default funnel. */
  funnelId?: number
  onSessionExpired: () => void
}

export function EmailTemplates({ funnelId, onSessionExpired }: EmailTemplatesProps) {
  const load = useCallback((signal: AbortSignal) => fetchEmailTemplates(signal, funnelId), [funnelId])
  const templates = useResource(load)
  const loadStages = useCallback((signal: AbortSignal) => fetchStages(signal, funnelId), [funnelId])
  const stages = useResource(loadStages)
  const error = templates.error ?? stages.error
  useSessionGuard(error, onSessionExpired)
  /** Stage emails added here and not yet saved — ADR-0019. */
  const [added, setAdded] = useState<string[]>([])
  const [adding, setAdding] = useState('')

  const stored = templates.data ?? []
  const shown = [
    ...stored,
    ...added.filter((trigger) => !stored.some((template) => template.trigger === trigger)).map(blankTemplate),
  ]
  const stageList = stages.data ?? []
  const free = stageList.filter((stage) => !shown.some((template) => template.trigger === `${STAGE_PREFIX}${stage.id}`))

  function handleAdd() {
    if (adding === '') return
    setAdded((current) => [...current, `${STAGE_PREFIX}${adding}`])
    setAdding('')
  }

  function handleDeleted(trigger: string) {
    setAdded((current) => current.filter((candidate) => candidate !== trigger))
    templates.refresh()
  }

  return (
    <SettingsSection title="Email templates">
      {templates.data === undefined || templates.loading ? (
        error === undefined ? (
          <p className="empty">Loading…</p>
        ) : (
          <p className="notice notice-error" role="alert">
            {settingsErrorMessage(error)}
          </p>
        )
      ) : (
        <>
          <p className="hint templates-help">
            Handlebars, rendered per lead. Available variables:{' '}
            {VARIABLES.map((variable, index) => (
              <span key={variable}>
                {index === 0 ? '' : ', '}
                <code>{variable}</code>
              </span>
            ))}
            . A variable that does not exist renders as nothing.
          </p>
          {/* Keyed by funnel too: each editor reads its template once, at mount. */}
          {shown.map((template) => (
            <TemplateEditor
              key={`${funnelId}:${template.trigger}`}
              template={template}
              funnelId={funnelId}
              label={labelOf(template.trigger, stageList)}
              onDeleted={stageIdOf(template.trigger) === undefined ? undefined : () => handleDeleted(template.trigger)}
            />
          ))}
          {free.length > 0 && (
            <div className="panel template-add">
              <label className="field">
                <span className="field-label">Add an email for a stage</span>
                <select value={adding} onChange={(event) => setAdding(event.target.value)}>
                  <option value="">Choose a stage…</option>
                  {free.map((stage) => (
                    <option key={stage.id} value={String(stage.id)}>
                      {stage.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" disabled={adding === ''} onClick={handleAdd}>
                Add stage email
              </button>
              <p className="hint">
                Whoever moves a lead into that stage is asked whether to send it. Nothing is sent without that yes.
              </p>
            </div>
          )}
        </>
      )}
    </SettingsSection>
  )
}

interface TemplateEditorProps {
  /** Read once, at mount. Everything after that is the editor's own state. */
  template: EmailTemplate
  funnelId: number | undefined
  label: { title: string; when: string }
  /** Stage emails only: they can be removed, the arrival pair cannot. */
  onDeleted?: (() => void) | undefined
}

function TemplateEditor({ template, funnelId, label, onDeleted }: TemplateEditorProps) {
  const [subject, setSubject] = useState(template.subject)
  const [body, setBody] = useState(template.body)
  const [enabled, setEnabled] = useState(template.enabled)
  /** Empty means the server's sample lead. A string, so a half-typed id is not a number. */
  const [leadId, setLeadId] = useState('')
  const [preview, setPreview] = useState<EmailTemplatePreview | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(undefined)
  const [status, setStatus] = useState<string | undefined>(undefined)

  const [saved, setSaved] = useState(template.updatedAt !== '')

  /** The boxes as they stand, so preview and test-send never need a save first. */
  function draft(): EmailTemplateDraft {
    const id = Number(leadId)
    return {
      subject,
      body,
      ...(leadId.trim() !== '' && Number.isInteger(id) && id > 0 ? { leadId: id } : {}),
    }
  }

  async function run(action: () => Promise<string>) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    setStatus(undefined)
    try {
      setStatus(await action())
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const stored = await updateEmailTemplate(template.trigger, { subject, body, enabled }, funnelId)
      // Answered with what was stored, so the boxes show the trimmed subject the
      // server actually kept rather than what was typed at it.
      setSubject(stored.subject)
      setBody(stored.body)
      setEnabled(stored.enabled)
      setSaved(true)
      // A preview describes the boxes it was taken from. Leaving one up next to
      // "Template saved." would let it be read as a picture of what was stored.
      setPreview(undefined)
      return 'Template saved.'
    })
  }

  function handlePreview() {
    void run(async () => {
      // Dropped before the round trip, so a refused draft leaves an error rather
      // than an error next to the output of the source it replaced.
      setPreview(undefined)
      setPreview(await previewEmailTemplate(template.trigger, draft(), funnelId))
      return 'Preview updated.'
    })
  }

  function handleDelete() {
    if (onDeleted === undefined) return
    if (!saved) {
      onDeleted()
      return
    }
    void run(async () => {
      await deleteEmailTemplate(template.trigger, funnelId)
      onDeleted()
      return 'Deleted.'
    })
  }

  function handleTest() {
    void run(async () => `Test email sent to ${await sendTemplateTestEmail(template.trigger, draft(), funnelId)}.`)
  }

  return (
    <form className="panel template-editor" aria-label={label.title} onSubmit={handleSave}>
      <h3>{label.title}</h3>
      {label.when !== '' && <p className="hint">{label.when}</p>}

      {error !== undefined && (
        <p className="notice notice-error" role="alert">
          {settingsErrorMessage(error)}
        </p>
      )}
      {status !== undefined && (
        <p className="notice notice-ok" role="status">
          {status}
        </p>
      )}

      <div className="fields">
        <label className="check">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          <span>Send this email</span>
        </label>
        <label className="field">
          <span className="field-label">Subject</span>
          <input
            value={subject}
            maxLength={MAX_TEMPLATE_SUBJECT_LENGTH}
            autoComplete="off"
            onChange={(event) => setSubject(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">Body (HTML)</span>
          <textarea
            className="template-body"
            value={body}
            rows={10}
            maxLength={MAX_TEMPLATE_BODY_LENGTH}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
        <label className="field template-lead">
          <span className="field-label">Preview against lead</span>
          <input
            type="number"
            min={1}
            value={leadId}
            placeholder="Sample lead"
            onChange={(event) => setLeadId(event.target.value)}
          />
        </label>
      </div>

      <div className="settings-actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Working…' : 'Save template'}
        </button>
        <button type="button" disabled={busy} onClick={handlePreview}>
          Preview
        </button>
        <button type="button" disabled={busy} onClick={handleTest}>
          Send test to me
        </button>
        {onDeleted !== undefined && (
          <button type="button" className="link-button" disabled={busy} onClick={handleDelete}>
            {saved ? 'Delete' : 'Discard'}
          </button>
        )}
        <span className="hint">Preview and test-send use the boxes above, saved or not.</span>
      </div>

      {preview !== undefined && <Preview preview={preview} title={label.title} />}
    </form>
  )
}

function Preview({ preview, title }: { preview: EmailTemplatePreview; title: string }) {
  return (
    <div className="template-preview">
      <p className="field-label">Subject</p>
      <p className="preview-subject">{preview.subject}</p>
      <p className="field-label">Body</p>
      <PreviewFrame html={preview.body} title={`${title} preview`} />
      <p className="hint">
        {preview.leadId === null
          ? 'Rendered against a sample lead.'
          : `Rendered against lead #${preview.leadId}.`}
      </p>
    </div>
  )
}

const FRAME_READY = 'philo:email-preview-ready'
const FRAME_RENDER = 'philo:email-preview'

/**
 * The body is HTML an operator wrote and a lead's answers were rendered into,
 * so it must not run against this origin's session. It is not a `srcdoc` frame
 * here: that would inherit this page's Content-Security-Policy, which strips
 * the inline styles and remote images an email is made of. Instead the
 * server's preview page is framed (packages/server/src/email/preview-frame.ts)
 * and handed the HTML; it renders it in a `sandbox=""` frame of its own, under
 * a policy that allows styles and images and no script.
 *
 * `allow-scripts` alone, never `allow-same-origin`: the page's own script runs
 * in an opaque origin and can reach nothing of this one. Being opaque, it can
 * only be addressed as `'*'`, which is safe because the window is the one this
 * frame loaded and nothing in it can navigate it elsewhere.
 */
export function PreviewFrame({ html, title }: { html: string; title: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const ready = useRef(false)

  useEffect(() => {
    const frame = frameRef.current
    const send = () => frame?.contentWindow?.postMessage({ type: FRAME_RENDER, html }, '*')
    const onMessage = (event: MessageEvent) => {
      if (frame === null || event.source !== frame.contentWindow) return
      if ((event.data as { type?: unknown } | null)?.type !== FRAME_READY) return
      ready.current = true
      send()
    }
    window.addEventListener('message', onMessage)
    // A new preview while the page is already up: it will not ask again.
    if (ready.current) send()
    return () => window.removeEventListener('message', onMessage)
  }, [html])

  return (
    <iframe
      ref={frameRef}
      className="preview-body"
      title={title}
      sandbox="allow-scripts"
      src={emailPreviewFrameUrl()}
    />
  )
}
