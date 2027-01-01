/** Unified local/remote write transport, remote polling, and linear mutation flows. */
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  DisbandInput, DisbandOutput, GateSyncStatus, GroupStateSnapshot,
  ProjectGroupSummary, RenameGroupInput, RenameGroupOutput,
  ResolveDecisionInput, ResolveDecisionOutput, SendMessageInput, SendMessageOutput,
} from './protocol'
import {
  applyRemoteSyncToCache, clearLocalRemoteCache, listCachedAvatarNames,
  translateToRemoteGroupKey, type RemoteBridge,
} from './remote'
import { routeBossMessage, syncDecisionGate, type RouterDeps } from './router'
import {
  appendDecisionResolve, appendEvent, capMessagesForBudget, clearGroupState, conflictError,
  disbandGroup, extractMentions, GroupClosedError, loadState, POINTER_FILENAME,
  readWorkspacePointer, renameGroup as renameGroupLocal, writeWorkspacePointer,
} from './store'
import {
  workspaceMatches, type ActiveWorkspaceState, type RemoteBinding, type TrustedGroupBinding,
} from './worker-workspace'

const REMOTE_POLL_MS = 2_500

export interface GroupWriteTransport {
  readonly isRemote: boolean
  readonly environment: string
  appendEvent(type: string, data: Record<string, unknown>, opts?: { clientMessageId?: string }): Promise<{ event: { id: string; seq: number; ts: number }; idempotent: boolean }>
  resolveDecision(opts: { decisionId: string; choice: string; by: string; note?: string; gateId?: string | null }): Promise<{ idempotent: boolean }>
  disband(opts: { clearState: boolean; data: Record<string, unknown>; workspacePaths: string[] }): Promise<{ cleared: boolean }>
  syncAfterWrite(): Promise<void>
  appendReceiptEvent?: (data: Record<string, unknown>) => Promise<{ id: string; seq: number; ts: number }>
  writePointerAndOpen(opts: { workspacePath: string; listId: string; groupId: string; title: string }): Promise<{ opened: boolean; path?: string; reason?: string }>
}

export interface TransportControllerDeps {
  orca: OrcaWorkerApi
  active: ActiveWorkspaceState
  isDisposed: () => boolean
  getRouterDeps: () => RouterDeps
  getRemoteBridge: () => RemoteBridge
  getAutoCcCoordinator: () => boolean
  resolveTrustedGroup: (explicitGroupDir?: string) => Promise<TrustedGroupBinding | null>
  computeState: (gdir: string | null, base?: GroupStateSnapshot) => Promise<GroupStateSnapshot>
  listProjectGroups: () => Promise<ProjectGroupSummary[]>
  broadcastState: (target?: string | null, kind?: 'content' | 'presence' | 'disband' | 'workspace' | 'rename') => Promise<GroupStateSnapshot>
  expectedKey: (state: GroupStateSnapshot, requested?: string) => string
  invalidateParsedCache: (gdir: string | null) => void
}

export function cleanupTargets(state: GroupStateSnapshot): { dispatches: string[]; worktrees: string[] } {
  const dispatches = state.dispatches.filter((d) => /^ctx_[A-Za-z0-9_-]+$/.test(d)).sort()
  const worktrees = state.worktrees.filter((w) => !['main', 'current', '.'].includes(w))
  return { dispatches, worktrees }
}

function boundedStateResponse<T extends { state: GroupStateSnapshot }>(response: T): T {
  return { ...response, state: capMessagesForBudget(response.state, undefined, undefined, (state) => ({ ...response, state })) }
}

function checkRemoteWriteStatus(res: { ok: boolean; conflict?: boolean; closed?: boolean; error?: string }, fallbackMsg: string): void {
  if (res.conflict) throw conflictError(res.error || 'Group identity changed; refresh and retry.')
  if (res.closed) throw new GroupClosedError(res.error || fallbackMsg)
  if (!res.ok) throw new Error(res.error || fallbackMsg)
}

