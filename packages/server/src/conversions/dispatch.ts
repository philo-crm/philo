/*
 * The core of conversion tracking — ADR-0015. A consumer of the change feed,
 * beside the live stream and webhooks: when a lead enters a stage a funnel's
 * connection reports, it works out the conversion once, from the few things it
 * may read, and hands it to the adapter in a batch. Best-effort and in memory,
 * like webhooks: a restart drops what is waiting.
 */

import { eq } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { leads } from '../db/schema.ts'
import type { ChangeEvent, ChangeFeed } from '../events/feed.ts'
import type { LeadRecord } from '../leads/service.ts'
import { isConsent, normalizeEmail, normalizePhone, sha256Hex } from './hashing.ts'
import type { Conversion, Fetch, SendContext, SendOutcome } from './provider.ts'
import {
  countSent,
  countSkipped,
  currentTarget,
  enabledTargets,
  externalIdSalt,
  recordOutcome,
  type ConversionTarget,
} from './service.ts'

export interface ConversionTuning {
  fetch?: Fetch | undefined
  timeoutMs?: number | undefined
  /** Waits before each retry; its length is how many retries there are. */
  retryDelaysMs?: readonly number[] | undefined
  /** How long conversions for one connection are gathered before they go as one batch. */
  batchWindowMs?: number | undefined
}

const TIMEOUT_MS = 10_000
const RETRY_DELAYS_MS = [10_000, 60_000] as const
const BATCH_WINDOW_MS = 5_000

interface Pending {
  leadId: number
  conversion: Conversion
}

export function sendContext(tuning: ConversionTuning): SendContext {
  return { fetch: tuning.fetch ?? ((url, init) => fetch(url, init)), timeoutMs: tuning.timeoutMs ?? TIMEOUT_MS }
}

/**
 * The conversion for `lead` entering its stage, or undefined when the rules say
 * it must not go: no consent, no id the platform issued while one is required,
 * or nothing left to match on. Reads the platform ids (from the named intake
 * keys and the captured click ids), the email, the phone and the consent
 * answer, and nothing else about the lead.
 */
export function buildConversion(
  target: ConversionTarget,
  lead: LeadRecord,
  eventName: string,
  change: { id: string; occurredAt: string },
  salt: string,
): Conversion | undefined {
  const { provider } = target
  if (target.consentKey !== '' && !isConsent(lead.fields[target.consentKey])) return undefined

  const ids: Record<string, string> = {}
  for (const [type, key] of Object.entries(target.clickIdKeys)) {
    const value = provider.normalizeId(type, lead.fields[key])
    if (value !== undefined) ids[type] = value
  }
  // Click ids captured at intake, for a type the intake keys gave nothing for — ADR-0018.
  const derived = provider.idsFromAttribution?.(lead.attribution, new Date(lead.createdAt)) ?? {}
  for (const [type, raw] of Object.entries(derived)) {
    if (ids[type] !== undefined || !provider.idTypes.includes(type)) continue
    const value = provider.normalizeId(type, raw)
    if (value !== undefined) ids[type] = value
  }
  if (target.requirePlatformId && Object.keys(ids).length === 0) return undefined

  let emailHash: string | undefined
  let phoneHash: string | undefined
  if (target.sendContact) {
    const email = normalizeEmail(lead.email)
    if (email !== undefined) emailHash = sha256Hex(provider.normalizeEmail?.(email) ?? email)
    const phone = normalizePhone(lead.phone, target.phoneCountryCode)
    if (phone !== undefined) phoneHash = sha256Hex(provider.normalizePhone?.(phone) ?? phone)
  }
  if (Object.keys(ids).length === 0 && emailHash === undefined && phoneHash === undefined) return undefined

  return {
    eventId: `philo-${lead.id}-${change.id}`,
    eventName,
    occurredAt: new Date(change.occurredAt),
    ids,
    emailHash,
    phoneHash,
    externalId: sha256Hex(`${salt}:${lead.id}`),
    consent: target.consentKey === '' ? undefined : true,
  }
}

function leadExists(db: Db, id: number): boolean {
  return db.select({ id: leads.id }).from(leads).where(eq(leads.id, id)).limit(1).all().length > 0
}

