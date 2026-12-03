import webpush, { WebPushError } from 'web-push'
import type { Db } from '../db/index.ts'
import { activeAdmins, ROLES_ON_ACCOUNTS, type AccessPolicy } from '../auth/access.ts'
import { getLead, type LeadRecord } from '../leads/service.ts'
import type { LeadCreatedHook } from '../notify.ts'
import { PUSH_AGENT } from './destination.ts'
import { vapidSubject, type VapidKeys, type VapidKeysResult } from './keys.ts'
import {
  deleteAllSubscriptions,
  deleteSubscription,
  deliverableSubscriptions,
  sweepLapsedSubscriptions,
  type StoredSubscription,
} from './subscriptions.ts'

/**
 * The Declarative Web Push magic number — the format's version tag, and what
 * tells a user agent this payload can be rendered without waking a service
 * worker. Safari 18.4+ takes that path; everyone else lands in web/src/sw.js,
 * which reads the same `notification` object.
 */
const DECLARATIVE_WEB_PUSH_VERSION = 8030

/**
 * How long a push service should hold the message for a device that is offline.
 * A new lead is worth delivering late; it is not worth delivering tomorrow, and
 * the email has arrived regardless.
 */
const TTL_SECONDS = 6 * 60 * 60

/**
 * Socket inactivity timeout on a send — not a deadline on the whole request.
 * An endpoint is a URL an authenticated caller chose, and this is what stops
 * one that accepts the connection and then says nothing from holding a socket
 * per lead for as long as the process lives. A host that dribbles bytes slowly
 * still keeps its socket; that is a trade worth taking over cutting off a real
 * push service on a bad network.
 */
const SEND_TIMEOUT_MS = 10_000

/** Nothing on a phone's lock screen reads past this, and a push has a size budget. */
const MAX_TEXT_LENGTH = 200

/**
 * A push a receiver could not accept, ever: the subscription is gone. 404 is the
 * endpoint never existing, 410 is it having expired — every push service answers
 * one of the two, and both mean the row is dead rather than the send being
 * unlucky. Anything else (a 429, a 500, a timeout) is the service having a bad
 * moment and is left alone.
 */
const DEAD_SUBSCRIPTION_STATUSES: ReadonlySet<number> = new Set([404, 410])

/** The declarative payload, exactly as it goes on the wire. */
export interface DeclarativeNotification {
  web_push: number
  notification: {
    title: string
    body: string
    /** Where a tap lands. Required by the declarative format, and read by sw.js. */
    navigate: string
    /** Collapses a repeat for the same lead instead of stacking a second banner. */
    tag: string
  }
}

/** Substituted in tests. Production gets `web-push`. */
export type SendPush = (subscription: StoredSubscription, payload: string) => Promise<unknown>

export interface PushDeps {
  db: Db
  /** Builds the URL a tap opens, as it does on the email path. */
  appUrl: string
  vapidKeys: VapidKeys
  send?: SendPush | undefined
  /** Whose devices count — ADR-0012. Unset: roles live on the account. */
  access?: AccessPolicy | undefined
}

function clamp(value: string): string {
  return value.length <= MAX_TEXT_LENGTH ? value : `${value.slice(0, MAX_TEXT_LENGTH - 1)}…`
}

/**
 * What the banner says. The name if there is one — a lead reachable only by
 * phone has none, and "New lead" is still the fact worth waking someone for.
 * The body carries whatever contact detail exists, so the operator can decide
 * whether to open the app without opening the app.
 */
export function buildLeadNotification(lead: LeadRecord, appUrl: string): DeclarativeNotification {
  const name = lead.name?.trim() ?? ''
  const details = [lead.email, lead.phone, lead.source]
    .map((value) => value?.trim() ?? '')
    .filter((value) => value !== '')
  return {
    web_push: DECLARATIVE_WEB_PUSH_VERSION,
    notification: {
      title: clamp(name === '' ? 'New lead' : `New lead: ${name}`),
      body: clamp(details.length === 0 ? 'Open Philo to see the details.' : details.join(' · ')),
      navigate: `${appUrl.replace(/\/+$/, '')}/leads/${lead.id}`,
      tag: `philo-lead-${lead.id}`,
    },
  }
}

/**
 * The earliest account, as fallback contact for the VAPID `sub` claim. Only
 * consulted for a non-https base URL — see `vapidSubject`.
 */
function firstAdminEmail(db: Db, policy: AccessPolicy): string | undefined {
  return activeAdmins(db, policy)[0]?.email
}

