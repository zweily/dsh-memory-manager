import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

export const name = 'memory-manager'

const MAX_TIMER_DELAY_MS = 2_147_483_647
const PREWARM_POLL_CAP_MS = 30 * 60 * 1000
const AUDIT_LIMIT = 150
const DISK_STAT_TTL_MS = 60_000
const HEARTBEAT_TTL_MS = 60_000
const MAX_HEARTBEAT_CLIENTS = 64
const BOOT_INIT_DELAY_MS = 8_000
const REORDER_MIN_INTERVAL_MS = 120_000
const MAX_REQUEST_BODY_BYTES = 64 * 1024
const MAX_ID_LENGTH = 256
const MAX_HEARTBEAT_SESSION_IDS = 256
const MAX_PINNED_IDS = 256

export const API_ROUTES = Object.freeze({
  status: '/api/memory-manager/status',
  catalog: '/api/memory-manager/catalog',
  heartbeat: '/api/memory-manager/heartbeat',
  config: '/api/memory-manager/config',
  action: '/api/memory-manager/action',
})

const HARD_WORK_REASONS = new Set([
  'running',
  'agent-maintenance',
  'agent-unverified',
  'inbox-queued',
  'subagent-running',
  'job-running',
  'pending-interaction',
  'schedule-running',
])

function isHardWorkReason(reason) {
  return HARD_WORK_REASONS.has(reason) || String(reason).startsWith('activity:') || String(reason).startsWith('agent-')
}

export const DEFAULT_CONFIG = {
  enabled: true,
  warmWindowDays: 3,
  maxLiveSessions: 6,
  idleEvictMinutes: 30,
  warnIdleEvictMinutes: 8,
  highIdleEvictMinutes: 3,
  minLiveSeconds: 120,
  warnRssMb: 1200,
  highRssMb: 1800,
  checkIntervalSec: 30,
  scheduleIdleEvict: true,
  prewarmLeadSec: 90,
  scheduleMinGapSec: 180,
  autoSortWorkspaces: true,
  sortActiveByRecency: true,
  autoEvictOnArchive: true,
  autoClearColdCacheOnWarn: true,
  autoCollapseHibernated: true,
}

function dshHome() {
  return process.env.DSH_HOME || process.env.DSH_DATA_PATH || join(homedir(), '.dsh')
}

function dataDir() {
  return join(dshHome(), 'memory-manager')
}

function legacyDataDir() {
  return join(dshHome(), 'memory-guard')
}

function configPath() {
  return join(dataDir(), 'config.json')
}

function statePath() {
  return join(dataDir(), 'state.json')
}

function sanitizeId(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_ID_LENGTH) return ''
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return ''
  return trimmed
}

function sanitizeIdList(list, maxItems = MAX_PINNED_IDS) {
  const out = new Set()
  if (!Array.isArray(list)) return out
  for (const item of list) {
    const clean = sanitizeId(item)
    if (!clean) continue
    out.add(clean)
    if (out.size >= maxItems) break
  }
  return out
}

function clampNum(v, min, max, fallback) {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return fallback
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

export function normalizeConfig(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {}
  const warnRssMb = Math.round(clampNum(c.warnRssMb, 256, 32768, DEFAULT_CONFIG.warnRssMb))
  const highRssMb = Math.max(warnRssMb + 100, Math.round(clampNum(c.highRssMb, 384, 65536, DEFAULT_CONFIG.highRssMb)))
  return {
    enabled: c.enabled !== undefined ? Boolean(c.enabled) : DEFAULT_CONFIG.enabled,
    warmWindowDays: clampNum(c.warmWindowDays, 0.25, 365, DEFAULT_CONFIG.warmWindowDays),
    maxLiveSessions: Math.round(clampNum(c.maxLiveSessions, 1, 100, DEFAULT_CONFIG.maxLiveSessions)),
    idleEvictMinutes: clampNum(c.idleEvictMinutes, 1, 1440, DEFAULT_CONFIG.idleEvictMinutes),
    warnIdleEvictMinutes: clampNum(c.warnIdleEvictMinutes, 0.5, 240, DEFAULT_CONFIG.warnIdleEvictMinutes),
    highIdleEvictMinutes: clampNum(c.highIdleEvictMinutes, 1, 120, DEFAULT_CONFIG.highIdleEvictMinutes),
    minLiveSeconds: Math.round(clampNum(c.minLiveSeconds, 10, 3600, DEFAULT_CONFIG.minLiveSeconds)),
    warnRssMb,
    highRssMb,
    checkIntervalSec: Math.round(clampNum(c.checkIntervalSec, 10, 600, DEFAULT_CONFIG.checkIntervalSec)),
    scheduleIdleEvict: c.scheduleIdleEvict !== undefined ? Boolean(c.scheduleIdleEvict) : DEFAULT_CONFIG.scheduleIdleEvict,
    prewarmLeadSec: Math.round(clampNum(c.prewarmLeadSec, 15, 600, DEFAULT_CONFIG.prewarmLeadSec)),
    scheduleMinGapSec: Math.round(clampNum(c.scheduleMinGapSec, 30, 3600, DEFAULT_CONFIG.scheduleMinGapSec)),
    autoSortWorkspaces: c.autoSortWorkspaces !== undefined ? Boolean(c.autoSortWorkspaces) : DEFAULT_CONFIG.autoSortWorkspaces,
    sortActiveByRecency: c.sortActiveByRecency !== undefined ? Boolean(c.sortActiveByRecency) : DEFAULT_CONFIG.sortActiveByRecency,
    autoEvictOnArchive: c.autoEvictOnArchive !== undefined ? Boolean(c.autoEvictOnArchive) : DEFAULT_CONFIG.autoEvictOnArchive,
    autoClearColdCacheOnWarn: c.autoClearColdCacheOnWarn !== undefined ? Boolean(c.autoClearColdCacheOnWarn) : DEFAULT_CONFIG.autoClearColdCacheOnWarn,
    autoCollapseHibernated: c.autoCollapseHibernated !== undefined ? Boolean(c.autoCollapseHibernated) : DEFAULT_CONFIG.autoCollapseHibernated,
  }
}

function loadConfig() {
  try {
    const primary = configPath()
    const legacy = join(legacyDataDir(), 'config.json')
    const target = existsSync(primary) ? primary : existsSync(legacy) ? legacy : ''
    if (!target) return { ...DEFAULT_CONFIG }
    return normalizeConfig(JSON.parse(readFileSync(target, 'utf8')))
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

function writeJsonFileAtomic(filePath, data) {
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {}
    throw err
  }
}

function saveConfig(cfg) {
  writeJsonFileAtomic(configPath(), cfg)
}

function loadPersistedState() {
  const empty = () => ({
    pinnedSessions: [],
    pinnedWorkspaces: [],
    manualHibernatedWorkspaces: [],
    manualAwakeWorkspaces: {},
  })
  try {
    const primary = statePath()
    const legacy = join(legacyDataDir(), 'state.json')
    const target = existsSync(primary) ? primary : existsSync(legacy) ? legacy : ''
    if (!target) return empty()
    const raw = JSON.parse(readFileSync(target, 'utf8'))
    return {
      pinnedSessions: [...sanitizeIdList(raw.pinnedSessions, MAX_PINNED_IDS)],
      pinnedWorkspaces: [...sanitizeIdList(raw.pinnedWorkspaces, MAX_PINNED_IDS)],
      manualHibernatedWorkspaces: [...sanitizeIdList(raw.manualHibernatedWorkspaces, MAX_PINNED_IDS)],
      manualAwakeWorkspaces: raw.manualAwakeWorkspaces && typeof raw.manualAwakeWorkspaces === 'object' ? { ...raw.manualAwakeWorkspaces } : {},
    }
  } catch {
    return empty()
  }
}

function savePersistedState(state) {
  try {
    writeJsonFileAtomic(statePath(), state)
  } catch {}
}

function readKeepaliveSessionIds() {
  const out = new Set()
  try {
    const file = join(dshHome(), 'keepalive', 'registry.json')
    if (!existsSync(file)) return out
    const reg = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(reg?.entries)) {
      for (const e of reg.entries) {
        if (e && e.enabled !== false && typeof e.owner_session === 'string' && e.owner_session) {
          out.add(e.owner_session)
        }
      }
    }
  } catch {}
  return out
}

function readSchedulesFromDiskFallback() {
  try {
    const file = join(dshHome(), 'storages', 'schedule.json')
    if (!existsSync(file)) return []
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const tasks = raw?.tables?.tasks
    if (!tasks || typeof tasks !== 'object') return []
    const out = []
    for (const cell of Object.values(tasks)) {
      if (!cell || !cell.record || !cell.record.id) continue
      out.push({
        ...cell.record,
        target: cell.target || cell.record.target,
        involvedSessionIds: Array.isArray(cell.involvedSessionIds) ? cell.involvedSessionIds : [],
        status: cell.status || 'active',
        executionActive: false,
        lastDelivery: cell.lastDelivery,
        updatedAt: cell.updatedAt,
      })
    }
    return out
  } catch {
    return []
  }
}

export function extractTargetSessionId(task) {
  if (!task || typeof task !== 'object') return ''
  const target = task.target
  if (target && typeof target === 'object') {
    if (target.kind === 'session' && typeof target.sessionId === 'string') return target.sessionId
    if (target.kind === 'new_once' && typeof target.sessionId === 'string') return target.sessionId
  }
  if (typeof task.sessionId === 'string' && task.sessionId) return task.sessionId
  return ''
}

function extractTitleFromProjectionValues(values) {
  if (!values || typeof values !== 'object') return ''
  const t = values.title
  if (typeof t === 'string') return t.trim()
  if (t && typeof t === 'object') {
    if (typeof t.title === 'string') return t.title.trim()
    if (typeof t.value === 'string') return t.value.trim()
  }
  return ''
}

function mbOf(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10
}

function getMemoryStats(cfg) {
  const m = process.memoryUsage()
  const rssMb = mbOf(m.rss)
  const heapUsedMb = mbOf(m.heapUsed)
  const heapTotalMb = mbOf(m.heapTotal)
  const externalMb = mbOf(m.external)
  const arrayBuffersMb = mbOf(m.arrayBuffers || 0)
  let level = 'normal'
  if (rssMb >= cfg.highRssMb) level = 'high'
  else if (rssMb >= cfg.warnRssMb) level = 'warn'
  return {
    rssBytes: m.rss,
    heapUsedBytes: m.heapUsed,
    heapTotalBytes: m.heapTotal,
    externalBytes: m.external,
    arrayBuffersBytes: m.arrayBuffers || 0,
    rssMb,
    heapUsedMb,
    heapTotalMb,
    externalMb,
    arrayBuffersMb,
    level,
    warnRssMb: cfg.warnRssMb,
    highRssMb: cfg.highRssMb,
  }
}

async function scanSessionDiskStats() {
  const root = join(dshHome(), 'sessions')
  const map = new Map()
  if (!existsSync(root)) return map
  async function walk(dir, depth) {
    if (depth > 3) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      const full = join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name.startsWith('session-')) {
          try {
            const sub = await readdir(full, { withFileTypes: true })
            let bestBytes = 0
            let bestMtime = 0
            let bestFile = ''
            for (const f of sub) {
              if (!f.isFile()) continue
              if (!/\.jsonl(\.zstd)?$/i.test(f.name)) continue
              const fp = join(full, f.name)
              const st = await stat(fp).catch(() => null)
              if (!st) continue
              bestBytes += st.size
              if (st.mtimeMs > bestMtime) {
                bestMtime = st.mtimeMs
                bestFile = fp
              }
            }
            if (bestBytes > 0 || bestMtime > 0) {
              map.set(ent.name, { bytes: bestBytes, mtimeMs: bestMtime, filePath: bestFile })
            }
          } catch {}
        } else {
          await walk(full, depth + 1)
        }
      } else if (ent.isFile() && ent.name.startsWith('session-') && /\.jsonl(\.zstd)?$/i.test(ent.name)) {
        const sid = ent.name.replace(/\.v\d+\.jsonl(\.zstd)?$|\.jsonl(\.zstd)?$/i, '')
        const st = await stat(full).catch(() => null)
        if (st) {
          const prev = map.get(sid)
          if (!prev || st.size > prev.bytes) {
            map.set(sid, { bytes: st.size, mtimeMs: st.mtimeMs, filePath: full })
          }
        }
      }
    }
  }
  await walk(root, 0)
  return map
}

