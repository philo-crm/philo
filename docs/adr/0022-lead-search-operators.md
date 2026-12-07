# 0022 — One search box for the lead list, with operators, parsed in the PWA

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

The lead list's toolbar grew one control per filter as each ADR landed:
search, funnel, stage, sort, next step (ADR-0017), waiting (ADR-0014,
ADR-0019), ad source and campaign (ADR-0018). That is eight controls, and the
API already offers more that the PWA never surfaced: form, creation dates,
typed-field conditions, field issues, and checklist results (ADR-0014). Each
new filter would add another box. On a phone the toolbar is already taller
than the first screen of results.

A mail client's answer is one box with operators: `in:inbox from:dana
after:2026/11/01`. The same shape fits here. Every filter the list offers is
already a name and a value, and the operators read as what an operator would
say out loud ("stage phone screen, no contact in two days").

`GET /api/v1/leads` takes each filter as its own query parameter, and the SDK,
MCP's `list_leads` and any integration written against it depend on that. The
server's FTS5 search deliberately treats the search string as words, not a
query language (`toMatchQuery` in `packages/server/src/leads/service.ts`).

## Options considered

### Option A — keep the controls, hide the rarer ones behind "More filters"

- Smallest change, and nothing to learn.
- The panel still grows by one control per filter, and typed-field and
  checklist filters do not fit a fixed form: their keys belong to the funnel.

### Option B — a `q` parameter the server parses

- Every client gets the syntax, MCP included.
- A second way to say every filter, both of which the API must keep. Stage,
  funnel and form names would be resolved on the server, which knows them, but
  an agent already passes ids and does not need names. A parse error becomes an
  API error code per operator.

### Option C — one box in the PWA; it parses operators into the existing `LeadQuery`

- The API, the SDK and MCP do not change, so nothing that calls them can break.
- The PWA already has the funnels, stages and forms it needs to turn a name into
  an id, and can explain a mistake as the operator types instead of after a
  round trip.
- Only the PWA understands the syntax. If another client wants it, the parser
  is a pure module that can move into `@philo/sdk` without changing it.

## Decision

**Option C.** The lead list (and the follow-up and spam views, which are the
same list) has one search box and keeps a separate Sort control: an order is
not a filter, and a dropdown says which orders exist. Words without an operator
are the free-text `search` as before. Operators, case-insensitive, with values
quoted when they contain spaces (`stage:"Phone screen"`):

| Operator | Means | `LeadQuery` |
|---|---|---|
| `funnel:<name>` / `funnel:all` | One funnel, or all of them; without it the list follows the top bar | `funnelId` |
| `stage:<name>` | A stage of the funnel in view; needs one funnel | `stageId` |
| `form:<name>` | The intake form a lead came through | `formId` |
| `source:` `medium:` `campaign:` (also `utm_source:` and so on) | Attribution, exact and ignoring case (ADR-0018) | `utmSource`, `utmMedium`, `utmCampaign` |
| `after:<date>` `before:<date>` | Created on or after / on or before a `YYYY-MM-DD` | `createdAfter`, `createdBefore` |
| `newer:<n><h\|d\|w>` `older:<n><h\|d\|w>` | Created within, or longer ago than, a span | `createdAfter`, `createdBefore` |
| `in-stage:<span>` `no-contact:<span>` `no-reply:<span>` | Timers (ADR-0014, ADR-0019); a span is `48h`, `2d` or `1w` | `inStageOver`, `noContactOver`, `noReplyOver` |
| `next:due\|overdue\|set\|none` | Next step (ADR-0017) | `nextStep` |
| `checklist:pass\|flag\|pending\|none` | The overall checklist result | `checklist` |
| `check.<key>:pass\|flag\|unknown` | One checklist item | `checks` |
| `f.<key>:<value>` | A typed field equals a value; `a,b` unquoted means any of them | `fields` (`equals`, `in`) |
| `f.<key>>=<value>` `f.<key><=<value>` | A number or date bound | `fields` (`gte`, `lte`) |
| `has:f.<key>` `no:f.<key>` | A field is filled, or empty | `fields` (`empty`) |
| `has:issues` | An intake answer did not fit a field | `fieldIssues` |

The rules that keep it honest:

- **A query with a mistake is not run.** An unknown operator, a name that
  matches nothing, a bad span or date, or a second value for a single-valued
  operator is shown under the box, and the list keeps the last results it had.
  Running the rest would show a broader list than the one asked for, which is
  worse than showing nothing new. Literal text with a colon is searched by
  quoting it: `"re:invoice"`.
- **Names resolve where they are unambiguous.** A stage resolves within the one
  funnel in view, so `funnel:all stage:…` is a mistake, as the stage filter was
  hidden across funnels before. A form name shared by two funnels needs
  `funnel:`.
- **The spam view takes words and dates only**: the quarantine has no stages,
  timers or next steps.
- **The query is in the URL** as `?q=`, so a filtered list can be bookmarked,
  and going back from a lead returns to the same list. The follow-up view opens
  on `next:due`, sorted soonest first, as before.
- **What is applied is visible.** Each operator shows as a chip under the box
  naming the filter in words ("No contact for 2 days"), with a button that
  removes it. Typing an operator offers its values: funnels, stages, forms,
  field and checklist keys of the funnel in view, and the fixed vocabularies.

## Consequences

- The toolbar is one box and one dropdown however many filters the API grows.
  A new filter is a row in the operator table and a test, not a new control.
- Every filter the API has is reachable from the PWA, including the typed-field
  and checklist filters that had no control.
- Operators have to be learned. The suggestions, the chips and a short help list
  beside the box carry that; a filter nobody can discover is the risk this
  trades for.
- There is no negation beyond `has:`/`no:`, because the API has none; adding
  `-stage:` would need API work and a revision here.
- MCP and the API are unchanged. If a second client wants the syntax, move the
  parser to `@philo/sdk` and revisit Option B only if a client cannot resolve
  names itself.
