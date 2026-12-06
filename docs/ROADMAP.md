# Philo roadmap

- **Status:** Accepted (2026-12-06)
- **Scope:** the feature work after the MVP, in the order it will be built

This is the order the team builds in. Each phase starts with its design step:
an ADR, an ADR amendment, or a DESIGN.md change. No code lands for a phase
until that step is merged. The design rules in [AGENTS.md](../AGENTS.md) still
govern every item: design first, single-tenant, and the scope guardrail.

The order comes from a comparison of Philo with general-purpose CRMs and with
hiring platforms. Philo is already strong on intake, agent access and erasure.
What it lacks is the daily work loop: next steps, conversations, saved views,
reports and repeat-applicant awareness.

## How to use this file

- Work top to bottom. A phase marked **parallel** can run at the same time as
  the phases it names.
- A slice is one PR. Its PR ticks its box here and adds its PR number.
- A slice that grows past one reviewable PR gets split here first, in a docs
  commit, before the code is written.
- A change of order, or a new phase, is a PR to this file. A design call
  inside a phase belongs in its ADR, not here.
- Each new ADR takes the next free number when it is written. This file names
  ADRs by subject, not by number.
- Open decisions (listed at the end) block only the slices that name them.

## Sequence

```mermaid
flowchart LR
  P1["1. Finish #83 (done)"] --> P2["2. Conversion tracking"]
  P1 --> P3["3. Rules read answers"]
  P1 --> P4["4. Next-step date"]
  P1 --> P5["5. Two-way email #82"]
  P4 -.-> P5
  P1 --> P6["6. Saved views + close reason"]
  P1 --> P7["7. Funnel reports"]
  P6 -.-> P7
  P8["8. Repeat-applicant hint"]
  P9["9. CSV import/export"]
```

Solid arrows are hard dependencies and dotted arrows are optional ones. Phases
8 and 9 depend on nothing and can fill gaps at any time.

## Phase 1: finish #83 (ADR-0014)

Design: [ADR-0014](adr/0014-typed-fields-checklists-stage-timers.md), Accepted.

