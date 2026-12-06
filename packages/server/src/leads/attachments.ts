import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { heldAttachments, leadAttachmentBlobs, leadAttachments, leadEvents, leads } from '../db/schema.ts'
import { err, ok, type Result } from '../result.ts'
import { getLead, type LeadDetail } from './service.ts'

/** Per file — ADR-0008. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_ATTACHMENT_FILENAME_LENGTH = 255

/**
 * Totals of stored file bytes, on one lead and on the whole instance. Every
 * file lives in the one SQLite database the rest of the CRM writes to, so
 * without them any signed-in caller could fill the disk under intake.
 */
export interface AttachmentQuota {
  leadBytes: number
  totalBytes: number
}

export const DEFAULT_ATTACHMENT_QUOTA: AttachmentQuota = {
  leadBytes: 20 * 1024 * 1024,
  totalBytes: 30 * 1024 * 1024,
}

/** Upload bodies buffered at once, each up to `MAX_ATTACHMENT_BYTES`. */
export const MAX_CONCURRENT_ATTACHMENT_UPLOADS = 2

const FALLBACK_CONTENT_TYPE = 'application/octet-stream'
const TOKEN = "[a-z0-9!#$&^_.+-]+"
const CONTENT_TYPE = new RegExp(`^${TOKEN}/${TOKEN}$`)

export type AttachmentError =
  | 'not_found'
  | 'attachment_not_found'
  | 'invalid_attachment'
  | 'attachment_too_large'
  | 'attachment_quota_exceeded'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Bytes stored on the lead and on the instance, from the metadata rows. The
 * instance total includes attachments held for review-queue mail (`held`).
 */
export function storedBytes(db: Db | Tx, leadId: number): { lead: number; total: number; held: number } {
  const [row] = db
    .select({
      lead: sql<number>`coalesce(sum(case when ${leadAttachments.leadId} = ${leadId} then ${leadAttachments.size} end), 0)`,
      total: sql<number>`coalesce(sum(${leadAttachments.size}), 0)`,
    })
    .from(leadAttachments)
    .all()
  const [held] = db
    .select({ bytes: sql<number>`coalesce(sum(${heldAttachments.size}), 0)` })
    .from(heldAttachments)
    .all()
  const heldBytes = held?.bytes ?? 0
  return { lead: row?.lead ?? 0, total: (row?.total ?? 0) + heldBytes, held: heldBytes }
}

/**
 * How many more bytes the lead may take right now, or undefined when there is
 * no such lead. For refusing before a body is read; `addAttachment` decides
 * again inside the transaction that stores the file.
 */
export function attachmentRoom(db: Db, leadId: number, quota: AttachmentQuota): number | undefined {
  const [lead] = db.select({ id: leads.id }).from(leads).where(eq(leads.id, leadId)).limit(1).all()
  if (lead === undefined) return undefined
  const stored = storedBytes(db, leadId)
  return Math.max(0, Math.min(quota.leadBytes - stored.lead, quota.totalBytes - stored.total))
}

export interface NewAttachment {
  filename: unknown
  contentType: unknown
  data: Uint8Array
}

export interface AttachmentFile {
  filename: string
  contentType: string
  data: Buffer
}

/**
 * The name to store, or undefined. Only the last path segment is kept — a
 * browser sends a bare name, but a script might send a path — and control
 * characters are refused, since the name ends up in a response header.
 */
export function cleanFilename(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const name = (raw.split(/[/\\]/).pop() ?? '').trim()
  if (name.length === 0 || name.length > MAX_ATTACHMENT_FILENAME_LENGTH) return undefined
  // oxlint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(name) ? undefined : name
}

/**
 * The declared type without parameters, or the generic one. Downloads are never
 * rendered inline, so a wrong type costs the reader a file association, not
 * safety — refusing the upload over it would cost them the file.
 */
