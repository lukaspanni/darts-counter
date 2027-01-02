# Priority 3 implementation plan

**Scope:** Decide and plan the next online-play direction; configurable bot;
additional rules/sets; optional synchronization; German language; privacy and
analytics review.

**Status:** Planning only. This document and `priority-2.md` are documentation
for one reviewable draft PR; neither authorizes or contains feature
implementation. Resolve the product and privacy decisions below before
committing to a build scope.

## Objectives

1. Make an explicit product choice between read-only spectator streaming and
   interactive online head-to-head play; do not mistake the current stream
   transport for a multiplayer game authority.
2. Define a modest, testable first bot experience that uses the existing
   scoring rules.
3. Select the extra match rules and sets formats to support, with persisted
   settings that remain compatible with older matches.
4. Decide whether optional synchronization means same-browser-tab
   coordination or authenticated multi-device cloud sync. Priority 1 already
   covers manual export/import as a backup; no continuous sync mode is assumed.
5. Add German user-facing language without mixing locale-specific strings and
   date/number formats through the UI.
6. Review data flows, analytics, security, retention, and any applicable
   privacy/legal obligations before collecting or synchronizing more data.

## Current app: present vs. missing

| Area                    | Present in the repository                                                                                                                                                                                                                                                     | Missing or limited                                                                                                                                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Streaming / online play | `LiveStreamManager`, frontend/shared Zod event schemas, a Cloudflare Worker and Game Durable Object support one host and read-only viewers. The host owns scoring state; viewers receive snapshots and events.                                                                | A viewer cannot make an authenticated throw. The Durable Object rejects viewer events (“Only hosts can send events”); there is no server-authoritative head-to-head turn model, player identity/authentication, or conflict/replay protocol.                            |
| Scoring rules           | X01 has 301/501, single/double out, best-of/first-to legs. `GameSettings` is a discriminated union and `x01-match-engine.ts` owns throw validation.                                                                                                                           | No sets-based match format or selected extra in-match rules are evident. Practice Cricket is a separate local mode, not a configurable X01 match rule.                                                                                                                  |
| Bot                     | Scoring transitions are available through the local game store/engine.                                                                                                                                                                                                        | No computer-controlled player or difficulty/behavior settings are present.                                                                                                                                                                                              |
| Sync                    | Match, practice, pending-game, and UI settings use browser local storage; live-stream metadata is stored by a Durable Object for streaming.                                                                                                                                   | No account-based history/profile synchronization or conflict-resolution behavior is present. Viewer snapshot sync is not user data synchronization.                                                                                                                     |
| German                  | The app has literal English UI copy and uses `date-fns` formatting in places.                                                                                                                                                                                                 | No localization framework, locale catalog, language preference, or German strings/formatting are evident.                                                                                                                                                               |
| Privacy and analytics   | The frontend initializes PostHog when configured, and several events capture match/throw activity. For example, `dart_thrown` and `match_won` include player names; feature flags are also read. Stream Worker logs include game/session identifiers and connection metadata. | No end-to-end data inventory, consent/opt-out policy, retention/deletion policy, or documented review of names and detailed scoring in analytics is evident from the inspected code. This is an evidence gap, not a claim that a particular law is or is not satisfied. |

## Proposed architecture and scope choices

### 1. Online mode: decision gate, not an assumed extension

Current streaming is **spectator-only**: the browser host applies throws in the
local store and publishes updates; viewers subscribe without control. Keep
that model if the product choice is “watch remotely.” It needs stream
reliability, access/retention, and privacy hardening, but does not need a
remote turn-authority rewrite.

If the product choice is **remote head-to-head**, treat it as a separate
architecture track:

- Add an explicit match role and capability model: host/player A, invited
  player B, and read-only spectator. A spectator URL/token must never grant
  throw permission. Do not reuse the current `hostSecret` as player
  authentication without a security design.
- Move match authority to a server-side match session (initially evaluate
  whether the existing Durable Object is suitable). The server validates
  turn order, rules, throw inputs, idempotency/sequence numbers, and match
  transitions; clients render server-confirmed snapshots. Define reconnect,
  host departure, rematch, abandonment and late-join behavior before exposing
  the mode.
