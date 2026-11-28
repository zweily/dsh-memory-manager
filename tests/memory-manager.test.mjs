import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CONFIG, MemoryManagerController, apply, normalizeConfig } from '../index.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '..')

function createMockHarness(services = {}, opts = {}) {
  const listeners = new Map()
  const emitted = []
  const disposers = []
  const registeredRoutes = []
  let waterfallHandler = opts.waterfallHandler || null

  const ctx = {
    get(name) {
      return services[name]
    },
    inject(deps, cb) {
      if (!Array.isArray(deps) || typeof cb !== 'function') return
      const allPresent = deps.every((d) => services[d] !== undefined)
      if (!allPresent) return
      const scope = {
        ...services,
        get: (n) => services[n],
        effect(fn) {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
        },
      }
      cb(scope)
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(handler)
      return () => listeners.get(event)?.delete(handler)
    },
    emit(event, ...args) {
      emitted.push({ event, args })
      for (const fn of listeners.get(event) || []) {
        fn(...args)
      }
    },
    async waterfall(name, payload, fallback) {
      if (waterfallHandler) return await waterfallHandler(name, payload)
      return typeof fallback === 'function' ? await fallback() : []
    },
    setWaterfallHandler(fn) {
      waterfallHandler = fn
    },
  }

  if (services.webServer === undefined && opts.withWebServer) {
    services.webServer = {
      register(entry) {
        registeredRoutes.push(entry)
        return () => {}
      },
    }
  }

  const cleanup = () => {
    while (disposers.length > 0) {
      const fn = disposers.pop()
      try {
        fn()
      } catch {}
    }
  }

  return { ctx, services, emitted, registeredRoutes, cleanup }
}

function makeSessionServices(initial = []) {
  const sessions = new Map()
  const agents = new Map()
  for (const item of initial) {
    sessions.set(item.id, item.session)
    if (item.agent) agents.set(item.id, item.agent)
  }

  const sessionsSvc = {
    get: (id) => sessions.get(id),
    list: () => [...sessions.values()],
    _map: sessions,
  }
  const agentsSvc = {
    get: (id) => agents.get(id),
    list: () => [...agents.values()],
    _map: agents,
  }
  return { sessionsSvc, agentsSvc, sessions, agents }
}

function makeAgentSession(id, { title = `Title ${id}`, cwd = '/repo/app', status = 'idle', phaseKind = 'idle', origin = 'user', seq = 10, createdAt = Date.now() - 600_000 } = {}) {
  const session = {
    id,
    seq,
    header: {
      id,
      cwd,
      origin,
      createdAt,
    },
  }
  const agent = {
    id,
    session,
    status,
    phase: { kind: phaseKind },
    inbox: { hasPending: false, nextTurn: [], nextStep: [] },
  }
  return { id, session, agent, title }
}

