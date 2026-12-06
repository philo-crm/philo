import { createHash } from 'node:crypto'
import { and, eq, isNull, lt, or } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { emailTemplates, leadEvents, leads, stages } from '../db/schema.ts'
import { readFunnelEmailSettings } from '../funnels/service.ts'
import { findLead } from '../leads/service.ts'
import { buildContext, renderBody, renderSubject } from './render.ts'
import { maxAttempts, retryDelayMs, scheduleWithTimer, type RetryTuning, type ScheduleRetry } from './retry.ts'
import { ackReplyTo } from './service.ts'
import {
  isEmailConfigured,
  normalizeEmailAddress,
  readEmailSettings,
  withFunnelOverrides,
  type EmailSettings,
} from './settings.ts'
import { stageTrigger } from './templates.ts'
import { smtpSender, type EmailSenderFactory } from './transport.ts'

/**
 * Stage emails — ADR-0019, roadmap 5.1. A funnel may keep one template per
 * stage, and a person moving a lead into that stage may choose to send it.
 * Nothing here runs on its own: a rule's move, an import, a funnel change all
 * leave it alone, because an email nobody asked for cannot be taken back.
 */

/** Why a requested stage email is not going out. */
export type StageEmailSkip =
  /** The move did not ask for one. */
  | 'not_requested'
  /** The lead was already in the stage, so nothing moved. */
  | 'unchanged'
  /** The stage has no email, or it is switched off, or it does not render. */
  | 'no_template'
  /** The lead has no address a mail server would take. */
  | 'no_email'
  /** SMTP is not set up. */
  | 'not_configured'
  /** The lead is quarantined as spam. */
  | 'spam'

/** What a move says about its stage email. */
export type StageEmailOutcome = { status: 'sending'; to: string } | { status: 'not_sent'; reason: StageEmailSkip }

/** The email as it would go out now, for the person to read before they send it. */
export interface StageEmailPreview {
  to: string
  subject: string
  body: string
  /**
   * Names this exact email. A move that passes it back sends only if the
   * email would still be the same, so the person sends what they read.
   */
  hash: string
}

/** Recipient, subject and body, so any change to what goes out changes it. */
function hashOf(to: string, subject: string, body: string): string {
  return createHash('sha256').update(`${to}\n${subject}\n${body}`).digest('hex').slice(0, 32)
}

interface StageEmailPlan extends StageEmailPreview {
  config: EmailSettings
  stageName: string
}

export interface StageEmailDeps {
  db: Db
  appUrl: string
  createSender?: EmailSenderFactory | undefined
  retry?: RetryTuning | undefined
  scheduleRetry?: ScheduleRetry | undefined
}

/**
 * Renders the stage's email for the lead as it stands, or says why there is
 * none. The template is the lead's own funnel's, so a stage from another
 * funnel never matches.
 */
export function planStageEmail(
  db: Db,
  appUrl: string,
  leadId: number,
  stageId: number,
): { ok: true; plan: StageEmailPlan } | { ok: false; reason: Exclude<StageEmailSkip, 'not_requested' | 'unchanged'> } {
  const lead = findLead(db, leadId)
  if (lead === undefined) return { ok: false, reason: 'no_template' }
  if (lead.isSpam) return { ok: false, reason: 'spam' }

  const [template] = db
    .select({ subject: emailTemplates.subject, body: emailTemplates.body, enabled: emailTemplates.enabled })
    .from(emailTemplates)
    .where(and(eq(emailTemplates.pipelineId, lead.funnelId), eq(emailTemplates.trigger, stageTrigger(stageId))))
    .limit(1)
    .all()
  if (template === undefined || !template.enabled) return { ok: false, reason: 'no_template' }

  // The same boundary the acknowledgment uses: no whitespace, so a stored
  // address cannot write headers.
  const to = lead.email === null ? undefined : normalizeEmailAddress(lead.email)
  if (to === undefined) return { ok: false, reason: 'no_email' }

  const funnel = readFunnelEmailSettings(db, lead.funnelId)
  const config = withFunnelOverrides(readEmailSettings(db), funnel)
  if (!isEmailConfigured(config)) return { ok: false, reason: 'not_configured' }

  const context = buildContext(lead, {
    businessName: config.businessName,
    fromName: config.fromName,
    funnelName: funnel?.name ?? '',
    appUrl,
  })
  const subject = renderSubject(template.subject, context)
  const body = renderBody(template.body, context)
  if (subject === undefined || body === undefined) return { ok: false, reason: 'no_template' }

  const [stage] = db.select({ name: stages.name }).from(stages).where(eq(stages.id, stageId)).limit(1).all()
  return {
    ok: true,
    plan: { to, subject, body, hash: hashOf(to, subject, body), config, stageName: stage?.name ?? 'stage' },
  }
}