/** Reports stage entries to every enabled connection of the lead's funnel. Returns the stop. */
export function startConversionDelivery(db: Db, feed: ChangeFeed, tuning: ConversionTuning = {}): () => void {
  const context = sendContext(tuning)
  const delays = tuning.retryDelaysMs ?? RETRY_DELAYS_MS
  const queues = new Map<number, Pending[]>()
  const timers = new Set<NodeJS.Timeout>()

  function later(fn: () => void, ms: number) {
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (db.$client.open) fn()
    }, ms)
    timer.unref()
    timers.add(timer)
  }

  /** What may still go: the lead not erased, and young enough for the platform to take. */
  function stillSendable(target: ConversionTarget, items: Pending[]): Pending[] {
    const oldest = Date.now() - target.provider.maxAgeMs
    return items.filter((item) => item.conversion.occurredAt.getTime() > oldest && leadExists(db, item.leadId))
  }

  function record(id: number, outcome: SendOutcome) {
    try {
      recordOutcome(db, id, outcome.status, outcome.error)
    } catch (caught: unknown) {
      // A closed database at shutdown; the send itself already happened or not.
      console.error('could not record a conversion send', caught)
    }
  }

  function send(connectionId: number, items: Pending[], retry: number) {
    // Re-read on every attempt: turned off, deleted or emptied since means it does not go.
    const target = currentTarget(db, connectionId)
    if (target === undefined) return
    const batch = stillSendable(target, items)
    if (batch.length === 0) return
    void target.provider
      .send(
        batch.map((item) => item.conversion),
        target.config,
        target.secret,
        context,
      )
      .catch((caught: unknown): SendOutcome => {
        const message = caught instanceof Error ? caught.message : String(caught)
        return { status: null, ok: false, permanent: false, error: message }
      })
      .then((outcome) => {
        record(connectionId, outcome)
        if (outcome.ok) return countSent(db, connectionId, batch.length)
        const delay = delays[retry]
        if (outcome.permanent || delay === undefined) return
        later(() => send(connectionId, batch, retry + 1), delay)
      })
  }

  function flush(connectionId: number) {
    const items = queues.get(connectionId) ?? []
    queues.delete(connectionId)
    const target = currentTarget(db, connectionId)
    if (target === undefined) return
    for (let start = 0; start < items.length; start += target.provider.maxBatch) {
      send(connectionId, items.slice(start, start + target.provider.maxBatch), 0)
    }
  }

  function enqueue(connectionId: number, item: Pending) {
    const queue = queues.get(connectionId)
    if (queue !== undefined) return void queue.push(item)
    queues.set(connectionId, [item])
    later(() => flush(connectionId), tuning.batchWindowMs ?? BATCH_WINDOW_MS)
  }

  function onChange(event: ChangeEvent) {
    if (event.type === 'lead.deleted') {
      // Erasure: nothing waiting about this lead goes. Retries check again, by id.
      const { leadId } = event.data
      for (const [id, queue] of queues) queues.set(id, queue.filter((item) => item.leadId !== leadId))
      return
    }
    if (event.type !== 'lead.created' && event.type !== 'lead.stage_changed') return
    const { lead } = event.data
    if (lead === undefined || lead.isSpam) return
    const targets = enabledTargets(db, lead.funnelId)
    if (targets.length === 0) return
    const salt = externalIdSalt(db)
    for (const target of targets) {
      const eventName = target.stageEvents.get(lead.stageId)
      if (eventName === undefined) continue
      const conversion = buildConversion(target, lead, eventName, event, salt)
      if (conversion === undefined) countSkipped(db, target.id)
      else enqueue(target.id, { leadId: lead.id, conversion })
    }
  }

  const unsubscribe = feed.listen(onChange)
  return () => {
    unsubscribe()
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    queues.clear()
  }
}

/** The settings screen's Test: one call, no retries, answered with how it went. */
export async function testConnection(db: Db, target: ConversionTarget, tuning: ConversionTuning = {}): Promise<SendOutcome> {
  const outcome = await target.provider
    .test(target.config, target.secret, sendContext(tuning), [...target.stageEvents.values()])
    .catch((caught: unknown): SendOutcome => {
      const message = caught instanceof Error ? caught.message : String(caught)
      return { status: null, ok: false, permanent: false, error: message }
    })
  recordOutcome(db, target.id, outcome.status, outcome.error)
  return outcome
}
