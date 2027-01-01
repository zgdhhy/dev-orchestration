/** Workspace row matching, remote index hydration/persistence, and trusted group binding resolution. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { GroupStateSnapshot } from './protocol'
import {
  applyRemoteSyncToCache, listCachedAvatarNames, loadHostList, loadRemoteIndex, remoteCacheDir,
  resolveRemoteTarget, saveRemoteIndex, type HostEntry, type PersistedRemoteEntry, type RemoteBridge,
  type RemoteTarget, type SshHostMap,
} from './remote'
import type { RouterDeps } from './router'
import {
  canonicalWorkspaceRoot, canonicalWorkspaceRootAsync, defaultStateRoot, EVENTS_FILENAME,
  isSubGroupDir, loadState, readWorkspacePointer, safeRealpath,
} from './store'

export interface WorkspaceRow {
  id: string; kind: string; name: string; path: string; branch: string | null; hostId: string | null
  project?: string | null; projectId?: string | null
}
export interface WorkspaceContext {
  workspaceId?: string; branch: string; displayName: string; terminals: { id: string; title?: string }[]
}
export interface RemoteBinding {
  target: RemoteTarget; workspacePath: string; remoteCanonicalRoot: string; remoteGroupDir: string
  localCacheDir: string; lastSig: string; remoteGroupKey: string | null; lastSyncedAt: number
}
export interface WorkspaceResolution {
  listId: string | null; path: string | null; canonicalRoot: string | null
  error: string | null; rows: WorkspaceRow[]; remote?: RemoteBinding | null
}
export interface TrustedGroupBinding {
  gdir: string; state: GroupStateSnapshot; workspacePaths: string[]; remote: RemoteBinding | null
}
export interface LocalWorkspaceCacheEntry {
  listId: string; path: string; canonicalRoot: string; gdir: string; at: number
}
export interface ActiveWorkspaceState {
  workspaceId: string | null; focusedListId: string | null; workspacePath: string | null
  canonicalRepoRoot: string | null; groupDir: string | null; remote: RemoteBinding | null
  workspaceError: string | null; syncing: boolean; localWorkspaceRows: WorkspaceRow[]
}
export interface WorkspaceResolverDeps {
  orca: OrcaWorkerApi
  active: ActiveWorkspaceState
  getCliRunner: () => RouterDeps['runOrcaCli']
  getRemoteBridge: () => RemoteBridge
  getCustomStateRoot: () => string
  getSshHostMap: () => SshHostMap
  loadStateCached: (gdir: string | null) => GroupStateSnapshot
  invalidateParsedCache: (gdir: string | null) => void
  watchGroupDir: (gdir: string | null) => void
  waitForFocusedWorkspace: () => Promise<void>
  waitForInitialWorkspace: () => Promise<void>
}

const HOST_LIST_TTL_MS = 30_000
const LOCAL_WORKSPACE_CACHE_TTL_MS = 60_000

const errRes = (error: string, rows: WorkspaceRow[], listId: string | null = null, wsPath: string | null = null): WorkspaceResolution => (
  { listId, path: wsPath, canonicalRoot: null, error, rows }
)

export const isWslUncPath = (p: string): boolean => /^\/\/(?:\?\/UNC\/)?wsl(?:\$|\.localhost)(?:\/|$)/i.test(p.replace(/\\/g, '/'))
export const isLocalRow = (row: WorkspaceRow): boolean => (row.hostId === null || row.hostId === 'local') && !isWslUncPath(row.path)
export const normalizeBranchName = (b: string | null | undefined): string => String(b || '').trim().replace(/^refs\/heads\//, '')

export function extractIdTailPath(workspaceId: string): { hostPrefix: string | null; tailPath: string | null } {
  const parts = workspaceId.split('::')
  if (parts.length < 2) return { hostPrefix: null, tailPath: null }
  return { hostPrefix: parts.length >= 3 ? parts[0] : null, tailPath: parts[parts.length - 1] || null }
}

export function hostPrefixMatchesRow(hostPrefix: string | null, row: WorkspaceRow): boolean {
  if (!hostPrefix) return true
  if (!row.hostId) return false
  if (row.hostId === hostPrefix) return true
  return row.hostId.replace(/^(ssh|runtime):/, '') === hostPrefix.replace(/^(ssh|runtime|env|remote):/, '')
}

export function extractRepoCacheKey(workspaceId: string): string | null {
  const parts = workspaceId.split('::')
  if (parts.length < 2) return null
  const clean = (parts.length >= 3 ? parts[parts.length - 2] : parts[0] || '').trim()
  return !clean || clean.includes('/') || clean.includes('\\') ? null : `repo:${clean}`
}

export function matchRowByContext(workspaces: WorkspaceRow[], context: WorkspaceContext | null, workspaceId?: string): WorkspaceRow | null {
  if (!context) return null
  const dname = (context.displayName || '').trim(), br = normalizeBranchName(context.branch)
  if (!dname && !br) return null
  const { tailPath } = workspaceId ? extractIdTailPath(workspaceId) : { tailPath: null }
  const idRepoKey = workspaceId ? extractRepoCacheKey(workspaceId) : null
  const resolvedTail = tailPath ? safeRealpath(tailPath) : null
  const candidates = workspaces.filter((row) => {
    if (tailPath && row.path !== tailPath && (!isLocalRow(row) || safeRealpath(row.path) !== resolvedTail)) {
      return false
    }
    const rowRepoKey = extractRepoCacheKey(row.id)
    if (idRepoKey && rowRepoKey && idRepoKey !== rowRepoKey) {
      return false
    }
    return (!dname || row.name === dname || path.basename(row.path) === dname)
      && (!br || normalizeBranchName(row.branch) === br)
  })
  return candidates.length === 1 ? candidates[0] : null
}

export function workspaceMatches(state: GroupStateSnapshot, canonicalRoot: string | null): boolean {
  return Boolean(state.workspace_root && canonicalRoot && path.isAbsolute(state.workspace_root)
    && safeRealpath(state.workspace_root) === canonicalRoot)
}

export function createWorkspaceResolver(deps: WorkspaceResolverDeps) {
  const { orca, active } = deps
  let cachedHosts: HostEntry[] = [], cachedHostsAt = 0, remoteIndexLoadedForRoot = ''
  let remoteIndex = new Map<string, PersistedRemoteEntry>()
  const pairedEnvWorktreesCache = new Map<string, { at: number; rows: Array<Record<string, unknown>> }>()
  const localWorkspaceCache = new Map<string, LocalWorkspaceCacheEntry>()
  const workspaceListIdCache = new Map<string, string>()
  const remoteBindings = new Map<string, RemoteBinding>()
  const remoteByRemoteDir = new Map<string, RemoteBinding>()

  async function getHostList(force = false): Promise<HostEntry[]> {
    const now = Date.now()
    if (!force && cachedHosts.length > 0 && now - cachedHostsAt < HOST_LIST_TTL_MS) return cachedHosts
    const fresh = await loadHostList(deps.getCliRunner())
    if (fresh.length > 0 || force) { cachedHosts = fresh; cachedHostsAt = now }
    return cachedHosts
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
    const suffix = workspaces.filter((row) => workspaceId.endsWith(`::${row.id}`) || row.id.endsWith(`::${workspaceId}`))
    if (suffix.length) return suffix
    const { hostPrefix, tailPath } = extractIdTailPath(workspaceId)
    if (!tailPath) return []
    const idRepoKey = extractRepoCacheKey(workspaceId)
    const resolved = safeRealpath(tailPath)
    const byPath = workspaces.filter((row) => {
      if (row.path !== tailPath && !(isLocalRow(row) && safeRealpath(row.path) === resolved)) return false
      const rowRepoKey = extractRepoCacheKey(row.id)
      if (idRepoKey && rowRepoKey && idRepoKey !== rowRepoKey) return false
      return true
    })
    if (hostPrefix && byPath.length > 1) {
      const scoped = byPath.filter((row) => hostPrefixMatchesRow(hostPrefix, row))
      if (scoped.length) return scoped
    }
    return byPath
  }

  async function matchRowByTerminals(
    workspaces: WorkspaceRow[], context: WorkspaceContext | null, isCurrent: () => boolean,
  ): Promise<WorkspaceRow | null> {
    if (!context?.terminals.length) return null
    const wanted = new Set(context.terminals.map((t) => t.id))
    const buckets = context.displayName
      ? [workspaces.filter((r) => r.name === context.displayName), workspaces.filter((r) => r.name !== context.displayName)]
      : [workspaces]
    for (const candidates of buckets) {
      if (!candidates.length) continue
      const matches: WorkspaceRow[] = []
      for (const row of candidates) {
        try {
          const result = await orca.host.call('terminal.list', { workspaceId: row.id })
          if (!isCurrent()) return null
          if (result.terminals.some((t) => wanted.has(t.id))) matches.push(row)
        } catch {
          if (!isCurrent()) return null
        }
      }
      if (matches.length === 1) return matches[0]
    }
    return null
  }

  function ensureRemoteIndexLoaded(): void {
    const root = defaultStateRoot(deps.getCustomStateRoot())
    if (remoteIndexLoadedForRoot === root) return
    remoteIndexLoadedForRoot = root
    remoteIndex = loadRemoteIndex(root)
    for (const e of remoteIndex.values()) {
      if (remoteBindings.has(e.localCacheDir)) continue
      const b: RemoteBinding = {
        target: { hostId: e.hostId, hostName: e.hostName, sshTarget: e.sshTarget, environment: e.environment, remoteStateRoot: e.remoteStateRoot },
        workspacePath: e.workspacePath, remoteCanonicalRoot: e.remoteCanonicalRoot, remoteGroupDir: e.remoteGroupDir,
        localCacheDir: e.localCacheDir, lastSig: e.lastSig, remoteGroupKey: e.remoteGroupKey, lastSyncedAt: 0,
      }
      remoteBindings.set(e.localCacheDir, b)
      remoteByRemoteDir.set(e.remoteGroupDir, b)
    }
  }

  function rememberRemoteEntry(workspaceId: string, listId: string, binding: RemoteBinding): void {
    ensureRemoteIndexLoaded()
    const entry: PersistedRemoteEntry = {
      workspaceId, listId, ...binding.target, workspacePath: binding.workspacePath,
      remoteCanonicalRoot: binding.remoteCanonicalRoot, remoteGroupDir: binding.remoteGroupDir,
      localCacheDir: binding.localCacheDir, lastSig: binding.lastSig, remoteGroupKey: binding.remoteGroupKey,
    }
    remoteIndex.set(workspaceId, entry)
    if (listId && listId !== workspaceId) remoteIndex.set(listId, entry)
    const repoKey = extractRepoCacheKey(workspaceId) || extractRepoCacheKey(listId)
    if (repoKey) remoteIndex.set(repoKey, entry)
    saveRemoteIndex(defaultStateRoot(deps.getCustomStateRoot()), remoteIndex)
  }

  async function matchPairedEnvironmentWorktree(
    workspaceId: string, context: WorkspaceContext | null, isCurrent: () => boolean, forceRefresh = false,
  ): Promise<WorkspaceRow | null> {
    const envs = (await getHostList(forceRefresh)).filter((h) => h.kind === 'environment')
    if (!isCurrent() || !envs.length) return null
    const { tailPath } = extractIdTailPath(workspaceId), now = Date.now()
    let usedCache = false
    const perEnv = await Promise.all(envs.map(async (env): Promise<WorkspaceRow[]> => {
      try {
        const cached = pairedEnvWorktreesCache.get(env.name)
        let wts: Array<Record<string, unknown>>
        if (!forceRefresh && cached && now - cached.at < HOST_LIST_TTL_MS) {
          usedCache = true
          wts = cached.rows
        } else {
          const res = await deps.getCliRunner()(['worktree', 'list', '--environment', env.name, '--json'])
          if (!res.ok) return []
          const parsed = JSON.parse(res.stdout) as { result?: { worktrees?: Array<Record<string, unknown>> } }
          wts = Array.isArray(parsed?.result?.worktrees) ? parsed.result!.worktrees! : []
          pairedEnvWorktreesCache.set(env.name, { at: Date.now(), rows: wts })
        }
        return wts.flatMap((w) => {
          const wid = String(w.id || ''), wpath = String(w.path || ''), instId = String(w.instanceId || '')
          const identKey = w.identity && typeof w.identity === 'object' ? String((w.identity as Record<string, unknown>).key || '') : ''
          const hit = (wid && (wid === workspaceId || workspaceId.endsWith(`::${wid}`) || wid.endsWith(`::${workspaceId}`)))
            || (instId && (instId === workspaceId || workspaceId.endsWith(`:${instId}`)))
            || (identKey && identKey === workspaceId) || (tailPath && wpath && wpath === tailPath)
          return hit ? [{
            id: wid || workspaceId, kind: 'worktree', name: String(w.displayName || path.basename(wpath) || env.name),
            path: wpath, branch: typeof w.branch === 'string' ? w.branch : null, hostId: `runtime:${env.id}`,
          }] : []
        })
      } catch { return [] }
    }))
    if (!isCurrent()) return null
    const matches = perEnv.flat()
    if (matches.length === 0 && usedCache && !forceRefresh) {
      return matchPairedEnvironmentWorktree(workspaceId, context, isCurrent, true)
    }
    return matches.length === 1 ? matches[0] : matches.length > 1 ? matchRowByContext(matches, context, workspaceId) : null
  }

  async function resolveFocusedWorkspace(
    workspaceId: string, context: WorkspaceContext | null, isCurrent: () => boolean, forceRefresh = false,
  ): Promise<WorkspaceResolution | null> {
    let rows: WorkspaceRow[], truncated = false
    try {
      const listed = await orca.host.call('workspace.list', {})
      if (!isCurrent()) return null
      rows = listed.workspaces as WorkspaceRow[]
      truncated = Boolean(listed.truncated)
    } catch { return errRes('workspace.list unavailable', []) }

    const matches = matchRows(rows, workspaceId, truncated)
    if (matches === null) {
      return errRes(truncated ? 'Workspace list truncated; refusing path fallback' : 'Cached workspace identity not found in workspace.list', rows)
    }
    let match = matches.find((row) => !isLocalRow(row)) ?? (matches.length === 1 ? matches[0] : null)
    if (matches.length === 0) {
      match = await matchRowByTerminals(rows, context, isCurrent)
      if (!isCurrent()) return null
      if (!match) { match = await matchPairedEnvironmentWorktree(workspaceId, context, isCurrent, forceRefresh); if (!isCurrent()) return null }
      if (!match) match = matchRowByContext(rows, context, workspaceId)
    }
    if (!match) {
      const error = matches.length > 1
        ? 'Ambiguous workspace match: multiple local rows share the same path'
        : `Could not uniquely resolve the focused workspace (id=${workspaceId}, rows=${rows.length})`
      orca.log(
        `workspace resolution failed: id=${workspaceId} displayName=${context?.displayName ?? ''} branch=${context?.branch ?? ''} terminals=${context?.terminals.length ?? 0} rows=${JSON.stringify(rows.map((r) => ({ id: r.id, name: r.name, hostId: r.hostId, path: r.path })))}`,
      )
      return errRes(error, rows)
    }
    if (!isLocalRow(match)) {
      if (isWslUncPath(match.path)) return errRes('WSL UNC workspace is not supported via SSH bridge', rows, match.id)
      const hostId = match.hostId || '', hostMap = deps.getSshHostMap()
      let resolvedTarget = resolveRemoteTarget(hostId, await getHostList(forceRefresh), hostMap)
      if (!isCurrent()) return null
      if (!resolvedTarget.target && hostId) {
        resolvedTarget = resolveRemoteTarget(hostId, await getHostList(true), hostMap)
        if (!isCurrent()) return null
      }
      if (!resolvedTarget.target) return errRes(resolvedTarget.error || 'Could not resolve remote SSH target', rows, match.id, match.path)
      const target = resolvedTarget.target
      try {
        const existing = Array.from(remoteBindings.values()).find(
          (b) => b.target.sshTarget === target.sshTarget && b.workspacePath === match!.path && b.target.remoteStateRoot === target.remoteStateRoot,
        )
        const sync = await deps.getRemoteBridge().resolveAndSync(target, match.path, {
          prevSig: forceRefresh ? null : (existing?.lastSig ?? null),
          knownAvatars: existing ? listCachedAvatarNames(existing.localCacheDir) : [],
        })
        if (!isCurrent()) return null
        if (!sync.ok) return errRes(`Remote SSH sync failed (${target.sshTarget})`, rows, match.id, match.path)
        const cacheDir = remoteCacheDir(defaultStateRoot(deps.getCustomStateRoot()), target.sshTarget, sync.groupDir)
        applyRemoteSyncToCache(cacheDir, sync)
        deps.invalidateParsedCache(cacheDir)
        const binding: RemoteBinding = {
          target, workspacePath: match.path, remoteCanonicalRoot: sync.canonicalRoot, remoteGroupDir: sync.groupDir,
          localCacheDir: cacheDir, lastSig: sync.sig, remoteGroupKey: sync.remoteGroupKey, lastSyncedAt: Date.now(),
        }
        remoteBindings.set(cacheDir, binding)
        remoteByRemoteDir.set(sync.groupDir, binding)
        rememberRemoteEntry(workspaceId, match.id, binding)
        return { listId: match.id, path: match.path, canonicalRoot: sync.canonicalRoot, error: null, rows, remote: binding }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return errRes(`${msg}. If your ~/.ssh/config alias differs, set sshHostMap in plugin settings.`, rows, match.id, match.path)
      }
    }
    const canonicalRoot = await canonicalWorkspaceRootAsync(match.path)
    return isCurrent() ? { listId: match.id, path: match.path, canonicalRoot, error: null, rows } : null
  }

  async function resolveTrustedGroup(explicitGroupDir?: string): Promise<TrustedGroupBinding | null> {
    if (explicitGroupDir) await deps.waitForInitialWorkspace()
    else await deps.waitForFocusedWorkspace()
    if (explicitGroupDir) {
      const trimmed = explicitGroupDir.trim()
      const remoteByDir = remoteByRemoteDir.get(trimmed) || remoteBindings.get(path.resolve(trimmed))
      if (remoteByDir) {
        return {
          gdir: remoteByDir.localCacheDir, state: deps.loadStateCached(remoteByDir.localCacheDir),
          workspacePaths: [...new Set([remoteByDir.workspacePath, remoteByDir.remoteCanonicalRoot])], remote: remoteByDir,
        }
      }
    }
    const gdir = explicitGroupDir ? path.resolve(explicitGroupDir) : active.groupDir
    if (!gdir || fs.lstatSync(gdir, { throwIfNoEntry: false })?.isSymbolicLink()) return null
    if (gdir === active.groupDir) {
      const remote = active.remote && active.remote.localCacheDir === gdir ? active.remote : remoteBindings.get(gdir) ?? null
      const state = deps.loadStateCached(gdir)
      const workspacePaths = remote
        ? [...new Set([remote.workspacePath, remote.remoteCanonicalRoot])]
        : workspaceMatches(state, active.canonicalRepoRoot) ? [...new Set([active.workspacePath!, active.canonicalRepoRoot!])] : []
      if (!remote) deps.watchGroupDir(gdir)
      return { gdir, state, workspacePaths, remote }
    }
    // Direct non-symlink sub-groups (archive/rooms) under the focused project's state root are trusted.
    if (active.groupDir && isSubGroupDir(active.groupDir, gdir)) {
      const state = deps.loadStateCached(gdir)
      return { gdir, state, workspacePaths: [], remote: null }
    }
    const candidates = new Set<string>(active.localWorkspaceRows.map((row) => row.path))
    if (active.workspacePath) candidates.add(active.workspacePath)
    if (active.canonicalRepoRoot) candidates.add(active.canonicalRepoRoot)
    let state: GroupStateSnapshot | undefined
    for (const workspacePath of candidates) {
      try {
        const pointer = readWorkspacePointer(workspacePath)
        if (!pointer || pointer.groupDir !== gdir) continue
        state ??= loadState(gdir)
        if (pointer.groupId !== state.group_id || !workspaceMatches(state, canonicalWorkspaceRoot(workspacePath))) continue
        deps.watchGroupDir(gdir)
        return { gdir, state, workspacePaths: [workspacePath], remote: null }
      } catch { /* invalid pointers cannot authorize an explicit binding */ }
    }
    return null
  }

  return {
    ensureRemoteIndexLoaded,
    rememberRemoteEntry,
    lookupWarmRemote(workspaceId: string) {
      const repoKey = extractRepoCacheKey(workspaceId)
      const entry = remoteIndex.get(workspaceId) ?? (repoKey ? remoteIndex.get(repoKey) : undefined)
      const binding = entry ? remoteBindings.get(entry.localCacheDir) : undefined
      return entry && binding && fs.existsSync(path.join(entry.localCacheDir, EVENTS_FILENAME)) ? { entry, binding } : null
    },
    lookupWarmLocal(workspaceId: string) {
      const hit = localWorkspaceCache.get(workspaceId)
      return hit && Date.now() - hit.at < LOCAL_WORKSPACE_CACHE_TTL_MS && fs.existsSync(hit.path) ? hit : null
    },
    rememberLocalWorkspace(workspaceId: string, entry: Omit<LocalWorkspaceCacheEntry, 'at'>) {
      localWorkspaceCache.set(workspaceId, { ...entry, at: Date.now() })
    },
    rememberWorkspaceListId(workspaceId: string, listId: string) { workspaceListIdCache.set(workspaceId, listId) },
    forgetWorkspace(workspaceId: string, listId?: string) {
      localWorkspaceCache.delete(workspaceId)
      if (!listId) return
      localWorkspaceCache.delete(listId)
      workspaceListIdCache.delete(workspaceId)
      active.localWorkspaceRows = active.localWorkspaceRows.filter((row) => row.id !== listId)
    },
    getRemoteBindingForDir(groupDir: string) { return remoteBindings.get(groupDir) },
    clearHostCaches() { cachedHostsAt = 0; pairedEnvWorktreesCache.clear() },
    clearAllCaches() {
      cachedHostsAt = 0; pairedEnvWorktreesCache.clear(); localWorkspaceCache.clear()
      remoteIndex.clear(); remoteIndexLoadedForRoot = ''
    },
    resolveFocusedWorkspace,
    resolveTrustedGroup,
  }
}

export type WorkspaceResolver = ReturnType<typeof createWorkspaceResolver>
