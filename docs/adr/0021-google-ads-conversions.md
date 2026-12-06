# 0021 — Google Ads conversions: the Data Manager API, and how Philo gets Google credentials

- **Status:** Accepted
- **Date:** 2026-12-06
- **Amends:** [ADR-0015](0015-conversion-tracking-integrations.md), the
  adapter interface (a platform's phone normalization) and the "OAuth consent
  flow that Philo hosts" bound it left to this ADR

## Context

ADR-0015 built conversion tracking as a core with one adapter per platform,
and shipped Meta. It named Google Ads as the second adapter and said it would
need its own short ADR, because Google's API authenticates with OAuth and a
Google Cloud project rather than a token pasted from a settings page.
ADR-0018 then gave every lead a captured `gclid`, `gbraid` or `wbraid` when
the website hands one over, so Google's click ids are already in the box.

Google's current way in for offline conversions is the
[Data Manager API](https://developers.google.com/data-manager/api/devguides),
which replaces the Google Ads API's `UploadClickConversions` for this use:

- One call, `POST https://datamanager.googleapis.com/v1/events:ingest`, up to
  2,000 events, sent to one or more **destinations**: a Google Ads account
  (`operatingAccount`, account type `GOOGLE_ADS`, the customer ID), an
  optional manager account it is reached through (`loginAccount`), and a
  conversion action by its numeric ID (`productDestinationId`). Each event
  names its destinations by `reference` when a request carries several.
- Events match by `adIdentifiers` (`gclid`, `gbraid`, `wbraid`) and by
  `userData.userIdentifiers` (SHA-256 of the email and phone, hex encoded).
  `transactionId` deduplicates within a conversion action. Per-event or
  per-request `consent` carries `adUserData` and `adPersonalization`
  (`CONSENT_GRANTED` or `CONSENT_DENIED`). `validateOnly: true` checks a
  request without recording anything.
- Fast fail: if any event in a request fails validation, the whole request
  is refused.
- Google's normalization differs from Meta's in two places: a `gmail.com` or
  `googlemail.com` address loses the dots and any `+suffix` in its local
  part, and a phone number is hashed as E.164 **with** the leading `+`.
- No developer token. Authentication is any Google credential except an API
  key, with the scope `https://www.googleapis.com/auth/datamanager`, from a
  Google Cloud project that has the API enabled. The identity must have access
  to the Google Ads account.

That last point is the hard part for a self-hosted, single-tenant product.
There is no Philo-the-company to register one OAuth app that every instance
shares: its client secret cannot live in a public repo, it would need Google's
verification, and every operator's tokens would be minted under a client
someone else controls. So each operator brings their own Google Cloud project
whatever Philo does. The question is which kind of credential they bring.

Google offers two that fit a server:

- **A service account** with a JSON key. Its email is added as a user in the
  Google Ads account (Admin, Access and security), and Philo signs a short JWT
  with its private key and trades it for an access token. Nothing to click
  through, no consent screen, no app verification, no token that expires on
  its own. But Google Workspace organizations created since May 2024 block
  key creation by default (`iam.disableServiceAccountKeyCreation`), and an
  admin has to lift that policy first. A Google account without an
  organization, which is most small businesses' plain Gmail login, has no such
  policy.
- **OAuth for a person.** The operator creates an OAuth client of type "Web
  application" in their project, with Philo's callback as its redirect URI,
  and signs in once with a Google account that has access to the ads account.
  Philo keeps the refresh token. It needs a consent screen with the
  datamanager scope added. If that screen stays in "Testing" for an external
  audience, Google expires the refresh token after 7 days, so the screen must
  be set to "In production", where an unverified app shows a warning page to
  the one admin who signs in. A Workspace organization can make it "Internal"
  instead, with no warning and no expiry.

## Options considered

### Option A — Service account key only

- Pro: no route in Philo that a browser lands on from outside, no state to
  keep between two requests, no refresh token that can be revoked by a
  password change. The smallest build: one more pasted secret, like Meta's.
- Con: shuts out a Workspace organization whose admin won't lift the key
  policy, and a long-lived private key sits in Philo's database (as Meta's
  token already does).

### Option B — Hosted OAuth sign-in only

What ADR-0015 assumed: a "Sign in with Google" button.

- Pro: the familiar flow; no private key at rest, only a refresh token that
  the operator can revoke from their Google account.
- Con: Philo hosts a callback route and short-lived state. Setup is not
  shorter for the operator than a service account (they still create a
  project and a client), and it has a trap: an external consent screen left
  in Testing silently breaks a week later.

### Option C — Both, as two ways to authenticate one adapter

- Pro: each audience gets the path that has no hurdle for it. The adapter's
  sending code is the same; only how it gets an access token differs.
- Con: two credential types to document and test.

## Decision

**Option C, built in two steps:** the adapter with service account keys
first (ROADMAP 2.4), then the hosted sign-in (2.5). The adapter and its
settings screen do not wait for the sign-in, and an operator who can create a
key is never asked to go through a consent screen.

### The adapter (`google`)

- **`config`:** `customerId` (the Google Ads account, 10 digits, dashes
  dropped), optional `loginCustomerId` (a manager account the credentials are
  reached through), `auth` (`service_account` or `oauth`), and for `oauth`
  the `clientId`, which is not a secret. `accountOf` is the customer ID, so
  changing the ads account clears the stored credentials (ADR-0015).
- **`secret`:** for `service_account`, the key file's JSON, of which Philo
  keeps only `client_email` and `private_key` (checked to be a PKCS #8 RSA
  key); for `oauth`, the client secret, and the refresh token and the
  signed-in account's email once the sign-in has run. Write-only as for Meta.
  The connection's public read shows which account is signed in (the service
  account's email, or the Google account's), never the key or token.
