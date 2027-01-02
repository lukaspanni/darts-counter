# Priority 2 implementation plan

**Scope:** Local player profiles and quick rematch; 3–6-player matches; useful
training history and progress; live-stream resilience; mobile usability and
accessibility.

**Status:** Planning only. This document and `priority-3.md` are documentation
for one reviewable draft PR; neither authorizes or contains feature
implementation.

## Objectives

1. Let people save and reselect named player profiles on the current device,
   then start a rematch without re-entering the match configuration.
2. Support 3–6 local players through setup, scoring, resume, match history,
   statistics, and spectator snapshots.
3. Make the existing practice modes' saved results useful for seeing a
   player's activity and mode-specific progress over time.
4. Make existing spectator streams recover cleanly from interruptions and
   prove the behavior with repeatable reconnect and sustained-session tests.
5. Make setup, scoring, history, and stream states practical on small touch
   screens and usable with keyboard and assistive technology.

## Current app: present vs. missing

| Area                 | Present in the repository                                                                                                                                                                                      | Missing or limited                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Persistence          | `useGameHistory` stores completed matches under `game-history-v2`; `practice-store.ts` stores `PracticeSession[]` under `practice-history-v1`; pending X01 games use `pending-game-v1`. All are browser-local. | No saved/reusable player profiles or cross-device persistence. Current match player IDs are numeric and recreated per match.                                                                                                                                                                                                                                         |
| Match setup and play | X01 setup supports solo or two players, 301/501, single/double out, and best-of/first-to leg formats. The store tracks legs, visits, and pending-game restoration.                                             | `game-setup.tsx`, `store.ts`, `player-init.ts`, and `restorePendingGame` cap players at two. `rotateActivePlayer` chooses the first player other than the current one; it is not an N-player turn cycle.                                                                                                                                                             |
| Rematch              | `GameOver` offers “start new game,” which resets to setup.                                                                                                                                                     | No one-action rematch preserving the last match's roster and settings.                                                                                                                                                                                                                                                                                               |
| Progress             | Match statistics include averages, checkout and leg rates, and a running three-dart-average chart. Practice sessions record duration, darts, mode, and a mode-specific result.                                 | Practice history is not presented as a progress view. Player aggregation is by name; practice history has a free-text `playerName`, not a stable profile identity.                                                                                                                                                                                                   |
| Live stream          | Optional spectator stream uses a Worker/Durable Objects, WebSockets, heartbeats (40 seconds), reconnect attempts, latest-state sync for viewers, and manual retry. Worker and manager tests already exist.     | Viewers cannot control a match. Reconnect is bounded (five automatic attempts before manual recovery); no sustained-session/soak coverage is evident. `packages/frontend/docs/live-stream.md` describes 24-hour retention, but the inspected `Game` Durable Object code has no explicit game-state expiry; verify deployed lifecycle before documenting a guarantee. |
| UI and accessibility | Responsive Tailwind layouts, labels on some inputs, focus styles on some controls, and a mobile-collapsible score keypad.                                                                                      | No end-to-end small-screen/accessibility audit is evident. Several setup/practice choices are clickable cards or buttons without a complete shared keyboard/announcement convention.                                                                                                                                                                                 |

## Proposed implementation and architecture

### 1. Local profiles and rematch

- Add a validated `PlayerProfile` domain model, initially `{ id: UUID,
displayName, createdAt, updatedAt }`, stored under a new versioned local key
  such as `player-profiles-v1`. Keep it separate from the Zustand match store:
  the store remains the source of truth for the active match, and a small
  profile hook/service owns profile CRUD and storage.
- Keep numeric `Player.id` as a match-local turn identifier. Add an optional
  stable `profileId` to the active player and completed-history player record;
  do not use display names as identity. Use profile selection in setup and
  practice setup, with an explicit “guest / one-off name” path if approved.
- Add a “Rematch” action to the result screen. It should prefill the previous
  ordered roster and settings, initialize fresh scores/legs/visit history and
  a new match ID, and return to the existing first-throw selection for
  multiplayer. It must not silently resume the finished match or reuse its
  stream URL/credentials.
- Keep profile deletion non-destructive by default: archive/hide the profile
  while preserving history, or require a separate, explicit history-removal
  action. Surface local-storage write failures instead of showing a profile as
  saved when it was not.

### 2. Three to six players

- Replace the two hard-coded name inputs with an ordered roster editor (1–6),
  supporting add/remove, duplicate-name warning, profile selection, and a
  clear solo option. The exact setup interaction should remain usable on a
  narrow portrait screen.
- Remove the two-player clamps in `player-init.ts`, `store.ts`, and pending
  restore only after shared validation enforces 1–6. Update the turn helper to
  find the current player's position in the ordered array and wrap to the next
  player; retain the single-player behavior.
