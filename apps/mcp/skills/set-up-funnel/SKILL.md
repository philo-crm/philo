---
name: set-up-funnel
description: For Philo admins. Set up or change a funnel — its stages, typed fields, screening checklist, stage emails and automatic stage rules — in an order that keeps live leads and outgoing email safe. Use when asked to build a new intake flow, add a field or question, change a stage email, or make leads move by themselves.
---

# Set up a funnel in Philo

These tools are for admins. With a user's token they are missing from the
tool list and the API refuses them; tell the user an admin has to do it.

A funnel is one intake flow: its own stages, intake forms, typed fields,
screening checklist, email templates and stage rules. Changes act on live
leads and real email at once, so read first, change in small steps, and show
the user anything that will move leads or send mail before it does.

## 1. Read what exists

`list_funnels`, then for the funnel in question `list_stages`, `list_fields`,
`list_checklist_items`, `list_email_templates` and `list_stage_rules`.
Describe it back to the user before proposing changes.

## 2. A new funnel

`create_funnel` makes one with the default stages, the two arrival emails
(`new_lead_notify` to the business, `new_lead_ack` to the lead) and one intake
form. Then shape it with the steps below. A funnel's sender name and address
override the instance's only where set (`update_funnel`); the mail provider
must allow sending as that address.

## 3. Stages

- `create_stage` appends; `reorder_stages` takes every stage id of the funnel,
  each once, in the new order.
- Mark the stages a lead finishes in (hired, lost) with `isTerminal`.
- `delete_stage` only works on an empty stage that is not the last one. Move
  its leads first, and ask before moving anyone.

## 4. Typed fields

A field's `key` and `type` are fixed once created; agree them with the user.
Keys are lowercase slugs (`years_experience`). Types: `text`, `number`,
`date`, `boolean`, `select`, `multi_select` (the selects take `options`).

- `intakeKeys` names the form answers that fill the field on each new lead.
- Existing leads are not filled. `fill_field_from_intake` does it on request
  and reports how many were filled and how many did not fit.
- Removing an option or deleting a field keeps the values already on leads.
  Either is refused with `field_in_use` while a stage rule tests it.

## 5. Screening checklist

`create_checklist_item` with a slug `key` and the `question` a person checks.
Leads that had passed everything turn `pending` until the new item is
answered, so say so before adding one to a busy funnel. The checklist is the
business's own working aid, never a regulated or compliance form, and Philo
runs no background or consumer-report checks; decline to build one.

## 6. Email templates

Templates are Handlebars and live: saving one changes what real leads get
from the next one on.

1. `get_email_template` for the current source.
2. Draft the change and render it with `preview_email_template` (pass
   `subject` and `body`; add `leadId` to render against a real lead). Nothing
   is saved or sent.
3. Show the user the rendered result. Save with `update_email_template` only
   on their yes.

Variables: `{{lead.name}}`, `{{lead.email}}`, `{{lead.phone}}`,
`{{lead.source}}`, `{{lead.fields.<key>}}`, `{{business.name}}`,
`{{funnel.name}}`, `{{lead_url}}`. A stage email is the template with trigger
`stage_changed:<stage id>`; saving one that does not exist creates it and
needs both subject and body. It is offered when a person moves a lead into
that stage, never sent by itself.

## 7. Stage rules

Rules move leads by themselves, including leads already in the stage when
the rule is turned on. Follow the create, preview, confirm, enable sequence in
[references/stage-rules.md](references/stage-rules.md) every time.

## 8. Integrations

Webhooks (`create_webhook`) and ad-platform conversion connections
(`create_conversion_connection`) send lead data out of Philo. Set them up only
when the user asks, with the destination they give. A webhook's signing secret
is shown once, in the create answer: hand it to the user then. A conversion
connection starts off; turn it on only after the user confirms, because sent
events cannot be taken back.