export class MemoryManagerController {
  constructor(ctx, initialConfig = {}) {
    this.ctx = ctx
    this.svc = {}
    this.config = normalizeConfig({ ...loadConfig(), ...(initialConfig || {}) })
    this.state = loadPersistedState()
    this.trackedAgents = new Map() // sessionId -> { dispose, activatedAt, lastActiveAt, source }
    this.activeFollowers = new Map() // sessionId -> active follow stream count (Host-side)
    this.prewarmedUntil = new Map() // sessionId -> epochMs
    this.prewarmInFlight = new Set()
    this.evicting = new Set()
    this.auditLog = []
    this.clientHeartbeats = new Map() // clientId -> { clientId, activeSessionId, activeSessionIds: Set, pendingSessionIds: Set, updatedAt }
    this.lastReorderAt = 0
    this.diskStats = new Map()
    this.diskStatsAt = 0
    this.diskStatsPromise = null
    this.cachedSchedules = []
    this.cachedSchedulesAt = 0
    this.lastSweepAt = 0
    this.lastSweepResult = null
    this.stats = {
      evictedCount: 0,
      prewarmedCount: 0,
      reorderedCount: 0,
      coldCacheClearedCount: 0,
      startedAt: Date.now(),
    }
    this.sweepTimer = null
    this.prewarmTimer = null
    this.nextPrewarmAt = null
    this.bootTimer = null
    this.archiveTimers = new Set()
    this.disposed = false
    this.sweepRunning = false
    this.reorderRunning = false
  }

  isSessionLive(sessionId) {
    if (!sessionId) return false
    const sessionsSvc = this.svcOf('sessions')
    if (sessionsSvc && typeof sessionsSvc.get === 'function') {
      return Boolean(sessionsSvc.get(sessionId))
    }
    return this.trackedAgents.has(sessionId)
  }

  svcOf(name) {
    if (this.svc[name]) return this.svc[name]
    try {
      return this.ctx && typeof this.ctx.get === 'function' ? this.ctx.get(name) : undefined
    } catch {
      return undefined
    }
  }

  pruneHeartbeats(now = Date.now()) {
    for (const [cid, entry] of this.clientHeartbeats.entries()) {
      if (!entry || typeof entry.updatedAt !== 'number' || now - entry.updatedAt > HEARTBEAT_TTL_MS) {
        this.clientHeartbeats.delete(cid)
      }
    }
    if (this.clientHeartbeats.size > MAX_HEARTBEAT_CLIENTS) {
      const sorted = [...this.clientHeartbeats.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
      const excess = sorted.length - MAX_HEARTBEAT_CLIENTS
      for (let i = 0; i < excess; i += 1) {
        this.clientHeartbeats.delete(sorted[i][0])
      }
    }
  }

  getAggregatedHeartbeat(now = Date.now()) {
    this.pruneHeartbeats(now)
    const activeSessionIds = new Set()
    const pendingSessionIds = new Set()
    let activeSessionId = ''
    let activeUpdatedAt = -1
    let latestUpdatedAt = 0

    for (const entry of this.clientHeartbeats.values()) {
      if (entry.updatedAt > latestUpdatedAt) latestUpdatedAt = entry.updatedAt
      if (entry.activeSessionIds) {
        for (const sid of entry.activeSessionIds) {
          if (sid) activeSessionIds.add(sid)
        }
      }
      if (entry.pendingSessionIds) {
        for (const sid of entry.pendingSessionIds) {
          if (sid) pendingSessionIds.add(sid)
        }
      }
      if (entry.activeSessionId && entry.updatedAt >= activeUpdatedAt) {
        activeSessionId = entry.activeSessionId
        activeUpdatedAt = entry.updatedAt
      }
    }
    if (!activeSessionId && activeSessionIds.size > 0) {
      activeSessionId = [...activeSessionIds][0]
    }

    return {
      activeSessionId,
      activeSessionIds,
      pendingSessionIds,
      updatedAt: latestUpdatedAt,
      fresh: this.clientHeartbeats.size > 0,
      clientCount: this.clientHeartbeats.size,
    }
  }

  recordAudit(kind, message, meta = {}) {
    this.auditLog.unshift({
      at: new Date().toISOString(),
      kind,
      message,
      ...meta,
    })
    if (this.auditLog.length > AUDIT_LIMIT) {
      this.auditLog.length = AUDIT_LIMIT
    }
  }

  start() {
    const optionalServices = [
      'agentLoop',
      'agents',
      'sessions',
      'sessionController',
      'sessionPersistence',
      'sessionProjections',
      'sessionProjectionCache',
      'sessionTitle',
      'sessionQuery',
      'workspaceRegistry',
      'schedule',
      'jobs',
      'subagents',
    ]

    for (const name of optionalServices) {
      try {
        this.ctx.inject([name], (c) => {
          const instance = c[name]
          if (instance) this.svc[name] = instance
          if (name === 'agentLoop' && instance) {
            this.patchAgentLoop(c, instance)
          }
          if (name === 'agents' && instance) {
            this.patchAgentsService(c, instance)
          }
          if (name === 'sessionController' && instance) {
            this.patchSessionController(c, instance)
          }
          if (name === 'schedule' && instance) {
            void this.refreshSchedulesAndPrewarm('schedule-ready')
          }
        })
      } catch {}
    }

    this.registerEventListeners()
    this.scheduleNextSweep()

    this.bootTimer = setTimeout(() => {
      this.bootTimer = null
      if (this.disposed) return
      void this.bootInitialize()
    }, BOOT_INIT_DELAY_MS)
    if (typeof this.bootTimer.unref === 'function') this.bootTimer.unref()

    this.ctx.effect(() => () => this.stop(), 'memory-manager: lifecycle')
  }

  stop() {
    this.disposed = true
    if (this.bootTimer) {
      clearTimeout(this.bootTimer)
      this.bootTimer = null
    }
    if (this.sweepTimer) {
      clearTimeout(this.sweepTimer)
      this.sweepTimer = null
    }
    if (this.prewarmTimer) {
      clearTimeout(this.prewarmTimer)
      this.prewarmTimer = null
    }
    for (const timer of this.archiveTimers) {
      clearTimeout(timer)
    }
    this.archiveTimers.clear()
  }

  async bootInitialize() {
    try {
      await this.ensureDiskStats(true)
      await this.refreshSchedulesAndPrewarm('startup')
      if (this.config.enabled && this.config.autoSortWorkspaces) {
        await this.reorderWorkspaces('startup')
      }
      this.recordAudit('startup', 'Memory Manager initialized')
    } catch (err) {
      this.recordAudit('error', `Startup init warning: ${String(err?.message || err)}`)
    }
  }

  patchAgentLoop(childCtx, agentLoop) {
    if (!agentLoop || typeof agentLoop !== 'object') return
    const controller = this
    const origCreate = typeof agentLoop.createAgent === 'function' ? agentLoop.createAgent : null
    const origResume = typeof agentLoop.resume === 'function' ? agentLoop.resume : null
    if (!origCreate && !origResume) return

    const wrap = (origFn, source) =>
      function wrappedAgentFactory(...args) {
        const result = origFn.apply(this, args)
        return Promise.resolve(result).then((handle) => {
          try {
            if (handle && handle.agent && typeof handle.dispose === 'function') {
              const sid = handle.agent.id || handle.agent.session?.id
              if (sid) {
                controller.trackHandle(sid, handle.dispose, source, handle.agent)
              }
            }
          } catch {}
          return handle
        })
      }

    childCtx.effect(() => {
      const hadOwnCreate = Object.prototype.hasOwnProperty.call(agentLoop, 'createAgent')
      const hadOwnResume = Object.prototype.hasOwnProperty.call(agentLoop, 'resume')
      if (origCreate) agentLoop.createAgent = wrap(origCreate, 'create')
      if (origResume) agentLoop.resume = wrap(origResume, 'resume')
      controller.recordAudit('hook', 'Attached AgentHandle lifecycle tracker')
      return () => {
        try {
          if (origCreate) {
            if (hadOwnCreate) agentLoop.createAgent = origCreate
            else delete agentLoop.createAgent
          }
          if (origResume) {
            if (hadOwnResume) agentLoop.resume = origResume
            else delete agentLoop.resume
          }
        } catch {}
      }
    }, 'memory-manager: agentLoop tracker')
  }

  patchAgentsService(childCtx, agentsSvc) {
    if (!agentsSvc || typeof agentsSvc !== 'object') return
    const controller = this
    const origCreate = typeof agentsSvc.create === 'function' ? agentsSvc.create : null
    const origResume = typeof agentsSvc.resume === 'function' ? agentsSvc.resume : null
    if (!origCreate && !origResume) return

    const wrap = (origFn, source) =>
      function wrappedAgentsMethod(...args) {
        const result = origFn.apply(this, args)
        return Promise.resolve(result).then((handle) => {
          try {
            if (handle && handle.agent && typeof handle.dispose === 'function') {
              const sid = handle.agent.id || handle.agent.session?.id
              if (sid) {
                controller.trackHandle(sid, handle.dispose, source, handle.agent)
              }
            }
          } catch {}
          return handle
        })
      }

    childCtx.effect(() => {
      const hadOwnCreate = Object.prototype.hasOwnProperty.call(agentsSvc, 'create')
      const hadOwnResume = Object.prototype.hasOwnProperty.call(agentsSvc, 'resume')
      if (origCreate) agentsSvc.create = wrap(origCreate, 'agents:create')
      if (origResume) agentsSvc.resume = wrap(origResume, 'agents:resume')
      controller.recordAudit('hook', 'Attached Agents service lifecycle tracker')
      return () => {
        try {
          if (origCreate) {
            if (hadOwnCreate) agentsSvc.create = origCreate
            else delete agentsSvc.create
          }
          if (origResume) {
            if (hadOwnResume) agentsSvc.resume = origResume
            else delete agentsSvc.resume
          }
        } catch {}
      }
    }, 'memory-manager: agents tracker')
  }

  patchSessionController(childCtx, sessionCtrl) {
    if (!sessionCtrl || typeof sessionCtrl !== 'object') return
    const controller = this
    const origFollow = typeof sessionCtrl.follow === 'function' ? sessionCtrl.follow : null
    if (!origFollow) return

    const extractFollowSessionId = (req) => {
      if (!req || typeof req !== 'object') return ''
      const addr = req.address
      if (addr && typeof addr === 'object') {
        if (typeof addr.sessionId === 'string' && addr.sessionId) return addr.sessionId
        if (typeof addr.parentSessionId === 'string' && addr.parentSessionId) return addr.parentSessionId
        if (typeof addr.id === 'string' && addr.id) return addr.id
      }
      if (typeof req.sessionId === 'string' && req.sessionId) return req.sessionId
      return ''
    }

    const incFollower = (sid) => {
      if (!sid) return
      controller.activeFollowers.set(sid, (controller.activeFollowers.get(sid) || 0) + 1)
      if (controller.isSessionLive(sid)) {
        controller.touchSession(sid)
      }
    }

    const decFollower = (sid) => {
      if (!sid) return
      const next = (controller.activeFollowers.get(sid) || 0) - 1
      if (next <= 0) controller.activeFollowers.delete(sid)
      else controller.activeFollowers.set(sid, next)
    }

    const wrappedFollow = function wrappedSessionFollow(request, signal, ...rest) {
      const sid = extractFollowSessionId(request)
      const iterable = origFollow.call(this, request, signal, ...rest)
      if (!sid || !iterable || typeof iterable[Symbol.asyncIterator] !== 'function') {
        return iterable
      }
      let released = false
      const release = () => {
        if (released) return
        released = true
        decFollower(sid)
        try {
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', release)
          }
        } catch {}
      }
      incFollower(sid)
      if (signal && signal.aborted) {
        release()
        return iterable
      }
      try {
        if (signal && typeof signal.addEventListener === 'function') {
          signal.addEventListener('abort', release, { once: true })
        }
      } catch {}

      async function* trackedStream() {
        try {
          for await (const frame of iterable) {
            yield frame
          }
        } finally {
          release()
        }
      }
      return trackedStream()
    }

    childCtx.effect(() => {
      const hadOwnFollow = Object.prototype.hasOwnProperty.call(sessionCtrl, 'follow')
      sessionCtrl.follow = wrappedFollow
      controller.recordAudit('hook', 'Attached SessionController active-follower tracker')
      return () => {
        try {
          if (hadOwnFollow) sessionCtrl.follow = origFollow
          else delete sessionCtrl.follow
        } catch {}
      }
    }, 'memory-manager: follow tracker')
  }

