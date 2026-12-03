# Changelog

All notable changes to `dsh-memory-manager` are documented in this file.

## 0.2.2 (2026-12-03)

- **Defense-in-depth HTTP & state hardening**: Reject `Origin: null` with `403`, enforce a `64 KB` request body size limit (`413`) across streaming and buffered bodies, validate and cap session/workspace ID lists (`256` max), verify workspace existence when pinning, and write `config.json` / `state.json` atomically via temp-file + `renameSync` with `0o700` directory and `0o600` file permissions.
- **Tracked-agent & timer hygiene**: Only touch live sessions on UI follow / heartbeat, prune stale non-live entries from `trackedAgents` during sweeps, and track `.unref()`ed `workspace/session-archived` eviction timers so `controller.stop()` clears them cleanly.
- **Policy UI bounds & numeric input fix**: Sync `client.js` input bounds (`warmWindowDays` `0.25–365`, `maxLiveSessions` `1–100`, `warnIdleEvictMinutes` `0.5–240`) and initial memory fallback thresholds (`1200 / 1800 MB`) with the backend, ignore empty/null numeric values in `clampNum`, and stop cleared number inputs from snapping to `0` while typing.
- **npm publishing readiness**: Added `prepublishOnly` and `publishConfig` to `package.json`, switched `README.md` preview images to raw GitHub URLs so they render on npmjs.com, and documented reverse-proxy `Host` header preservation.

## 0.2.1 (2026-11-29)

- **Authenticated `/api` routes for Desktop and Web service**: Replaced the unauthenticated `webServer.register('/memory-manager')` prefix route with five exact routes under `/api/memory-manager/*` (`status`, `catalog`, `heartbeat`, `config`, `action`) registered via DSH `ctx.connection.fetch.register()`, inheriting DSH signed session-cookie authentication, `trustedHosts` / `Origin` / `Sec-Fetch-Site` checks, and `owner` principal validation.
- **Strict `POST`-only JSON mutations**: Removed the `GET ?p=...` mutation/heartbeat fallback; `heartbeat`, `config`, and `action` now accept `POST` JSON bodies only and return `405` on disallowed methods or `400` on malformed JSON.
- **Reverse-proxy subpath & transport compatibility**: Switched client requests in `client.js` to document-relative `api/memory-manager/*` paths (preferring `globalThis.__DSH_TRANSPORT__?.fetch` when present) so both Electron Desktop (`dsh-app://app/`) and `dsh --profile web` behind subpath proxies (e.g., `--public-url https://host/ui/`) resolve correctly.
- **Multi-tab / multi-device heartbeat bucketing**: Bucketed client heartbeats by per-tab `clientId` with TTL pruning and `pagehide`/teardown `closing: true` cleanup so concurrent browser tabs or devices merge active-view and pending-interaction locks instead of overwriting each other.
- **Documentation & promotional asset updates**: Clarified Web service vs Desktop installation steps (Desktop plugin UI vs quitting Desktop before `dsh plugin --profile desktop`) across `README.md` and `promo/`.

## 0.2.0 (2026-11-28)

- **Renamed for public DSH Plugin Market release & coexistence**: Renamed package from `@local/dsh-memory-guard` to `dsh-memory-manager`, changed Cordis plugin ID to `memory-manager`, legacy HTTP prefix `/memory-manager` (superseded in `0.2.1` by `/api/memory-manager/*`), CSS classes to `.mm-*`, and data directory to `~/.dsh/memory-manager/` (with automatic read-only fallback from legacy `~/.dsh/memory-guard/` so existing settings and pinned states migrate seamlessly). This eliminates collisions with `dsh-memory-guard` (log-vacuum & tool-arg guard).
- **Removed silent host override**: Removed the bundled `session-query-sqlite` override from `cordis.patch.yml` so installing this plugin never silently disables full-text search for other users; documented as an optional profile-level tuning snippet in `README.md`.
- **Same-origin HTTP guard**: Added safe HTTP `Origin` vs `Host` validation on `/memory-manager/*` while preserving Electron IPC `readResource` compatibility.
- **Market metadata, artwork & docs**: Added `MIT` `LICENSE`, `engines.dsh` (`>=0.2.2-rc.1 <0.3.0`) and `engines.node` (`>=22.19.0`), top-level `icon` field, redesigned transparent `36×36` `icon.svg`, and full bilingual `README.md`.
- **Persisted test suite**: Added `tests/memory-manager.test.mjs` covering config clamping, legacy data fallback, lifecycle tracking, anti-eviction safety guards, title preservation, schedule pre-warming, workspace ordering, HTTP routes, and package hygiene.

## 0.1.3 (2026-11-27)

- **4-level title preservation on unload**: Added narrow `['title', 'sessionListMetadata']` fallback, `sessionTitle.get()` fallback, and post-dispose `sessionProjectionCache` recovery when republishing cold `api-session/added` summaries.
- **Cold projection semantics**: Set republished cold summaries to `projections.kind = 'cached'` to match DSH `ApiSessionList.summarizeCold()`.

## 0.1.2 (2026-11-27)

- **Hard-work anti-eviction hardening**:
  - Detect `agent.phase.kind !== 'idle'` (including `maintenance` compaction) and pending `agent.inbox` queues, with fail-safe `agent-unverified` rejection when `agents` is unavailable.
  - Pass `sessionId` to `jobs.list(owner)` per DSH `JobRegistry` contract.
  - Inspect `subagents.manager.resident` and `materializations` for active in-process and external subagents.
  - Query DSH `workspace/session-activity` waterfall and perform final sync/async rechecks right before `dispose()`.
  - Refresh `lastBusyAt` during active work and enforce post-work cooldown (`recent-work`).
- **Dual active-view protection**: Track open streams via `sessionController.follow` (`client-following`) and route client heartbeat/actions over Electron IPC-compatible `GET ?p=...`.

## 0.1.0 (2026-11-27)

- Initial release: idle live-session eviction, archive-triggered unloading, schedule-gap eviction with pre-trigger pre-warming, active/hibernated workspace ordering & auto-collapse, zero-unpack catalog search, and 4-tab sidebar UI.
