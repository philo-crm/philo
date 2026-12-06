# 0017 — A next-step date on each lead, with a daily follow-up digest

- **Status:** Accepted
- **Date:** 2026-12-06
- **Amends:** [ADR-0004](0004-push-best-effort-email-guaranteed.md)'s
  "trigger: new lead only" for push and email: a daily digest of due and
  overdue follow-ups is a second trigger, best-effort on both channels. The
  rest of ADR-0004 stands, including that new-lead email is the guaranteed
  path. [ADR-0012](0012-several-users-with-roles.md)'s unowned leads stand:
  this adds no owner.

## Context

Working a funnel is mostly keeping promises: "call back Tuesday", "send the
paperwork once the licence photo arrives", "check in after their notice
period ends". Philo records what happened to a lead (the timeline, contact
notes, `last_contact_at` from [ADR-0014](0014-typed-fields-checklists-stage-timers.md))
but not what is owed to it next. Operators keep that list on paper or in a
calendar beside the CRM, and the 2026-12 CRM comparison found it to be the
largest gap in a working day. Every CRM compared offers some form of it, from
a next-activity date (Pipedrive, Close) to full task objects (HubSpot,
Salesforce).

Stage timers and rules do not cover it. A timer measures how long a lead has
sat; a next step is a date a person chose, often days away and unrelated to
any stage. A `date` field defined per funnel could hold it, but every funnel
would have to define it, it would have no meaning the digest or the list
could rely on, and a field's change would not be the follow-up's history.

Constraints carried in: one business per instance; leads have no owner and
any user works any lead (ADR-0012); agents act as their user
([ADR-0007](0007-agents-act-as-their-user.md)); every mutation writes its
timeline event in the same transaction, and the timeline is not a second
copy of the data ([ADR-0008](0008-lead-details-and-attachments.md)); push is
best-effort (ADR-0004). The server has no notion of the business's time
zone today, and "due Tuesday" needs one.

## Options considered

### What a next step is

- **A task table** (many open tasks per lead, each with a due date, assignee
  and done state). Pro: the full model. Con: assignees reintroduce the owner
  ADR-0012 declined; many open tasks per lead is a project tool; done tasks
  need their own history and list. Far more than "who do I call today".
- **A typed field per funnel.** Covered above: no shared meaning, defined
  over and over, history recorded only as "fields changed".
- **One next step per lead: a date, an optional time, a short note.** Pro:
  answers the daily question directly, filters and sorts as one column, and
  clearing it is "done". Con: one promise at a time; a second goes in the
  note or waits until the first is kept.

### Date or instant

- **A UTC instant.** Pro: unambiguous. Con: "Tuesday" with no time has no
  instant; picking 00:00 makes it overdue all of Tuesday, picking 23:59
  bakes the time zone into stored data, which goes wrong when the zone
  setting changes.
- **Local wall-clock text, date or date and time.** Pro: stores what the
  person meant; ISO text sorts as stored; "overdue" compares against the
  instance's local now. Con: needs an instance time zone, and the comparison
  is two cases rather than one.

### What the timeline records

- **The date and the note.** Con: the note is free text about the lead and
  may hold anything ADR-0008 keeps off the timeline.
- **Only that it changed.** Con: loses "promised Tuesday, moved to Friday,
  then kept", which is the useful history and holds nothing sensitive.
- **The dates before and after, not the note.**

## Decision

**One next step per lead: a local date with an optional time, and a short
note. Any user may set or clear it. The timeline records its dates, not its
note. A contact note can clear or replace it in the same write. A daily
digest of due and overdue follow-ups goes to every active user by push and
email, best-effort, and each user can turn it off.**

### Columns

Two nullable columns on `leads`:

- **`next_step_at`** — text, either `YYYY-MM-DD` (a day, no time) or
  `YYYY-MM-DDTHH:MM` (a time on that day), in the instance's time zone.
  Validated as a real calendar date and time; seconds and offsets are
  refused. Any date is accepted, past ones included (they are overdue at
  once), up to 10 years ahead.
- **`next_step_note`** — text up to 200 characters, null when empty. It
  requires `next_step_at`: a note with no date is refused, and clearing the
  date clears the note.

Neither is indexed by FTS: the note is short and the list filters below
reach next steps directly. Both are on `leads`, so erasure covers them.

### Due and overdue

The instance gains a **time zone setting** (`timezone`, an IANA name,
default `UTC`), set by an admin in settings; the PWA offers the browser's
zone when it is still the default. With `today` the local date and `now` the
local `YYYY-MM-DDTHH:MM`:

- **overdue**: a day-only step whose day is before `today`, or a timed step
  before `now`. A day-only step is not overdue on its own day.
- **due**: overdue, or any step on `today`.

Changing the time zone changes which steps are due, never what is stored.

### Writing it

- **`update_lead`** (REST `PATCH /leads/{id}`, SDK, MCP) takes
  `nextStep: { at, note? } | null`. An object sets both columns (a missing
  note clears it); `null` clears both. Any user's credential may write it,
  like `details`; it is work on a lead, not configuration.
- **A contact note offers to clear it.** `POST /leads/{id}/notes` (and MCP
  `add_note`) takes the same optional `nextStep`, applied in the note's
  transaction, so "called, call back Thursday" is one write and one
  decision. The PWA's note form, when the note is a contact and the lead has
  a next step, shows it with "Done, clear it" ticked and a date picker to
  set the next one instead. A note that is not a contact shows neither
  unless asked. Philo never clears a next step on its own: not on a contact,
  a stage move, a rule, or a move to a terminal stage.
- **Spam leads** may carry a next step, but it is not due: they are left
  out of the filters' due counts, the badge and the digest.

### The timeline

A `next_step_changed` event with `{ from, to }`, each a `next_step_at`
value or null, written in the same transaction. The note is not copied: it
is free text, held only on the lead, as ADR-0008 holds for `details`.
Changing only the note writes the event with equal `from` and `to`, so the
change is visible without its text. The change feed publishes
`lead.updated` as for any lead edit, and webhooks carry it.

### The lead list

`GET /leads` and `list_leads` gain:

- `nextStep=overdue|due|set|none`, with the meanings above (`set`: any next
  step; `none`: no next step). This works across funnels, since it names no
  funnel's definitions.
- `sort=nextStep`, soonest first by default; leads with none sort last
  either way. A day-only step sorts before timed steps on the same day.

The lead resource gains `nextStep: { at, note, overdue, due } | null`; the
two booleans are computed on read so no client re-implements the time zone
rule. The PWA shows a column, a control on the lead, and an overdue badge
with a count in the navigation.

### The daily digest

- **What:** the non-spam leads whose next step is due, overdue ones first,
  each with its name, funnel, stage, date and note, linking to the lead. The
  email lists up to 50 and gives the total; the push notification says how
  many are due and how many of those are overdue, and opens the list filtered
  to `nextStep=due`. No digest goes out on a day with nothing due.
- **Who:** every user with access (the *has access* predicate of ADR-0012),
  admins and users alike, because any of them may work any lead. Each user
  has a digest setting, on by default, that turns off both channels for
  them; push also needs a subscribed device, as for new leads. Every
  recipient gets the same list.
- **When:** once a day at an admin-set hour (`digest_hour`, 0 to 23, default
  8) in the instance time zone. The in-process sweep that runs rules checks
  each minute whether today's digest is owed; the date it was last sent is
  stored in `settings`, so a restart does not send it twice. An instance
  that was down at the hour sends it at the next sweep the same local day,
  and skips a day that has passed.
- **Best-effort on both channels.** Email goes through the configured SMTP
  in one attempt per recipient (the new-lead retry schedule is not reused:
  a digest is replaced by tomorrow's); a failure is logged and the day is
  not resent.
  Unlike the new-lead email, nothing is lost if a digest fails: the overdue
  badge and the filter show the same list whenever someone opens Philo.
- The email is fixed text, not an editable template: it is a list for the
  people who work the CRM, not a message to a lead.
- What the digest sends is what the list shows any user, sent only to the
  instance's own users; nothing leaves for a new kind of destination.

### Limits

`next_step_note` up to 200 characters and `next_step_at` within 10 years of
today, mirrored into the SDK and covered by `sdk-limits.test.ts`.

## Consequences

- The daily question "who do I owe a call" has one answer in the list, the
  badge and the digest, and agents can set and read it as their user.
- One promise per lead. A team that needs several open tasks per lead, or
  assignees, has outgrown this; revisit with a task table then, keeping this
  column as each lead's soonest open task.
- Philo now has a business time zone. Later time-of-day features (business
  hours, report day boundaries) should use the same setting.
- A second push and email trigger exists, so people get mail from Philo that
  is not about a new lead. It is daily at most, skipped when empty, and each
  user can turn it off.
- The digest names leads to every user, which only states what every user
  can already see in the list (ADR-0012).
- Build order: 4.1 schema, service, filter and sort, REST, SDK, MCP, and the
  time zone setting; 4.2 the PWA; 4.3 the digest and the per-user setting.
- Revisit if a deployment wants per-person digests, which needs an owner,
  or if one next step per lead proves too few.