function realSend(keys: VapidKeys, subject: string): SendPush {
  return (subscription, payload) =>
    webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      payload,
      {
        TTL: TTL_SECONDS,
        timeout: SEND_TIMEOUT_MS,
        // The stored endpoint was checked when it was saved, but a name can
        // resolve differently now; this agent refuses to dial a non-public address.
        agent: PUSH_AGENT,
        vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
      },
    )
}

/** A subscription the push service says no longer exists. */
function isDead(error: unknown): boolean {
  return error instanceof WebPushError && DEAD_SUBSCRIPTION_STATUSES.has(error.statusCode)
}

/**
 * Pushes the new lead to every subscribed browser, and forgets the ones that
 * have gone away.
 *
 * Never throws and never rejects: ADR-0004 makes push the best-effort channel
 * behind a guaranteed email, and DESIGN.md (Intake endpoint) puts every
 * downstream failure behind the 201 the form already has. A subscription that
 * fails is logged and skipped — one dead phone must not cost another its
 * notification.
 */
export async function sendNewLeadPush(deps: PushDeps, leadId: number): Promise<void> {
  try {
    const lead = getLead(deps.db, leadId)
    if (lead === undefined) return
    // Belt to the callers' braces: intake and the promotion route both withhold
    // the hook for a quarantined lead already.
    if (lead.isSpam) return

    const policy = deps.access ?? ROLES_ON_ACCOUNTS
    // The send path is where a lapsed device would be reached, so it is where
    // the lapse is swept.
    sweepLapsedSubscriptions(deps.db, policy)
    const subscriptions = deliverableSubscriptions(deps.db, policy)
    if (subscriptions.length === 0) return

    const send = deps.send ?? buildSender(deps)
    if (send === undefined) return

    const payload = JSON.stringify(buildLeadNotification(lead, deps.appUrl))
    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await send(subscription, payload)
        } catch (error: unknown) {
          handleSendFailure(deps.db, leadId, subscription, error)
        }
      }),
    )
  } catch (error: unknown) {
    console.error(`lead ${leadId}: new-lead push failed`, error)
  }
}

/** Undefined when there is no usable VAPID subject, which is a send that cannot be signed. */
function buildSender(deps: PushDeps): SendPush | undefined {
  const subject = vapidSubject(deps.appUrl, firstAdminEmail(deps.db, deps.access ?? ROLES_ON_ACCOUNTS))
  if (subject === undefined) {
    console.warn(
      'push: no VAPID contact could be determined, so no notification was sent. ' +
        'Set PHILO_PUBLIC_BASE_URL to the https URL you serve on.',
    )
    return undefined
  }
  return realSend(deps.vapidKeys, subject)
}

function handleSendFailure(db: Db, leadId: number, subscription: StoredSubscription, error: unknown): void {
  if (isDead(error)) {
    // Pruned rather than retried: the browser threw the subscription away, and
    // the row would otherwise be attempted on every lead forever.
    try {
      deleteSubscription(db, subscription.endpoint)
    } catch (deleteError: unknown) {
      console.error('push: could not prune a dead subscription', deleteError)
    }
    return
  }
  if (error instanceof WebPushError && error.statusCode === 403) {
    // Worth naming: this is what a stored subscription answers after the VAPID
    // pair it was made with was replaced. Re-subscribing in Settings fixes it.
    console.error(
      `lead ${leadId}: push refused the VAPID key for ${subscription.endpoint}. ` +
        'Turn notifications off and on again in Settings to re-subscribe.',
    )
    return
  }
  console.error(`lead ${leadId}: push failed for ${subscription.endpoint}`, error)
}

/**
 * Clears out subscriptions a regenerated keypair has orphaned. A row made with
 * the old pair can only ever answer 403 — never the 404 or 410 that prunes one
 * — so without this it would be attempted on every lead for the life of the
 * instance. Returns how many were dropped; zero on an ordinary boot.
 */
export function resetSubscriptionsForNewKeys(db: Db, vapid: VapidKeysResult): number {
  if (!vapid.generated) return 0
  const dropped = deleteAllSubscriptions(db)
  if (dropped > 0) {
    console.warn(
      `note: a new VAPID keypair was generated, so ${dropped} push subscription(s) were dropped. ` +
        'Turn notifications back on in Settings to re-subscribe.',
    )
  }
  return dropped
}

/** What `AppOptions.onLeadCreated` is wired to in production — see src/index.ts. */
export function createLeadPushHook(deps: PushDeps): LeadCreatedHook {
  return (lead) => {
    void sendNewLeadPush(deps, lead.id)
  }
}
