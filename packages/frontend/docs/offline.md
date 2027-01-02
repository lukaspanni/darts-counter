# Offline play and recovery

## What works offline

- Once the production app shell has been installed and controlled this origin,
  the root scoring screen and its already-loaded Next.js static assets can be
  reopened offline.
- Match state is saved locally as soon as the first dart is entered, then after
  every game-state change. On a later load, choose **Resume** on the setup
  screen. This state remains in this browser profile; it is not synced between
  devices.
- Saved-game changes are serialized across tabs and compare a revision plus an
  epoch before writing or clearing. A stale tab cannot silently overwrite,
  reset, complete, or resurrect a newer saved game.
- If another tab has changed the same match, the stored version remains intact
  and the local version is kept as a separate recovery. Download that recovery
  from the persistent warning before closing the tab.
- Starting fresh requires explicitly discarding the saved game; unreadable data
  remains until explicitly discarded. Browsers without cross-tab Web Locks
  cannot safely save or resume: the app leaves the primary save untouched and
  offers a local recovery download instead.

## Limits

- **First visit requires a connection.** Before the service worker can install,
  this device must load the production root screen online and successfully
  download the app shell and its initial static assets. Browser storage and
  service workers also require a supported browser and a secure context (HTTPS,
  or localhost).
- Offline scope is deliberately narrow: only the public `/` HTML shell,
  same-origin `/_next/static/` assets, and a fixed allowlist of app icons and
  the manifest are cached. Query-string pages (including live-stream viewers),
  Next.js RSC/data requests, API requests, PostHog, and live-stream traffic are
  never cached. Live streaming and updates need a connection. Stats/practice
  routes are not promised offline.
- The shell carries `X-Darts-Offline-Shell: public`; only this explicitly
  marked, cookie-free root document is eligible. Current root rendering uses
  anonymous feature flags; do not add per-user or live match data to this shell
  without revisiting the service-worker policy.
- Local browser storage can be cleared, evicted, unavailable, or full. A
  recovery save is not a backup and cannot guarantee protection from device or
  browser failure.

## Deployments and updates

The browser checks `/sw.js` for updates and installs a new worker only after it
can fetch the current public root shell and its referenced static assets. Until
then the prior worker and static assets remain available. The worker keeps the
previous release's static cache briefly for already-open tabs; bump
`CACHE_VERSION` in `public/sw.js` when changing cache behavior. Users need to
reconnect for a deployment update; offline clients continue with the last
successfully cached shell. A deployment that removes old hashed assets may
still affect an old open tab if it later requests an uncached lazy chunk while
offline.
