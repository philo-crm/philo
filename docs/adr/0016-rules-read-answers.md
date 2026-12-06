# 0016 — Stage rules that read typed field values and checklist results

- **Status:** Accepted
- **Date:** 2026-12-06
- **Amends:** [ADR-0014](0014-typed-fields-checklists-stage-timers.md)'s
  stage rules, which test only time in stage or time without contact. A rule
  may now also test what the lead answered: its typed field values and its
  checklist results. ADR-0014's field and checklist deletes gain a refusal
  while a rule names them. Everything else ADR-0014 decides about rules
  stands: one action (move), created disabled, a preview that cannot be
  skipped, the actor `rule:<id>`, the minute sweep with its re-check, the
  earliest-due tie-break, and the 20-rule limit.

## Context

ADR-0014 gave a funnel typed fields, a screening checklist, and one narrow kind
of rule: after a time condition in one stage, move the lead to another. It left
the rules blind to everything else on the lead. An operator who defines a
`years_experience` field, maps it from intake, and keeps a screening checklist
still has to sort new leads by hand ("under two years goes to Declined", "a
flagged checklist goes to Review"), or wait for a time rule to move all of them
alike.

The pieces already exist. Field values sit in `leads.field_values`, checklist
results in `leads.checklist`, and the lead list already filters on both
(`f.<key>`, `checklist=`, `check.<item>=`) with SQL the rule runner can reuse.
What has to be decided is the condition vocabulary, how answer conditions
combine with the time condition, when they are checked, what happens when the
field or item a rule names changes, and how the safety ADR-0014 built around an
unattended writer carries over.

## Options considered

### How answer conditions combine with time

- **Answer conditions only narrow a time rule.** Every rule keeps a time
  condition of at least an hour; answers decide which leads it applies to.
  Pro: nothing about pacing changes, so no new loop is possible. Con: routing a
  new lead by its answers waits at least an hour, and the operator has to pick
  a meaningless wait.
- **The time condition becomes optional.** A rule tests its stage, an optional
  time condition, and zero or more answer conditions, all of which must hold.
  Pro: covers "route by answer" and "route by answer after a wait" with one
  shape. Con: a rule with no wait can move a lead the minute it qualifies, so
  two such rules pointing at each other would bounce a lead every minute;
  this has to be refused.
- **A general boolean expression** (and, or, not, nesting). Con: hard to
  preview, explain, or show on a form, and two rules already express an "or".

### When answer conditions are checked

- **On the minute sweep only.** Pro: one unattended writer, one place that
  re-checks, the same preview semantics as time rules. Con: up to a minute
  between an answer and the move.
- **Also on write** (inside intake and `update_lead`). Pro: immediate. Con:
  puts the rule engine inside every lead write, makes intake and edits move
  leads as a side effect the caller did not ask for, and needs a second
  publishing path to the change feed.

### When a field or checklist item a rule names changes

- **Refuse the change** while a rule names it, as a stage a rule names already
  is (`409 stage_in_use`).
- **Keep the rule and let the condition match nothing.** Pro: no refusal. Con:
  a rule silently stops doing anything, which ADR-0014 rejected for stages.

## Decision

**The time condition becomes optional, answer conditions are a flat list that
must all hold, they are checked only on the minute sweep, and anything a rule
names cannot be removed from under it.**

### The rule's shape

A rule is: a `from` stage, an optional time condition (`condition` and
`hours`, both set or both null), a list `answers` of up to 10 answer
conditions, and a `to` stage. It must test something: a time condition, at
least one answer condition, or both. Every condition must hold for the lead to
be due. "Or" is two rules.

`stage_rules` gains `answers` (JSON list, `CHECK(json_valid(...))`, default
`[]`), and `condition` and `hours` become nullable. Existing rules keep their
time condition and get an empty list, so they behave exactly as before.

### Answer conditions

Each is one of three kinds. Keys are checked against the rule's funnel when
the rule is written, as filter keys are, and values against the field's type:

- **Field:** `{ "field": "<key>", "op": ..., "value": ... }`.
  - Every type: `set`, `empty` (no `value`).
  - `text`: `eq`, exact as stored, as the `f.<key>=` filter is.
  - `number`: `eq`, `gt`, `gte`, `lt`, `lte` against a number.
  - `date`: `eq`, `before`, `onOrBefore`, `after`, `onOrAfter` against a
    `YYYY-MM-DD` date. Dates compare as dates; there is no "within N days of
    now" form.
  - `boolean`: `eq` against `true` or `false`.
  - `select`: `in`, against a list of option values (one value is equals).
  - `multi_select`: `includes`, against a list of option values; it holds when
    the lead has any of them.
- **Overall checklist:** `{ "checklist": "pass" | "flag" | "pending" }`, the
  derived result ADR-0014 defines. `none` is not offered: it describes the
  funnel, not the lead.
- **One checklist item:** `{ "check": "<item key>", "result": "pass" | "flag" |
  "unknown" }`, where `unknown` also matches an item with no result yet, as the
  `check.<item>=` filter does.

**A value that does not fit its field never satisfies a comparison.** The
service keeps values typed, but a direct database edit, a removed option or a
lead moved in from another funnel can leave a stored value of the wrong type,
and SQLite orders text above every number. A filter a person reads can live
with that; an unattended move cannot. So number conditions match only a JSON
number, date conditions only a string shaped `YYYY-MM-DD`, boolean conditions
only `true`/`false`, and select conditions only a current option value. `set`
and `empty` look only at whether the key holds a value; an empty string or an
empty list counts as empty.

### No wait, and no loops

A rule with no time condition is due as soon as its lead is in the stage and
its answers hold, so it moves the lead at the next sweep, within a minute.
For the earliest-due tie-break, its deadline is the lead's `stage_entered_at`.

ADR-0014's "no loops by construction" relied on every rule waiting at least
an hour. Rules without a wait break that, so: **a rule with no time condition
cannot be enabled, or edited while enabled, if it would close a cycle of
enabled no-wait rules** (A moves stage 1 to 2, B moves 2 back to 1, both with
no wait). The check looks only at stages, not at whether the answers could
both hold, so it may refuse a pair that would never fire together; the
operator gives one of them a wait. The refusal is `409 rule_cycle` naming the
rules in the cycle. A cycle in which any rule has a time condition still
alternates at that rule's pace, as ADR-0014 allows.

### When answers are checked

Only by the sweep, every minute and at boot. Intake and `update_lead` never
move a lead themselves. A new lead that a no-wait rule routes is created in
its first stage, with its notifications sent as today, and moved within a
minute with actor `rule:<id>`. A move still sends nothing. Inside each move,
the runner re-reads the rule and tests the lead against all of its conditions
as they stand, so a person who edited an answer a moment earlier wins, as one
who logged a contact does today.

### Preview and enabling

Unchanged from ADR-0014, over the whole rule: the preview counts and lists the
leads every condition now matches, enabling takes `expectedCount`, and editing
a live rule's stages, time condition or answers takes it too. Answer-only rules
are where this matters most: a new "flagged checklist, move to Review" rule
applies to every flagged lead already in the stage, and the preview shows how
many before anything moves.

### Removing what a rule names

- **Deleting a field** that an answer condition names is refused with `409
  field_in_use` naming the rules. So is **removing a select option** that a
  condition's value list names.
- **Deleting a checklist item** that a `check` condition names is refused with
  `409 checklist_item_in_use` naming the rules. Adding or removing items is
  otherwise allowed, even when a rule tests the overall result, since ADR-0014
  already says that changes the result for every lead.
- A field's `key` and `type` are fixed at creation, so a condition's type
  stays right for the life of the field.

### Who may do what, and where it shows

Unchanged: rules are funnel configuration and need an admin. REST, SDK, MCP
(`create_stage_rule`, `update_stage_rule`, `preview_stage_rule`) and the PWA's
rule editor take `answers`. The PWA states a rule as a sentence ("Move from
New to Declined when Years of experience is under 2"), and the timeline keeps
naming rule moves "Automatic rule". The `stage_changed` event's payload stays
`{ rule: <id> }`: it does not copy the answers that made the rule fire, for the
same reason ADR-0014 keeps values out of the timeline.

Philo still ships no sample rules, fields or checklist items.

### Build order

1. Field conditions: schema, service, runner, preview, the cycle check,
   field-delete and option-removal refusals; REST, SDK, MCP.
2. Checklist conditions, with the item-delete refusal, through the same
   layers.
3. The PWA rule editor for both.

## Consequences

- A funnel can route leads by what they said, unattended. That is a bigger
  step than time rules, because one rule can now act on a lead the minute it
  arrives. Created disabled, the forced preview and the cycle refusal are what
  keep it a step an admin takes on purpose.
- Rules now depend on fields and checklist items as they already do on stages,
  so some configuration edits are refused until a rule is changed. The refusal
  names the rules, which is the price of never letting one go quietly dead.
- Answers are stored by the service, typed, so a rule reads them the way a
  filter does. A wrong-typed value matches nothing; the "intake answer did
  not fit" issue a lead shows is how the operator finds one.
- Routing on answers makes the field definitions and intake mapping matter
  more: a mapped question that fails coercion leaves the field empty, and an
  `empty` condition will catch it, which may be what the operator wants or
  may not. The preview is where that shows.
- Checked once a minute, not on write: an operator watching the list sees a
  new lead in its first stage for up to a minute. Accepted; revisit if a
  deployment needs the move to be part of intake.
- Revisit if operators need "or" within one rule, relative dates ("start date
  within 14 days"), conditions on `details` or the raw intake `fields` (both
  deliberately untyped), or actions beyond a move.
