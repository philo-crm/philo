---
name: find-leads
description: Turn a question about leads into the right list_leads call in Philo — by stage, time in stage, contact, replies, next step, typed field values, checklist results, ad campaign or date — and page through the answer. Also runs a saved view from the lead list. Use whenever someone asks which leads, how many, who is waiting, or to open a saved view.
---

# Find leads in Philo

`list_leads` answers almost every "which leads…" question. Its filters
combine (all must hold), it returns a `total` for counting, and it pages with
`limit` and `offset`. Read the funnel's shape before filtering on it.

## 1. Learn the funnel first

1. `list_funnels`. A business may run several funnels, one per intake flow.
   Without `funnelId`, `list_leads` covers every funnel, but stage, field and
   checklist filters act within one funnel only (the default one when
   `funnelId` is left out).
2. `list_stages` with that `funnelId`. Stage names are the operator's own;
   never assume "New" or "Qualified" exist. Filter by `stageId`.
3. Only when the question is about answers: `list_fields` (typed fields and
   their keys, types and option values) and `list_checklist_items` (checklist
   item keys).

## 2. Map the question to filters

| Asked for | Arguments |
|---|---|
| In a stage | `stageId` |
| Sat in their stage for 2+ days | `inStageOver: 48` (hours) |
| Nobody has contacted in a week | `noContactOver: 168` (never-contacted leads count) |
| Have not replied by email in 3 days | `noReplyOver: 72` (never-replied leads count) |
| Follow-ups due today | `nextStep: "due"`, `sort: "nextStep"` (soonest first) |
| Overdue promises | `nextStep: "overdue"` |
| Arrived this week | `createdAfter: "YYYY-MM-DD"` (the business's own day) |
| From one ad campaign | `utmSource`, `utmMedium`, `utmCampaign` (exact, any case) |
| A typed field condition | `fieldFilters: [{ key, equals \| gte \| lte \| in \| empty }]` |
| An intake answer that did not fit a field | `fieldIssues: true` |
| Passed / flagged screening | `checklist: "pass" \| "flag" \| "pending"` |
| One checklist item | `checks: [{ key, result: "pass" \| "flag" \| "unknown" }]` |
| Words in name, email, phone, answers or details | `search: "forklift nights"` |
| The spam quarantine | `spam: true` |

Notes that save a wrong answer:

- `search` matches whole words and word prefixes. It is not a query language:
  pass words, never `stage:` or `AND`.
- One condition per `fieldFilters` entry. For "between", send two entries on
  the same key, one `gte` and one `lte`. Dates are `YYYY-MM-DD`; select
  values are option *values* from `list_fields`, not labels.
- An unknown field or checklist key is refused (`unknown_field`,
  `unknown_checklist_item`): reread the funnel instead of guessing.
- `sortField` sorts by a typed field (empties last) instead of `sort`.

## 3. Count, page, and report

- For "how many", call with `limit: 1` and read `total`.
- For a list, page with `limit` (up to the stated maximum) and `offset` until
  you have what you need. Do not fetch every lead to answer a count.
- Each lead carries `stageEnteredAt`, `lastContactAt`, `lastReplyAt`,
  `nextStep` (with `due` and `overdue` already worked out in the business's
  time zone) and `checklistStatus`. Use them rather than recomputing.
- Report leads by name with their stage and the fact that put them on the
  list ("in Phone screen for 4 days, never contacted"). Lead records may hold
  sensitive personal details; repeat only what the question needs.

## Saved views

`list_views` returns the tabs above the lead list. Each view's `query` is the
lead list's search box text, which this server does not run. To open a view,
translate its query into `list_leads` arguments with
[references/search-syntax.md](references/search-syntax.md), then call
`list_leads`. Say so if an operator cannot be translated rather than running a
broader list.
