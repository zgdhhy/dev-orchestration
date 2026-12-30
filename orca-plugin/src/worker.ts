/** Orca trusted-worker entry for Project Group Chat (ADR-0003). */
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  DisbandInput,
  DisbandOutput,
  ExportArchiveInput,
  ExportArchiveOutput,
  GateSyncStatus,
  GroupStateSnapshot,
  LivePresence,
  ResolveDecisionInput,
  ResolveDecisionOutput,
  SendMessageInput,
  SendMessageOutput,
} from './protocol'
import {
  defaultRunOrcaCli,
  routeBossMessage,
  syncDecisionGate,
  type RouterDeps,
} from './router'
import {
  appendDecisionResolve,
  appendEvent,
  canonicalWorkspaceRoot,
  canonicalWorkspaceRootAsync,
  capMessagesForBudget,
  clearGroupState,
  computeUnreadCount,
  defaultStateRoot,
  disbandGroup,
  EVENTS_FILENAME,
  exportMarkdown,
  exportStandaloneHtml,
  extractMentions,
  GroupClosedError,
  loadState,
  POINTER_FILENAME,
  readWorkspacePointer,
  resolveGroupDir,
  RPC_BUDGET_BYTES,
  serializedBytes,
  splitJsonStringChunks,
  workspaceHash,
  writeWorkspacePointer,
} from './store'

interface ActiveRuntime {
  dispose: () => void
  setCliRunner?: (fn: RouterDeps['runOrcaCli']) => void
}

interface WorkspaceRow {
  id: string
  kind: string
  name: string
  path: string
  branch: string | null
  hostId: string | null
  project?: string | null
  projectId?: string | null
}

interface WorkspaceContext {
  workspaceId?: string
  branch: string
  displayName: string
  terminals: { id: string; title?: string }[]
}

interface WorkspaceResolution {
  listId: string | null
  path: string | null
  canonicalRoot: string | null
  error: string | null
  rows: WorkspaceRow[]
}

interface WatcherEntry {
  dirWatcher: fs.FSWatcher | null
  debounceTimer: ReturnType<typeof setTimeout> | null
  safetyTimer: ReturnType<typeof setTimeout> | null
  generation: number
  lastStatSig: string
}

type GroupChangedKind = 'content' | 'presence' | 'disband' | 'workspace'

interface ExportSnapshot {
  groupKey: string
  expiresAt: number
  suggestedName: string
  mimeType: string
  content: string
  chunkEnds: number[]
}

const REMOTE_WORKSPACE_ERROR = 'Remote workspace not supported for local group'
const EXPORT_CACHE_LIMIT = 6
const EXPORT_TTL_MS = 60_000

let activeRuntime: ActiveRuntime | null = null

export function setTestCliRunner(fn: RouterDeps['runOrcaCli'] | null): void {
  activeRuntime?.setCliRunner?.(fn ?? defaultRunOrcaCli)
}

