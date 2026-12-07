import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser'
import { SMTPServer, type SMTPServerAddress, type SMTPServerDataStream, type SMTPServerSession } from 'smtp-server'
import { addressBlock } from '../client-key.ts'
import type { Db } from '../db/index.ts'
import { readEmailSettings } from '../email/settings.ts'
import type { ChangeFeed } from '../events/feed.ts'
import type { AttachmentQuota } from '../leads/attachments.ts'
import { textOfHtml } from '../messages/service.ts'
import { fileInbound, purgeUnmatched, type FileOutcome, type InboundMail } from './file.ts'
import { setReceiving } from './state.ts'
import { INBOX_LOCAL_PART, isReplyToken, leadIdForToken } from './tokens.ts'

/*
 * Philo's own SMTP receiver — ADR-0020. Receive only: no AUTH, no relay, and
 * the only recipients it accepts are the reply domain's `inbox@` and token
 * addresses that name a lead. Everything else is refused in the SMTP
 * conversation, so nothing is stored for it. A message gets 250 only once it
 * is committed.
 */

/** ADR-0020: SIZE is advertised at 25 MB. */
export const MAX_INBOUND_BYTES = 25 * 1024 * 1024
export const DEFAULT_MAX_CLIENTS = 10
/** Messages per connecting address (an IPv6 /64) per hour. */
export const DEFAULT_SENDER_HOURLY = 30
/** Connections one address may hold at once, and always fewer than maxClients. */
const MAX_CONNECTIONS_PER_ADDRESS = 3
/** Addresses whose hour is remembered; the least recently seen go first. */
const MAX_TRACKED_ADDRESSES = 10_000
/** Recipients one message may name; ours are one or two. */
const MAX_RECIPIENTS = 10
const HOUR_MS = 60 * 60 * 1000
const AUTH_TIMEOUT_MS = 15_000

/** Whether the message failed DMARC. Anything inconclusive is not a failure. */
export type DmarcCheck = (
  message: Buffer,
  session: { ip: string; helo: string; sender: string | undefined },
) => Promise<boolean>

export interface ReceiverOptions {
  db: Db
  host: string
  port: number
  quota: AttachmentQuota
  /** PEM files; without them smtp-server's own self-signed pair is offered. */
  tlsCert?: string | undefined
  tlsKey?: string | undefined
  maxClients?: number | undefined
  /** SIZE, in bytes; tests shrink it. */
  maxBytes?: number | undefined
  senderHourly?: number | undefined
  /** Replaced in tests, which have no DNS. */
  checkDmarc?: DmarcCheck | undefined
  /** Where a message stored on a lead is announced — ADR-0019, #144. */
  changes?: ChangeFeed | undefined
}

/**
 * `lead.message` per message newly stored on a lead, then one `lead.updated`.
 * A duplicate or mail left in the review queue announces nothing. Never throws.
 */
export function publishFiled(changes: ChangeFeed | undefined, db: Db, outcome: FileOutcome): void {
  if (changes === undefined) return
  if (outcome.status === 'filed' && outcome.leadId !== null) changes.publishMessages(db, outcome.leadId, [outcome.id])
  else if (outcome.status === 'imported') changes.publishMessages(db, outcome.leadId, outcome.ids)
}

export interface RunningReceiver {
  server: SMTPServer
  /** The bound port, which differs from the asked one only when that was 0. */
  port: number
  close(): Promise<void>
}

/** A refusal smtp-server turns into an SMTP reply with this code. */
function smtpError(code: number, message: string): Error {
  return Object.assign(new Error(message), { responseCode: code })
}

/** mailauth, bounded: a slow DNS answer must not hold the sender for long. */
const mailauthDmarc: DmarcCheck = async (message, session) => {
  const { authenticate } = await import('mailauth')
  const check = authenticate(message, {
    ip: session.ip,
    helo: session.helo,
    sender: session.sender,
    mta: hostname(),
    disableArc: true,
    disableBimi: true,
  }).then((result) => result.dmarc !== false && result.dmarc.status.result === 'fail')
  const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), AUTH_TIMEOUT_MS).unref())
  return Promise.race([check, timeout]).catch(() => false)
}

function firstAddress(value: AddressObject | AddressObject[] | undefined): string | undefined {
  const objects = value === undefined ? [] : Array.isArray(value) ? value : [value]
  for (const object of objects) {
    for (const entry of object.value) {
      if (entry.address !== undefined && entry.address !== '') return entry.address.toLowerCase()
    }
  }
  return undefined
}

function header(parsed: ParsedMail, name: string): string {
  const value = parsed.headers.get(name)
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value.toLowerCase()
  if (typeof value === 'object' && 'value' in value && typeof value.value === 'string') return value.value.toLowerCase()
  return String(value).toLowerCase()
}