- Version client/server event and snapshot contracts in
  `packages/shared/src/live-stream-types.ts` and worker validators. Add
  authorization, rate limits, abuse handling, secret redaction, and security
  review. The current client-supplied `gameUpdate` must not become an
  authoritative remote score source.
- Use text/scoreboard state only. **Video streaming is explicitly out of
  scope**; do not imply that “online” includes camera/audio.

The recommended first release is to retain spectator-only streaming and
separately prototype server-authoritative head-to-head behind a decision and
threat-model gate. This keeps the smaller streaming product from being coupled
to an unreviewed multiplayer rewrite.

### 2. Configurable bot

- Add a bot strategy module that consumes a read-only game snapshot and
  returns a legal throw choice or a bounded visit plan; apply the chosen
  result through the same validated scoring/turn transitions as a human.
- Use deterministic injected randomness/seed so behavior can be replayed in
  tests. Make difficulty a small named configuration rather than scattered
  constants. Bot turns must be visibly identified and must not bypass bust,
  checkout, undo, match-history, or accessibility behavior.
- First define whether “difficulty” means target selection only, checkout
  choices, or a statistically calibrated average. Do not promise a skill
  level until measured against fixtures or simulations. Bot mode can be local
  even if online head-to-head is deferred.

### 3. Rules and sets

- Extend the current `GameSettings` discriminated schema and engine in
  `packages/frontend/src/lib/schemas.ts`,
  `packages/frontend/src/lib/core/x01-match-engine.ts`, and
  `store-match-lifecycle.ts`; share only wire-safe rule types in
  `packages/shared`.
- Proposed bounded option: add a sets format where each set contains a
  configured number of X01 legs, while leaving the existing best-of/first-to
  leg format unchanged. Only add additional X01 options (for example
  double-in or master-out) if the owner selects them. Do not silently equate
  practice Cricket with a new match ruleset.
- Define exact rules, first-throw behavior per leg/set, tie/decider handling,
  and result/stat semantics before changing the engine. Keep rule validation
  in pure domain functions; UI controls must not encode the rules themselves.

### 4. Optional synchronization

- Clarify the feature first: browser-tab sync and authenticated multi-device
  cloud sync have different privacy, storage, availability, account, and
  operational costs. Build on the Priority 1 manual backup rather than
  duplicating it or calling it automatic synchronization.
- Keep local-first storage as the offline source of truth. If manual
  export/import is selected, validate a versioned, user-readable export and
  preview merges before writing. If cloud sync is selected, isolate a
  repository/API boundary from UI hooks; do not couple React components to a
  provider or add an external service before spend, retention, and security
  approval.
- Use stable profile IDs (from Priority 2) for references; merge by ID, never
  display name. Define conflict policy, duplicate imports, deletes/tombstones,
  offline edits, account recovery, export, and deletion. Never overwrite a
  valid local history on a partial sync failure.

### 5. German language

- Centralize user-facing strings in typed locale catalogs and route date,
  number, duration, plural, and accessibility text through locale-aware
  helpers. Preserve English as a supported locale and select a default based
  on an explicit product decision; persist the user's override locally.
- Cover app setup, scoring, practice, statistics/history, dialogs, error and
  connection states, share output, and stream viewer. Avoid translating domain
  identifiers or stored enum values; those remain stable machine values.
- No localization dependency is currently evident. Prefer a minimal
  catalog/formatter that fits the app unless an existing maintained option
  passes a release/adoption check and is approved.

## Dependencies

- Priority 2 stable profile IDs and 1–6-player support are prerequisites for
  profile-aware online invitations, bot-vs-human roster handling, and
  profile-level synced history. If Priority 2 is not available, keep Priority
  3 features guest-compatible and avoid inventing a second identity scheme.
- The remote-play choice gates server authority, auth, event protocol, and
  much of the testing/security effort. Spectator-only streaming can proceed
  independently.
- Rule and set definitions precede schema, engine, migration, UI, and
  statistics work. Do not persist an incomplete or provisional rule model.
- A sync provider, account model, retention policy, privacy review, and
  operational budget must be approved before implementation of cloud sync.
- German translation requires a confirmed product language/default and
  reviewable source text. Decide whether translation review is in-house or
  external before calling it complete.
