/** Orchestration-first Mention Routing with consolidated Coordinator delivery and explicit receipts. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type {
  DeliveryReceipt,
  GateSyncStatus,
  GroupMember,
  GroupStateSnapshot,
} from './protocol'
import { appendEvent } from './store'

const execFileAsync = promisify(execFile)

export type CliStatus = 'ok' | 'failed' | 'unknown'

export interface CliRunResult {
  ok: boolean
  status: CliStatus
  stdout: string
  stderr: string
}

export interface RouterDeps {
  runOrcaCli: (args: string[], cwd?: string) => Promise<CliRunResult>
}

function parseJsonResult(stdout: string): { ok?: boolean } | null {
  const trimmed = stdout.trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as { ok?: boolean }) : null
  } catch {
    return null
  }
}

/**
 * Resolve the Orca CLI entry: `ORCA_CLI_COMMAND` -> `orca-dev` when ORCA_DEV_REPO_ROOT ->
 * `orca-ide` on Linux -> `orca` elsewhere. NEVER a bare `orca` on Linux.
 */
function resolveCliBinary(): string {
  const explicit = process.env.ORCA_CLI_COMMAND
  if (explicit && explicit.trim()) return explicit.trim()
  if (process.env.ORCA_DEV_REPO_ROOT) return 'orca-dev'
  if (process.platform === 'linux') return 'orca-ide'
  return 'orca'
}

/**
 * Run the Orca CLI strictly: only valid JSON with `ok === true` counts as success. Exit code 0
 * with empty or non-JSON stdout is `unknown` (never `ok:true`).
 */
export function defaultRunOrcaCli(args: string[], cwd?: string): Promise<CliRunResult> {
  const cli = resolveCliBinary()
  return execFileAsync(cli, args, { cwd, timeout: 15_000, encoding: 'utf8' })
    .then(({ stdout, stderr }) => {
      const parsed = parseJsonResult(stdout)
      if (parsed && parsed.ok === true) {
        return { ok: true, status: 'ok' as const, stdout: stdout || '', stderr: '' }
      }
      if (parsed && parsed.ok === false) {
        return { ok: false, status: 'failed' as const, stdout: stdout || '', stderr: stderr || 'cli reported ok:false' }
      }
      return { ok: false, status: 'unknown' as const, stdout: stdout || '', stderr: stderr || 'cli returned empty or non-JSON output' }
    })
    .catch((err: unknown) => {
      const e = err as { stdout?: string; stderr?: string; message?: string }
      return { ok: false, status: 'failed' as const, stdout: e.stdout || '', stderr: e.stderr || e.message || 'cli_failed' }
    })
}

export interface RouteOptions {
  groupDir: string
  state: GroupStateSnapshot
  msgId: string
  text: string
  mentions: string[]
  autoCcCoordinator?: boolean
  expectedGroupKey?: string
  /** Orca environment selector ('local' by default, or paired remote environment name/id). */
  environment?: string
  /** Optional custom event appender (used for SSH remote groups to persist receipts remotely). */
  appendReceiptEvent?: (data: Record<string, unknown>) => Promise<{ id: string; seq: number; ts: number }>
  deps: RouterDeps
}

function findCoordinator(members: readonly GroupMember[]): GroupMember | undefined {
  return members.find((m) => m.role === 'coordinator')
}

/** Normalize a member address: `run_*` -> `run:…`, `ctx_*` -> `dispatch:…`, keep explicit forms. */
function normalizeAddress(addr: string): string | null {
  const a = (addr || '').trim()
  if (!a) return null
  if (a.startsWith('run:')) return a
  if (a.startsWith('dispatch:')) return a
  if (/^run_/.test(a)) return `run:${a}`
  if (/^ctx_/.test(a)) return `dispatch:${a}`
  return null
}

async function deliverToMember(
  target: GroupMember,
  payloadText: string,
  workspaceRoot: string | null,
  deps: RouterDeps,
  environment = 'local'
): Promise<{ ok: boolean; mode: DeliveryReceipt['mode']; status: DeliveryReceipt['status']; detail: string }> {
  // Orchestration send only — never type into an agent's (possibly blocked/waiting) terminal.
  const addr = normalizeAddress(target.dispatch_id)
  if (!addr) {
    return {
      ok: false,
      mode: 'failed',
      status: 'failed',
      detail: `@${target.name} 无有效编排地址，无法直达`,
    }
  }
  const env = (environment || 'local').trim() || 'local'
  const res = await deps.runOrcaCli(
    [
      'orchestration',
      'send',
      '--environment',
      env,
      '--to',
      addr,
      '--type',
      'handoff',
      '--subject',
      `Project Group message for @${target.name}`,
      '--body',
      payloadText,
      '--json',
    ],
    env === 'local' ? workspaceRoot || undefined : undefined
  )
  if (res.ok) {
    return {
      ok: true,
      mode: 'orchestration',
      status: 'delivered',
      detail: `已通过编排队列直达 @${target.name}`,
    }
  }
  return {
    ok: false,
    mode: 'failed',
    status: 'failed',
    detail: `@${target.name} 编排队列投递失败`,
  }
}

