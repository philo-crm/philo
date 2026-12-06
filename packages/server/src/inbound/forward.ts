/*
 * Splitting a forwarded thread into its messages — ADR-0019 (5.5). Mail
 * clients mark a forward with a separator line and a block of `Key: value`
 * headers (From, Date or Sent, Subject, To) before the forwarded body. Only
 * unquoted lines count: a separator inside a `>` quote is someone else's
 * forward and stays part of that message's text. Nothing here guesses: a
 * forward whose markers do not parse is not split.
 */

export interface ForwardedPart {
  /** The forwarded message's author, lowercased; '' when it named none. */
  from: string
  /** The forwarded message's own date, when it parses. */
  date: Date | undefined
  subject: string
  /** The first address the forwarded To header names; '' when none. */
  to: string
  body: string
}

export interface SplitForward {
  /** What the forwarder wrote above the first forwarded message. */
  note: string
  /** Oldest last, as clients nest them: the first is the most recent. */
  parts: ForwardedPart[]
}

/** Gmail, Apple Mail, Thunderbird, Outlook and the plain underline Outlook uses. */
const SEPARATORS = [
  /^-{2,}\s*forwarded message\s*-{2,}$/i,
  /^begin forwarded message:?$/i,
  /^-{2,}\s*original message\s*-{2,}$/i,
  /^_{10,}$/,
]

/** The header names forwarded blocks carry; `sent` is Outlook's date. */
const HEADER = /^(from|date|sent|subject|to|cc|reply-to):\s*(.*)$/i

/** Most forwards fit easily; a pathological one stops here and keeps the rest as text. */
const MAX_PARTS = 50

function isSeparator(line: string): boolean {
  const trimmed = line.trim()
  return SEPARATORS.some((pattern) => pattern.test(trimmed))
}

/** `Name <a@b>`, `Name [mailto:a@b]`, or a bare address. */
export function addressIn(raw: string): string {
  const value = raw.slice(0, 998)
  const bracketed = /<([^<>\s]+@[^<>\s]+)>/.exec(value) ?? /\[mailto:([^\]\s]+@[^\]\s]+)\]/i.exec(value)
  if (bracketed?.[1] !== undefined) return bracketed[1].toLowerCase()
  const bare = /[^\s<>"'[\]()]+@[^\s<>"'[\]()]+\.[^\s<>"'[\]()]+/.exec(value)
  return bare === null ? '' : bare[0].toLowerCase()
}

/** Gmail writes "Mon, Dec 1, 2026 at 10:02 AM", which Date reads once the "at" goes. */
export function forwardedDate(value: string): Date | undefined {
  const cleaned = value.replace(/\s+at\s+/i, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned === '') return undefined
  const date = new Date(cleaned)
  return Number.isNaN(date.getTime()) ? undefined : date
}

interface Block {
  headers: Map<string, string>
  /** The line after the header block. */
  next: number
}

/** The header block after a separator, or undefined when there is no From. */
function readHeaders(lines: string[], start: number): Block | undefined {
  let index = start
  while (index < lines.length && lines[index]!.trim() === '') index++
  const headers = new Map<string, string>()
  let last: string | undefined
  for (; index < lines.length; index++) {
    const line = lines[index]!
    if (line.trim() === '') break
    const match = HEADER.exec(line.trim())
    if (match !== null) {
      last = match[1]!.toLowerCase()
      if (!headers.has(last)) headers.set(last, match[2]!.trim())
    } else if (last !== undefined && /^\s/.test(line)) {
      // A folded header, as a long To list wraps.
      headers.set(last, `${headers.get(last) ?? ''} ${line.trim()}`)
    } else {
      break
    }
  }
  if (!headers.has('from')) return undefined
  return { headers, next: index }
}

/** The thread inside a forward, or undefined when no marker parses. */
export function splitForward(text: string): SplitForward | undefined {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const starts: Array<{ separator: number; block: Block }> = []
  for (let index = 0; index < lines.length && starts.length < MAX_PARTS; index++) {
    if (!isSeparator(lines[index]!)) continue
    const block = readHeaders(lines, index + 1)
    if (block === undefined) continue
    starts.push({ separator: index, block })
    index = block.next - 1
  }
  if (starts.length === 0) return undefined
  const parts = starts.map(({ block }, position) => {
    const end = starts[position + 1]?.separator ?? lines.length
    const headers = block.headers
    return {
      from: addressIn(headers.get('from') ?? ''),
      date: forwardedDate(headers.get('date') ?? headers.get('sent') ?? ''),
      subject: (headers.get('subject') ?? '').replace(/\s+/g, ' ').trim(),
      to: addressIn(headers.get('to') ?? ''),
      body: lines.slice(block.next, end).join('\n').trim(),
    }
  })
  return { note: lines.slice(0, starts[0]!.separator).join('\n').trim(), parts }
}

/** "Fwd: Fw: Re: Hello" → "Re: Hello": a forward's prefixes say nothing about the message. */
export function stripForwardPrefix(subject: string): string {
  return subject.replace(/^(\s*(fwd?|fw)\s*:\s*)+/i, '').trim()
}
