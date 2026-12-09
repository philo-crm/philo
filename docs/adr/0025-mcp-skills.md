# 0025 — Skills served by the MCP server, and the MCP SDK's v2 line

- **Status:** Accepted
- **Date:** 2026-12-09

## Context

The MCP server (`apps/mcp`, DESIGN.md "MCP surface") gives an agent about
seventy tools and one block of server instructions. Each tool's description
says what that tool does; nothing says how the tools combine into the work an
operator actually does: a daily follow-up round that keeps `lastContactAt`
and `nextStep` honest, a screening pass that puts answers in typed fields and
judgements in the checklist, a stage email sent only after a preview, a stage
rule enabled only after its preview has been shown. Agents rediscover these
sequences, or miss the step that protects a live lead.

MCP now has an official extension for this: Skills
(`io.modelcontextprotocol/skills`, SEP-2640, Final). A skill is an Agent
Skills folder (a `SKILL.md` with `name` and `description` frontmatter, plus
supporting files) that a server lists with `skills/list` and `skills/get` and
serves through `resources/read`. The host decides when a skill is loaded: the
model picks one by its description, or the user does. Hosts verify every file
against the manifest's SHA-256 digest and size. Claude, Claude Code and VS Code
have it in beta. The extension is specified against protocol revision
2026-07-28.

`apps/mcp` is on `@modelcontextprotocol/sdk` 1.x, which speaks only the
2025-era revisions and has no skills support. The TypeScript SDK's stable line
is now v2 (`@modelcontextprotocol/server` and `/client`), which serves
2026-07-28 and still answers 2025-11-25 clients, and ships the extension
(`@modelcontextprotocol/server/ext/skills`).

## Options considered

### Option A — longer tool descriptions and instructions

- No new dependency; every client sees it.
- Every token of it is in the model's context on every connection, whether
  the task needs it or not. The instructions are already long.
- Cross-tool sequences have no natural home in any one tool's description.

### Option B — skills on SDK v1, by hand

- Register `skills/list`, `skills/get` and a resource template as custom
  handlers, and compute digests ourselves.
- v1 cannot serve the revision the extension is specified against, so this is
  a reimplementation of the SDK's extension, on a line the SDK has moved off.

### Option C — move `apps/mcp` to SDK v2 and serve skills with its extension

- The SDK builds the manifest from the bytes it serves, checks the folder
  against the Agent Skills rules, and handles both revisions.
- A dependency change in the agent surface: transport, handler context and
  schema handling move to v2.

### Option D — skills as tools (`list_skills`, `read_skill`)

- Works on every client today.
- Puts text in tool results the host cannot verify or ask approval for, and
  adds two tools to every list. Hosts that matter already have the extension.

## Decision

**Option C.**

- **SDK.** `apps/mcp` moves to `@modelcontextprotocol/server` v2 (and
  `@modelcontextprotocol/client` for its tests). `packages/server` keeps v1 for
  the OAuth primitives of ADR-0005; the two never share objects.
- **Both revisions, one factory.** A request carrying the 2026-07-28 envelope
  goes to the SDK's `createMcpHandler`; anything else is served as before, a
  stateless transport with JSON responses. The routing is the SDK's own
  `isLegacyRequest`. Both legs build the server from the same factory, so the
  tools, the role filter (ADR-0012) and the skills cannot differ between them.
  Authentication, the body limits and the upload slots in front stay as they
  were: the body is read and bounded before either leg sees it.
- **Where skills live.** `apps/mcp/skills/<name>/SKILL.md`, plus supporting
  files under `references/`, read once per process and served as
  `skill://philo/<name>/...`. Hand-written markdown in the repository, so a
  change is a reviewed PR, and the container image copies the folder beside
  `dist`. No skill is generated, and none holds a business's data or settings:
  they describe Philo, not an instance.
- **What a skill is for.** A workflow that spans tools and has a step that
  protects a lead or outgoing mail. Not a restatement of one tool's
  description, and never the place a rule is enforced: the API still decides.
  The first set: `find-leads`, `follow-up`, `screen-lead`, `email-leads`, and
  `set-up-funnel` for admins.
- **Roles.** Every caller gets the same skills. A skill about admin work starts
  its description with "For Philo admins." and says the tools are missing for
  a user; the tools themselves stay hidden from a user's list and refused by
  the API. Filtering skills by role would add a per-role catalog to guard
  something that is not secret.
- **Caching.** Skills carry a one-hour `public` cache hint: the same bytes for
  every caller and in the public repository. A new image is what changes them.
- **Discovery without the extension.** The server instructions name each
  skill's URI, which the extension allows, so a host that reads resources but
  does not list skills can still fetch one.
- **Failure.** Skills that will not load are logged and left out; the tools
  are served regardless. The test suite loads the folder strictly, checks every
  tool a skill names exists, and that the instructions list every skill.
- **Guardrails carry over.** Skills repeat the scope guardrail where they
  touch it: the checklist is a working aid, not a compliance form, and Philo
  runs no background checks; sensitive lead data is repeated only as far as
  the user needs.

## Consequences

- An agent on a host with the extension gets the workflow when the task
  needs it, at no context cost otherwise.
- A tool change can leave a skill stale. The name check catches a removed or
  renamed tool; a changed behaviour still needs the skill updated in the same
  PR, as the SDK is for an API change.
- `apps/mcp` follows the v2 SDK. Its 2026-07-28 leg is new surface (server
  discovery, per-request envelopes, `subscriptions/listen` streams, which
  carry nothing here because nothing publishes changes).
- Revisit if hosts drop the extension, if skills need to differ per instance
  (a business's own playbook would need an ADR on where it is stored and who
  edits it), or if a client without the extension needs them as tools.
