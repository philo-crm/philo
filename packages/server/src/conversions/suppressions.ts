/*
 * What has gone, and who must never go — ADR-0023. The send-once record
 * (`conversion_sends`) and the instance's opt-out list
 * (`conversion_suppressions`), which holds hashes only.
 */

import { and, desc, eq, isNull } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { conversionConnections, conversionSends, conversionSuppressions, leads } from '../db/schema.ts'
import { err, ok, type Result } from '../result.ts'
import { gmailRule, normalizeEmail, normalizePhone, sha256Hex } from './hashing.ts'

// --- Send once ---------------------------------------------------------------

/** Claims the send. False when this connection already sent, or is sending, this event for the lead. */
export function claimSend(db: Db, connectionId: number, leadId: number, eventName: string): boolean {
  return (
    db.insert(conversionSends).values({ connectionId, leadId, eventName }).onConflictDoNothing().run().changes > 0
  )
}

function sendKey(connectionId: number, leadId: number, eventName: string) {
  return and(
    eq(conversionSends.connectionId, connectionId),
    eq(conversionSends.leadId, leadId),
    eq(conversionSends.eventName, eventName),
  )
}

export function markSent(db: Db, connectionId: number, leadId: number, eventName: string): void {
  db.update(conversionSends).set({ sentAt: new Date() }).where(sendKey(connectionId, leadId, eventName)).run()
}

/** Gives back a claim that never went, so a later entry can try again. */
export function releaseSend(db: Db, connectionId: number, leadId: number, eventName: string): void {
  db.delete(conversionSends)
    .where(and(sendKey(connectionId, leadId, eventName), isNull(conversionSends.sentAt)))
    .run()
}

/** At boot: claims whose in-memory queue is gone. */
export function releaseUnsent(db: Db): void {
  db.delete(conversionSends).where(isNull(conversionSends.sentAt)).run()
}

// --- The opt-out list ----------------------------------------------------------

export type SuppressionKind = 'email' | 'phone'

export interface SuppressionRecord {
  id: number
  kind: SuppressionKind
  /** SHA-256 hex. Never the address or number itself. */
  hash: string
  actor: string
  createdAt: string
}

export type SuppressionError =
  | 'invalid_request'
  | 'invalid_email'
  | 'invalid_phone'
  | 'phone_needs_country_code'
  | 'invalid_phone_country_code'
  | 'lead_not_found'
  | 'nothing_to_suppress'
  | 'suppression_not_found'

/** The email's opt-out hash: the core's normalization with the Gmail rule always applied. */
export function emailSuppressionHash(raw: string | null): string | undefined {
  const email = normalizeEmail(raw)
  return email === undefined ? undefined : sha256Hex(gmailRule(email))
}

/** The phone's opt-out hash, as E.164 digits with `countryCode` for a number written without a prefix. */
export function phoneSuppressionHash(raw: string | null, countryCode: string): string | undefined {
  const digits = normalizePhone(raw, countryCode)
  return digits === undefined ? undefined : sha256Hex(digits)
}

function hashListed(db: Db, kind: SuppressionKind, hash: string): boolean {
  return (
    db
      .select({ id: conversionSuppressions.id })
      .from(conversionSuppressions)
      .where(and(eq(conversionSuppressions.kind, kind), eq(conversionSuppressions.hash, hash)))
      .limit(1)
      .all().length > 0
  )
}

/** Whether a lead with this email and phone must not be sent, read with a connection's country code. */
export function isSuppressed(db: Db, email: string | null, phone: string | null, countryCode: string): boolean {
  const emailHash = emailSuppressionHash(email)
  if (emailHash !== undefined && hashListed(db, 'email', emailHash)) return true
  const phoneHash = phoneSuppressionHash(phone, countryCode)
  return phoneHash !== undefined && hashListed(db, 'phone', phoneHash)
}

/** The country codes the instance's connections fill in, for a number written without one. */
function instanceCountryCodes(db: Db): string[] {
  const codes = db
    .selectDistinct({ code: conversionConnections.phoneCountryCode })
    .from(conversionConnections)
    .all()
    .map((row) => row.code)
  return codes.filter((code) => code !== '')
}