export function createTransportController(deps: TransportControllerDeps) {
  const { orca, active } = deps
  let remotePollTimer: ReturnType<typeof setTimeout> | null = null
  let remotePollInFlight = false

  function stopRemotePoll(): void {
    if (remotePollTimer) { clearTimeout(remotePollTimer); remotePollTimer = null }
  }

  async function syncRemoteBinding(binding: RemoteBinding, force = false): Promise<boolean> {
    const sync = await deps.getRemoteBridge().resolveAndSync(binding.target, binding.workspacePath, {
      prevSig: force ? null : binding.lastSig,
      knownAvatars: listCachedAvatarNames(binding.localCacheDir),
    })
    if (!sync.ok) return false
    const sigChanged = sync.sig !== binding.lastSig || force
    binding.lastSig = sync.sig
    binding.remoteGroupKey = sync.remoteGroupKey
    binding.lastSyncedAt = Date.now()
    applyRemoteSyncToCache(binding.localCacheDir, sync)
    deps.invalidateParsedCache(binding.localCacheDir)
    return sigChanged
  }

  function scheduleRemotePoll(binding: RemoteBinding | null): void {
    stopRemotePoll()
    if (!binding || deps.isDisposed()) return
    remotePollTimer = setTimeout(async () => {
      remotePollTimer = null
      if (deps.isDisposed() || active.remote !== binding) return
      if (!remotePollInFlight) {
        remotePollInFlight = true
        try {
          const st = await deps.getRemoteBridge().stat(binding.target, binding.workspacePath)
          if (st.ok && st.sig !== binding.lastSig && active.remote === binding && !deps.isDisposed()) {
            const changed = await syncRemoteBinding(binding, true)
            if (changed && active.remote === binding && !deps.isDisposed()) {
              await deps.broadcastState(binding.localCacheDir, 'content')
            }
          }
        } catch { /* keep last mirrored snapshot; retry next tick */ } finally {
          remotePollInFlight = false
        }
      }
      if (active.remote === binding && !deps.isDisposed()) scheduleRemotePoll(binding)
    }, REMOTE_POLL_MS)
    try { remotePollTimer.unref() } catch { /* ignore */ }
  }

  function createWriteTransport(binding: TrustedGroupBinding, expectedGroupKey: string): GroupWriteTransport {
    const { gdir, state, remote } = binding
    if (!remote) {
      return {
        isRemote: false,
        environment: 'local',
        appendEvent: (type, data, opts) => appendEvent(gdir, type, data, { clientMessageId: opts?.clientMessageId, expectedGroupKey }),
        resolveDecision: (opts) => appendDecisionResolve(gdir, opts.decisionId, opts.choice, opts.by, opts.note, opts.gateId, expectedGroupKey),
        async disband(opts) {
          const options = { data: opts.data, verifiedWorkspacePaths: opts.workspacePaths }
          const cleared = opts.clearState
            ? await clearGroupState(gdir, state.group_id!, expectedGroupKey, options)
            : (await disbandGroup(gdir, expectedGroupKey, options), false)
          deps.invalidateParsedCache(gdir)
          return { cleared }
        },
        async syncAfterWrite() { /* local writes are immediately visible */ },
        async writePointerAndOpen(opts) {
          const pointer = readWorkspacePointer(opts.workspacePath)
          if (pointer && (pointer.groupDir !== gdir || pointer.groupId !== opts.groupId)) {
            throw conflictError('The workspace pointer identifies a different Project Group.')
          }
          if (!pointer) writeWorkspacePointer(opts.workspacePath, gdir, opts.groupId, opts.title)
          const res = await orca.host.call('editor.open', { workspaceId: opts.listId, path: POINTER_FILENAME })
          return { opened: res.opened, path: POINTER_FILENAME }
        },
      }
    }

    let expectedRemoteKey = translateToRemoteGroupKey(expectedGroupKey, remote.localCacheDir, remote.remoteGroupDir, remote.remoteGroupKey)
    const updateKey = (nextKey: string | null): void => {
      if (nextKey) { expectedRemoteKey = nextKey; remote.remoteGroupKey = nextKey }
    }

    return {
      isRemote: true,
      environment: remote.target.environment || 'local',
      async appendEvent(type, data, opts) {
        const res = await deps.getRemoteBridge().appendEvent(
          remote.target, remote.remoteGroupDir, type, data,
          { clientMessageId: opts?.clientMessageId, expectedRemoteGroupKey: expectedRemoteKey },
        )
        checkRemoteWriteStatus(res, `Failed to append remote ${type}.`)
        updateKey(res.remoteGroupKey)
        return { event: res.event, idempotent: res.idempotent }
      },
      async resolveDecision(opts) {
        const res = await deps.getRemoteBridge().resolveDecision(remote.target, remote.remoteGroupDir, {
          ...opts, expectedRemoteGroupKey: expectedRemoteKey,
        })
        checkRemoteWriteStatus(res, 'Failed to resolve remote decision.')
        updateKey(res.remoteGroupKey)
        return { idempotent: res.idempotent }
      },
      async disband(opts) {
        const res = await deps.getRemoteBridge().disband(remote.target, remote.remoteGroupDir, {
          expectedRemoteGroupKey: expectedRemoteKey, clearState: opts.clearState, data: opts.data, workspacePaths: opts.workspacePaths,
        })
        checkRemoteWriteStatus(res, 'Failed to disband remote group.')
        if (res.cleared) {
          clearLocalRemoteCache(remote.localCacheDir)
          deps.invalidateParsedCache(remote.localCacheDir)
        } else {
          await syncRemoteBinding(remote, true)
        }
        return { cleared: res.cleared }
      },
      syncAfterWrite: async () => { await syncRemoteBinding(remote, true) },
      async appendReceiptEvent(data) {
        const res = await deps.getRemoteBridge().appendEvent(
          remote.target, remote.remoteGroupDir, 'delivery.receipt', data,
          { expectedRemoteGroupKey: expectedRemoteKey ?? remote.remoteGroupKey ?? undefined },
        )
        checkRemoteWriteStatus(res, 'Failed to append remote receipt.')
        updateKey(res.remoteGroupKey)
        return res.event
      },
      async writePointerAndOpen(opts) {
        await deps.getRemoteBridge().writePointer(remote.target, remote.remoteCanonicalRoot, {
          groupId: opts.groupId, title: opts.title, remoteGroupDir: remote.remoteGroupDir,
        })
        try {
          const res = await orca.host.call('editor.open', { workspaceId: opts.listId, path: POINTER_FILENAME })
          if (res.opened) return { opened: true, path: POINTER_FILENAME }
        } catch (err) {
          orca.log(`editor.open fallback for remote workspace: ${err instanceof Error ? err.message : String(err)}`)
        }
        if (remote.target.environment) {
          const cliRes = await deps.getRouterDeps().runOrcaCli([
            'file', 'open', POINTER_FILENAME, '--worktree', `id:${opts.listId}`,
            '--environment', remote.target.environment, '--focus', '--json',
          ])
          return cliRes.ok ? { opened: true, path: POINTER_FILENAME } : { opened: false, reason: cliRes.stderr || 'Failed to open remote editor tab' }
        }
        return { opened: false, reason: 'Remote editor tab unavailable without paired Orca environment.' }
      },
    }
  }

  async function runDisband(binding: TrustedGroupBinding, expectedGroupKey: string, clearState: boolean, reason: string) {
    const { dispatches, worktrees } = cleanupTargets(binding.state)
    const transport = createWriteTransport(binding, expectedGroupKey)
    const { cleared } = await transport.disband({
      clearState, data: { by: 'boss', reason, dispatches, worktrees }, workspacePaths: binding.workspacePaths,
    })
    const state = await deps.broadcastState(binding.gdir, 'disband')
    return { cleared, dispatches, worktrees, state }
  }

  async function sendMessage(req: SendMessageInput): Promise<SendMessageOutput> {
    const binding = await deps.resolveTrustedGroup(req.groupDir)
    if (!binding) throw conflictError('Refusing to write to an untrusted group directory.')
    const { gdir, state } = binding
    const expectedGroupKey = deps.expectedKey(state, req.expectedGroupKey)
    if (state.disbanded) throw new Error('This group has been disbanded (read-only).')
    const text = String(req.text || '').trim()
    if (!text) throw new Error('Message text cannot be empty.')

    const boss = state.members.find((m) => m.role === 'boss')
    const bossId = boss?.id || 'boss'
    const mentions = extractMentions(text, state.members)
    const msgData = { from: bossId, text, mentions, directive: mentions.length > 0, ...(req.replyTo ? { reply_to: req.replyTo } : {}) }
    const transport = createWriteTransport(binding, expectedGroupKey)
    if (!boss) {
      await transport.appendEvent('member.upsert', { id: bossId, role: 'boss', name: state.lang === 'zh' ? '老板' : 'Boss' })
    }
    const post = await transport.appendEvent('msg.post', msgData, { clientMessageId: req.clientMessageId })
    await transport.syncAfterWrite()
    if (post.idempotent) {
      return boundedStateResponse({ ok: true, eventId: post.event.id, mentions, receipts: [], state: await deps.broadcastState(gdir) })
    }
    const fresh = await deps.computeState(gdir)
    if (!transport.isRemote) deps.expectedKey(fresh, expectedGroupKey)
    if (!fresh.active || fresh.disbanded) {
      return boundedStateResponse({ ok: true, eventId: post.event.id, mentions, receipts: [], state: fresh })
    }
    const receipts = await routeBossMessage({
      groupDir: gdir, state: fresh, msgId: post.event.id, text, mentions,
      autoCcCoordinator: deps.getAutoCcCoordinator(), expectedGroupKey,
      environment: transport.environment, appendReceiptEvent: transport.appendReceiptEvent, deps: deps.getRouterDeps(),
    })
    await transport.syncAfterWrite()
    return boundedStateResponse({ ok: true, eventId: post.event.id, mentions, receipts, state: await deps.broadcastState(gdir) })
  }

  async function resolveDecision(req: ResolveDecisionInput): Promise<ResolveDecisionOutput> {
    const binding = await deps.resolveTrustedGroup(req.groupDir)
    if (!binding) throw conflictError('Refusing to write to an untrusted group directory.')
    const { gdir, state } = binding
    const expectedGroupKey = deps.expectedKey(state, req.expectedGroupKey)
    const decision = state.decisions.find((d) => d.decision_id === req.decisionId)
    if (!decision) throw new Error(`Unknown decision '${req.decisionId}'.`)

    const finish = async (idempotent: boolean, gateSyncStatus: GateSyncStatus): Promise<ResolveDecisionOutput> => boundedStateResponse({
      ok: true, idempotent, gateSynced: gateSyncStatus === 'synced', gateSyncStatus, state: await deps.broadcastState(gdir),
    })

    const bossId = state.members.find((m) => m.role === 'boss')?.id || 'boss'
    const transport = createWriteTransport(binding, expectedGroupKey)
    const result = await transport.resolveDecision({
      decisionId: req.decisionId, choice: req.choice, by: bossId, note: req.note, gateId: decision.gate_id,
    })
    await transport.syncAfterWrite()
    if (result.idempotent) {
      const fresh = loadState(gdir)
      if (!transport.isRemote) deps.expectedKey(fresh, expectedGroupKey)
      return finish(true, fresh.decisions.find((d) => d.decision_id === req.decisionId)?.gate_sync_status ?? 'none')
    }

    let gateSyncStatus: GateSyncStatus = 'none'
    if (decision.gate_id) {
      const status = await syncDecisionGate(decision.gate_id, req.choice, req.note, state.workspace_root, deps.getRouterDeps(), transport.environment)
      try {
        await transport.appendEvent('decision.gate_sync', { decision_id: req.decisionId, status, gate_id: decision.gate_id })
        gateSyncStatus = status
        await transport.syncAfterWrite()
      } catch (error) {
        if (error instanceof GroupClosedError) return finish(false, 'none')
        throw error
      }
    }

    const fresh = await deps.computeState(gdir)
    if (!fresh.active || fresh.disbanded) return finish(false, gateSyncStatus)
    if (!transport.isRemote) deps.expectedKey(fresh, expectedGroupKey)
    const summaryText = `[已拍板:${decision.title}] 选择「${req.choice}」${req.note ? `（备注：${req.note}）` : ''}`
    try {
      await routeBossMessage({
        groupDir: gdir, state: fresh, msgId: decision.id, text: summaryText, mentions: [], autoCcCoordinator: false,
        expectedGroupKey, environment: transport.environment, appendReceiptEvent: transport.appendReceiptEvent, deps: deps.getRouterDeps(),
      })
    } catch (error) {
      if (!(error instanceof GroupClosedError)) throw error
    }
    await transport.syncAfterWrite()
    return finish(false, gateSyncStatus)
  }

  async function disband(req: DisbandInput): Promise<DisbandOutput> {
    const binding = await deps.resolveTrustedGroup(req.groupDir)
    if (!binding) throw conflictError('Refusing to disband an untrusted group directory.')
    const expectedGroupKey = deps.expectedKey(binding.state, req.expectedGroupKey)
    if (req.clearState && req.confirmed !== true) {
      throw conflictError('Destructive clear requires explicit confirmation ({ confirmed: true }).')
    }
    const { cleared, dispatches, worktrees, state } = await runDisband(binding, expectedGroupKey, req.clearState === true, req.reason || '')
    const envFlag = binding.remote?.target.environment ? ` --environment ${binding.remote.target.environment}` : ''
    return boundedStateResponse({
      ok: true, disbanded: true, cleared, dispatches, worktrees, state,
      sessionsCleanCmd: dispatches.length ? `python3 -B "<sessions.py>" clean --dispatches ${dispatches.join(',')} --execute` : null,
      worktreeRmCmds: worktrees.map((wt) => `orca worktree rm --worktree ${wt}${envFlag}`),
    })
  }

  async function disbandCommand(confirmed?: boolean): Promise<string> {
    const binding = await deps.resolveTrustedGroup()
    if (!binding?.state.groupKey) return 'No active Project Group Chat.'
    const expectedGroupKey = deps.expectedKey(binding.state)
    if (confirmed !== true) {
      try { await orca.host.call('commands.run', { action: 'sidebar.right.toggle' }) } catch { /* ignore */ }
      return `请在群聊面板中确认后再解散「${binding.state.title}」。`
    }
    await runDisband(binding, expectedGroupKey, false, 'Disbanded via command palette')
    return `Disbanded "${binding.state.title}".`
  }

  async function openMainTab(req: { groupDir?: string; expectedGroupKey?: string }): Promise<{ opened: boolean; path?: string; reason?: string }> {
    const binding = await deps.resolveTrustedGroup(req.groupDir)
    if (!binding || !binding.workspacePaths.length || (!binding.remote && !workspaceMatches(binding.state, active.canonicalRepoRoot))) {
      return { opened: false, reason: 'No trusted Project Group binding for the focused workspace.' }
    }
    if (!active.workspacePath || !active.focusedListId) return { opened: false, reason: 'No focused Orca workspace available.' }
    const expectedGroupKey = deps.expectedKey(binding.state, req.expectedGroupKey)
    const transport = createWriteTransport(binding, expectedGroupKey)
    return transport.writePointerAndOpen({
      workspacePath: active.workspacePath, listId: active.focusedListId,
      groupId: binding.state.group_id!, title: binding.state.title,
    })
  }

  async function renameGroup(req: RenameGroupInput): Promise<RenameGroupOutput> {
    const binding = await deps.resolveTrustedGroup(req.groupDir)
    if (!binding) throw conflictError('Refusing to rename an untrusted group directory.')
    const { gdir, state, remote } = binding
    const expectedGroupKey = deps.expectedKey(state, req.expectedGroupKey)
    const cleanTitle = String(req.title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80)
    if (!cleanTitle) throw new Error('Group title cannot be empty.')

    if (remote) {
      const transport = createWriteTransport(binding, expectedGroupKey)
      await transport.appendEvent('group.rename', { title: cleanTitle, by: 'boss' })
      await transport.syncAfterWrite()
    } else {
      await renameGroupLocal(gdir, cleanTitle, { expectedGroupKey, by: 'boss' })
      deps.invalidateParsedCache(gdir)
      // Keep matching workspace pointer title in sync if one exists.
      for (const wp of binding.workspacePaths) {
        try {
          const ptr = readWorkspacePointer(wp)
          if (ptr && ptr.groupDir === gdir && ptr.groupId === state.group_id) {
            writeWorkspacePointer(wp, gdir, ptr.groupId, cleanTitle)
          }
        } catch { /* ignore */ }
      }
    }

    const updated = await deps.broadcastState(gdir, 'rename')
    const groups = await deps.listProjectGroups()
    return boundedStateResponse({ ok: true, title: cleanTitle, state: updated, groups })
  }

  function revalidateRemoteInBackground(
    binding: RemoteBinding,
    isStillCurrent: () => boolean,
    onSynced: (changed: boolean) => Promise<void>,
  ): void {
    void (async () => {
      try {
        const changed = await syncRemoteBinding(binding, false)
        if (!isStillCurrent() || active.remote !== binding) return
        await onSynced(changed)
      } catch { /* keep warm cached view */ }
    })()
  }

  return {
    syncRemoteBinding, scheduleRemotePoll, stopRemotePoll, revalidateRemoteInBackground,
    sendMessage, resolveDecision, disband, disbandCommand, openMainTab, renameGroup,
  }
}

export type TransportController = ReturnType<typeof createTransportController>
