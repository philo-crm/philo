/*
 * Inbound mail as the receiver and the .eml upload hand it on — ADR-0019,
 * ADR-0020. Its own module so filing and importing can share it.
 */

/** ADR-0019's ceilings for a stored inbound message. */
export const MAX_INBOUND_SUBJECT_LENGTH = 300
export const MAX_INBOUND_BODY_LENGTH = 100_000

/** How long an unassigned message waits in the review queue — ADR-0019. */
export const UNMATCHED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Unassigned messages the review queue may hold. Anyone can write to `inbox@`,
 * so past this the receiver asks the sender to retry rather than store more;
 * mail that names a lead is filed regardless.
 */
export const MAX_UNMATCHED_MESSAGES = 40

export interface InboundAttachment {
  filename: string | undefined
  contentType: string
  content: Buffer
}

/** What the receiver hands over once a message is parsed. */
export interface InboundMail {
  /** The envelope recipients the receiver accepted, lowercased. */
  recipients: string[]
  /** The reply domain they were accepted for. */
  replyDomain: string
  /** The author: the `From` header's address, else the envelope sender. Lowercased. */
  from: string
  subject: string
  text: string
  messageId: string | undefined
  inReplyTo: string | undefined
  references: string[]
  /** The `Date` header, when it parses. */
  date: Date | undefined
  auto: boolean
  /** Failed DMARC — filed anyway, labelled (ADR-0020). */
  unverified: boolean
  attachments: InboundAttachment[]
}

