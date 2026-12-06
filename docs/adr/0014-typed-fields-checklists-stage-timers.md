# 0014 — Typed fields, screening checklists and stage timers, defined per funnel

- **Status:** Accepted (stage rules amended by [0016](0016-rules-read-answers.md))
- **Date:** 2026-12-06
- **Amends:** [ADR-0003](0003-lead-entity-with-json-fields.md)'s rejection of
  a custom-field engine (its Option B) and DESIGN.md's deferral of one: a
  funnel may now define typed fields, stored beside `fields`, which stays the
  untouched intake record. [ADR-0010](0010-change-feed-and-webhooks.md)'s
  actor vocabulary gains `rule:<id>`, which the change feed, webhook bodies
  and the SDK's `ChangeEvent` type carry. The rest of both stands.

## Context

Issue #83 asks for a lead record rich enough that an operator never keeps a
side spreadsheet: typed fields a funnel defines (a licence class, years of
experience, an earliest start date), filled from intake where the form asks
for them; a screening checklist whose items pass or flag; one timeline of
everything that happened; and timers on each stage, with rules that act on
them ("no contact in 48 hours, move to Stalled").

Today a lead has three places to hold information, and none of them is typed.
`fields` is the raw intake payload and stays read-only
([ADR-0003](0003-lead-entity-with-json-fields.md)); `details` is free-form
key/values added later ([ADR-0008](0008-lead-details-and-attachments.md));
attachments hold files. ADR-0003 chose not to build a custom-field engine and
left the door open on purpose: "add a field-definitions table and backfill from
the JSON". DESIGN.md lists the engine under "Deliberately deferred". This ADR
is the decision to walk through that door, and how far.

