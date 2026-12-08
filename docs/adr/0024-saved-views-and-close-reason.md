# 0024 — Saved views on the lead list, and asking for a field on entering a stage

- **Status:** Accepted
- **Date:** 2026-12-08

## Context

Phase 6 of the roadmap asks for saved views: the lists an operator opens every
day ("phone screen, no contact for two days", "overdue next steps, newest
form") kept as one click instead of retyped. Since ADR-0022 every filter the
lead list offers is a string in one search box, with a separate Sort control,
and the string is already in the URL as `?q=`. A browser bookmark is a crude
saved view today; it does not travel to a teammate's phone, and the list does
not show which bookmark is open.

The roadmap also asks this ADR to settle the close-reason pattern: why a lead
was lost or hired, recorded so reports (phase 7) can count it, without Philo
shipping a list of reasons. ADR-0014 already gives a funnel operator-defined
select fields, so the pattern only has to say when the PWA asks for one.

Two constraints shape views. ADR-0022 parses the search string in the PWA, so
the server does not understand it. And names in the string (stages, forms,
fields) can be renamed or deleted after a view is saved.

## Options considered

### Option A — store a view as the search string

- A view is what the operator typed: `stage:"Phone screen" no-contact:2d`. It
  reads back as written, can be edited in the box, and every operator the box
  gains is savable without a schema change.
- The server stores text it cannot validate, so a view goes stale silently
  until it is opened, and an agent cannot run one without the parser.

### Option B — store a view as the resolved `LeadQuery`

- Ids instead of names, so a renamed stage keeps working; the server could
  validate and MCP could run a view directly.
- A deleted stage id silently filters to nothing, a `newer:7d` would be frozen
  as a fixed date at save time, and editing a view means turning ids back into
  text. Two shapes of every filter to keep in step.

### Option C — store both

- Text for editing, ids for running.
- They drift apart on the first rename, and then one of them is wrong.

## Decision

**Option A.** A saved view is a **name**, a **search string** in the ADR-0022
syntax, an optional **sort** (`sort` and `order`, as `GET /api/v1/leads` takes
them), and whether it is **personal or shared**.

- **Personal or shared.** A personal view belongs to the user who saved it and
  only they see it. A shared view shows for everyone. Any user may save either;
  a shared view can be changed or deleted by the user who saved it or by an
  admin. Credentials act as their user (ADR-0007), so an agent sees and saves
  what its user would. Deleting a user deletes their personal views and keeps
  their shared ones.
- **Bounds.** A name is 1 to 60 characters; a search string is at most 1,000
  characters; a user has at most 50 personal views, and the instance at most 50
  shared ones.
- **The server does not parse the string.** It stores and returns it. The PWA
  resolves it when the view is opened, exactly as if it were typed.
- **A view that names something gone shows the mistake.** A renamed or deleted
  stage, form, field or checklist item makes the string unresolvable, and the
  box shows the same mistake chip it shows for a typo; ADR-0022's rule holds,
  so the list is not run rather than run wider than the view asked. The
  operator fixes the text and saves the view again. Philo does not rewrite
  saved strings on a rename: a rename that silently changed what a teammate's
  view means is worse than one that says it broke.
- **Funnel.** A view without `funnel:` follows the funnel in the top bar, as the
  box does, so "Overdue" works in every funnel. A view meant for one funnel
  says so with `funnel:`.
- **In the PWA**, the lead list shows the views as tabs above the search box:
  an "All leads" tab, then shared views, then the user's own, each in the order
  they were saved. Opening a tab fills the box and the sort; the tab whose
  string and sort match the box is shown as selected. When the box holds a
  search that no tab matches, a Save view button offers to name it, choose
  shared, and save. A tab's menu edits, renames or deletes it. Views belong to
  the lead list only: the spam view takes words and dates, and the follow-up
  view is itself a fixed view.
- **MCP** gets `list_views`, `create_view`, `update_view` and `delete_view`, so
  an agent can tidy its user's tabs. Running a view from MCP waits for the
  parser to move into `@philo/sdk`, which ADR-0022 already allows; until then a
  view's string tells an agent what was meant, and it calls `list_leads` with
  the filters.

### Asking for a field when a lead enters a stage

A stage may name one of its funnel's typed fields (ADR-0014) to **ask for on
entry**. When a person moves a lead into that stage in the PWA (board drag,
stage menu or lead page), the PWA asks for that field's value in the same step,
pre-filled with any value it has. The answer is saved as an ordinary field
edit. The question can be skipped: the move is not blocked, and a lead moved by
a rule, the API or an agent is not asked. A field asked for on a terminal stage
("Not hired", "Lost") is the close reason: the operator defines the select
field and its options, and Philo ships no list. A stage asks for at most one
field; the field must belong to the stage's funnel, and deleting the field
clears the setting.

## Consequences

- Views are a small table and four routes, and every operator the box learns is
  savable at once.
- A stale view is visible the moment it is opened, and no search runs wider
  than intended. The cost is that renaming a stage breaks views that name it
  until someone edits them; the chip says which name no longer matches.
- Only the PWA can run a view. If an agent needs to, move the parser into the
  SDK and add a `view` argument to `list_leads`; that changes nothing here.
- Shared views are not pushed live to other open sessions: a teammate sees a
  new shared view the next time the list loads. Adding a change-feed event is
  possible later without changing the shape.
- Tabs keep saving order; reordering them is a later addition (a `position`
  column), not part of this slice.
- Close reasons are a field like any other, so phase 7's reports can break
  outcomes down by them without a concept of their own. A required close reason
  is deliberately not offered: moves made by rules and integrations could never
  satisfy it.
