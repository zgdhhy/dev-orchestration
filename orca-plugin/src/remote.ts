/** SSH remote bridge for reading, watching, appending, and managing Project Group Chat on remote hosts. */
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { RemoteSyncPayload } from './remote-cache'
import { REMOTE_COMMAND } from './remote-script'
import type { CliRunResult } from './router'
import { safeRealpath, type StreamEvent } from './store'

export {
  applyRemoteSyncToCache,
  clearLocalRemoteCache,
  listCachedAvatarNames,
  loadRemoteIndex,
  makeRemoteGroupNotice,
  remoteCacheDir,
  saveRemoteIndex,
  type PersistedRemoteEntry,
  type RemoteSyncPayload,
} from './remote-cache'

export interface HostEntry {
  kind: 'local' | 'ssh' | 'environment' | string
  id: string
  name: string
  selector?: string
  connected?: boolean
  platform?: string
}

export interface SshHostOverride {
  ssh?: string
  environment?: string
  stateRoot?: string
}

export type SshHostMap = Record<string, SshHostOverride>

export interface RemoteTarget {
  hostId: string
  hostName: string
  sshTarget: string
  /** Paired Orca environment selector for `orchestration send` / `gate-resolve`; null if none. */
  environment: string | null
  remoteStateRoot: string
}

export interface RemoteStatPayload {
  ok: boolean
  canonicalRoot: string
  groupDir: string
  sig: string
  exists: boolean
}

export interface RemoteAppendResult {
  ok: boolean
  event: StreamEvent
  idempotent: boolean
  remoteGroupKey: string | null
  conflict?: boolean
  closed?: boolean
  error?: string
}

export interface RemoteResolveDecisionResult {
  ok: boolean
  idempotent: boolean
  choice: string
  note: string | null
  remoteGroupKey: string | null
  conflict?: boolean
  closed?: boolean
  error?: string
}

export interface RemoteDisbandResult {
  ok: boolean
  cleared: boolean
  remoteGroupKey: string | null
  conflict?: boolean
  error?: string
}

export interface RemotePointerResult {
  ok: boolean
  pointerPath: string
}

export interface SshExecResult {
  ok: boolean
  stdout: string
  stderr: string
}

export type SshRunner = (sshTarget: string, remoteCommand: string, stdinJson: string, timeoutMs?: number) => Promise<SshExecResult>

const SSH_TARGET_RE = /^[A-Za-z0-9._@:-]+$/

export function isValidSshTarget(target: string): boolean {
  const t = target.trim()
  return Boolean(t) && !t.startsWith('-') && SSH_TARGET_RE.test(t)
}

export function isValidEnvironmentSelector(env: string): boolean {
  const e = env.trim()
  return Boolean(e) && !e.startsWith('-') && !/[\r\n\0]/.test(e)
}

export function parseSshHostMap(raw: unknown): SshHostMap {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return {} }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: SshHostMap = {}
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    const key = k.trim()
    if (!key) continue
    if (typeof v === 'string') {
      const ssh = v.trim()
      if (ssh) out[key] = { ssh }
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>
      const entry: SshHostOverride = {}
      if (typeof obj.ssh === 'string' && obj.ssh.trim()) entry.ssh = obj.ssh.trim()
      if (typeof obj.environment === 'string' && obj.environment.trim()) entry.environment = obj.environment.trim()
      if (typeof obj.stateRoot === 'string' && obj.stateRoot.trim()) entry.stateRoot = obj.stateRoot.trim()
      if (entry.ssh || entry.environment || entry.stateRoot) out[key] = entry
    }
  }
  return out
}

export function parseHostListOutput(stdout: string): HostEntry[] {
  try {
    const parsed = JSON.parse(stdout) as { ok?: boolean; result?: { hosts?: unknown[] } }
    if (!parsed?.ok || !Array.isArray(parsed.result?.hosts)) return []
    return parsed.result.hosts
      .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
      .map((h) => ({
        kind: String(h.kind || ''),
        id: String(h.id || ''),
        name: String(h.name || ''),
        selector: typeof h.selector === 'string' ? h.selector : undefined,
        connected: typeof h.connected === 'boolean' ? h.connected : undefined,
        platform: typeof h.platform === 'string' ? h.platform : undefined,
      }))
      .filter((h) => h.id && h.name)
  } catch {
    return []
  }
}

