# 0020 — Inbound mail: a built-in SMTP receiver on a reply subdomain

- **Status:** Accepted
- **Date:** 2026-12-06
- **Amends:** [ADR-0019](0019-two-way-email.md)'s "Inbound by IMAP", the
  plus-addressed form of its reply token, and the per-funnel address's role
  in receiving. Everything else in ADR-0019 stands: the messages table, the
  match order after the token, the review queue, contact timers, stage
  emails, approval, sensitive flags and erasure.

## Context

ADR-0019 chose to poll an IMAP mailbox the operator already has, with the
reply token in a plus-address (`jobs+k7q2m9xw4t@example.com`). Before any
inbound code was written, the maintainer asked for the other road: Philo
receives mail itself. Philo is self-hosted, one business per box, so the
operator controls the host and its DNS, and the receiver it needs is narrow:
replies to mail Philo sent, and forwards to a lead's address. It is not a
mail server for the business.

Of the three IMAP drawbacks ADR-0019 accepted, two go away with a receiver:
there is no second mailbox credential to keep current, and no dependence on
the provider supporting subaddresses. The third, a minute of latency, goes
too. What a receiver costs instead is an MX record, an open port 25, and
spam handling that no provider does for us.

## Options considered

- **IMAP polling (ADR-0019).** Runs anywhere and inherits the provider's spam
  filter. Needs a mailbox, its password, and subaddressing.
- **A built-in receiver on the business's main domain.** Would take over the
  business's own mail. Out of the question.
- **A built-in receiver on a reply subdomain** (`reply.example.com`), whose
  MX points at Philo while the business's own mail stays where it is. Philo
  owns every address on it, so the token can be the whole local part.
- **Both.** Covers hosts that block port 25, at twice the build and test
  surface. Left for later: IMAP can return as a second transport by a new ADR
  if a deployment needs it.

## Decision

**Philo receives mail with its own SMTP listener, for one reply subdomain
the operator points at it. It accepts mail only for addresses it issued,
refuses everything else during the SMTP conversation, and answers 250 only
once the message is stored.**

### The listener