- A privacy/data-flow review precedes new analytics fields, identity
  collection, or online data retention. A qualified reviewer must determine
  whether jurisdiction-specific legal review is needed; this plan makes no
  legal conclusion.

## Data compatibility and migration

- Keep current `game-history-v2`, `practice-history-v1`, and pending game keys
  readable. Add optional fields for new profile/rule metadata first; old
  records lacking those fields remain valid and are labeled as legacy/default
  rule formats.
- Persist machine-readable rule IDs and explicit settings, not translated
  labels. Existing games continue to display their original `gameMode`,
  settings, dates, and names. New settings need stable defaults only where
  equivalence to the old format is exact; never infer an old set format.
- If settings or live-stream events require a breaking shape, introduce a
  schema/protocol version and a tested conversion path. Validate before
  replacing stored data; preserve original data until a new representation is
  successfully written. For online clients of different versions, define
  reject/upgrade behavior rather than silently accepting incompatible
  scoring.
- Keep locale choice separate from historical data. Changing the UI language
  must not rewrite names or stored rule identifiers.
- For export/sync, include format version, stable IDs, timestamps, and
  integrity validation; never include analytics identifiers or stream
  credentials in a user-data export. Define import preview and rollback.
- Data retention and deletion for server-side online matches, operational
  logs, analytics events, and backups must be defined by the owner/operator
  with appropriate review before enabling those flows.

## Test plan

- **Online authorization and state:** test that current spectator connections
  remain read-only; if remote play is approved, test unauthorized viewer
  throws, invalid/out-of-turn moves, duplicate sequence IDs, stale clients,
  reconnect snapshots, host disconnect, player invite/token expiry, and
  spectator isolation at Worker and Durable Object boundaries.
- **Rules/sets:** table-driven engine tests for each approved rule and edge
  case; first throw, bust, checkout, leg/set transition, decider, undo, pending
  restore, and history/stat totals. Preserve golden fixtures for current
  301/501 single/double-out best-of/first-to behavior.
- **Bot:** deterministic seeded fixtures for legal throws, turn advancement,
  no invalid checkout/bust bypass, and reproducible difficulty behavior.
  Simulate enough games to report measured distribution before naming skill
  levels.
- **Sync:** old/new export fixtures, invalid and oversized import, duplicate
  profile IDs, same-name different IDs, offline edits, conflict resolution,
  deletion propagation, interrupted writes, retry/idempotency, export and
  deletion flows. No sync-specific telemetry unless separately approved.
- **German:** locale catalog completeness, no missing-key fallback in core
  screens, plural/date/number formatting, language selection persistence,
  keyboard/screen-reader names, and manual review by a German-fluent reviewer.
- **Privacy/analytics:** inventory each outbound field; unit-test redaction or
  suppression of any disallowed property; test analytics disabled/opted-out
  behavior and that local-only profile/history values are not uploaded by
  default. Review Worker/application logs for secrets, names, game IDs,
  session IDs, IP-derived data, and retention.
- **Repository gate after implementation:** `pnpm test`, `pnpm lint`,
  `pnpm typecheck`, and `pnpm build`; add staging/security/accessibility
  checks for only the approved tracks. No feature tests are required for this
  documentation-only PR.

## Acceptance criteria

1. A recorded decision states whether Priority 3 offers spectator-only
   streaming, remote head-to-head, or both as separate modes. If remote play
   is selected, a server-authoritative design and threat model are approved
   before implementation; spectators cannot issue player actions. No video
   feature or promise is included.
2. The bot has a defined, tested behavior and difficulty contract, seeded
   reproducibility, and uses the same validated game rules as human play.
3. Every added rule/set has an approved written rule definition, migration
   behavior, engine coverage, and accurate history/stat representation;
   existing X01 fixtures continue to pass.
4. “Sync” has a chosen boundary and data owner. If enabled, local offline use,
   versioned import/export, identity-based merge, failure recovery, conflict
   behavior, account/data deletion, and retention are specified and tested.
5. English and German cover the approved app surfaces, with locale-aware
   formatting and no translated machine identifiers; German copy has been
   reviewed by a German-fluent person.
6. A written data-flow/privacy review exists before analytics or sync
   expansion. Approved analytics fields, opt-out/consent behavior where
   required by the owner's review, retention, deletion, and public disclosures
   are documented. No compliance status is asserted by this plan.