Constraints carried in: one business per instance, so every query runs over
one business's leads (thousands, not millions) and no index tuning per field is
needed; SQLite with FTS5 ([ADR-0002](0002-sqlite-over-postgres.md)); every
mutation writes its timeline event in the same transaction; funnels own their
configuration ([ADR-0009](0009-multiple-funnels.md)); admins configure, users
work leads ([ADR-0012](0012-several-users-with-roles.md)); agents can do
whatever their user can ([ADR-0007](0007-agents-act-as-their-user.md)). Two-way
email (#82) will thread messages onto the same timeline, so the timeline shape
here must leave room for it, but #82 is out of scope.

## Options considered

### Where typed values live

#### Option A — Type the keys of `details`

A definition says "the `years_experience` key of `details` is a number".

- Pro: no new column; existing details keys become typed for free.
- Con: ADR-0008 says intake never writes `details`, and #83 needs intake to
  fill fields. Typed and free-form keys share one namespace, so renaming a
  definition or adding one can collide with what someone already typed.

#### Option B — An EAV table (`lead_field_values`: lead, field, typed value columns)

- Pro: the textbook shape; a value per row, typed columns.
- Con: every filter and sort is a join per field; a lead read reassembles rows;
  FTS needs another trigger source. The generality buys nothing at one
  business's scale.

#### Option C — A typed JSON column, `leads.field_values`, checked against definitions

- Pro: the same shape as `fields` and `details`, so the FTS, erasure and
  `secure_delete` machinery already covers it; `json_extract` filters and
  sorts; one row read returns the whole lead. Intake may write it without
  touching ADR-0008's rule about `details`.
- Con: types are enforced by the service, not the database; filters on a field
  are not indexed (acceptable at this scale; an expression index can be added
  for a hot field later without a format change).

### Screening checklists

- **As a field type** — one more kind of field. Pro: one mechanism. Con: a
  checklist item has two parts (an answer and a result) and its own overall
  roll-up; bending the field model to carry both makes both worse.
- **Their own definitions and a `leads.checklist` JSON column** — Pro: the
  same storage pattern as fields, with its own small vocabulary. Con: a second,
  parallel set of definition routes.

### Stage-timer rules

- **No rules, filters only** — a person runs "in Contacted over 48 h" and moves
  the leads. Pro: nothing runs unattended. Con: #83 asks for rules explicitly,
  and the point is that nobody has to remember to look.
- **A general automation engine** (any trigger, any condition, any action) —
  Con: a workflow product inside a CRM; every action added is a new way to do
  something no person decided.
- **One narrow rule: after a time condition in a stage, move to another stage**
  — Pro: covers the stated need, is easy to preview and to explain on the
  timeline. Con: anything else (notify, email, tag) is a later decision.

## Decision

**Option C for values, separate checklist definitions, and one narrow kind of
rule.** All three are configuration owned by a funnel, like its stages.

### Field definitions

A `funnel_fields` table: `id`, `pipeline_id`, `key`, `label`, `type`,
`options` (JSON, select types only), `intake_keys` (JSON list), `position`,
`created_at`.

- **Types:** `text`, `number`, `date`, `boolean`, `select`, `multi_select`.
  Stored in `field_values` as a JSON string, number, `YYYY-MM-DD` string,
  `true`/`false`, option value string, and array of option values.
- **`key` and `type` are fixed at creation.** `key` is a slug unique within its
  funnel (`[a-z][a-z0-9_]{0,63}`); it is what the API, MCP, filters and
  `json_extract` use. Label, position, options and intake keys can change.
  Changing a type means a new field; a type that changes under existing values
  would leave them silently wrong.
- **Removing a select option** is allowed; values that used it are kept and
  shown as not matching an option, the same as any invalid value below.
- **Deleting a definition does not delete values.** It does remove the key
  from `field_issues` (below) on that funnel's leads, in the same transaction,
  since there is no longer a field for the issue to be about. A value whose key the
  lead's funnel does not define is kept, shown as a plain read-only extra, and
  can be cleared. The same rule covers a lead moved to another funnel (moving
  stays allowed and silent — ADR-0009): if the new funnel defines the same key
  with a type the value satisfies, it becomes that field's value. A move also
  drops from `field_issues` any key the new funnel does not define. Nothing
  the operator entered is ever dropped as a side effect of configuration.
- Same keys in two funnels are independent definitions. A field shared across
  every funnel is not offered; an operator who wants it defines it in each.

Admins define fields (`/funnels/{id}/fields`, MCP `list_fields`,
`create_field`, `update_field`, `delete_field`, `reorder_fields`); anyone with
access reads them. Changes publish `funnel.changed`.

### Values

`leads.field_values` is a JSON object, `CHECK(json_valid(...))`, default `{}`,
indexed by FTS5 like `details`, by the same rule: every string leaf is a search
term. That includes dates (`2027-03-01`) and select values as stored (the
option value, not its label); numbers and booleans are not indexed, and are
reached by filters instead. Checklist answers are not indexed: the checklist is
searched by its results, through filters. Any user's credential writes it through
`update_lead` (`fieldValues: { key: value | null }`, a merge like `details`);
a value that does not satisfy its definition is a `422` naming the key. The
timeline gets a `fields_changed` event with the keys that changed, never their
values — the ADR-0008 rule that the timeline is not a second copy of the data.

These are operator-defined columns in all but storage, so the guardrail still
holds, reworded in AGENTS.md, CLAUDE.md and CONTRIBUTING.md by this ADR: no
*hardcoded* PII columns, and sensitive data lives only where the operator puts
it, in `details` or in fields they define. Philo ships no field definitions and
seeds none. A funnel is born with no fields.

### Limits

Checked on every write, mirrored into the SDK and covered by
`sdk-limits.test.ts` like the existing bounds: at most 100 fields and 100
checklist items per funnel; 100 options per select, each value and label up to
100 characters; `text` values, field labels, checklist questions and checklist
answers up to 2,000 characters; at most 20 rules per funnel, with `hours` a
whole number from 1 to 8,760 (a year).

### Intake mapping

A definition's `intake_keys` lists the form keys that fill it (several, because
two forms in one funnel can name the same question differently). At intake,
after the reserved-name mapping, each mapped key present in the payload is
coerced to the field's type:

- `number`: a decimal string after trimming; `boolean`: `true/false/yes/no/
  y/n/1/0/on/off`, case-insensitive; `date`: ISO `YYYY-MM-DD` (a browser
  `<input type="date">` sends exactly this); `select`: an option's value or
  label, case-insensitive; `multi_select`: repeated keys, an array, or a
  comma-separated string; `text`: as sent, capped at the field length limit.
- **`fields` is untouched.** The raw answer is always there, so mapping copies,
  never moves.
- **A value that fails coercion is not written.** Its key goes into
  `leads.field_issues` (a JSON list of keys, no values), shown on the lead as
  "intake answer did not fit", filterable, and cleared for a key when a value
  is written for it. The submission is never rejected for it: ADR-0003's
  "no submission is ever rejected by schema" stands.
- **Existing leads** are not rewritten when a definition or its intake keys
  change. An admin action, "fill from intake answers", runs the same coercion
  over the funnel's leads for one field, fills only empty values, and writes one
  `fields_changed` event per lead it changed. This is ADR-0003's promised
  backfill, made explicit rather than automatic.

### Screening checklists

A `funnel_checklist_items` table: `id`, `pipeline_id`, `key`, `question`,
`position`, `created_at`. Admins define them as with fields; Philo seeds none.

`leads.checklist` is a JSON object keyed by item key:
`{ "result": "pass" | "flag" | "unknown", "answer": string | null, "at", "by" }`.
`by` is the actor in the timeline's words. A `checklist_updated` event records
the item key and the result before and after; the answer is not copied into
it, for the same reason as field values.

**The overall result is derived, never stored:** `flag` if any current item is
flagged, `pass` if every current item passed, otherwise `pending`. Adding an
item to a funnel's checklist therefore turns its passed leads to pending, which
is true; a stored roll-up would have to be rewritten on every template change.
Results for items no longer on the checklist are kept and shown apart, like
undefined field values. A funnel with no checklist items gives `none`, not
`pass`: nothing was checked, and `checklist=pass` must not match every lead in
a funnel that has no checklist.

**A working aid, not a compliance record.** The checklist is the operator's own
screening questions, for sorting candidates. Philo seeds no items, ships no
question sets for any regulated process, and makes no claim that a completed
checklist satisfies a record-keeping obligation; results stay editable and
there is no sign-off, audit lock or retention rule. ADR-0003 kept driver
qualification out of the schema for this reason, and the AGENTS.md guardrail
against compliance-mandated forms still applies to anything built on this.

### The timeline

`lead_events` is already the unified timeline. It gains the types
`fields_changed` and `checklist_updated`; notes, stage changes,
emails, details and attachments are already on it. `GET
/leads/{id}/events` (and MCP `get_lead_timeline`) pages it newest first with
an optional `types` filter, so a long-lived lead's record does not have to come
back whole with `get_lead`.

For #82: messages go on this same timeline as events, but whether a message
body lives in the event payload or in its own table that the event points at
is #82's decision. The payload-holds-no-values rule above suggests the latter.

### Stage timers

Two columns on `leads`:

- **`stage_entered_at`** — set when the lead is created, by intake, REST or
  MCP alike, and whenever `current_stage_id` changes, in the same write;
  backfilled by the migration from the lead's latest `stage_changed` event,
  else `created_at`. Time in stage is `now - stage_entered_at`. Promoting a
  lead out of spam also restarts it: time held in quarantine is not time in
  the stage, so a rule never fires on a lead the moment it is promoted.
- **`last_contact_at`** — the last time the business reached the lead. Until
  #82, that means a note logged as a contact, and only that: Philo sends no
  email that a person wrote today, and the automatic acknowledgment is not a
  contact, because nobody reached out. Notes gain an optional `contact` kind
  (`call`, `email`, `text`, `meeting`); a note without one is not a contact.
  #82 adds email a person or agent sent through Philo, and the lead's side
  (`last_reply_at`).