export default function activate(orca: OrcaWorkerApi): void {
  let cliRunner: RouterDeps['runOrcaCli'] = defaultRunOrcaCli
  let currentWorkspaceId: string | null = null
  let focusedListId: string | null = null
  let currentWorkspacePath: string | null = null
  let canonicalRepoRoot: string | null = null
  let currentGroupDir: string | null = null
  let currentWorkspaceError: string | null = null
  let disposed = false

  // A newly requested focus invalidates any workspace resolution already awaiting the host.
  let syncSeq = 0
  let syncPromise: Promise<void> | null = null
  let localWorkspaceRows: WorkspaceRow[] = []

  let customStateRoot = ''
  let notifyOnDecision = true
  let notifyOnBlocked = true
  let autoCcCoordinator = true

  const revisionByKey = new Map<string, number>()
  const readCursorCache = new Map<string, number>()
  const notifiedDecisionByKey = new Map<string, number>()

  const watchers = new Map<string, WatcherEntry>()
  const exportSnapshots = new Map<string, ExportSnapshot>()
  let exportCounter = 0

  const presenceByTerminal = new Map<string, LivePresence>()
  const presenceBySession = new Map<string, LivePresence>()
  const disposables: Array<{ dispose(): void }> = []
  const workspaceListIdCache = new Map<string, string>()

  const deps = (): RouterDeps => ({
    runOrcaCli: (args, cwd) => cliRunner(args, cwd),
  })

  const isCurrentSync = (seq: number): boolean => !disposed && seq === syncSeq

  function conflict(message: string): Error {
    const err = new Error(message) as Error & { code?: string }
    err.code = 'conflict'
    return err
  }

  function invalidParams(message: string): Error {
    const err = new Error(message) as Error & { code?: string }
    err.code = 'invalid_params'
    return err
  }

  function safeRealpath(p: string): string {
    try {
      return fs.realpathSync(p)
    } catch {
      return path.resolve(p)
    }
  }

  async function refreshSettings(): Promise<{ stateRootChanged: boolean }> {
    const prevRoot = customStateRoot
    try {
      const s = (await orca.settings.get()) as Record<string, unknown>
      notifyOnDecision = s.notifyOnDecision !== false
      notifyOnBlocked = s.notifyOnBlocked !== false
      autoCcCoordinator = s.autoCcCoordinator !== false
      customStateRoot = typeof s.stateRoot === 'string' ? s.stateRoot : ''
    } catch {
      // Keep defaults when settings are unavailable.
    }
    return { stateRootChanged: prevRoot !== customStateRoot }
  }

  function buildMemberPresence(state: GroupStateSnapshot): Record<string, LivePresence> {
    const mapped: Record<string, LivePresence> = {}
    for (const m of state.members) {
      if (m.role === 'boss') continue
      const byTerm = m.terminal_id ? presenceByTerminal.get(m.terminal_id) : undefined
      const bySess = m.session_id ? presenceBySession.get(m.session_id) : undefined
      const live = byTerm || bySess
      if (live) mapped[m.id] = live
    }
    return mapped
  }

  async function readReadCursor(groupKey: string | null): Promise<number> {
    if (!groupKey) return 0
    const cached = readCursorCache.get(groupKey)
    if (cached !== undefined) return cached
    let value = 0
    try {
      const raw = await orca.storage.get(`lastReadSeq:${groupKey}`)
      if (typeof raw === 'number') value = raw
    } catch {
      // ignore
    }
    readCursorCache.set(groupKey, value)
    return value
  }

  async function writeReadCursor(groupKey: string | null, seq: number): Promise<void> {
    if (!groupKey) return
    readCursorCache.set(groupKey, seq)
    try {
      await orca.storage.set(`lastReadSeq:${groupKey}`, seq)
    } catch {
      // ignore
    }
  }

  async function readNotifiedDecisionSeq(groupKey: string | null): Promise<number> {
    if (!groupKey) return 0
    if (notifiedDecisionByKey.has(groupKey)) return notifiedDecisionByKey.get(groupKey)!
    let value = 0
    try {
      const raw = await orca.storage.get(`lastNotifiedDecisionSeq:${groupKey}`)
      if (typeof raw === 'number') value = raw
    } catch {
      // ignore
    }
    notifiedDecisionByKey.set(groupKey, value)
    return value
  }

  async function computeState(gdir: string | null, base = loadState(gdir)): Promise<GroupStateSnapshot> {
    const presence = buildMemberPresence(base)
    const key = base.groupKey
    const lastRead = await readReadCursor(key)
    const unread = base.active ? computeUnreadCount(base, lastRead) : 0
    const revision = key ? (revisionByKey.get(key) ?? base.last_seq) : 0
    return { ...base, presence, unreadCount: unread, lastReadSeq: lastRead, viewRevision: revision, workspaceError: gdir === currentGroupDir ? currentWorkspaceError : null }
  }

  async function updateStatusBar(state: GroupStateSnapshot): Promise<void> {
    try {
      if (!state.active && !state.disbanded) {
        await orca.host.call('statusBar.update', {
          id: 'group-status',
          text: 'Group',
          tone: 'neutral',
          tooltip: state.workspaceError || 'No active Project Group Chat',
          visible: true,
        })
        return
      }
      const openDecisions = state.decisions.filter((d) => d.status === 'open').length
      const workingCount = Object.values(state.presence).filter((p) => p.state === 'working').length
      const blockedCount = Object.values(state.presence).filter((p) => p.state === 'blocked' || p.state === 'waiting').length

      let text = state.disbanded ? 'Group (Closed)' : 'Group'
      let tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' = 'neutral'
      if (openDecisions > 0) {
        text = `Group · ${openDecisions} 拍板`
        tone = 'warning'
      } else if (blockedCount > 0) {
        text = `Group · ${blockedCount} 阻塞`
        tone = 'warning'
      } else if (state.unreadCount > 0) {
        text = `Group (${state.unreadCount})`
        tone = 'accent'
      } else if (workingCount > 0) {
        text = `Group · ${workingCount} 运行中`
        tone = 'success'
      }
      const tooltip = `${state.title || 'Project Group'} — ${state.members.length} members, ${openDecisions} open decisions`
      await orca.host.call('statusBar.update', {
        id: 'group-status',
        text: text.slice(0, 64),
        tone,
        tooltip: tooltip.slice(0, 256),
        visible: true,
      })
    } catch {
      // Status bar may not exist in headless or test hosts.
    }
  }

  async function notifyDecision(state: GroupStateSnapshot, key: string | null, isCurrent: () => boolean): Promise<void> {
    if (!notifyOnDecision || !state.active || !key) return
    const prev = await readNotifiedDecisionSeq(key)
    if (!isCurrent()) return
    const fresh = state.decisions.find((d) => d.status === 'open' && d.seq > prev)
    if (!fresh) return
    notifiedDecisionByKey.set(key, fresh.seq)
    try {
      await orca.storage.set(`lastNotifiedDecisionSeq:${key}`, fresh.seq)
    } catch {
      // ignore
    }
    if (!isCurrent()) return
    try {
      await orca.host.call('notifications.show', {
        title: state.title || 'Project Group Decision',
        body: `${fresh.title}: ${fresh.text}`,
      })
    } catch {
      // ignore
    }
  }

  async function broadcastState(target = currentGroupDir, kind: GroupChangedKind = 'content', syncGeneration?: number): Promise<GroupStateSnapshot> {
    const isCurrent = (): boolean => !disposed && (syncGeneration === undefined || isCurrentSync(syncGeneration))
    const state = await computeState(target)
    if (!isCurrent()) return state
    const key = state.groupKey
    if (key) {
      const rev = (revisionByKey.get(key) ?? state.last_seq) + 1
      revisionByKey.set(key, rev)
      state.viewRevision = rev
    }
    orca.panels.post('group.changed', {
      groupKey: state.groupKey,
      groupDir: state.group_dir,
      revision: state.viewRevision,
      kind,
    })
    if (target === currentGroupDir) {
      await updateStatusBar(state)
      if (isCurrent() && target === currentGroupDir) await notifyDecision(state, key, () => isCurrent() && target === currentGroupDir)
    }
    return state
  }

  // ---- Per-binding watchers ----

  function watcherEntry(gdir: string): WatcherEntry {
    let e = watchers.get(gdir)
    if (!e) {
      e = { dirWatcher: null, debounceTimer: null, safetyTimer: null, generation: 0, lastStatSig: '' }
      watchers.set(gdir, e)
    }
    return e
  }

  function clearEntry(entry: WatcherEntry): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = null
    }
    if (entry.safetyTimer) {
      clearTimeout(entry.safetyTimer)
      entry.safetyTimer = null
    }
    if (entry.dirWatcher) {
      try {
        entry.dirWatcher.close()
      } catch {
        // ignore
      }
      entry.dirWatcher = null
    }
  }

  function stopAllWatchers(): void {
    for (const entry of watchers.values()) {
      entry.generation++
      clearEntry(entry)
    }
    watchers.clear()
  }

  function findExistingAncestor(p: string): string {
    let cur = path.resolve(p)
    while (!fs.existsSync(cur)) {
      const parent = path.dirname(cur)
      if (parent === cur) return cur
      cur = parent
    }
    return cur
  }

  function statSignature(groupDir: string): string {
    const parts: string[] = []
    for (const rel of ['', EVENTS_FILENAME, POINTER_FILENAME, 'avatars']) {
      const p = rel ? path.join(groupDir, rel) : groupDir
      try {
        const st = fs.statSync(p)
        parts.push(`${rel}:${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`)
      } catch {
        parts.push(`${rel}:missing`)
      }
    }
    return parts.join('|')
  }

  function scheduleBroadcast(entry: WatcherEntry, groupDir: string): void {
    if (disposed) return
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer)
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null
      void broadcastState(groupDir, 'content')
    }, 60)
    try {
      entry.debounceTimer.unref()
    } catch {
      // ignore
    }
  }

  function mountWatch(entry: WatcherEntry, groupDir: string, gen: number): void {
    if (disposed || gen !== entry.generation) return
    if (entry.dirWatcher) {
      try {
        entry.dirWatcher.close()
      } catch {
        // ignore
      }
      entry.dirWatcher = null
    }
    const resolved = path.resolve(groupDir)
    const exists = fs.existsSync(resolved)
    const anchor = exists ? resolved : findExistingAncestor(resolved)
    if (!fs.existsSync(anchor)) return
    const isAncestor = anchor !== resolved
    const child = path.relative(anchor, resolved).split(path.sep)[0]
    try {
      entry.dirWatcher = fs.watch(anchor, (_eventType, filename) => {
        if (gen !== entry.generation) return
        if (isAncestor) {
          if (filename != null && String(filename) !== child) return
          mountWatch(entry, groupDir, gen)
        } else if (!fs.existsSync(resolved)) {
          mountWatch(entry, groupDir, gen)
        }
        scheduleBroadcast(entry, groupDir)
      })
      entry.dirWatcher.on('error', () => {
        if (gen === entry.generation) scheduleBroadcast(entry, groupDir)
      })
    } catch {
      // best-effort; the safety poll still reconciles.
    }
  }

  function safetyPoll(entry: WatcherEntry, groupDir: string, gen: number): void {
    if (disposed || gen !== entry.generation || !groupDir) return
    const sig = statSignature(groupDir)
    if (sig !== entry.lastStatSig) {
      entry.lastStatSig = sig
      mountWatch(entry, groupDir, gen)
      void broadcastState(groupDir, 'content')
    }
    entry.safetyTimer = setTimeout(() => safetyPoll(entry, groupDir, gen), 3000)
    try {
      entry.safetyTimer.unref()
    } catch {
      // ignore
    }
  }

  function watchGroupDir(groupDir: string | null): void {
    if (!groupDir || disposed || watchers.has(groupDir)) return
    const entry = watcherEntry(groupDir)
    entry.generation++
    clearEntry(entry)
    const gen = entry.generation
    entry.lastStatSig = statSignature(groupDir)
    mountWatch(entry, groupDir, gen)
    entry.safetyTimer = setTimeout(() => safetyPoll(entry, groupDir, gen), 3000)
    try {
      entry.safetyTimer.unref()
    } catch {
      // ignore
    }
  }

  // ---- Workspace resolution ----

  function isLocalRow(row: WorkspaceRow): boolean {
    return (row.hostId === null || row.hostId === 'local')
      && !/^\/\/(?:\?\/UNC\/)?wsl(?:\$|\.localhost)(?:\/|$)/i.test(row.path.replace(/\\/g, '/'))
  }

  function matchRows(workspaces: WorkspaceRow[], workspaceId: string, truncated: boolean): WorkspaceRow[] | null {
    const cachedId = workspaceListIdCache.get(workspaceId)
    if (cachedId) {
      const cached = workspaces.filter((row) => row.id === cachedId)
      return cached.length ? cached : null
    }
    const exact = workspaces.filter((row) => row.id === workspaceId)
    if (exact.length) return exact
    if (truncated) return null
    const compound = /::(.+)$/.exec(workspaceId)
    if (!compound) return []
    const workspacePath = compound[1]
    const resolved = safeRealpath(workspacePath)
    return workspaces.filter((row) => row.path === workspacePath || (isLocalRow(row) && safeRealpath(row.path) === resolved))
  }

  async function matchRowByTerminals(
    workspaces: WorkspaceRow[],
    context: WorkspaceContext | null,
    isCurrent: () => boolean,
  ): Promise<WorkspaceRow | null> {
    if (!context?.terminals.length) return null
    const names = workspaces.filter((row) => !context.displayName || row.name === context.displayName)
    const wanted = new Set(context.terminals.map((terminal) => terminal.id))
    const matches: WorkspaceRow[] = []
    for (const row of names) {
      try {
        const result = await orca.host.call('terminal.list', { workspaceId: row.id })
        if (!isCurrent()) return null
        if (result.terminals.some((terminal) => wanted.has(terminal.id))) matches.push(row)
      } catch {
        if (!isCurrent()) return null
      }
    }
    return matches.length === 1 ? matches[0] : null
  }

  async function resolveFocusedWorkspace(
    workspaceId: string,
    context: WorkspaceContext | null,
    isCurrent: () => boolean,
  ): Promise<WorkspaceResolution | null> {
    let rows: WorkspaceRow[]
    let truncated = false
    try {
      const listed = await orca.host.call('workspace.list', {})
      if (!isCurrent()) return null
      rows = listed.workspaces as WorkspaceRow[]
      truncated = Boolean(listed.truncated)
    } catch {
      return { listId: null, path: null, canonicalRoot: null, error: 'workspace.list unavailable', rows: [] }
    }

    const matches = matchRows(rows, workspaceId, truncated)
    if (matches === null) {
      return {
        listId: null,
        path: null,
        canonicalRoot: null,
        error: truncated ? 'Workspace list truncated; refusing path fallback' : 'Cached workspace identity not found in workspace.list',
        rows,
      }
    }
    const remote = matches.find((row) => !isLocalRow(row))
    let match = remote ?? (matches.length === 1 ? matches[0] : null)
    if (matches.length === 0) {
      match = await matchRowByTerminals(rows, context, isCurrent)
      if (!isCurrent()) return null
    }
    if (!match) {
      const error = matches.length > 1
        ? 'Ambiguous workspace match: multiple local rows share the same path'
        : 'Could not uniquely resolve the focused workspace'
      return { listId: null, path: null, canonicalRoot: null, error, rows }
    }
    if (!isLocalRow(match)) {
      return { listId: match.id, path: null, canonicalRoot: null, error: REMOTE_WORKSPACE_ERROR, rows }
    }
    const canonicalRoot = await canonicalWorkspaceRootAsync(match.path)
    if (!isCurrent()) return null
    return { listId: match.id, path: match.path, canonicalRoot, error: null, rows }
  }

  function ingestAgents(agents: Array<{ terminalId?: string | null; sessionId?: string | null; state: 'working' | 'blocked' | 'waiting' | 'done'; stateStartedAt?: number }>): void {
    for (const a of agents) {
      const p: LivePresence = {
        terminalId: a.terminalId ?? undefined,
        sessionId: a.sessionId ?? undefined,
        state: a.state,
        updatedAt: a.stateStartedAt || Date.now(),
      }
      if (a.terminalId) presenceByTerminal.set(a.terminalId, p)
      if (a.sessionId) presenceBySession.set(a.sessionId, p)
    }
  }

  async function doSyncActiveWorkspace(workspaceId: string | null | undefined, seq: number, context: WorkspaceContext | null): Promise<void> {
    const isCurrent = (): boolean => isCurrentSync(seq)
    await initialSettings
    if (!isCurrent()) return
    let wid = workspaceId ?? null
    if (wid === null) {
      try {
        context = (await orca.host.call('workspace.readContext', {})) as WorkspaceContext | null
        wid = context?.workspaceId ?? null
      } catch {
        wid = null
      }
      if (!isCurrent()) return
    }

    const resolution = wid === null
      ? { listId: null, path: null, canonicalRoot: null, error: 'No focused workspace', rows: [] }
      : await resolveFocusedWorkspace(wid, context, isCurrent)
    if (!resolution || !isCurrent()) return
    const gdir = resolution.canonicalRoot
      ? path.join(defaultStateRoot(customStateRoot), 'groups', workspaceHash(resolution.canonicalRoot))
      : wid === null ? resolveGroupDir(null, { stateRoot: customStateRoot }) : null

    try {
      const agents = await orca.host.call('agents.list', {})
      if (!isCurrent()) return
      ingestAgents(agents.agents)
    } catch {
      if (!isCurrent()) return
    }

    currentWorkspaceId = wid
    focusedListId = resolution.listId
    currentWorkspacePath = resolution.path
    canonicalRepoRoot = resolution.canonicalRoot
    currentWorkspaceError = resolution.error
    localWorkspaceRows = resolution.rows.filter(isLocalRow)
    currentGroupDir = gdir
    watchGroupDir(gdir)
    await broadcastState(gdir, 'workspace', seq)
  }

  function syncActiveWorkspace(workspaceId?: string | null, context: WorkspaceContext | null = null): Promise<void> {
    const seq = ++syncSeq
    const sync = doSyncActiveWorkspace(workspaceId, seq, context).finally(() => {
      if (seq === syncSeq) syncPromise = null
    })
    syncPromise = sync
    return sync
  }

  async function waitForFocusedWorkspace(): Promise<void> {
    while (syncPromise) {
      await syncPromise
    }
  }

  async function waitForInitialWorkspace(): Promise<void> {
    while (currentWorkspaceError === null && currentWorkspaceId === null && syncPromise) {
      await syncPromise
    }
  }

  function workspaceMatches(state: GroupStateSnapshot, canonicalRoot: string | null): boolean {
    return Boolean(state.workspace_root && canonicalRoot && path.isAbsolute(state.workspace_root)
      && safeRealpath(state.workspace_root) === canonicalRoot)
  }

  async function resolveTrustedGroup(
    explicitGroupDir?: string,
  ): Promise<{ gdir: string; state: GroupStateSnapshot; workspacePaths: string[] } | null> {
    if (explicitGroupDir) await waitForInitialWorkspace()
    else await waitForFocusedWorkspace()
    const gdir = explicitGroupDir ? path.resolve(explicitGroupDir) : currentGroupDir
    if (!gdir || fs.lstatSync(gdir, { throwIfNoEntry: false })?.isSymbolicLink()) return null

    if (gdir === currentGroupDir) {
      const state = loadState(gdir)
      const workspacePaths = workspaceMatches(state, canonicalRepoRoot)
        ? [...new Set([currentWorkspacePath!, canonicalRepoRoot!])]
        : []
      watchGroupDir(gdir)
      return { gdir, state, workspacePaths }
    }

    // An editor can remain open after focus moves. Verify its pointer against a local host row.
    const candidates = new Set<string>()
    if (currentWorkspacePath) candidates.add(currentWorkspacePath)
    if (canonicalRepoRoot) candidates.add(canonicalRepoRoot)
    for (const row of localWorkspaceRows) candidates.add(row.path)
    let state: GroupStateSnapshot | undefined
    for (const workspacePath of candidates) {
      try {
        const pointer = readWorkspacePointer(workspacePath)
        if (!pointer || pointer.groupDir !== gdir) continue
        state ??= loadState(gdir)
        const canonicalRoot = canonicalWorkspaceRoot(workspacePath)
        if (pointer.groupId !== state.group_id || !workspaceMatches(state, canonicalRoot)) continue
        watchGroupDir(gdir)
        return { gdir, state, workspacePaths: [workspacePath] }
      } catch {
        // Invalid pointers cannot authorize an explicit binding.
      }
    }
    return null
  }

  function expectedKey(state: GroupStateSnapshot, requested?: string): string {
    if (requested !== undefined && requested !== state.groupKey) throw conflict('Group identity changed; refresh and retry.')
    if (!state.groupKey) throw conflict('No initialized Project Group Chat found for this workspace.')
    return state.groupKey
  }

  function boundedStateResponse<T extends { state: GroupStateSnapshot }>(response: T): T {
    return { ...response, state: capMessagesForBudget(response.state, undefined, undefined, (state) => ({ ...response, state })) }
  }

  function cleanupTargets(state: GroupStateSnapshot): { dispatches: string[]; worktrees: string[] } {
    const dispatches = state.dispatches.filter((dispatch) => /^ctx_[A-Za-z0-9_-]+$/.test(dispatch)).sort()
    const worktrees = state.worktrees.filter((worktree) => !['main', 'current', '.'].includes(worktree))
    return { dispatches, worktrees }
  }

  // ---- Panel / Custom Editor RPC handlers ----

  disposables.push(orca.panels.handle('group.getState', async (input) => {
    const req = (input || {}) as { groupDir?: string; includeAvatars?: boolean; limit?: number; beforeSeq?: number }
    const binding = await resolveTrustedGroup(req.groupDir)
    if (req.groupDir && !binding) throw conflict('Untrusted group binding; reopen this Project Group editor.')
    let state = await computeState(binding?.gdir ?? null, binding?.state)
    if (req.includeAvatars === false) {
      state = { ...state, members: state.members.map(({ avatarDataUri: _drop, ...m }) => m) }
    }
    return capMessagesForBudget(state, req.limit, req.beforeSeq)
  }))

  disposables.push(orca.panels.handle('group.markRead', async (input) => {
    const req = (input || {}) as { seq?: number; groupKey?: string; groupDir?: string }
    if (typeof req.seq !== 'number' || !Number.isSafeInteger(req.seq) || req.seq < 0) {
      throw invalidParams('markRead.seq must be a non-negative safe integer')
    }
    const binding = await resolveTrustedGroup(req.groupDir)
    const state = await computeState(binding?.gdir ?? null, binding?.state)
    if (req.groupKey && state.groupKey !== req.groupKey) throw conflict('Group identity changed; refresh and retry.')
    const clamped = Math.min(req.seq, state.last_seq)
    const current = await readReadCursor(state.groupKey)
    const next = Math.max(current, clamped)
    await writeReadCursor(state.groupKey, next)
    const updated = await computeState(binding?.gdir ?? null)
    if (binding?.gdir === currentGroupDir) await updateStatusBar(updated)
    return { unreadCount: updated.unreadCount, lastReadSeq: next }
  }))

  disposables.push(orca.panels.handle('group.sendMessage', async (input): Promise<SendMessageOutput> => {
    const req = input as SendMessageInput
    const binding = await resolveTrustedGroup(req.groupDir)
    if (!binding) throw conflict('Refusing to write to an untrusted group directory.')
    const { gdir, state } = binding
    const expectedGroupKey = expectedKey(state, req.expectedGroupKey)
    if (state.disbanded) throw new Error('This group has been disbanded (read-only).')
    const text = String(req.text || '').trim()
    if (!text) throw new Error('Message text cannot be empty.')

    const boss = state.members.find((m) => m.role === 'boss')
    const bossId = boss?.id || 'boss'
    if (!boss) {
      await appendEvent(gdir, 'member.upsert', { id: bossId, role: 'boss', name: state.lang === 'zh' ? '老板' : 'Boss' }, { expectedGroupKey })
    }
    const mentions = extractMentions(text, state.members)
    const post = await appendEvent(gdir, 'msg.post', {
      from: bossId,
      text,
      mentions,
      directive: mentions.length > 0,
      ...(req.replyTo ? { reply_to: req.replyTo } : {}),
    }, { clientMessageId: req.clientMessageId, expectedGroupKey })
    const msgEvt = post.event
    if (post.idempotent) {
      const finalState = await broadcastState(gdir)
      return boundedStateResponse({ ok: true, eventId: msgEvt.id, mentions, receipts: [], state: finalState })
    }

    const freshBeforeRoute = await computeState(gdir)
    expectedKey(freshBeforeRoute, expectedGroupKey)
    if (!freshBeforeRoute.active || freshBeforeRoute.disbanded) {
      return boundedStateResponse({ ok: true, eventId: msgEvt.id, mentions, receipts: [], state: freshBeforeRoute })
    }
    const receipts = await routeBossMessage({
      groupDir: gdir,
      state: freshBeforeRoute,
      msgId: msgEvt.id,
      text,
      mentions,
      presence: freshBeforeRoute.presence,
      autoCcCoordinator,
      expectedGroupKey,
      deps: deps(),
    })

    const finalState = await broadcastState(gdir)
    return boundedStateResponse({ ok: true, eventId: msgEvt.id, mentions, receipts, state: finalState })
  }))

  disposables.push(orca.panels.handle('group.resolveDecision', async (input): Promise<ResolveDecisionOutput> => {
    const req = input as ResolveDecisionInput
    const binding = await resolveTrustedGroup(req.groupDir)
    if (!binding) throw conflict('Refusing to write to an untrusted group directory.')
    const { gdir, state } = binding
    const expectedGroupKey = expectedKey(state, req.expectedGroupKey)
    const decision = state.decisions.find((d) => d.decision_id === req.decisionId)
    if (!decision) throw new Error(`Unknown decision '${req.decisionId}'.`)

    const finish = async (idempotent: boolean, gateSyncStatus: GateSyncStatus): Promise<ResolveDecisionOutput> => {
      return boundedStateResponse({
        ok: true, idempotent, gateSynced: gateSyncStatus === 'synced', gateSyncStatus, state: await broadcastState(gdir),
      })
    }

    const bossId = state.members.find((member) => member.role === 'boss')?.id || 'boss'
    const result = await appendDecisionResolve(gdir, req.decisionId, req.choice, bossId, req.note, decision.gate_id, expectedGroupKey)
    if (result.idempotent) {
      const fresh = loadState(gdir)
      expectedKey(fresh, expectedGroupKey)
      const status = fresh.decisions.find((d) => d.decision_id === req.decisionId)?.gate_sync_status ?? 'none'
      return finish(true, status)
    }

    let gateSyncStatus: GateSyncStatus = 'none'
    if (decision.gate_id) {
      const status = await syncDecisionGate(decision.gate_id, req.choice, req.note, state.workspace_root, deps())
      try {
        await appendEvent(gdir, 'decision.gate_sync', {
          decision_id: req.decisionId,
          status,
          gate_id: decision.gate_id,
        }, { expectedGroupKey })
        gateSyncStatus = status
      } catch (error) {
        if (error instanceof GroupClosedError) return finish(false, 'none')
        throw error
      }
    }

    const fresh = await computeState(gdir)
    if (!fresh.active || fresh.disbanded) return finish(false, gateSyncStatus)
    expectedKey(fresh, expectedGroupKey)
    const summaryText = `[已拍板:${decision.title}] 选择「${req.choice}」${req.note ? `（备注：${req.note}）` : ''}`
    try {
      await routeBossMessage({
        groupDir: gdir,
        state: fresh,
        msgId: decision.id,
        text: summaryText,
        mentions: [],
        presence: fresh.presence,
        autoCcCoordinator: false,
        expectedGroupKey,
        deps: deps(),
      })
    } catch (error) {
      if (!(error instanceof GroupClosedError)) throw error
    }
    return finish(false, gateSyncStatus)
  }))

  disposables.push(orca.panels.handle('group.export', async (input): Promise<ExportArchiveOutput> => {
    const req = input as ExportArchiveInput
    const chunkIndex = req.chunkIndex ?? 0
    if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0) throw invalidParams('Invalid export chunk index')
    if (req.format !== 'markdown' && req.format !== 'html') throw invalidParams('Invalid export format')
    const binding = await resolveTrustedGroup(req.groupDir)
    if (!binding) throw conflict('No trusted Project Group to export.')
    const { gdir, state } = binding
    const groupKey = expectedKey(state, req.expectedGroupKey)
    const cacheKey = (revision: string): string => `${gdir}::${req.format}::${revision}`
    const now = Date.now()
    for (const [key, snapshot] of exportSnapshots) {
      if (snapshot.expiresAt <= now) exportSnapshots.delete(key)
    }

    let exportRevision: string
    let snapshot: ExportSnapshot
    if (chunkIndex > 0) {
      const key = cacheKey(req.expectedExportRevision ?? '')
      const cached = exportSnapshots.get(key)
      if (!req.expectedExportRevision || !cached || cached.groupKey !== groupKey) {
        throw conflict('Export snapshot expired or changed; restart at chunk 0.')
      }
      exportRevision = req.expectedExportRevision
      snapshot = cached
      exportSnapshots.delete(key)
      exportSnapshots.set(key, snapshot)
    } else {
      const view = await computeState(gdir, state)
      exportRevision = `${groupKey}@${state.last_seq}@${view.viewRevision}@${++exportCounter}`
      const slug = state.group_id!.replace(/[^A-Za-z0-9_-]+/g, '-')
      const markdown = req.format === 'markdown'
      const suggestedName = `project-group-${slug}.${markdown ? 'md' : 'html'}`
      const mimeType = markdown ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8'
      const content = markdown ? exportMarkdown(view) : exportStandaloneHtml(view)
      const overhead = serializedBytes({
        ok: true, suggestedName, mimeType, content: '', totalChunks: content.length + 1,
        chunkIndex: content.length, exportRevision,
      })
      const capacity = RPC_BUDGET_BYTES - overhead - 1
      if (capacity < 6) throw conflict('Export metadata exceeds the response size limit.')
      const chunkSize = req.chunkSize ?? capacity
      if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw invalidParams('Invalid export chunk size')
      const chunks = splitJsonStringChunks(content, Math.min(capacity, Math.max(6, chunkSize)))
      let end = 0
      const chunkEnds = chunks.map((chunk) => (end += chunk.length))
      snapshot = { groupKey, expiresAt: Date.now() + EXPORT_TTL_MS, suggestedName, mimeType, content, chunkEnds }
      if (chunkEnds.length > 1) {
        exportSnapshots.set(cacheKey(exportRevision), snapshot)
        if (exportSnapshots.size > EXPORT_CACHE_LIMIT) {
          const oldest = exportSnapshots.keys().next().value!
          exportSnapshots.delete(oldest)
        }
      }
    }
    const { suggestedName, mimeType, content, chunkEnds } = snapshot
    if (chunkIndex >= chunkEnds.length) throw invalidParams('Export chunk index is out of range')
    const output = {
      ok: true, suggestedName, mimeType, exportRevision, totalChunks: chunkEnds.length, chunkIndex,
      content: content.slice(chunkEnds[chunkIndex - 1] ?? 0, chunkEnds[chunkIndex]),
    }
    if (serializedBytes(output) >= RPC_BUDGET_BYTES) throw new Error('Export chunk exceeds the response size limit')
    return output
  }))

  disposables.push(orca.panels.handle('group.disband', async (input): Promise<DisbandOutput> => {
    const req = (input || {}) as DisbandInput
    const binding = await resolveTrustedGroup(req.groupDir)
    if (!binding) throw conflict('Refusing to disband an untrusted group directory.')
    const { gdir, state, workspacePaths } = binding
    const expectedGroupKey = expectedKey(state, req.expectedGroupKey)
    if (req.clearState && req.confirmed !== true) {
      throw conflict('Destructive clear requires explicit confirmation ({ confirmed: true }).')
    }

    const { dispatches, worktrees } = cleanupTargets(state)
    const options = {
      data: { by: 'boss', reason: req.reason || '', dispatches, worktrees },
      verifiedWorkspacePaths: workspacePaths,
    }
    let cleared = false
    if (req.clearState === true) {
      cleared = await clearGroupState(gdir, state.group_id!, expectedGroupKey, options)
    } else {
      await disbandGroup(gdir, expectedGroupKey, options)
    }
    const finalState = await broadcastState(gdir, 'disband')

    return boundedStateResponse({
      ok: true,
      disbanded: true,
      cleared,
      dispatches,
      worktrees,
      sessionsCleanCmd: dispatches.length
        ? `python3 -B "<sessions.py>" clean --dispatches ${dispatches.join(',')} --execute`
        : null,
      worktreeRmCmds: worktrees.map((wt) => `orca worktree rm --worktree ${wt}`),
      state: finalState,
    })
  }))

  disposables.push(orca.panels.handle('group.focusMember', async (input) => {
    const req = input as { memberId: string; groupDir?: string; expectedGroupKey?: string }
    const binding = await resolveTrustedGroup(req.groupDir)
    if (!binding) return { focused: false, reason: 'No trusted Project Group binding.' }
    const state = await computeState(binding.gdir, binding.state)
    expectedKey(state, req.expectedGroupKey)
    const member = state.members.find((m) => m.id === req.memberId)
    const termId = member?.terminal_id || state.presence[req.memberId]?.terminalId
    if (!termId) {
      return { focused: false, reason: 'No active terminal linked to this member.' }
    }
    const res = await orca.host.call('terminal.focus', { terminalId: termId })
    return { focused: res.focused }
  }))

  async function openMainTab(req: { groupDir?: string; expectedGroupKey?: string }): Promise<{ opened: boolean; path?: string; reason?: string }> {
    const binding = await resolveTrustedGroup(req.groupDir)
    if (!binding || !binding.workspacePaths.length || !workspaceMatches(binding.state, canonicalRepoRoot)) {
      return { opened: false, reason: 'No trusted Project Group binding for the focused workspace.' }
    }
    const workspacePath = currentWorkspacePath
    const listId = focusedListId
    if (!workspacePath || !listId) return { opened: false, reason: 'No focused Orca workspace available.' }

    const { gdir, state } = binding
    expectedKey(state, req.expectedGroupKey)
    const pointer = readWorkspacePointer(workspacePath)
    if (pointer && (pointer.groupDir !== gdir || pointer.groupId !== state.group_id)) {
      throw conflict('The workspace pointer identifies a different Project Group.')
    }
    if (!pointer) writeWorkspacePointer(workspacePath, gdir, state.group_id!, state.title)
    const res = await orca.host.call('editor.open', { workspaceId: listId, path: POINTER_FILENAME })
    return { opened: res.opened, path: POINTER_FILENAME }
  }

  disposables.push(orca.panels.handle('group.openMainTab', async (input) => {
    return openMainTab((input || {}) as { groupDir?: string; expectedGroupKey?: string })
  }))

  // ---- Commands ----

  disposables.push(orca.commands.register('group.open', async () => {
    await syncActiveWorkspace()
    try {
      await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
    } catch {
      // ignore if command unavailable
    }
    return 'Project Group panel refreshed.'
  }))

  disposables.push(orca.commands.register('group.openEditor', async () => {
    const result = await openMainTab({})
    return result.opened ? `Opened ${POINTER_FILENAME}` : result.reason ?? 'Could not open Project Group editor.'
  }))

  disposables.push(orca.commands.register('group.export', async () => {
    const state = await computeState(currentGroupDir)
    if (!state.group_id) return 'No active Project Group Chat to export.'
    return `Group "${state.title}" ready (${state.messages.length} messages). Use the Export button inside the panel to save HTML or Markdown.`
  }))

  disposables.push(orca.commands.register('group.disband', async (args) => {
    const req = (args || {}) as { confirmed?: boolean }
    const binding = await resolveTrustedGroup()
    if (!binding?.state.groupKey) return 'No active Project Group Chat.'
    const { gdir, state, workspacePaths } = binding
    const expectedGroupKey = expectedKey(state)
    if (req.confirmed !== true) {
      try {
        await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
      } catch {
        // ignore
      }
      return `请在群聊面板中确认后再解散「${state.title}」。`
    }
    const { dispatches, worktrees } = cleanupTargets(state)
    await disbandGroup(gdir, expectedGroupKey, {
      data: { by: 'boss', reason: 'Disbanded via command palette', dispatches, worktrees },
      verifiedWorkspacePaths: workspacePaths,
    })
    await broadcastState(gdir, 'disband')
    return `Disbanded "${state.title}".`
  }))

  // ---- Orca Events ----

  disposables.push(
    orca.events.on('workspace.changed', async (payload) => {
      await syncActiveWorkspace(payload.context?.workspaceId ?? null, payload.context ?? null)
    })
  )

  disposables.push(
    orca.events.on('workspace.created', (payload) => {
      if (payload.workspaceListId) workspaceListIdCache.set(payload.workspaceId, payload.workspaceListId)
    })
  )

  disposables.push(
    orca.events.on('workspace.removed', async (payload) => {
      if (payload.workspaceListId) {
        workspaceListIdCache.delete(payload.workspaceId)
        localWorkspaceRows = localWorkspaceRows.filter((row) => row.id !== payload.workspaceListId)
      }
      if (syncPromise || currentWorkspaceId === payload.workspaceId || focusedListId === payload.workspaceListId) {
        await syncActiveWorkspace()
      } else {
        await broadcastState()
      }
    })
  )

  disposables.push(
    orca.events.on('agent.status.changed', async (payload) => {
      const entry: LivePresence = {
        terminalId: payload.terminalId,
        sessionId: payload.sessionId,
        paneKey: payload.paneKey,
        state: payload.state,
        updatedAt: payload.receivedAt || Date.now(),
      }
      if (payload.terminalId) presenceByTerminal.set(payload.terminalId, entry)
      if (payload.sessionId) presenceBySession.set(payload.sessionId, entry)
      const state = await broadcastState(currentGroupDir, 'presence')

      if (notifyOnBlocked && state.active && (payload.state === 'blocked' || payload.state === 'waiting')) {
        const matched = state.members.find(
          (m) =>
            (payload.terminalId && m.terminal_id === payload.terminalId) ||
            (payload.sessionId && m.session_id === payload.sessionId)
        )
        if (matched) {
          try {
            await orca.host.call('notifications.show', {
              title: state.title || 'Project Group',
              body: state.lang === 'zh'
                ? `${matched.name} 需要你的确认或输入`
                : `${matched.name} is waiting for your input`,
            })
          } catch {
            // ignore
          }
        }
      }
    })
  )

  // ---- Hook: inject env ONLY for a matching local workspace, never overwriting an existing binding ----

  disposables.push(
    orca.hooks.on('agent.launch.before', async (event, next) => {
      // Never overwrite an existing explicit env binding.
      if (event.env.DEV_ORCHESTRATION_GROUP_DIR || event.env.DEV_ORCHESTRATION_GROUP_ID) return
      const wsId = event.workspaceId
      if (!wsId) return
      await waitForFocusedWorkspace()
      const seq = syncSeq
      const gdir = currentGroupDir
      if (!gdir || !canonicalRepoRoot) return
      const resolution = await resolveFocusedWorkspace(wsId, null, () => isCurrentSync(seq))
      if (!isCurrentSync(seq) || !resolution?.canonicalRoot || resolution.canonicalRoot !== canonicalRepoRoot) return
      const state = loadState(gdir)
      if (!state.active || state.disbanded || !state.group_id || !workspaceMatches(state, canonicalRepoRoot)) return
      return next({
        ...event,
        env: {
          ...event.env,
          DEV_ORCHESTRATION_GROUP_DIR: gdir,
          DEV_ORCHESTRATION_GROUP_ID: state.group_id,
        },
      })
    })
  )

  // ---- Settings live-reload ----

  disposables.push(
    orca.settings.onDidChange(async ({ key }) => {
      const { stateRootChanged } = await refreshSettings()
      if (stateRootChanged || key === 'stateRoot') {
        await syncActiveWorkspace()
      } else {
        await broadcastState()
      }
    })
  )

  activeRuntime = {
    dispose: () => {
      disposed = true
      stopAllWatchers()
      for (const d of disposables) d.dispose()
    },
    setCliRunner: (fn) => {
      cliRunner = fn
    },
  }

  const initialSettings = refreshSettings()
  void syncActiveWorkspace()
}

export function deactivate(): void {
  activeRuntime?.dispose()
  activeRuntime = null
}