function phoneHashes(db: Db, raw: string, countryCode: string | undefined): string[] {
  const international = /^\s*(\+|00)/.test(raw)
  if (international) {
    const hash = phoneSuppressionHash(raw, '')
    return hash === undefined ? [] : [hash]
  }
  const codes = countryCode !== undefined ? [countryCode] : instanceCountryCodes(db)
  return [...new Set(codes.map((code) => phoneSuppressionHash(raw, code)).filter((hash) => hash !== undefined))]
}

export interface SuppressionInput {
  email?: unknown
  phone?: unknown
  countryCode?: unknown
  leadId?: unknown
}

function toRecord(row: typeof conversionSuppressions.$inferSelect): SuppressionRecord {
  return {
    id: row.id,
    kind: row.kind as SuppressionKind,
    hash: row.hash,
    actor: row.actor,
    createdAt: row.createdAt.toISOString(),
  }
}

function insertHashes(db: Db, kind: SuppressionKind, hashes: string[], actor: string): void {
  for (const hash of hashes) db.insert(conversionSuppressions).values({ kind, hash, actor }).onConflictDoNothing().run()
}

/**
 * Adds an email, a phone, or a lead's email and phone to the list. Answers the
 * entries that now cover them, old and new. Adding twice is not an error.
 */
export function addSuppressions(db: Db, input: SuppressionInput, actor: string): Result<SuppressionRecord[], SuppressionError> {
  let countryCode: string | undefined
  if (input.countryCode !== undefined && input.countryCode !== null && input.countryCode !== '') {
    if (typeof input.countryCode !== 'string') return err('invalid_phone_country_code')
    const code = input.countryCode.trim().replace(/^\+/, '')
    if (!/^[1-9]\d{0,3}$/.test(code)) return err('invalid_phone_country_code')
    countryCode = code
  }

  const emails: string[] = []
  const phones: string[] = []

  if (input.leadId !== undefined) {
    if (input.email !== undefined || input.phone !== undefined) return err('invalid_request')
    if (typeof input.leadId !== 'number' || !Number.isSafeInteger(input.leadId)) return err('invalid_request')
    const [lead] = db
      .select({ email: leads.email, phone: leads.phone })
      .from(leads)
      .where(eq(leads.id, input.leadId))
      .limit(1)
      .all()
    if (lead === undefined) return err('lead_not_found')
    const emailHash = emailSuppressionHash(lead.email)
    if (emailHash !== undefined) emails.push(emailHash)
    // A number the lead wrote without a prefix, and no code to read it with, is left out; the email still counts.
    if (lead.phone !== null) phones.push(...phoneHashes(db, lead.phone, countryCode))
  } else {
    if (input.email === undefined && input.phone === undefined) return err('invalid_request')
    if (input.email !== undefined) {
      if (typeof input.email !== 'string') return err('invalid_email')
      const hash = emailSuppressionHash(input.email)
      if (hash === undefined) return err('invalid_email')
      emails.push(hash)
    }
    if (input.phone !== undefined) {
      if (typeof input.phone !== 'string' || input.phone.trim() === '') return err('invalid_phone')
      const international = /^\s*(\+|00)/.test(input.phone)
      if (!international && countryCode === undefined && instanceCountryCodes(db).length === 0) {
        return err('phone_needs_country_code')
      }
      const hashes = phoneHashes(db, input.phone, countryCode)
      if (hashes.length === 0) return err('invalid_phone')
      phones.push(...hashes)
    }
  }

  if (emails.length === 0 && phones.length === 0) return err('nothing_to_suppress')
  db.transaction((tx) => {
    insertHashes(tx as unknown as Db, 'email', emails, actor)
    insertHashes(tx as unknown as Db, 'phone', phones, actor)
  })
  const wanted = new Set([...emails.map((hash) => `email:${hash}`), ...phones.map((hash) => `phone:${hash}`)])
  return ok(listSuppressions(db).filter((entry) => wanted.has(`${entry.kind}:${entry.hash}`)))
}

export function listSuppressions(db: Db): SuppressionRecord[] {
  return db
    .select()
    .from(conversionSuppressions)
    .orderBy(desc(conversionSuppressions.id))
    .all()
    .map(toRecord)
}

export function deleteSuppression(db: Db, id: number): Result<SuppressionRecord[], SuppressionError> {
  const deleted = db.delete(conversionSuppressions).where(eq(conversionSuppressions.id, id)).run()
  if (deleted.changes === 0) return err('suppression_not_found')
  return ok(listSuppressions(db))
}