- **`stageEvents`:** each listed stage maps to a conversion action ID, the
  `ctId` in the conversion action's URL in Google Ads. There is no default:
  a stage without an ID cannot be listed. The action should be an import
  from clicks ("CRM, files or other data sources"), with enhanced conversions
  for leads on for email- and phone-only matches; the docs say so.
- **Ids:** `gclid`, `gbraid` and `wbraid`, read from the intake keys the
  connection names, else from the lead's `attribution` (ADR-0018). Each must
  be 1 to 500 characters of `[A-Za-z0-9._~-]` (the attribution shape). Any one
  of them counts for `requirePlatformId`.
- **Normalization:** the adapter asks the core for Google's Gmail rule for
  email, and for a `+` in front of the E.164 digits before the phone is hashed.
  ADR-0015 allowed an adapter a stricter email rule; this extends the same
  hook to the phone, still applied by the core, and the adapter still never
  sees the plaintext.
- **Each event:** `eventTimestamp` (RFC 3339), `transactionId` (the core's
  event id), `eventSource: "OTHER"` (a CRM stage, not a web or app event),
  `adIdentifiers` with whichever click ids the lead has, `userData` with the
  email and phone hashes when `sendContact` allows, and
  `destinationReferences` naming its conversion action. When `consentKey` is
  set the core only sends a lead whose answer is true, so the event carries
  `consent: { adUserData: CONSENT_GRANTED }`; otherwise no consent is sent.
  The external id is not sent: Google's events have no field for it.
- **Requests:** one per batch, `encoding: "HEX"`, with one destination per
  conversion action in the batch. Up to 2,000 events. Because one bad event
  refuses the whole request, a batch of more than one that Google refuses as
  invalid (HTTP 400) is resent one event at a time, once, so only the bad
  event is lost; that failure is then permanent. 401 and 403 are permanent
  (credentials or access), 429 and 5xx are retried as ADR-0015 says. Maximum
  age 90 days, Google's longest click-through window.
