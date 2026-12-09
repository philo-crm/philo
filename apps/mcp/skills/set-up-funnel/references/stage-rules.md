# Stage rules: create, preview, confirm, enable

A rule watches one stage (`fromStageId`) and moves a lead to another stage of
the same funnel (`toStageId`) once every condition holds. It acts on leads
already in the stage, not only new arrivals, within a minute of being turned
on. Its moves show on the timeline with actor `rule:<id>`.

## Conditions

A rule needs a time condition, answers, or both.

- **Time:** `condition: "time_in_stage"` with `hours` in the stage, or
  `condition: "no_contact"` with `hours` without contact, counted from the
  later of the last contact and the stage entry.
- **Answers** (all must hold):
  - A typed field: `{ "field": "<key>", "op": "<op>", "value": ... }`. Every
    type takes `set` and `empty` (no value). text: `eq`. number: `eq`, `gt`,
    `gte`, `lt`, `lte`. date: `eq`, `before`, `onOrBefore`, `after`,
    `onOrAfter` with `YYYY-MM-DD`. boolean: `eq`. select: `in`;
    multi_select: `includes` (any of), both with a list of option values.
  - The overall checklist: `{ "checklist": "pass" | "flag" | "pending" }`.
  - One checklist item: `{ "check": "<key>", "result": "pass" | "flag" | "unknown" }`;
    `unknown` also matches an item not answered yet.

A rule with answers and no time condition moves a lead as soon as its answers
fit.

## The sequence

1. **Agree the rule in words** with the user: from which stage, to which, and
   when.
2. **`create_stage_rule`.** It is created disabled.
3. **`preview_stage_rule`.** Answers `total` and the leads that would move
   right now, longest in the stage first. Show the user the count and some
   names.
4. **Wait for a yes.** If the count surprises them, adjust with
   `update_stage_rule` (or pass the edit to `preview_stage_rule` first) and
   preview again.
5. **`enable_stage_rule`** with `expectedCount` set to the previewed `total`.
   - `preview_changed`: more leads qualify now than were shown. Preview again
     and show the user the new count.
   - `rule_cycle`: rules with no time condition would move leads round a loop.
     Give one of them a time condition.

## Changing a live rule

Changing what an enabled rule tests needs `expectedCount` from a preview of
the edit, the same as enabling. To stop a rule, `update_stage_rule` with
`enabled: false`; `delete_stage_rule` removes it. Moves it already made stay.
