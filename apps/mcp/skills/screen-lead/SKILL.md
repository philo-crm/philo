---
name: screen-lead
description: Pre-screen a lead in Philo against its funnel — read what it submitted, fill the funnel's typed fields, record each screening checklist result with what you found, keep anything else in details or as a file, and suggest the next stage. Use when asked to screen, review, qualify or check an applicant or lead, or to work through new leads in a stage.
---

# Screen a lead in Philo

Screening means comparing what a lead told the business with what the funnel
asks for, and writing the result where the rest of Philo can use it: typed
fields for answers, the checklist for judgements, `details` for anything
else. Stage rules and the lead list's filters read the first two, so a value
in the wrong place is invisible to them.

## 1. Read the funnel and the lead

1. `get_lead` for the lead. Note its funnel (`funnelId`) and stage.
2. `list_fields` and `list_checklist_items` for that funnel. A funnel may have
   neither; then screening is notes and `details` only.
3. In the lead, read:
   - `fields`: what was submitted, exactly as sent. Never editable.
   - `fieldValues`: typed values, many already filled from intake.
   - `fieldIssues`: intake answers that did not fit their field. Resolve
     these first.
   - `checklist` and `checklistStatus`: results so far.
   - `details`, attachments and the timeline: what others already found.

## 2. Fill typed fields

Set values with `update_lead` and `fieldValues`, by key. Each value must fit
the field's type: a number for a number, `YYYY-MM-DD` for a date, `true` or
`false`, an option *value* (not its label) for a select, and a list of option
values for a multi-select. A misfit is refused with `invalid_field_value`
naming the key; fix that one and resend.

Fill a field only from something the lead said or the user told you. Do not
infer a value ("probably 5 years"); leave it empty and say what is missing.

## 3. Record checklist results

For each checklist item, `update_lead` with
`checklist: { "<key>": { "result": "pass" | "flag" | "unknown", "answer": "what you found" } }`.

- `pass`: the lead's own answers or the user's findings satisfy the item.
- `flag`: they show a problem. Say what in `answer`.
- `unknown`: not enough to tell yet. Say what would settle it.

`checklistStatus` rolls the items up (`flag` if any is flagged, `pass` when
all pass, `pending` otherwise). The checklist is the business's own working
aid for sorting leads, not a compliance record. Do not turn it into a
regulated screening form or run background or consumer-report checks; if the
user asks for that, say Philo does not do it.

## 4. Everything else

- Facts with no field: `update_lead` `details`, merged by key
  (`{ "start_date": "2026-11-02" }`; `null` removes a key).
- Documents: `add_lead_attachment` with base64 data.
- Your reasoning: `add_lead_note` without `contact`, unless you actually
  reached the lead.

Lead records may hold sensitive personal data. Copy into notes and details
only what the screening needs, and repeat no more of it than the user asks.

## 5. Recommend, then move on the user's word

Summarise: fields filled, each checklist result with a reason, open
questions, and the stage you would move it to. Move it with
`move_lead_stage` only when the user agrees. A funnel may have stage rules
(`list_stage_rules`) that move a lead by itself once its answers fit; say
when your results will trigger one.

## Screening a batch

`list_leads` with the stage and `checklist: "pending"` (or `fieldIssues: true`)
gives the queue. Screen one lead at a time and report as you go, so the user
can stop you.
