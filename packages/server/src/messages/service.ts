import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, isNull, lt, lte, or } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { leadEvents, leadMessages, leads } from '../db/schema.ts'
import { replyToFor } from '../inbound/tokens.ts'
import { maxAttempts, retryDelayMs, type RetryTuning } from '../email/retry.ts'
import {
  isEmailConfigured,
  normalizeEmailAddress,
  readEmailSettings,
  withFunnelOverrides,
  type EmailSettings,
} from '../email/settings.ts'
import { smtpSender, type EmailSenderFactory } from '../email/transport.ts'
import { readFunnelEmailSettings } from '../funnels/service.ts'
import { findLead } from '../leads/service.ts'
import { err, ok, type Result } from '../result.ts'

/*
 * Messages — ADR-0019, roadmap 5.2. Every email Philo sends to a lead on a
 * person's or agent's behalf is a row here, and the row is the send queue:
 * queued until it goes, retried from `next_attempt_at`, failed after the last
 * attempt. The timeline gets `message_sent` / `message_failed` with the id
 * only; the subject and body stay here, and go with the lead.
 */

/** The same ceiling a rendered subject gets (email/render.ts). */
export const MAX_MESSAGE_SUBJECT_LENGTH = 200

/** Chosen against app.ts's 64 KiB request body, as the template body is. */
export const MAX_MESSAGE_BODY_LENGTH = 20_000

/** How many messages a page of the thread holds at most. */
export const MAX_MESSAGE_PAGE = 100

/** How often queued sends are looked at again. */
export const MESSAGE_SWEEP_MS = 60_000

export type MessageKind = 'composed' | 'stage_email' | 'reply'
export type MessageStatus = 'queued' | 'sent' | 'failed' | 'received' | 'unmatched'

export interface MessageRecord {
  id: number
  /** Null while an inbound message waits in the review queue. */
  leadId: number | null
  direction: 'out' | 'in'
  status: MessageStatus
  kind: MessageKind
  from: string
  to: string
  subject: string
  /** The words as sent, or text taken from a template's HTML. */
  bodyText: string
  /** A template's rendered HTML; null for a composed message. */
  bodyHtml: string | null
  attempts: number
  lastError: string | null
  /** Inbound: an auto-reply or bulk mail. */
  auto: boolean
  /** Labels such as `unverified` (failed DMARC) — ADR-0020. */
  flags: string[]
  actor: string
  createdAt: string
  sentAt: string | null
}

export interface MessagePage {
  messages: MessageRecord[]
  /** Pass as `before` for the next, older page; null when there is none. */
  nextBefore: number | null
}

export type MessageError =
  | 'not_found'
  | 'invalid_subject'
  | 'invalid_body'
  | 'invalid_query'
  | 'no_email'
  | 'not_configured'
  | 'spam'

export interface MessageDeps {
  db: Db
  createSender?: EmailSenderFactory | undefined
  retry?: RetryTuning | undefined
}

type Row = typeof leadMessages.$inferSelect

function parseFlags(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((flag): flag is string => typeof flag === 'string') : []
  } catch {
    return []
  }
}

export function toRecord(row: Row): MessageRecord {
  return {
    id: row.id,
    leadId: row.leadId,
    direction: row.direction,
    status: row.status,
    kind: row.kind,
    from: row.fromAddr,
    to: row.toAddr,
    subject: row.subject,
    bodyText: row.bodyText,
    bodyHtml: row.bodyHtml,
    attempts: row.attempts,
    lastError: row.lastError,
    auto: row.auto,
    flags: parseFlags(row.flags),
    actor: row.actor,
    createdAt: row.createdAt.toISOString(),
    sentAt: row.sentAt === null ? null : row.sentAt.toISOString(),
  }
}

/** Newest first, `limit` at a time, older than `before` when given. */
export function listMessages(
  db: Db,
  leadId: number,
  query: { limit?: unknown; before?: unknown },
): Result<MessagePage, MessageError> {
  if (findLead(db, leadId) === undefined) return err('not_found')
  const limit = query.limit === undefined ? 50 : Number(query.limit)
  const before = query.before === undefined ? undefined : Number(query.before)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_MESSAGE_PAGE) return err('invalid_query')
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) return err('invalid_query')
  const rows = db
    .select()
    .from(leadMessages)
    .where(and(eq(leadMessages.leadId, leadId), before === undefined ? undefined : lt(leadMessages.id, before)))
    .orderBy(desc(leadMessages.id))
    .limit(limit + 1)
    .all()
  const page = rows.slice(0, limit)
  return ok({ messages: page.map(toRecord), nextBefore: rows.length > limit ? page[page.length - 1]!.id : null })
}