- Audit the full path, not just setup: active-player selection, scoring,
  undo, leg reset, pending snapshots, match history and stats, share card,
  live-stream metadata/viewer, layout, and telemetry `player_count`.
  Recalculate all derived totals from the same roster and keep stable profile
  IDs separate from match-local numeric IDs.
- Keep match rules unchanged in this work: 3–6 people play the currently
  supported X01 legs format. New rules/sets belong to Priority 3.

### 3. Training history and progress

- Keep the existing practice modes and local storage. Associate a session with
  optional `profileId`; preserve `playerName` for display and old records.
- Add typed, mode-specific result parsing/selectors in a pure domain module,
  reusing recorded fields rather than changing throw rules. Provide a
  compact practice-history view with date, mode, duration and result, plus
  per-profile/per-mode trends such as sessions and time practiced, around-the-
  clock darts to target, checkout attempts/success rate, and Cricket result.
  Show “not enough data” rather than implying a trend from one observation.
- Keep existing match progression as-is unless stable profile IDs are needed
  to disambiguate same-name players; then scope it by `profileId`, with a
  separately labeled legacy-name view for unlinked records.

### 4. Stream resilience and inclusive mobile UI

- Exercise the existing `LiveStreamManager`, `useLiveStream`, host hook, Worker,
  and Durable Object rather than replacing the transport. Test the important
  contract: reconnect obtains/sends a fresh authoritative `gameUpdate` or
  viewer `sync`, does not double-apply old incremental events, and manual retry
  remains possible after the automatic retry budget is reached.
- Add deterministic fake-timer tests for prolonged idle heartbeat, dropped
  host/viewer sockets, repeated network flaps, browser sleep/wake, stale
  callbacks, exhausted retry budget, and cleanup. Add an opt-in staging soak
  run with recorded start/end, reconnect count, and final snapshot comparison;
  do not make CI wait for a multi-hour test.
- Audit touch layout and control semantics on setup, practice, scoring, stats,
  and stream status. Ensure all actions are keyboard reachable, focus-visible,
  have accessible names and selected/expanded state, and announce turn,
  connection, error, and match-result changes without noisy per-dart
  announcements. Do not convey turn or status by color alone.
- Test a 320 CSS-pixel viewport, portrait and landscape, touch-only and
  keyboard-only use, zoom/reflow, and a screen-reader pass. Adopt WCAG 2.2 AA
  as the proposed audit target, subject to the product owner's confirmation;
  this plan is not a legal-compliance claim.

## Dependencies and sequencing

- Stable profile identity and a backwards-compatible history shape should land
  before linking new match/practice results or calculating profile-specific
  trends.
- The 3–6-player domain/store work precedes the setup and history UI; all
  consumers of player arrays must be audited before enabling the roster
  control.
- Stream resilience is independent of profile persistence but depends on a
  clear test/staging endpoint and a decision about the target soak duration.
- Mobile/accessibility review can run alongside UI work, but acceptance must
  cover the final multi-player setup and result flows, not only existing
  screens.
- Do not add a dependency solely for this work without first checking
  maintenance, release activity, and adoption. No new service or account
  system is required by this plan.

## Data compatibility and migration

- Continue reading existing `game-history-v2`, `practice-history-v1`, and
  `pending-game-v1`. Make `profileId` optional in schemas so existing records
  still validate. Preserve existing numeric IDs, names, scores, dates, visit
  details, and unknown historical content where possible.
- Add the profile store under a new versioned key. Do not rewrite match or
  practice history merely to create profiles. New sessions/matches include a
  profile ID only when the player explicitly selected a saved profile.
- Do not automatically merge historical records to a profile based on a
  matching name: names can collide or change. Retain unlinked records and
  offer an explicit, reversible “link history” operation only if the owner
  approves its UX. The default recommendation is profile-only aggregation for
  linked records plus a clearly labeled legacy-name aggregate.
- Existing `useStoredHistory` resets and overwrites a whole key when schema
  validation fails. Before expanding persisted records, add regression
  fixtures for the current formats and ensure any future migration is
  copy-validate-write: retain the original until the converted value validates
  and is saved. Never turn a failed parse into silent history deletion.
- Pending games remain resumable with older snapshots. If a future snapshot
  requires new fields, use optional/defaulted fields or an explicit versioned
  conversion; test both old one/two-player fixtures and new 1–6-player
  snapshots.

## Test plan

- **Domain/store:** profile validation and storage failures; stable profile ID
  propagation; ordered 1-, 2-, 3-, and 6-player turn rotation and wraparound;
  rejects 0 and 7; scoring, undo, leg reset, match winner and leg counts;
  pending restore for existing and expanded snapshots.
- **History/stats:** load current storage fixtures unchanged; save/remove
  profiles and history; old entries without `profileId`; same display name
  with different profile IDs; practice result parsing and each mode's
  aggregates; empty/single-session trend states; no accidental duplicate
  match/session on remount.