- [x] 1.1 Stage timers, contact notes and the paged timeline (#105)
- [x] 1.2 Typed fields per funnel, filled from intake (#106)
- [x] 1.3 Screening checklists (#107)
- [x] 1.4 Stage rules: time in stage and no contact, created disabled,
      forced preview (#109). #83 is complete.

Settled in 1.4: promoting a lead out of spam restarts `stage_entered_at`. The
`noContactOver` filter still counts a never-contacted lead as over, while the
`no_contact` rule measures from the later of last contact and stage entry, as
ADR-0014 is written. Revisit if operators find the two confusing.

## Phase 2: conversion tracking (parallel with phases 3 and 4)

Depends on phase 1, which provides stage changes from rules, and on the
change feed (ADR-0010). Its ADR is already written, so this phase can start
as soon as it is accepted.

Philo reports a lead entering a chosen stage back to the ad platform that sent
it, so the operator's ads optimize toward qualified or hired leads, not form
fills. A shared module owns the privacy rules, and each platform is an
adapter. It is off per funnel until an admin turns it on, and by default it
sends only leads that carry an id the platform issued, as hashes and ids,
never field values.

- [x] 2.0 [ADR-0015](adr/0015-conversion-tracking-integrations.md),
      conversion tracking with Meta first (#110)
- [x] 2.1 Core module and the Meta adapter: the `conversion_connections`
      table, per-funnel settings, change-feed consumer, normalization and
      hashing, batching and retries, dropping queued sends on erasure; REST,
      SDK and admin MCP tools; the AGENTS.md guardrail wording. Split the
      adapter into its own PR if the slice is too large to review as one. (#112)
- [ ] 2.2 PWA connection settings in funnel settings, with the last outcome
      and a test send, and docs saying that hashed contact details are
      personal data and that a sent event can't be taken back
- [ ] 2.3 Short ADR for the Google Ads adapter's hosted OAuth consent flow
- [ ] 2.4 Google Ads adapter, within ADR-0015's bounds

Later adapters (TikTok, LinkedIn) are a PR each, with a new ADR only if they
go past ADR-0015's bounds. A durable outbox, so sends survive a restart, waits
until an operator needs it.

## Phase 3: rules that read answers

Depends on 1.3 and 1.4.

Rules gain conditions on typed field values and checklist results, so a lead
can be routed by what it answered as well as by time.

- [ ] 3.0 ADR amending ADR-0014. It should decide:
  - the field conditions: equals, includes, empty or set, number above or
    below, and date before or after
  - the checklist conditions: the overall result, or one item's result
  - whether a rule may combine a time condition with an answer condition
  - when answer conditions are checked (the minute sweep, or also on write)
  - what this phase keeps from ADR-0014: one action (move), created
    disabled, a forced preview, and the actor `rule:<id>`. A rule never
    messages the lead. Philo ships no sample rules.
- [ ] 3.1 Field-value conditions: service, runner, preview, REST, SDK, MCP
- [ ] 3.2 Checklist conditions, same layers
- [ ] 3.3 PWA rule editor support for both

## Phase 4: next-step date (parallel with phase 3)

Depends on 1.1.

Each lead can carry the next thing promised to it ("call back Tuesday"), and
the list shows who is overdue. This is the follow-up list people now keep on
paper. It does not add an owner: ADR-0012's unowned leads stand.

- [ ] 4.0 New ADR. It should decide:
  - the columns: a nullable `next_step_at` plus a short note
  - who can set or clear it (any user, like `details`)
  - whether a contact note offers to clear it
  - what the timeline records: the date and the note, or only that it changed
  - the overdue reminder channel and when it goes out: a daily push and email
    digest, best-effort under ADR-0004
- [ ] 4.1 Schema and service: migration, `update_lead`, a `nextStepDue`
      filter and a sort; REST, SDK and MCP
- [ ] 4.2 PWA: a list column, a control on the lead, an overdue badge
- [ ] 4.3 Daily overdue digest

## Phase 5: two-way email (#82)

Depends on 1.1. Phase 4 is optional: a sent email can offer to move the next
step.

Slices are ordered so that each one is useful alone. SMS is not scheduled
until decision D2 is made.

- [ ] 5.0 New ADR for #82. It should decide:
  - message storage: bodies in their own table, pointed to by timeline
    events, as ADR-0014 suggests, with erasure cascading to that table and to
    the review queue
  - the reply token: plus-addressing or a header
  - inbound transport: IMAP polling, a provider's inbound webhook, or
    receiving SMTP
  - the per-funnel address
  - `last_reply_at`
  - approve-before-send
  - how D1 is applied
- [ ] 5.1 Stage-change emails that a person sends. This uses the
      `stage_changed:<stage>` trigger door in DESIGN.md. The person moving
      the lead confirms the send, and a move made by a rule never sends. Its
      design step can be a DESIGN.md change in the same PR, because the door
      was designed at kickoff. This slice may ship before 4.0.
- [ ] 5.2 Compose and send from Philo: messages table, `message_sent` event,
      `last_contact_at` moves; REST, SDK, MCP, PWA
- [ ] 5.3 Inbound replies threaded onto the lead, an unmatched-reply review
      queue, `last_reply_at`
- [ ] 5.4 Approve-before-send drafts, including MCP draft tools, so an agent
      drafts and a person approves
- [ ] 5.5 Import an existing thread, or forward one to a lead's address
- [ ] 5.6 Flag inbound content that looks sensitive, in the form D1 settles
- [ ] SMS: its own ADR after D2. Not scheduled.

## Phase 6: saved views and a close reason

Depends on phase 1, which provides the filters.

- [ ] 6.0 Short ADR. It should decide:
  - a saved view: a name, a stored lead-list query, and whether it is
    personal or shared
  - what happens when a view names a field or stage that no longer exists
  - the MCP tools for views
  - the close-reason pattern: an operator-defined select field that the PWA
    asks for when a lead enters a terminal stage. Philo ships no reason list.
- [ ] 6.1 Views in the service, REST, SDK and MCP
- [ ] 6.2 Views in the PWA lead list
- [ ] 6.3 Ask for a chosen field when a lead enters a stage, configured per
      stage

## Phase 7: funnel reports

Depends on 1.1. Phase 6 is optional: close reasons make the reports richer.

- [ ] 7.0 New ADR. It should decide:
  - the metric definitions: conversion between stages, median time in
    stage, new leads by source and week, and moves made by rules versus by
    people
  - computing on read from `lead_events` and the timer columns, with no
    stored aggregates
  - how the report states that deleted leads are not counted. Erasure
    removes their events, so the report says so instead of keeping tombstones.
- [ ] 7.1 Report endpoints, SDK and an MCP `funnel_report` tool
- [ ] 7.2 PWA reports page

## Phase 8: repeat-applicant hint (any time)

- [ ] 8.0 A DESIGN.md change that lifts the deferral. It should say:
  - matches are exact email or phone matches against existing leads only
  - the hint alerts and never merges
  - a reapplicant is still a new lead
- [ ] 8.1 Related leads on `get_lead` (REST, SDK, MCP) and a banner in the PWA

## Phase 9: CSV import and export (any time)

- [ ] 9.0 A DESIGN.md change. It should say:
  - import goes through `createLead`, marked as entered, so it sends no
    email
  - the column mapping reuses intake keys
  - the limits on size and row count
  - export is open to any user, as reads are, and the docs say that an
    exported file is out of erasure's reach, as a webhook receiver's copy is
- [ ] 9.1 Export
- [ ] 9.2 Import

## Open decisions

These need the maintainer's call. Each one blocks only the slices that name
it.

| # | Decision | Blocks | Options |
|---|---|---|---|
| D1 | #82 asks that flagged sensitive content be restricted to permitted users. ADR-0012 says every user works every lead, and there are no per-field permissions. | 5.0, 5.6 | Flag only, with no new permissions (recommended for the first version). Or admin-only visibility for flagged content, amending ADR-0012. Or drop the requirement. |
| D2 | SMS needs STOP and HELP handling. #82 also asks for a consent audit trail, which comes close to the compliance record-keeping that the guardrail rules out. | SMS | Honor opt-outs only. Or keep a consent trail, as a deliberate exception to the guardrail recorded in an ADR. Or leave SMS out. |

## Not on the roadmap

These are left out on purpose. Revisit one only with a new ADR.

- Background checks, verification services, and rule conditions that read
  them. The guardrail rules these out permanently.
- Built-in applicant scoring on driving history or similar records. An
  operator's agent can score through MCP into the operator's own fields.
- Lead owners and assignment routing, until a team needs them (ADR-0012).
- A general automation engine. Rules grow one previewed condition at a time
  (ADR-0014).
- Separate contact, company and deal objects, until the sales use case needs
  one person with several deals (ADR-0003).