/** For the PWA's confirm step: what would be sent, or null and why not. */
export function previewStageEmail(
  db: Db,
  appUrl: string,
  leadId: number,
  stageId: number,
): { email: StageEmailPreview; reason: null } | { email: null; reason: StageEmailSkip } {
  const planned = planStageEmail(db, appUrl, leadId, stageId)
  if (!planned.ok) return { email: null, reason: planned.reason }
  const { to, subject, body, hash } = planned.plan
  return { email: { to, subject, body, hash }, reason: null }
}

/**
 * The send went out: on the timeline as the person who asked for it, and
 * `last_contact_at` moves, because a person reached the lead — ADR-0019. One
 * transaction, so the clock never moves without the event that explains it.
 */
function recordSent(db: Db, leadId: number, stageId: number, subject: string, to: string, actor: string): void {
  const sentAt = new Date()
  db.transaction((tx) => {
    tx.insert(leadEvents)
      .values({
        leadId,
        type: 'email_sent',
        payload: JSON.stringify({ template: stageTrigger(stageId), subject, to }),
        actor,
        createdAt: sentAt,
      })
      .run()
    tx.update(leads)
      .set({ lastContactAt: sentAt })
      .where(and(eq(leads.id, leadId), or(isNull(leads.lastContactAt), lt(leads.lastContactAt, sentAt))))
      .run()
  })
}

/** Given up on, said once on the timeline — the same shape as the arrival emails' note. */
function recordGaveUp(db: Db, leadId: number, stageId: number, stageName: string, attempts: number, error: unknown): void {
  const reason = (error instanceof Error ? error.message : String(error)).trim().slice(0, 400) || 'no reason given'
  db.insert(leadEvents)
    .values({
      leadId,
      type: 'note_added',
      payload: JSON.stringify({
        note:
          `Could not send the ${stageName} email after ${attempts} attempt${attempts === 1 ? '' : 's'}: ` +
          `${reason}. Philo will not try this one again.`,
        system: true,
        emailFailed: stageTrigger(stageId),
      }),
      actor: 'system',
    })
    .run()
}

function logged(leadId: number, write: () => void): void {
  try {
    write()
  } catch (error: unknown) {
    console.error(`lead ${leadId}: could not record the stage email on the timeline`, error)
  }
}

/**
 * Sends the stage's email and records it, retrying a failure on the same
 * schedule as the arrival emails. Re-rendered on every attempt, so a lead
 * erased in between is simply not sent to. The retries live in memory: a
 * restart in the middle drops the send, and the timeline shows no email.
 * Never throws.
 */
export async function sendStageEmail(
  deps: StageEmailDeps,
  leadId: number,
  stageId: number,
  actor: string,
  /** The email the mover confirmed. A retry that would send anything else gives up instead. */
  confirmed: string,
  attempt = 1,
): Promise<void> {
  let stageName = 'stage'
  try {
    const planned = planStageEmail(deps.db, deps.appUrl, leadId, stageId)
    if (!planned.ok || planned.plan.hash !== confirmed) {
      // The first attempt was planned a moment ago by the route, so this is a
      // retry finding things changed: the template, the address, SMTP. Said on
      // the timeline, because the mover was told it was sending. An erased
      // lead has no timeline to say it on, and needs nothing.
      if (findLead(deps.db, leadId) !== undefined) {
        const why = planned.ok ? 'the email changed after it was confirmed' : `it can no longer be sent (${planned.reason})`
        const [stage] = deps.db.select({ name: stages.name }).from(stages).where(eq(stages.id, stageId)).limit(1).all()
        const tried = Math.max(attempt - 1, 1)
        logged(leadId, () => recordGaveUp(deps.db, leadId, stageId, stage?.name ?? stageName, tried, new Error(why)))
      }
      return
    }
    const { plan } = planned
    stageName = plan.stageName
    const send = (deps.createSender ?? smtpSender)(plan.config)
    const { accepted } = await send({
      to: [plan.to],
      subject: plan.subject,
      html: plan.body,
      replyTo: ackReplyTo(plan.config),
    })
    if (accepted.length === 0) throw new Error('no recipient was accepted')
    logged(leadId, () => recordSent(deps.db, leadId, stageId, plan.subject, plan.to, actor))
  } catch (error: unknown) {
    console.error(`lead ${leadId}: stage email failed`, error)
    const limit = maxAttempts(deps.retry)
    if (attempt >= limit) {
      logged(leadId, () => recordGaveUp(deps.db, leadId, stageId, stageName, limit, error))
      return
    }
    ;(deps.scheduleRetry ?? scheduleWithTimer)(() => {
      void sendStageEmail(deps, leadId, stageId, actor, confirmed, attempt + 1)
    }, retryDelayMs(attempt, deps.retry))
  }
}