/** The funnel's view of the mail settings — its sender name and reply-to. */
export function funnelMailConfig(db: Db, funnelId: number): EmailSettings {
  return withFunnelOverrides(readEmailSettings(db), readFunnelEmailSettings(db, funnelId))
}

/** A Message-ID on the From address's domain, so it reads as ours. */
function newMessageId(fromAddress: string): string {
  const domain = fromAddress.split('@')[1] ?? 'philo.invalid'
  return `<${randomUUID()}@${domain}>`
}

/** Block-level closers that read as a line break. */
const BREAK_TAGS = new Set(['br', 'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr'])

/**
 * HTML reduced to something readable, for the thread view and the plain-text
 * part of a template email. A scan rather than a regex strip: every `<...>`
 * is dropped whole, and a script or style element with all it holds. The
 * result is shown and sent as text, never as HTML.
 */
export function textOfHtml(html: string): string {
  let text = ''
  let i = 0
  // Once, not per element: lowercasing inside the loop would cost the length
  // of the whole message for every script tag in it.
  const lower = html.toLowerCase()
  while (i < html.length) {
    const open = html.indexOf('<', i)
    if (open === -1) {
      text += html.slice(i)
      break
    }
    text += html.slice(i, open)
    const close = html.indexOf('>', open + 1)
    if (close === -1) break
    const tag = /^\/?\s*([a-z0-9]+)/i.exec(html.slice(open + 1, close))?.[1]?.toLowerCase() ?? ''
    const closing = html[open + 1] === '/'
    i = close + 1
    if (!closing && (tag === 'script' || tag === 'style')) {
      const end = lower.indexOf(`</${tag}`, i)
      if (end === -1) break
      const after = html.indexOf('>', end)
      i = after === -1 ? html.length : after + 1
    } else if (BREAK_TAGS.has(tag) && (closing || tag === 'br')) {
      text += '\n'
    }
  }
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** A composed message's text as the HTML part: escaped, line breaks kept. */
function htmlOfText(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  return `<div style="white-space: pre-wrap">${escaped}</div>`
}

interface QueueInput {
  leadId: number
  kind: MessageKind
  from: string
  to: string
  subject: string
  bodyText: string
  bodyHtml: string | null
  actor: string
}

/** Stores the message as queued, due now. The caller hands its id to `sendMessage`. */
export function queueMessage(db: Db, input: QueueInput): MessageRecord {
  const [row] = db
    .insert(leadMessages)
    .values({
      leadId: input.leadId,
      direction: 'out',
      status: 'queued',
      kind: input.kind,
      fromAddr: input.from,
      toAddr: input.to,
      subject: input.subject,
      bodyText: input.bodyText,
      bodyHtml: input.bodyHtml,
      messageId: newMessageId(input.from),
      nextAttemptAt: new Date(),
      actor: input.actor,
    })
    .returning()
    .all()
  return toRecord(row!)
}

/**
 * A person or agent writing to a lead — plain text, a subject and a body.
 * Refused before anything is stored when it could not go: no address, no
 * SMTP, or a lead quarantined as spam.
 */
export function composeMessage(
  db: Db,
  leadId: number,
  input: { subject?: unknown; body?: unknown },
  actor: string,
): Result<MessageRecord, MessageError> {
  const lead = findLead(db, leadId)
  if (lead === undefined) return err('not_found')
  if (typeof input.subject !== 'string') return err('invalid_subject')
  // One header line: collapsed, as a rendered subject is, so nothing is smuggled in.
  const subject = input.subject.replace(/\s+/g, ' ').trim()
  if (subject === '' || subject.length > MAX_MESSAGE_SUBJECT_LENGTH) return err('invalid_subject')
  if (typeof input.body !== 'string') return err('invalid_body')
  const body = input.body.replace(/\r\n?/g, '\n').trimEnd()
  if (body.trim() === '' || body.length > MAX_MESSAGE_BODY_LENGTH) return err('invalid_body')
  if (lead.isSpam) return err('spam')
  const to = lead.email === null ? undefined : normalizeEmailAddress(lead.email)
  if (to === undefined) return err('no_email')
  const config = funnelMailConfig(db, lead.funnelId)
  if (!isEmailConfigured(config)) return err('not_configured')

  return ok(
    queueMessage(db, {
      leadId,
      kind: 'composed',
      from: config.fromAddress,
      to,
      subject,
      bodyText: body,
      bodyHtml: null,
      actor,
    }),
  )
}

/** Messages being sent now, so a sweep and a fresh send never both take one. */
const inFlight = new Set<number>()

const MAX_ERROR = 400

function errorText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).trim()
  return (text === '' ? 'no reason given' : text).slice(0, MAX_ERROR)
}