/** An auto-reply, a bounce or bulk mail — ADR-0019: filed, never counted as a reply. */
export function isAutomatic(parsed: ParsedMail, from: string): boolean {
  const submitted = header(parsed, 'auto-submitted')
  if (submitted !== '' && submitted !== 'no') return true
  if (['bulk', 'auto_reply', 'list', 'junk'].includes(header(parsed, 'precedence'))) return true
  if (parsed.headers.has('x-autoreply') || parsed.headers.has('x-autorespond')) return true
  if (header(parsed, 'content-type').startsWith('multipart/report')) return true
  return /^(mailer-daemon|postmaster)@/.test(from)
}

function referencesOf(parsed: ParsedMail): string[] {
  const refs = parsed.references
  if (refs === undefined) return []
  return (Array.isArray(refs) ? refs : refs.split(/\s+/)).filter((ref) => ref !== '').slice(-50)
}

/** Parsed mail as the filer takes it. */
export function toInboundMail(parsed: ParsedMail, recipients: string[], replyDomain: string, envelopeFrom: string | undefined): InboundMail {
  const from = firstAddress(parsed.from) ?? envelopeFrom?.toLowerCase() ?? ''
  const text = parsed.text !== undefined && parsed.text.trim() !== '' ? parsed.text : typeof parsed.html === 'string' ? textOfHtml(parsed.html) : ''
  return {
    recipients,
    replyDomain,
    from,
    subject: parsed.subject ?? '',
    text,
    messageId: parsed.messageId,
    inReplyTo: parsed.inReplyTo,
    references: referencesOf(parsed),
    date: parsed.date,
    auto: isAutomatic(parsed, from),
    unverified: false,
    attachments: parsed.attachments.map((file) => ({
      filename: file.filename,
      contentType: file.contentType,
      content: file.content,
    })),
  }
}

const PARSE_OPTIONS = { skipHtmlToText: true, skipTextLinks: true } as const

/**
 * Parses raw mail. mailparser reads a message attached whole
 * (`message/rfc822`) into the outer one's text and attachments, so a
 * forward-as-attachment arrives as one message. Throws when it does not parse.
 */
export async function parseMail(
  raw: Buffer,
  recipients: string[],
  replyDomain: string,
  envelopeFrom: string | undefined,
): Promise<InboundMail> {
  return toInboundMail(await simpleParser(raw, PARSE_OPTIONS), recipients, replyDomain, envelopeFrom)
}

/**
 * The message, up to the size limit. smtp-server keeps streaming past SIZE
 * and only marks the stream, so what is over is read and thrown away: the
 * rest of the DATA must still be consumed before the refusal can be sent.
 */
async function readAll(stream: SMTPServerDataStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    if (!stream.sizeExceeded) chunks.push(chunk as Buffer)
  }
  return stream.sizeExceeded ? Buffer.alloc(0) : Buffer.concat(chunks)
}

/**
 * What the load limits count against: the connecting address, an IPv6 /64 as
 * one. Never MAIL FROM or From, which the client picks anew per message.
 */
function addressKey(session: SMTPServerSession): string {
  return addressBlock(session.remoteAddress)
}