  trackHandle(sessionId, dispose, source, agent = null) {
    const now = Date.now()
    const prev = this.trackedAgents.get(sessionId)
    this.trackedAgents.set(sessionId, {
      sessionId,
      dispose,
      agent: agent || prev?.agent || null,
      activatedAt: prev?.activatedAt ?? now,
      lastActiveAt: now,
      lastBusyAt: prev?.lastBusyAt ?? 0,
      source: source || prev?.source || 'resume',
    })
    void this.promoteWorkspaceForSession(sessionId, 'session-activated')
  }

  touchSession(sessionId, options = {}) {
    if (!sessionId) return
    const now = Date.now()
    const markBusy = Boolean(options?.busy)
    const existing = this.trackedAgents.get(sessionId)
    if (existing) {
      existing.lastActiveAt = now
      if (markBusy) existing.lastBusyAt = now
    } else {
      this.trackedAgents.set(sessionId, {
        sessionId,
        dispose: null,
        agent: null,
        activatedAt: now,
        lastActiveAt: now,
        lastBusyAt: markBusy ? now : 0,
        source: 'external',
      })
    }
  }

  registerEventListeners() {
    const listen = (event, handler) => {
      try {
        this.ctx.effect(() => this.ctx.on(event, handler), `memory-manager: on(${event})`)
      } catch {}
    }

    listen('session/event', (session, ev) => {
      if (session?.id) {
        const type = String(ev?.type || '')
        const isWorkEv =
          type.startsWith('turn/') ||
          type.startsWith('step/') ||
          type.startsWith('tool/') ||
          type.startsWith('job/') ||
          type.startsWith('compaction/') ||
          type.startsWith('assistant/')
        this.touchSession(session.id, { busy: isWorkEv })
      }
    })

    listen('agent/created', ({ agent }) => {
      if (agent?.id) {
        this.touchSession(agent.id)
        const tracked = this.trackedAgents.get(agent.id)
        if (tracked && !tracked.agent) tracked.agent = agent
        void this.promoteWorkspaceForSession(agent.id, 'agent-created')
      }
    })

    listen('agent/status', ({ agent, status }) => {
      if (!agent?.id) return
      // Both entering running and finishing a run refresh lastBusyAt so post-work cooldown starts at idle transition
      this.touchSession(agent.id, { busy: true })
      const tracked = this.trackedAgents.get(agent.id)
      if (tracked && !tracked.agent) tracked.agent = agent
      if (status === 'running') {
        void this.promoteWorkspaceForSession(agent.id, 'agent-running')
      }
    })

    listen('agent/disposed', ({ agent }) => {
      const sid = agent?.id
      if (sid && !this.svcOf('sessions')?.get(sid)) {
        this.trackedAgents.delete(sid)
      }
    })

    listen('session/disposed', (session) => {
      if (session?.id) {
        this.trackedAgents.delete(session.id)
      }
    })

    listen('schedule/changed', () => {
      void this.refreshSchedulesAndPrewarm('schedule-changed')
    })

    listen('workspace/session-archived', ({ sessionId }) => {
      if (!sessionId || !this.config.enabled || !this.config.autoEvictOnArchive) return
      const timer = setTimeout(() => {
        this.archiveTimers.delete(timer)
        if (this.disposed) return
        void this.evictSession(sessionId, 'archived', { ignoreIdleAge: true })
      }, 1500)
      if (typeof timer.unref === 'function') timer.unref()
      this.archiveTimers.add(timer)
    })
  }