- Built on [smtp-server](https://github.com/nodemailer/smtp-server) (MIT-0)
  with [mailparser](https://github.com/nodemailer/mailparser) (MIT), both from
  Nodemailer's author, in the same process as everything else.
- **Off unless configured.** `PHILO_SMTP_LISTEN` (for example `0.0.0.0:2525`)
  turns it on; unset, Philo sends as today and the settings screen says
  replies will not come back. It is an environment variable, unlike the SMTP
  settings, because binding a port is the process's business, not data.
- **Port.** The container runs as a non-root user, so it listens on 2525 and
  the operator publishes host port 25 to it (`-p 25:2525`). DEPLOYMENT.md
  covers the firewall and the mapping. An HTTP reverse proxy does not carry
  SMTP, so the port is published from the container directly.
- **Receive only.** No AUTH, no relaying, no submission: the only
  recipients it accepts are its own. It never sends.
- **STARTTLS, opportunistic.** Offered with the certificate at
  `PHILO_SMTP_TLS_CERT` / `PHILO_SMTP_TLS_KEY` when set, otherwise a
  self-signed one generated into the data dir on first start. Sending servers
  rarely verify an MX's certificate, and refusing plaintext would lose mail
  from the ones that do not do TLS, so TLS is offered, not required.

### Addresses and the reply token

A new instance setting, **reply domain** (`reply.example.com`), set in
Settings beside the mail server. The operator adds one MX record for it
pointing at the Philo host. Two kinds of address on it are live:

- **`<token>@<reply domain>`**: a lead's address. The token is ADR-0019's
  `reply_token` (10 random base32 characters), now the whole local part, so
  no subaddressing is involved. Every message to the lead sets
  `Reply-To: "<funnel from name>" <token@reply domain>`, and forwarding a
  thread to it files the thread on that lead (5.5).
- **`inbox@<reply domain>`**: the review queue's own address, for mail an
  operator wants filed by hand. Mail to it is queued, never matched.

The From address stays on the sending domain the SMTP provider verified
(the funnel's `mail_address`, else the instance's). Only Reply-To uses the
reply domain, so outbound deliverability is unchanged and the reply domain
needs no SPF or DKIM of its own.

### What it accepts

- **At RCPT TO**, an address that is not one of the above, or names a token
  no lead holds, is refused with 550. That is most spam, refused for the cost
  of a lookup, with nothing stored. A deleted lead's token goes with its row
  (ADR-0019, Erasure), so mail to it is refused, and nothing tells the sender
  the lead ever existed beyond "no such user".
- **Size.** `SIZE` is advertised at 25 MB and larger messages are refused.
  Attachments then meet ADR-0008's per-file and quota limits as ADR-0019
  says.
- **Load.** At most 10 connections at once, no more than half of them from
  one connecting address, and 30 messages per connecting address per hour;
  past either, a 421 or 451 asks the sender to retry later. Tunable by
  environment variable. *Amended (#154):* "address" is the connecting IP
  (an IPv6 caller by its /64), never `MAIL FROM` or the `From` header, which
  the sender writes and can change per message. The review queue holds at
  most 40 unmatched messages; past that, `inbox@` mail gets a 452 until
  someone files or discards some. Mail to a lead's token is never queued, so
  it is never refused by this.
- **Authentication results.** SPF, DKIM and DMARC are checked with
  [mailauth](https://github.com/postalsys/mailauth) (MIT). A message that
  fails DMARC is still filed, with an `unverified` flag the PWA shows: a lead
  on a badly configured domain is still a lead, and refusing would bounce
  real replies. The flag joins ADR-0019's `flags` list. *Amended (#153):*
  only a DMARC **pass** lets mail speak for the business. A message whose
  From is one of the business's addresses and that does not pass (no
  policy, a lookup error, or no answer within 15 seconds) is filed as an
  ordinary reply with the `unverified` flag: never split as a staff forward,
  never attributed to a staff account, and it moves no contact clock. A
  business whose domain publishes no DMARC policy loses forward-to-file
  until it publishes one; uploading the `.eml` still works.
- **Matching** is ADR-0019's order with the first step now exact: the token
  is the recipient; then `In-Reply-To` / `References` for mail that reached
  `inbox@`; then the queue.

### Durability

A message gets `250` only after it is parsed and committed to SQLite, in one
transaction with its event and attachments. A failure to parse is a `550`
(the sender's problem, said to the sender); a failure to write is a `451`,
so the sending server keeps it and retries, for days by the usual MTA
schedule. That is also what covers Philo being down or restarting: mail
waits at the sender, not in Philo's memory.

### Bounces

Outbound mail still leaves through the operator's SMTP provider, whose
envelope sender (Return-Path) most providers set themselves, so delivery
reports go to the provider, not to Philo. A report that does reach the
receiver (sent to the Reply-To) is handled as ADR-0019 says. Philo does not
try to rewrite the envelope sender.

## Consequences

- Replies land in seconds, with no mailbox password stored and no
  subaddressing needed; the token address also reads as one plain address.
- An operator must add an MX record and open port 25 to receive. A host that
  blocks inbound 25 cannot receive until an IMAP transport exists; ADR-0019's
  IMAP design is the starting point for that ADR.
- Philo is now an internet-facing SMTP endpoint. The accept-only-our-own
  rule, the caps and the no-relay design keep that surface small, and a
  fuzzed or malformed session must only ever cost one refused message.
  Tests drive the listener over a real socket.
- No provider spam filter stands behind it. Refusing unknown recipients
  removes the bulk; what remains is mail to a real token, which is the lead
  or someone the lead forwarded to. Revisit with a scoring filter only if
  that proves noisy.
- 5.3 builds this transport; ROADMAP's 5.3 and 5.5 read "the reply domain"
  where they said the mailbox.