export async function loadHostList(runOrcaCli: (args: string[], cwd?: string) => Promise<CliRunResult>): Promise<HostEntry[]> {
  try {
    const res = await runOrcaCli(['host', 'list', '--json'])
    return res.ok ? parseHostListOutput(res.stdout) : []
  } catch {
    return []
  }
}

export function resolveRemoteTarget(
  hostId: string,
  hosts: readonly HostEntry[],
  hostMap: SshHostMap,
): { target: RemoteTarget | null; error: string | null } {
  const rawId = hostId.trim()
  const bareId = rawId.replace(/^(ssh|runtime):/, '')
  const matchedHost = hosts.find(
    (h) => h.id === rawId || h.id === bareId || `ssh:${h.id}` === rawId || `runtime:${h.id}` === rawId,
  )
  const hostName = matchedHost?.name || bareId
  const pairedEnv = matchedHost?.kind === 'environment'
    ? matchedHost.name
    : hosts.find((h) => h.kind === 'environment' && (h.name === hostName || h.id === bareId))?.name ?? null

  const override = hostMap[rawId] || hostMap[bareId] || (matchedHost ? hostMap[matchedHost.name] : undefined)
  const sshCandidate = (override?.ssh || hostName || '').trim()
  if (!isValidSshTarget(sshCandidate)) {
    return {
      target: null,
      error: `Invalid SSH target "${sshCandidate}" for remote host "${rawId}". Configure sshHostMap in plugin settings.`,
    }
  }
  const envCandidate = (override?.environment ?? pairedEnv ?? '').trim()
  const environment = envCandidate && isValidEnvironmentSelector(envCandidate) ? envCandidate : null
  const remoteStateRoot = (override?.stateRoot || '').trim()

  return {
    target: { hostId: rawId, hostName, sshTarget: sshCandidate, environment, remoteStateRoot },
    error: null,
  }
}

export function translateToRemoteGroupKey(
  localKey: string | undefined,
  localCachePath: string,
  remoteGroupDir: string,
  remoteGroupKey: string | null,
): string | undefined {
  if (localKey === undefined) return undefined
  const localPrefix = `${safeRealpath(localCachePath)}::`
  if (localKey.startsWith(localPrefix)) return `${remoteGroupDir}::${localKey.slice(localPrefix.length)}`
  return remoteGroupKey ?? localKey
}

function sshControlArgs(): string[] {
  if (process.platform === 'win32') return []
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  const sockDir = path.join('/tmp', `ogc-${uid}`)
  try {
    const st = fs.lstatSync(sockDir, { throwIfNoEntry: false })
    if (st) {
      if (st.isSymbolicLink() || !st.isDirectory()) return []
      if (typeof process.getuid === 'function' && st.uid !== uid) return []
    } else {
      fs.mkdirSync(sockDir, { mode: 0o700 })
    }
    return ['-o', 'ControlMaster=auto', '-o', 'ControlPersist=300', '-o', `ControlPath=${path.join(sockDir, '%C')}`]
  } catch {
    return []
  }
}

export function defaultRunSsh(
  sshTarget: string,
  remoteCommand: string,
  stdinJson: string,
  timeoutMs = 15_000,
): Promise<SshExecResult> {
  if (!isValidSshTarget(sshTarget)) {
    return Promise.resolve({ ok: false, stdout: '', stderr: `Invalid SSH target: ${sshTarget}` })
  }
  return new Promise((resolve) => {
    const child = execFile(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', ...sshControlArgs(), '-T', sshTarget, '--', remoteCommand],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, stdout: stdout || '', stderr: stderr || err.message || 'ssh_failed' })
          return
        }
        resolve({ ok: true, stdout: stdout || '', stderr: stderr || '' })
      },
    )
    if (child.stdin) {
      child.stdin.on('error', () => { /* handled via callback */ })
      child.stdin.end(stdinJson, 'utf8')
    }
  })
}