- **Contact notes can be backdated.** A contact note takes an optional
  `contactedAt`: when the contact happened, not after now and not before the
  lead was created. `last_contact_at` is the latest `contactedAt` (default: the
  note's own time), so logging yesterday's call today counts from yesterday,
  and a late entry never moves the clock backwards. Calls made before this
  ships were logged as ordinary notes or not at all, so every existing lead
  starts with no contact; backdated contact notes are how an operator catches
  the record up before turning on a `no_contact` rule, and the rule preview
  (below) shows which leads still need it.

Both show in the lead list, sort, and filter (`inStageOver`, `noContactOver`,
in hours).

### Stage rules

A `stage_rules` table: `id`, `pipeline_id`, `from_stage_id`, `condition`
(`time_in_stage` | `no_contact`), `hours`, `to_stage_id`, `enabled`,
`created_at`, `actor`. `from` and `to` must differ and belong to the rule's
funnel. `no_contact` measures from `last_contact_at`, or from
`stage_entered_at` when that is later (so a lead that just arrived is not
"48 hours without contact" on its first minute).

- **One action: move.** A rule moves a lead with the same service call a person
  uses; moving sends nothing (emails fire at creation only). The `stage_changed`
  event carries `rule: <id>`, and the actor is `rule:<id>` — a new form in the
  actor vocabulary (the Amends line above), so a webhook receiver can tell an
  automatic move from a person's. That event is the record of the rule acting;
  no second event type is needed, because a rule cannot outlive the stages it
  names (below).
- **The runner** is an in-process sweep every minute and at boot, `unref`'d,
  one process per instance as everywhere else. A rule the instance missed while
  down fires at the next sweep; the event records when it actually ran. Spam
  leads are never touched.
- **The runner re-checks inside the move.** Candidates are selected first; then
  each move runs in its own transaction that re-reads the lead and the rule and
  moves only if the lead is still in `from_stage_id`, still not spam, the rule
  is still enabled, and the condition still holds. A person who moved the lead
  or logged a contact a moment earlier wins.
- **The runner publishes to the change feed itself.** Today the feed is
  published by API routes after they commit, not by the service calls they
  make, so a move made from the runner would otherwise reach neither the live
  PWA nor webhooks. After each committed move it publishes `lead.stage_changed`
  with the stage the lead left and actor `rule:<id>`, as the route does.
- **Two rules due on the same lead: the earliest due wins.** Several rules may
  share a `from` stage (say, "no contact in 48 h" and "in stage for 14 days").
  When more than one is due for a lead at a sweep, the one whose deadline
  passed first moves it, and the lower rule id breaks a tie. The lead is then
  in another stage, so the others no longer apply. This keeps rules
  independent to write, rather than refusing overlap that is often intended.
- **Hours are wall-clock**, nights and weekends included: a 48-hour rule
  started on Friday evening fires on Sunday evening. Business-hours calendars
  are not offered; the preview makes the effect visible, and an operator who
  cares picks hours to suit.
- **No loops by construction.** Every move resets `stage_entered_at`, so two
  rules that point at each other alternate at the pace of their timers, never
  in a tight loop, and each stage entry fires a rule at most once.
- **A rule applies to leads already in the stage**, not only to leads that
  enter it after the rule exists: a rule states what should be true of the
  stage, and an old lead stuck there is the case it is for. A lead's clock is
  its `stage_entered_at`, whenever that was.
- **A rule is always previewed before it runs, and the preview cannot be
  skipped.** Because of the point above, a new 48-hour rule could otherwise
  move every old lead in the stage at the next minute, before anyone saw the
  number. So:
  - **Rules are created disabled.** `enabled` is not accepted on create.
  - **A dry run** (`POST /funnels/{id}/rules/{ruleId}/preview`, MCP
    `preview_stage_rule`) returns the count of leads the rule would move now
    and the list of them (id, name, time in stage, last contact; the first 200,
    with the total), changing nothing.
  - **Enabling takes the previewed count** (`expectedCount`) and is refused
    with `409 preview_changed` and the current count if more leads would move
    now than that. Fewer is fine.
  - **Editing a live rule's condition, hours or stages** takes the same
    `expectedCount` and is refused the same way. Disabling a rule, or editing
    one that is disabled, never needs it.
  - The PWA shows the list and asks before enabling. MCP `enable_stage_rule`
    requires `expectedCount`, and its description tells the agent to show its
    user the preview first; an agent can still go straight from preview to
    enable, but it cannot enable without having run the preview and seen the
    number.
- Admins manage rules (`/funnels/{id}/rules`, MCP `list_stage_rules`,
  `create_stage_rule`, `preview_stage_rule`, `enable_stage_rule`,
  `update_stage_rule`, `delete_stage_rule`).
- **A stage a rule names cannot be deleted** until the rule is deleted or
  repointed: the delete is refused with `409 stage_in_use` naming the rules,
  as an occupied stage is refused today. Rules are never removed silently.

### Filtering and sorting the lead list

`GET /leads` and `list_leads` gain, alongside the existing filters:

- `f.<key>=<v>` (equals; any-of for `multi_select`), `f.<key>.gte` /
  `f.<key>.lte` (number, date), `f.<key>.in=a,b` (select), `f.<key>.empty=true`;
- `checklist=pass|flag|pending` and `check.<item>=pass|flag|unknown`;
- `checklist=none` matches leads in a funnel with no checklist items;
- `fieldIssues=true`, `inStageOver=<h>`, `noContactOver=<h>` (a lead never
  contacted counts as over);
- `sort=` `created` (today's default) | `stageEntered` | `lastContact` |
  `field:<key>`, with `order=asc|desc`; empties sort last either way.

A filter on a key the funnel does not define is a `400`, not an empty list.
These require `?funnel=` (or act on the default funnel), because a key means
something only within one funnel.

### Who may do what

Unchanged from ADR-0012: definitions (fields, checklist items, rules) are
funnel configuration and need an admin; values, checklist results, contact
notes and every read are open to any user's credential and so to their agents.
The MCP tool list follows `ADMIN_TOOLS` as today.

## Consequences

- A funnel can carry the structure of a real screening process, and the lead
  list becomes the place to sort and work it. ADR-0003's deferral of a field
  engine ends; its data-model decision stands, and DESIGN.md's "Custom-field
  engine" row comes out of the deferred table when this is built.
- A lead now has four bags of data — `fields` (what was submitted),
  `field_values` (typed, defined), `details` (free-form), `checklist` — plus
  attachments. Each has one job, but the PWA has to make the difference
  obvious, and docs must say which to use.
- Types are enforced in the service layer. A direct database edit can store a
  value that does not fit; it reads back as an invalid value, the same as a
  removed option. That is the cost of a JSON column and is accepted.
- Something now changes leads with no person acting. Rules are narrow, start
  disabled, cannot be enabled without a preview, and are recorded, but this is
  the first unattended writer, and the change feed and webhooks will carry its
  moves. It is also the first writer outside an API route, so it has to
  publish its own change events.
- `no_contact` rules are only as good as the contact record. Until #82 that
  record is whatever people log as contact notes; a team that does not log
  calls should not turn one on, and the preview will show why.
- More sensitive data in more places: field values and checklist answers are
  operator-chosen data under ADR-0008's terms — no masking, no per-field access
  control, erased with the lead (the new columns are on `leads`, so the
  existing erasure path covers them; the FTS triggers must be extended per
  CONTRIBUTING.md).
- Build order suggested: stage timers and the timeline read (small, no
  definitions), then fields with intake mapping, then checklists, then rules.
  Each is a shippable PR against this ADR.
- Revisit if a deployment needs a field shared by every funnel, per-field
  masking or access control, rule actions beyond a move, business-hours timers,
  or if filtering by field gets slow enough to want expression indexes.