- **Test** gets an access token and sends one event, with only the hash of a
  fixed `@example.com` address, to each listed conversion action with
  `validateOnly: true`. That proves the credentials, the API being enabled in
  the project, access to the ads account and the conversion action IDs,
  without recording a conversion.
- **Hosts:** `oauth2.googleapis.com` (tokens) and `datamanager.googleapis.com`
  (events), fixed in the code; `accounts.google.com` only as the browser's
  sign-in page. The API version (`v1`) is a constant, like Meta's.

### Access tokens

Either way, Philo trades its credential for an access token at
`https://oauth2.googleapis.com/token` and keeps it in memory, per connection,
until 5 minutes before it expires (an hour). A service account signs an RS256
JWT (`iss` its email, `scope` the datamanager scope, `aud` the token URL,
an hour's life) with `jose`, already a dependency. An OAuth connection uses
its refresh token. An `invalid_grant` answer is a permanent failure, shown on
the connection as "sign in with Google again" or "the key was deleted". The
cache is dropped when the connection's credentials change, and is gone on
restart.

### The hosted sign-in (2.5)

- The admin pastes the OAuth client's ID and secret into the connection, then
  presses "Sign in with Google". The PWA asks
  `POST /funnels/{id}/conversions/{connectionId}/google/authorize` (admin), and
  Philo answers with Google's authorization URL: the datamanager scope plus
  `openid email` (to show who signed in), `access_type=offline`,
  `prompt=consent` (so a refresh token comes back every time), a PKCE S256
  challenge, and a random `state`.
- Philo keeps the state in memory for 10 minutes, single use, with the
  connection, the admin who asked and the PKCE verifier. Nothing about the
  flow is written to the database until it succeeds.
- Google sends the browser to `GET /conversions/google/callback`, Philo's only
  route reached from outside without a Philo credential besides intake. It
  does nothing unless `state` matches a pending sign-in. It then trades the
  code (with the client secret and the verifier), keeps the refresh token and
  the email from the ID token in the connection's `secret`, and redirects to
  the funnel's Ad tracking screen with a result code (`connected` or an
  error), never a token in the URL. The ID token comes straight from Google's
  token endpoint over TLS, so it is read, not verified.
- The redirect URI is `PHILO_PUBLIC_BASE_URL` + `/conversions/google/callback`.
  The settings screen shows it to copy into the client, and says that the
  consent screen must be "In production" (or "Internal") or the sign-in stops
  working after 7 days.
- Signing in again replaces the refresh token. Deleting the connection, or
  changing the ads account or the client ID (which clears the secret), asks
  Google to revoke the old refresh token, best effort.

### What stays as ADR-0015 says

Everything about which leads are sent and what is read: off by default, the
stages an admin lists, platform ids only from named intake keys or captured
attribution, hashes of email and phone only, nothing on the never-sent list,
`requirePlatformId` on by default, the consent key, in-memory delivery with
two retries, and nothing per send on the timeline. No values or currencies:
`conversionValue` stays unsent.

## Consequences

- An operator running Google ads reports qualified or hired leads to Google
  the same way as to Meta, from the same screen.
- Every operator needs a Google Cloud project with the Data Manager API
  enabled. That is Google's requirement, and the docs walk through it for
  both credential types.
- A service account key or a refresh token is stored as-is in the database,
  like Meta's token and the SMTP password. Its backup is as sensitive as the
  database.
- The hosted sign-in adds a route that an unauthenticated browser can reach.
  It only acts on a state Philo issued minutes earlier to an admin, once.
- Google may move the Data Manager API forward or change its enums; sends then
  fail visibly on the connection until a release follows.
- A batch refused for one bad event costs one extra request per event in it.
  Batches are small (5 seconds of one funnel's stage changes), so this is
  cheap, and it keeps one malformed id from losing the rest.
- Not built: uploading conversion values, adjustments or retractions (Google
  has none for this path), Google Ads lead form import (a relay into intake
  does that), and Google Analytics or Display & Video 360 destinations. Each
  would be a new decision.