export async function routeBossMessage(opts: RouteOptions): Promise<DeliveryReceipt[]> {
  const { groupDir, state, msgId, text, mentions, deps, expectedGroupKey, appendReceiptEvent } = opts
  const environment = (opts.environment || 'local').trim() || 'local'
  const byId = new Map(state.members.map((m) => [m.id, m]))
  const coordinator = findCoordinator(state.members)
  const isZh = state.lang !== 'en'

  // Deduplicate explicit non-boss @mention targets by member id AND normalized address.
  const mentionedTargets: GroupMember[] = []
  const seenId = new Set<string>()
  const seenAddr = new Set<string>()
  const reserveAddress = (target: GroupMember): boolean => {
    const address = normalizeAddress(target.dispatch_id)
    if (!address) return true
    if (seenAddr.has(address)) return false
    seenAddr.add(address)
    return true
  }
  for (const id of mentions) {
    const m = byId.get(id)
    if (!m || m.role === 'boss') continue
    if (seenId.has(m.id)) continue
    if (!reserveAddress(m)) continue
    seenId.add(m.id)
    mentionedTargets.push(m)
  }

  const coordinatorMentioned = coordinator != null && mentionedTargets.some((t) => t.id === coordinator.id)

  const receipts: DeliveryReceipt[] = []
  const pushReceipt = async (target: GroupMember, mode: DeliveryReceipt['mode'], status: DeliveryReceipt['status'], detail: string): Promise<void> => {
    const data = {
      msg_id: msgId,
      target_member_id: target.id,
      target_name: target.name,
      mode,
      status,
      detail,
    }
    const event = appendReceiptEvent
      ? await appendReceiptEvent(data)
      : (await appendEvent(groupDir, 'delivery.receipt', data, { expectedGroupKey })).event
    receipts.push({
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      target_member_id: target.id,
      target_name: target.name,
      mode,
      status,
      detail,
    })
  }

  if (mentionedTargets.length > 0) {
    const failed: GroupMember[] = []
    for (const target of mentionedTargets) {
      const formatted = `[项目群消息 from 老板] ${text}`
      const direct = await deliverToMember(target, formatted, state.workspace_root, deps, environment)
      if (direct.ok) {
        await pushReceipt(target, direct.mode, 'delivered', direct.detail)
      } else {
        failed.push(target)
      }
    }

    // One Coordinator delivery max: fallback for failures and/or explicit CC — but NEVER a second
    // delivery when the Coordinator was already explicitly @mentioned.
    let coordinatorNotified = false
    if (coordinator && !coordinatorMentioned && (failed.length > 0 || opts.autoCcCoordinator) && reserveAddress(coordinator)) {
      const ccText = failed.length > 0
        ? `[项目群转交 from 老板] ${failed.map((t) => `@${t.name}`).join(' ')} 不可直达，请主控跟进：${text}`
        : `[项目群抄送主控] 老板直接向 ${mentionedTargets.map((t) => `@${t.name}`).join(' ')} 发出指令：${text}`
      const cc = await deliverToMember(coordinator, ccText, state.workspace_root, deps, environment)
      coordinatorNotified = cc.ok
    }

    for (const target of failed) {
      if (coordinator && target.id === coordinator.id) {
        await pushReceipt(target, 'fallback_coordinator', 'stored_only', isZh
          ? '已写入共享事件流（主控将在下一轮读取）'
          : 'Recorded in shared event stream (Lead will read next turn)')
      } else if (coordinatorNotified) {
        await pushReceipt(target, 'fallback_coordinator', 'fallback', isZh
          ? `原目标 @${target.name} 不可直达，已转交主控 ${coordinator?.name}`
          : `@${target.name} unreachable; routed to Lead ${coordinator?.name}`)
      } else {
        await pushReceipt(target, 'fallback_coordinator', 'stored_only', isZh
          ? '已写入共享事件流（待主控同步）'
          : 'Recorded in shared event stream (Lead will read next turn)')
      }
    }
    return receipts
  }

  // No explicit @mention: default to the Coordinator, or store-only when there is none.
  if (coordinator && reserveAddress(coordinator)) {
    const formatted = `[项目群消息 from 老板] ${text}`
    const direct = await deliverToMember(coordinator, formatted, state.workspace_root, deps, environment)
    if (direct.ok) {
      await pushReceipt(coordinator, direct.mode, 'delivered', direct.detail)
    } else {
      await pushReceipt(coordinator, direct.mode, 'stored_only', isZh
        ? '已写入共享事件流（主控将在下一轮读取）'
        : 'Recorded in shared event stream (Lead will read next turn)')
    }
  }
  return receipts
}

export async function syncDecisionGate(
  gateId: string | null,
  choice: string,
  note: string | undefined,
  workspaceRoot: string | null,
  deps: Pick<RouterDeps, 'runOrcaCli'>,
  environment = 'local'
): Promise<GateSyncStatus> {
  if (!gateId) return 'none'
  const env = (environment || 'local').trim() || 'local'
  const resolution = note && note.trim() ? `${choice} (${note.trim()})` : choice
  const args = [
    'orchestration',
    'gate-resolve',
    '--environment',
    env,
    '--id',
    gateId,
    '--resolution',
    resolution,
    '--json',
  ]
  const res = await deps.runOrcaCli(args, env === 'local' ? workspaceRoot || undefined : undefined)
  if (res.status === 'ok') return 'synced'
  if (res.status === 'unknown') return 'unknown'
  return 'failed'
}
