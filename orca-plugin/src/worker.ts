/** Orca trusted-worker entry for Project Group Chat (ADR-0003). */
import * as path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  DisbandInput, ExportArchiveInput, GroupStateSnapshot, LivePresence, ProjectGroupSummary,
  RenameGroupInput, ResolveDecisionInput, SendMessageInput,
} from './protocol'
import {
  createRemoteBridge, defaultRunSsh, makeRemoteGroupNotice, parseSshHostMap,
  type RemoteBridge, type SshHostMap, type SshRunner,
} from './remote'
import { defaultRunOrcaCli, type RouterDeps } from './router'
import {
  capMessagesForBudget, computeUnreadCount, conflictError, defaultStateRoot,
  listProjectGroups, loadState, POINTER_FILENAME, resolveGroupDir, workspaceHash,
} from './store'
import { createExportCache, handleGroupExport } from './worker-export'
import { createTransportController } from './worker-transport'
import { createGroupWatcher, statSignature } from './worker-watchers'
import {
  createWorkspaceResolver, isLocalRow, workspaceMatches, type ActiveWorkspaceState,
  type RemoteBinding, type WorkspaceContext, type WorkspaceResolution,
} from './worker-workspace'

interface ActiveRuntime {
  dispose: () => void
  setCliRunner?: (fn: RouterDeps['runOrcaCli']) => void
  setSshRunner?: (fn: SshRunner) => void
}
type GroupChangedKind = 'content' | 'presence' | 'disband' | 'workspace' | 'rename'

const REMOTE_REVALIDATE_COOLDOWN_MS = 1_500
const PARSED_CACHE_LIMIT = 12
let activeRuntime: ActiveRuntime | null = null

export const setTestCliRunner = (fn: RouterDeps['runOrcaCli'] | null): void => { activeRuntime?.setCliRunner?.(fn ?? defaultRunOrcaCli) }
export const setTestSshRunner = (fn: SshRunner | null): void => { activeRuntime?.setSshRunner?.(fn ?? defaultRunSsh) }
const invalidParams = (message: string): Error => Object.assign(new Error(message), { code: 'invalid_params' })
function expectedKey(state: GroupStateSnapshot, requested?: string): string {
  if (requested !== undefined && requested !== state.groupKey) throw conflictError('Group identity changed; refresh and retry.')
  if (!state.groupKey) throw conflictError('No initialized Project Group Chat found for this workspace.')
  return state.groupKey
}