async function callRemote<T>(
  runSsh: SshRunner,
  sshTarget: string,
  payload: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<T> {
  const res = await runSsh(sshTarget, REMOTE_COMMAND, JSON.stringify(payload), timeoutMs)
  if (!res.ok) throw new Error(`SSH remote bridge failed (${sshTarget}): ${res.stderr.trim() || 'command_failed'}`)
  let parsed: unknown
  try { parsed = JSON.parse(res.stdout) } catch { throw new Error(`SSH remote bridge returned invalid JSON (${sshTarget})`) }
  if (!parsed || typeof parsed !== 'object') throw new Error(`SSH remote bridge returned unexpected response (${sshTarget})`)
  return parsed as T
}

export function createRemoteBridge(runSsh: SshRunner = defaultRunSsh) {
  return {
    resolveAndSync(target: RemoteTarget, workspacePath: string, opts?: { prevSig?: string | null; knownAvatars?: string[] }): Promise<RemoteSyncPayload> {
      return callRemote<RemoteSyncPayload>(runSsh, target.sshTarget, {
        op: 'resolve_and_sync', workspace_path: workspacePath, state_root: target.remoteStateRoot || '',
        prev_sig: opts?.prevSig ?? null, known_avatars: opts?.knownAvatars ?? [],
      })
    },
    stat(target: RemoteTarget, workspacePath: string): Promise<RemoteStatPayload> {
      return callRemote<RemoteStatPayload>(runSsh, target.sshTarget, {
        op: 'stat', workspace_path: workspacePath, state_root: target.remoteStateRoot || '',
      }, 10_000)
    },
    appendEvent(
      target: RemoteTarget, remoteGroupDir: string, type: string, data: Record<string, unknown>,
      opts?: { expectedRemoteGroupKey?: string; clientMessageId?: string },
    ): Promise<RemoteAppendResult> {
      return callRemote<RemoteAppendResult>(runSsh, target.sshTarget, {
        op: 'append_event', group_dir: remoteGroupDir, type, data,
        expected_group_key: opts?.expectedRemoteGroupKey, client_message_id: opts?.clientMessageId,
      })
    },
    resolveDecision(
      target: RemoteTarget, remoteGroupDir: string,
      opts: { decisionId: string; choice: string; by: string; note?: string; gateId?: string | null; expectedRemoteGroupKey?: string },
    ): Promise<RemoteResolveDecisionResult> {
      return callRemote<RemoteResolveDecisionResult>(runSsh, target.sshTarget, {
        op: 'resolve_decision', group_dir: remoteGroupDir, decision_id: opts.decisionId, choice: opts.choice,
        by: opts.by, note: opts.note || '', gate_id: opts.gateId || '', expected_group_key: opts.expectedRemoteGroupKey,
      })
    },
    disband(
      target: RemoteTarget, remoteGroupDir: string,
      opts: { expectedRemoteGroupKey?: string; clearState?: boolean; data: Record<string, unknown>; workspacePaths: string[] },
    ): Promise<RemoteDisbandResult> {
      return callRemote<RemoteDisbandResult>(runSsh, target.sshTarget, {
        op: 'disband', group_dir: remoteGroupDir, expected_group_key: opts.expectedRemoteGroupKey,
        clear_state: Boolean(opts.clearState), data: opts.data, workspace_paths: opts.workspacePaths,
      })
    },
    writePointer(
      target: RemoteTarget, workspaceRoot: string, opts: { groupId: string; title: string; remoteGroupDir: string },
    ): Promise<RemotePointerResult> {
      return callRemote<RemotePointerResult>(runSsh, target.sshTarget, {
        op: 'write_pointer', workspace_root: workspaceRoot, group_id: opts.groupId,
        title: opts.title, group_dir: opts.remoteGroupDir, host_id: target.hostId,
      })
    },
  }
}

export type RemoteBridge = ReturnType<typeof createRemoteBridge>