export async function startReceiver(options: ReceiverOptions): Promise<RunningReceiver> {
  const { db } = options
  const checkDmarc = options.checkDmarc ?? mailauthDmarc
  const senderHourly = options.senderHourly ?? DEFAULT_SENDER_HOURLY
  const maxClients = options.maxClients ?? DEFAULT_MAX_CLIENTS
  const perAddress = Math.max(1, Math.min(MAX_CONNECTIONS_PER_ADDRESS, maxClients - 1))
  const sent = new Map<string, number[]>()
  const connections = new Map<string, number>()
  const connectionKeys = new Map<string, string>()

  /**
   * Sliding hour per connecting address, counted at MAIL FROM so messages in
   * flight at once share it. An entry moves to the back on every attempt, so
   * when the map is full the addresses quiet the longest are dropped, never
   * one still being refused.
   */
  function allowAddress(key: string, now = Date.now()): boolean {
    const recent = (sent.get(key) ?? []).filter((at) => now - at < HOUR_MS)
    sent.delete(key)
    const allowed = recent.length < senderHourly
    if (allowed) recent.push(now)
    sent.set(key, recent)
    for (const oldest of sent.keys()) {
      if (sent.size <= MAX_TRACKED_ADDRESSES) break
      sent.delete(oldest)
    }
    return allowed
  }

  function acceptsRecipient(address: string): boolean {
    const domain = readEmailSettings(db).replyDomain
    if (domain === '') return false
    const at = address.lastIndexOf('@')
    if (at < 1 || address.slice(at + 1) !== domain) return false
    const local = address.slice(0, at)
    if (local === INBOX_LOCAL_PART) return true
    return isReplyToken(local) && leadIdForToken(db, local) !== undefined
  }

  const tls =
    options.tlsCert !== undefined && options.tlsKey !== undefined
      ? { cert: readFileSync(options.tlsCert), key: readFileSync(options.tlsKey) }
      : {}

  const server = new SMTPServer({
    ...tls,
    secure: false,
    name: hostname(),
    banner: 'Philo receives replies here only',
    authOptional: true,
    disabledCommands: ['AUTH'],
    size: options.maxBytes ?? MAX_INBOUND_BYTES,
    maxClients,
    logger: false,
    // The client's host name is not used for anything, so no DNS round trip per connection.
    disableReverseLookup: true,
    socketTimeout: 60_000,
    closeTimeout: 5_000,
    onConnect(session: SMTPServerSession, callback) {
      const key = addressKey(session)
      const open = connections.get(key) ?? 0
      if (open >= perAddress) {
        callback(smtpError(421, '4.7.0 Too many connections from this address, try again later'))
        return
      }
      connections.set(key, open + 1)
      connectionKeys.set(session.id, key)
      callback()
    },
    onClose(session: SMTPServerSession) {
      const key = connectionKeys.get(session.id)
      if (key === undefined) return
      connectionKeys.delete(session.id)
      const open = (connections.get(key) ?? 1) - 1
      if (open > 0) connections.set(key, open)
      else connections.delete(key)
    },
    onMailFrom(_address: SMTPServerAddress, session: SMTPServerSession, callback) {
      if (!allowAddress(addressKey(session))) {
        callback(smtpError(451, '4.7.1 Too much mail from this address, try again later'))
        return
      }
      callback()
    },
    onRcptTo(address: SMTPServerAddress, session: SMTPServerSession, callback) {
      try {
        if (session.envelope.rcptTo.length >= MAX_RECIPIENTS) {
          callback(smtpError(452, '4.5.3 Too many recipients'))
          return
        }
        if (!acceptsRecipient(address.address.toLowerCase())) {
          callback(smtpError(550, '5.1.1 No such user here'))
          return
        }
        callback()
      } catch (error: unknown) {
        console.error('smtp receiver: recipient check failed', error)
        callback(smtpError(451, '4.3.0 Try again later'))
      }
    },
    onData(stream: SMTPServerDataStream, session: SMTPServerSession, callback) {
      void (async () => {
        const message = await readAll(stream)
        if (stream.sizeExceeded) throw smtpError(552, '5.3.4 Message too big')
        const replyDomain = readEmailSettings(db).replyDomain
        const recipients = session.envelope.rcptTo.map((rcpt) => rcpt.address.toLowerCase())
        const envelopeFrom = session.envelope.mailFrom === false ? undefined : session.envelope.mailFrom.address
        let mail: InboundMail
        try {
          mail = await parseMail(message, recipients, replyDomain, envelopeFrom)
        } catch {
          throw smtpError(550, '5.6.0 Message could not be read')
        }
        mail.unverified = await checkDmarc(message, {
          ip: session.remoteAddress,
          helo: session.hostNameAppearsAs,
          sender: envelopeFrom,
        }).catch(() => false)
        let outcome: FileOutcome
        try {
          outcome = fileInbound(db, mail, options.quota)
        } catch (error: unknown) {
          console.error('smtp receiver: could not store a message', error)
          throw smtpError(451, '4.3.0 Could not store the message, try again later')
        }
        if (outcome.status === 'queue_full') throw smtpError(452, '4.3.1 The review queue is full, try again later')
        // After the commit, and outside the 451 path: the message is stored.
        publishFiled(options.changes, db, outcome)
      })().then(
        () => callback(),
        (error: unknown) => {
          if (error instanceof Error && 'responseCode' in error) callback(error)
          else {
            console.error('smtp receiver: message failed', error)
            callback(smtpError(451, '4.3.0 Try again later'))
          }
        },
      )
    },
  })
  server.on('error', (error) => console.error('smtp receiver:', error.message))

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error)
    server.server.once('error', onError)
    server.listen(options.port, options.host, () => {
      server.server.off('error', onError)
      resolve()
    })
  })
  setReceiving(true)

  // The review queue's 30 days — ADR-0019. Daily is plenty.
  const purge = () => {
    try {
      purgeUnmatched(db)
    } catch (error: unknown) {
      console.error('smtp receiver: queue purge failed', error)
    }
  }
  purge()
  const timer = setInterval(purge, 24 * HOUR_MS)
  timer.unref()

  const address = server.server.address()
  const port = typeof address === 'object' && address !== null ? address.port : options.port
  return {
    server,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(timer)
        setReceiving(false)
        server.close(() => resolve())
      }),
  }
}
