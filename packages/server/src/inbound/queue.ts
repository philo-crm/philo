import { and, desc, eq, isNull, lt } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { leadEvents, leadMessages, leads } from '../db/schema.ts'
import { MAX_MESSAGE_PAGE, toRecord, type MessageRecord } from '../messages/service.ts'
import { err, ok, type Result } from '../result.ts'

/*
 * The review queue — ADR-0019: inbound mail that named no lead. Any user
 * assigns a message to a lead or discards it. Assigning teaches nothing.
 */

export interface UnmatchedMessage extends MessageRecord {
  /** Leads whose email is the sender's — a suggestion, never applied by Philo. */
  suggestedLeadIds: number[]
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
  return ok({
    messages: page.map((row) => ({ ...toRecord(row), suggestedLeadIds: suggestions(db, row.fromAddr) })),
    nextBefore: rows.length > limit ? page[page.length - 1]!.id : null,
  })
}

/**
 * Files a queued message on a lead, as if it had arrived with the token: its
 * event is written and the lead's `last_reply_at` moves, both by the
 * assigner's hand.
 */
export function assignUnmatched(
  db: Db,
  messageId: number,
  rawLeadId: unknown,
  actor: string,
): Result<MessageRecord, QueueError> {
  const leadId = typeof rawLeadId === 'number' ? rawLeadId : Number.NaN
  if (!Number.isSafeInteger(leadId) || leadId < 1) return err('invalid_lead')
  return db.transaction((tx) => {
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
    return ok(toRecord(updated!))
  })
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
