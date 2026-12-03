window.__ModuleLoader__.load({
  id: 'dsh-memory-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useState, useCallback } = React

    const PACKAGE_ID = 'dsh-memory-manager'
    const NS = 'memoryManager'
    const PANEL_ID = 'memory-manager'
    const API_BASE = 'api/memory-manager'
    const POLICY_NUM_FIELDS = [
      ['warmWindowDays', 0.25, 365, 0.25],
      ['maxLiveSessions', 1, 100, 1],
      ['idleEvictMinutes', 1, 1440, 1],
      ['warnIdleEvictMinutes', 0.5, 240, 0.5],
      ['highIdleEvictMinutes', 1, 120, 1],
      ['minLiveSeconds', 10, 3600, 10],
      ['warnRssMb', 256, 32768, 50],
      ['highRssMb', 384, 65536, 50],
      ['checkIntervalSec', 10, 600, 5],
      ['prewarmLeadSec', 15, 600, 15],
      ['scheduleMinGapSec', 30, 3600, 30],
    ]
    const POLICY_NUM_KEY_SET = new Set(POLICY_NUM_FIELDS.map(([k]) => k))

    function apiFetch(subPath, init = {}) {
      const carrier = typeof globalThis !== 'undefined' ? globalThis.__DSH_TRANSPORT__?.fetch : undefined
      const send = typeof carrier === 'function' ? carrier : fetch
      const cleanSub = String(subPath || '').replace(/^\/+/, '')
      return send(`${API_BASE}/${cleanSub}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...init,
      })
    }

    function createClientId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return `mm-${crypto.randomUUID()}`
        }
      } catch {}
      return `mm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    }

    const zh = {
      panel: '内存管家',
      title: '内存管家',
      subtitle: '按需懒加载 · 闲置自动卸载 · 定时任务提前预热 · 休眠工作区下移保留',
      refresh: '刷新',
      refreshing: '刷新中…',
      'tab.overview': '内存总览',
      'tab.catalog': '全量检索与工作区',
      'tab.schedules': '定时预热',
      'tab.settings': '策略与日志',
      'level.normal': '正常',
      'level.warn': '偏高',
      'level.high': '高水位',
      'stat.rss': 'Host 物理内存 (RSS)',
      'stat.heap': 'V8 堆已用 / 总计',
      'stat.live': '内存中会话 (Live)',
      'stat.workspaces': '活跃 / 休眠工作区',
      'stat.scheduled': '定时预热监控',
      'stat.evicted': '累计卸载 / 预热',
      'action.sweep': '立即清理闲置',
      'action.reorder': '重排工作区顺序',
      'action.clearCache': '清冷读缓存',
      'action.evict': '卸载释放',
      'action.forceEvict': '强制卸载',
      'action.open': '打开会话',
      'action.wakeOpen': '唤醒并打开',
      'action.pin': '锁定常驻',
      'action.unpin': '取消锁定',
      'action.prewarm': '立即预热',
      'action.wakeWs': '唤醒上移',
      'action.hibernateWs': '休眠下移',
      'action.evictWs': '卸载本区闲置',
      'action.save': '保存配置',
      'action.reset': '恢复默认',
      'section.live': '当前内存中会话（Live）',
      'section.workspaces': '工作区状态与排序（活跃置顶 · 休眠下移保留）',
      'section.sessions': '全量会话零解包检索',
      'section.schedules': '定时任务空闲卸载与触发前预热',
      'section.config': '内存管理策略配置',
      'section.audit': '最近审计日志',
      'empty.live': '当前没有常驻内存的 Live 会话，内存保持在轻量化状态。',
      'empty.catalog': '没有匹配当前筛选条件的会话。',
      'empty.schedules': '当前没有启用的定时任务。',
      'empty.audit': '暂无卸载、预热或重排记录。',
      'search.placeholder': '按会话标题、工作区名称、路径或 Session ID 零解包检索…',
      'filter.all': '全部',
      'filter.live': '内存中',
      'filter.scheduled': '定时任务',
      'filter.hibernated': '休眠工作区',
      'filter.large': '大体积 (>5MB)',
      'filter.archived': '已归档',
      'badge.live': 'Live',
      'badge.cold': '冷态',
      'badge.running': '运行中',
      'badge.activeWs': '活跃工作区',
      'badge.hibernatedWs': '休眠工作区',
      'badge.pinned': '常驻锁定',
      'badge.scheduled': '定时任务',
      'badge.keepalive': '常驻进程',
      'badge.prewarmed': '已预热保护',
      'badge.archived': '已归档',
      'badge.untracked': '启动前已加载',
      'prot.running': '运行中',
      'prot.agent-maintenance': '上下文压缩中',
      'prot.agent-unverified': '状态待确认',
      'prot.recent-work': '刚完成任务冷却',
      'prot.subagent-running': '子任务运行中',
      'prot.client-following': '页面打开中',
      'prot.active-view': '当前查看',
      'prot.pending-interaction': '待审批/提问',
      'prot.job-running': '后台作业',
      'prot.inbox-queued': '队列待处理',
      'prot.pinned-ram': '手动锁定',
      'prot.schedule-running': '定时执行中',
      'prot.schedule-prewarmed': '预热保护中',
      'prot.schedule-pinned': '定时保活',
      'prot.schedule-soon': '即将触发',
      'prot.grace-period': '刚加载保护',
      'prot.subagent': '子会话',
      'prot.untracked': '启动前已加载',
      'cfg.enabled': '启用自动内存清理',
      'cfg.warmWindowDays': '默认活跃工作区窗口（天）',
      'cfg.maxLiveSessions': '常规最大 Live 会话数',
      'cfg.idleEvictMinutes': '常规闲置自动卸载（分钟）',
      'cfg.warnIdleEvictMinutes': '偏高水位闲置卸载（分钟）',
      'cfg.highIdleEvictMinutes': '高水位最小闲置保护（分钟）',
      'cfg.minLiveSeconds': '新加载最小保护时长（秒）',
      'cfg.warnRssMb': '偏高水位阈值 RSS（MB）',
      'cfg.highRssMb': '高水位紧急阈值 RSS（MB）',
      'cfg.checkIntervalSec': '后台巡检周期（秒）',
      'cfg.scheduleIdleEvict': '定时任务两次触发间隙允许卸载',
      'cfg.prewarmLeadSec': '定时触发前预热提前量（秒）',
      'cfg.scheduleMinGapSec': '允许间隙卸载的最小剩余间隔（秒）',
      'cfg.autoSortWorkspaces': '自动将休眠工作区下移（保留在左侧栏）',
      'cfg.sortActiveByRecency': '活跃/休眠分组内按最近活跃倒序',
      'cfg.autoEvictOnArchive': '会话归档后立即卸载内存',
      'cfg.autoClearColdCacheOnWarn': '偏高水位自动清理冷读缓存',
      'cfg.autoCollapseHibernated': '自动折叠左侧栏休眠工作区',
      'hint.schedulePrewarm': '定时任务在两次触发间隙若空闲且距下次触发大于「提前量 + 最小间隔」，会自动卸载省内存，并在触发前提前自动预热加载回内存。',
      'hint.workspaceOrder': '休眠工作区不会从左侧栏移除，而是自动下移到活跃工作区下方；打开其任意会话或点击「唤醒上移」会立即恢复至上方活跃区。',
      'notice.saved': '策略配置已保存并立即生效。',
      'notice.reset': '已恢复默认策略配置并立即生效。',
      'notice.swept': '巡检完成：卸载 {n} 个闲置会话，清理 {c} 条冷读缓存。',
      'notice.evicted': '已卸载会话释放内存（RSS {before} → {after} MB）。',
      'notice.evictSkipped': '未卸载：{reason}',
      'notice.prewarmed': '会话已预热加载进内存并开启触发保护。',
      'notice.reordered': '工作区顺序已更新（活跃 {a} 个置顶，休眠 {h} 个下移）。',
      'notice.orderSame': '当前工作区顺序已符合活跃置顶规则，无需变动。',
      'notice.wokeWs': '工作区已唤醒并移至左侧栏上方活跃区。',
      'notice.hibernatedWs': '工作区已休眠下移，并卸载了 {n} 个空闲会话。',
      'notice.cacheCleared': '已清理 {n} 条未锁定冷读缓存。',
      'icon.label': '内存管家',
      'time.now': '刚刚',
      'time.sec': '{n} 秒',
      'time.min': '{n} 分钟',
      'time.hour': '{n} 小时',
      'time.day': '{n} 天',
      'time.ago': '{v}前',
      'time.in': '{v}后',
    }

    const en = {
      panel: 'Memory Manager',
      title: 'Memory Manager',
      subtitle: 'Lazy session loading · Idle eviction · Schedule pre-warming · Active-first workspace ordering',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      'tab.overview': 'Overview',
      'tab.catalog': 'Catalog & Workspaces',
      'tab.schedules': 'Schedule Prewarm',
      'tab.settings': 'Policy & Audit',
      'level.normal': 'Normal',
      'level.warn': 'Elevated',
      'level.high': 'High Watermark',
      'stat.rss': 'Host RSS Memory',
      'stat.heap': 'V8 Heap Used / Total',
      'stat.live': 'Live Sessions in RAM',
      'stat.workspaces': 'Active / Hibernated WS',
      'stat.scheduled': 'Scheduled Targets',
      'stat.evicted': 'Evicted / Prewarmed',
      'action.sweep': 'Sweep Idle Now',
      'action.reorder': 'Reorder Workspaces',
      'action.clearCache': 'Clear Cold Cache',
      'action.evict': 'Unload',
      'action.forceEvict': 'Force Unload',
      'action.open': 'Open',
      'action.wakeOpen': 'Wake & Open',
      'action.pin': 'Pin in RAM',
      'action.unpin': 'Unpin',
      'action.prewarm': 'Prewarm Now',
      'action.wakeWs': 'Wake & Move Up',
      'action.hibernateWs': 'Hibernate & Move Down',
      'action.evictWs': 'Unload Idle',
      'action.save': 'Save Policy',
      'action.reset': 'Reset Defaults',
      'section.live': 'Live Sessions in Memory',
      'section.workspaces': 'Workspaces (Active on Top · Hibernated Below)',
      'section.sessions': 'Zero-Unpack Full Session Search',
      'section.schedules': 'Scheduled Idle-Gap Eviction & Pre-Warming',
      'section.config': 'Memory Policy',
      'section.audit': 'Recent Audit Log',
      'empty.live': 'No live sessions resident in memory right now.',
      'empty.catalog': 'No sessions match the current search or filter.',
      'empty.schedules': 'No active scheduled tasks found.',
      'empty.audit': 'No eviction, prewarm, or reorder events yet.',
      'search.placeholder': 'Zero-unpack search by title, workspace, path, or session ID…',
      'filter.all': 'All',
      'filter.live': 'Live',
      'filter.scheduled': 'Scheduled',
      'filter.hibernated': 'Hibernated WS',
      'filter.large': 'Large (>5MB)',
      'filter.archived': 'Archived',
      'badge.live': 'Live',
      'badge.cold': 'Cold',
      'badge.running': 'Running',
      'badge.activeWs': 'Active',
      'badge.hibernatedWs': 'Hibernated',
      'badge.pinned': 'Pinned RAM',
      'badge.scheduled': 'Scheduled',
      'badge.keepalive': 'Keepalive',
      'badge.prewarmed': 'Prewarmed',
      'badge.archived': 'Archived',
      'badge.untracked': 'Pre-plugin',
      'prot.running': 'Running',
      'prot.agent-maintenance': 'Compacting',
      'prot.agent-unverified': 'Status unverified',
      'prot.recent-work': 'Post-work cooldown',
      'prot.subagent-running': 'Subagent running',
      'prot.client-following': 'Open in UI',
      'prot.active-view': 'Active view',
      'prot.pending-interaction': 'Pending UI',
      'prot.job-running': 'Bg job',
      'prot.inbox-queued': 'Queued inbox',
      'prot.pinned-ram': 'Pinned',
      'prot.schedule-running': 'Schedule running',
      'prot.schedule-prewarmed': 'Prewarm guard',
      'prot.schedule-pinned': 'Schedule pinned',
      'prot.schedule-soon': 'Triggering soon',
      'prot.grace-period': 'Grace period',
      'prot.subagent': 'Subagent',
      'prot.untracked': 'Pre-plugin',
      'cfg.enabled': 'Enable automatic memory sweeps',
      'cfg.warmWindowDays': 'Active workspace recency window (days)',
      'cfg.maxLiveSessions': 'Max live sessions (normal level)',
      'cfg.idleEvictMinutes': 'Normal idle eviction timeout (minutes)',
      'cfg.warnIdleEvictMinutes': 'Elevated-RSS idle timeout (minutes)',
      'cfg.highIdleEvictMinutes': 'High-RSS min idle guard (minutes)',
      'cfg.minLiveSeconds': 'Minimum live grace period (seconds)',
      'cfg.warnRssMb': 'Elevated RSS threshold (MB)',
      'cfg.highRssMb': 'High-watermark RSS threshold (MB)',
      'cfg.checkIntervalSec': 'Governor sweep interval (seconds)',
      'cfg.scheduleIdleEvict': 'Allow idle-gap eviction for scheduled sessions',
      'cfg.prewarmLeadSec': 'Pre-warm lead time before trigger (seconds)',
      'cfg.scheduleMinGapSec': 'Min extra gap required to evict (seconds)',
      'cfg.autoSortWorkspaces': 'Move hibernated workspaces down (keep in sidebar)',
      'cfg.sortActiveByRecency': 'Sort inside active/hibernated groups by recency',
      'cfg.autoEvictOnArchive': 'Evict immediately when a session is archived',
      'cfg.autoClearColdCacheOnWarn': 'Auto-clear cold read cache on elevated RSS',
      'cfg.autoCollapseHibernated': 'Auto-collapse hibernated workspaces in sidebar',
      'hint.schedulePrewarm': 'Scheduled sessions can unload during long idle gaps and are automatically pre-warmed ahead of trigger time so runs never drop.',
      'hint.workspaceOrder': 'Hibernated workspaces stay in the left sidebar below active ones. Opening any session inside promotes its workspace back up.',
      'notice.saved': 'Policy saved and applied.',
      'notice.reset': 'Policy reset to defaults and applied.',
      'notice.swept': 'Sweep done: unloaded {n} idle sessions, cleared {c} cold cache entries.',
      'notice.evicted': 'Session unloaded (RSS {before} → {after} MB).',
      'notice.evictSkipped': 'Not unloaded: {reason}',
      'notice.prewarmed': 'Session pre-warmed in memory with trigger protection.',
      'notice.reordered': 'Workspaces reordered ({a} active on top, {h} hibernated below).',
      'notice.orderSame': 'Workspace order already matches active-first rules.',
      'notice.wokeWs': 'Workspace woken and moved to active section.',
      'notice.hibernatedWs': 'Workspace hibernated & moved down ({n} idle sessions unloaded).',
      'notice.cacheCleared': 'Cleared {n} unpinned cold-read cache entries.',
      'icon.label': 'Memory Manager',
      'time.now': 'just now',
      'time.sec': '{n}s',
      'time.min': '{n}m',
      'time.hour': '{n}h',
      'time.day': '{n}d',
      'time.ago': '{v} ago',
      'time.in': 'in {v}',
    }

    const css = `
      .mm-root{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;overflow:auto;padding:calc(var(--dsh-frame-top-clearance,0px) + 24px) 28px 40px;color:var(--dsw-alias-label-primary);font-family:inherit;}
      .mm-header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;}
      .mm-title-wrap{display:flex;flex-direction:column;gap:4px;min-width:0;}
      .mm-title-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
      .mm-title{margin:0;font-size:20px;line-height:28px;font-weight:600;color:var(--dsw-alias-label-primary);}
      .mm-subtitle{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
      .mm-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
      .mm-btn{appearance:none;padding:5px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer;transition:background 120ms,border-color 120ms;}
      .mm-btn:hover:not(:disabled){background:var(--dsw-alias-bg-overlay);border-color:var(--dsw-alias-brand-primary);}
      .mm-btn:disabled{opacity:0.5;cursor:default;}
      .mm-btn.is-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);}
      .mm-btn.is-warn{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary);}
      .mm-btn.is-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);}
      .mm-btn.is-sm{padding:3px 8px;font-size:11.5px;}
      .mm-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11px;line-height:16px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);white-space:nowrap;}
      .mm-pill.is-ok{border-color:#2da44e;color:#2da44e;background:rgba(45,164,78,0.1);}
      .mm-pill.is-info{border-color:#2f81f7;color:#2f81f7;background:rgba(47,129,247,0.1);}
      .mm-pill.is-warn{border-color:#d29922;color:#d29922;background:rgba(210,153,34,0.12);}
      .mm-pill.is-danger{border-color:#f85149;color:#f85149;background:rgba(248,81,73,0.12);}
      .mm-pill.is-violet{border-color:#a371f7;color:#a371f7;background:rgba(163,113,247,0.12);}
      .mm-dot{width:6px;height:6px;border-radius:999px;background:currentColor;}
      .mm-banner{margin-top:12px;padding:8px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
      .mm-banner.is-ok{border-color:#2da44e;color:#2da44e;}
      .mm-banner.is-warn{border-color:#d29922;color:#d29922;}
      .mm-banner.is-error{border-color:#f85149;color:#f85149;}
      .mm-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:10px;margin-top:14px;}
      .mm-stat{padding:11px 13px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:4px;}
      .mm-stat-label{font-size:11.5px;color:var(--dsw-alias-label-secondary);}
      .mm-stat-val{font-size:19px;font-weight:700;line-height:24px;color:var(--dsw-alias-label-primary);}
      .mm-stat-sub{font-size:11px;color:var(--dsw-alias-label-secondary);}
      .mm-bar-wrap{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;margin-top:4px;}
      .mm-bar-fill{height:100%;border-radius:999px;transition:width 240ms ease;}
      .mm-tabs{display:flex;align-items:center;gap:4px;margin-top:16px;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap;}
      .mm-tab{appearance:none;padding:7px 13px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:18px;cursor:pointer;}
      .mm-tab:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}
      .mm-tab.is-active{border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:500;}
      .mm-body{display:flex;flex-direction:column;gap:14px;margin-top:14px;}
      .mm-section-title{margin:0;font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary);display:flex;align-items:center;justify-content:space-between;gap:8px;}
      .mm-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);padding:8px 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);}
      .mm-list{display:flex;flex-direction:column;gap:8px;}
      .mm-card{padding:11px 13px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:7px;}
      .mm-card:hover{background:var(--dsw-alias-bg-layer-2);}
      .mm-card.is-hibernated{opacity:0.86;border-style:dashed;}
      .mm-card-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;}
      .mm-card-main{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1;}
      .mm-card-title{font-size:13.5px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      .mm-card-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:11.5px;color:var(--dsw-alias-label-secondary);}
      .mm-card-actions{display:flex;flex-wrap:wrap;gap:6px;flex:none;align-items:center;}
      .mm-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
      .mm-input{box-sizing:border-box;flex:1;min-width:220px;padding:7px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;}
      .mm-filter-row{display:flex;flex-wrap:wrap;gap:5px;}
      .mm-filter-chip{appearance:none;padding:4px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;cursor:pointer;}
      .mm-filter-chip.is-active{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:rgba(47,129,247,0.1);}
      .mm-ws-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:9px;}
      .mm-form{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px;padding:12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);}
      .mm-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary);}
      .mm-field.is-toggle{flex-direction:row;align-items:center;gap:8px;color:var(--dsw-alias-label-primary);padding:4px 0;}
      .mm-num{box-sizing:border-box;width:100%;padding:5px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;}
      .mm-audit{display:flex;flex-direction:column;gap:4px;max-height:320px;overflow:auto;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);font-family:ui-monospace,Consolas,monospace;font-size:11.5px;}
      .mm-audit-row{display:flex;gap:8px;line-height:18px;color:var(--dsw-alias-label-secondary);word-break:break-word;}
      .mm-audit-time{flex:none;opacity:0.75;}
      .mm-audit-kind{flex:none;min-width:86px;color:var(--dsw-alias-brand-primary);}
      .mm-empty{padding:24px 16px;text-align:center;border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;font-size:12.5px;color:var(--dsw-alias-label-secondary);}
      .mm-icon-wrap{position:relative;display:inline-flex;align-items:center;justify-content:center;}
      .mm-icon-badge{position:absolute;top:-3px;right:-5px;box-sizing:border-box;min-width:14px;height:14px;padding:0 3px;border-radius:999px;font-size:9px;line-height:12px;text-align:center;font-weight:700;background:var(--dsw-alias-bg-base);}
      .mm-icon-badge.is-normal{border:1px solid #1E7B6D;color:#1E7B6D;}
      .mm-icon-badge.is-warn{border:1px solid #d29922;color:#d29922;}
      .mm-icon-badge.is-high{border:1px solid #f85149;color:#f85149;}
    `

    function installStyles() {
      if (typeof document === 'undefined') return () => {}
      const tag = document.createElement('style')
      tag.dataset.plugin = PACKAGE_ID
      tag.textContent = css
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    const selectIdentity = (v) => v
    const EMPTY_SESSIONS = { ids: [], byId: {}, phase: 'pending' }

    function readHook(hook, fallback) {
      if (typeof hook !== 'function') return fallback
      try {
        const value = hook(selectIdentity)
        return value === undefined ? fallback : value
      } catch {
        return fallback
      }
    }

    function statusEntries(source) {
      if (!source) return []
      if (typeof source.get === 'function' && typeof source.forEach === 'function') {
        const out = []
        source.forEach((v, k) => out.push([k, v]))
        return out
      }
      if (typeof source === 'object') return Object.entries(source)
      return []
    }

    // Shared client status store so icon badge & panel share one poll
    function createStatusStore(uiWorkspace) {
      let data = null
      let error = ''
      let loading = false
      const listeners = new Set()
      let timer = null
      let lastCollapsedSig = ''

      const emit = () => {
        for (const fn of listeners) {
          try {
            fn()
          } catch {}
        }
      }

      const syncCollapsedHibernated = (payload) => {
        try {
          if (!payload?.config?.autoCollapseHibernated) return
          const ids = Array.isArray(payload.hibernatedWorkspaceIds) ? payload.hibernatedWorkspaceIds : []
          const sig = ids.join(',')
          if (!sig || sig === lastCollapsedSig) return
          lastCollapsedSig = sig

          // Prefer live uiWorkspace view store if available so React state updates immediately
          const view = uiWorkspace && uiWorkspace.view
          const setExpanded =
            (view && typeof view.setGroupExpanded === 'function' && ((k, v) => view.setGroupExpanded(k, v))) ||
            (view?.actions && typeof view.actions.setGroupExpanded === 'function' && ((k, v) => view.actions.setGroupExpanded(k, v)))
          if (setExpanded) {
            for (const wid of ids) {
              try {
                setExpanded(wid, false)
              } catch {}
            }
            return
          }

          if (typeof localStorage === 'undefined') return
          const raw = localStorage.getItem('dsh.workspace.view.v5')
          if (!raw) return
          const parsed = JSON.parse(raw)
          if (!parsed || typeof parsed !== 'object') return
          const exp = parsed.groupExpansion && typeof parsed.groupExpansion === 'object' ? parsed.groupExpansion : {}
          let dirty = false
          for (const wid of ids) {
            if (exp[wid] !== false) {
              exp[wid] = false
              dirty = true
            }
          }
          if (dirty) {
            parsed.groupExpansion = exp
            localStorage.setItem('dsh.workspace.view.v5', JSON.stringify(parsed))
          }
        } catch {}
      }

      const refresh = async () => {
        if (loading) return data
        loading = true
        emit()
        try {
          const resp = await apiFetch(`status?_=${Date.now()}`)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          data = await resp.json()
          error = ''
          syncCollapsedHibernated(data)
        } catch (err) {
          error = String(err?.message || err)
        } finally {
          loading = false
          emit()
        }
        return data
      }

      const start = () => {
        if (timer) return
        void refresh()
        timer = setInterval(() => {
          void refresh()
        }, 15_000)
      }

      const stop = () => {
        if (timer) {
          clearInterval(timer)
          timer = null
        }
      }

      return {
        subscribe(fn) {
          listeners.add(fn)
          return () => listeners.delete(fn)
        },
        getSnapshot() {
          return { data, error, loading }
        },
        refresh,
        start,
        stop,
      }
    }

    async function postJson(subPath, body, extraInit = {}) {
      const resp = await apiFetch(subPath, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
        ...extraInit,
      })
      const json = await resp.json().catch(() => ({}))
      if (!resp.ok) throw new Error(json?.error || `HTTP ${resp.status}`)
      return json
    }

    function fmtDuration(sec, t) {
      const s = Math.max(0, Math.round(Number(sec) || 0))
      if (s < 60) return t('time.sec', { n: s })
      const m = Math.floor(s / 60)
      if (m < 60) return t('time.min', { n: m })
      const hr = Math.floor(m / 60)
      if (hr < 48) return t('time.hour', { n: hr })
      return t('time.day', { n: Math.floor(hr / 24) })
    }

    function fmtRelTime(ms, t) {
      const time = typeof ms === 'number' ? ms : Date.parse(String(ms || ''))
      if (!Number.isFinite(time) || time <= 0) return '—'
      const diffSec = Math.round((Date.now() - time) / 1000)
      if (Math.abs(diffSec) < 30) return t('time.now')
      if (diffSec > 0) return t('time.ago', { v: fmtDuration(diffSec, t) })
      return t('time.in', { v: fmtDuration(-diffSec, t) })
    }

    function fmtClock(iso) {
      if (!iso) return ''
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) return String(iso)
      const p = (n) => String(n).padStart(2, '0')
      return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    }

    function useStore(store) {
      const [, setTick] = useState(0)
      useEffect(() => store.subscribe(() => setTick((v) => v + 1)), [store])
      return store.getSnapshot()
    }

    function hasPendingInteraction(st) {
      if (!st || !st.pendingInteraction) return false
      const p = st.pendingInteraction
      if (typeof p === 'boolean') return p
      if (typeof p.getSnapshot === 'function') {
        try {
          const snap = p.getSnapshot()
          if (!snap) return false
          if (typeof snap.count === 'number') return snap.count > 0
          if (Array.isArray(snap.items)) return snap.items.length > 0
          if (typeof snap.pending === 'boolean') return snap.pending
          if (snap.active || snap.current || snap.id) return true
          return false
        } catch {
          return false
        }
      }
      return Boolean(p)
    }

    function isRowRetainedInUi(row) {
      const r = row && row.retainedBy
      if (!r || typeof r !== 'object') return false
      for (const v of Object.values(r)) {
        if (typeof v === 'number' && v > 0) return true
      }
      return false
    }

    function collectActiveIdsFromSessionsList(sessionsSvc) {
      const ids = []
      try {
        const snap = sessionsSvc?.list && typeof sessionsSvc.list.getSnapshot === 'function'
          ? sessionsSvc.list.getSnapshot()
          : null
        const byId = (snap && snap.byId) || {}
        for (const row of Object.values(byId)) {
          if (isRowRetainedInUi(row)) {
            ids.push(row.id)
          }
        }
      } catch {}
      return ids
    }

    function MemoryManagerIcon(props) {
      const t = typeof props.t === 'function' ? props.t : (k) => k
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 22
      const store = props.store
      const snap = useStore(store)
      const sessionsSnap = readHook(props.useSessions, EMPTY_SESSIONS)
      const statusSnap = readHook(props.useSessionStatus, null)

      // Secondary heartbeat from slot hooks (merges pending interactions if provided)
      const byId = (sessionsSnap && sessionsSnap.byId) || {}
      const activeIds = []
      for (const row of Object.values(byId)) {
        if (isRowRetainedInUi(row)) {
          activeIds.push(row.id)
        }
      }
      const pendingIds = []
      for (const [sid, st] of statusEntries(statusSnap)) {
        if (hasPendingInteraction(st)) pendingIds.push(sid)
      }
      const activeSig = activeIds.sort().join(',')
      const pendingSig = pendingIds.sort().join(',')

      useEffect(() => {
        if (typeof props.onSlotHeartbeat === 'function') {
          props.onSlotHeartbeat(
            activeSig ? activeSig.split(',') : [],
            pendingSig ? pendingSig.split(',') : [],
          )
        }
      }, [activeSig, pendingSig, props.onSlotHeartbeat])

      const level = snap.data?.memory?.level || 'normal'
      const liveCount = snap.data?.stats?.liveCount ?? null
      const stroke = level === 'high' ? '#f85149' : level === 'warn' ? '#d29922' : '#1E7B6D'

      return h(
        'span',
        { className: 'mm-icon-wrap', style: { width: size, height: size } },
        h(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke,
            strokeWidth: 1.75,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            role: 'img',
            'aria-label': t('icon.label'),
          },
          h('path', { d: 'M4 7.5h3.2l1.6-3.2 2.4 6.4 1.8-3.2H20' }),
          h('rect', { x: 4, y: 13, width: 16, height: 3.8, rx: 1.4 }),
          h('path', { d: 'M6 20h12', opacity: 0.55 }),
        ),
        liveCount !== null
          ? h('span', { className: 'mm-icon-badge is-' + level }, liveCount > 99 ? '99+' : String(liveCount))
          : null,
      )
    }

    function MemoryManagerPanel(props) {
      const t = typeof props.t === 'function' ? props.t : (k) => k
      const store = props.store
      const openSessionRaw = props.openSession
      const snap = useStore(store)
      const status = snap.data

      const [tab, setTab] = useState('overview')
      const [busy, setBusy] = useState(false)
      const [banner, setBanner] = useState(null)
      const [catalog, setCatalog] = useState(null)
      const [catalogLoading, setCatalogLoading] = useState(false)
      const [query, setQuery] = useState('')
      const [filter, setFilter] = useState('all')
      const [draftCfg, setDraftCfg] = useState(null)

      useEffect(() => {
        if (status?.config && !draftCfg) {
          setDraftCfg({ ...status.config })
        }
      }, [status, draftCfg])

      const loadCatalog = useCallback(async () => {
        setCatalogLoading(true)
        try {
          const resp = await apiFetch(`catalog?_=${Date.now()}`)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          setCatalog(await resp.json())
        } catch (err) {
          setBanner({ tone: 'error', text: String(err?.message || err) })
        } finally {
          setCatalogLoading(false)
        }
      }, [])

      useEffect(() => {
        if (tab === 'catalog' && !catalog && !catalogLoading) {
          void loadCatalog()
        }
      }, [tab, catalog, catalogLoading, loadCatalog])

      const refreshAll = async () => {
        await store.refresh()
        if (tab === 'catalog' || catalog) await loadCatalog()
      }

      const runAction = async (payload, onSuccess) => {
        setBusy(true)
        try {
          const res = await postJson('action', payload)
          if (onSuccess) onSuccess(res)
          await store.refresh()
          if (catalog) await loadCatalog()
        } catch (err) {
          setBanner({ tone: 'error', text: String(err?.message || err) })
        } finally {
          setBusy(false)
        }
      }

      const openAndWake = async (sessionId, workspaceId, isHibernated) => {
        try {
          if (isHibernated && workspaceId) {
            await postJson('action', { action: 'wake-workspace', workspaceId }).catch(() => {})
          }
          openSessionRaw(sessionId)
        } catch (err) {
          setBanner({ tone: 'error', text: String(err?.message || err) })
        }
      }

      const savePolicy = async () => {
        if (!draftCfg) return
        setBusy(true)
        try {
          const payload = { ...draftCfg }
          for (const key of POLICY_NUM_KEY_SET) {
            const raw = payload[key]
            const parsed = raw === '' || raw === null || raw === undefined ? NaN : Number(raw)
            if (Number.isFinite(parsed)) {
              payload[key] = parsed
            } else {
              const prev = Number(status?.config?.[key])
              if (Number.isFinite(prev)) payload[key] = prev
              else delete payload[key]
            }
          }
          const res = await postJson('config', payload)
          if (res?.config) setDraftCfg({ ...res.config })
          setBanner({ tone: 'ok', text: t('notice.saved') })
          await store.refresh()
        } catch (err) {
          setBanner({ tone: 'error', text: String(err?.message || err) })
        } finally {
          setBusy(false)
        }
      }

      const mem = status?.memory || { rssMb: 0, heapUsedMb: 0, heapTotalMb: 0, externalMb: 0, level: 'normal', warnRssMb: 1200, highRssMb: 1800 }
      const stats = status?.stats || {}
      const liveSessions = status?.liveSessions || []
      const scheduledSessions = status?.scheduledSessions || []
      const workspaces = catalog?.workspaces || status?.workspaces || []
      const auditLog = status?.auditLog || []

      const filteredSessions = useMemo(() => {
        const list = catalog?.sessions || []
        const q = query.trim().toLowerCase()
        return list.filter((s) => {
          if (filter === 'live' && !s.isLive) return false
          if (filter === 'scheduled' && !s.hasSchedule) return false
          if (filter === 'hibernated' && !s.workspaceHibernated) return false
          if (filter === 'large' && s.diskMb < 5) return false
          if (filter === 'archived' && !s.archived) return false
          if (!q) return true
          return (
            String(s.title || '').toLowerCase().includes(q) ||
            String(s.workspaceTitle || '').toLowerCase().includes(q) ||
            String(s.cwd || '').toLowerCase().includes(q) ||
            String(s.sessionId || '').toLowerCase().includes(q)
          )
        })
      }, [catalog, query, filter])

      const pct = Math.min(100, Math.round((mem.rssMb / Math.max(1, mem.highRssMb * 1.15)) * 100))
      const barColor = mem.level === 'high' ? '#f85149' : mem.level === 'warn' ? '#d29922' : '#2da44e'
      const levelPillClass = mem.level === 'high' ? 'is-danger' : mem.level === 'warn' ? 'is-warn' : 'is-ok'

      const renderOverview = () =>
        h(
          'div',
          { className: 'mm-body' },
          h(
            'div',
            { className: 'mm-section-title' },
            h('span', {}, `${t('section.live')} (${liveSessions.length})`),
            stats.coldCacheCount > 0 ? h('span', { className: 'mm-pill' }, `Cold LRU: ${stats.coldCacheCount}`) : null,
          ),
          liveSessions.length === 0
            ? h('div', { className: 'mm-empty' }, t('empty.live'))
            : h(
                'div',
                { className: 'mm-list' },
                liveSessions.map((s) =>
                  h(
                    'div',
                    { className: 'mm-card', key: s.sessionId },
                    h(
                      'div',
                      { className: 'mm-card-top' },
                      h(
                        'div',
                        { className: 'mm-card-main' },
                        h('div', { className: 'mm-card-title', title: s.title }, s.title || s.sessionId),
                        h(
                          'div',
                          { className: 'mm-card-meta' },
                          s.agentStatus === 'running'
                            ? h('span', { className: 'mm-pill is-info' }, h('span', { className: 'mm-dot' }), t('badge.running'))
                            : h('span', { className: 'mm-pill is-ok' }, h('span', { className: 'mm-dot' }), t('badge.live')),
                          s.workspaceTitle ? h('span', {}, s.workspaceTitle) : null,
                          h('span', {}, `${s.diskMb} MB · ${s.eventCount} ev`),
                          h('span', {}, `Idle ${fmtDuration(s.idleSec, t)}`),
                          s.nextScheduleAt ? h('span', { className: 'mm-pill is-violet' }, `⏰ ${fmtRelTime(s.nextScheduleAt, t)}`) : null,
                          s.archived ? h('span', { className: 'mm-pill is-warn' }, t('badge.archived')) : null,
                          ...(s.protections || []).map((p) => {
                            const key = 'prot.' + p
                            const label = t(key)
                            return h('span', { className: 'mm-pill', key: p }, label === key ? p : label)
                          }),
                        ),
                      ),
                      h(
                        'div',
                        { className: 'mm-card-actions' },
                        h(
                          'button',
                          {
                            className: 'mm-btn is-sm',
                            disabled: busy,
                            onClick: () =>
                              runAction({ action: 'pin-session', sessionId: s.sessionId, pinned: !s.pinned }),
                          },
                          s.pinned ? t('action.unpin') : t('action.pin'),
                        ),
                        h(
                          'button',
                          {
                            className: 'mm-btn is-sm ' + (s.protections.length === 0 ? 'is-warn' : ''),
                            disabled: busy || !s.canEvict,
                            onClick: () =>
                              runAction(
                                { action: 'evict-session', sessionId: s.sessionId, force: s.protections.length > 0 },
                                (res) => {
                                  if (res?.ok) {
                                    setBanner({
                                      tone: 'ok',
                                      text: t('notice.evicted', { before: res.rssBeforeMb, after: res.rssAfterMb }),
                                    })
                                  } else {
                                    setBanner({
                                      tone: 'warn',
                                      text: t('notice.evictSkipped', { reason: res?.skipped || res?.error || 'protected' }),
                                    })
                                  }
                                },
                              ),
                          },
                          s.protections.length > 0 ? t('action.forceEvict') : t('action.evict'),
                        ),
                        h(
                          'button',
                          {
                            className: 'mm-btn is-sm is-primary',
                            onClick: () => openAndWake(s.sessionId, s.workspaceId, false),
                          },
                          t('action.open'),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
        )

      const renderCatalog = () =>
        h(
          'div',
          { className: 'mm-body' },
          h('div', { className: 'mm-hint' }, t('hint.workspaceOrder')),
          h(
            'div',
            { className: 'mm-section-title' },
            h('span', {}, `${t('section.workspaces')} (${workspaces.length})`),
            h(
              'button',
              {
                className: 'mm-btn is-sm',
                disabled: busy,
                onClick: () =>
                  runAction({ action: 'reorder-workspaces' }, (res) => {
                    setBanner({
                      tone: 'ok',
                      text: res?.changed
                        ? t('notice.reordered', { a: res.activeCount, h: res.hibernatedCount })
                        : t('notice.orderSame'),
                    })
                  }),
              },
              t('action.reorder'),
            ),
          ),
          h(
            'div',
            { className: 'mm-ws-grid' },
            workspaces.map((ws) =>
              h(
                'div',
                {
                  className: 'mm-card' + (ws.hibernated ? ' is-hibernated' : ''),
                  key: ws.workspaceId,
                },
                h(
                  'div',
                  { className: 'mm-card-top' },
                  h(
                    'div',
                    { className: 'mm-card-main' },
                    h('div', { className: 'mm-card-title', title: ws.path }, ws.title),
                    h(
                      'div',
                      { className: 'mm-card-meta' },
                      ws.hibernated
                        ? h('span', { className: 'mm-pill' }, t('badge.hibernatedWs'))
                        : h('span', { className: 'mm-pill is-ok' }, t('badge.activeWs')),
                      h('span', {}, `${ws.sessionCount} sessions · ${ws.totalMb} MB`),
                      ws.liveCount > 0 ? h('span', { className: 'mm-pill is-info' }, `Live ${ws.liveCount}`) : null,
                      ws.scheduleCount > 0 ? h('span', { className: 'mm-pill is-violet' }, `⏰ ${ws.scheduleCount}`) : null,
                      h('span', {}, fmtRelTime(ws.lastActiveAt, t)),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'mm-card-actions' },
                  ws.hibernated
                    ? h(
                        'button',
                        {
                          className: 'mm-btn is-sm is-primary',
                          disabled: busy,
                          onClick: () =>
                            runAction({ action: 'wake-workspace', workspaceId: ws.workspaceId }, () =>
                              setBanner({ tone: 'ok', text: t('notice.wokeWs') }),
                            ),
                        },
                        t('action.wakeWs'),
                      )
                    : h(
                        'button',
                        {
                          className: 'mm-btn is-sm',
                          disabled: busy,
                          onClick: () =>
                            runAction({ action: 'hibernate-workspace', workspaceId: ws.workspaceId }, (res) =>
                              setBanner({
                                tone: 'ok',
                                text: t('notice.hibernatedWs', { n: res?.evicted?.length || 0 }),
                              }),
                            ),
                        },
                        t('action.hibernateWs'),
                      ),
                  ws.liveCount > 0
                    ? h(
                        'button',
                        {
                          className: 'mm-btn is-sm is-warn',
                          disabled: busy,
                          onClick: () =>
                            runAction({ action: 'evict-workspace', workspaceId: ws.workspaceId }, (res) =>
                              setBanner({
                                tone: 'ok',
                                text: t('notice.swept', { n: res?.evicted?.length || 0, c: 0 }),
                              }),
                            ),
                        },
                        t('action.evictWs'),
                      )
                    : null,
                  h(
                    'button',
                    {
                      className: 'mm-btn is-sm',
                      disabled: busy,
                      onClick: () =>
                        runAction({
                          action: 'pin-workspace',
                          workspaceId: ws.workspaceId,
                          pinned: !ws.pinnedWorkspace,
                        }),
                    },
                    ws.pinnedWorkspace ? t('action.unpin') : t('action.pin'),
                  ),
                ),
              ),
            ),
          ),
          h(
            'div',
            { className: 'mm-section-title' },
            h(
              'span',
              {},
              `${t('section.sessions')} (${filteredSessions.length} / ${catalog?.totalSessions ?? '…'}${catalog ? ` · ${catalog.totalDiskMb} MB` : ''})`,
            ),
          ),
          h(
            'div',
            { className: 'mm-toolbar' },
            h('input', {
              className: 'mm-input',
              type: 'search',
              value: query,
              placeholder: t('search.placeholder'),
              onChange: (ev) => setQuery(ev.target.value),
            }),
            h(
              'div',
              { className: 'mm-filter-row' },
              ['all', 'live', 'scheduled', 'hibernated', 'large', 'archived'].map((f) =>
                h(
                  'button',
                  {
                    key: f,
                    className: 'mm-filter-chip' + (filter === f ? ' is-active' : ''),
                    onClick: () => setFilter(f),
                  },
                  t('filter.' + f),
                ),
              ),
            ),
          ),
          catalogLoading && !catalog
            ? h('div', { className: 'mm-empty' }, t('refreshing'))
            : filteredSessions.length === 0
              ? h('div', { className: 'mm-empty' }, t('empty.catalog'))
              : h(
                  'div',
                  { className: 'mm-list' },
                  filteredSessions.slice(0, 120).map((s) =>
                    h(
                      'div',
                      { className: 'mm-card' + (s.workspaceHibernated ? ' is-hibernated' : ''), key: s.sessionId },
                      h(
                        'div',
                        { className: 'mm-card-top' },
                        h(
                          'div',
                          { className: 'mm-card-main' },
                          h('div', { className: 'mm-card-title', title: s.title || s.sessionId }, s.title || s.sessionId),
                          h(
                            'div',
                            { className: 'mm-card-meta' },
                            s.isLive
                              ? h('span', { className: 'mm-pill is-ok' }, h('span', { className: 'mm-dot' }), t('badge.live'))
                              : h('span', { className: 'mm-pill' }, t('badge.cold')),
                            s.workspaceTitle ? h('span', {}, s.workspaceTitle) : null,
                            s.workspaceHibernated ? h('span', { className: 'mm-pill' }, t('badge.hibernatedWs')) : null,
                            s.hasSchedule ? h('span', { className: 'mm-pill is-violet' }, t('badge.scheduled')) : null,
                            s.hasKeepalive ? h('span', { className: 'mm-pill is-info' }, t('badge.keepalive')) : null,
                            s.archived ? h('span', { className: 'mm-pill is-warn' }, t('badge.archived')) : null,
                            h('span', {}, `${s.diskMb} MB`),
                            h('span', {}, fmtRelTime(s.updatedAt, t)),
                            h('span', { style: { opacity: 0.65 } }, '#' + String(s.sessionId).slice(-8)),
                          ),
                        ),
                        h(
                          'div',
                          { className: 'mm-card-actions' },
                          s.isLive
                            ? h(
                                'button',
                                {
                                  className: 'mm-btn is-sm',
                                  disabled: busy || s.running,
                                  onClick: () =>
                                    runAction({ action: 'evict-session', sessionId: s.sessionId, force: false }, (res) =>
                                      setBanner({
                                        tone: res?.ok ? 'ok' : 'warn',
                                        text: res?.ok
                                          ? t('notice.evicted', { before: res.rssBeforeMb, after: res.rssAfterMb })
                                          : t('notice.evictSkipped', { reason: res?.skipped || res?.error }),
                                      }),
                                    ),
                                },
                                t('action.evict'),
                              )
                            : null,
                          h(
                            'button',
                            {
                              className: 'mm-btn is-sm is-primary',
                              onClick: () => openAndWake(s.sessionId, s.workspaceId, s.workspaceHibernated),
                            },
                            s.workspaceHibernated ? t('action.wakeOpen') : t('action.open'),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
        )

      const renderSchedules = () =>
        h(
          'div',
          { className: 'mm-body' },
          h('div', { className: 'mm-hint' }, t('hint.schedulePrewarm')),
          h(
            'div',
            { className: 'mm-section-title' },
            h('span', {}, `${t('section.schedules')} (${scheduledSessions.length})`),
            stats.nextPrewarmAt ? h('span', { className: 'mm-pill is-violet' }, `Next prewarm: ${fmtRelTime(stats.nextPrewarmAt, t)}`) : null,
          ),
          scheduledSessions.length === 0
            ? h('div', { className: 'mm-empty' }, t('empty.schedules'))
            : h(
                'div',
                { className: 'mm-list' },
                scheduledSessions.map((item) =>
                  h(
                    'div',
                    { className: 'mm-card', key: item.sessionId },
                    h(
                      'div',
                      { className: 'mm-card-top' },
                      h(
                        'div',
                        { className: 'mm-card-main' },
                        h('div', { className: 'mm-card-title', title: item.title }, item.title || item.sessionId),
                        h(
                          'div',
                          { className: 'mm-card-meta' },
                          item.isLive
                            ? h('span', { className: 'mm-pill is-ok' }, h('span', { className: 'mm-dot' }), t('badge.live'))
                            : h('span', { className: 'mm-pill' }, t('badge.cold')),
                          item.prewarmProtected ? h('span', { className: 'mm-pill is-violet' }, t('badge.prewarmed')) : null,
                          item.workspaceTitle ? h('span', {}, item.workspaceTitle) : null,
                          h('span', {}, `${item.diskMb} MB`),
                          item.nextAt ? h('span', {}, `Trigger: ${fmtClock(item.nextAt)} (${fmtRelTime(item.nextAt, t)})`) : null,
                          item.prewarmAt ? h('span', {}, `Prewarm: ${fmtClock(item.prewarmAt)}`) : null,
                        ),
                        h(
                          'div',
                          { className: 'mm-card-meta' },
                          ...(item.tasks || []).map((tk) =>
                            h('span', { className: 'mm-pill', key: tk.id }, `⏰ ${tk.title} (${tk.kind})`),
                          ),
                        ),
                      ),
                      h(
                        'div',
                        { className: 'mm-card-actions' },
                        !item.isLive
                          ? h(
                              'button',
                              {
                                className: 'mm-btn is-sm is-primary',
                                disabled: busy,
                                onClick: () =>
                                  runAction({ action: 'prewarm-session', sessionId: item.sessionId }, () =>
                                    setBanner({ tone: 'ok', text: t('notice.prewarmed') }),
                                  ),
                              },
                              t('action.prewarm'),
                            )
                          : h(
                              'button',
                              {
                                className: 'mm-btn is-sm',
                                disabled: busy || item.executionActive,
                                onClick: () =>
                                  runAction({ action: 'evict-session', sessionId: item.sessionId, force: false }, (res) =>
                                    setBanner({
                                      tone: res?.ok ? 'ok' : 'warn',
                                      text: res?.ok
                                        ? t('notice.evicted', { before: res.rssBeforeMb, after: res.rssAfterMb })
                                        : t('notice.evictSkipped', { reason: res?.skipped || res?.error }),
                                    }),
                                  ),
                              },
                              t('action.evict'),
                            ),
                        h(
                          'button',
                          {
                            className: 'mm-btn is-sm',
                            onClick: () => openAndWake(item.sessionId, item.workspaceId, false),
                          },
                          t('action.open'),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
        )

      const renderSettings = () => {
        const cfg = draftCfg || status?.config || {}
        const setBool = (k) => (ev) => setDraftCfg((p) => ({ ...(p || cfg), [k]: ev.target.checked }))
        const setNum = (k) => (ev) => setDraftCfg((p) => ({ ...(p || cfg), [k]: ev.target.value }))
        const boolFields = [
          'enabled',
          'scheduleIdleEvict',
          'autoSortWorkspaces',
          'sortActiveByRecency',
          'autoCollapseHibernated',
          'autoEvictOnArchive',
          'autoClearColdCacheOnWarn',
        ]

        return h(
          'div',
          { className: 'mm-body' },
          h(
            'div',
            { className: 'mm-section-title' },
            h('span', {}, t('section.config')),
            h(
              'div',
              { className: 'mm-card-actions' },
              h(
                'button',
                {
                  className: 'mm-btn is-sm',
                  disabled: busy,
                  onClick: () =>
                    runAction({ action: 'reset-config' }, (res) => {
                      if (res?.config) setDraftCfg({ ...res.config })
                      setBanner({ tone: 'ok', text: t('notice.reset') })
                    }),
                },
                t('action.reset'),
              ),
              h(
                'button',
                { className: 'mm-btn is-sm is-primary', disabled: busy, onClick: savePolicy },
                t('action.save'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'mm-form' },
            ...boolFields.map((k) =>
              h(
                'label',
                { className: 'mm-field is-toggle', key: k },
                h('input', { type: 'checkbox', checked: Boolean(cfg[k]), onChange: setBool(k) }),
                h('span', {}, t('cfg.' + k)),
              ),
            ),
            ...POLICY_NUM_FIELDS.map(([k, min, max, step]) =>
              h(
                'label',
                { className: 'mm-field', key: k },
                h('span', {}, t('cfg.' + k)),
                h('input', {
                  className: 'mm-num',
                  type: 'number',
                  min,
                  max,
                  step,
                  value: cfg[k] ?? '',
                  onChange: setNum(k),
                }),
              ),
            ),
          ),
          h('div', { className: 'mm-section-title' }, h('span', {}, `${t('section.audit')} (${auditLog.length})`)),
          auditLog.length === 0
            ? h('div', { className: 'mm-empty' }, t('empty.audit'))
            : h(
                'div',
                { className: 'mm-audit' },
                auditLog.map((entry, idx) =>
                  h(
                    'div',
                    { className: 'mm-audit-row', key: `${entry.at}-${idx}` },
                    h('span', { className: 'mm-audit-time' }, fmtClock(entry.at)),
                    h('span', { className: 'mm-audit-kind' }, `[${entry.kind}]`),
                    h('span', {}, entry.message),
                  ),
                ),
              ),
        )
      }

      return h(
        'div',
        { className: 'mm-root' },
        h(
          'div',
          { className: 'mm-header' },
          h(
            'div',
            { className: 'mm-title-wrap' },
            h(
              'div',
              { className: 'mm-title-row' },
              h('h1', { className: 'mm-title' }, t('title')),
              h('span', { className: 'mm-pill ' + levelPillClass }, h('span', { className: 'mm-dot' }), t('level.' + mem.level)),
            ),
            h('p', { className: 'mm-subtitle' }, t('subtitle')),
          ),
          h(
            'div',
            { className: 'mm-actions' },
            h(
              'button',
              {
                className: 'mm-btn is-primary',
                disabled: busy,
                onClick: () =>
                  runAction({ action: 'sweep' }, (res) => {
                    const r = res?.result || {}
                    setBanner({
                      tone: 'ok',
                      text: t('notice.swept', { n: r.evictedCount || 0, c: r.coldCleared || 0 }),
                    })
                  }),
              },
              t('action.sweep'),
            ),
            h(
              'button',
              {
                className: 'mm-btn',
                disabled: busy,
                onClick: () =>
                  runAction({ action: 'clear-cold-cache' }, (res) =>
                    setBanner({ tone: 'ok', text: t('notice.cacheCleared', { n: res?.cleared || 0 }) }),
                  ),
              },
              t('action.clearCache'),
            ),
            h(
              'button',
              { className: 'mm-btn', disabled: snap.loading || busy, onClick: refreshAll },
              snap.loading ? t('refreshing') : t('refresh'),
            ),
          ),
        ),
        snap.error ? h('div', { className: 'mm-banner is-error' }, snap.error) : null,
        banner ? h('div', { className: 'mm-banner is-' + (banner.tone || 'ok') }, banner.text) : null,
        h(
          'div',
          { className: 'mm-stats' },
          h(
            'div',
            { className: 'mm-stat' },
            h('span', { className: 'mm-stat-label' }, t('stat.rss')),
            h('span', { className: 'mm-stat-val' }, `${mem.rssMb} MB`),
            h('div', { className: 'mm-bar-wrap' }, h('div', { className: 'mm-bar-fill', style: { width: `${pct}%`, background: barColor } })),
            h('span', { className: 'mm-stat-sub' }, `Warn ${mem.warnRssMb} / High ${mem.highRssMb} MB`),
          ),
          h(
            'div',
            { className: 'mm-stat' },
            h('span', { className: 'mm-stat-label' }, t('stat.heap')),
            h('span', { className: 'mm-stat-val' }, `${mem.heapUsedMb} / ${mem.heapTotalMb} MB`),
            h('span', { className: 'mm-stat-sub' }, `External ${mem.externalMb} MB`),
          ),
          h(
            'div',
            { className: 'mm-stat' },
            h('span', { className: 'mm-stat-label' }, t('stat.live')),
            h('span', { className: 'mm-stat-val' }, `${stats.liveCount ?? 0} / ${status?.config?.maxLiveSessions ?? 6}`),
            h('span', { className: 'mm-stat-sub' }, `${t('stat.evicted')}: ${stats.evictedCount ?? 0} / ${stats.prewarmedCount ?? 0}`),
          ),
          h(
            'div',
            { className: 'mm-stat' },
            h('span', { className: 'mm-stat-label' }, t('stat.workspaces')),
            h('span', { className: 'mm-stat-val' }, `${stats.activeWorkspaceCount ?? 0} / ${stats.hibernatedWorkspaceCount ?? 0}`),
            h('span', { className: 'mm-stat-sub' }, `${t('stat.scheduled')}: ${stats.scheduledSessionCount ?? 0}`),
          ),
        ),
        h(
          'div',
          { className: 'mm-tabs', role: 'tablist' },
          h(
            'button',
            { className: 'mm-tab' + (tab === 'overview' ? ' is-active' : ''), onClick: () => setTab('overview') },
            `${t('tab.overview')} (${liveSessions.length})`,
          ),
          h(
            'button',
            { className: 'mm-tab' + (tab === 'catalog' ? ' is-active' : ''), onClick: () => setTab('catalog') },
            `${t('tab.catalog')} (${stats.totalWorkspaceCount ?? 0})`,
          ),
          h(
            'button',
            { className: 'mm-tab' + (tab === 'schedules' ? ' is-active' : ''), onClick: () => setTab('schedules') },
            `${t('tab.schedules')} (${scheduledSessions.length})`,
          ),
          h(
            'button',
            { className: 'mm-tab' + (tab === 'settings' ? ' is-active' : ''), onClick: () => setTab('settings') },
            t('tab.settings'),
          ),
        ),
        tab === 'overview'
          ? renderOverview()
          : tab === 'catalog'
            ? renderCatalog()
            : tab === 'schedules'
              ? renderSchedules()
              : renderSettings(),
      )
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'memory-manager: dictionaries')
      ctx.effect(installStyles, 'memory-manager: styles')
      const t = ctx.locale.bind(NS)
      const store = createStatusStore(ctx.uiWorkspace)
      store.start()
      ctx.effect(() => () => store.stop(), 'memory-manager: status poller')

      // Always-on heartbeat directly from ctx.sessions.list so Host knows active views even if icon slot has no hooks
      const clientId = createClientId()
      let slotActiveIds = []
      let slotPendingIds = []
      let lastSentSig = ''
      let lastSentAt = 0
      let closingSent = false
      const sendHeartbeat = (force = false) => {
        const mergedActive = new Set([
          ...collectActiveIdsFromSessionsList(ctx.sessions),
          ...slotActiveIds,
        ])
        const activeArr = [...mergedActive].sort()
        const pendingArr = [...new Set(slotPendingIds)].sort()
        const sig = activeArr.join(',') + '|' + pendingArr.join(',')
        const now = Date.now()
        if (!force && sig === lastSentSig && now - lastSentAt < 10_000) return
        closingSent = false
        lastSentSig = sig
        lastSentAt = now
        void postJson('heartbeat', {
          clientId,
          activeSessionId: activeArr[0] || '',
          activeSessionIds: activeArr,
          pendingSessionIds: pendingArr,
        }).catch(() => {})
      }
      const sendClosingHeartbeat = () => {
        if (closingSent) return
        closingSent = true
        void postJson('heartbeat', { clientId, closing: true }, { keepalive: true }).catch(() => {})
      }
      const onSlotHeartbeat = (aIds, pIds) => {
        slotActiveIds = Array.isArray(aIds) ? aIds : []
        slotPendingIds = Array.isArray(pIds) ? pIds : []
        sendHeartbeat(false)
      }
      ctx.effect(() => {
        sendHeartbeat(true)
        const iv = setInterval(() => sendHeartbeat(true), 15_000)
        let unsub = null
        try {
          if (ctx.sessions?.list && typeof ctx.sessions.list.subscribe === 'function') {
            unsub = ctx.sessions.list.subscribe(() => sendHeartbeat(false))
          }
        } catch {}
        const hasWin = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
        if (hasWin) {
          window.addEventListener('pagehide', sendClosingHeartbeat)
        }
        return () => {
          clearInterval(iv)
          if (hasWin) {
            window.removeEventListener('pagehide', sendClosingHeartbeat)
          }
          if (typeof unsub === 'function') {
            try { unsub() } catch {}
          }
          sendClosingHeartbeat()
        }
      }, 'memory-manager: heartbeat')

      const openSession = (sessionId) => {
        ctx.uiWorkspace.openSession(sessionId)
        ctx.layout.selectPanel('conversation')
      }

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 55,
            label: () => t('panel'),
            locale: NS,
            inject: () => ({ store, onSlotHeartbeat }),
          },
          MemoryManagerIcon,
        ),
      )

      ctx.slots.inject('main', () =>
        ctx.slots.register(
          {
            name: 'main',
            key: PANEL_ID,
            locale: NS,
            inject: () => ({ store, openSession }),
          },
          MemoryManagerPanel,
        ),
      )
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'uiWorkspace', 'layout'],
      apply,
    }
  },
})
