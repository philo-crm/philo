import { and, asc, desc, eq, inArray, isNull, lt } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { heldAttachments, leadEvents, leadMessages, leads } from '../db/schema.ts'
import { addAttachment, type AttachmentQuota } from '../leads/attachments.ts'
import { MAX_MESSAGE_PAGE, toRecord, type MessageRecord } from '../messages/service.ts'
import { err, ok, type Result } from '../result.ts'

/*
 * The review queue — ADR-0019: inbound mail that named no lead. Any user
 * assigns a message to a lead or discards it. Assigning teaches nothing.
 */

export interface HeldAttachment {
  id: number
  filename: string
  contentType: string
  size: number
}

export interface UnmatchedMessage extends MessageRecord {
  /** Leads whose email is the sender's — a suggestion, never applied by Philo. */
  suggestedLeadIds: number[]
  /** Files kept with the message; they become lead attachments on assignment (5.5). */
  attachments: HeldAttachment[]
}

export interface HeldFile {
  filename: string
  contentType: string
  data: Buffer
}

function heldOf(db: Db, messageIds: number[]): Map<number, HeldAttachment[]> {
  const byMessage = new Map<number, HeldAttachment[]>()
  if (messageIds.length === 0) return byMessage
  const rows = db
    .select({
      id: heldAttachments.id,
      messageId: heldAttachments.messageId,
      filename: heldAttachments.filename,
      contentType: heldAttachments.contentType,
      size: heldAttachments.size,
    })
    .from(heldAttachments)
    .where(inArray(heldAttachments.messageId, messageIds))
    .orderBy(asc(heldAttachments.id))
    .all()
  for (const { messageId, ...file } of rows) {
    byMessage.set(messageId, [...(byMessage.get(messageId) ?? []), file])
  }
  return byMessage
}

/** A held file's bytes, for a person deciding where the message belongs. */
export function getHeldAttachment(db: Db, messageId: number, attachmentId: number): HeldFile | undefined {
  const [row] = db
    .select({ filename: heldAttachments.filename, contentType: heldAttachments.contentType, data: heldAttachments.data })
    .from(heldAttachments)
    .where(and(eq(heldAttachments.id, attachmentId), eq(heldAttachments.messageId, messageId)))
    .limit(1)
    .all()
  return row
}

export interface UnmatchedPage {
  messages: UnmatchedMessage[]
  nextBefore: number | null
}

export type QueueError = 'invalid_query' | 'message_not_found' | 'lead_not_found' | 'invalid_lead'

function suggestions(db: Db, from: string): number[] {
  if (from === '') return []
  return db
    .select({ id: leads.id })
    .from(leads)
    .where(eq(leads.email, from))
    .orderBy(desc(leads.id))
    .limit(5)
    .all()
    .map((row) => row.id)
}

export function listUnmatched(db: Db, query: { limit?: unknown; before?: unknown }): Result<UnmatchedPage, QueueError> {
  const limit = query.limit === undefined ? 50 : Number(query.limit)
  const before = query.before === undefined ? undefined : Number(query.before)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_MESSAGE_PAGE) return err('invalid_query')
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) return err('invalid_query')
  const rows = db
    .select()
    .from(leadMessages)
    .where(
      and(
        eq(leadMessages.status, 'unmatched'),
        isNull(leadMessages.leadId),
        before === undefined ? undefined : lt(leadMessages.id, before),
      ),
    )
    .orderBy(desc(leadMessages.id))
    .limit(limit + 1)
    .all()
  const page = rows.slice(0, limit)
  const held = heldOf(db, page.map((row) => row.id))
  return ok({
    messages: page.map((row) => ({
      ...toRecord(row),
      suggestedLeadIds: suggestions(db, row.fromAddr),
      attachments: held.get(row.id) ?? [],
    })),
    nextBefore: rows.length > limit ? page[page.length - 1]!.id : null,
  })
}

/**
 * Files a queued message on a lead, as if it had arrived with the token: its
 * event is written and the lead's `last_reply_at` moves, both by the
 * assigner's hand. Held attachments then become lead attachments under the
 * usual limits; one that no longer fits is named in the message.
 */
export function assignUnmatched(
  db: Db,
  messageId: number,
  rawLeadId: unknown,
  actor: string,
  quota: AttachmentQuota,
): Result<MessageRecord, QueueError> {
  const leadId = typeof rawLeadId === 'number' ? rawLeadId : Number.NaN
  if (!Number.isSafeInteger(leadId) || leadId < 1) return err('invalid_lead')
  const assigned = db.transaction((tx) => {
    const [row] = tx
      .select()
      .from(leadMessages)
      .where(and(eq(leadMessages.id, messageId), eq(leadMessages.status, 'unmatched')))
      .limit(1)
      .all()
    if (row === undefined) return err('message_not_found')
    const [lead] = tx
      .select({ createdAt: leads.createdAt, lastReplyAt: leads.lastReplyAt })
      .from(leads)
      .where(eq(leads.id, leadId))
      .limit(1)
      .all()
    if (lead === undefined) return err('lead_not_found')
    const now = new Date()
    let sentAt = row.sentAt ?? row.createdAt
    if (sentAt < lead.createdAt) sentAt = lead.createdAt
    if (sentAt > now) sentAt = now
    const [updated] = tx
      .update(leadMessages)
      .set({ leadId, status: 'received', sentAt })
      .where(eq(leadMessages.id, messageId))
      .returning()
      .all()
    tx.insert(leadEvents)
      .values({
        leadId,
        type: 'message_received',
        payload: JSON.stringify({ messageId, direction: 'in', kind: row.kind, assigned: true }),
        actor,
      })
      .run()
    if (!row.auto && (lead.lastReplyAt === null || lead.lastReplyAt < sentAt)) {
      tx.update(leads).set({ lastReplyAt: sentAt }).where(eq(leads.id, leadId)).run()
    }
    // Out of the held table in the same write, so they stop counting there
    // before they are counted on the lead.
    const files = tx
      .select({ filename: heldAttachments.filename, contentType: heldAttachments.contentType, data: heldAttachments.data })
      .from(heldAttachments)
      .where(eq(heldAttachments.messageId, messageId))
      .orderBy(asc(heldAttachments.id))
      .all()
    tx.delete(heldAttachments).where(eq(heldAttachments.messageId, messageId)).run()
    return ok({ row: updated!, files })
  })
  if (!assigned.ok) return assigned
  const { row, files } = assigned.value
  const dropped = files
    .filter((file) => !addAttachment(db, leadId, { filename: file.filename, contentType: file.contentType, data: file.data }, actor, quota).ok)
    .map((file) => file.filename)
  if (dropped.length === 0) return ok(toRecord(row))
  const bodyText = `${row.bodyText}\n\n[Philo did not keep ${dropped.length === 1 ? 'an attachment' : `${dropped.length} attachments`} (over the size or storage limit): ${dropped.join(', ')}]`
  db.update(leadMessages).set({ bodyText }).where(eq(leadMessages.id, messageId)).run()
  return ok(toRecord({ ...row, bodyText }))
}

/** Gone for good. Only a queued message: one on a lead goes with the lead. */
export function discardUnmatched(db: Db, messageId: number): boolean {
  return (
    db
      .delete(leadMessages)
      .where(and(eq(leadMessages.id, messageId), eq(leadMessages.status, 'unmatched')))
      .run().changes > 0
  )
}