describe('dsh-memory-manager', () => {
  let tempHome = ''
  let prevDshHome
  let prevDshData

  beforeEach(() => {
    prevDshHome = process.env.DSH_HOME
    prevDshData = process.env.DSH_DATA_PATH
    tempHome = mkdtempSync(join(tmpdir(), 'dsh-mm-test-'))
    process.env.DSH_HOME = tempHome
    delete process.env.DSH_DATA_PATH
  })

  afterEach(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    if (prevDshData === undefined) delete process.env.DSH_DATA_PATH
    else process.env.DSH_DATA_PATH = prevDshData
    if (tempHome) {
      rmSync(tempHome, { recursive: true, force: true })
      tempHome = ''
    }
  })

  it('normalizes config bounds and enforces highRssMb >= warnRssMb + 100', () => {
    const clamped = normalizeConfig({
      enabled: false,
      warmWindowDays: 0.01,
      maxLiveSessions: 999,
      idleEvictMinutes: 0,
      warnIdleEvictMinutes: 0.1,
      highIdleEvictMinutes: 500,
      minLiveSeconds: 2,
      warnRssMb: 2000,
      highRssMb: 1900,
      checkIntervalSec: 1,
      prewarmLeadSec: 5,
      scheduleMinGapSec: 9999,
    })

    assert.equal(clamped.enabled, false)
    assert.equal(clamped.warmWindowDays, 0.25)
    assert.equal(clamped.maxLiveSessions, 100)
    assert.equal(clamped.idleEvictMinutes, 1)
    assert.equal(clamped.warnIdleEvictMinutes, 0.5)
    assert.equal(clamped.highIdleEvictMinutes, 120)
    assert.equal(clamped.minLiveSeconds, 10)
    assert.equal(clamped.warnRssMb, 2000)
    assert.equal(clamped.highRssMb, 2100)
    assert.equal(clamped.checkIntervalSec, 10)
    assert.equal(clamped.prewarmLeadSec, 15)
    assert.equal(clamped.scheduleMinGapSec, 3600)
  })

  it('falls back read-only to legacy memory-guard data dir and writes updates to memory-manager', async () => {
    const legacyDir = join(tempHome, 'memory-guard')
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, 'config.json'), JSON.stringify({ idleEvictMinutes: 45 }), 'utf8')
    writeFileSync(join(legacyDir, 'state.json'), JSON.stringify({ pinnedSessions: ['s-legacy'] }), 'utf8')

    const { ctx, cleanup } = createMockHarness({})
    const controller = new MemoryManagerController(ctx)
    try {
      assert.equal(controller.config.idleEvictMinutes, 45)
      assert.deepEqual(controller.state.pinnedSessions, ['s-legacy'])

      const resp = await controller.handleHttp(
        new Request('http://localhost/memory-manager/action?p=' + encodeURIComponent(JSON.stringify({ action: 'pin-session', sessionId: 's-new', pinned: true }))),
      )
      assert.equal(resp.status, 200)
      const body = await resp.json()
      assert.deepEqual(body.pinnedSessions, ['s-legacy', 's-new'])

      const newStateFile = join(tempHome, 'memory-manager', 'state.json')
      assert.equal(existsSync(newStateFile), true)
      const savedNew = JSON.parse(readFileSync(newStateFile, 'utf8'))
      assert.deepEqual(savedNew.pinnedSessions, ['s-legacy', 's-new'])

      const legacyState = JSON.parse(readFileSync(join(legacyDir, 'state.json'), 'utf8'))
      assert.deepEqual(legacyState.pinnedSessions, ['s-legacy'])
    } finally {
      controller.stop()
      cleanup()
    }
  })

  it('tracks handles across agents.resume / agentLoop.createAgent and emits cached cold summary on unload', async () => {
    const s1 = makeAgentSession('s-1', { title: 'Resumed Session' })
    const s2 = makeAgentSession('s-2', { title: 'Created Session' })
    const { sessionsSvc, agentsSvc, sessions, agents } = makeSessionServices([s1, s2])

    let disposed1 = false
    let disposed2 = false
    const agentsApi = {
      ...agentsSvc,
      async resume(id) {
        return {
          agent: s1.agent,
          async dispose() {
            disposed1 = true
            sessions.delete(id)
            agents.delete(id)
          },
        }
      },
    }
    const agentLoopApi = {
      async createAgent() {
        return {
          agent: s2.agent,
          async dispose() {
            disposed2 = true
            sessions.delete(s2.id)
            agents.delete(s2.id)
          },
        }
      },
    }

    const { ctx, emitted, cleanup } = createMockHarness({
      sessions: sessionsSvc,
      agents: agentsApi,
      agentLoop: agentLoopApi,
      sessionProjections: {
        summaryKeys: () => ['title', 'sessionListMetadata'],
        snapshot: (session) => ({
          asOfSeq: 9,
          values: {
            title: session.id === 's-1' ? s1.title : s2.title,
            sessionListMetadata: { blank: false, lastPromptAt: 1700000000000 },
          },
        }),
      },
      sessionPersistence: {
        stat: async (id) => ({ header: sessions.get(id)?.header || { id } }),
      },
    })

    const controller = new MemoryManagerController(ctx)
    controller.start()
    try {
      await agentsApi.resume('s-1')
      await agentLoopApi.createAgent()

      const res1 = await controller.evictSession('s-1', 'idle-timeout', { ignoreIdleAge: true })
      assert.equal(res1.ok, true)
      assert.equal(disposed1, true)

      const res2 = await controller.evictSession('s-2', 'idle-timeout', { ignoreIdleAge: true })
      assert.equal(res2.ok, true)
      assert.equal(disposed2, true)

      const added = emitted.filter((e) => e.event === 'api-session/added').map((e) => e.args[0])
      assert.equal(added.length, 2)
      assert.equal(added[0].sessionId, 's-1')
      assert.equal(added[0].projections.kind, 'cached')
      assert.equal(added[0].projections.values.title, 'Resumed Session')
      assert.equal(added[1].sessionId, 's-2')
      assert.equal(added[1].projections.values.title, 'Created Session')
    } finally {
      controller.stop()
      cleanup()
    }
  })

  it('hard-blocks eviction for all active-work states even under force=true', async () => {
    const sRun = makeAgentSession('s-run', { status: 'running' })
    const sMaint = makeAgentSession('s-maint', { status: 'idle', phaseKind: 'maintenance' })
    const sInbox = makeAgentSession('s-inbox')
    sInbox.agent.inbox.hasPending = true
    const sJob = makeAgentSession('s-job')
    const sSub = makeAgentSession('s-sub')
    const sWf = makeAgentSession('s-wf')

    const { sessionsSvc, agentsSvc } = makeSessionServices([sRun, sMaint, sInbox, sJob, sSub, sWf])
    let disposeCalls = 0
    const mkDispose = () => async () => {
      disposeCalls += 1
    }

    const { ctx, cleanup } = createMockHarness({
      sessions: sessionsSvc,
      agents: agentsSvc,
      jobs: {
        list(owner) {
          if (!owner) throw new Error('owner argument required')
          return owner === 's-job' ? [{ id: 'job-1', owner: 's-job', status: 'running' }] : []
        },
      },
      subagents: {
        manager: {
          resident: new Map([['act-1', { kind: 'external', root: { id: 's-sub' }, childId: 'child-1' }]]),
          materializations: [],
        },
      },
    })
    ctx.setWaterfallHandler(async (name, payload) => {
      if (name === 'workspace/session-activity' && payload?.sessionId === 's-wf') {
        return [{ kind: 'turn' }]
      }
      return []
    })

    const controller = new MemoryManagerController(ctx)
    controller.start()
    try {
      for (const item of [sRun, sMaint, sInbox, sJob, sSub, sWf]) {
        controller.trackHandle(item.id, mkDispose(), 'test', item.agent)
      }

      assert.equal((await controller.evictSession('s-run', 'manual', { force: true })).skipped, 'running')
      assert.equal((await controller.evictSession('s-maint', 'manual', { force: true })).skipped, 'agent-maintenance')
      assert.equal((await controller.evictSession('s-inbox', 'manual', { force: true })).skipped, 'inbox-queued')
      assert.equal((await controller.evictSession('s-job', 'manual', { force: true })).skipped, 'job-running')
      assert.equal((await controller.evictSession('s-sub', 'manual', { force: true })).skipped, 'subagent-running')
      assert.equal((await controller.evictSession('s-wf', 'manual', { force: true })).skipped, 'running')
      assert.equal(disposeCalls, 0)
    } finally {
      controller.stop()
      cleanup()
    }

    // Fail-safe agent-unverified when agents service is absent and handle has no agent reference
    const sUnverified = makeAgentSession('s-unverified')
    const { sessionsSvc: onlySessions } = makeSessionServices([sUnverified])
    const harness2 = createMockHarness({ sessions: onlySessions })
    const ctrl2 = new MemoryManagerController(harness2.ctx)
    try {
      ctrl2.trackHandle('s-unverified', mkDispose(), 'test', null)
      const res = await ctrl2.evictSession('s-unverified', 'manual', { force: true })
      assert.equal(res.ok, false)
      assert.equal(res.skipped, 'agent-unverified')
      assert.equal(disposeCalls, 0)
    } finally {
      ctrl2.stop()
      harness2.cleanup()
    }
  })

  it('refreshes activity during long tasks and enforces recent-work cooldown after completion', async () => {
    const sLong = makeAgentSession('s-long', { status: 'running' })
    const { sessionsSvc, agentsSvc } = makeSessionServices([sLong])
    let disposed = false
    const { ctx, cleanup } = createMockHarness({
      sessions: sessionsSvc,
      agents: agentsSvc,
    })

    const controller = new MemoryManagerController(ctx, {
      minLiveSeconds: 120,
      highIdleEvictMinutes: 3,
      idleEvictMinutes: 1,
    })
    try {
      controller.trackHandle('s-long', async () => { disposed = true }, 'test', sLong.agent)
      const tracked = controller.trackedAgents.get('s-long')
      tracked.activatedAt = Date.now() - 46 * 60_000
      tracked.lastActiveAt = Date.now() - 46 * 60_000

      // Sweep while running refreshes lastActiveAt and lastBusyAt
      await controller.runSweep('test-running')
      assert.equal(disposed, false)
      assert.ok(tracked.lastBusyAt > Date.now() - 5000)

      // Transition to idle right after: even if idle age looks old, recent-work protects it
      sLong.agent.status = 'idle'
      tracked.lastActiveAt = Date.now() - 10 * 60_000
      const res = await controller.evictSession('s-long', 'high-rss', { force: false })
      assert.equal(res.ok, false)
      assert.ok(res.skipped.includes('recent-work'))
      assert.equal(disposed, false)
    } finally {
      controller.stop()
      cleanup()
    }
  })

  it('protects open UI streams via sessionController.follow and client heartbeat', async () => {
    const sView = makeAgentSession('s-view')
    const sHb = makeAgentSession('s-hb')
    const { sessionsSvc, agentsSvc, sessions, agents } = makeSessionServices([sView, sHb])

    let releaseFollow
    const releasePromise = new Promise((r) => {
      releaseFollow = r
    })
    const sessionController = {
      follow() {
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'init' }
            await releasePromise
          },
        }
      },
    }

    let disposedView = false
    const { ctx, cleanup } = createMockHarness({
      sessions: sessionsSvc,
      agents: agentsSvc,
      sessionController,
    })
    const controller = new MemoryManagerController(ctx)
    controller.start()
    try {
      controller.trackHandle('s-view', async () => {
        disposedView = true
        sessions.delete('s-view')
        agents.delete('s-view')
      }, 'test', sView.agent)
      controller.trackHandle('s-hb', async () => {}, 'test', sHb.agent)

      const stream = sessionController.follow({ address: { sessionId: 's-view' } })
      const iter = stream[Symbol.asyncIterator]()
      const first = await iter.next()
      assert.equal(first.done, false)

      const blocked = await controller.evictSession('s-view', 'idle-timeout', { ignoreIdleAge: true })
      assert.equal(blocked.ok, false)
      assert.ok(blocked.skipped.includes('client-following'))
      assert.equal(disposedView, false)

      releaseFollow()
      await iter.next()
      await iter.return?.()

      const allowed = await controller.evictSession('s-view', 'idle-timeout', { ignoreIdleAge: true })
      assert.equal(allowed.ok, true)
      assert.equal(disposedView, true)

      const hbResp = await controller.handleHttp(
        new Request('http://localhost/memory-manager/heartbeat?p=' + encodeURIComponent(JSON.stringify({ activeSessionIds: ['s-hb'] }))),
      )
      assert.equal(hbResp.status, 200)
      const hbBlocked = await controller.evictSession('s-hb', 'idle-timeout', { ignoreIdleAge: true })
      assert.equal(hbBlocked.ok, false)
      assert.ok(hbBlocked.skipped.includes('active-view'))
    } finally {
      releaseFollow?.()
      controller.stop()
      cleanup()
    }
  })

  it('preserves titles across all 4 fallback levels when unloading sessions', async () => {
    // Level 1 fallback: full summaryKeys throws -> narrow ['title', 'sessionListMetadata']
    const sA = makeAgentSession('s-a')
    const mA = makeSessionServices([sA])
    const hA = createMockHarness({
      sessions: mA.sessionsSvc,
      agents: mA.agentsSvc,
      sessionProjections: {
        summaryKeys: () => ['title', 'sessionListMetadata', 'brokenKey'],
        snapshot(_session, keys) {
          if (keys.includes('brokenKey')) throw new Error('broken plugin key')
          return { asOfSeq: 5, values: { title: 'Narrow Title A', sessionListMetadata: { blank: false } } }
        },
      },
    })
    const cA = new MemoryManagerController(hA.ctx)
    try {
      cA.trackHandle('s-a', async () => {}, 'test', sA.agent)
      await cA.evictSession('s-a', 'idle', { ignoreIdleAge: true })
      const evA = hA.emitted.find((e) => e.event === 'api-session/added').args[0]
      assert.equal(evA.projections.values.title, 'Narrow Title A')
      assert.equal(evA.projections.kind, 'cached')
    } finally {
      cA.stop()
      hA.cleanup()
    }

    // Level 2 fallback: sessionProjections absent -> sessionTitle.get()
    const sB = makeAgentSession('s-b')
    const mB = makeSessionServices([sB])
    const hB = createMockHarness({
      sessions: mB.sessionsSvc,
      agents: mB.agentsSvc,
      sessionTitle: { get: () => 'Fallback Title B' },
    })
    const cB = new MemoryManagerController(hB.ctx)
    try {
      cB.trackHandle('s-b', async () => {}, 'test', sB.agent)
      await cB.evictSession('s-b', 'idle', { ignoreIdleAge: true })
      const evB = hB.emitted.find((e) => e.event === 'api-session/added').args[0]
      assert.equal(evB.projections.values.title, 'Fallback Title B')
    } finally {
      cB.stop()
      hB.cleanup()
    }

    // Level 4 post-dispose recovery: pre-dispose title empty, flushed into sessionProjectionCache during dispose()
    const sC = makeAgentSession('s-c')
    const mC = makeSessionServices([sC])
    let flushedToCache = false
    const hC = createMockHarness({
      sessions: mC.sessionsSvc,
      agents: mC.agentsSvc,
      sessionPersistence: { stat: async () => ({ header: sC.session.header }) },
      sessionProjectionCache: {
        cachedSnapshot() {
          return flushedToCache ? { asOfSeq: 12, values: { title: 'Post-Dispose Cached Title' } } : undefined
        },
      },
    })
    const cC = new MemoryManagerController(hC.ctx)
    try {
      cC.trackHandle(
        's-c',
        async () => {
          flushedToCache = true
        },
        'test',
        sC.agent,
      )
      await cC.evictSession('s-c', 'idle', { ignoreIdleAge: true })
      const evC = hC.emitted.find((e) => e.event === 'api-session/added').args[0]
      assert.equal(evC.projections.values.title, 'Post-Dispose Cached Title')
      assert.equal(evC.projections.kind, 'cached')
    } finally {
      cC.stop()
      hC.cleanup()
    }
  })

  it('evicts long-gap scheduled sessions and prewarms before trigger via sessionController.resolveAgent', async () => {
    const sSoon = makeAgentSession('s-soon')
    const sGap = makeAgentSession('s-gap')
    const { sessionsSvc, agentsSvc, sessions, agents } = makeSessionServices([sSoon, sGap])

    const now = Date.now()
    const scheduleTasks = [
      { id: 't-soon', status: 'active', target: { kind: 'session', sessionId: 's-soon' }, scheduledAt: new Date(now + 120_000).toISOString(), executionActive: false },
      { id: 't-gap', status: 'active', target: { kind: 'session', sessionId: 's-gap' }, scheduledAt: new Date(now + 600_000).toISOString(), executionActive: false },
    ]
    const resolvedCalls = []
    const sessionController = {
      async resolveAgent(sid) {
        resolvedCalls.push(sid)
        const item = makeAgentSession(sid)
        sessions.set(sid, item.session)
        agents.set(sid, item.agent)
        return { agent: item.agent }
      },
    }

    const { ctx, cleanup } = createMockHarness({
      sessions: sessionsSvc,
      agents: agentsSvc,
      sessionController,
      schedule: { catalog: async () => scheduleTasks },
    })

    const controller = new MemoryManagerController(ctx, { prewarmLeadSec: 90, scheduleMinGapSec: 180 })
    try {
      let gapDisposed = false
      controller.trackHandle('s-soon', async () => {}, 'test', sSoon.agent)
      controller.trackHandle('s-gap', async () => {
        gapDisposed = true
        sessions.delete('s-gap')
        agents.delete('s-gap')
      }, 'test', sGap.agent)

      const soonBlocked = await controller.evictSession('s-soon', 'idle-timeout', { ignoreIdleAge: true })
      assert.equal(soonBlocked.ok, false)
      assert.ok(soonBlocked.skipped.includes('schedule-soon'))

      const gapAllowed = await controller.evictSession('s-gap', 'idle-timeout', { ignoreIdleAge: true })
      assert.equal(gapAllowed.ok, true)
      assert.equal(gapDisposed, true)

      const prewarmRes = await controller.prewarmSession('s-gap', now + 80_000, 'auto:test')
      assert.equal(prewarmRes.ok, true)
      assert.equal(prewarmRes.prewarmed, true)
      assert.deepEqual(resolvedCalls, ['s-gap'])

      controller.trackHandle('s-gap', async () => {}, 'prewarm', agents.get('s-gap'))
      const postPrewarm = await controller.evictSession('s-gap', 'idle-timeout', { ignoreIdleAge: true })
      assert.equal(postPrewarm.ok, false)
      assert.ok(postPrewarm.skipped.includes('schedule-prewarmed'))
    } finally {
      controller.stop()
      cleanup()
    }
  })

  it('reorders workspaces active-first without deleting any and clears only refs===0 cold-read cache entries', async () => {
    const now = Date.now()
    const order = [
      { id: 'ws-old', title: 'Old WS', path: '/old', updatedAt: new Date(now - 10 * 86400_000).toISOString(), sessionIds: ['s-old'] },
      { id: 'ws-active', title: 'Active WS', path: '/active', updatedAt: new Date(now - 3600_000).toISOString(), sessionIds: ['s-active'] },
    ]
    let deleteCalls = 0
    const workspaceRegistry = {
      list: () => [...order],
      get: (id) => order.find((w) => w.id === id),
      delete() {
        deleteCalls += 1
      },
      async insertBefore(id, anchorId) {
        const idx = order.findIndex((w) => w.id === id)
        if (idx < 0) return
        const [item] = order.splice(idx, 1)
        if (!anchorId) {
          order.push(item)
          return
        }
        const aIdx = order.findIndex((w) => w.id === anchorId)
        if (aIdx < 0) order.push(item)
        else order.splice(aIdx, 0, item)
      },
    }

    const cacheMap = new Map([
      ['cold-free', { refs: 0 }],
      ['cold-busy', { refs: 2 }],
    ])

    const { ctx, cleanup } = createMockHarness({
      workspaceRegistry,
      sessionQuery: { _observations: { cache: cacheMap } },
    })

    const controller = new MemoryManagerController(ctx, { warmWindowDays: 3 })
    try {
      const res = await controller.reorderWorkspaces('manual')
      assert.equal(res.changed, true)
      assert.equal(res.activeCount, 1)
      assert.equal(res.hibernatedCount, 1)
      assert.equal(deleteCalls, 0)
      assert.deepEqual(order.map((w) => w.id), ['ws-active', 'ws-old'])

      const cleared = controller.clearColdReadCache()
      assert.equal(cleared, 1)
      assert.equal(cacheMap.has('cold-free'), false)
      assert.equal(cacheMap.has('cold-busy'), true)
    } finally {
      controller.stop()
      cleanup()
    }
  })

  it('serves HTTP routes and rejects mismatched cross-origin requests while permitting Electron IPC requests', async () => {
    const { ctx, registeredRoutes, cleanup } = createMockHarness({}, { withWebServer: true })
    apply(ctx, { idleEvictMinutes: 25 })
    try {
      assert.equal(registeredRoutes.length, 1)
      assert.equal(registeredRoutes[0].path, '/memory-manager')
      const handler = registeredRoutes[0].resource

      // Cross-origin rejection
      const crossRes = await handler(
        new Request('http://localhost:3000/memory-manager/status', {
          headers: { origin: 'http://evil.example', host: 'localhost:3000' },
        }),
      )
      assert.equal(crossRes.status, 403)

      // Same-origin allowed
      const sameRes = await handler(
        new Request('http://localhost:3000/memory-manager/status', {
          headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
        }),
      )
      assert.equal(sameRes.status, 200)
      const statusBody = await sameRes.json()
      assert.equal(statusBody.config.idleEvictMinutes, 25)

      // Electron IPC readResource (no Origin header) allowed across routes
      const catRes = await handler(new Request('http://localhost/memory-manager/catalog'))
      assert.equal(catRes.status, 200)
      const catBody = await catRes.json()
      assert.equal(Array.isArray(catBody.sessions), true)

      const cfgRes = await handler(
        new Request('http://localhost/memory-manager/config?p=' + encodeURIComponent(JSON.stringify({ idleEvictMinutes: 55 }))),
      )
      assert.equal(cfgRes.status, 200)
      assert.equal((await cfgRes.json()).config.idleEvictMinutes, 55)

      const resetRes = await handler(
        new Request('http://localhost/memory-manager/action?p=' + encodeURIComponent(JSON.stringify({ action: 'reset-config' }))),
      )
      assert.equal(resetRes.status, 200)
      assert.equal((await resetRes.json()).config.idleEvictMinutes, DEFAULT_CONFIG.idleEvictMinutes)
    } finally {
      cleanup()
    }
  })

  it('satisfies package, coexistence, and artwork hygiene requirements', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'))
    assert.equal(pkg.name, 'dsh-memory-manager')
    assert.notEqual(pkg.private, true)
    assert.equal(pkg.license, 'MIT')
    assert.equal(pkg.icon, 'icon.svg')
    assert.ok(pkg.engines?.dsh)
    assert.ok(pkg.engines?.node)
    assert.equal(pkg.exports?.['.'], './index.js')

    const patchYml = readFileSync(join(ROOT_DIR, 'cordis.patch.yml'), 'utf8')
    assert.match(patchYml, /id:\s*memory-manager/)
    assert.match(patchYml, /name:\s*['"]?dsh-memory-manager['"]?/)
    assert.doesNotMatch(patchYml, /session-query-sqlite/)
    assert.doesNotMatch(patchYml, /memory-guard/)

    const clientJs = readFileSync(join(ROOT_DIR, 'client.js'), 'utf8')
    assert.match(clientJs, /id:\s*['"]dsh-memory-manager['"]/)
    assert.doesNotMatch(clientJs, /\/memory-guard/)
    assert.doesNotMatch(clientJs, /\.mg-|'mg-/)

    const iconSvg = readFileSync(join(ROOT_DIR, 'icon.svg'), 'utf8')
    assert.match(iconSvg, /width="36"/)
    assert.match(iconSvg, /height="36"/)
    assert.match(iconSvg, /viewBox="0 0 36 36"/)
    const rectDims = [...iconSvg.matchAll(/<rect\b[^>]*>/g)].map((m) => {
      const w = Number(m[0].match(/\bwidth="([\d.]+)"/)?.[1] || 0)
      const h = Number(m[0].match(/\bheight="([\d.]+)"/)?.[1] || 0)
      return { w, h }
    })
    for (const r of rectDims) {
      assert.ok(r.w < 28 && r.h < 28, `unexpected full-bleed background rect: ${r.w}x${r.h}`)
    }
  })
})
