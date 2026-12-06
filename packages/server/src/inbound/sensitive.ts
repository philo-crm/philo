import type { InboundAttachment } from './mail.ts'

/*
 * Flagging inbound mail that looks sensitive — ADR-0019, D1: flag only. The
 * scan labels what arrived; it extracts nothing, stores no value, hides
 * nothing from anyone and adds no permission. It errs toward quiet: an id
 * number or a birth date counts only when the text says what it is (or the
 * number has the unmistakable US SSN shape), and a document is a PDF or an
 * image big enough not to be a signature logo. Philo does no OCR.
 */

export type SensitiveReason = 'id_number' | 'birth_date' | 'document'

/** The flag every hit carries, beside its reasons. */
export const SENSITIVE_FLAG = 'sensitive'

/** Lines are scanned one at a time and clipped, so no pattern sees a long run. */
const MAX_LINE = 500
const MAX_LINES = 5_000

/** 123-45-6789 or 123 45 6789, without the never-issued 000, 666 and 9xx areas, 00 groups or 0000 serials. */
const SSN = /(?:^|[^\d-])(?!000|666|9\d\d)\d{3}([- ])(?!00)\d{2}\1(?!0000)\d{4}(?![\d-])/

/** A label naming an id, then (after at most a few separators) something number-like. */
const ID_LABEL =
  /\b(?:ssn|social security(?: number| no\.?)?|sin|passport(?: number| no\.?)?|driver'?s? licen[cs]e(?: number| no\.?)?|dl ?#|national (?:id|insurance)(?: number| no\.?)?|tax id|itin)[ \t]{0,3}[:#]?[ \t]{0,3}[a-z]{0,3}\d[\d -]{4,18}\d/i

const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec'
/** A birth-date label, then a date within a few characters. */
const BIRTH_DATE = new RegExp(
  String.raw`\b(?:dob|d\.o\.b\.?|date of birth|birth ?date|born(?: on)?)[ \t]{0,3}[:\-]?[ \t]{0,3}` +
    String.raw`(?:\d{1,4}[/.\-]\d{1,2}[/.\-]\d{2,4}|(?:${MONTHS})[a-z]{0,6}\.? \d{1,2},? \d{4}|\d{1,2} (?:${MONTHS})[a-z]{0,6}\.? \d{4})`,
  'i',
)

/** Smaller images are logos and signatures. */
const MIN_IMAGE_BYTES = 20 * 1024
const DOCUMENT_EXTENSION = /\.(?:pdf|jpe?g|png|heic|heif|tiff?|webp)$/i

function isDocument(file: InboundAttachment): boolean {
  const type = file.contentType.toLowerCase()
  const name = file.filename ?? ''
  if (type === 'application/pdf' || name.toLowerCase().endsWith('.pdf')) return true
  const image = type.startsWith('image/') || DOCUMENT_EXTENSION.test(name)
  return image && file.content.byteLength >= MIN_IMAGE_BYTES
}

/** Why the text and files look sensitive; empty when they do not. */
export function sensitiveReasons(text: string, attachments: readonly InboundAttachment[] = []): SensitiveReason[] {
  const reasons = new Set<SensitiveReason>()
  const lines = text.split(/\r?\n/, MAX_LINES)
  for (const raw of lines) {
    const line = raw.slice(0, MAX_LINE)
    if (!reasons.has('id_number') && (SSN.test(line) || ID_LABEL.test(line))) reasons.add('id_number')
    if (!reasons.has('birth_date') && BIRTH_DATE.test(line)) reasons.add('birth_date')
    if (reasons.has('id_number') && reasons.has('birth_date')) break
  }
  if (attachments.some(isDocument)) reasons.add('document')
  return [...reasons]
}

/** The flags to store: `sensitive` and its reasons, after any others. */
export function withSensitiveFlags(flags: string[], reasons: readonly SensitiveReason[]): string[] {
  return reasons.length === 0 ? flags : [...flags, SENSITIVE_FLAG, ...reasons]
}
