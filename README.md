# dsh-memory-manager

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Session memory manager for **DeepSeek Harness (`dsh`)**. It keeps Host RAM (RSS) down when multiple workspaces stay open for days by unloading idle live sessions safely, pre-warming scheduled runs, folding inactive workspaces below active ones, and indexing session headers without unpacking `.jsonl.zstd` logs.

> **Coexistence note:** `dsh-memory-manager` handles **multi-session RAM cleanup and workspace hibernation**. It has a separate role and isolated namespaces from payload/log-size plugins like `dsh-memory-guard` (which blocks oversized tool arguments and vacuums cold `.jsonl.zstd` logs), so both can run together.

![Memory Manager — Overview panel and active/hibernated sidebar](https://raw.githubusercontent.com/zweily/dsh-memory-manager/main/docs/preview-overview.png)

*Preview rendered with sample workspace and session data.*

---

## Features

1. **Live Session Unloading with Work-State Guards**
   - Tracks `AgentHandle.dispose()` across `agentLoop.createAgent / resume` and `agents.create / resume`.
   - Unloads idle live sessions according to three RSS watermark levels (**Normal**, **Elevated**, **High**), max live-session cap, size-weighted LRU score, and archive events (`workspace/session-archived`).
   - Republishes cold `api-session/added` summaries with `projections.kind = 'cached'` and a **4-stage title fallback** (`sessionProjections` full keys → narrow `['title', 'sessionListMetadata']` → `sessionTitle.get()` → `sessionProjectionCache`) so unloaded rows keep their titles instead of reverting to "Untitled".
   - **Multi-layer work guards** (hard-blocked even under manual force-unload): running agents, `maintenance` / compaction phase, queued `inbox`, pending approvals/questions, background `jobs.list(sessionId)`, in-process and external `subagents.manager` descendants, `workspace/session-activity` waterfall, active `sessionController.follow` UI streams, client active-view heartbeat, post-work cooldown, pinned RAM sessions, and scheduled pre-warm locks.

2. **Scheduled Idle-Gap Unloading & Pre-Warming**
   - When an enabled scheduled task is idle and the next trigger is farther away than `prewarmLeadSec + scheduleMinGapSec` (default `90s + 180s = 270s`), the target session can unload between runs to free RAM.
   - An independent pre-warm timer automatically calls `sessionController.resolveAgent(sessionId)` ahead of the next trigger (default **90s**, configurable `15–600s`) and locks the session until execution finishes.

3. **Active-First Workspace Ordering & Hibernation**
   - Never deletes any workspace from the sidebar.
   - Splits workspaces into **Active** (within `warmWindowDays`, or containing live sessions, schedules, keepalive entries, pinned sessions, or manual wake/pin) and **Hibernated**, placing active workspaces on top via `workspaceRegistry.insertBefore()`.
   - Automatically moves a hibernated workspace back up when any session inside it opens or becomes active, and optionally auto-collapses hibernated workspaces in the sidebar.

4. **Zero-Unpack Catalog Search & 4-Tab Sidebar Panel**
   - Adds a **Memory Manager** icon in `sidebar.panellist` with watermark color (`normal` / `warn` / `high`) and a live session count badge.
   - Searches all workspaces and sessions via `sessionPersistence.list()` first-frame headers, `sessionProjectionCache`, and file `stat`, with zero `.jsonl.zstd` decompression.
   - Four tabs: **Overview**, **Catalog & Workspaces**, **Schedule Prewarm**, and **Policy & Audit**.

![Memory Manager — Workspace ordering and zero-unpack catalog search](https://raw.githubusercontent.com/zweily/dsh-memory-manager/main/docs/preview-catalog.png)

---

## Requirements

| Item | Requirement |
| --- | --- |
| DeepSeek Harness | `>=0.2.2-rc.1 <0.3.0` |
| Node.js | `>=22.19.0` |
| Dependencies | Zero third-party npm dependencies; pure ESM |

---

## Install, Upgrade & Uninstall

`dsh-memory-manager` supports both **DeepSeek Harness Desktop** and **DSH Web Service (`dsh --profile web`)**.

### Web / Service Profile (`dsh --profile web`)

```sh
dsh plugin --profile web add dsh-memory-manager
```

Restart the `dsh web` service after installing.

### Desktop Profile (`dsh-app`)

- **In the Desktop UI (recommended):** Open **Settings → Plugins → Add plugin**, enter `dsh-memory-manager`, then **restart DeepSeek Harness**.
- **Via Desktop's bundled `dsh` CLI:** Fully quit DeepSeek Harness Desktop first (standalone npm `dsh` rejects `--profile desktop` because the `desktop` profile is owned by the Electron bundle), then run:

```sh
dsh plugin --profile desktop add dsh-memory-manager
```

### Local Development Link

```sh
# Web / service profile
dsh plugin --profile web add "link:/path/to/dsh-memory-manager"

# Desktop profile (using Desktop's bundled CLI after quitting Desktop)
dsh plugin --profile desktop add "link:/path/to/dsh-memory-manager"
```

### Uninstall

```sh
# Web / service profile
dsh plugin --profile web remove dsh-memory-manager

# Desktop profile (using Desktop's bundled CLI after quitting Desktop)
dsh plugin --profile desktop remove dsh-memory-manager
```

---

## Web Service & Reverse-Proxy Deployment

`dsh-memory-manager` uses `"platform": "web"` with zero Electron-only dependencies and routes every call through DSH's `/api/memory-manager/*` authenticated transport using document-relative URLs (`api/memory-manager/*`):

- **Subpath reverse proxies:** Works with `dsh --profile web --public-url https://app.example/ui/ --trusted-host app.example` and TLS termination. Configure your reverse proxy to preserve the external `Host` header (for example `proxy_set_header Host $host` in Nginx); rewriting `Host` to `127.0.0.1:<port>` causes `Origin` vs `Host` and DSH `--trusted-host` checks to return `403`.
- **Multi-tab & multi-device clients:** Each browser tab registers a separate in-memory `clientId` heartbeat bucket and releases it on `pagehide`, so multiple open tabs or devices merge their active-view and pending-interaction locks instead of overwriting each other.
- **Custom service data directory:** When running `dsh web` under systemd, Docker, or Windows Service with a custom directory, pass `DSH_HOME` (or `DSH_DATA_PATH`) in the process environment so `memory-manager/{config,state}.json` and `sessions/` resolve against the same home directory.

---

## Where to Find It

After restarting DSH, click the **Memory Manager** (**内存管家**) icon in the left sidebar panel list. Its badge shows the current count of live sessions in Host RAM and shifts color based on the RSS watermark.

---

## Configuration

All 18 policy settings can be edited live in the **Policy & Audit** tab or persisted in `~/.dsh/memory-manager/config.json`:

| Key | Default | Range | Description |
| --- | --- | --- | --- |
| `enabled` | `true` | `boolean` | Enable automatic memory sweeps and pre-warming |
| `warmWindowDays` | `3` | `0.25–365` | Days of recent activity before a workspace is classified as hibernated |
| `maxLiveSessions` | `6` | `1–100` | Target maximum live sessions in RAM under normal RSS pressure |
| `idleEvictMinutes` | `30` | `1–1440` | Idle timeout (minutes) before unloading at normal RSS level |
| `warnIdleEvictMinutes` | `8` | `0.5–240` | Idle timeout (minutes) before unloading at elevated (`warn`) RSS level |
| `highIdleEvictMinutes` | `3` | `1–120` | Minimum idle guard (minutes) enforced even at high RSS level |
| `minLiveSeconds` | `120` | `10–3600` | Grace period (seconds) after a session loads before idle eviction |
| `warnRssMb` | `1200` | `256–32768` | Elevated RSS threshold (MB) |
| `highRssMb` | `1800` | `>= warnRssMb + 100` (`384–65536`) | High-watermark RSS threshold (MB) |
| `checkIntervalSec` | `30` | `10–600` | Background sweep interval (seconds) |
| `scheduleIdleEvict` | `true` | `boolean` | Allow idle-gap eviction for scheduled sessions |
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

- `~/.dsh/memory-manager/config.json` (saved policy configuration)
- `~/.dsh/memory-manager/state.json` (pinned sessions, pinned workspaces, manual hibernation, and temporary wake overrides)
- **Legacy migration fallback:** If `~/.dsh/memory-manager/{config,state}.json` does not yet exist, the plugin reads `~/.dsh/memory-guard/{config,state}.json` as a read-only fallback and writes future updates to `~/.dsh/memory-manager/`.

---

## Security, Privacy & Known Limitations

- **Zero external telemetry or network calls:** All logic runs locally inside DSH Host and Client.
- **Authenticated `/api` routes & same-origin defense:** Registers five exact endpoints under `/api/memory-manager/*` (`status`, `catalog`, `heartbeat`, `config`, `action`) via DSH `ctx.connection.fetch.register()`, inheriting DSH signed session-cookie authentication, `trustedHosts`, `Sec-Fetch-Site`, and `owner` principal validation, plus an `Origin` vs `Host` check that also blocks `Origin: null`. Read routes accept `GET` only; `heartbeat`, `config`, and `action` accept `POST` JSON bodies up to `64 KB` with bounded ID lists, and `config.json` / `state.json` use atomic `0700`/`0600` writes. Client requests use document-relative `api/memory-manager/*` paths (preferring `globalThis.__DSH_TRANSPORT__?.fetch` when present).
- **Pre-plugin resident sessions:** Sessions already loaded in RAM before `dsh-memory-manager` starts lack a captured `AgentHandle.dispose()` reference and are marked **Pre-plugin** (`untracked`); restart DSH or reopen the session for full unload control.
- **Host memory scope:** RSS and heap metrics reflect the DSH Host Node.js process, not Chromium renderer memory.
- **DSH internal hooks:** Safe unloading relies on DSH `0.2.2` internal services (`agentLoop`, `agents`, `sessionController.follow`, `subagents.manager`, `sessionQuery._observations.cache`) with defensive fallbacks and is bounded via `engines.dsh` (`>=0.2.2-rc.1 <0.3.0`).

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

`dsh-memory-manager`（**内存管家**）是给 **DeepSeek Harness (`dsh`)** 用的多会话内存管理插件，用来在长期开着多个工作区时控制 Host 进程的内存占用。

> **共存说明：** 本插件主要负责**多会话内存回收、定时预热和工作区整理**；社区里的 `dsh-memory-guard` 负责拦截单次超大工具参数和离线瘦身冷日志。两者的插件 ID（`memory-manager`）、HTTP 路由前缀（`/api/memory-manager/*`）、CSS 前缀（`.mm-`）和数据目录（`~/.dsh/memory-manager/`）都完全分开，可以同时安装使用。

![内存管家中文界面预览（示例数据）](https://raw.githubusercontent.com/zweily/dsh-memory-manager/main/docs/preview-overview-zh.png)

*界面截图使用脱敏示例数据。*

### 主要功能

1. **闲置会话自动卸载与防误杀拦截**
   - 拦截 `agentLoop.createAgent / resume` 与 `agents.create / resume` 捕获官方 `AgentHandle.dispose()`；按 Normal / Elevated / High 三级 RSS 水位、最大 Live 数量上限和体积加权 LRU 自动卸载闲置会话，也支持会话归档时释放。
   - 卸载后按 **4 层标题回退链**（全量 `sessionProjections` → 精简 `['title', 'sessionListMetadata']` → `sessionTitle.get()` → `sessionProjectionCache`）补发 `projections.kind = 'cached'` 冷态摘要，确保侧栏会话行和原标题都保留下来，不会变成「未命名」。
   - **多重硬拦截**（即使在面板里手动点「强制卸载」也不会打断干活）：覆盖运行中 Turn、上下文压缩/维护态（`phase.kind === 'maintenance'`）、`inbox` 待处理、待审批/提问、后台作业 `jobs.list(sessionId)`、进程内外子 Agent（`subagents.manager`）、官方 `workspace/session-activity` 活动流、页面跟随流（`sessionController.follow`）、前端心跳、任务结束后冷却期、手动锁定常驻以及定时预热保护。
2. **定时任务空闲卸载与触发前预热**
   - 当定时任务空闲，且距离下次触发大于 `prewarmLeadSec + scheduleMinGapSec`（默认 `90 + 180 = 270` 秒）时，允许在间隙卸载省内存；独立定时器会在触发前（默认提前 **90 秒**）自动调 `sessionController.resolveAgent()` 回载并锁定到执行结束。
3. **活跃工作区置顶，休眠工作区下移折叠**
   - 不会删掉左侧栏的任何工作区；按近期活跃天数、Live 会话、定时任务、Keepalive 和手动锁定把工作区分成活跃与休眠两组，调用 `workspaceRegistry.insertBefore()` 排序，并支持自动折叠休眠工作区。点开里面的任意会话会自动移回上方活跃区。
4. **免解压检索与 4 标签面板**
   - 左侧栏入口图标随 RSS 水位变色并展示 Live 会话数角标；只读首帧 Header、`sessionProjectionCache` 和文件 `stat` 检索全部工作区与会话，不解压 `.jsonl.zstd` 文件。

### 安装与使用

本插件同时支持 **DeepSeek Harness Desktop** 与 **DSH Web 服务（`dsh --profile web`）**：

```sh
# Web / 服务模式
dsh plugin --profile web add dsh-memory-manager

# Desktop 模式（需先完全退出 DeepSeek Harness Desktop，再使用桌面端自带的 dsh CLI）
dsh plugin --profile desktop add dsh-memory-manager
```

桌面端也建议直接在界面「**设置 → 插件 → 添加插件**」里输入 `dsh-memory-manager` 安装。装完重启一次 DeepSeek Harness（或重启 `dsh web` 服务），点击左侧栏「**内存管家**」图标即可打开面板。

- **Web 服务与反代兼容：** 插件全部接口挂载在 DSH 认证路径 `/api/memory-manager/*` 下（通过 `ctx.connection.fetch.register()` 继承签名 Cookie 认证、`trustedHosts` 校验与 `owner` 权限检查），只读接口仅允许 `GET`，变更与心跳接口严格要求 `POST` JSON；前端请求走文档相对路径 `api/memory-manager/*` 并支持多标签页独立 `clientId` 心跳，挂在 `--public-url https://host/ui/` 子路径反代或多端同时访问也能正常工作。使用 Nginx/Caddy 等反向代理时请保留原始 `Host` 请求头（例如 Nginx 的 `proxy_set_header Host $host`），如果把 `Host` 改写为 `127.0.0.1:<port>` 会触发 `Origin` 与 `Host` 校验以及 DSH `--trusted-host` 返回 `403`。若作为系统服务运行在自定义目录，请在服务进程环境变量中设置 `DSH_HOME`（或 `DSH_DATA_PATH`）。
- **旧数据自动迁移：** 首次升级后如果 `~/.dsh/memory-manager/` 里还没有配置，插件会兼容读取 `~/.dsh/memory-guard/` 中的策略与锁定列表，之后修改保存写入 `~/.dsh/memory-manager/`。
- **可选 `session-query-sqlite` 缓存收紧：** 本插件默认不覆盖宿主的全文检索配置；如果需要收紧 `preparedSessionCacheSize: 2`，可按上方英文说明把对应 YAML 片段加到自己 profile 的 `cordis.patch.yml` 里。
- **已知限制：** 插件启动前已经加载进内存的会话（标记为「启动前已加载」）没有捕获到卸载句柄，无法直接卸载，重启 DSH 或重新打开该会话后即可受控。