export default function activate(orca: OrcaWorkerApi): void {
  let cliRunner: RouterDeps['runOrcaCli'] = defaultRunOrcaCli
  let sshRunner: SshRunner = defaultRunSsh
  let remoteBridge: RemoteBridge = createRemoteBridge(sshRunner)
  let disposed = false, syncSeq = 0, syncPromise: Promise<void> | null = null
  let customStateRoot = '', notifyOnDecision = true, notifyOnBlocked = true, autoCcCoordinator = true
  let sshHostMap: SshHostMap = {}

  const active: ActiveWorkspaceState = {
    workspaceId: null, focusedListId: null, workspacePath: null, canonicalRepoRoot: null,
    groupDir: null, remote: null, workspaceError: null, syncing: false, localWorkspaceRows: [],
  }
  const parsedStateCache = new Map<string, { sig: string; snapshot: GroupStateSnapshot }>()
  const revisionByKey = new Map<string, number>()
  const readCursorCache = new Map<string, number>()
  const notifiedDecisionByKey = new Map<string, number>()
  const presenceByTerminal = new Map<string, LivePresence>()
  const presenceBySession = new Map<string, LivePresence>()
  const exportCache = createExportCache()
  const disposables: Array<{ dispose(): void }> = []

  const routerDeps = (): RouterDeps => ({ runOrcaCli: (args, cwd) => cliRunner(args, cwd) })
  const isCurrentSync = (seq: number): boolean => !disposed && seq === syncSeq
  const invalidateParsedCache = (gdir: string | null): void => { if (gdir) parsedStateCache.delete(gdir) }

  function loadStateCached(gdir: string | null): GroupStateSnapshot {
    if (!gdir) return loadState(null)
    const sig = statSignature(gdir), hit = parsedStateCache.get(gdir)
    if (hit && hit.sig === sig) {
      parsedStateCache.delete(gdir); parsedStateCache.set(gdir, hit)
      return { ...hit.snapshot }
    }
    const snapshot = loadState(gdir)
    parsedStateCache.set(gdir, { sig, snapshot })
    if (parsedStateCache.size > PARSED_CACHE_LIMIT) parsedStateCache.delete(parsedStateCache.keys().next().value!)
    return { ...snapshot }
  }

  async function refreshSettings(): Promise<{ stateRootChanged: boolean; sshHostMapChanged: boolean }> {
    const prevRoot = customStateRoot, prevMapJson = JSON.stringify(sshHostMap)
    try {
      const s = (await orca.settings.get()) as Record<string, unknown>
      notifyOnDecision = s.notifyOnDecision !== false
      notifyOnBlocked = s.notifyOnBlocked !== false
      autoCcCoordinator = s.autoCcCoordinator !== false
      customStateRoot = typeof s.stateRoot === 'string' ? s.stateRoot : ''
      sshHostMap = parseSshHostMap(s.sshHostMap)
    } catch { /* keep defaults */ }
    return { stateRootChanged: prevRoot !== customStateRoot, sshHostMapChanged: prevMapJson !== JSON.stringify(sshHostMap) }
  }

  function ingestAgents(agents: Array<{ terminalId?: string | null; sessionId?: string | null; state: 'working' | 'blocked' | 'waiting' | 'done'; stateStartedAt?: number }>): void {
    for (const a of agents) {
      const p: LivePresence = { terminalId: a.terminalId ?? undefined, sessionId: a.sessionId ?? undefined, state: a.state, updatedAt: a.stateStartedAt || Date.now() }
      if (a.terminalId) presenceByTerminal.set(a.terminalId, p)
      if (a.sessionId) presenceBySession.set(a.sessionId, p)
    }
  }

  function buildMemberPresence(state: GroupStateSnapshot): Record<string, LivePresence> {
    const mapped: Record<string, LivePresence> = {}
    for (const m of state.members) {
      if (m.role === 'boss') continue
      const live = (m.terminal_id ? presenceByTerminal.get(m.terminal_id) : undefined)
        || (m.session_id ? presenceBySession.get(m.session_id) : undefined)
      if (live) mapped[m.id] = live
    }
    return mapped
  }

  async function readStoredSeq(cache: Map<string, number>, prefix: string, groupKey: string | null): Promise<number> {
    if (!groupKey) return 0
    const cached = cache.get(groupKey)
    if (cached !== undefined) return cached
    let value = 0
    try { const raw = await orca.storage.get(`${prefix}:${groupKey}`); if (typeof raw === 'number') value = raw } catch { /* ignore */ }
    cache.set(groupKey, value)
    return value
  }
  async function writeStoredSeq(cache: Map<string, number>, prefix: string, groupKey: string | null, seq: number): Promise<void> {
    if (!groupKey) return
    cache.set(groupKey, seq)
    try { await orca.storage.set(`${prefix}:${groupKey}`, seq) } catch { /* ignore */ }
  }

  async function computeState(gdir: string | null, base = loadStateCached(gdir)): Promise<GroupStateSnapshot> {
    const key = base.groupKey, lastRead = await readStoredSeq(readCursorCache, 'lastReadSeq', key), isCur = gdir === active.groupDir
    return {
      ...base, presence: buildMemberPresence(base), unreadCount: base.active ? computeUnreadCount(base, lastRead) : 0,
      lastReadSeq: lastRead, viewRevision: key ? (revisionByKey.get(key) ?? base.last_seq) : 0,
      workspaceId: isCur ? active.workspaceId : null, workspaceError: isCur ? active.workspaceError : null,
      syncing: isCur && active.syncing && !base.group_id,
    }
  }

  async function updateStatusBar(state: GroupStateSnapshot): Promise<void> {
    try {
      let text = state.disbanded ? 'Group (Closed)' : 'Group'
      let tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' = 'neutral'
      let tooltip = state.workspaceError || 'No active Project Group Chat'
      if (state.active || state.disbanded) {
        const openDecisions = state.decisions.filter((d) => d.status === 'open').length
        const workingCount = Object.values(state.presence).filter((p) => p.state === 'working').length
        const blockedCount = Object.values(state.presence).filter((p) => p.state === 'blocked' || p.state === 'waiting').length
        if (openDecisions > 0) { text = `Group · ${openDecisions} 拍板`; tone = 'warning' }
        else if (blockedCount > 0) { text = `Group · ${blockedCount} 阻塞`; tone = 'warning' }
        else if (state.unreadCount > 0) { text = `Group (${state.unreadCount})`; tone = 'accent' }
        else if (workingCount > 0) { text = `Group · ${workingCount} 运行中`; tone = 'success' }
        const rb = state.group_dir ? workspaces.getRemoteBindingForDir(state.group_dir) : undefined
        const remoteNote = rb ? ` [${makeRemoteGroupNotice(rb.target.sshTarget, rb.target.environment)}]` : ''
        tooltip = `${state.title || 'Project Group'}${remoteNote} — ${state.members.length} members, ${openDecisions} open decisions`
      }
      await orca.host.call('statusBar.update', { id: 'group-status', icon: 'layers', text: text.slice(0, 64), tone, tooltip: tooltip.slice(0, 256), visible: true })
    } catch { /* headless/test host */ }
  }

  async function notifyDecision(state: GroupStateSnapshot, key: string | null, isCurrent: () => boolean): Promise<void> {
    if (!notifyOnDecision || !state.active || !key) return
    const prev = await readStoredSeq(notifiedDecisionByKey, 'lastNotifiedDecisionSeq', key)
    if (!isCurrent()) return
    const fresh = state.decisions.find((d) => d.status === 'open' && d.seq > prev)
    if (!fresh) return
    await writeStoredSeq(notifiedDecisionByKey, 'lastNotifiedDecisionSeq', key, fresh.seq)
    if (!isCurrent()) return
    try { await orca.host.call('notifications.show', { title: state.title || 'Project Group Decision', body: `${fresh.title}: ${fresh.text}` }) } catch { /* ignore */ }
  }

  async function broadcastState(target = active.groupDir, kind: GroupChangedKind = 'content', syncGeneration?: number): Promise<GroupStateSnapshot> {
    const isCurrent = (): boolean => !disposed && (syncGeneration === undefined || isCurrentSync(syncGeneration))
    const state = await computeState(target)
    if (!isCurrent()) return state
    const key = state.groupKey
    if (key) { const rev = (revisionByKey.get(key) ?? state.last_seq) + 1; revisionByKey.set(key, rev); state.viewRevision = rev }
    orca.panels.post('group.changed', { groupKey: state.groupKey, groupDir: state.group_dir, revision: state.viewRevision, kind })
    if (target === active.groupDir) {
      void updateStatusBar(state)
      if (isCurrent()) void notifyDecision(state, key, () => isCurrent() && target === active.groupDir)
    }
    return state
  }

  const watchers = createGroupWatcher((groupDir) => { void broadcastState(groupDir, 'content') })
  const waitForFocusedWorkspace = async (): Promise<void> => { while (syncPromise) await syncPromise }
  const waitForInitialWorkspace = async (): Promise<void> => {
    while (active.workspaceError === null && active.workspaceId === null && syncPromise) await syncPromise
  }
  const workspaces = createWorkspaceResolver({
    orca, active, getCliRunner: () => cliRunner, getRemoteBridge: () => remoteBridge,
    getCustomStateRoot: () => customStateRoot, getSshHostMap: () => sshHostMap,
    loadStateCached, invalidateParsedCache, watchGroupDir: (gdir) => watchers.watch(gdir),
    waitForFocusedWorkspace, waitForInitialWorkspace,
  })
  async function listGroupsForDir(targetDir: string | null): Promise<ProjectGroupSummary[]> {
    if (!targetDir) return []
    const parentName = path.basename(path.dirname(targetDir))
    const primaryDir = (parentName === 'archive' || parentName === 'rooms')
      ? path.dirname(path.dirname(targetDir))
      : targetDir
    const raw = listProjectGroups(primaryDir, {
      loadStateFn: (dir) => loadStateCached(dir),
      getUnreadCount: (s) => {
        const key = s.groupKey
        const lastRead = key ? (readCursorCache.get(key) ?? 0) : 0
        return s.active ? computeUnreadCount(s, lastRead) : 0
      },
    })
    return Promise.all(raw.map(async (g) => {
      if (!g.active || readCursorCache.has(g.groupKey)) return g
      const lastRead = await readStoredSeq(readCursorCache, 'lastReadSeq', g.groupKey)
      const st = loadStateCached(g.groupDir)
      return { ...g, unreadCount: computeUnreadCount(st, lastRead) }
    }))
  }

  async function listGroupsForActive(): Promise<ProjectGroupSummary[]> {
    await waitForFocusedWorkspace()
    return listGroupsForDir(active.groupDir)
  }

  const transport = createTransportController({
    orca, active, isDisposed: () => disposed, getRouterDeps: routerDeps, getRemoteBridge: () => remoteBridge,
    getAutoCcCoordinator: () => autoCcCoordinator, resolveTrustedGroup: (dir) => workspaces.resolveTrustedGroup(dir),
    computeState, listProjectGroups: listGroupsForActive, broadcastState: (target, kind) => broadcastState(target, kind), expectedKey, invalidateParsedCache,
  })

  function applyActiveWorkspaceState(next: Partial<ActiveWorkspaceState> & { groupDir: string | null; remote: RemoteBinding | null }): void {
    Object.assign(active, { workspaceError: null, syncing: false, ...next })
    if (next.remote) { watchers.stopAll(); transport.scheduleRemotePoll(next.remote) }
    else { transport.stopRemotePoll(); watchers.watch(next.groupDir) }
  }

  async function doSyncActiveWorkspace(
    workspaceId: string | null | undefined, seq: number, context: WorkspaceContext | null, forceRefresh = false,
  ): Promise<void> {
    const isCurrent = (): boolean => isCurrentSync(seq)
    await initialSettings
    if (!isCurrent()) return
    workspaces.ensureRemoteIndexLoaded()

    let wid = workspaceId ?? null
    if (wid === null) {
      try { context = (await orca.host.call('workspace.readContext', {})) as WorkspaceContext | null; wid = context?.workspaceId ?? null } catch { wid = null }
      if (!isCurrent()) return
    }

    if (wid !== null && !forceRefresh) {
      const warmRemote = workspaces.lookupWarmRemote(wid)
      if (warmRemote) {
        const { entry, binding } = warmRemote
        applyActiveWorkspaceState({ workspaceId: wid, focusedListId: entry.listId, workspacePath: entry.workspacePath, canonicalRepoRoot: entry.remoteCanonicalRoot, groupDir: entry.localCacheDir, remote: binding })
        await broadcastState(entry.localCacheDir, 'workspace', seq)
        orca.log(`remote warm-cache hit: wid=${wid} dir=${entry.remoteGroupDir}`)
        if (isCurrent() && Date.now() - binding.lastSyncedAt >= REMOTE_REVALIDATE_COOLDOWN_MS) {
          transport.revalidateRemoteInBackground(binding, isCurrent, async (changed) => {
            workspaces.rememberRemoteEntry(wid!, active.focusedListId || wid!, binding)
            if (changed) await broadcastState(binding.localCacheDir, 'content', seq)
          })
        }
        return
      }
      const warmLocal = workspaces.lookupWarmLocal(wid)
      if (warmLocal) {
        applyActiveWorkspaceState({ workspaceId: wid, focusedListId: warmLocal.listId, workspacePath: warmLocal.path, canonicalRepoRoot: warmLocal.canonicalRoot, groupDir: warmLocal.gdir, remote: null })
        await broadcastState(warmLocal.gdir, 'workspace', seq)
        void orca.host.call('agents.list', {}).then((a) => { if (isCurrent()) ingestAgents(a.agents) }).catch(() => { /* ignore */ })
        return
      }
    }

    let loadingTimer: ReturnType<typeof setTimeout> | null = null
    if (wid !== null && (wid !== active.workspaceId || forceRefresh)) {
      loadingTimer = setTimeout(() => {
        loadingTimer = null
        if (isCurrent()) { active.syncing = true; orca.panels.post('group.changed', { groupKey: null, groupDir: null, revision: 0, kind: 'workspace' }) }
      }, 180)
      try { loadingTimer.unref() } catch { /* ignore */ }
    }

    let resolution: WorkspaceResolution | null
    try {
      resolution = wid === null
        ? { listId: null, path: null, canonicalRoot: null, error: 'No focused workspace', rows: [] }
        : await workspaces.resolveFocusedWorkspace(wid, context, isCurrent, forceRefresh)
    } finally {
      if (loadingTimer) { clearTimeout(loadingTimer); loadingTimer = null }
      if (isCurrent()) active.syncing = false
    }
    if (!resolution || !isCurrent()) return
    const gdir = resolution.remote?.localCacheDir
      ?? (resolution.canonicalRoot ? path.join(defaultStateRoot(customStateRoot), 'groups', workspaceHash(resolution.canonicalRoot))
        : wid === null ? resolveGroupDir(null, { stateRoot: customStateRoot }) : null)

    try { const agents = await orca.host.call('agents.list', {}); if (!isCurrent()) return; ingestAgents(agents.agents) } catch { if (!isCurrent()) return }
    applyActiveWorkspaceState({
      workspaceId: wid, focusedListId: resolution.listId, workspacePath: resolution.path, canonicalRepoRoot: resolution.canonicalRoot,
      groupDir: gdir, remote: resolution.remote ?? null, workspaceError: resolution.error, localWorkspaceRows: resolution.rows.filter(isLocalRow),
    })
    if (!active.remote && wid && resolution.listId && resolution.path && resolution.canonicalRoot && gdir && !resolution.error) {
      workspaces.rememberLocalWorkspace(wid, { listId: resolution.listId, path: resolution.path, canonicalRoot: resolution.canonicalRoot, gdir })
    }
    await broadcastState(gdir, 'workspace', seq)
    orca.log(`workspace synced: wid=${wid ?? 'null'} remote=${Boolean(active.remote)} err=${active.workspaceError ?? 'none'}`)
  }

  function syncActiveWorkspace(workspaceId?: string | null, context: WorkspaceContext | null = null, forceRefresh = false): Promise<void> {
    const seq = ++syncSeq
    const sync = doSyncActiveWorkspace(workspaceId, seq, context, forceRefresh).finally(() => { if (seq === syncSeq) syncPromise = null })
    syncPromise = sync
    return sync
  }

  // ---- RPCs, Commands, Events, Hooks, Settings ----
  disposables.push(
    orca.panels.handle('group.getState', async (input) => {
      const req = (input || {}) as { groupDir?: string; includeAvatars?: boolean; limit?: number; beforeSeq?: number; forceRefresh?: boolean }
      if (!req.groupDir && req.forceRefresh) { workspaces.clearHostCaches(); await syncActiveWorkspace(null, null, true) }
      const binding = await workspaces.resolveTrustedGroup(req.groupDir)
      if (req.groupDir && !binding) throw conflictError('Untrusted group binding; reopen this Project Group editor.')
      let state = await computeState(binding?.gdir ?? null, binding?.state)
      if (req.includeAvatars === false) state = { ...state, members: state.members.map(({ avatarDataUri: _drop, ...m }) => m) }
      return capMessagesForBudget(state, req.limit, req.beforeSeq)
    }),
    orca.panels.handle('group.listGroups', async (input) => {
      const req = (input || {}) as { groupDir?: string; forceRefresh?: boolean }
      if (req.groupDir) {
        const binding = await workspaces.resolveTrustedGroup(req.groupDir)
        if (binding) {
          const groups = await listGroupsForDir(binding.gdir)
          const wsRoot = binding.state.workspace_root || binding.workspacePaths[0] || null
          return {
            ok: true,
            projectName: wsRoot ? path.basename(wsRoot) : '',
            workspaceRoot: wsRoot,
            primaryGroupDir: binding.gdir,
            groups,
          }
        }
      }
      if (req.forceRefresh) { workspaces.clearHostCaches(); await syncActiveWorkspace(null, null, true) }
      const groups = await listGroupsForActive()
      const projectName = active.canonicalRepoRoot ? path.basename(active.canonicalRepoRoot)
        : active.workspacePath ? path.basename(active.workspacePath) : ''
      return {
        ok: true,
        projectName,
        workspaceRoot: active.canonicalRepoRoot || active.workspacePath,
        primaryGroupDir: active.groupDir,
        groups,
      }
    }),
    orca.panels.handle('group.renameGroup', (input) => transport.renameGroup(input as RenameGroupInput)),
    orca.panels.handle('group.markRead', async (input) => {
      const req = (input || {}) as { seq?: number; groupKey?: string; groupDir?: string }
      if (typeof req.seq !== 'number' || !Number.isSafeInteger(req.seq) || req.seq < 0) throw invalidParams('markRead.seq must be a non-negative safe integer')
      const binding = await workspaces.resolveTrustedGroup(req.groupDir)
      const state = await computeState(binding?.gdir ?? null, binding?.state)
      if (req.groupKey && state.groupKey !== req.groupKey) throw conflictError('Group identity changed; refresh and retry.')
      const next = Math.max(await readStoredSeq(readCursorCache, 'lastReadSeq', state.groupKey), Math.min(req.seq, state.last_seq))
      await writeStoredSeq(readCursorCache, 'lastReadSeq', state.groupKey, next)
      const updated = await computeState(binding?.gdir ?? null)
      if (binding?.gdir === active.groupDir) await updateStatusBar(updated)
      return { unreadCount: updated.unreadCount, lastReadSeq: next }
    }),
    orca.panels.handle('group.sendMessage', (input) => transport.sendMessage(input as SendMessageInput)),
    orca.panels.handle('group.resolveDecision', (input) => transport.resolveDecision(input as ResolveDecisionInput)),
    orca.panels.handle('group.export', (input) => handleGroupExport(input as ExportArchiveInput, exportCache, {
      resolveTrustedGroup: (dir) => workspaces.resolveTrustedGroup(dir), computeState, expectedKey, invalidParams,
    })),
    orca.panels.handle('group.disband', (input) => transport.disband((input || {}) as DisbandInput)),
    orca.panels.handle('group.openMainTab', (input) => transport.openMainTab((input || {}) as { groupDir?: string; expectedGroupKey?: string })),
    orca.panels.handle('group.focusMember', async (input) => {
      const req = input as { memberId: string; groupDir?: string; expectedGroupKey?: string }
      const binding = await workspaces.resolveTrustedGroup(req.groupDir)
      if (!binding) return { focused: false, reason: 'No trusted Project Group binding.' }
      const state = await computeState(binding.gdir, binding.state)
      expectedKey(state, req.expectedGroupKey)
      const termId = state.members.find((m) => m.id === req.memberId)?.terminal_id || state.presence[req.memberId]?.terminalId
      if (!termId) return { focused: false, reason: 'No active terminal linked to this member.' }
      return { focused: (await orca.host.call('terminal.focus', { terminalId: termId })).focused }
    }),
    orca.commands.register('group.open', async () => {
      await syncActiveWorkspace()
      try { await orca.host.call('commands.run', { action: 'sidebar.right.toggle' }) } catch { /* ignore */ }
      return 'Project Group panel refreshed.'
    }),
    orca.commands.register('group.openEditor', async () => {
      const res = await transport.openMainTab({})
      return res.opened ? `Opened ${POINTER_FILENAME}` : res.reason ?? 'Could not open Project Group editor.'
    }),
    orca.commands.register('group.export', async () => {
      const state = await computeState(active.groupDir)
      return state.group_id
        ? `Group "${state.title}" ready (${state.messages.length} messages). Use the Export button inside the panel to save HTML or Markdown.`
        : 'No active Project Group Chat to export.'
    }),
    orca.commands.register('group.disband', (args) => transport.disbandCommand((args as { confirmed?: boolean } | undefined)?.confirmed)),
    orca.events.on('workspace.changed', (payload) => syncActiveWorkspace(payload.context?.workspaceId ?? null, payload.context ?? null)),
    orca.events.on('workspace.created', (payload) => { if (payload.workspaceListId) workspaces.rememberWorkspaceListId(payload.workspaceId, payload.workspaceListId) }),
    orca.events.on('workspace.removed', async (payload) => {
      workspaces.forgetWorkspace(payload.workspaceId, payload.workspaceListId)
      if (syncPromise || active.workspaceId === payload.workspaceId || active.focusedListId === payload.workspaceListId) await syncActiveWorkspace()
      else await broadcastState()
    }),
    orca.events.on('agent.status.changed', async (payload) => {
      const entry: LivePresence = { terminalId: payload.terminalId, sessionId: payload.sessionId, paneKey: payload.paneKey, state: payload.state, updatedAt: payload.receivedAt || Date.now() }
      if (payload.terminalId) presenceByTerminal.set(payload.terminalId, entry)
      if (payload.sessionId) presenceBySession.set(payload.sessionId, entry)
      const state = await broadcastState(active.groupDir, 'presence')
      if (!notifyOnBlocked || !state.active || (payload.state !== 'blocked' && payload.state !== 'waiting')) return
      const matched = state.members.find((m) => (payload.terminalId && m.terminal_id === payload.terminalId) || (payload.sessionId && m.session_id === payload.sessionId))
      if (matched) {
        try { await orca.host.call('notifications.show', { title: state.title || 'Project Group', body: state.lang === 'zh' ? `${matched.name} 需要你的确认或输入` : `${matched.name} is waiting for your input` }) } catch { /* ignore */ }
      }
    }),
    orca.hooks.on('agent.launch.before', async (event, next) => {
      if (event.env.DEV_ORCHESTRATION_GROUP_DIR || event.env.DEV_ORCHESTRATION_GROUP_ID || !event.workspaceId) return
      await waitForFocusedWorkspace()
      const seq = syncSeq, gdir = active.groupDir
      if (!gdir || !active.canonicalRepoRoot) return
      const injectGroupEnv = (dir: string, id: string) => next({ ...event, env: { ...event.env, DEV_ORCHESTRATION_GROUP_DIR: dir, DEV_ORCHESTRATION_GROUP_ID: id } })
      if (active.remote && (event.workspaceId === active.workspaceId || event.workspaceId === active.focusedListId)) {
        const s = loadState(gdir)
        return s.active && !s.disbanded && s.group_id ? injectGroupEnv(active.remote.remoteGroupDir, s.group_id) : undefined
      }
      const resolution = await workspaces.resolveFocusedWorkspace(event.workspaceId, null, () => isCurrentSync(seq))
      if (!isCurrentSync(seq) || !resolution?.canonicalRoot || resolution.canonicalRoot !== active.canonicalRepoRoot) return
      const state = loadState(gdir)
      if (!state.active || state.disbanded || !state.group_id) return
      if (resolution.remote) return active.remote?.remoteGroupDir === resolution.remote.remoteGroupDir ? injectGroupEnv(resolution.remote.remoteGroupDir, state.group_id) : undefined
      return workspaceMatches(state, active.canonicalRepoRoot) ? injectGroupEnv(gdir, state.group_id) : undefined
    }),
    orca.settings.onDidChange(async ({ key }) => {
      const { stateRootChanged, sshHostMapChanged } = await refreshSettings()
      if (stateRootChanged || sshHostMapChanged || key === 'stateRoot' || key === 'sshHostMap') {
        workspaces.clearAllCaches(); parsedStateCache.clear()
        await syncActiveWorkspace(null, null, true)
      } else await broadcastState()
    }),
  )

  activeRuntime = {
    dispose: () => { disposed = true; transport.stopRemotePoll(); watchers.dispose(); for (const d of disposables) d.dispose() },
    setCliRunner: (fn) => { cliRunner = fn },
    setSshRunner: (fn) => { sshRunner = fn; remoteBridge = createRemoteBridge(sshRunner) },
  }
  const initialSettings = refreshSettings()
  void syncActiveWorkspace()
}

export function deactivate(): void {
  activeRuntime?.dispose()
  activeRuntime = null
}
