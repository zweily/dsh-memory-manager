import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { API_ROUTES, DEFAULT_CONFIG, MemoryManagerController, apply, normalizeConfig } from '../index.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '..')
const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/

function createMockHarness(services = {}, opts = {}) {
  const listeners = new Map()
  const emitted = []
  const disposers = []
  const registeredRoutes = []
  const registeredFetchRoutes = new Map()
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
          return dispose
        },
      }
      cb(scope)
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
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

  if (services.connection === undefined && opts.withConnection) {
    services.connection = {
      fetch: {
        register(route) {
          if (!route || typeof route.path !== 'string' || !route.path.startsWith('/api/')) {
            throw new Error(`connection: invalid exact Fetch route ${JSON.stringify(route?.path)}`)
          }
          const endpoint = route.path.slice('/api/'.length)
          if (!endpoint || endpoint.split('/').some((seg) => !ENDPOINT_SEGMENT_PATTERN.test(seg))) {
            throw new Error(`connection: invalid exact Fetch route ${JSON.stringify(route.path)}`)
          }
          if (!Array.isArray(route.methods) || route.methods.length === 0) {
            throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} declares no methods`)
          }
          if (new Set(route.methods).size !== route.methods.length) {
            throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} repeats a method`)
          }
          if (route.requestBody !== 'buffered' && route.requestBody !== 'streaming') {
            throw new Error(`connection: invalid requestBody ${JSON.stringify(route.requestBody)}`)
          }
          if (typeof route.fetch !== 'function') {
            throw new Error(`connection: route ${JSON.stringify(route.path)} missing fetch handler`)
          }
          if (registeredFetchRoutes.has(route.path)) {
            throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} is already registered`)
          }
          registeredFetchRoutes.set(route.path, route)
          return () => {
            registeredFetchRoutes.delete(route.path)
          }
        },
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

  return { ctx, services, emitted, registeredRoutes, registeredFetchRoutes, cleanup }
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

    const ignoredInvalid = normalizeConfig({
      warmWindowDays: '',
      maxLiveSessions: null,
      idleEvictMinutes: undefined,
      warnIdleEvictMinutes: false,
      highIdleEvictMinutes: true,
      minLiveSeconds: 0,
    })
    assert.equal(ignoredInvalid.warmWindowDays, DEFAULT_CONFIG.warmWindowDays)
    assert.equal(ignoredInvalid.maxLiveSessions, DEFAULT_CONFIG.maxLiveSessions)
    assert.equal(ignoredInvalid.idleEvictMinutes, DEFAULT_CONFIG.idleEvictMinutes)
    assert.equal(ignoredInvalid.warnIdleEvictMinutes, DEFAULT_CONFIG.warnIdleEvictMinutes)
    assert.equal(ignoredInvalid.highIdleEvictMinutes, DEFAULT_CONFIG.highIdleEvictMinutes)
    assert.equal(ignoredInvalid.minLiveSeconds, 10)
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
        new Request('http://localhost/api/memory-manager/action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'pin-session', sessionId: 's-new', pinned: true }),
        }),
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
        new Request('http://localhost/api/memory-manager/heartbeat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ clientId: 'tab-1', activeSessionIds: ['s-hb'] }),
        }),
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

  it('registers exact authenticated /api/memory-manager/* routes on connection.fetch and enforces strict methods & origins', async () => {
    const { ctx, registeredRoutes, registeredFetchRoutes, cleanup } = createMockHarness(
      {},
      { withConnection: true, withWebServer: true },
    )
    apply(ctx, { idleEvictMinutes: 25 })
    try {
      // Must NOT register unauthenticated webServer routes even when webServer is present
      assert.equal(registeredRoutes.length, 0)
      assert.equal(registeredFetchRoutes.size, 5)
      assert.deepEqual([...registeredFetchRoutes.keys()].sort(), Object.values(API_ROUTES).sort())

      assert.deepEqual(registeredFetchRoutes.get(API_ROUTES.status).methods, ['GET'])
      assert.deepEqual(registeredFetchRoutes.get(API_ROUTES.catalog).methods, ['GET'])
      assert.deepEqual(registeredFetchRoutes.get(API_ROUTES.heartbeat).methods, ['POST'])
      assert.deepEqual(registeredFetchRoutes.get(API_ROUTES.config).methods, ['POST'])
      assert.deepEqual(registeredFetchRoutes.get(API_ROUTES.action).methods, ['POST'])
      for (const route of registeredFetchRoutes.values()) {
        assert.equal(route.requestBody, 'buffered')
      }

      const dispatch = (path, init) => {
        const route = registeredFetchRoutes.get(path)
        assert.ok(route, `missing registered route for ${path}`)
        return route.fetch(new Request(`http://localhost:3000${path}`, init))
      }

      // Cross-origin rejection
      const crossRes = await dispatch(API_ROUTES.status, {
        headers: { origin: 'http://evil.example', host: 'localhost:3000' },
      })
      assert.equal(crossRes.status, 403)

      // Same-origin allowed
      const sameRes = await dispatch(API_ROUTES.status, {
        headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
      })
      assert.equal(sameRes.status, 200)
      const statusBody = await sameRes.json()
      assert.equal(statusBody.config.idleEvictMinutes, 25)

      // Explicit default port equivalence allowed (e.g., https://app.example vs app.example:443)
      const defaultPortRes = await dispatch(API_ROUTES.status, {
        headers: { origin: 'https://app.example', host: 'app.example:443' },
      })
      assert.equal(defaultPortRes.status, 200)

      // Electron IPC / no Origin header allowed
      const catRes = await dispatch(API_ROUTES.catalog)
      assert.equal(catRes.status, 200)
      const catBody = await catRes.json()
      assert.equal(Array.isArray(catBody.sessions), true)

      // Disallow GET ?p=... mutations and wrong HTTP methods with 405
      const getActRes = await registeredFetchRoutes.get(API_ROUTES.action).fetch(
        new Request('http://localhost/api/memory-manager/action?p=' + encodeURIComponent(JSON.stringify({ action: 'sweep' }))),
      )
      assert.equal(getActRes.status, 405)
      assert.equal(getActRes.headers.get('allow'), 'POST')

      const getCfgRes = await registeredFetchRoutes.get(API_ROUTES.config).fetch(
        new Request('http://localhost/api/memory-manager/config?p=' + encodeURIComponent(JSON.stringify({ idleEvictMinutes: 55 }))),
      )
      assert.equal(getCfgRes.status, 405)
      assert.equal(getCfgRes.headers.get('allow'), 'POST')

      const getHbRes = await registeredFetchRoutes.get(API_ROUTES.heartbeat).fetch(
        new Request('http://localhost/api/memory-manager/heartbeat?p=' + encodeURIComponent(JSON.stringify({ activeSessionIds: ['s-1'] }))),
      )
      assert.equal(getHbRes.status, 405)
      assert.equal(getHbRes.headers.get('allow'), 'POST')

      const postStatusRes = await dispatch(API_ROUTES.status, { method: 'POST', body: '{}' })
      assert.equal(postStatusRes.status, 405)
      assert.equal(postStatusRes.headers.get('allow'), 'GET')

      // Malformed JSON returns 400
      const badJsonRes = await dispatch(API_ROUTES.config, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{bad json',
      })
      assert.equal(badJsonRes.status, 400)

      // Standard POST config & action
      const cfgRes = await dispatch(API_ROUTES.config, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idleEvictMinutes: 55 }),
      })
      assert.equal(cfgRes.status, 200)
      assert.equal((await cfgRes.json()).config.idleEvictMinutes, 55)

      const resetRes = await dispatch(API_ROUTES.action, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'reset-config' }),
      })
      assert.equal(resetRes.status, 200)
      assert.equal((await resetRes.json()).config.idleEvictMinutes, DEFAULT_CONFIG.idleEvictMinutes)
    } finally {
      cleanup()
    }
    assert.equal(registeredFetchRoutes.size, 0)
  })

  it('buckets client heartbeats by clientId across tabs, releases on closing, and prunes expired TTL entries', async () => {
    const sA = makeAgentSession('s-a')
    const sB = makeAgentSession('s-b')
    const sPend = makeAgentSession('s-pend')
    const { sessionsSvc, agentsSvc, sessions, agents } = makeSessionServices([sA, sB, sPend])
    const disposed = []
    const { ctx, cleanup } = createMockHarness({ sessions: sessionsSvc, agents: agentsSvc })
    const controller = new MemoryManagerController(ctx)
    controller.start()
    try {
      for (const item of [sA, sB, sPend]) {
        controller.trackHandle(
          item.id,
          async () => {
            disposed.push(item.id)
            sessions.delete(item.id)
            agents.delete(item.id)
          },
          'test',
          item.agent,
        )
      }

      const sendHb = (payload) =>
        controller.handleHttp(
          new Request('http://localhost/api/memory-manager/heartbeat', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }),
        )

      const r1 = await sendHb({
        clientId: 'tab-a',
        activeSessionId: 's-a',
        activeSessionIds: ['s-a'],
        pendingSessionIds: ['s-pend'],
      })
      assert.equal(r1.status, 200)
      assert.equal((await r1.json()).clientCount, 1)

      const r2 = await sendHb({
        clientId: 'tab-b',
        activeSessionId: 's-b',
        activeSessionIds: ['s-b'],
        pendingSessionIds: [],
      })
      assert.equal(r2.status, 200)
      assert.equal((await r2.json()).clientCount, 2)

      const stRes = await controller.handleHttp(new Request('http://localhost/api/memory-manager/status'))
      const stBody = await stRes.json()
      assert.equal(stBody.heartbeat.clientCount, 2)
      assert.equal(stBody.heartbeat.fresh, true)
      assert.equal(stBody.heartbeat.pendingCount, 1)
      assert.deepEqual([...stBody.heartbeat.activeSessionIds].sort(), ['s-a', 's-b'])

      // Both tabs' active sessions and tab-a's pending session are protected simultaneously
      assert.match((await controller.evictSession('s-a', 'idle', { ignoreIdleAge: true })).skipped, /active-view/)
      assert.match((await controller.evictSession('s-b', 'idle', { ignoreIdleAge: true })).skipped, /active-view/)
      assert.match((await controller.evictSession('s-pend', 'idle', { ignoreIdleAge: true })).skipped, /pending-interaction/)

      // Closing tab-a releases s-a and s-pend immediately while leaving tab-b protected
      const closeRes = await sendHb({ clientId: 'tab-a', closing: true })
      assert.equal(closeRes.status, 200)
      assert.equal((await closeRes.json()).clientCount, 1)

      assert.equal((await controller.evictSession('s-a', 'idle', { ignoreIdleAge: true })).ok, true)
      assert.equal((await controller.evictSession('s-pend', 'idle', { ignoreIdleAge: true })).ok, true)
      assert.match((await controller.evictSession('s-b', 'idle', { ignoreIdleAge: true })).skipped, /active-view/)

      // Backdate tab-b past HEARTBEAT_TTL_MS (60s) -> pruned cleanly
      controller.clientHeartbeats.get('tab-b').updatedAt = Date.now() - 61_000
      const stRes2 = await controller.handleHttp(new Request('http://localhost/api/memory-manager/status'))
      const stBody2 = await stRes2.json()
      assert.equal(stBody2.heartbeat.clientCount, 0)
      assert.equal(stBody2.heartbeat.fresh, false)
      assert.equal((await controller.evictSession('s-b', 'idle', { ignoreIdleAge: true })).ok, true)
      assert.deepEqual(disposed.sort(), ['s-a', 's-b', 's-pend'])
    } finally {
      controller.stop()
      cleanup()
    }
  })

  it('rejects Origin: null, enforces 64 KB body limit, validates IDs/caps, prunes trackedAgents, writes atomically, and tracks archive timers', async () => {
    const sLive = makeAgentSession('s-live')
    const { sessionsSvc, agentsSvc } = makeSessionServices([sLive])
    const workspaces = new Map([['ws-real', { id: 'ws-real', title: 'Real WS', sessionIds: ['s-live'] }]])
    const workspaceRegistry = {
      list: () => [...workspaces.values()],
      get: (id) => workspaces.get(id),
      archivedSessionIds: [],
    }
    const { ctx, cleanup } = createMockHarness({
      sessions: sessionsSvc,
      agents: agentsSvc,
      workspaceRegistry,
    })
    const controller = new MemoryManagerController(ctx)
    controller.start()
    try {
      // Origin: null rejected with 403 (with and without Host); Electron custom origin allowed
      const nullOriginWithHost = await controller.handleHttp(
        new Request('http://localhost:3000/api/memory-manager/status', {
          headers: { origin: 'null', host: 'localhost:3000' },
        }),
      )
      assert.equal(nullOriginWithHost.status, 403)

      const nullOriginNoHost = await controller.handleHttp(
        new Request('http://localhost:3000/api/memory-manager/status', {
          headers: { origin: 'NULL' },
        }),
      )
      assert.equal(nullOriginNoHost.status, 403)

      const electronOriginRes = await controller.handleHttp(
        new Request('http://localhost:3000/api/memory-manager/status', {
          headers: { origin: 'dsh-app://app' },
        }),
      )
      assert.equal(electronOriginRes.status, 200)

      // 64 KB body limit across /config, /heartbeat, /action (streamed and buffered fallback)
      const hugePayload = JSON.stringify({ pad: 'a'.repeat(70 * 1024) })
      for (const path of [API_ROUTES.config, API_ROUTES.heartbeat, API_ROUTES.action]) {
        const res = await controller.handleHttp(
          new Request(`http://localhost${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: hugePayload,
          }),
        )
        assert.equal(res.status, 413)
      }
      const headerTooBigRes = await controller.handleHttp({
        method: 'POST',
        url: `http://localhost${API_ROUTES.config}`,
        headers: new Headers({ 'content-length': String(70 * 1024) }),
        text: async () => '{}',
      })
      assert.equal(headerTooBigRes.status, 413)

      const fallbackTooBigRes = await controller.handleHttp({
        method: 'POST',
        url: `http://localhost${API_ROUTES.action}`,
        headers: new Headers(),
        body: null,
        text: async () => hugePayload,
      })
      assert.equal(fallbackTooBigRes.status, 413)

      // /heartbeat only touches live sessions and caps active/pending IDs at 256
      const manyIds = Array.from({ length: 270 }, (_, i) => `cold-${i}`)
      const hbRes = await controller.handleHttp(
        new Request(`http://localhost${API_ROUTES.heartbeat}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            clientId: 'cap-tab',
            activeSessionId: 's-live',
            activeSessionIds: ['s-cold', ...manyIds],
            pendingSessionIds: manyIds,
          }),
        }),
      )
      assert.equal(hbRes.status, 200)
      assert.equal(controller.trackedAgents.has('s-live'), true)
      assert.equal(controller.trackedAgents.has('s-cold'), false)
      const hbEntry = controller.clientHeartbeats.get('cap-tab')
      assert.equal(hbEntry.activeSessionIds.size, 256)
      assert.equal(hbEntry.pendingSessionIds.size, 256)

      // runSweep prunes stale non-live entries from trackedAgents while keeping live & evicting
      controller.touchSession('s-stale')
      controller.touchSession('s-evicting')
      controller.evicting.add('s-evicting')
      assert.equal(controller.trackedAgents.has('s-stale'), true)
      await controller.runSweep('test-prune')
      assert.equal(controller.trackedAgents.has('s-stale'), false)
      assert.equal(controller.trackedAgents.has('s-live'), true)
      assert.equal(controller.trackedAgents.has('s-evicting'), true)
      controller.evicting.delete('s-evicting')

      // Action ID validation & pin caps
      const sendAction = (body) =>
        controller.handleHttp(
          new Request(`http://localhost${API_ROUTES.action}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
        )

      for (const badBody of [
        { action: 'evict-session', sessionId: '' },
        { action: 'evict-session', sessionId: 'x'.repeat(257) },
        { action: 'evict-session', sessionId: 'bad\nid' },
        { action: 'prewarm-session', sessionId: '   ' },
        { action: 'pin-session', sessionId: '', pinned: true },
        { action: 'evict-workspace', workspaceId: '' },
        { action: 'wake-workspace', workspaceId: 'w'.repeat(257) },
        { action: 'hibernate-workspace', workspaceId: '' },
        { action: 'pin-workspace', workspaceId: '', pinned: true },
      ]) {
        const res = await sendAction(badBody)
        assert.equal(res.status, 400)
      }

      const missingWsPinRes = await sendAction({ action: 'pin-workspace', workspaceId: 'ws-missing', pinned: true })
      assert.equal(missingWsPinRes.status, 404)

      controller.state.pinnedWorkspaces.push('ws-removed')
      const unpinMissingWsRes = await sendAction({ action: 'pin-workspace', workspaceId: 'ws-removed', pinned: false })
      assert.equal(unpinMissingWsRes.status, 200)
      assert.equal(controller.state.pinnedWorkspaces.includes('ws-removed'), false)

      for (let i = 0; i < 256; i += 1) {
        controller.state.pinnedSessions.push(`pin-${i}`)
        const wid = `ws-cap-${i}`
        workspaces.set(wid, { id: wid, title: wid, sessionIds: [] })
        controller.state.pinnedWorkspaces.push(wid)
      }
      const capSessionRes = await sendAction({ action: 'pin-session', sessionId: 'pin-overflow', pinned: true })
      assert.equal(capSessionRes.status, 400)

      workspaces.set('ws-overflow', { id: 'ws-overflow', title: 'Overflow', sessionIds: [] })
      const capWsRes = await sendAction({ action: 'pin-workspace', workspaceId: 'ws-overflow', pinned: true })
      assert.equal(capWsRes.status, 400)

      // Atomic config & state saves leave no .tmp leftovers
      const cfgSaveRes = await controller.handleHttp(
        new Request(`http://localhost${API_ROUTES.config}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ idleEvictMinutes: 42 }),
        }),
      )
      assert.equal(cfgSaveRes.status, 200)
      const mmDir = join(tempHome, 'memory-manager')
      const entries = readdirSync(mmDir)
      assert.equal(entries.some((f) => f.endsWith('.tmp')), false)
      assert.equal(entries.includes('config.json'), true)
      assert.equal(entries.includes('state.json'), true)
      if (process.platform !== 'win32') {
        assert.equal(statSync(mmDir).mode & 0o777, 0o700)
        assert.equal(statSync(join(mmDir, 'config.json')).mode & 0o777, 0o600)
        assert.equal(statSync(join(mmDir, 'state.json')).mode & 0o777, 0o600)
      }

      // Archive timer is tracked and cleared on stop()
      ctx.emit('workspace/session-archived', { sessionId: 's-live' })
      assert.equal(controller.archiveTimers.size, 1)
      controller.stop()
      assert.equal(controller.archiveTimers.size, 0)
    } finally {
      controller.stop()
      cleanup()
    }
  })

  it('satisfies package, coexistence, transport, and artwork hygiene requirements', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'))
    assert.equal(pkg.name, 'dsh-memory-manager')
    assert.equal(pkg.version, '0.2.2')
    assert.notEqual(pkg.private, true)
    assert.equal(pkg.license, 'MIT')
    assert.equal(pkg.icon, 'icon.svg')
    assert.equal(pkg.scripts?.prepublishOnly, 'npm run check && npm test')
    assert.equal(pkg.publishConfig?.access, 'public')
    assert.equal(pkg.publishConfig?.registry, 'https://registry.npmjs.org/')
    assert.equal(pkg.repository?.type, 'git')
    assert.equal(pkg.repository?.url, 'git+https://github.com/zweily/dsh-memory-manager.git')
    assert.equal(pkg.homepage, 'https://github.com/zweily/dsh-memory-manager#readme')
    assert.equal(pkg.bugs?.url, 'https://github.com/zweily/dsh-memory-manager/issues')
    assert.ok(pkg.engines?.dsh)
    assert.ok(pkg.engines?.node)
    assert.equal(pkg.exports?.['.'], './index.js')

    const patchYml = readFileSync(join(ROOT_DIR, 'cordis.patch.yml'), 'utf8')
    assert.match(patchYml, /id:\s*memory-manager/)
    assert.match(patchYml, /name:\s*['"]?dsh-memory-manager['"]?/)
    assert.doesNotMatch(patchYml, /session-query-sqlite/)
    assert.doesNotMatch(patchYml, /memory-guard/)

    const indexJs = readFileSync(join(ROOT_DIR, 'index.js'), 'utf8')
    assert.doesNotMatch(indexJs, /webServer/)

    const clientJs = readFileSync(join(ROOT_DIR, 'client.js'), 'utf8')
    assert.match(clientJs, /id:\s*['"]dsh-memory-manager['"]/)
    assert.doesNotMatch(clientJs, /\/memory-guard/)
    assert.doesNotMatch(clientJs, /\.mg-|'mg-/)
    assert.match(clientJs, /['"]api\/memory-manager['"]/)
    assert.doesNotMatch(clientJs, /['"]\/memory-manager/)
    assert.doesNotMatch(clientJs, /['"]\/api\/memory-manager/)
    assert.doesNotMatch(clientJs, /[?&]p=/)
    assert.match(clientJs, /__DSH_TRANSPORT__/)
    assert.match(clientJs, /method:\s*['"]POST['"]/)
    assert.match(clientJs, /\bclientId\b/)
    assert.match(clientJs, /\bpagehide\b/)
    assert.match(clientJs, /\['warmWindowDays',\s*0\.25,\s*365,\s*0\.25\]/)
    assert.match(clientJs, /\['maxLiveSessions',\s*1,\s*100,\s*1\]/)
    assert.match(clientJs, /\['warnIdleEvictMinutes',\s*0\.5,\s*240,\s*0\.5\]/)
    assert.match(clientJs, /warnRssMb:\s*1200,\s*highRssMb:\s*1800/)
    assert.doesNotMatch(clientJs, /warnRssMb:\s*900/)
    assert.doesNotMatch(clientJs, /Number\(ev\.target\.value\)/)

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

    // Verify README raw GitHub preview images exist locally, stay compact, and are included in package.json#files while promo stays excluded
    const filesList = Array.isArray(pkg.files) ? pkg.files : []
    assert.ok(filesList.includes('docs/*.png'), 'package.json#files must include docs/*.png')
    assert.equal(filesList.some((entry) => /^promo(\/|$)/i.test(entry)), false, 'promo directory must not be published in npm tarball')
    const gitignore = readFileSync(join(ROOT_DIR, '.gitignore'), 'utf8')
    assert.match(gitignore, /^promo\/$/m, '.gitignore must exclude promo/ from the public repository')

    const readme = readFileSync(join(ROOT_DIR, 'README.md'), 'utf8')
    assert.match(readme, /--profile web/)
    assert.match(readme, /--profile desktop/)
    assert.match(readme, /\/api\/memory-manager/)
    const readmeImages = [...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)]
      .map((m) => m[1].trim())
      .filter((dest) => !/^https:\/\/img\.shields\.io\//i.test(dest))
    assert.ok(readmeImages.length >= 3, 'README.md should embed sanitized preview images')
    const rawPrefix = /^https:\/\/raw\.githubusercontent\.com\/zweily\/dsh-memory-manager\/main\/(docs\/[^/]+\.png)$/
    for (const imgUrl of readmeImages) {
      const match = imgUrl.match(rawPrefix)
      assert.ok(match, `README image must use raw GitHub docs/*.png URL: ${imgUrl}`)
      const relPath = match[1]
      const fullPath = join(ROOT_DIR, ...relPath.split('/'))
      assert.equal(existsSync(fullPath), true, `missing README image: ${relPath}`)
      const sizeBytes = statSync(fullPath).size
      assert.ok(sizeBytes > 0 && sizeBytes < 512 * 1024, `README image ${relPath} size (${sizeBytes}) must be < 512 KB`)
    }
  })
})