export function cleanContentType(raw: unknown): string {
  if (typeof raw !== 'string') return FALLBACK_CONTENT_TYPE
  const type = (raw.split(';')[0] ?? '').trim().toLowerCase()
  return type.length <= 127 && CONTENT_TYPE.test(type) ? type : FALLBACK_CONTENT_TYPE
}

function answer(db: Db, leadId: number): Result<LeadDetail, AttachmentError> {
  const detail = getLead(db, leadId)
  return detail === undefined ? err('not_found') : ok(detail)
}

export function addAttachment(
  db: Db,
  leadId: number,
  file: NewAttachment,
  actor: string,
  quota: AttachmentQuota,
): Result<LeadDetail, AttachmentError> {
  const filename = cleanFilename(file.filename)
  if (filename === undefined || file.data.byteLength === 0) return err('invalid_attachment')
  if (file.data.byteLength > MAX_ATTACHMENT_BYTES) return err('attachment_too_large')
  const contentType = cleanContentType(file.contentType)
  const data = Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength)
  const sha256 = createHash('sha256').update(data).digest('hex')

  // Immediate, so the totals read here cannot change before the insert: two
  // uploads that each fit alone must not both commit.
  const outcome = db.transaction((tx) => {
    const [lead] = tx.select({ id: leads.id }).from(leads).where(eq(leads.id, leadId)).limit(1).all()
    if (lead === undefined) return 'not_found' as const
    const stored = storedBytes(tx, leadId)
    if (stored.lead + data.byteLength > quota.leadBytes || stored.total + data.byteLength > quota.totalBytes) {
      return 'attachment_quota_exceeded' as const
    }
    const [row] = tx
      .insert(leadAttachments)
      .values({ leadId, filename, contentType, size: data.byteLength, sha256, actor })
      .returning({ id: leadAttachments.id })
      .all()
    if (row === undefined) throw new Error('attachment insert returned no row')
    tx.insert(leadAttachmentBlobs).values({ attachmentId: row.id, data }).run()
    tx.insert(leadEvents)
      .values({
        leadId,
        type: 'attachment_added',
        payload: JSON.stringify({ attachmentId: row.id, filename, size: data.byteLength }),
        actor,
      })
      .run()
    return 'added' as const
  }, { behavior: 'immediate' })

  return outcome === 'added' ? answer(db, leadId) : err(outcome)
}

export function getAttachmentFile(
  db: Db,
  leadId: number,
  attachmentId: number,
): Result<AttachmentFile, AttachmentError> {
  const [row] = db
    .select({
      filename: leadAttachments.filename,
      contentType: leadAttachments.contentType,
      data: leadAttachmentBlobs.data,
    })
    .from(leadAttachments)
    .innerJoin(leadAttachmentBlobs, eq(leadAttachmentBlobs.attachmentId, leadAttachments.id))
    .where(and(eq(leadAttachments.id, attachmentId), eq(leadAttachments.leadId, leadId)))
    .limit(1)
    .all()
  return row === undefined ? err('attachment_not_found') : ok(row)
}

/** Deletes the bytes with the row — the blob cascades from it. */
export function removeAttachment(
  db: Db,
  leadId: number,
  attachmentId: number,
  actor: string,
): Result<LeadDetail, AttachmentError> {
  const outcome = db.transaction((tx) => {
    const [row] = tx
      .delete(leadAttachments)
      .where(and(eq(leadAttachments.id, attachmentId), eq(leadAttachments.leadId, leadId)))
      .returning({ filename: leadAttachments.filename, size: leadAttachments.size })
      .all()
    if (row === undefined) return 'attachment_not_found' as const
    tx.insert(leadEvents)
      .values({
        leadId,
        type: 'attachment_removed',
        payload: JSON.stringify({ attachmentId, filename: row.filename, size: row.size }),
        actor,
      })
      .run()
    return 'removed' as const
  })

  return outcome === 'removed' ? answer(db, leadId) : err(outcome)
}
