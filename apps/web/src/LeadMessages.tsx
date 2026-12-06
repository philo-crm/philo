import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  apiErrorMessage,
  approveDraft,
  discardMessage,
  fetchLeadMessages,
  updateDraft,
  sendLeadMessage,
  MAX_MESSAGE_BODY_LENGTH,
  MAX_MESSAGE_SUBJECT_LENGTH,
  type LeadMessage,
} from './api.ts'
import { PreviewFrame } from './EmailTemplates.tsx'
import { actorLabel, formatDateTime } from './format.ts'
import { useResource } from './useResource.ts'

const STATUS_LABELS: Record<LeadMessage['status'], string> = {
  draft: 'Waiting for approval',
  queued: 'Sending…',
  sent: 'Sent',
  failed: 'Not sent',
  received: 'Received',
  unmatched: 'Waiting to be filed',
}

/** How soon a queued message is looked at again, while one is on screen. */
const RECHECK_MS = 3_000

export interface LeadMessagesPanelProps {
  leadId: number
  /** The lead's address; without one there is nothing to write to. */
  email: string | null
  /** How many message events the lead's timeline holds, so a send recorded there shows here too. */
  version: number
  currentUserId: number
  people: ReadonlyMap<number, string> | undefined
}

/**
 * The lead's email thread and a box to write to them — ADR-0019, roadmap 5.2.
 * Plain text: what is typed is what is sent, with the funnel's sender name
 * and reply-to.
 */
