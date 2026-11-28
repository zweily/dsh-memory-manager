# @local/dsh-memory-guard（内存管家）

用于降低 DeepSeek Harness (DSH) 默认及长时间运行下的内存占用。

## 核心能力

1. **Live 会话生命周期追踪与优雅卸载**
   - 拦截 `agentLoop.createAgent / resume` 捕获官方 `AgentHandle.dispose()`，按闲置时长、最大常驻数、三级 RSS 水位（Normal / Warn / High）自动优雅卸载空闲会话，并在卸载后无缝补发冷态 `SessionSummary` 保留在侧栏中。
   - 归档会话自动卸载，彻底解决“归档不降内存”。
   - 7 重安全保护阀：运行中、当前主视图、待审批/提问、后台作业、未排空 inbox、手动锁定常驻、定时任务预热保护中的会话绝不误卸。
2. **定时任务空闲间隙卸载 + 触发前提前预热**
   - 当定时任务两次触发间隙大于「预热提前量 + 最小间隙」时，允许在间隙卸载会话省内存；
   - 独立预热定时器在触发前（默认提前 **90 秒**，可配置）自动调用 `sessionController.resolveAgent()` 预加载回内存并加锁保护至执行完成。
3. **活跃工作区置顶 · 休眠工作区下移保留**
   - 不从左侧栏删除任何工作区，调用官方 `workspaceRegistry.insertBefore()` 将活跃工作区排在上方、休眠工作区自动下移；打开休眠工作区中任意会话时自动唤醒并上移。
4. **零解包全量检索与管理面板**
   - 左侧栏入口实时显示当前水位颜色与内存中 Live 会话数角标；
   - 基于 `sessionPersistence.list()` 首帧 Header + `sessionProjectionCache` + 文件 `stat`，全程 0 解压 `.jsonl.zstd` 实现全量工作区与会话检索、手动卸载/预热/锁定与策略配置。
5. **冷读缓存收紧**
   - 通过 `cordis.patch.yml` 将 `session-query-sqlite` 的 `preparedSessionCacheSize` 收紧为 `2`，偏高水位时自动清理未锁定的冷读缓存条目。

## 本地持久化文件

- `~/.dsh/memory-guard/config.json`：策略参数
- `~/.dsh/memory-guard/state.json`：常驻锁定与手动唤醒/休眠工作区状态
