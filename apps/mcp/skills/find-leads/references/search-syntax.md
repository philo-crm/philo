# The lead list's search box, as list_leads arguments

A saved view (`list_views`) stores what a person typed in the lead list's
search box. Operators are case-insensitive; a value with spaces is quoted
(`stage:"Phone screen"`). Words without an operator are the free-text search.
Resolve names to ids first: funnels with `list_funnels`, stages with
`list_stages`, field and checklist keys with `list_fields` and
`list_checklist_items`.

| In the box | list_leads |
|---|---|
| plain words, or `"quoted text"` | `search` |
| `funnel:<name>` | `funnelId` of the funnel with that name |
| `funnel:all` | leave `funnelId` out |
| `stage:<name>` | `stageId` of that stage, in the funnel in view |
| `form:<name>` | `formId`; this server lists no forms, so say you cannot translate it |
| `source:` `medium:` `campaign:` (or `utm_source:` and so on) | `utmSource`, `utmMedium`, `utmCampaign` |
| `after:<YYYY-MM-DD>` | `createdAfter` |
| `before:<YYYY-MM-DD>` | `createdBefore` |
| `newer:<span>` | `createdAfter`: now minus the span, as a full ISO timestamp |
| `older:<span>` | `createdBefore`: now minus the span, as a full ISO timestamp |
| `in-stage:<span>` | `inStageOver` in hours |
| `no-contact:<span>` | `noContactOver` in hours |
| `no-reply:<span>` | `noReplyOver` in hours |
| `next:due` / `overdue` / `set` / `none` | `nextStep` |
| `checklist:pass` / `flag` / `pending` / `none` | `checklist` |
| `check.<key>:pass` / `flag` / `unknown` | `checks: [{ key, result }]` |
| `f.<key>:<value>` | `fieldFilters: [{ key, equals: value }]` |
| `f.<key>:a,b` (unquoted comma) | `fieldFilters: [{ key, in: ["a", "b"] }]` |
| `f.<key>>=<value>` | `fieldFilters: [{ key, gte: value }]` |
| `f.<key><=<value>` | `fieldFilters: [{ key, lte: value }]` |
| `has:f.<key>` | `fieldFilters: [{ key, empty: false }]` |
| `no:f.<key>` | `fieldFilters: [{ key, empty: true }]` |
| `has:issues` | `fieldIssues: true` |

A span is a number and a unit: `48h` is 48 hours, `2d` is 48 hours, `1w` is
168 hours.

A view also has an optional `sort`; pass it as `sort` (or the field key as
`sortField`). A view without `funnel:` follows whichever funnel the person had
in view; ask which funnel they mean, or use the default funnel and say so.

A query the PWA would refuse — an unknown operator, a name that matches
nothing — is not run there, so do not run a broader list here either: report
the part you could not translate.