export function LeadMessagesPanel({ leadId, email, version, currentUserId, people }: LeadMessagesPanelProps) {
  const load = useCallback((signal: AbortSignal) => fetchLeadMessages(leadId, signal), [leadId])
  const thread = useResource(load)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(undefined)
  const [open, setOpen] = useState<number | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  const { refresh } = thread
  useEffect(() => {
    if (version > 0) refresh()
  }, [version, refresh])

  const data = thread.data
  const messages = data?.messages ?? []
  const pending = messages.some((message) => message.status === 'queued')
  // A queued message settles within a moment; look again until it has.
  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(refresh, RECHECK_MS)
    return () => clearTimeout(timer)
  }, [pending, data, refresh])

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || subject.trim() === '' || body.trim() === '') return
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const stored = await sendLeadMessage(leadId, { subject, body })
      // Cleared only once it is stored, so a refusal keeps what was typed.
      setSubject('')
      setBody('')
      // This funnel holds email for approval — ADR-0019.
      if (stored.status === 'draft') setNotice('Saved as a draft: it goes once someone approves it below.')
      refresh()
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel lead-messages">
      <h2>Email</h2>
      {email === null ? (
        <p className="hint">This lead has no email address to write to.</p>
      ) : (
        <form className="message-form" aria-label="Write an email" onSubmit={handleSend}>
          <p className="hint">
            To <strong>{email}</strong>, from the funnel&apos;s sender. Replies go to its reply-to address. Once
            sent it cannot be taken back.
          </p>
          <label className="field">
            <span className="field-label">Subject</span>
            <input
              value={subject}
              maxLength={MAX_MESSAGE_SUBJECT_LENGTH}
              onChange={(event) => setSubject(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Message</span>
            <textarea
              value={body}
              rows={6}
              maxLength={MAX_MESSAGE_BODY_LENGTH}
              onChange={(event) => setBody(event.target.value)}
            />
          </label>
          {error !== undefined && (
            <p className="notice notice-error" role="alert">
              {apiErrorMessage(error)}
            </p>
          )}
          {notice !== undefined && (
            <p className="notice notice-ok" role="status">
              {notice}
            </p>
          )}
          <div className="settings-actions">
            <button type="submit" disabled={busy || subject.trim() === '' || body.trim() === ''}>
              {busy ? 'Sending…' : 'Send email'}
            </button>
          </div>
        </form>
      )}

      {thread.error !== undefined && thread.data === undefined ? (
        <p className="notice notice-error" role="alert">
          {apiErrorMessage(thread.error)}
        </p>
      ) : messages.length === 0 ? (
        thread.data === undefined ? null : <p className="empty">No emails yet.</p>
      ) : (
        <ol className="message-list">
          {messages.map((message) => (
            <li key={message.id} className={`message message-${message.status}`}>
              <button
                type="button"
                className="message-head link-button"
                aria-expanded={open === message.id}
                onClick={() => setOpen(open === message.id ? undefined : message.id)}
              >
                <span className="message-subject">{message.subject === '' ? '(no subject)' : message.subject}</span>
                <span className="muted">
                  {message.direction === 'in'
                    ? `${message.auto ? 'Automatic reply' : 'Reply'} from ${message.from}`
                    : `${STATUS_LABELS[message.status]} · ${actorLabel(message.actor, currentUserId, people)}`}{' '}
                  · {formatDateTime(message.sentAt ?? message.createdAt)}
                </span>
              </button>
              {message.flags.includes('unverified') && (
                <p className="notice notice-warn">
                  The sender's domain did not vouch for this email (it failed DMARC), so it may not be from who it says.
                </p>
              )}
              {message.status === 'failed' && message.lastError !== null && (
                <p className="notice notice-error">Gave up after {message.attempts} attempts: {message.lastError}</p>
              )}
              {message.status === 'draft' ? (
                <DraftControls message={message} onChanged={refresh} />
              ) : open === message.id &&
                (message.bodyHtml === null ? (
                  <p className="message-body">{message.bodyText}</p>
                ) : (
                  <PreviewFrame html={message.bodyHtml} title={`${message.subject} email`} />
                ))}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

interface DraftControlsProps {
  message: LeadMessage
  onChanged: () => void
}

/**
 * A draft waiting for approval — ADR-0019: anyone edits it, discards it, or
 * approves it, which sends it. Approving is a person's act; agents only draft.
 */
export function DraftControls({ message, onChanged }: DraftControlsProps) {
  const [subject, setSubject] = useState(message.subject)
  const [body, setBody] = useState(message.bodyText)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(undefined)
  const changed = subject !== message.subject || body !== message.bodyText

  async function act(work: () => Promise<unknown>) {
    setBusy(true)
    setError(undefined)
    try {
      await work()
      onChanged()
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="message-form"
      aria-label={`Draft “${message.subject}”`}
      onSubmit={(event) => {
        event.preventDefault()
        void act(async () => {
          if (changed) await updateDraft(message.id, body === message.bodyText ? { subject } : { subject, body })
          await approveDraft(message.id)
        })
      }}
    >
      <p className="hint">
        To <strong>{message.to}</strong>. {message.bodyHtml === null ? '' : 'Editing turns the formatted email into plain text. '}
        Approving sends it, and it cannot be taken back.
      </p>
      <label className="field">
        <span className="field-label">Subject</span>
        <input value={subject} maxLength={MAX_MESSAGE_SUBJECT_LENGTH} onChange={(event) => setSubject(event.target.value)} />
      </label>
      {message.bodyHtml !== null && body === message.bodyText ? (
        <PreviewFrame html={message.bodyHtml} title={`${message.subject} email`} />
      ) : null}
      <label className="field">
        <span className="field-label">Message</span>
        <textarea value={body} rows={6} maxLength={MAX_MESSAGE_BODY_LENGTH} onChange={(event) => setBody(event.target.value)} />
      </label>
      {error !== undefined && (
        <p className="notice notice-error" role="alert">
          {apiErrorMessage(error)}
        </p>
      )}
      <div className="settings-actions">
        <button type="submit" disabled={busy || subject.trim() === '' || body.trim() === ''}>
          Approve and send
        </button>
        <button
          type="button"
          disabled={busy || !changed}
          onClick={() => void act(() => updateDraft(message.id, body === message.bodyText ? { subject } : { subject, body }))}
        >
          Save draft
        </button>
        <button type="button" disabled={busy} onClick={() => void act(() => discardMessage(message.id))}>
          Discard draft
        </button>
      </div>
    </form>
  )
}
