# Email setup

Philo sends two emails on a lead arriving, and optional per-stage emails a
person chooses to send (see [Stage emails](#stage-emails)):

- **`new_lead_notify`** — to the business, saying a lead came in.
- **`new_lead_ack`** — to the person who submitted, acknowledging it.

Email is the *guaranteed* notification channel
([ADR-0004](adr/0004-push-best-effort-email-guaranteed.md)); push is the fast
one and is allowed to fail. So this is the part of setup worth doing carefully:
an instance with no SMTP configured looks identical, from the outside, to one
that works. Nothing but the boot log says otherwise.

Philo speaks plain SMTP and has no provider integration. Any provider works
without code changes; [Resend](#resend) is walked through below because it is
the fastest to get sending, not because it is special.

## Configure it

Everything is on the **Settings** screen, in three groups — Mail server, Sender,
Business — and none of it is an environment variable.

| Group | Field | What to put in it |
|---|---|---|
| Mail server | SMTP host | Your provider's submission host, e.g. `smtp.resend.com`. |
| Mail server | Port | `587` for STARTTLS (the usual choice) or `465` for implicit TLS. |
| Mail server | TLS from the start | On for port 465, off for 587. Off still requires encryption: Philo upgrades with STARTTLS and refuses to log in or send if the server does not complete it. |
| Mail server | Username | Whatever the provider calls it — often an API key name, or your account address. |
| Mail server | Password | The provider's API key or app password. Write-only: once saved it is never sent back to the browser, and leaving the box blank keeps it. |
| Sender | From name | The display name on outgoing mail, e.g. your business name. |
| Sender | From address | The address mail is sent from. Must be on a domain the provider has verified for you. |
| Sender | Reply-to | Where replies land. Set this to a **real inbox someone reads** — Philo does not receive email. |
| Business | Business name | Fills `{{business.name}}` in templates. |

Each **funnel** (Funnel settings, from the funnel switcher in the top bar) can override four of these for its own
mail: the From name, the From address, the Reply-to, and who gets the
new-lead notification — every admin unless the funnel lists its own
addresses. Leave an override blank to use the values above. The mail server
and business name are always the instance's, and the instance From address
is still required before anything sends.

A funnel's From address goes on everything that funnel sends: the arrival
emails, stage emails, messages written on a lead (approved or not), and
template tests. Your provider or relay has to allow sending as it: put it on
a domain the provider has verified, or add it as an allowed send-as address
or alias on relays that check (Gmail and Microsoft 365 do). Otherwise the
relay refuses the message or rewrites the From. Mail forwarded from a
funnel's From address counts as the business's, the same as the instance's
(see Replies below). To check, send a template test from that funnel's
template editor.

Save, then use **Test** at the bottom of the page to send yourself a message. It
sends with the settings as *stored*, not as typed, so a green result is a
statement about what the next real lead will be sent with.

## Resend

1. Sign up and **add your domain**, then publish the DNS records Resend gives
   you. There will be an SPF record and a DKIM record; add both. Wait for the
   dashboard to show the domain verified — mail sent before that will be
   rejected or land in spam.
2. Create an **API key** with sending permission. Copy it; it is shown once.
3. In Philo's Server settings (account menu) → Email & business → Mail server:
   - SMTP host: `smtp.resend.com`
   - Port: `587`, TLS from the start: off
   - Username: `resend`
   - Password: the API key, pasted whole (it starts `re_`)
4. Sender: a From address on the domain you verified — `no-reply@example.com`
   is a fine choice — and a Reply-to pointing at your real inbox.
5. Save, then send yourself a test.

Resend's free tier is metered per month and per day. Two emails per lead is a
small number, but it is not zero; check the current limits against how many
leads you expect.

## Any other SMTP provider

The five things you need from any provider are the same: **host, port,
username, password, and a verified sending domain.** Postmark, Mailgun, SES,
Fastmail, a self-hosted Postfix — all of them fit the table above.

Two rules of thumb:

- **Port 587 with "TLS from the start" off** is the right answer almost
  everywhere. Use 465 with it on only if the provider says so. Either way the
  connection is encrypted before anything is sent: a server that offers
  neither STARTTLS nor implicit TLS cannot be used.
- **Do not use a personal Gmail or Outlook account.** Consumer mail providers
  throttle and eventually block automated sending, and the failure shows up as
  leads you never heard about.
- **An IP-allowlisted relay** (no username or password) checks the name Philo
  greets it with. Philo uses the host from `PHILO_PUBLIC_BASE_URL`, so set that
  to the instance's real public name — with the `localhost` default, a strict
  relay turns the connection away at EHLO. The relay must still offer STARTTLS
  (or implicit TLS on 465) — the lead's details are in the message.

### Deliverability

Philo cannot help with this part; it belongs to your provider and your DNS.

- **SPF and DKIM** for the sending domain, both, as the provider instructs.
- **DMARC** once those pass — start at `p=none` and read the reports before
  tightening.
- **The From address must be on the verified domain**, and so must every
  funnel's From address. Sending as
  `you@gmail.com` through a provider that verified `example.com` fails DMARC
  and lands in spam.
- The acknowledgment carries your **Reply-to**, so a candidate who replies
  reaches a person. That address is worth getting right even if nothing else is.

## What triggers a send

**A submission, not every new row.** Email goes out when a lead arrives through
an intake form, and when a quarantined lead is promoted with "not spam". A lead
you or an agent *enters* — through MCP's `create_lead`, or a phone screen typed
up afterwards — sends nothing: the acknowledgment would thank someone for an
application they never submitted, and the notification would announce a lead to
the operator whose own agent filed it.

Honeypot-flagged submissions send nothing either, until you promote them.

The notification goes to **the email address of every Philo account** — there is
no separate "notify this address" setting, because the accounts are the people
who would read it. The acknowledgment goes to the lead's own address, and a lead
that left only a phone number gets none.

Every send is recorded on the lead's timeline (`email_sent` for the arrival
emails, `message_sent` for stage and written emails), so the lead detail
screen is where you check whether something actually went out.

### Stage emails

A funnel can also keep **an email per stage** — a templated "thanks, but no"
for a Not a fit stage, say. Add one under **Funnel settings → Email
templates → Add an email for a stage**; none exist until you do, and deleting
a stage deletes its email.

A stage email never goes out by itself. When someone moves a lead into that
stage, Philo shows them the email as it would be sent and asks: **Move without
sending** (the default), **Move and send**, or Cancel. An agent sends it only
by asking for it on the move (`send_email` on `move_lead_stage`). A stage rule
moving a lead never sends it, and nor does a lead with no email address.

A sent stage email carries the funnel's Reply-to, is recorded on the lead's
timeline under the name of the person who sent it, and counts as contact: it
moves the lead's last-contact time. It shows in the lead's email thread and
retries like a written email (below).

### Writing to a lead

On a lead, **Write an email** sends the lead a plain-text email: what you
type is what goes, from the funnel's sender name with its Reply-to. Agents
use `send_message`, and `get_lead_thread` reads what was sent. The lead's
emails are listed under the box, newest first.

Each email is saved before Philo tries to send it, so a mail server outage
or a restart does not lose it: Philo keeps retrying with the same five
attempts as below, from the saved copy, and marks it **Not sent** on the
thread and the timeline if the last attempt fails. A sent email counts as
contact. Replies still go to your Reply-to inbox for now; threading them
onto the lead comes next.

### Approve before sending

A funnel can hold email to its leads until a person approves it: **Funnel
settings → General → Approve before sending**, either for email from agents
(API keys and connectors) or from everyone. Held email is saved as a draft on
the lead and listed under **Email** in the top bar. Anyone can edit or discard
a draft; approving it sends it. Agents can draft (`draft_message`, or
`send_message` in a held funnel) but never approve, and only a person can
change the setting.

### Receiving replies

Philo can receive the leads' replies itself, so they land on the lead's
thread instead of in your inbox. It needs a reply subdomain pointed at Philo
and port 25 open; [DEPLOYMENT.md](DEPLOYMENT.md#receiving-replies) has the
steps. Once the **Reply domain** is set and the receiver is running, every
email to a lead goes out with that lead's own reply address, and:

- **A reply** shows in the lead's thread and on the timeline as "Reply
  received", and moves the lead's last-reply time. An out-of-office or other
  automatic reply is filed but does not count as a reply.
- **Attachments** become the lead's attachments, within the usual size and
  storage limits; one that does not fit is named in the message instead.
- **Mail to `inbox@<reply domain>`** that is not a reply to something Philo
  sent waits under **Email** in the top bar, where anyone can file it on a
  lead or discard it (agents: `list_unmatched_messages`, `assign_message`,
  `discard_message`). Philo suggests leads with the sender's address but never files
  on a guess. Queued mail is deleted after 30 days. Its attachments are kept
  with it (up to one lead's storage allowance for the whole queue) and become
  the lead's attachments when you file it.
- **Mail that fails DMARC** (the sender's domain does not vouch for it) is
  still filed, with a warning on the message.
- **Mail that looks sensitive** gets a notice saying what it seems to hold:
  an ID number (an SSN-shaped number, or one labelled as a licence, passport
  or similar number), a date of birth (a date labelled as one), or a document
  (a PDF, or an image too big to be a signature logo). It is only a label:
  nothing is redacted or hidden, and everyone who works the lead still sees
  the message. Philo does not read images, so a photo of a licence is flagged
  as "a document", not recognised.

### Bringing in mail from your own inbox

An email thread that started in your own mailbox can join the lead's thread
two ways:

- **Forward it** to the lead's reply address (`<token>@<reply domain>`, the
  Reply-To on any email Philo sent the lead). When the forward comes from one
  of the business's addresses (a user's email, or the From or Reply-to address
  in the email settings or a funnel), Philo splits it into the messages it
  carries, using the "Forwarded message" or "Original Message" headers Gmail,
  Apple Mail, Outlook and Thunderbird write. Each keeps its own sender and
  date: yours count as contact, the lead's as replies. What you wrote above
  the forwarded part becomes a note. A forward Philo cannot split is kept
  whole and moves no clock. Forwarding the same thread twice adds nothing.
- **Upload a .eml** (saved from your mail client) on the lead's Email panel
  (agents: `import_email`). It keeps its own date and direction the same way,
  and its attachments become the lead's.

A forward is only split when DMARC **passes** for the business's domain.
One that fails, or whose domain publishes no DMARC policy, is filed as an
ordinary reply with a warning, so nobody can pass mail off as the business's
by faking a From address. If your domain has no DMARC record, publish one
(even `p=none`) for forwarding to work, or upload the .eml instead. A message forwarded
as an attachment is read as part of the forward's text.

The lead list shows each lead's **Last reply**, can sort by it, and can filter
to leads with no reply in 48 hours or 7 days. Set the reply domain under
Server settings → Email → Replies; the card says whether the receiver is
running.

Without a reply domain, or with the receiver off, replies go to the Reply-to
address as before.

### When the mail server is down

A failed send gets five attempts in all — the first, then four retries waiting
roughly 1, 2, 4 and 8 minutes, about a quarter of an hour end to end. That is
shaped around greylisting, where a receiver refuses a first-time sender and
accepts the same message minutes later; a single attempt would turn a routine
defence into a permanently missed lead. After the fifth attempt Philo gives up
and says so on the lead's timeline.

Retry schedules live in memory, so a restart mid-backoff would forget them. To
cover that, every boot sweeps the last 24 hours for leads still owed an email
and picks them up. That window is also what makes "configure SMTP the morning
after the first lead arrived" work.

## Templates

**Funnel settings → Email templates** edits both, for the funnel chosen in the top bar —
each funnel has its own pair. They are Handlebars, stored in the database. The body is HTML and a variable in it is escaped, so whatever a
stranger typed into your form cannot inject markup; the subject is plain text
and is not escaped, because escaping it would put `&amp;` in your inbox.

Available variables:

| Variable | What it is |
|---|---|
| `{{lead.name}}`, `{{lead.email}}`, `{{lead.phone}}` | Contact details, as submitted. |
| `{{lead.source}}` | The intake form's name, or whatever an entered lead was given. |
| `{{lead.fields.*}}` | Anything else the form submitted — `{{lead.fields.years_experience}}` and so on. Field names come from your form. |
| `{{business.name}}` | From Server settings → Email & business → Business. |
| `{{funnel.name}}` | The name of the lead's funnel. |
| `{{lead_url}}` | A link straight to the lead in the app, built from `PHILO_APP_URL` (which defaults to `PHILO_PUBLIC_BASE_URL`). |

The editor previews without saving, so you can iterate freely, and there is a
test-send that mails the rendered result to whoever is signed in — the only way
to see how it actually looks in a mail client. Source that does not compile is
refused with the message Handlebars gave, and nothing is saved.

Each template can be switched off. Turning off `new_lead_notify` turns off the
guaranteed notification channel, which is a real decision rather than a
preference — push is best-effort and will not cover for it.

An agent with an API key can edit templates too (`update_email_template` over
MCP), which is deliberate: designing the emails is part of what the agent
surface is for. It is also why an API key is a credential to hand out
carefully — it can author what goes out under your business's name.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Boot log warns SMTP is not configured | Host or From address is empty. Both are required before anything is attempted. |
| Test send fails with a 502 | The SMTP server refused. The error detail is the provider's own message — usually a wrong password or an unverified sender domain. |
| Test send fails with `421 ... (EHLO)` | The relay refused Philo's greeting name. Set `PHILO_PUBLIC_BASE_URL` to the instance's public hostname — Philo greets with its host. |
| Test send fails with a 409 | Nothing is configured to send *with* yet. Save the settings first. |
| Mail sends but lands in spam | SPF/DKIM incomplete, or the From address is not on the verified domain. |
| The business email arrives, the acknowledgment does not | The lead had no email address — only a phone number. Nothing to acknowledge to. |
| Nothing sends for a lead you created over MCP or REST | Working as intended; see [What triggers a send](#what-triggers-a-send). |
| A template edit did not take effect | Check the timeline: the send had already happened. A template is read at send time, so an edit reaches everything not yet sent — including a retry still in flight — but never a message already gone. |