  scheduleNextSweep() {
    if (this.sweepTimer) {
      clearTimeout(this.sweepTimer)
      this.sweepTimer = null
    }
    if (this.disposed) return
    const ms = Math.max(10_000, this.config.checkIntervalSec * 1000)
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null
      void this.runSweep('timer').finally(() => {
        this.scheduleNextSweep()
      })
    }, ms)
    if (typeof this.sweepTimer.unref === 'function') this.sweepTimer.unref()
  }

  async ensureDiskStats(force = false) {
    const now = Date.now()
    if (!force && this.diskStatsAt > 0 && now - this.diskStatsAt < DISK_STAT_TTL_MS) {
      return this.diskStats
    }
    if (this.diskStatsPromise) return this.diskStatsPromise
    this.diskStatsPromise = scanSessionDiskStats()
      .then((map) => {
        this.diskStats = map
        this.diskStatsAt = Date.now()
        return map
      })
      .catch(() => this.diskStats)
      .finally(() => {
        this.diskStatsPromise = null
      })
    return this.diskStatsPromise
  }

  async fetchSchedules(force = false) {
    const now = Date.now()
    if (!force && this.cachedSchedulesAt > 0 && now - this.cachedSchedulesAt < 10_000) {
      return this.cachedSchedules
    }
    let items = null
    try {
      const sched = this.svcOf('schedule')
      if (sched && typeof sched.catalog === 'function') {
        items = await sched.catalog()
      } else if (sched && typeof sched.list === 'function') {
        const res = await sched.list({ limit: 500 })
        if (Array.isArray(res?.items)) items = res.items
      }
    } catch {}
    if (!Array.isArray(items)) {
      items = readSchedulesFromDiskFallback()
    }
    this.cachedSchedules = items
    this.cachedSchedulesAt = Date.now()
    return items
  }

  buildScheduleSessionIndex(tasks) {
    const bySession = new Map() // sessionId -> { nextAtMs, executionActive, tasks: [] }
    for (const task of tasks) {
      if (!task || task.status !== 'active') continue
      const sid = extractTargetSessionId(task)
      if (!sid) continue
      const scheduledMs = task.scheduledAt ? Date.parse(task.scheduledAt) : NaN
      let rec = bySession.get(sid)
      if (!rec) {
        rec = { sessionId: sid, nextAtMs: Infinity, executionActive: false, tasks: [] }
        bySession.set(sid, rec)
      }
      if (task.executionActive === true) rec.executionActive = true
      if (Number.isFinite(scheduledMs) && scheduledMs < rec.nextAtMs) {
        rec.nextAtMs = scheduledMs
      }
      rec.tasks.push({
        id: task.id,
        title: task.title || task.id,
        kind: task.kind || '',
        scheduledAt: task.scheduledAt || '',
        scheduledMs: Number.isFinite(scheduledMs) ? scheduledMs : null,
        executionActive: task.executionActive === true,
      })
    }
    return bySession
  }

  async refreshSchedulesAndPrewarm(trigger = 'refresh') {
    const tasks = await this.fetchSchedules(true)
    const index = this.buildScheduleSessionIndex(tasks)
    await this.armPrewarmTimers(index, trigger)
    return index
  }

  async armPrewarmTimers(scheduleIndex, trigger = 'timer') {
    if (this.prewarmTimer) {
      clearTimeout(this.prewarmTimer)
      this.prewarmTimer = null
    }
    this.nextPrewarmAt = null
    if (this.disposed || !this.config.enabled) return

    const now = Date.now()
    const leadMs = this.config.prewarmLeadSec * 1000
    const dueNow = []
    let earliestPrewarmMs = Infinity

    for (const [sid, info] of scheduleIndex.entries()) {
      if (!Number.isFinite(info.nextAtMs)) continue
      const prewarmAt = info.nextAtMs - leadMs
      const isLive = Boolean(this.svcOf('agents')?.get(sid) || this.svcOf('sessions')?.get(sid))
      // If scheduled time is imminent (within lead window or slightly overdue within 30s) and session is cold, prewarm now.
      if (prewarmAt <= now + 1500 && info.nextAtMs >= now - 30_000) {
        if (!isLive) {
          dueNow.push({ sid, nextAtMs: info.nextAtMs })
        } else {
          // Keep it protected through execution
          const prev = this.prewarmedUntil.get(sid) || 0
          this.prewarmedUntil.set(sid, Math.max(prev, info.nextAtMs + 120_000))
        }
      } else if (prewarmAt > now) {
        if (prewarmAt < earliestPrewarmMs) {
          earliestPrewarmMs = prewarmAt
        }
      }
    }

    for (const item of dueNow) {
      void this.prewarmSession(item.sid, item.nextAtMs, `auto:${trigger}`)
    }

    if (Number.isFinite(earliestPrewarmMs)) {
      this.nextPrewarmAt = earliestPrewarmMs
      const delay = Math.max(1000, Math.min(earliestPrewarmMs - Date.now(), PREWARM_POLL_CAP_MS, MAX_TIMER_DELAY_MS))
      this.prewarmTimer = setTimeout(() => {
        this.prewarmTimer = null
        if (this.disposed) return
        void this.refreshSchedulesAndPrewarm('prewarm-timer')
      }, delay)
      if (typeof this.prewarmTimer.unref === 'function') this.prewarmTimer.unref()
    }
  }

  async prewarmSession(sessionId, scheduledAtMs = null, reason = 'manual') {
    if (!sessionId || this.prewarmInFlight.has(sessionId)) {
      return { ok: false, skipped: 'in-flight' }
    }
    const alreadyLive = Boolean(this.svcOf('agents')?.get(sessionId))
    const guardUntil = Math.max(Date.now() + 180_000, (scheduledAtMs || Date.now()) + 120_000)
    this.prewarmedUntil.set(sessionId, guardUntil)
    if (alreadyLive) {
      this.touchSession(sessionId)
      return { ok: true, alreadyLive: true }
    }
    const controller = this.svcOf('sessionController')
    if (!controller || typeof controller.resolveAgent !== 'function') {
      return { ok: false, error: 'sessionController unavailable' }
    }
    this.prewarmInFlight.add(sessionId)
    try {
      const res = await controller.resolveAgent(sessionId)
      if (res && 'error' in res) {
        this.recordAudit('prewarm-failed', `Prewarm failed for ${sessionId}: ${res.error?.message || res.error}`, { sessionId, reason })
        return { ok: false, error: String(res.error?.message || res.error) }
      }
      this.stats.prewarmedCount += 1
      this.touchSession(sessionId)
      this.recordAudit('prewarm', `Prewarmed scheduled session ${sessionId} (${reason})`, {
        sessionId,
        reason,
        scheduledAt: scheduledAtMs ? new Date(scheduledAtMs).toISOString() : null,
      })
      return { ok: true, prewarmed: true }
    } catch (err) {
      this.recordAudit('prewarm-failed', `Prewarm error for ${sessionId}: ${String(err?.message || err)}`, { sessionId, reason })
      return { ok: false, error: String(err?.message || err) }
    } finally {
      this.prewarmInFlight.delete(sessionId)
    }
  }

  hasRunningJobsForSession(sessionId) {
    if (!sessionId) return false
    try {
      const jobs = this.svcOf('jobs')
      if (!jobs || typeof jobs.list !== 'function') return false
      // Official DSH JobRegistry contract: jobs.list(owner: SessionId) -> JobView[] where job.owner === owner
      let list = []
      try {
        list = jobs.list(sessionId) || []
      } catch {
        list = jobs.list() || []
      }
      for (const j of list) {
        if (!j) continue
        const st = j.status
        if (st !== 'running' && st !== 'stopping' && st !== 'starting' && st !== 'queued') continue
        const owner = j.owner || j.sessionId || j.callerSessionId || j.ownerSessionId
        if (owner === sessionId) return true
      }
    } catch {}
    return false
  }

  hasRunningDescendantSubagent(sessionId) {
    if (!sessionId) return false
    try {
      // 1. Check subagents service resident / materializing activations (covers both in-process & out-of-process children)
      const subSvc = this.svcOf('subagents')
      const mgr = subSvc?.manager || subSvc
      if (mgr) {
        const resident = mgr.resident
        if (resident && typeof resident.values === 'function') {
          for (const act of resident.values()) {
            if (!act) continue
            const isRelated =
              act.childId === sessionId ||
              act.root?.id === sessionId ||
              (Array.isArray(act.ancestors) && act.ancestors.includes(sessionId))
            if (!isRelated) continue
            if (act.kind === 'external') return true
            if (act.kind === 'local' && act.handle?.agent && this.isAgentBusySync(act.handle.agent)) return true
            if (!act.kind) return true
          }
        }
        const mats = mgr.materializations
        if (mats && typeof mats[Symbol.iterator] === 'function') {
          for (const item of mats) {
            if (item && (item.root?.id === sessionId || item.childId === sessionId)) return true
          }
        }
      }

      // 2. Fallback: traverse live sessions/agents parentSession chain
      const agentsSvc = this.svcOf('agents')
      const sessionsSvc = this.svcOf('sessions')
      const liveSessions = sessionsSvc && typeof sessionsSvc.list === 'function' ? sessionsSvc.list() : []
      const parentOf = new Map()
      for (const s of liveSessions) {
        if (s?.id && s?.header?.parentSession) {
          parentOf.set(s.id, s.header.parentSession)
        }
      }
      const isDescendant = (childId) => {
        let cur = childId
        const seen = new Set()
        while (cur && !seen.has(cur)) {
          seen.add(cur)
          const p = parentOf.get(cur)
          if (!p) return false
          if (p === sessionId) return true
          cur = p
        }
        return false
      }
      const allAgents = agentsSvc && typeof agentsSvc.list === 'function' ? agentsSvc.list() : []
      for (const ag of allAgents) {
        if (!ag || ag.id === sessionId) continue
        const cid = ag.id || ag.session?.id
        if (!cid) continue
        if (ag.session?.header?.parentSession && !parentOf.has(cid)) {
          parentOf.set(cid, ag.session.header.parentSession)
        }
        if (!isDescendant(cid)) continue
        if (this.isAgentBusySync(ag)) return true
      }
    } catch {}
    return false
  }

  isAgentBusySync(agent) {
    if (!agent || typeof agent !== 'object') return false
    if (agent.status && agent.status !== 'idle') return true
    if (agent.phase && typeof agent.phase === 'object' && agent.phase.kind && agent.phase.kind !== 'idle') return true
    if (agent.inbox) {
      if (agent.inbox.hasPending === true) return true
      const nextTurn = Array.isArray(agent.inbox.nextTurn) ? agent.inbox.nextTurn.length : 0
      const nextStep = Array.isArray(agent.inbox.nextStep) ? agent.inbox.nextStep.length : 0
      if (nextTurn > 0 || nextStep > 0) return true
    }
    return false
  }

  inspectActiveWorkSync(sessionId) {
    const reasons = []
    if (!sessionId) return reasons
    const agentsSvc = this.svcOf('agents')
    const tracked = this.trackedAgents.get(sessionId)
    const agent = agentsSvc?.get(sessionId) || tracked?.agent
    if (agent) {
      if (agent.status && agent.status !== 'idle') {
        reasons.push('running')
      } else if (agent.phase && typeof agent.phase === 'object' && agent.phase.kind && agent.phase.kind !== 'idle') {
        reasons.push(agent.phase.kind === 'maintenance' ? 'agent-maintenance' : `agent-${agent.phase.kind}`)
      }
      if (agent.inbox) {
        const nextTurn = Array.isArray(agent.inbox.nextTurn) ? agent.inbox.nextTurn.length : 0
        const nextStep = Array.isArray(agent.inbox.nextStep) ? agent.inbox.nextStep.length : 0
        if (agent.inbox.hasPending === true || nextTurn > 0 || nextStep > 0) {
          reasons.push('inbox-queued')
        }
      }
    } else if (!agentsSvc && this.svcOf('sessions')?.get(sessionId)) {
      // Fail-safe: if we cannot inspect agent status at all, never assume it is idle
      reasons.push('agent-unverified')
    }
    if (this.hasRunningJobsForSession(sessionId)) {
      reasons.push('job-running')
    }
    if (this.hasRunningDescendantSubagent(sessionId)) {
      reasons.push('subagent-running')
    }
    const hb = this.getAggregatedHeartbeat()
    if (hb.fresh && hb.pendingSessionIds.has(sessionId)) {
      reasons.push('pending-interaction')
    }
    return [...new Set(reasons)]
  }

  async inspectActiveWork(sessionId) {
    const reasons = new Set(this.inspectActiveWorkSync(sessionId))
    // Authoritative DSH waterfall: captures active turns (incl. pending approval / ask_user_question),
    // running subagent descendants, running/stopping background jobs, and any plugin-registered activities.
    try {
      if (this.ctx && typeof this.ctx.waterfall === 'function') {
        const activities = await this.ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
        if (Array.isArray(activities)) {
          for (const entry of activities) {
            if (!entry || !entry.kind) continue
            if (entry.kind === 'schedule') continue // handled separately via scheduleIdleEvict + prewarm
            if (entry.kind === 'turn') reasons.add('running')
            else if (entry.kind === 'subagent') reasons.add('subagent-running')
            else if (entry.kind === 'job') reasons.add('job-running')
            else reasons.add(`activity:${entry.kind}`)
          }
        }
      }
    } catch {}
    return [...reasons]
  }

  evaluateProtection(sessionId, context) {
    const reasons = []
    const add = (r) => {
      if (r && !reasons.includes(r)) reasons.push(r)
    }
    const now = context.now || Date.now()
    const session = this.svcOf('sessions')?.get(sessionId)
    const tracked = this.trackedAgents.get(sessionId)

    if (!tracked || typeof tracked.dispose !== 'function') {
      add('untracked')
    }
    const workReasons = Array.isArray(context.activeWorkReasons)
      ? context.activeWorkReasons
      : this.inspectActiveWorkSync(sessionId)
    for (const r of workReasons) add(r)

    if (session?.header?.origin === 'subagent') {
      add('subagent')
    }
    if ((this.activeFollowers.get(sessionId) || 0) > 0) {
      add('client-following')
    }
    const hb = context.heartbeat || this.getAggregatedHeartbeat(now)
    if (hb.fresh && (hb.activeSessionId === sessionId || hb.activeSessionIds.has(sessionId))) {
      add('active-view')
    }
    if (hb.fresh && hb.pendingSessionIds.has(sessionId)) {
      add('pending-interaction')
    }
    if (this.state.pinnedSessions.includes(sessionId)) {
      add('pinned-ram')
    }
    const prewarmUntil = this.prewarmedUntil.get(sessionId) || 0
    if (prewarmUntil > now) {
      add('schedule-prewarmed')
    }
    const schedInfo = context.scheduleIndex.get(sessionId)
    if (schedInfo) {
      if (schedInfo.executionActive) {
        add('schedule-running')
      } else if (!this.config.scheduleIdleEvict) {
        add('schedule-pinned')
      } else if (Number.isFinite(schedInfo.nextAtMs)) {
        const gapMs = schedInfo.nextAtMs - now
        const guardMs = (this.config.prewarmLeadSec + this.config.scheduleMinGapSec) * 1000
        if (gapMs <= guardMs) {
          add('schedule-soon')
        }
      }
    }
    if (tracked && !context.ignoreMinLive && now - tracked.activatedAt < this.config.minLiveSeconds * 1000) {
      add('grace-period')
    }
    if (tracked && tracked.lastBusyAt > 0 && !context.ignoreMinLive) {
      const postWorkCooldownMs = Math.max(this.config.minLiveSeconds * 1000, this.config.highIdleEvictMinutes * 60_000)
      if (now - tracked.lastBusyAt < postWorkCooldownMs) {
        add('recent-work')
      }
    }
    return reasons
  }

  buildColdSummaryFromLive(session) {
    const header = session.header
    let asOfSeq = typeof session.seq === 'number' ? Math.max(-1, session.seq - 1) : -1
    let values = {}
    let updatedAt = header.createdAt || Date.now()
    let blank = false

    // 1. Primary: snapshot all summary keys from live sessionProjections
    try {
      const sp = this.svcOf('sessionProjections')
      if (sp && typeof sp.summaryKeys === 'function' && typeof sp.snapshot === 'function') {
        const keys = sp.summaryKeys()
        const snap = sp.snapshot(session, keys)
        if (snap && snap.values && Object.keys(snap.values).length > 0) {
          values = { ...snap.values }
          if (typeof snap.asOfSeq === 'number') asOfSeq = snap.asOfSeq
        }
      }
    } catch (err) {
      // Narrow fallback: an unrelated projection key throwing must never nuke sidebar title/metadata
      try {
        const sp = this.svcOf('sessionProjections')
        if (sp && typeof sp.snapshot === 'function') {
          const snap = sp.snapshot(session, ['title', 'sessionListMetadata'])
          if (snap && snap.values && Object.keys(snap.values).length > 0) {
            values = { ...snap.values }
            if (typeof snap.asOfSeq === 'number') asOfSeq = snap.asOfSeq
          }
        }
      } catch {}
      this.recordAudit('warn', `Full summary snapshot fallback for ${header.id}: ${String(err?.message || err)}`, {
        sessionId: header.id,
      })
    }

    // 2. Fallback for missing title: live sessionTitle service -> persisted sessionProjectionCache
    if (typeof values.title !== 'string' || !values.title.trim()) {
      try {
        const st = this.svcOf('sessionTitle')
        if (st && typeof st.get === 'function') {
          const tv = st.get(session)
          const resolved = typeof tv === 'string' ? tv.trim() : typeof tv?.title === 'string' ? tv.title.trim() : ''
          if (resolved) values.title = resolved
        }
      } catch {}
    }

    if (typeof values.title !== 'string' || !values.title.trim() || !values.sessionListMetadata) {
      try {
        const cache = this.svcOf('sessionProjectionCache')
        const sp = this.svcOf('sessionProjections')
        const keys = sp && typeof sp.summaryKeys === 'function' ? sp.summaryKeys() : ['title', 'sessionListMetadata']
        const cached =
          (cache && typeof cache.cachedSnapshot === 'function' ? cache.cachedSnapshot(header, keys) : undefined) ||
          (cache && typeof cache.cachedPredecessorTitle === 'function' ? cache.cachedPredecessorTitle(header) : undefined)
        if (cached && cached.values) {
          if ((typeof values.title !== 'string' || !values.title.trim()) && typeof cached.values.title === 'string' && cached.values.title.trim()) {
            values.title = cached.values.title.trim()
          }
          if (!values.sessionListMetadata && cached.values.sessionListMetadata) {
            values.sessionListMetadata = cached.values.sessionListMetadata
          }
          if (asOfSeq < 0 && typeof cached.asOfSeq === 'number') {
            asOfSeq = cached.asOfSeq
          }
        }
      } catch {}
    }

    const meta = values.sessionListMetadata
    if (meta && typeof meta === 'object') {
      if (typeof meta.blank === 'boolean') blank = meta.blank
      if (typeof meta.lastPromptAt === 'number' && meta.lastPromptAt > updatedAt) {
        updatedAt = meta.lastPromptAt
      }
    }

    // Match ApiSessionList.summarizeCold(): cold rows carry `kind: 'cached'` hints so a later live open cleanly supersedes them.
    const projections = Object.keys(values).length > 0 ? { kind: 'cached', asOfSeq, values } : undefined

    return {
      sessionId: header.id,
      updatedAt,
      agentAvailable: false,
      formatStatus: 'current',
      running: false,
      blank,
      ...(header.parentSession !== undefined ? { parentSessionId: header.parentSession } : {}),
      ...(header.origin !== undefined ? { origin: header.origin } : {}),
      ...(header.cwd !== undefined ? { cwd: header.cwd } : {}),
      ...(projections !== undefined ? { projections } : {}),
    }
  }

  async evictSession(sessionId, reason = 'idle', options = {}) {
    if (!sessionId || this.evicting.has(sessionId)) {
      return { ok: false, skipped: 'already-evicting' }
    }
    const sessionsSvc = this.svcOf('sessions')
    const agentsSvc = this.svcOf('agents')
    const session = sessionsSvc?.get(sessionId)
    const agent = agentsSvc?.get(sessionId)
    if (!session && !agent) {
      this.trackedAgents.delete(sessionId)
      return { ok: false, skipped: 'not-live' }
    }
    const tracked = this.trackedAgents.get(sessionId)
    if (!tracked || typeof tracked.dispose !== 'function') {
      return { ok: false, error: 'Session handle is not tracked for safe disposal (started before Memory Manager)' }
    }

    const activeWorkReasons = await this.inspectActiveWork(sessionId)
    const hardReasons = activeWorkReasons.filter(isHardWorkReason)
    if (hardReasons.length > 0) {
      return { ok: false, skipped: hardReasons.join(',') }
    }

    const tasks = await this.fetchSchedules(false)
    const scheduleIndex = this.buildScheduleSessionIndex(tasks)
    if (scheduleIndex.get(sessionId)?.executionActive) {
      return { ok: false, skipped: 'schedule-running' }
    }

    if (!options.force) {
      const reasons = this.evaluateProtection(sessionId, {
        now: Date.now(),
        scheduleIndex,
        activeWorkReasons,
        ignoreMinLive: Boolean(options.ignoreIdleAge),
      })
      if (reasons.length > 0) {
        return { ok: false, skipped: reasons.join(',') }
      }
    }

    this.evicting.add(sessionId)
    const coldSummary = session ? this.buildColdSummaryFromLive(session) : null
    const rssBefore = process.memoryUsage().rss
    try {
      // Final atomic pre-dispose recheck right before calling dispose() to prevent TOCTOU races
      const finalWork = await this.inspectActiveWork(sessionId)
      const finalSync = this.inspectActiveWorkSync(sessionId)
      const finalHard = [...new Set([...finalWork, ...finalSync])].filter(isHardWorkReason)
      if (finalHard.length > 0) {
        return { ok: false, skipped: finalHard.join(',') }
      }
      if (!options.force && (this.activeFollowers.get(sessionId) || 0) > 0) {
        return { ok: false, skipped: 'client-following' }
      }

      await tracked.dispose()
      this.trackedAgents.delete(sessionId)
      this.stats.evictedCount += 1

      // Re-publish as cold summary so sidebar retains the row & title instead of dropping or turning "Untitled"
      if (coldSummary && coldSummary.cwd && coldSummary.origin !== 'subagent') {
        try {
          const sp = this.svcOf('sessionPersistence')
          const statRes = sp && typeof sp.stat === 'function' ? await sp.stat(sessionId).catch(() => null) : true
          if (statRes) {
            // Post-dispose safety net: if pre-dispose title was absent, recover from flushed projection cache
            const hasTitle = typeof coldSummary.projections?.values?.title === 'string' && coldSummary.projections.values.title.trim() !== ''
            if (!hasTitle) {
              try {
                const header = (statRes && typeof statRes === 'object' && statRes.header) || session?.header
                const cache = this.svcOf('sessionProjectionCache')
                const spReg = this.svcOf('sessionProjections')
                const keys = spReg && typeof spReg.summaryKeys === 'function' ? spReg.summaryKeys() : ['title', 'sessionListMetadata']
                const cached =
                  header && cache
                    ? (typeof cache.cachedSnapshot === 'function' ? cache.cachedSnapshot(header, keys) : undefined) ||
                      (typeof cache.cachedPredecessorTitle === 'function' ? cache.cachedPredecessorTitle(header) : undefined)
                    : undefined
                if (cached?.values && Object.keys(cached.values).length > 0) {
                  coldSummary.projections = {
                    kind: 'cached',
                    asOfSeq: typeof cached.asOfSeq === 'number' ? cached.asOfSeq : coldSummary.projections?.asOfSeq ?? -1,
                    values: { ...(coldSummary.projections?.values || {}), ...cached.values },
                  }
                }
              } catch {}
            }
            this.ctx.emit('api-session/added', coldSummary)
          }
        } catch {}
      }

      const rssAfter = process.memoryUsage().rss
      this.recordAudit('evict', `Unloaded ${sessionId} (${reason})`, {
        sessionId,
        reason,
        rssBeforeMb: mbOf(rssBefore),
        rssAfterMb: mbOf(rssAfter),
      })
      return { ok: true, sessionId, reason, rssBeforeMb: mbOf(rssBefore), rssAfterMb: mbOf(rssAfter) }
    } catch (err) {
      this.recordAudit('evict-error', `Failed unloading ${sessionId}: ${String(err?.message || err)}`, { sessionId, reason })
      return { ok: false, error: String(err?.message || err) }
    } finally {
      this.evicting.delete(sessionId)
    }
  }

  clearColdReadCache() {
    let cleared = 0
    try {
      const sq = this.svcOf('sessionQuery')
      const cache = sq?._observations?.cache
      if (cache && typeof cache.entries === 'function') {
        for (const [id, entry] of [...cache.entries()]) {
          if (entry && entry.refs === 0) {
            cache.delete(id)
            cleared += 1
          }
        }
      }
    } catch {}
    if (cleared > 0) {
      this.stats.coldCacheClearedCount += cleared
      this.recordAudit('cache-clear', `Cleared ${cleared} unpinned cold-read cache entries`, { cleared })
    }
    return cleared
  }

  async runSweep(trigger = 'timer') {
    if (this.disposed || this.sweepRunning) return { skipped: 'busy' }
    this.sweepRunning = true
    const now = Date.now()
    try {
      await this.ensureDiskStats(false)
      const tasks = await this.fetchSchedules(trigger === 'manual')
      const scheduleIndex = this.buildScheduleSessionIndex(tasks)
      await this.armPrewarmTimers(scheduleIndex, trigger)

      // Prune expired prewarm markers
      for (const [sid, until] of this.prewarmedUntil.entries()) {
        if (until <= now) this.prewarmedUntil.delete(sid)
      }

      const mem = getMemoryStats(this.config)
      const evicted = []
      let coldCleared = 0

      const sessionsSvc = this.svcOf('sessions')
      const hasLiveList = Boolean(sessionsSvc && typeof sessionsSvc.list === 'function')
      const liveSessions = hasLiveList ? sessionsSvc.list() : []
      if (hasLiveList) {
        const liveIdSet = new Set(liveSessions.map((s) => s?.id).filter(Boolean))
        const agentsSvc = this.svcOf('agents')
        for (const sid of [...this.trackedAgents.keys()]) {
          if (liveIdSet.has(sid) || this.evicting.has(sid) || this.prewarmInFlight.has(sid)) continue
          if (agentsSvc && typeof agentsSvc.get === 'function' && agentsSvc.get(sid)) continue
          this.trackedAgents.delete(sid)
        }
      }

      if (this.config.enabled) {
        const archivedSet = new Set(this.svcOf('workspaceRegistry')?.archivedSessionIds || [])
        const hb = this.getAggregatedHeartbeat(now)

        const candidates = []
        for (const s of liveSessions) {
          const sid = s.id
          if (!this.trackedAgents.has(sid)) {
            this.touchSession(sid)
          }
          const tracked = this.trackedAgents.get(sid)
          const activeWorkReasons = await this.inspectActiveWork(sid)
          const reasons = this.evaluateProtection(sid, {
            now,
            scheduleIndex,
            activeWorkReasons,
            heartbeat: hb,
            // Never bypass minLiveSeconds just because RSS is high — only archived sessions bypass grace period
            ignoreMinLive: archivedSet.has(sid),
          })
          // Continuously refresh activity timestamp while a session is actively working or open in UI,
          // so a long-running tool/turn never accumulates fake idle age and gets evicted right when it finishes.
          const isWorkingNow = activeWorkReasons.length > 0 || reasons.includes('schedule-running')
          const isViewedNow =
            reasons.includes('client-following') ||
            reasons.includes('active-view') ||
            reasons.includes('pending-interaction')
          if (isWorkingNow || isViewedNow) {
            this.touchSession(sid, { busy: isWorkingNow })
          }
          if (reasons.length > 0) continue

          const idleMs = Math.max(0, now - (tracked?.lastActiveAt ?? now))
          const diskBytes = this.diskStats.get(sid)?.bytes || 0
          const isArchived = archivedSet.has(sid)
          // Size-weighted LRU score: bigger + older idle sessions are evicted first under pressure
          const sizeWeight = 1 + diskBytes / (1024 * 1024)
          const score = (isArchived ? 1e9 : 0) + (idleMs / 60_000) * Math.sqrt(sizeWeight)
          candidates.push({ sid, idleMs, diskBytes, isArchived, score })
        }

        candidates.sort((a, b) => b.score - a.score)

        const idleLimitMs = (mem.level === 'normal' ? this.config.idleEvictMinutes : this.config.warnIdleEvictMinutes) * 60_000
        const highIdleLimitMs = Math.max(this.config.minLiveSeconds * 1000, this.config.highIdleEvictMinutes * 60_000)
        let remainingLive = liveSessions.length

        for (const cand of candidates) {
          let evictReason = null
          if (cand.isArchived && this.config.autoEvictOnArchive) {
            evictReason = 'archived'
          } else if (mem.level === 'high' && cand.idleMs >= highIdleLimitMs) {
            evictReason = 'high-rss'
          } else if (mem.level === 'warn' && cand.idleMs >= idleLimitMs) {
            evictReason = 'warn-rss-idle'
          } else if (cand.idleMs >= idleLimitMs) {
            evictReason = 'idle-timeout'
          } else if (remainingLive > this.config.maxLiveSessions && cand.idleMs >= highIdleLimitMs) {
            evictReason = 'max-live-cap'
          }

          if (!evictReason) continue
          const res = await this.evictSession(cand.sid, evictReason, { ignoreIdleAge: cand.isArchived })
          if (res.ok) {
            evicted.push(cand.sid)
            remainingLive -= 1
            // In warn mode, re-check if RSS already dropped back below warn threshold
            if (mem.level === 'warn' && remainingLive <= this.config.maxLiveSessions && mbOf(process.memoryUsage().rss) < this.config.warnRssMb) {
              break
            }
          }
        }

        if ((mem.level === 'warn' || mem.level === 'high') && this.config.autoClearColdCacheOnWarn) {
          coldCleared = this.clearColdReadCache()
        }
        if (mem.level === 'high' && typeof global.gc === 'function') {
          try {
            global.gc()
          } catch {}
        }
        if (this.config.autoSortWorkspaces) {
          await this.reorderWorkspaces(trigger)
        }
      }

      this.lastSweepAt = Date.now()
      this.lastSweepResult = {
        at: new Date(this.lastSweepAt).toISOString(),
        trigger,
        level: mem.level,
        rssMb: mem.rssMb,
        evictedCount: evicted.length,
        evicted,
        coldCleared,
      }
      return this.lastSweepResult
    } finally {
      this.sweepRunning = false
    }
  }

  getZeroUnpackTitleAndMeta(sessionId, header) {
    // Level 1: live session
    try {
      const live = this.svcOf('sessions')?.get(sessionId)
      if (live) {
        let title = ''
        const st = this.svcOf('sessionTitle')
        if (st && typeof st.get === 'function') {
          const tv = st.get(live)
          if (typeof tv === 'string') title = tv
          else if (tv && typeof tv.title === 'string') title = tv.title
        }
        let lastPromptAt = null
        let blank = false
        const sp = this.svcOf('sessionProjections')
        if (sp && typeof sp.snapshot === 'function') {
          const snap = sp.snapshot(live, ['title', 'sessionListMetadata'])
          if (!title) title = extractTitleFromProjectionValues(snap?.values)
          const meta = snap?.values?.sessionListMetadata
          if (meta) {
            if (typeof meta.lastPromptAt === 'number') lastPromptAt = meta.lastPromptAt
            if (typeof meta.blank === 'boolean') blank = meta.blank
          }
        }
        return { title, lastPromptAt, blank }
      }
    } catch {}

    // Level 2: persisted projection cache (zero log decompression)
    if (header) {
      try {
        const cache = this.svcOf('sessionProjectionCache')
        if (cache) {
          const snap =
            (typeof cache.cachedSnapshot === 'function' ? cache.cachedSnapshot(header, ['title', 'sessionListMetadata']) : undefined) ||
            (typeof cache.cachedPredecessorTitle === 'function' ? cache.cachedPredecessorTitle(header) : undefined)
          const values = snap?.values
          const title = extractTitleFromProjectionValues(values)
          const meta = values?.sessionListMetadata
          return {
            title,
            lastPromptAt: typeof meta?.lastPromptAt === 'number' ? meta.lastPromptAt : null,
            blank: typeof meta?.blank === 'boolean' ? meta.blank : false,
          }
        }
      } catch {}
    }

    return { title: '', lastPromptAt: null, blank: false }
  }

  async classifyWorkspaces() {
    const wr = this.svcOf('workspaceRegistry')
    if (!wr || typeof wr.list !== 'function') return []
    await this.ensureDiskStats(false)
    const tasks = await this.fetchSchedules(false)
    const scheduleIndex = this.buildScheduleSessionIndex(tasks)
    const keepaliveSessions = readKeepaliveSessionIds()
    const pinnedSessionSet = new Set(wr.pinnedSessionIds || [])
    const archivedSessionSet = new Set(wr.archivedSessionIds || [])
    const sessionsSvc = this.svcOf('sessions')
    const now = Date.now()
    const warmCutoff = now - this.config.warmWindowDays * 24 * 3600 * 1000

    // Clean expired manualAwake entries
    let stateChanged = false
    for (const [wid, until] of Object.entries(this.state.manualAwakeWorkspaces)) {
      if (typeof until !== 'number' || until <= now) {
        delete this.state.manualAwakeWorkspaces[wid]
        stateChanged = true
      }
    }
    if (stateChanged) savePersistedState(this.state)

    const workspaces = wr.list()
    const result = []
    for (const ws of workspaces) {
      const sids = [...(ws.sessionIds || [])]
      let liveCount = 0
      let scheduleCount = 0
      let keepaliveCount = 0
      let pinnedCount = 0
      let archivedCount = 0
      let totalBytes = 0
      let lastActiveAt = Date.parse(ws.updatedAt || ws.createdAt || '') || 0

      for (const sid of sids) {
        if (archivedSessionSet.has(sid)) archivedCount += 1
        const isLive = Boolean(sessionsSvc?.get(sid))
        if (isLive) {
          liveCount += 1
          const tracked = this.trackedAgents.get(sid)
          if (tracked && tracked.lastActiveAt > lastActiveAt) lastActiveAt = tracked.lastActiveAt
        }
        if (scheduleIndex.has(sid)) scheduleCount += 1
        if (keepaliveSessions.has(sid)) keepaliveCount += 1
        if (pinnedSessionSet.has(sid) || this.state.pinnedSessions.includes(sid)) pinnedCount += 1
        const ds = this.diskStats.get(sid)
        if (ds) {
          totalBytes += ds.bytes
          if (ds.mtimeMs > lastActiveAt) lastActiveAt = ds.mtimeMs
        }
      }

      const pinnedWorkspace = this.state.pinnedWorkspaces.includes(ws.id)
      const manualAwake = (this.state.manualAwakeWorkspaces[ws.id] || 0) > now
      const manualHibernated = this.state.manualHibernatedWorkspaces.includes(ws.id)

      const activeReasons = []
      if (pinnedWorkspace) activeReasons.push('pinned-workspace')
      if (manualAwake) activeReasons.push('manual-awake')
      if (liveCount > 0) activeReasons.push('has-live')
      if (scheduleCount > 0) activeReasons.push('has-schedule')
      if (keepaliveCount > 0) activeReasons.push('has-keepalive')
      if (pinnedCount > 0) activeReasons.push('has-pinned-session')
      if (!manualHibernated && lastActiveAt >= warmCutoff) activeReasons.push('recent-activity')

      const hibernated = activeReasons.length === 0
      result.push({
        workspaceId: ws.id,
        title: ws.title || basename(ws.path || '') || ws.id,
        path: ws.path || '',
        createdAt: ws.createdAt || '',
        updatedAt: ws.updatedAt || '',
        sessionCount: sids.length,
        archivedCount,
        liveCount,
        scheduleCount,
        keepaliveCount,
        pinnedCount,
        pinnedWorkspace,
        totalBytes,
        totalMb: mbOf(totalBytes),
        lastActiveAt,
        hibernated,
        manualHibernated,
        activeReasons,
        sessionIds: sids,
      })
    }
    return result
  }

  async reorderWorkspaces(reason = 'auto') {
    if (this.reorderRunning) return { changed: false, skipped: 'busy' }
    const wr = this.svcOf('workspaceRegistry')
    if (!wr || typeof wr.insertBefore !== 'function' || typeof wr.list !== 'function') {
      return { changed: false, skipped: 'unavailable' }
    }
    this.reorderRunning = true
    try {
      const classified = await this.classifyWorkspaces()
      if (classified.length <= 1) return { changed: false }
      const currentIds = classified.map((w) => w.workspaceId)
      const active = classified.filter((w) => !w.hibernated)
      const hibernated = classified.filter((w) => w.hibernated)
      if (this.config.sortActiveByRecency) {
        active.sort((a, b) => (Number(b.pinnedWorkspace) - Number(a.pinnedWorkspace)) || (b.lastActiveAt - a.lastActiveAt))
        hibernated.sort((a, b) => b.lastActiveAt - a.lastActiveAt)
      }
      const desiredIds = [...active.map((w) => w.workspaceId), ...hibernated.map((w) => w.workspaceId)]
      const same = desiredIds.length === currentIds.length && desiredIds.every((id, i) => id === currentIds[i])
      if (same) return { changed: false, activeCount: active.length, hibernatedCount: hibernated.length }

      // Avoid noisy reordering every 30s when active/hibernated partition invariant already holds
      const forcedReasons = new Set(['startup', 'manual', 'manual-wake', 'manual-hibernate', 'pin-workspace', 'config-updated', 'config-reset'])
      let sawHibernated = false
      let partitionViolated = false
      for (const w of classified) {
        if (w.hibernated) sawHibernated = true
        else if (sawHibernated) {
          partitionViolated = true
          break
        }
      }
      if (!forcedReasons.has(reason) && !partitionViolated && Date.now() - this.lastReorderAt < REORDER_MIN_INTERVAL_MS) {
        return { changed: false, skipped: 'throttled', activeCount: active.length, hibernatedCount: hibernated.length }
      }

      // Apply exact order cleanly from tail to head using official insertBefore(id, anchorId)
      for (let i = desiredIds.length - 1; i >= 0; i -= 1) {
        const id = desiredIds[i]
        const anchorId = i === desiredIds.length - 1 ? undefined : desiredIds[i + 1]
        await wr.insertBefore(id, anchorId)
      }
      this.lastReorderAt = Date.now()
      this.stats.reorderedCount += 1
      this.recordAudit('reorder', `Reordered workspaces (${active.length} active on top, ${hibernated.length} hibernated below) [${reason}]`, {
        reason,
        activeCount: active.length,
        hibernatedCount: hibernated.length,
      })
      return { changed: true, activeCount: active.length, hibernatedCount: hibernated.length }
    } catch (err) {
      this.recordAudit('reorder-error', `Workspace reorder failed: ${String(err?.message || err)}`)
      return { changed: false, error: String(err?.message || err) }
    } finally {
      this.reorderRunning = false
    }
  }

  async promoteWorkspaceForSession(sessionId, reason = 'activity') {
    try {
      const wr = this.svcOf('workspaceRegistry')
      if (!wr || typeof wr.list !== 'function') return
      const ws = wr.list().find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId))
      if (!ws) return
      let changed = false
      if (this.state.manualHibernatedWorkspaces.includes(ws.id)) {
        this.state.manualHibernatedWorkspaces = this.state.manualHibernatedWorkspaces.filter((id) => id !== ws.id)
        changed = true
      }
      if (changed) savePersistedState(this.state)
      if (this.config.enabled && this.config.autoSortWorkspaces) {
        await this.reorderWorkspaces(reason)
      }
    } catch {}
  }

  async wakeWorkspace(workspaceId) {
    const wr = this.svcOf('workspaceRegistry')
    if (!wr || !wr.get(workspaceId)) return { ok: false, error: 'workspace not found' }
    this.state.manualHibernatedWorkspaces = this.state.manualHibernatedWorkspaces.filter((id) => id !== workspaceId)
    this.state.manualAwakeWorkspaces[workspaceId] = Date.now() + Math.max(1, this.config.warmWindowDays) * 24 * 3600 * 1000
    savePersistedState(this.state)
    const reordered = await this.reorderWorkspaces('manual-wake')
    this.recordAudit('wake-workspace', `Woke workspace ${workspaceId} and moved to active section`, { workspaceId })
    return { ok: true, workspaceId, reordered }
  }

  async hibernateWorkspace(workspaceId) {
    const wr = this.svcOf('workspaceRegistry')
    const ws = wr?.get(workspaceId)
    if (!ws) return { ok: false, error: 'workspace not found' }

    // Unload all idle live sessions inside this workspace first
    const evicted = []
    const skipped = []
    for (const sid of ws.sessionIds || []) {
      if (!this.svcOf('sessions')?.get(sid)) continue
      const res = await this.evictSession(sid, 'workspace-hibernate', { ignoreIdleAge: true })
      if (res.ok) evicted.push(sid)
      else skipped.push({ sessionId: sid, reason: res.skipped || res.error })
    }

    this.state.pinnedWorkspaces = this.state.pinnedWorkspaces.filter((id) => id !== workspaceId)
    delete this.state.manualAwakeWorkspaces[workspaceId]
    if (!this.state.manualHibernatedWorkspaces.includes(workspaceId)) {
      this.state.manualHibernatedWorkspaces.push(workspaceId)
    }
    savePersistedState(this.state)
    const reordered = await this.reorderWorkspaces('manual-hibernate')
    this.recordAudit('hibernate-workspace', `Hibernated workspace ${ws.title || workspaceId} (evicted ${evicted.length} live sessions, moved down)`, {
      workspaceId,
      evictedCount: evicted.length,
    })
    return { ok: true, workspaceId, evicted, skipped, reordered }
  }

  async evictWorkspaceSessions(workspaceId) {
    const wr = this.svcOf('workspaceRegistry')
    const ws = wr?.get(workspaceId)
    if (!ws) return { ok: false, error: 'workspace not found' }
    const evicted = []
    const skipped = []
    for (const sid of ws.sessionIds || []) {
      if (!this.svcOf('sessions')?.get(sid)) continue
      const res = await this.evictSession(sid, 'workspace-evict', { ignoreIdleAge: true })
      if (res.ok) evicted.push(sid)
      else skipped.push({ sessionId: sid, reason: res.skipped || res.error })
    }
    return { ok: true, workspaceId, evicted, skipped }
  }

  async buildStatusPayload() {
    const now = Date.now()
    await this.ensureDiskStats(false)
    const tasks = await this.fetchSchedules(false)
    const scheduleIndex = this.buildScheduleSessionIndex(tasks)
    const workspaces = await this.classifyWorkspaces()
    const wsBySession = new Map()
    for (const ws of workspaces) {
      for (const sid of ws.sessionIds) wsBySession.set(sid, ws)
    }

    const sessionsSvc = this.svcOf('sessions')
    const agentsSvc = this.svcOf('agents')
    const liveList = sessionsSvc && typeof sessionsSvc.list === 'function' ? sessionsSvc.list() : []
    const archivedSet = new Set(this.svcOf('workspaceRegistry')?.archivedSessionIds || [])
    const hb = this.getAggregatedHeartbeat(now)

    const liveSessions = await Promise.all(liveList.map(async (s) => {
      const sid = s.id
      const tracked = this.trackedAgents.get(sid)
      const agent = agentsSvc?.get(sid)
      const meta = this.getZeroUnpackTitleAndMeta(sid, s.header)
      const ds = this.diskStats.get(sid)
      const ws = wsBySession.get(sid)
      const schedInfo = scheduleIndex.get(sid)
      const activeWorkReasons = await this.inspectActiveWork(sid)
      const protections = this.evaluateProtection(sid, {
        now,
        scheduleIndex,
        activeWorkReasons,
        heartbeat: hb,
        ignoreMinLive: false,
      })
      const hasHardWork = protections.some(isHardWorkReason)
      const eventCount = typeof s.seq === 'number' ? s.seq : 0
      return {
        sessionId: sid,
        title: meta.title || sid,
        cwd: s.header?.cwd || '',
        workspaceId: ws?.workspaceId || '',
        workspaceTitle: ws?.title || basename(s.header?.cwd || '') || '',
        origin: s.header?.origin || 'user',
        agentStatus: agent?.status || 'detached',
        eventCount,
        diskBytes: ds?.bytes || 0,
        diskMb: mbOf(ds?.bytes || 0),
        activatedAt: tracked?.activatedAt || s.header?.createdAt || now,
        lastActiveAt: tracked?.lastActiveAt || now,
        idleSec: Math.round(Math.max(0, now - (tracked?.lastActiveAt || now)) / 1000),
        tracked: Boolean(tracked && typeof tracked.dispose === 'function'),
        pinned: this.state.pinnedSessions.includes(sid),
        archived: archivedSet.has(sid),
        protections,
        canEvict: Boolean(tracked && typeof tracked.dispose === 'function') && !hasHardWork,
        nextScheduleAt: schedInfo && Number.isFinite(schedInfo.nextAtMs) ? new Date(schedInfo.nextAtMs).toISOString() : null,
        prewarmUntil: this.prewarmedUntil.get(sid) || null,
      }
    }))

    liveSessions.sort((a, b) => b.diskBytes - a.diskBytes || b.idleSec - a.idleSec)

    const scheduledSessions = []
    for (const [sid, info] of scheduleIndex.entries()) {
      const isLive = Boolean(sessionsSvc?.get(sid))
      const ws = wsBySession.get(sid)
      let header = sessionsSvc?.get(sid)?.header || null
      if (!header) {
        try {
          const sp = this.svcOf('sessionPersistence')
          if (sp && typeof sp.stat === 'function') {
            header = (await sp.stat(sid).catch(() => null))?.header || null
          }
        } catch {}
      }
      const meta = this.getZeroUnpackTitleAndMeta(sid, header)
      const ds = this.diskStats.get(sid)
      const prewarmAtMs = Number.isFinite(info.nextAtMs) ? info.nextAtMs - this.config.prewarmLeadSec * 1000 : null
      const gapSec = Number.isFinite(info.nextAtMs) ? Math.round((info.nextAtMs - now) / 1000) : null
      scheduledSessions.push({
        sessionId: sid,
        title: meta.title || sid,
        workspaceId: ws?.workspaceId || '',
        workspaceTitle: ws?.title || basename(header?.cwd || '') || '',
        isLive,
        executionActive: info.executionActive,
        diskMb: mbOf(ds?.bytes || 0),
        nextAt: Number.isFinite(info.nextAtMs) ? new Date(info.nextAtMs).toISOString() : null,
        nextAtMs: Number.isFinite(info.nextAtMs) ? info.nextAtMs : null,
        prewarmAt: prewarmAtMs ? new Date(prewarmAtMs).toISOString() : null,
        prewarmAtMs,
        gapSec,
        prewarmProtected: (this.prewarmedUntil.get(sid) || 0) > now,
        tasks: info.tasks,
      })
    }
    scheduledSessions.sort((a, b) => (a.nextAtMs ?? Infinity) - (b.nextAtMs ?? Infinity))

    let coldCacheCount = 0
    try {
      const cache = this.svcOf('sessionQuery')?._observations?.cache
      if (cache && typeof cache.size === 'number') coldCacheCount = cache.size
    } catch {}

    const activeWorkspaces = workspaces.filter((w) => !w.hibernated)
    const hibernatedWorkspaces = workspaces.filter((w) => w.hibernated)

    return {
      at: new Date(now).toISOString(),
      memory: getMemoryStats(this.config),
      config: this.config,
      stats: {
        ...this.stats,
        coldCacheCount,
        liveCount: liveSessions.length,
        activeWorkspaceCount: activeWorkspaces.length,
        hibernatedWorkspaceCount: hibernatedWorkspaces.length,
        totalWorkspaceCount: workspaces.length,
        scheduledSessionCount: scheduledSessions.length,
        lastSweepAt: this.lastSweepAt ? new Date(this.lastSweepAt).toISOString() : null,
        lastSweepResult: this.lastSweepResult,
        nextPrewarmAt: this.nextPrewarmAt ? new Date(this.nextPrewarmAt).toISOString() : null,
      },
      heartbeat: {
        activeSessionId: hb.activeSessionId,
        activeSessionIds: [...hb.activeSessionIds],
        followedSessionIds: [...this.activeFollowers.keys()],
        pendingCount: hb.pendingSessionIds.size,
        clientCount: hb.clientCount,
        fresh: hb.fresh,
      },
      liveSessions,
      scheduledSessions,
      workspaces: workspaces.map(({ sessionIds, ...rest }) => rest),
      hibernatedWorkspaceIds: hibernatedWorkspaces.map((w) => w.workspaceId),
      auditLog: this.auditLog.slice(0, 80),
    }
  }

  async buildCatalogPayload() {
    const now = Date.now()
    await this.ensureDiskStats(false)
    const tasks = await this.fetchSchedules(false)
    const scheduleIndex = this.buildScheduleSessionIndex(tasks)
    const keepaliveSessions = readKeepaliveSessionIds()
    const workspaces = await this.classifyWorkspaces()
    const wr = this.svcOf('workspaceRegistry')
    const archivedSet = new Set(wr?.archivedSessionIds || [])
    const pinnedSet = new Set(wr?.pinnedSessionIds || [])
    const sessionsSvc = this.svcOf('sessions')
    const agentsSvc = this.svcOf('agents')

    // Zero-unpack listing: persistence.list() reads only first-line headers!
    const headersById = new Map()
    try {
      const sp = this.svcOf('sessionPersistence')
      if (sp && typeof sp.list === 'function') {
        const snapshots = await sp.list()
        for (const snap of snapshots || []) {
          if (snap?.header?.id) headersById.set(snap.header.id, snap.header)
        }
      }
    } catch {}
    if (sessionsSvc && typeof sessionsSvc.list === 'function') {
      for (const s of sessionsSvc.list()) {
        if (s?.header?.id) headersById.set(s.header.id, s.header)
      }
    }

    const wsBySession = new Map()
    for (const ws of workspaces) {
      for (const sid of ws.sessionIds) wsBySession.set(sid, ws)
    }

    const sessions = []
    for (const [sid, header] of headersById.entries()) {
      if (header.origin === 'subagent') continue
      const ws = wsBySession.get(sid)
      const isLive = Boolean(sessionsSvc?.get(sid))
      const agent = agentsSvc?.get(sid)
      const meta = this.getZeroUnpackTitleAndMeta(sid, header)
      const ds = this.diskStats.get(sid)
      const schedInfo = scheduleIndex.get(sid)
      const updatedAt = Math.max(header.createdAt || 0, meta.lastPromptAt || 0, ds?.mtimeMs || 0)
      sessions.push({
        sessionId: sid,
        title: meta.title || '',
        blank: meta.blank,
        cwd: header.cwd || '',
        workspaceId: ws?.workspaceId || '',
        workspaceTitle: ws?.title || basename(header.cwd || '') || '',
        workspaceHibernated: ws ? ws.hibernated : false,
        isLive,
        running: agent?.status === 'running',
        archived: archivedSet.has(sid),
        pinned: pinnedSet.has(sid),
        pinnedRam: this.state.pinnedSessions.includes(sid),
        hasSchedule: Boolean(schedInfo),
        nextScheduleAt: schedInfo && Number.isFinite(schedInfo.nextAtMs) ? new Date(schedInfo.nextAtMs).toISOString() : null,
        hasKeepalive: keepaliveSessions.has(sid),
        diskBytes: ds?.bytes || 0,
        diskMb: mbOf(ds?.bytes || 0),
        createdAt: header.createdAt || 0,
        updatedAt,
      })
    }

    sessions.sort((a, b) => Number(b.isLive) - Number(a.isLive) || b.updatedAt - a.updatedAt)

    return {
      at: new Date(now).toISOString(),
      totalSessions: sessions.length,
      totalDiskMb: mbOf(sessions.reduce((acc, s) => acc + s.diskBytes, 0)),
      workspaces: workspaces.map(({ sessionIds, ...rest }) => rest),
      sessions,
    }
  }

  async handleHttp(request) {
    const url = new URL(request.url, 'http://localhost')
    const subPath = url.pathname.startsWith('/api/memory-manager')
      ? url.pathname.slice('/api/memory-manager'.length) || '/'
      : ''
    const json = (body, status = 200, extraHeaders = {}) =>
      new Response(JSON.stringify(body), {
        status,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          ...extraHeaders,
        },
      })

    const origin = request.headers?.get?.('origin')
    const host = request.headers?.get?.('host')
    if (origin && origin.trim().toLowerCase() === 'null') {
      return json({ ok: false, error: 'Null origin request rejected' }, 403)
    }
    if (origin && host && /^https?:\/\//i.test(origin)) {
      try {
        const originUrl = new URL(origin)
        const hostUrl = new URL(`${originUrl.protocol}//${host}`)
        if (originUrl.host.toLowerCase() !== hostUrl.host.toLowerCase()) {
          return json({ ok: false, error: 'Cross-origin request rejected' }, 403)
        }
      } catch {
        return json({ ok: false, error: 'Invalid origin header' }, 403)
      }
    }

    const parseBodyOrError = async () => {
      const contentLengthHeader = request.headers?.get?.('content-length')
      if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== '') {
        const declaredLength = Number(contentLengthHeader)
        if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BODY_BYTES) {
          return { ok: false, response: json({ ok: false, error: 'Request body too large' }, 413) }
        }
      }

      let raw = ''
      try {
        if (request.body && typeof request.body.getReader === 'function') {
          const reader = request.body.getReader()
          const decoder = new TextDecoder()
          const parts = []
          let totalBytes = 0
          try {
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              if (value) {
                totalBytes += value.byteLength
                if (totalBytes > MAX_REQUEST_BODY_BYTES) {
                  await reader.cancel().catch(() => {})
                  return { ok: false, response: json({ ok: false, error: 'Request body too large' }, 413) }
                }
                parts.push(decoder.decode(value, { stream: true }))
              }
            }
            parts.push(decoder.decode())
            raw = parts.join('')
          } finally {
            try {
              reader.releaseLock?.()
            } catch {}
          }
        } else {
          raw = await request.text()
          if (Buffer.byteLength(raw, 'utf8') > MAX_REQUEST_BODY_BYTES) {
            return { ok: false, response: json({ ok: false, error: 'Request body too large' }, 413) }
          }
        }
      } catch {
        return { ok: false, response: json({ ok: false, error: 'Invalid JSON body' }, 400) }
      }

      if (!raw || !raw.trim()) return { ok: true, body: {} }
      try {
        const parsed = JSON.parse(raw)
        return { ok: true, body: parsed && typeof parsed === 'object' ? parsed : {} }
      } catch {
        return { ok: false, response: json({ ok: false, error: 'Invalid JSON body' }, 400) }
      }
    }

    try {
      if (subPath === '/' || subPath === '/status') {
        if (request.method !== 'GET') {
          return json({ ok: false, error: 'Method not allowed' }, 405, { allow: 'GET' })
        }
        return json(await this.buildStatusPayload())
      }
      if (subPath === '/catalog') {
        if (request.method !== 'GET') {
          return json({ ok: false, error: 'Method not allowed' }, 405, { allow: 'GET' })
        }
        return json(await this.buildCatalogPayload())
      }
      if (subPath === '/heartbeat') {
        if (request.method !== 'POST') {
          return json({ ok: false, error: 'Method not allowed' }, 405, { allow: 'POST' })
        }
        const parsed = await parseBodyOrError()
        if (!parsed.ok) return parsed.response
        const body = parsed.body
        const now = Date.now()
        const clientId =
          typeof body?.clientId === 'string' && body.clientId.trim()
            ? body.clientId.trim().slice(0, 128)
            : 'default'

        if (body?.closing === true) {
          this.clientHeartbeats.delete(clientId)
          this.pruneHeartbeats(now)
          return json({ ok: true, clientId, clientCount: this.clientHeartbeats.size })
        }

        const activeId = sanitizeId(body?.activeSessionId)
        const rawActiveIds = sanitizeIdList(body?.activeSessionIds, MAX_HEARTBEAT_SESSION_IDS)
        const activeIds = new Set()
        if (activeId) activeIds.add(activeId)
        for (const sid of rawActiveIds) {
          if (activeIds.size >= MAX_HEARTBEAT_SESSION_IDS) break
          activeIds.add(sid)
        }
        const pendingIds = sanitizeIdList(body?.pendingSessionIds, MAX_HEARTBEAT_SESSION_IDS)
        this.clientHeartbeats.set(clientId, {
          clientId,
          activeSessionId: activeId || [...activeIds][0] || '',
          activeSessionIds: activeIds,
          pendingSessionIds: pendingIds,
          updatedAt: now,
        })
        this.pruneHeartbeats(now)
        for (const sid of activeIds) {
          if (this.isSessionLive(sid)) {
            this.touchSession(sid)
          }
        }
        return json({ ok: true, clientId, clientCount: this.clientHeartbeats.size })
      }
      if (subPath === '/config') {
        if (request.method !== 'POST') {
          return json({ ok: false, error: 'Method not allowed' }, 405, { allow: 'POST' })
        }
        const parsed = await parseBodyOrError()
        if (!parsed.ok) return parsed.response
        const body = parsed.body
        this.config = normalizeConfig({ ...this.config, ...(body || {}) })
        saveConfig(this.config)
        this.scheduleNextSweep()
        await this.refreshSchedulesAndPrewarm('config-updated')
        if (this.config.enabled && this.config.autoSortWorkspaces) {
          await this.reorderWorkspaces('config-updated')
        }
        this.recordAudit('config', 'Updated Memory Manager configuration')
        return json({ ok: true, config: this.config })
      }
      if (subPath === '/action') {
        if (request.method !== 'POST') {
          return json({ ok: false, error: 'Method not allowed' }, 405, { allow: 'POST' })
        }
        const parsed = await parseBodyOrError()
        if (!parsed.ok) return parsed.response
        const body = parsed.body
        const action = String(body?.action || '')
        if (action === 'sweep') {
          const result = await this.runSweep('manual')
          return json({ ok: true, result })
        }
        if (action === 'evict-session') {
          const sid = sanitizeId(body?.sessionId)
          if (!sid) return json({ ok: false, error: 'Invalid sessionId' }, 400)
          const result = await this.evictSession(sid, 'manual', {
            force: Boolean(body?.force),
            ignoreIdleAge: true,
          })
          return json(result)
        }
        if (action === 'evict-workspace') {
          const wid = sanitizeId(body?.workspaceId)
          if (!wid) return json({ ok: false, error: 'Invalid workspaceId' }, 400)
          return json(await this.evictWorkspaceSessions(wid))
        }
        if (action === 'prewarm-session') {
          const sid = sanitizeId(body?.sessionId)
          if (!sid) return json({ ok: false, error: 'Invalid sessionId' }, 400)
          return json(await this.prewarmSession(sid, null, 'manual'))
        }
        if (action === 'pin-session') {
          const sid = sanitizeId(body?.sessionId)
          if (!sid) return json({ ok: false, error: 'Invalid sessionId' }, 400)
          const pinned = Boolean(body?.pinned)
          if (pinned && !this.state.pinnedSessions.includes(sid)) {
            if (this.state.pinnedSessions.length >= MAX_PINNED_IDS) {
              return json({ ok: false, error: `Maximum ${MAX_PINNED_IDS} pinned sessions reached` }, 400)
            }
            this.state.pinnedSessions.push(sid)
          }
          if (!pinned) {
            this.state.pinnedSessions = this.state.pinnedSessions.filter((id) => id !== sid)
          }
          savePersistedState(this.state)
          this.recordAudit('pin', `${pinned ? 'Pinned' : 'Unpinned'} session ${sid} in RAM`, { sessionId: sid })
          return json({ ok: true, pinnedSessions: this.state.pinnedSessions })
        }
        if (action === 'pin-workspace') {
          const wid = sanitizeId(body?.workspaceId)
          if (!wid) return json({ ok: false, error: 'Invalid workspaceId' }, 400)
          const pinned = Boolean(body?.pinned)
          if (pinned) {
            const wr = this.svcOf('workspaceRegistry')
            if (wr && typeof wr.get === 'function' && !wr.get(wid)) {
              return json({ ok: false, error: 'workspace not found' }, 404)
            }
            if (!this.state.pinnedWorkspaces.includes(wid)) {
              if (this.state.pinnedWorkspaces.length >= MAX_PINNED_IDS) {
                return json({ ok: false, error: `Maximum ${MAX_PINNED_IDS} pinned workspaces reached` }, 400)
              }
              this.state.pinnedWorkspaces.push(wid)
            }
            this.state.manualHibernatedWorkspaces = this.state.manualHibernatedWorkspaces.filter((id) => id !== wid)
          } else {
            this.state.pinnedWorkspaces = this.state.pinnedWorkspaces.filter((id) => id !== wid)
          }
          savePersistedState(this.state)
          if (this.config.autoSortWorkspaces) await this.reorderWorkspaces('pin-workspace')
          return json({ ok: true, pinnedWorkspaces: this.state.pinnedWorkspaces })
        }
        if (action === 'wake-workspace') {
          const wid = sanitizeId(body?.workspaceId)
          if (!wid) return json({ ok: false, error: 'Invalid workspaceId' }, 400)
          return json(await this.wakeWorkspace(wid))
        }
        if (action === 'hibernate-workspace') {
          const wid = sanitizeId(body?.workspaceId)
          if (!wid) return json({ ok: false, error: 'Invalid workspaceId' }, 400)
          return json(await this.hibernateWorkspace(wid))
        }
        if (action === 'reorder-workspaces') {
          return json({ ok: true, ...(await this.reorderWorkspaces('manual')) })
        }
        if (action === 'clear-cold-cache') {
          const cleared = this.clearColdReadCache()
          return json({ ok: true, cleared })
        }
        if (action === 'reset-config') {
          this.config = { ...DEFAULT_CONFIG }
          saveConfig(this.config)
          this.scheduleNextSweep()
          await this.refreshSchedulesAndPrewarm('config-reset')
          if (this.config.enabled && this.config.autoSortWorkspaces) {
            await this.reorderWorkspaces('config-reset')
          }
          this.recordAudit('config', 'Reset Memory Manager configuration to defaults')
          return json({ ok: true, config: this.config })
        }
        return json({ ok: false, error: `Unknown action: ${action}` }, 400)
      }
      return json({ ok: false, error: 'Not found' }, 404)
    } catch (err) {
      return json({ ok: false, error: String(err?.message || err) }, 500)
    }
  }
}

export function apply(ctx, config = {}) {
  const controller = new MemoryManagerController(ctx, config)
  controller.start()

  try {
    ctx.inject(['connection'], (c) => {
      const fetchRegistry = c.connection?.fetch
      if (!fetchRegistry || typeof fetchRegistry.register !== 'function') return
      const routes = [
        { path: API_ROUTES.status, methods: ['GET'], requestBody: 'buffered' },
        { path: API_ROUTES.catalog, methods: ['GET'], requestBody: 'buffered' },
        { path: API_ROUTES.heartbeat, methods: ['POST'], requestBody: 'buffered' },
        { path: API_ROUTES.config, methods: ['POST'], requestBody: 'buffered' },
        { path: API_ROUTES.action, methods: ['POST'], requestBody: 'buffered' },
      ]
      for (const spec of routes) {
        c.effect(
          () =>
            fetchRegistry.register({
              path: spec.path,
              methods: spec.methods,
              requestBody: spec.requestBody,
              fetch: (request) => controller.handleHttp(request),
            }),
          `memory-manager: route ${spec.path}`,
        )
      }
    })
  } catch {}
}