/**
 * Sent: the row says so, the timeline says so as whoever wrote it, and
 * `last_contact_at` moves forward — a person reached the lead (ADR-0019).
 */
function recordSent(db: Db, row: Row, sentAt: Date): void {
  db.transaction((tx) => {
    tx.update(leadMessages)
      .set({ status: 'sent', sentAt, attempts: row.attempts + 1, nextAttemptAt: null, lastError: null })
      .where(eq(leadMessages.id, row.id))
      .run()
    if (row.leadId === null) return
    tx.insert(leadEvents)
      .values({
        leadId: row.leadId,
        type: 'message_sent',
        payload: JSON.stringify({ messageId: row.id, direction: 'out', kind: row.kind }),
        actor: row.actor,
        createdAt: sentAt,
      })
      .run()
    tx.update(leads)
      .set({ lastContactAt: sentAt })
      .where(and(eq(leads.id, row.leadId), or(isNull(leads.lastContactAt), lt(leads.lastContactAt, sentAt))))
      .run()
  })
}

/** Not this time: try again later, or give up and say so on the timeline. */
function recordFailure(deps: MessageDeps, row: Row, error: unknown, now: Date): void {
  const attempts = row.attempts + 1
  const lastError = errorText(error)
  if (attempts < maxAttempts(deps.retry)) {
    deps.db
      .update(leadMessages)
      .set({ attempts, lastError, nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts, deps.retry)) })
      .where(eq(leadMessages.id, row.id))
      .run()
    return
  }
  deps.db.transaction((tx) => {
    tx.update(leadMessages)
      .set({ status: 'failed', attempts, lastError, nextAttemptAt: null })
      .where(eq(leadMessages.id, row.id))
      .run()
    if (row.leadId === null) return
    tx.insert(leadEvents)
      .values({
        leadId: row.leadId,
        type: 'message_failed',
        payload: JSON.stringify({ messageId: row.id, direction: 'out', kind: row.kind, attempts }),
        actor: 'system',
      })
      .run()
  })
}

/**
 * One attempt at one queued message. Sends exactly what is stored — what the
 * person wrote or confirmed — with the funnel's sender name and reply-to as
 * they are now. Never throws.
 */
export async function sendMessage(deps: MessageDeps, id: number, now = new Date()): Promise<void> {
  if (inFlight.has(id)) return
  inFlight.add(id)
  try {
    const [row] = deps.db.select().from(leadMessages).where(eq(leadMessages.id, id)).limit(1).all()
    if (row === undefined || row.status !== 'queued' || row.leadId === null) return
    // A sweep may have picked this up just before another attempt pushed it back.
    if (row.nextAttemptAt === null || row.nextAttemptAt.getTime() > now.getTime()) return
    const lead = findLead(deps.db, row.leadId)
    if (lead === undefined) return
    try {
      const config = funnelMailConfig(deps.db, lead.funnelId)
      if (!isEmailConfigured(config)) throw new Error('email is not set up')
      const send = (deps.createSender ?? smtpSender)(config)
      const { accepted } = await send({
        to: [row.toAddr],
        subject: row.subject,
        html: row.bodyHtml ?? htmlOfText(row.bodyText),
        text: row.bodyText,
        replyTo: replyToFor(deps.db, row.leadId, config),
        messageId: row.messageId,
      })
      if (accepted.length === 0) throw new Error('the server refused the recipient')
      recordSent(deps.db, row, new Date())
    } catch (error: unknown) {
      console.error(`message ${id}: send failed`, error)
      recordFailure(deps, row, error, now)
    }
  } catch (error: unknown) {
    console.error(`message ${id}: could not be sent or recorded`, error)
  } finally {
    inFlight.delete(id)
  }
}

/** Every queued message that is due, oldest first. Never throws. */
export async function sweepMessages(deps: MessageDeps, now = new Date()): Promise<number> {
  try {
    const due = deps.db
      .select({ id: leadMessages.id })
      .from(leadMessages)
      .where(and(eq(leadMessages.status, 'queued'), lte(leadMessages.nextAttemptAt, now)))
      .orderBy(asc(leadMessages.id))
      .limit(200)
      .all()
    for (const { id } of due) await sendMessage(deps, id, now)
    return due.length
  } catch (error: unknown) {
    console.error('message sweep failed', error)
    return 0
  }
}

/** At boot and every minute after, `unref`'d like the rule runner. */
export function startMessageSender(deps: MessageDeps, intervalMs = MESSAGE_SWEEP_MS): () => void {
  void sweepMessages(deps)
  const timer = setInterval(() => void sweepMessages(deps), intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
