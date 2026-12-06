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

- Work top to bottom. Phases marked **parallel** can run at the same time as
  the phase before them.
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
  P1["1. Finish #83"] --> P2["2. Rules read answers"]
  P1 --> P3["3. Next-step date"]
  P1 --> P4["4. Two-way email #82"]
  P3 -.-> P4
  P1 --> P5["5. Saved views + close reason"]
  P1 --> P6["6. Funnel reports"]
  P5 -.-> P6
  P7["7. Repeat-applicant hint"]
  P8["8. CSV import/export"]
```

Solid arrows are hard dependencies and dotted arrows are optional ones. Phases
7 and 8 depend on nothing and can fill gaps at any time.

## Phase 1: finish #83 (ADR-0014)

Design: [ADR-0014](adr/0014-typed-fields-checklists-stage-timers.md), Accepted.

- [x] 1.1 Stage timers, contact notes and the paged timeline (#105)
- [x] 1.2 Typed fields per funnel, filled from intake (#106)
- [x] 1.3 Screening checklists (#107)
- [ ] 1.4 Stage rules: time in stage and no contact, created disabled,
      forced preview. This closes #83.

Settle these in 1.4 before writing the code:

- The `noContactOver` filter counts never-contacted leads as over, but the
  `no_contact` rule measures from the later of last contact and stage entry.
  The filter and the rule preview should agree.
- Whether promoting a lead out of spam resets `stage_entered_at`.

## Phase 2: rules that read answers

Depends on 1.3 and 1.4.

Rules gain conditions on typed field values and checklist results, so a lead
can be routed by what it answered as well as by time.

- [ ] 2.0 ADR amending ADR-0014. It should decide:
  - the field conditions: equals, includes, empty or set, number above or
    below, and date before or after
  - the checklist conditions: the overall result, or one item's result
  - whether a rule may combine a time condition with an answer condition
  - when answer conditions are checked (the minute sweep, or also on write)
  - what this phase keeps from ADR-0014: one action (move), created
    disabled, a forced preview, and the actor `rule:<id>`. A rule never
    messages the lead. Philo ships no sample rules.
- [ ] 2.1 Field-value conditions: service, runner, preview, REST, SDK, MCP
- [ ] 2.2 Checklist conditions, same layers
- [ ] 2.3 PWA rule editor support for both

## Phase 3: next-step date (parallel with phase 2)

Depends on 1.1.

Each lead can carry the next thing promised to it ("call back Tuesday"), and
the list shows who is overdue. This is the follow-up list people now keep on
paper. It does not add an owner: ADR-0012's unowned leads stand.

- [ ] 3.0 New ADR. It should decide:
  - the columns: a nullable `next_step_at` plus a short note
  - who can set or clear it (any user, like `details`)
  - whether a contact note offers to clear it
  - what the timeline records: the date and the note, or only that it changed
  - the overdue reminder channel and when it goes out: a daily push and email
    digest, best-effort under ADR-0004
- [ ] 3.1 Schema and service: migration, `update_lead`, a `nextStepDue`
      filter and a sort; REST, SDK and MCP
- [ ] 3.2 PWA: a list column, a control on the lead, an overdue badge
- [ ] 3.3 Daily overdue digest

## Phase 4: two-way email (#82)

Depends on 1.1. Phase 3 is optional: a sent email can offer to move the next
step.

Slices are ordered so that each one is useful alone. SMS is not scheduled
until decision D2 is made.

- [ ] 4.0 New ADR for #82. It should decide:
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
- [ ] 4.1 Stage-change emails that a person sends. This uses the
      `stage_changed:<stage>` trigger door in DESIGN.md. The person moving
      the lead confirms the send, and a move made by a rule never sends. Its
      design step can be a DESIGN.md change in the same PR, because the door
      was designed at kickoff. This slice may ship before 4.0.
- [ ] 4.2 Compose and send from Philo: messages table, `message_sent` event,
      `last_contact_at` moves; REST, SDK, MCP, PWA
- [ ] 4.3 Inbound replies threaded onto the lead, an unmatched-reply review
      queue, `last_reply_at`
- [ ] 4.4 Approve-before-send drafts, including MCP draft tools, so an agent
      drafts and a person approves
- [ ] 4.5 Import an existing thread, or forward one to a lead's address
- [ ] 4.6 Flag inbound content that looks sensitive, in the form D1 settles
- [ ] SMS: its own ADR after D2. Not scheduled.

## Phase 5: saved views and a close reason

Depends on phase 1, which provides the filters.

- [ ] 5.0 Short ADR. It should decide:
  - a saved view: a name, a stored lead-list query, and whether it is
    personal or shared
  - what happens when a view names a field or stage that no longer exists
  - the MCP tools for views
  - the close-reason pattern: an operator-defined select field that the PWA
    asks for when a lead enters a terminal stage. Philo ships no reason list.
- [ ] 5.1 Views in the service, REST, SDK and MCP
- [ ] 5.2 Views in the PWA lead list
- [ ] 5.3 Ask for a chosen field when a lead enters a stage, configured per
      stage

## Phase 6: funnel reports

Depends on 1.1. Phase 5 is optional: close reasons make the reports richer.

- [ ] 6.0 New ADR. It should decide:
  - the metric definitions: conversion between stages, median time in
    stage, new leads by source and week, and moves made by rules versus by
    people
  - computing on read from `lead_events` and the timer columns, with no
    stored aggregates
  - how the report states that deleted leads are not counted. Erasure
    removes their events, so the report says so instead of keeping tombstones.
- [ ] 6.1 Report endpoints, SDK and an MCP `funnel_report` tool
- [ ] 6.2 PWA reports page

## Phase 7: repeat-applicant hint (any time)

- [ ] 7.0 A DESIGN.md change that lifts the deferral. It should say:
  - matches are exact email or phone matches against existing leads only
  - the hint alerts and never merges
  - a reapplicant is still a new lead
- [ ] 7.1 Related leads on `get_lead` (REST, SDK, MCP) and a banner in the PWA

## Phase 8: CSV import and export (any time)

- [ ] 8.0 A DESIGN.md change. It should say:
  - import goes through `createLead`, marked as entered, so it sends no
    email
  - the column mapping reuses intake keys
  - the limits on size and row count
  - export is open to any user, as reads are, and the docs say that an
    exported file is out of erasure's reach, as a webhook receiver's copy is
- [ ] 8.1 Export
- [ ] 8.2 Import

## Open decisions

These need the maintainer's call. Each one blocks only the slices that name
it.

| # | Decision | Blocks | Options |
|---|---|---|---|
| D1 | #82 asks that flagged sensitive content be restricted to permitted users. ADR-0012 says every user works every lead, and there are no per-field permissions. | 4.0, 4.6 | Flag only, with no new permissions (recommended for the first version). Or admin-only visibility for flagged content, amending ADR-0012. Or drop the requirement. |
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