## Risks and mitigations

| Risk                                                                                                                    | Mitigation                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Treating spectator streaming as multiplayer leaves the local browser in control and permits inconsistent remote scores. | Keep the distinction explicit; for head-to-head, use server-authoritative validation, role-based capabilities, idempotency, and a security review.                      |
| Remote play expands authentication, abuse, reconnect, retention, and service-operating scope well beyond a UI feature.  | Make it a decision-gated workstream; do not bundle it with German translation or a bot as though risk were equivalent.                                                  |
| New rule variants alter scoring and persisted result meaning.                                                           | Select rules up front, use additive/versioned contracts, and keep golden regression fixtures.                                                                           |
| Sync can expose personal data or lose/conflict local records; external services may add cost.                           | Require owner approval for provider/spend, data flow, retention, export/deletion, and conflict policy; preserve local data on failure.                                  |
| Telemetry already includes some player names and detailed throw data.                                                   | Inventory existing as well as proposed events; minimize/redact before expanding capture; obtain privacy/legal review rather than assuming current or future compliance. |
| Translation strings can drift or localized labels can leak into storage/protocols.                                      | Centralize catalogs; store stable enum IDs; test completeness and locale changes.                                                                                       |
| Bot difficulty labels may be misleading.                                                                                | Specify behavior, use seeded simulations, and publish only measured descriptions.                                                                                       |

## Phased milestones

1. **Product and review gate:** decide online mode, bot difficulty contract,
   exact rules/sets, sync meaning/provider boundary, German default, analytics
   policy, and privacy/legal reviewers. Produce remote-play threat model only
   if interactive play is chosen.
2. **Foundation:** settle stable profile/history and versioned settings/event
   contracts; create legacy fixtures and domain tests. Keep spectator streams
   read-only unless the server-authority work is approved.
3. **Independent local features:** implement the selected bot and rule/set
   options as isolated domain/UI slices; add German catalog and locale-aware
   formatting; keep each behind its own acceptance and regression gate.
4. **Chosen data-sharing track:** if manual export/import or cloud sync is
   approved, implement that exact scope with conflict, offline, deletion, and
   privacy tests. Otherwise explicitly defer sync.
5. **Online track (conditional):** if head-to-head is approved, build and
   security-test server authority, authentication/invitations, reconnect,
   spectator permissions, rate limits, operations, retention, and abuse
   handling before public enablement. If not approved, harden/document
   spectator-only behavior and stop short of remote controls.
6. **Release review:** run repository gates, privacy/security review,
   accessibility and German review, staging tests, and verify no video-stream
   claims or unapproved telemetry remain.

## Decisions and privacy/legal questions for the product owner

- **Online direction:** Is the required outcome read-only spectator streaming,
  interactive remote head-to-head, or two separately named modes? What
  invitation/authentication and player-disconnect behavior is acceptable?
- **Bot:** Which modes can include a bot? What should the selectable levels
  mean (target preference, measured scoring distribution, or something else)?
  Is seeded predictable play acceptable for training?
- **Rules/sets:** Which exact rules should ship first? Confirm set format,
  legs per set, starting-player/throw order, deciding set/leg rules, and any
  in/out variants. Do not treat examples in this plan as approved rules.
- **Sync:** Does “optional sync” mean local browser tabs, manual export/import,
  or multi-device cloud sync? If cloud: approve account model, service and
  hosting budget, data location, retention, support owner, conflict behavior,
  export/deletion, and recovery expectations.
- **Language:** Should German be an optional user-selected language or the
  default for some locale? Which screens and share images are in scope, and
  who reviews the translation?
- **Analytics/privacy:** Should PostHog remain enabled? May it receive player
  names, per-dart scores, match outcomes, profile IDs, or stream IDs? Should
  those events be removed, aggregated, sampled, or gated behind consent/opt
  out? Who approves the event inventory, retention, public notice, data
  subject workflows, and any jurisdiction-specific legal review? These are
  open questions, not claims that any current setup is lawful or unlawful.
- **Online retention and operations:** How long should server match state and
  logs remain, who can remove them, and who handles abuse/incident reports?
  Current documentation mentions 24-hour stream retention, but actual
  deployed expiry behavior must be verified before adopting that as a
  retention commitment.
