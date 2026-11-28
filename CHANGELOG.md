# Changelog

All notable changes to `dsh-memory-manager` are documented in this file.

## 0.2.0 (2026-11-28)

- **Renamed for public DSH Plugin Market release & coexistence**: Renamed package from `@local/dsh-memory-guard` to `dsh-memory-manager`, changed Cordis plugin ID to `memory-manager`, HTTP prefix to `/memory-manager`, CSS classes to `.mm-*`, and data directory to `~/.dsh/memory-manager/` (with automatic read-only fallback from legacy `~/.dsh/memory-guard/` so existing settings and pinned states migrate seamlessly). This eliminates collisions with `dsh-memory-guard` (log-vacuum & tool-arg guard).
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
