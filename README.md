# dsh-memory-manager

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Session memory lifecycle manager for **DeepSeek Harness (`dsh`)** — reduces long-running Host memory (RSS) usage through safe idle live-session unloading, schedule-aware pre-warming, active-first workspace ordering, and zero-unpack catalog search.

> **Coexistence note:** `dsh-memory-manager` manages **multi-session RAM lifecycle and workspace hibernation**. It is completely distinct from—and can run cleanly alongside—payload/log-size guard plugins such as `dsh-memory-guard` (which blocks oversized tool arguments and vacuums cold `.jsonl.zstd` logs).

---

## Features

1. **Live Session Lifecycle Governance & Anti-Interruption Safety**
   - Tracks `AgentHandle.dispose()` across `agentLoop.createAgent / resume` and `agents.create / resume`.
   - Gracefully unloads idle sessions according to three RSS watermark levels (**Normal**, **Elevated**, **High**), max live-session cap, size-weighted LRU score, and archive events (`workspace/session-archived`).
   - Republishes cold `api-session/added` summaries with `projections.kind = 'cached'` and a **4-level title fallback** (`sessionProjections` full keys → narrow `['title', 'sessionListMetadata']` → `sessionTitle.get()` → `sessionProjectionCache`) so unloaded sessions remain visible in the sidebar without turning into "Untitled".
   - **Multi-layer work protection** (hard-blocked even under manual force-unload): running agents, `maintenance` / compaction phase, queued `inbox`, pending approvals/questions, background `jobs.list(sessionId)`, in-process & external `subagents.manager` descendants, `workspace/session-activity` waterfall, active `sessionController.follow` UI streams, client active-view heartbeat, post-work cooldown, pinned RAM sessions, and scheduled pre-warm locks.

2. **Scheduled Idle-Gap Unloading & Pre-Trigger Pre-Warming**
   - When an enabled scheduled task is idle and the next trigger is farther away than `prewarmLeadSec + scheduleMinGapSec` (default `90s + 180s = 270s`), the target session can unload between runs to free RAM.
   - An independent pre-warm timer automatically calls `sessionController.resolveAgent(sessionId)` ahead of the next trigger (default **90s**, configurable `15–600s`) and locks the session until execution finishes.

3. **Active-First Workspace Ordering & Hibernation**
   - Never deletes any workspace from the sidebar.
   - Separates workspaces into **Active** (within `warmWindowDays`, or containing live sessions, schedules, keepalive entries, pinned sessions, or manual wake/pin) and **Hibernated**, ordering active workspaces on top via `workspaceRegistry.insertBefore()`.
   - Automatically promotes a hibernated workspace when any session inside it becomes active, and optionally auto-collapses hibernated workspace groups in the sidebar.

4. **Zero-Unpack Catalog & 4-Tab Sidebar Panel**
   - Registers a **Memory Manager** icon in `sidebar.panellist` with watermark color (`normal` / `warn` / `high`) and a live session count badge.
   - Searches all workspaces and sessions via `sessionPersistence.list()` first-frame headers, `sessionProjectionCache`, and file `stat` — **zero `.jsonl.zstd` decompression**.
   - Four tabs: **Overview**, **Catalog & Workspaces**, **Schedule Prewarm**, and **Policy & Audit**.

---

## Requirements

| Item | Requirement |
| --- | --- |
| DeepSeek Harness | `>=0.2.2-rc.1 <0.3.0` |
| Node.js | `>=22.19.0` |
| Dependencies | Zero third-party npm dependencies; pure ESM |

---

## Install, Upgrade & Uninstall

### From Registry / Market

```sh
# Desktop profile
dsh plugin --profile desktop add dsh-memory-manager

# Web / headless profile
dsh plugin --profile web add dsh-memory-manager
```

Or in DeepSeek Harness UI: **Settings → Plugins → Install** and enter `dsh-memory-manager`, then **restart DeepSeek Harness** so both Host and Client layers load.

### Local Development Link

```sh
dsh plugin --profile desktop add "link:/path/to/dsh-memory-manager"
```

### Uninstall

```sh
dsh plugin --profile desktop remove dsh-memory-manager
```

---

## Where to Find It

After restarting DSH, click the **Memory Manager** (**内存管家**) icon in the left sidebar panel list. Its badge displays the current count of live sessions in Host RAM and shifts color based on the RSS watermark.

---

## Configuration

All 18 policy settings can be edited live in the **Policy & Audit** tab or persisted in `~/.dsh/memory-manager/config.json`:

| Key | Default | Range | Description |
| --- | --- | --- | --- |
| `enabled` | `true` | `boolean` | Enable automatic memory governance sweeps and pre-warming |
| `warmWindowDays` | `3` | `0.25–365` | Days of recent activity before a workspace is classified as hibernated |
| `maxLiveSessions` | `6` | `1–100` | Target maximum live sessions in RAM under normal RSS pressure |
| `idleEvictMinutes` | `30` | `1–1440` | Idle timeout (minutes) before unloading at normal RSS level |
| `warnIdleEvictMinutes` | `8` | `0.5–240` | Idle timeout (minutes) before unloading at elevated (`warn`) RSS level |
| `highIdleEvictMinutes` | `3` | `1–120` | Minimum idle guard (minutes) enforced even at high RSS level |
| `minLiveSeconds` | `120` | `10–3600` | Grace period (seconds) after a session loads before idle eviction |
| `warnRssMb` | `1200` | `256–32768` | Elevated RSS threshold (MB) |
| `highRssMb` | `1800` | `>= warnRssMb + 100` (`384–65536`) | High-watermark RSS threshold (MB) |
| `checkIntervalSec` | `30` | `10–600` | Background sweep interval (seconds) |
| `scheduleIdleEvict` | `true` | `boolean` | Allow unloading scheduled target sessions during long idle gaps |
| `prewarmLeadSec` | `90` | `15–600` | Seconds before scheduled trigger to auto-prewarm the session |
| `scheduleMinGapSec` | `180` | `30–3600` | Minimum extra idle gap (seconds) above `prewarmLeadSec` required to unload |
| `autoSortWorkspaces` | `true` | `boolean` | Reorder workspaces with active on top and hibernated below |
| `sortActiveByRecency` | `true` | `boolean` | Sort workspaces within active/hibernated groups by last activity |
| `autoEvictOnArchive` | `true` | `boolean` | Automatically unload a session once archived |
| `autoClearColdCacheOnWarn` | `true` | `boolean` | Clear unpinned cold-read cache entries at elevated/high RSS |
| `autoCollapseHibernated` | `true` | `boolean` | Automatically collapse hibernated workspaces in the left sidebar |

---

## Optional Tuning & Integrations

### Optional `session-query-sqlite` Cache Tightening

By default, `dsh-memory-manager` does **not** override DSH's `session-query-sqlite` configuration so users who enable SQLite full-text session search keep their search settings untouched. If you do not need persistent SQLite search and want to tighten its prepared cache (`preparedSessionCacheSize: 2`), add this snippet manually to your profile's `cordis.patch.yml`:

```yaml
- id: session-query-sqlite
  name: '@deepseek-ai/dsh-session-query-sqlite'
  config:
    path: ':memory:'
    openAt: never
    preparedSessionCacheSize: 2
```

### Optional Keepalive Integration

If `$DSH_HOME/keepalive/registry.json` exists (e.g., from a keepalive plugin), active `owner_session` entries are automatically detected so their workspaces stay active and display a **Keepalive** badge. If the file does not exist, this check is silently skipped.

---

## Local Persistence Files

- `~/.dsh/memory-manager/config.json` — saved policy configuration
- `~/.dsh/memory-manager/state.json` — pinned sessions, pinned workspaces, manual hibernation, and temporary wake overrides
- **Legacy migration fallback:** If `~/.dsh/memory-manager/{config,state}.json` does not yet exist, the plugin reads `~/.dsh/memory-guard/{config,state}.json` as a read-only fallback and writes future updates to `~/.dsh/memory-manager/`.

---

## Security, Privacy & Known Limitations

- **Zero external telemetry or network calls:** All logic runs locally inside DSH Host and Client.
- **Local HTTP API:** Registers same-origin `/memory-manager/*` routes (`status`, `catalog`, `heartbeat`, `config`, `action`) and rejects mismatched `http(s)://` `Origin` vs `Host` headers. To support DSH Electron IPC `readResource` (which permits `GET`/`HEAD` only), `heartbeat`, `config`, and `action` accept JSON via `GET ?p=...` in addition to `POST`; this plugin is intended for local desktop or trusted single-user DSH deployments—do not expose the raw DSH HTTP port directly to untrusted networks.
- **Pre-plugin resident sessions:** Sessions already loaded in RAM before `dsh-memory-manager` starts lack a captured `AgentHandle.dispose()` reference and are marked **Pre-plugin** (`untracked`); restart DSH or reopen the session for full unload control.
- **Host memory scope:** RSS and heap metrics reflect the DSH Host Node.js process, not Chromium renderer memory.
- **DSH internal hooks:** Safe lifecycle governance relies on DSH `0.2.2` internal services (`agentLoop`, `agents`, `sessionController.follow`, `subagents.manager`, `sessionQuery._observations.cache`) with defensive degradation and is bounded via `engines.dsh` (`>=0.2.2-rc.1 <0.3.0`).

