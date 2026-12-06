# 0018 — Lead attribution: UTM tags, referrer and click ids, first touch

- **Status:** Accepted
- **Date:** 2026-12-06
- **Amends:** [ADR-0015](0015-conversion-tracking-integrations.md), what the
  conversion core may read (Meta's `fbc` from a captured `fbclid`)

## Context

An operator who runs ads, or posts on job boards, wants to know which
campaign and which site brought each lead, and later to compare funnels by
source (ROADMAP phase 7). Today intake has none of this as data Philo
understands:

- `leads.source` is the intake form's name, not the traffic source.
- UTM tags reach Philo only when the website's form posts them as hidden
  inputs. They land verbatim in `fields`, read-only and named however each
  site chose, so nothing is common across funnels for a filter or a report
  to group by. A funnel can map them to typed fields (ADR-0014), but that is
  one funnel's convention, not something Philo can rely on.
- The referrer is not captured. The `Referer` header on an intake POST names
  the form's own page, not the site that sent the visitor; only the website
  can see `document.referrer` on the landing page.
- Conversion tracking (ADR-0015) reads Meta's `fbc` only from an intake key
  an admin names. A site without Meta's pixel never has an `fbc` cookie, so
  a lead who clicked a Facebook ad carries a raw `fbclid` on the landing URL
  at most, and that is never turned into the `fbc` Meta matches on.

Attribution data is mostly not personal: a campaign name or a referring
domain says nothing about who the person is. Two parts can be. A full
referrer URL can carry a search query, an email address or a session token
in its query string, and a click id is an identifier the ad platform can tie
back to one of its users. So the design keeps the shape small and fixed.

## Options considered

### Option A — A convention on top of typed fields

Ship nothing new; document that operators should define `utm_source` etc. as
typed fields in each funnel.

- Pro: no schema change.
- Con: every funnel has to be set up by hand and the same way, or the
  cross-funnel report has nothing to group by. Philo ships no field
  definitions of its own (ADR-0014), so this cannot be seeded either.
  Click ids would still not reach the conversion core.

### Option B — A fixed `attribution` record on each lead (chosen)

A JSON column with a fixed set of keys, filled at intake from fixed intake
keys, read-only like `fields`.

- Pro: the same keys in every funnel, so filters and reports work without
  setup. Values are capped and cleaned once, at intake. The conversion core
  gets click ids from one known place.
- Con: one more column on `leads`, and a second copy of what the site
  posted (the keys also stay in `fields`, below).

### Option C — Philo's own tracking script and visitor table

Philo serves a script that sets a cookie and records page views, and joins
visits to leads.

- Pro: multi-touch attribution, full journeys.
- Con: this is an analytics product, with cookies, consent banners and a
  visitor table full of behavioural data about people who never became
  leads. Out of scope for a CRM, and a third-party script on the operator's
  site is the kind of thing ADR-0006 keeps out of the PWA for good reason.

## Decision

**Option B, first touch only, with the referrer reduced to its host.**

### What is stored

`leads.attribution`, a JSON object, `{}` when nothing was captured. Every
key is optional; a key is present only when intake accepted a value for it.

| Key | Intake key | Kept |
|---|---|---|
| `utmSource` | `utm_source` | trimmed, at most 200 characters |
| `utmMedium` | `utm_medium` | same |
| `utmCampaign` | `utm_campaign` | same |
| `utmTerm` | `utm_term` | same |
| `utmContent` | `utm_content` | same |
| `referrerHost` | `_referrer` | the hostname only, lowercased, at most 253 characters, whether the site sent a host or a whole URL |
| `landingPath` | `_landing_page` | the path only, no query or fragment, at most 500 characters, whether the site sent a path or a whole URL |
| `fbclid`, `gclid`, `gbraid`, `wbraid`, `ttclid`, `liFatId` | `fbclid`, `gclid`, `gbraid`, `wbraid`, `ttclid`, `li_fat_id` | at most 500 characters of `[A-Za-z0-9._~-]` |

The two Philo-specific intake keys start with an underscore, like the
honeypot's `_hp`, because a plain `referrer` field is a likely real question
on a form ("who referred you?").

- **First touch.** The record is written once, when intake files the lead,
  and never changed after: not by a later submission, a lead update, a move
  or an agent. It is what brought the visitor at the start of the visit that
  ended in the form. Last-touch or multi-touch would need the website to
  keep a history, and gives a small business little it can act on.
- **Never refuse a lead.** A value that is not a string (a repeated key takes
  its first non-empty string), is empty after trimming, is too long, or does
  not parse as the table says, is dropped, and the rest of the lead is filed.
  Nothing is flagged: unlike a typed field, nobody needs to fix it.
- **The keys stay in `fields` too**, verbatim, as today. `fields` is the
  intake record (ADR-0003), and existing field mappings, rules, webhooks
  and searches that read `fields.utm_source` keep working. `attribution` is
  a cleaned copy, not a move. If a site posts a full referrer URL as
  `_referrer`, that full URL is in `fields` because the site sent it; the
  snippet below sends only the host, and docs say why.
- **Leads created by the API** (`POST /leads`), by an agent or by hand get
  `{}`; attribution comes from intake only. A relay that imports leads from
  elsewhere posts to intake like any form.
- **Existing leads** are backfilled once by the migration from the UTM and
  click id keys already in their `fields`, under the same caps. Referrer and
  landing page were never captured, so they stay empty.

### Where it shows

- **Lead reads** (REST, SDK, MCP), the change feed and webhook payloads
  carry `attribution` beside `fields`, because they all use the one lead read
  shape. The lead list gains three filters, `utmSource`, `utmMedium` and
  `utmCampaign`, each an exact match ignoring case, so `Facebook` and
  `facebook` group together. Values are stored as sent; only matching
  ignores case.
- **Search** does not index `attribution`: the same values are already in
  `fields`, which is indexed.
- **The PWA** shows it on the lead page and offers source and campaign
  filters in the lead list (ROADMAP 10.3).

### The website snippet

Philo cannot see the landing page, so it gives the operator a short,
dependency-free script to paste on their site, shown beside each funnel's
sample form and in the docs. Philo does not host it: the operator's page
carries the code itself, so Philo is never a third-party script on their
site.

- On any page load whose URL has a UTM tag or a click id, or whose referrer
  is another site, and when nothing is stored yet for this browser tab, it
  stores the tags, the click ids, the landing path (no query) and the
  referrer's host (only when the referrer is another site) in
  `sessionStorage`. The first such page wins, so a visitor who clicks an ad
  and then browses three pages still submits the ad's tags, and one who
  arrives from a job board with no tags still records the board's host.
- On every page, it fills hidden inputs with those values in each form that
  posts to a Philo intake URL, adding the inputs if the form has none.
- It sets no cookies, keeps nothing past the tab, and sends nothing on its
  own: the values travel only with the visitor's own form submission.
- Whether it may run before the visitor's consent is the operator's call
  under their own law, the same as Meta's pixel; the docs say so, and the
  script does nothing more than the operator's own form could.

### Conversion tracking (amends ADR-0015)

ADR-0015 lets the core read platform ids only from the intake keys a
connection names. This adds one more source: the click ids in
`attribution`. Each adapter declares which attribution click ids it takes
and what it makes of them; an id from the named intake keys wins when both
exist.

- **Meta** takes `fbclid` and builds `fbc` from it as Meta defines it,
  `fb.1.<time in ms>.<fbclid>`, with the time the lead was filed, which is
  when Philo first saw the click id. It is used only when the connection got
  no valid `fbc` from its intake keys, and only when the result passes the
  same `fbc` shape check as one read from intake.
- A derived `fbc` counts as an id Meta issued for `requirePlatformId`, which
  is the point: the lead did come from a Meta ad.
- Nothing else in `attribution` is read by the conversion core or sent to a
  platform. UTM tags, the referrer and the landing path never leave the box
  this way. Google's adapter (ROADMAP 2.4) will take `gclid`, `gbraid` and
  `wbraid` the same way, within ADR-0015's bounds.

### Personal data and erasure

On its own, attribution is not personal data in most cases. Click ids are
identifiers the platform can link to its user, so they get the same
treatment as the ids ADR-0015 already reads: stored on the lead, sent only
to their own platform, only through a connection an admin turned on. The
record lives in the lead row, so deleting a lead erases it with everything
else (DESIGN.md, Erasure). Nothing about it is kept outside the lead.

## Consequences

- Every funnel gets source and campaign data without setup, and phase 7's
  reports can group leads across funnels by it.
- A Facebook ad click becomes a matchable `fbc` without Meta's pixel on the
  site, so more website leads can be reported to Meta.
- Two copies of the UTM values exist per lead, one raw and one cleaned. A
  value that failed the caps is still visible in `fields`.
- Attribution is only as good as the website's capture. A site that posts
  through a server, strips query strings, or does not install the snippet
  gives Philo nothing, and Philo cannot fix that from its side.
- First touch is per browser tab and per visit. A visitor who comes back a
  week later from a search result is attributed to that search. Revisit
  with a longer-lived store, or first and last touch, if an operator needs
  it; either is a change to the snippet and one more key, not a redesign.
- Not built: Philo-hosted tracking, page views, cookies, multi-touch
  journeys, cost data from ad platforms, and editing attribution after
  intake.
