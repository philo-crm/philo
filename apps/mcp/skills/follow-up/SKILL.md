---
name: follow-up
description: Work through the leads that need attention today in Philo — next steps that are due or overdue, leads nobody has contacted, leads that replied — and record every call, email or text as a contact with the next promise set. Use for a daily follow-up round, "who do I need to get back to", or after the user says they reached a lead.
---

# Daily follow-up in Philo

A lead stays warm when two things are kept current: when someone last reached
it (`lastContactAt`) and what was promised next (`nextStep`). Philo never
clears a next step by itself and never counts a plain note as contact, so the
round below is what keeps both honest.

## 1. Build today's list

Run these `list_leads` calls (add `funnelId` if the user works one funnel):

1. **Promises due:** `nextStep: "due"`, `sort: "nextStep"`. Soonest first;
   each lead's `nextStep.overdue` says whether it is late, worked out in the
   business's time zone.
2. **Never or long not contacted:** `noContactOver: 48` (pick the span the
   user works to), `sort: "created"`, `order: "asc"`. Leave out leads in a
   terminal stage, which `list_stages` marks with `isTerminal`.
3. **Replied and waiting:** the lead's `lastReplyAt` is newer than its
   `lastContactAt`. Read the reply with `get_lead_thread` before suggesting an
   answer.

Present one short list: name, stage, why it is on the list, and the promised
step if there is one. Let the user choose the order; do not start contacting
anyone on your own.

## 2. Before each contact

`get_lead` gives the record and timeline; for a long one, `get_lead_timeline`
with `types: ["note_added", "stage_changed", "next_step_changed"]` is enough.
Summarise what was last said and promised in two or three lines.

## 3. Record what happened

When the user tells you they reached the lead, log it in **one**
`add_lead_note` call:

- `note`: what was said, plainly. The timeline is append-only, so write it
  right the first time; a later note can correct it but not remove it.
- `contact`: `call`, `email`, `text` or `meeting`. Leave it out only for a note
  that records no contact (a voicemail you could not leave, an internal
  remark).
- `contactedAt`: only when it happened earlier than now (`YYYY-MM-DD` for some
  time that day). Never in the future.
- `nextStep`: the new promise (`{ "at": "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM", "note": "Call back about start date" }`),
  or `null` when the old one is done and nothing new is owed. Times are the
  business's own clock, with no offset.

An email sent with `send_message` already counts as contact; do not log it
again as a note.

To change a promise without a contact ("push it to Monday"), use
`update_lead` with `nextStep`.

## 4. Move the lead if the conversation decided it

If the lead advanced or dropped out, `move_lead_stage`. Moving never sends an
email unless you pass `send_email: true`, which only the user decides; see the
email-leads skill. A stage rule may also move leads by itself; its moves show
on the timeline with actor `rule:<id>`, so check the timeline before assuming
the user moved one.

## Finish

Close the round with what changed: who was contacted, which next steps were
set or cleared, which leads moved, and anything still overdue.