---

## Development & Testing

```sh
npm run check       # Syntax check index.js and client.js
npm test            # Run node:test regression suite
npm run pack:check  # Preview npm tarball file list
```

## License

[MIT](LICENSE) © 2026 Weily Zhou

---

## 中文说明

`dsh-memory-manager`（**内存管家**）是面向 **DeepSeek Harness (`dsh`)** 的多会话内存生命周期治理插件，用于降低长期多工作区运行下的 Host 内存占用。

> **共存说明：** 本插件聚焦**多会话内存常驻治理与工作区休眠排序**；与专注于防单次超大工具参数、离线压缩冷日志的 `dsh-memory-guard` 定位互补，已彻底隔离插件 ID（`memory-manager`）、HTTP 路由前缀（`/memory-manager`）、CSS 前缀（`.mm-`）与数据目录（`~/.dsh/memory-manager/`），可安心同时安装共存。

### 核心功能

1. **Live 会话生命周期追踪与防误杀优雅卸载**
   - 双通道拦截 `agentLoop.createAgent / resume` 与 `agents.create / resume` 捕获官方 `AgentHandle.dispose()`；按 Normal / Elevated / High 三级 RSS 水位、最大 Live 数量上限及体积加权 LRU 自动卸载闲置会话，并在归档时自动释放。
   - 卸载后按 **4 级标题兜底**（全量 `sessionProjections` → 精简 `['title', 'sessionListMetadata']` → `sessionTitle.get()` → `sessionProjectionCache`）补发 `projections.kind = 'cached'` 冷态摘要，确保侧栏保留会话行与标题，不出现「未命名」。
   - **多重硬保护拦截**（即使手动强制卸载也绝不中断在干活的任务）：运行中、上下文压缩/维护态（`phase.kind === 'maintenance'`）、`inbox` 待处理、待审批/提问、后台作业 `jobs.list(sessionId)`、进程内/外子 Agent（`subagents.manager`）、官方 `workspace/session-activity` 瀑布流、页面跟随流（`sessionController.follow`）、前端心跳、任务后冷却期、手动锁定常驻以及定时预热保护。
2. **定时任务空闲卸载 + 触发前自动预热**
   - 当定时任务处于空闲且距下次触发大于 `prewarmLeadSec + scheduleMinGapSec`（默认 `90 + 180 = 270` 秒）时，允许在间隙卸载会话省内存；独立定时器会在触发前（默认提前 **90 秒**）自动调 `sessionController.resolveAgent()` 预热并加锁至运行结束。
3. **活跃工作区置顶 · 休眠工作区下移保留**
   - 绝不删除左侧栏任何工作区；按近期活跃窗口、Live/定时/Keepalive/锁定状态将工作区分成活跃与休眠两组，用 `workspaceRegistry.insertBefore()` 排序，并可自动折叠休眠工作区。打开其中任意会话会自动唤醒上移。
4. **零解包全量检索与 4 标签管理面板**
   - 左侧栏入口图标随 RSS 水位变色并展示 Live 会话数角标；基于首帧 Header + `sessionProjectionCache` + 文件 `stat` 实现全量工作区与会话 0 解压检索。

### 安装与使用

```sh
dsh plugin --profile desktop add dsh-memory-manager
```

安装后**重启一次 DeepSeek Harness**，点击左侧栏「**内存管家**」图标即可打开面板。

- **旧数据自动迁移：** 首次升级后若 `~/.dsh/memory-manager/` 尚无配置，插件会自动兼容读取 `~/.dsh/memory-guard/` 中的策略与锁定列表，后续保存写入 `~/.dsh/memory-manager/`。
- **可选 `session-query-sqlite` 缓存收紧：** 本插件默认不覆盖宿主的全文检索配置；如需收紧 `preparedSessionCacheSize: 2`，可按上方英文说明将对应 YAML 片段添加到自己 profile 的 `cordis.patch.yml` 中。
- **已知限制：** 插件启动前已加载进内存的会话（标记为「启动前已加载」）无法直接安全卸载，重启 DSH 或重新打开会话后即可受控；内部 HTTP 路由为兼容 Electron IPC `readResource` 使用 `GET ?p=...`，请勿将 DSH Web 端口直接暴露至不可信公网。