- **UI:** add/remove/reorder/select up to six players, validation and
  duplicate-name warning, rematch's fresh state and retained settings,
  small-screen layout, keyboard flow and accessible names/state.
- **Streaming:** extend existing `live-stream-manager.test.ts`,
  `live-stream-viewer-session.test.ts`, and Worker tests; verify heartbeat and
  reconnection with fake timers; after reconnect compare viewer snapshot to
  host state and ensure stale score events are not replayed. Run one manual or
  scripted staging soak at the owner-approved duration.
- **Repository gate after implementation:** `pnpm test`, `pnpm lint`,
  `pnpm typecheck`, and `pnpm build`, plus the documented mobile/accessibility
  checklist. This documentation-only change does not require those feature
  gates to run.

## Acceptance criteria

1. A user can create, rename, archive, and select local profiles; a refresh
   retains successful writes; guest play remains possible; no account or
   cloud storage is introduced.
2. One through six players can finish a match; turns visit every player once
   in the configured order, including wraparound; 0 and 7 are rejected.
   Pending games can resume without losing player order or identity.
3. A completed match can be rematched with the same roster/settings and fresh
   state/new match ID; multiplayer still offers first-throw selection.
4. Existing match and practice records remain readable and are not silently
   erased or assigned to an ambiguous profile. New practice results show
   per-mode, per-profile history/progress with explicit empty/low-data states.
5. In tests and the approved staging soak, stream reconnect returns to the
   current authoritative snapshot after interruption, heartbeats do not
   broadcast to viewers, manual retry works, and cleanup leaves no stale
   connection callbacks.
6. The listed core flows work without horizontal scrolling at 320 CSS pixels,
   with keyboard-only navigation, and in the agreed accessibility audit; any
   remaining issue is documented rather than represented as complete.

## Risks and mitigations

| Risk                                                                                                                  | Mitigation                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Player names are currently used as statistical identity; converting to profile IDs can split or misattribute history. | Keep IDs additive and optional; never auto-merge by name; test same-name profiles and preserve a legacy view.               |
| Player-count changes uncover assumptions outside setup (turn rotation, two-column layouts, stream or share UI).       | Trace and test every player-array consumer; do not expose 3–6 selection until all paths are covered.                        |
| Invalid or quota-limited local storage can lose data or create a false “saved” state.                                 | Keep old keys; validate writes; report failures; avoid destructive migration; test corrupted and unavailable storage.       |
| A stream can recover its socket but display stale state or duplicate incremental events.                              | Treat snapshots as authoritative; test host and viewer recovery separately, including resume and repeated flaps.            |
| “Long duration” and acceptable accessibility conformance are underspecified.                                          | Obtain explicit product decisions below; use fake timers in CI and a bounded staging soak.                                  |
| Multi-player controls crowd mobile screens and increase announcement noise.                                           | Prototype at narrow widths; prioritize reachable actions and concise status announcements; run assistive-technology review. |

## Phased milestones

1. **Decisions and contract:** confirm profile/guest behavior, history-linking
   policy, quick-rematch defaults, accessibility target, and stream soak
   duration. Freeze additive profile/history/snapshot schemas and fixture
   formats.
2. **Profiles and compatible persistence:** implement profile service,
   selection, stable-ID propagation, local-storage failure handling, and
   backwards-compatibility tests.
3. **Multi-player and rematch:** update domain/store and restore paths; add
   ordered 1–6 roster UI and complete-match rematch; expand history, stats,
   share, stream, and responsive layouts.
4. **Practice progress:** associate sessions with profiles and add typed,
   mode-specific history and summary/trend selectors and views.
5. **Resilience, accessibility, release gate:** complete reconnect tests and
   staging soak, mobile/keyboard/screen-reader review, full lint/typecheck/test/
   build gate, and document any verified stream lifetime limit.

## Decisions required from the product owner

- **Profile boundary:** Keep profiles local to this browser/device for this
  priority (recommended), or add profile synchronization? Priority 1 already
  covers a local export/import backup; include profiles in that backup when
  introduced. Should one-off guest names remain available?
- **Legacy match history:** Keep it unlinked by default (recommended), or
  provide a user-confirmed manual link flow? No name-based automatic merge is
  recommended.
- **Rematch defaults:** Keep the prior player order and starting player, or
  rotate the starting player? Keep streaming off by default for rematches
  (recommended) or ask whether to start a new spectator stream?
- **Training display:** Which profile-specific measures are most useful?
  Proposed baseline: session count/time plus mode-native outcomes, not a
  single cross-mode score.
- **Stream soak:** Approve a staging target (proposed: two hours per run) and
  clarify whether multi-day host continuity is a product requirement.
- **Accessibility target:** Confirm WCAG 2.2 AA as the audit target and identify
  any required browser/assistive-technology combinations.
