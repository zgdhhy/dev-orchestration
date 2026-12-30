/** Out-of-tree events.jsonl reader, atomic writer, reducer, and standalone archive exporter. */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import type {
  DeliveryReceipt,
  DeliveryRisk,
  GateSyncStatus,
  GroupDecision,
  GroupMember,
  GroupMessage,
  GroupStateSnapshot,
  MemberRole,
} from './protocol'

const execFileAsync = promisify(execFile)

export const SCHEMA_VERSION = 1
export const EVENTS_FILENAME = 'events.jsonl'
export const POINTER_FILENAME = '.orca-group.json'

export interface StreamEvent {
  v: number
  seq: number
  id: string
  ts: number
  type: string
  data: Record<string, unknown>
  client_message_id?: string
}

/** Event types that are forbidden once a group has been disbanded (read-only). */
const WRITE_EVENT_TYPES = new Set(['msg.post', 'decision.open', 'decision.resolve', 'member.upsert'])
const DEFERRED_EVENT_TYPES = new Set(['decision.gate_sync', 'delivery.receipt'])

const ROLE_ALIASES: Record<string, MemberRole> = {
  boss: 'boss', user: 'boss', human: 'boss', '老板': 'boss', '用户': 'boss', '你': 'boss',
  coordinator: 'coordinator', owner: 'coordinator', lead: 'coordinator', pm: 'coordinator',
  '群主': 'coordinator', '主控': 'coordinator', '项目经理': 'coordinator',
  advisor: 'advisor', '参谋': 'advisor',
  worker: 'worker', executor: 'worker', '执行': 'worker', '执行者': 'worker',
  auditor: 'auditor', reviewer: 'auditor', '审计': 'auditor', '独立审计': 'auditor',
}

const RISK_ALIASES: Record<string, DeliveryRisk> = {
  low: 'low', '低': 'low',
  standard: 'standard', medium: 'standard', '中': 'standard',
  high: 'high', '高': 'high',
}

const MEMBER_REF_RE = /(@?)\{([A-Za-z0-9_-]+)\}/g
const CJK_RE = /[\u4e00-\u9fff]/
const SAFE_SLUG_RE = /[^A-Za-z0-9_-]+/g

// Internationalized email: local, domain and TLD all tolerate CJK (e.g. 张三@内部.公司).
const EMAIL_RE = /[^\s@，,。:：、；;！？!（）()\[\]【】《》]+@[^\s@，,。:：、；;！？!（）()\[\]【】《》]+\.[^\s@，,。:：、；;！？!（）()\[\]【】《》]+/g
const CODE_RE = /`[^`]+`/g

export function normalizeRole(raw: unknown): MemberRole {
  const key = String(raw || 'worker').trim().toLowerCase()
  return ROLE_ALIASES[key] ?? 'worker'
}

export function normalizeRisk(raw: unknown): DeliveryRisk {
  const key = String(raw || 'standard').trim().toLowerCase()
  return RISK_ALIASES[key] ?? 'standard'
}

export function defaultStateRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim()) {
    return path.resolve(customRoot.trim().replace(/^~(?=\/|$)/, os.homedir()))
  }
  const envRoot = process.env.ORCA_GROUP_STATE_ROOT
  if (envRoot && envRoot.trim()) {
    return path.resolve(envRoot.trim())
  }
  const xdg = process.env.XDG_STATE_HOME
  const base = xdg && xdg.trim() ? xdg.trim() : path.join(os.homedir(), '.local', 'state')
  return path.resolve(base, 'dev-orchestration')
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

export function canonicalWorkspaceRoot(cwd: string): string {
  const resolved = safeRealpath(path.resolve(cwd))
  try {
    const out = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: resolved,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (out) {
      const common = path.isAbsolute(out) ? path.resolve(out) : path.resolve(resolved, out)
      const dir = path.basename(common) === '.git' ? path.dirname(common) : common
      return safeRealpath(dir)
    }
  } catch {
    // Not a git repo or git unavailable; fall back to resolved cwd.
  }
  return resolved
}

const gitCommonDirCache = new Map<string, string>()

/** Async, cached variant of canonicalWorkspaceRoot so a worker never blocks the event loop on git. */
export async function canonicalWorkspaceRootAsync(cwd: string): Promise<string> {
  const resolved = safeRealpath(path.resolve(cwd))
  const cached = gitCommonDirCache.get(resolved)
  if (cached !== undefined) return cached
  let root = resolved
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--git-common-dir'], {
      cwd: resolved,
      timeout: 3000,
      encoding: 'utf8',
    })
    const common = stdout.trim()
    if (common) {
      const abs = path.isAbsolute(common) ? path.resolve(common) : path.resolve(resolved, common)
      root = safeRealpath(path.basename(abs) === '.git' ? path.dirname(abs) : abs)
    }
  } catch {
    // non-git fallback
  }
  gitCommonDirCache.set(resolved, root)
  return root
}

export function workspaceHash(workspaceRoot: string): string {
  return crypto.createHash('sha1').update(path.resolve(workspaceRoot)).digest('hex').slice(0, 12)
}

export interface ResolveGroupDirOptions {
  explicitDir?: string
  stateRoot?: string
  /** When true, never apply a global `DEV_ORCHESTRATION_GROUP_DIR` / `ORCA_GROUP_DIR` env override. */
  ignoreEnv?: boolean
}

function envGroupDir(): string | null {
  const envDir = process.env.DEV_ORCHESTRATION_GROUP_DIR || process.env.ORCA_GROUP_DIR
  if (envDir && envDir.trim()) return path.resolve(envDir.trim())
  return null
}

export function resolveGroupDir(workspacePath: string | null, opts?: ResolveGroupDirOptions): string | null {
  if (opts?.explicitDir && opts.explicitDir.trim()) {
    return path.resolve(opts.explicitDir.trim())
  }
  if (!opts?.ignoreEnv) {
    const env = envGroupDir()
    if (env) return env
  }
  if (!workspacePath) return null
  const root = canonicalWorkspaceRoot(workspacePath)
  return path.join(defaultStateRoot(opts?.stateRoot), 'groups', workspaceHash(root))
}

export async function resolveGroupDirAsync(workspacePath: string | null, opts?: ResolveGroupDirOptions): Promise<string | null> {
  if (opts?.explicitDir && opts.explicitDir.trim()) {
    return path.resolve(opts.explicitDir.trim())
  }
  if (!opts?.ignoreEnv) {
    const env = envGroupDir()
    if (env) return env
  }
  if (!workspacePath) return null
  const root = await canonicalWorkspaceRootAsync(workspacePath)
  return path.join(defaultStateRoot(opts?.stateRoot), 'groups', workspaceHash(root))
}

/** Unique group instance key, null when there is no active (or surviving disbanded) group. */
export function computeGroupKey(groupDir: string | null, groupId: string | null, initEventId: string | null): string | null {
  if (!groupDir || !groupId || !initEventId) return null
  return `${safeRealpath(groupDir)}::${groupId}::${initEventId}`
}

export function computeUnreadCount(state: GroupStateSnapshot, lastReadSeq: number): number {
  if (!state.active || lastReadSeq >= state.last_seq) return 0
  const bossId = state.members.find((m) => m.role === 'boss')?.id ?? 'boss'
  let count = 0
  for (const msg of state.messages) {
    if (msg.seq <= lastReadSeq) continue
    if (msg.type === 'message' && msg.from && msg.from !== bossId) count++
    else if (msg.type === 'decision') count++
  }
  return count
}

export function expandMemberRefs(text: string, membersById: Map<string, GroupMember>): string {
  if (!text || membersById.size === 0) return text || ''
  return text.replace(MEMBER_REF_RE, (full, at: string, mid: string) => {
    const member = membersById.get(mid)
    return member ? `${at}${member.name}` : full
  })
}

export interface RichToken {
  kind: 'text' | 'code' | 'mention'
  text: string
  memberId?: string
}

function buildCandidates(membersById: Map<string, GroupMember>): Array<{ token: string; id: string }> {
  const candidates: Array<{ token: string; id: string }> = []
  const seenToken = new Set<string>()
  for (const m of membersById.values()) {
    for (const tok of [m.name, m.id]) {
      if (!tok) continue
      if (!seenToken.has(tok)) {
        seenToken.add(tok)
        candidates.push({ token: tok, id: m.id })
      }
    }
  }
  candidates.sort((a, b) => b.token.length - a.token.length)
  return candidates
}

/**
 * Unified @mention tokenizer. Resolves explicit `@{id}` directly by id FIRST (so two members
 * sharing a nickname are never confused), masks internationalized emails AND inline code before
 * matching `@nickname`/`@id`, and preserves email text verbatim in the output tokens.
 */
export function tokenizeMentions(text: string, membersById: Map<string, GroupMember>): RichToken[] {
  if (!text) return []
  const candidates = buildCandidates(membersById)

  // Special spans, matched left-to-right: inline code, email, explicit @{id}, bare {id}.
  const combined = /`[^`]+`|[^\s@，,。:：、；;！？!（）()\[\]【】《》]+@[^\s@，,。:：、；;！？!（）()\[\]【】《》]+\.[^\s@，,。:：、；;！？!（）()\[\]【】《》]+|@\{[A-Za-z0-9_-]+\}|\{[A-Za-z0-9_-]+\}/g

  const tokens: RichToken[] = []
  const flushPlain = (seg: string): void => {
    let i = 0
    let plainStart = 0
    while (i < seg.length) {
      if (seg[i] === '@') {
        if (i > 0 && /[A-Za-z0-9._%+-]/.test(seg[i - 1])) {
          i++
          continue
        }
        const rest = seg.slice(i + 1)
        let matched: { token: string; id: string } | null = null
        for (const c of candidates) {
          if (!rest.startsWith(c.token)) continue
          const isAscii = /^[\x00-\x7f]+$/.test(c.token)
          if (isAscii && rest.length > c.token.length && /[A-Za-z0-9_-]/.test(rest[c.token.length])) continue
          matched = c
          break
        }
        if (matched) {
          if (plainStart < i) tokens.push({ kind: 'text', text: seg.slice(plainStart, i) })
          tokens.push({ kind: 'mention', text: matched.token, memberId: matched.id })
          i += 1 + matched.token.length
          plainStart = i
          continue
        }
      }
      i++
    }
    if (plainStart < seg.length) tokens.push({ kind: 'text', text: seg.slice(plainStart) })
  }

  let last = 0
  let m: RegExpExecArray | null
  combined.lastIndex = 0
  while ((m = combined.exec(text))) {
    if (m.index > last) flushPlain(text.slice(last, m.index))
    const span = m[0]
    if (span[0] === '`') {
      tokens.push({ kind: 'code', text: span.slice(1, -1) })
    } else if (span[0] === '@') {
      const id = span.slice(2, -1)
      const member = membersById.get(id)
      tokens.push(member ? { kind: 'mention', text: member.name || id, memberId: id } : { kind: 'text', text: span })
    } else if (span[0] === '{') {
      const id = span.slice(1, -1)
      const member = membersById.get(id)
      tokens.push({ kind: 'text', text: member ? member.name : span })
    } else {
      tokens.push({ kind: 'text', text: span })
    }
    last = m.index + span.length
  }
  if (last < text.length) flushPlain(text.slice(last))
  return tokens
}

export function extractMentions(text: string, members: readonly GroupMember[]): string[] {
  if (!text || members.length === 0) return []
  const byId = new Map(members.map((m) => [m.id, m]))
  const found: string[] = []
  const seen = new Set<string>()
  for (const tok of tokenizeMentions(text, byId)) {
    if (tok.kind === 'mention' && tok.memberId && !seen.has(tok.memberId)) {
      seen.add(tok.memberId)
      found.push(tok.memberId)
    }
  }
  return found
}

export function readEvents(groupDir: string, since = 0): StreamEvent[] {
  const filePath = path.join(groupDir, EVENTS_FILENAME)
  let raw: string
  try {
    if (!fs.lstatSync(groupDir).isDirectory()) return []
    const stat = fs.lstatSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink()) return []
    raw = fs.readFileSync(filePath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const events: StreamEvent[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as StreamEvent
      if (parsed && typeof parsed === 'object' && Number(parsed.seq || 0) > since) {
        events.push(parsed)
      }
    } catch {
      // Ignore partial trailing line while another writer is mid-flush.
    }
  }
  return events
}

interface StreamScan {
  lastSeq: number
  tailTruncated: boolean
  missingLf: boolean
  clientIds: Map<string, StreamEvent>
  groupId: string | null
  initEventId: string | null
  disbanded: boolean
}

function scanStream(filePath: string): StreamScan {
  const clientIds = new Map<string, StreamEvent>()
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false })
  if (!stat) {
    return { lastSeq: 0, tailTruncated: false, missingLf: false, clientIds, groupId: null, initEventId: null, disbanded: false }
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Refusing to use a symlink or non-regular event stream at ${filePath}`)
  const raw = fs.readFileSync(filePath, 'utf8')
  const lines = raw.trimEnd().split('\n')
  let lastSeq = 0
  const missingLf = raw.length > 0 && !raw.endsWith('\n')
  let groupId: string | null = null
  let initEventId: string | null = null
  let disbanded = false
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as StreamEvent
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.seq === 'number' && parsed.seq > lastSeq) lastSeq = parsed.seq
        if (typeof parsed.client_message_id === 'string') clientIds.set(parsed.client_message_id, parsed)
        if (parsed.type === 'group.init') {
          groupId = parsed.data && typeof parsed.data.group_id === 'string' ? parsed.data.group_id : null
          initEventId = typeof parsed.id === 'string' ? parsed.id : null
          disbanded = false
          clientIds.clear()
        } else if (parsed.type === 'group.disband') {
          disbanded = true
        }
      }
    } catch {
      if (i === lines.length - 1) {
        return { lastSeq, tailTruncated: true, missingLf: false, clientIds, groupId, initEventId, disbanded }
      }
    }
  }
  return { lastSeq, tailTruncated: false, missingLf, clientIds, groupId, initEventId, disbanded }
}

// ---- Cross-process locking ----

const FLOCK_BIN = '/usr/bin/flock'
const LOCK_TIMEOUT_MS = 3000

function hasFlock(): boolean {
  return process.platform !== 'win32' && fs.existsSync(FLOCK_BIN)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withFlock<T>(groupDir: string, fn: () => T | Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(FLOCK_BIN, ['--exclusive', '--wait', '3', groupDir, '-c', 'cat'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (err) {
      reject(err)
      return
    }
    let acquired = false
    let stderr = ''
    child.stderr.on('data', (d) => {
      stderr += String(d)
    })
    child.once('error', (err) => {
      if (!acquired) reject(err)
    })
    child.once('exit', (code) => {
      if (!acquired) {
        reject(new Error(`Could not acquire group lock (flock exit ${code}): ${stderr.trim() || 'timeout'}`))
      }
    })
    const chunks: Buffer[] = []
    child.stdout.on('data', (d: Buffer) => {
      chunks.push(d)
      if (!acquired && Buffer.concat(chunks).length >= 1) {
        acquired = true
        runCriticalSection()
      }
    })
    const runCriticalSection = async (): Promise<void> => {
      try {
        const result = await fn()
        resolve(result)
      } catch (err) {
        reject(err)
      } finally {
        try {
          child.stdin.end()
        } catch {
          // ignore
        }
      }
    }
    child.stdin.write(Buffer.from([0]))
  })
}

async function withLockfile<T>(groupDir: string, fn: () => T | Promise<T>): Promise<T> {
  const digest = crypto.createHash('sha1').update(path.resolve(groupDir)).digest('hex').slice(0, 16)
  const lockPath = path.join(os.tmpdir(), `dev-orchestration-group-${digest}.lock`)
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    let fd: number | null = null
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') throw err
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring group lock ${lockPath} (fail-closed)`)
      }
      await sleep(10)
      continue
    }
    try {
      return await fn()
    } finally {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(lockPath)
      } catch {
        // ignore
      }
    }
  }
}

async function withGroupLock<T>(groupDir: string, fn: () => T | Promise<T>, create = false): Promise<T> {
  assertNotSymlink(groupDir)
  if (create) fs.mkdirSync(groupDir, { recursive: true, mode: 0o700 })
  if (!fs.existsSync(groupDir)) throw new GroupClosedError('Group directory was removed; refresh and retry.')
  if (hasFlock()) return withFlock(groupDir, fn)
  return withLockfile(groupDir, fn)
}

export interface AppendResult {
  event: StreamEvent
  idempotent: boolean
}

function conflictError(message: string): Error {
  const err = new Error(message) as Error & { code?: string }
  err.code = 'conflict'
  return err
}

export class GroupClosedError extends Error {
  readonly code = 'conflict'
}

function verifyGroupKey(groupDir: string, scan: StreamScan, expectedGroupKey?: string): string | null {
  const key = computeGroupKey(groupDir, scan.groupId, scan.initEventId)
  if (expectedGroupKey !== undefined && key !== expectedGroupKey) {
    throw conflictError('Group identity changed inside the lock; refresh and retry.')
  }
  return key
}

interface AppendOptions {
  id?: string
  ts?: number
  clientMessageId?: string
  expectedGroupKey?: string
}

/** Core append that assumes the caller already holds the group lock. */
function appendEventLocked(groupDir: string, type: string, data: Record<string, unknown>, opts?: AppendOptions): AppendResult {
  const filePath = path.join(groupDir, EVENTS_FILENAME)
  const scan = scanStream(filePath)
  if (scan.tailTruncated) {
    throw new Error(`events.jsonl ends with an invalid or truncated JSON line; refusing to append (${filePath})`)
  }

  if (DEFERRED_EVENT_TYPES.has(type) && (!scan.groupId || !scan.initEventId)) {
    throw new GroupClosedError(`Refusing to append '${type}': the group is missing`)
  }
  const currentKey = verifyGroupKey(groupDir, scan, opts?.expectedGroupKey)

  if ((WRITE_EVENT_TYPES.has(type) || DEFERRED_EVENT_TYPES.has(type)) && (!currentKey || scan.disbanded)) {
    throw new GroupClosedError(`Group is ${scan.disbanded ? 'disbanded' : 'missing'}; refusing to append '${type}' (read-only)`)
  }
  if (opts?.clientMessageId) {
    const existing = scan.clientIds.get(opts.clientMessageId)
    if (existing) return { event: existing, idempotent: true }
  }

  const evt: StreamEvent = {
    v: SCHEMA_VERSION,
    seq: scan.lastSeq + 1,
    id: opts?.id || `evt_${crypto.randomBytes(6).toString('hex')}`,
    ts: opts?.ts ?? Date.now(),
    type,
    data,
  }
  if (opts?.clientMessageId) evt.client_message_id = opts.clientMessageId

  // Protect the missing trailing LF: prepend `\n` when the last line is complete JSON without one.
  let line = `${JSON.stringify(evt)}\n`
  if (scan.missingLf) line = `\n${line}`

  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0)
  const fd = fs.openSync(filePath, type === 'group.init' ? flags | fs.constants.O_CREAT : flags, 0o600)
  try {
    fs.writeSync(fd, line, undefined, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  return { event: evt, idempotent: false }
}

export async function appendEvent(
  groupDir: string,
  type: string,
  data: Record<string, unknown>,
  opts?: AppendOptions
): Promise<AppendResult> {
  return withGroupLock(groupDir, () => appendEventLocked(groupDir, type, data, opts), type === 'group.init')
}

export interface DecisionResolveResult {
  idempotent: boolean
  event: StreamEvent | null
  choice: string
  note: string | null
}

/** Atomically validate + resolve a decision inside the group lock (idempotent race-safe). */
export async function appendDecisionResolve(
  groupDir: string,
  decisionId: string,
  choice: string,
  by: string,
  note: string | undefined,
  gateId: string | null,
  expectedGroupKey?: string
): Promise<DecisionResolveResult> {
  return withGroupLock(groupDir, () => {
    const state = reduceEvents(readEvents(groupDir), groupDir)
    if (expectedGroupKey !== undefined && state.groupKey !== expectedGroupKey) {
      throw conflictError('Group identity changed inside the lock; refresh and retry.')
    }
    if (!state.active || state.disbanded) throw new GroupClosedError('Group is disbanded or missing (read-only)')
    const dec = state.decisions.find((d) => d.decision_id === decisionId)
    if (!dec) throw new Error(`Unknown decision '${decisionId}'.`)
    if (dec.status === 'resolved') {
      return { idempotent: true, event: null, choice: dec.choice ?? '', note: dec.note }
    }
    if (dec.options.length > 0 && !dec.options.includes(choice)) {
      throw new Error(`Choice '${choice}' is not one of the decision options.`)
    }
    const { event } = appendEventLocked(groupDir, 'decision.resolve', {
      decision_id: decisionId,
      choice,
      by,
      note: note || '',
      gate_id: gateId || '',
    })
    return { idempotent: false, event, choice, note: note || '' }
  })
}

function loadAvatarDataUri(groupDir: string | null, avatarFile: string): string | undefined {
  if (!groupDir || !avatarFile) return undefined
  const avatarsDir = path.join(groupDir, 'avatars')
  const file = path.join(avatarsDir, path.basename(avatarFile))
  const maxBytes = 256 * 1024
  try {
    if (!fs.lstatSync(avatarsDir).isDirectory()) return undefined
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return undefined
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0))
    try {
      const opened = fs.fstatSync(fd)
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) return undefined
      const buf = Buffer.allocUnsafe(maxBytes + 1)
      const bytes = fs.readSync(fd, buf, 0, buf.length, 0)
      if (bytes <= maxBytes) return `data:image/svg+xml;base64,${buf.subarray(0, bytes).toString('base64')}`
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return undefined
  }
}

export function emptyState(groupDir: string | null = null): GroupStateSnapshot {
  return {
    schema_version: SCHEMA_VERSION,
    group_dir: groupDir,
    groupKey: null,
    viewRevision: 0,
    lastReadSeq: 0,
    hasMoreMessages: false,
    earliestLoadedSeq: null,
    active: false,
    disbanded: false,
    group_id: null,
    title: '',
    announcement_title: '',
    goal: '',
    acceptance: '',
    risk: 'standard',
    lang: 'zh',
    workspace_root: null,
    created_at: null,
    disbanded_at: null,
    last_seq: 0,
    members: [],
    messages: [],
    decisions: [],
    receipts: {},
    dispatches: [],
    worktrees: [],
    presence: {},
    unreadCount: 0,
  }
}

export function reduceEvents(events: readonly StreamEvent[], groupDir: string | null = null): GroupStateSnapshot {
  const state = emptyState(groupDir)
  const membersMap = new Map<string, GroupMember>()
  const memberOrder: string[] = []
  const decisionsMap = new Map<string, GroupDecision>()
  const decisionOrder: string[] = []
  const dispatchesSet = new Set<string>()
  const worktreesSet = new Set<string>()
  let initEventId: string | null = null

  for (const evt of events) {
    const seq = Number(evt.seq || 0)
    if (seq > state.last_seq) state.last_seq = seq
    const data = evt.data && typeof evt.data === 'object' ? evt.data : {}
    const ts = Number(evt.ts || 0)

    if (evt.type === 'group.init') {
      initEventId = evt.id || null
      state.active = true
      state.disbanded = false
      state.disbanded_at = null
      state.group_id = typeof data.group_id === 'string' && data.group_id ? data.group_id : null
      state.title = String(data.title || '')
      state.announcement_title = String(data.announcement_title || '')
      state.goal = String(data.goal || '')
      state.acceptance = String(data.acceptance || '')
      state.risk = normalizeRisk(data.risk)
      const explicitLang = String(data.lang || '').toLowerCase()
      state.lang = explicitLang === 'en' ? 'en' : explicitLang === 'zh' ? 'zh' : CJK_RE.test(`${state.title} ${state.goal}`) ? 'zh' : 'en'
      state.workspace_root = typeof data.workspace_root === 'string' && data.workspace_root ? data.workspace_root : null
      state.created_at = ts
      membersMap.clear()
      memberOrder.length = 0
      decisionsMap.clear()
      decisionOrder.length = 0
      dispatchesSet.clear()
      worktreesSet.clear()
      state.messages = []
      state.receipts = {}
    } else if (evt.type === 'member.upsert') {
      const id = String(data.id || '').trim()
      if (!id) continue
      let m = membersMap.get(id)
      if (!m) {
        m = {
          id,
          role: normalizeRole(data.role),
          name: String(data.name || id).trim(),
          agent: String(data.agent || '').trim(),
          model: String(data.model || '').trim(),
          effort: String(data.effort || '').trim(),
          worktree: String(data.worktree || '').trim(),
          dispatch_id: String(data.dispatch_id || '').trim(),
          session_id: String(data.session_id || '').trim(),
          terminal_id: String(data.terminal_id || '').trim(),
          status: String(data.status || '').trim(),
          tag: String(data.tag || '').trim(),
          avatar: String(data.avatar || '').trim(),
        }
        membersMap.set(id, m)
        memberOrder.push(id)
      } else {
        if (data.role) m.role = normalizeRole(data.role)
        const fields = ['name', 'agent', 'model', 'effort', 'worktree', 'dispatch_id', 'session_id', 'terminal_id', 'status', 'tag', 'avatar'] as const
        for (const f of fields) {
          if (f in data && data[f] !== null && data[f] !== undefined) {
            m[f] = String(data[f]).trim()
          }
        }
      }
      if (m.dispatch_id) dispatchesSet.add(m.dispatch_id)
      if (m.worktree && !['main', 'current', '.'].includes(m.worktree)) worktreesSet.add(m.worktree)
    } else if (evt.type === 'system.notice') {
      state.messages.push({
        id: evt.id,
        seq,
        ts,
        type: 'system',
        text: String(data.text || ''),
      })
    } else if (evt.type === 'msg.post') {
      const msg: GroupMessage = {
        id: evt.id,
        seq,
        ts,
        type: 'message',
        from: String(data.from || ''),
        text: String(data.text || ''),
        mentions: Array.isArray(data.mentions) ? data.mentions.map(String) : [],
        directive: Boolean(data.directive),
      }
      if (data.rationale) msg.rationale = data.rationale as GroupMessage['rationale']
      if (data.evidence) msg.evidence = data.evidence as GroupMessage['evidence']
      if (data.card) msg.card = data.card as GroupMessage['card']
      if (data.meta) msg.meta = String(data.meta)
      if (data.reply_to) msg.reply_to = String(data.reply_to)
      state.messages.push(msg)
    } else if (evt.type === 'decision.open') {
      const did = String(data.decision_id || evt.id)
      const options = Array.isArray(data.options) ? data.options.map(String).filter(Boolean) : []
      const dec: GroupDecision = {
        decision_id: did,
        id: evt.id,
        seq,
        ts,
        from: String(data.from || 'owner'),
        title: String(data.title || ''),
        text: String(data.text || ''),
        options,
        gate_id: data.gate_id ? String(data.gate_id) : null,
        status: 'open',
        choice: null,
        resolved_by: null,
        resolved_at: null,
        note: null,
        gate_sync_status: 'none',
      }
      if (!decisionsMap.has(did)) decisionOrder.push(did)
      decisionsMap.set(did, dec)
      state.messages.push({
        id: evt.id,
        seq,
        ts,
        type: 'decision',
        decision_id: did,
        from: dec.from,
        title: dec.title,
        text: dec.text,
        options: dec.options,
        gate_id: dec.gate_id,
      })
    } else if (evt.type === 'decision.resolve') {
      const did = String(data.decision_id || '')
      const dec = decisionsMap.get(did)
      if (dec && dec.status === 'open') {
        dec.status = 'resolved'
        dec.choice = String(data.choice || '')
        dec.resolved_by = String(data.by || 'boss')
        dec.resolved_at = ts
        dec.note = data.note ? String(data.note) : null
      }
    } else if (evt.type === 'decision.gate_sync') {
      const did = String(data.decision_id || '')
      const dec = decisionsMap.get(did)
      if (dec) {
        const status = String(data.status || 'none') as GateSyncStatus
        dec.gate_sync_status = status === 'synced' || status === 'failed' || status === 'unknown' ? status : 'none'
      }
    } else if (evt.type === 'delivery.receipt') {
      const mid = String(data.msg_id || '')
      if (mid) {
        const list = state.receipts[mid] ?? []
        list.push({
          id: evt.id,
          seq,
          ts,
          target_member_id: String(data.target_member_id || ''),
          target_name: String(data.target_name || ''),
          mode: (data.mode as DeliveryReceipt['mode']) || 'fallback_coordinator',
          status: (data.status as DeliveryReceipt['status']) || 'delivered',
          detail: String(data.detail || ''),
        })
        state.receipts[mid] = list
      }
    } else if (evt.type === 'group.disband') {
      state.active = false
      state.disbanded = true
      state.disbanded_at = ts
      state.messages.push({
        id: evt.id,
        seq,
        ts,
        type: 'system',
        text: String(data.reason || (state.lang === 'zh' ? '群聊已解散' : 'Project group disbanded')),
      })
    }
  }

  state.members = memberOrder.map((id) => {
    const m = membersMap.get(id)!
    const uri = loadAvatarDataUri(groupDir, m.avatar)
    return uri ? { ...m, avatarDataUri: uri } : { ...m }
  })
  state.decisions = decisionOrder.map((id) => decisionsMap.get(id)!)
  state.dispatches = Array.from(dispatchesSet).sort()
  state.worktrees = Array.from(worktreesSet).sort()
  state.groupKey = computeGroupKey(groupDir, state.group_id, initEventId)
  state.viewRevision = state.last_seq
  state.lastReadSeq = 0
  return state
}

export function loadState(groupDir: string | null): GroupStateSnapshot {
  if (!groupDir) return emptyState(null)
  return reduceEvents(readEvents(groupDir), groupDir)
}

function gitInfoExcludePath(workspaceRoot: string): string | null {
  const root = path.resolve(workspaceRoot)
  const gitPath = path.join(root, '.git')
  try {
    if (!fs.existsSync(gitPath)) return null
    const stat = fs.statSync(gitPath)
    if (stat.isDirectory()) return path.join(gitPath, 'info', 'exclude')
    if (stat.isFile()) {
      const content = fs.readFileSync(gitPath, 'utf8')
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(content)
      if (m) {
        const gitDir = path.isAbsolute(m[1]) ? m[1] : path.resolve(root, m[1])
        return path.join(gitDir, 'info', 'exclude')
      }
    }
  } catch {
    // fall through
  }
  try {
    const out = execFileSync('git', ['rev-parse', '--git-path', 'info', 'exclude'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (out) return path.isAbsolute(out) ? out : path.resolve(root, out)
  } catch {
    // ignore
  }
  return null
}

/** Refuse to write through a symlink so we never overwrite a symlink's target. */
function assertNotSymlink(filePath: string): void {
  try {
    const st = fs.lstatSync(filePath)
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to write through a symlink at ${filePath}`)
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
}

export function writeWorkspacePointer(workspaceRoot: string, groupDir: string, groupId: string, title: string): string {
  const root = path.resolve(workspaceRoot)
  const pointerPath = path.join(root, POINTER_FILENAME)
  assertNotSymlink(pointerPath)
  const existing = fs.lstatSync(pointerPath, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) throw new Error(`Refusing to write a non-regular workspace pointer at ${pointerPath}`)
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    groupId,
    title,
    groupDir: path.resolve(groupDir),
    readOnlyPointer: true,
  }
  const content = `${JSON.stringify(payload, null, 2)}\n`
  if (existing) {
    try {
      if (fs.readFileSync(pointerPath, 'utf8') === content) return pointerPath
    } catch {
      // rewrite below
    }
  }
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0)
  const fd = fs.openSync(pointerPath, flags, 0o600)
  try {
    fs.writeFileSync(fd, content, 'utf8')
  } finally {
    fs.closeSync(fd)
  }

  const excludePath = gitInfoExcludePath(root)
  if (excludePath) {
    fs.mkdirSync(path.dirname(excludePath), { recursive: true })
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : ''
    if (!existing.split(/\r?\n/).includes(POINTER_FILENAME)) {
      const sep = !existing || existing.endsWith('\n') ? '' : '\n'
      fs.writeFileSync(excludePath, `${existing}${sep}${POINTER_FILENAME}\n`, 'utf8')
    }
  }
  return pointerPath
}

interface WorkspacePointer {
  groupDir: string
  groupId: string
}

/** The caller must supply a workspace path verified through the local Orca host. */
export function readWorkspacePointer(workspacePath: string): WorkspacePointer | null {
  const pointerPath = path.join(workspacePath, POINTER_FILENAME)
  const stat = fs.lstatSync(pointerPath, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Refusing to use a symlink or non-regular workspace pointer at ${pointerPath}`)
  }
  const fd = fs.openSync(pointerPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > 64 * 1024) {
      throw new Error('Invalid workspace pointer file')
    }
    const pointer = JSON.parse(fs.readFileSync(fd, 'utf8')) as Partial<WorkspacePointer> | null
    if (!pointer || typeof pointer.groupDir !== 'string' || !path.isAbsolute(pointer.groupDir) || typeof pointer.groupId !== 'string' || !pointer.groupId) {
      throw new Error('Invalid workspace pointer contents')
    }
    return { groupDir: path.resolve(pointer.groupDir), groupId: pointer.groupId }
  } finally {
    fs.closeSync(fd)
  }
}

function removeWorkspacePointer(workspacePath: string, groupDir: string, groupId: string): void {
  try {
    const pointer = readWorkspacePointer(workspacePath)
    if (pointer?.groupId === groupId && pointer.groupDir === path.resolve(groupDir)) {
      fs.unlinkSync(path.join(workspacePath, POINTER_FILENAME))
    }
  } catch {
    // A missing, unreadable, or unsafe pointer is left in place.
  }
}

function groupStateFilesToClear(groupDir: string, groupId: string): string[] {
  assertNotSymlink(groupDir)
  // Preflight directory delete permissions before writing group.disband or unlinking any file.
  fs.accessSync(groupDir, fs.constants.W_OK | fs.constants.X_OK)
  const eventsPath = path.join(groupDir, EVENTS_FILENAME)
  assertNotSymlink(eventsPath)
  const files = [eventsPath]
  const slug = groupId.trim().toLowerCase().replace(SAFE_SLUG_RE, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'group'
  const prefix = `gc-${slug}-`
  const avatarsDir = path.join(groupDir, 'avatars')
  assertNotSymlink(avatarsDir)
  if (fs.lstatSync(avatarsDir, { throwIfNoEntry: false })?.isDirectory()) {
    const avatarFiles: string[] = []
    for (const name of fs.readdirSync(avatarsDir)) {
      if (!name.startsWith(prefix) || !name.endsWith('.svg')) continue
      const file = path.join(avatarsDir, name)
      assertNotSymlink(file)
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) avatarFiles.push(file)
    }
    if (avatarFiles.length) {
      fs.accessSync(avatarsDir, fs.constants.W_OK | fs.constants.X_OK)
      files.push(...avatarFiles)
    }
  }
  return files
}

interface DisbandOptions {
  data: Record<string, unknown>
  verifiedWorkspacePaths: string[]
}

async function closeGroup(
  groupDir: string,
  expectedGroupKey: string,
  clearGroupId: string | null,
  disband?: DisbandOptions,
): Promise<boolean> {
  return withGroupLock(groupDir, () => {
    const scan = scanStream(path.join(groupDir, EVENTS_FILENAME))
    verifyGroupKey(groupDir, scan, expectedGroupKey)
    const groupId = scan.groupId!
    if (clearGroupId !== null && clearGroupId !== groupId) throw conflictError('Group identity changed before clear.')
    const files = clearGroupId === null ? [] : groupStateFilesToClear(groupDir, groupId)
    if (disband && !scan.disbanded) appendEventLocked(groupDir, 'group.disband', disband.data, { expectedGroupKey })
    if (files.length) {
      // Keep the stream until related avatar removals succeed.
      for (const file of files.slice(1)) fs.unlinkSync(file)
      fs.unlinkSync(files[0])
    }
    for (const workspacePath of disband?.verifiedWorkspacePaths ?? []) removeWorkspacePointer(workspacePath, groupDir, groupId)
    return files.length > 0
  })
}

export async function disbandGroup(groupDir: string, expectedGroupKey: string, options: DisbandOptions): Promise<void> {
  await closeGroup(groupDir, expectedGroupKey, null, options)
}

/** Verify the captured instance and preflight every file under the exclusive group lock. */
export async function clearGroupState(
  groupDir: string,
  groupId: string,
  expectedGroupKey?: string,
  disband?: DisbandOptions,
): Promise<boolean> {
  const key = expectedGroupKey ?? loadState(groupDir).groupKey
  if (!key) return false
  return closeGroup(groupDir, key, groupId, disband)
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function mdCode(s: string): string {
  if (!s.includes('`')) return `\`${s}\``
  if (!s.includes('``')) return `\`\`${s}\`\``
  return `\`\`\`\n${s}\n\`\`\``
}

function richHtml(text: string, membersById: Map<string, GroupMember>): string {
  return tokenizeMentions(text, membersById)
    .map((tok) => {
      if (tok.kind === 'code') return `<code>${escapeHtml(tok.text)}</code>`
      if (tok.kind === 'mention') return `<span class="mention">@${escapeHtml(tok.text)}</span>`
      return escapeHtml(tok.text)
    })
    .join('')
    .replace(/\n/g, '<br>')
}

function richMarkdown(text: string, membersById: Map<string, GroupMember>): string {
  return tokenizeMentions(text, membersById)
    .map((tok) => {
      if (tok.kind === 'code') return mdCode(tok.text)
      if (tok.kind === 'mention') return `@${tok.text}`
      return tok.text
    })
    .join('')
}

function normalizeRationale(raw: GroupMessage['rationale'], lang: 'zh' | 'en'): { summary: string; items: string[] } | null {
  if (!raw) return null
  const defaultSummary = lang === 'zh' ? '选模与决策依据' : 'Decision rationale'
  if (typeof raw === 'string') {
    const text = raw.trim()
    return text ? { summary: defaultSummary, items: [text] } : null
  }
  if (Array.isArray(raw)) {
    const items = raw.map((x) => String(x).trim()).filter(Boolean)
    return items.length ? { summary: defaultSummary, items } : null
  }
  if (typeof raw === 'object') {
    const summary = String(raw.summary || defaultSummary).trim()
    const items = (raw.items || []).map((x) => String(x).trim()).filter(Boolean)
    return items.length ? { summary, items } : null
  }
  return null
}

const ROLE_LABELS: Record<'zh' | 'en', Record<MemberRole, string>> = {
  zh: { boss: '老板', coordinator: '主控', advisor: '参谋', worker: '执行', auditor: '审计' },
  en: { boss: 'Boss', coordinator: 'Lead', advisor: 'Advisor', worker: 'Worker', auditor: 'Auditor' },
}

function replyLabel(isZh: boolean): string {
  return isZh ? '回复' : 'Reply'
}

export function exportMarkdown(state: GroupStateSnapshot): string {
  const isZh = state.lang !== 'en'
  const lang = isZh ? 'zh' : 'en'
  const colon = isZh ? '：' : ': '
  const byId = new Map(state.members.map((m) => [m.id, m]))
  const decById = new Map(state.decisions.map((d) => [d.decision_id, d]))
  const riskLabel = isZh
    ? { low: '低', standard: '中', high: '高' }[state.risk]
    : { low: 'Low', standard: 'Standard', high: 'High' }[state.risk]

  const title = state.announcement_title || state.title || '项目群'
  const lines: string[] = [
    isZh
      ? `> **📌 群公告 · ${title}**（风险：${riskLabel}）`
      : `> **📌 Pinned · ${title}** (Risk: ${riskLabel})`,
  ]
  const bits: string[] = []
  if (state.goal) bits.push(`**${isZh ? '目标' : 'Goal'}**${colon}${state.goal}`)
  if (state.acceptance) bits.push(`**${isZh ? '验收' : 'Acceptance'}**${colon}${state.acceptance}`)
  if (bits.length) lines.push(`> ${bits.join(isZh ? ' ｜ ' : ' | ')}`)
  lines.push('')

  for (const msg of state.messages) {
    if (msg.type === 'system') {
      lines.push(`*— ${richMarkdown(msg.text, byId)} —*`)
      continue
    }
    const sender = byId.get(msg.from || '') || { id: msg.from || '?', role: 'worker' as MemberRole, name: msg.from || '?', agent: '', model: '', effort: '', worktree: '', tag: '' }
    const roleLbl = ROLE_LABELS[lang][sender.role]
    const head = sender.role === 'boss'
      ? (sender.name === roleLbl ? roleLbl : `${roleLbl} · ${sender.name}`)
      : sender.role === 'coordinator'
        ? `${roleLbl} · ${sender.name}`
        : `\`[${roleLbl}]\` ${sender.name}`

    const metaBits = sender.role === 'boss'
      ? [msg.meta].filter(Boolean)
      : [sender.agent, [sender.model, sender.effort].filter(Boolean).join('/'), sender.worktree, sender.tag, msg.meta].filter(Boolean)
    const metaStr = metaBits.length ? (isZh ? `（${metaBits.join(' · ')}）` : ` (${metaBits.join(' · ')})`) : ''

    let body = richMarkdown(msg.text, byId)
    if (msg.type === 'decision') {
      const dec = decById.get(msg.decision_id || '')
      lines.push(`- **${head}**${metaStr}${colon}**[${msg.title || (isZh ? '待拍板' : 'Decision')}]** ${body}`)
      for (const [idx, opt] of (dec?.options || msg.options || []).entries()) {
        lines.push(`  ${idx + 1}. ${opt}${opt === dec?.choice ? ' ✓' : ''}`)
      }
      if (dec?.status === 'resolved') {
        lines.push(`  - **${isZh ? '已拍板' : 'Resolved'}**: ${dec.choice}${dec.note ? ` · ${dec.note}` : ''}`)
      }
      if (msg.reply_to) {
        lines.push(`  - ↩ ${replyLabel(isZh)} \`${msg.reply_to}\``)
      }
      // Decision receipts must be rendered (do NOT `continue` before them).
      const decReceipts = state.receipts[msg.id] || []
      for (const r of decReceipts) {
        lines.push(`  - _${r.detail || r.status}_`)
      }
      continue
    }

    lines.push(`- **${head}**${metaStr}${colon}${body}`)
    if (msg.reply_to) {
      lines.push(`  - ↩ ${replyLabel(isZh)} \`${msg.reply_to}\``)
    }
    const rationale = normalizeRationale(msg.rationale, lang)
    if (rationale) {
      lines.push(`  - **${rationale.summary}**: ${rationale.items.map((it) => richMarkdown(it, byId)).join('; ')}`)
    }
    if (msg.evidence) {
      const list = Array.isArray(msg.evidence) ? msg.evidence : [msg.evidence]
      for (const item of list) lines.push(`  - \`${item}\``)
    }
    if (msg.card && typeof msg.card === 'object' && msg.card.items?.length) {
      const citems = msg.card.items.map((x) => richMarkdown(String(x), byId))
      if (msg.card.title) {
        lines.push(`  - **${msg.card.title}**: ${citems.join('; ')}`)
      } else {
        for (const x of citems) lines.push(`  - ${x}`)
      }
    }
    const receipts = state.receipts[msg.id] || []
    for (const r of receipts) {
      lines.push(`  - _${r.detail || r.status}_`)
    }
  }

  const statuses = state.members.filter((m) => m.role !== 'boss' && m.status).map((m) => `${m.name}(${m.status})`)
  if (statuses.length) lines.push('', `> **${isZh ? '状态' : 'Status'}**${colon}${statuses.join(' · ')}`)
  return `${lines.join('\n').trimEnd()}\n`
}

function avatarSymbolId(memberId: string): string {
  return `av-${memberId.replace(/[^A-Za-z0-9_-]/g, '_')}`
}

function svgInnerFromDataUri(uri: string): { inner: string; viewBox: string | null } | null {
  if (!uri || !uri.startsWith('data:image/svg+xml;base64,')) return null
  try {
    const raw = Buffer.from(uri.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8')
    const m = /<svg[^>]*>([\s\S]*)<\/svg>/i.exec(raw)
    if (!m) return null
    const vb = /<svg[^>]*viewBox="([^"]+)"/i.exec(raw)
    return { inner: m[1], viewBox: vb ? vb[1] : null }
  } catch {
    return null
  }
}

export function exportStandaloneHtml(state: GroupStateSnapshot): string {
  const isZh = state.lang !== 'en'
  const lang = isZh ? 'zh' : 'en'
  const byId = new Map(state.members.map((m) => [m.id, m]))
  const decById = new Map(state.decisions.map((d) => [d.decision_id, d]))
  const roleCss: Record<MemberRole, string> = {
    boss: 'r-boss', coordinator: 'r-owner', advisor: 'r-advisor', worker: 'r-worker', auditor: 'r-auditor',
  }
  const riskInfo = isZh
    ? { low: ['低', 'risk-low'], standard: ['中', 'risk-standard'], high: ['高', 'risk-high'] }[state.risk]
    : { low: ['Low', 'risk-low'], standard: ['Standard', 'risk-standard'], high: ['High', 'risk-high'] }[state.risk]

  const symbols: string[] = []
  const avatarUse = new Map<string, string | null>()
  for (const m of state.members) {
    const dec = m.avatarDataUri ? svgInnerFromDataUri(m.avatarDataUri) : null
    if (dec) {
      const sid = avatarSymbolId(m.id)
      symbols.push(`<symbol id="${sid}"${dec.viewBox ? ` viewBox="${dec.viewBox}"` : ''}>${dec.inner}</symbol>`)
      avatarUse.set(m.id, sid)
    } else {
      avatarUse.set(m.id, m.avatarDataUri ? m.avatarDataUri : null)
    }
  }

  const fmtText = (raw: string): string => richHtml(raw, byId)

  const memberChips = state.members
    .filter((m) => m.role !== 'boss')
    .map((m) => {
      const av = avatarUse.get(m.id)
      const avHtml = av
        ? (av.startsWith('#')
          ? `<svg class="av-img-sm"><use href="${av}"/></svg>`
          : `<img class="av-img-sm" src="${av}" alt="">`)
        : ''
      const spec = [m.model, m.effort, m.worktree].filter(Boolean).join(' / ')
      const metaHtml = spec ? `<span class="meta">${escapeHtml(spec)}</span>` : ''
      return `<span class="m-chip">${avHtml}<strong>${escapeHtml(m.name)}</strong><span>${escapeHtml(ROLE_LABELS[lang][m.role])}</span>${metaHtml}</span>`
    })

  const rows = state.messages.map((msg) => {
    if (msg.type === 'system') {
      return `<div class="sys">— ${fmtText(msg.text)} —</div>`
    }
    const sender = byId.get(msg.from || '') || {
      id: msg.from || 'unknown', role: 'worker' as MemberRole, name: msg.from || '?', agent: '', model: '', effort: '', worktree: '', tag: '',
    }
    const role: MemberRole = sender.role
    const name = sender.name || msg.from || '?'
    const av = avatarUse.get(sender.id)
    const avHtml = av
      ? (av.startsWith('#')
        ? `<svg class="av-img"><use href="${av}"/></svg>`
        : `<img class="av-img" src="${av}" alt="">`)
      : ''
    const cls = role === 'boss' ? 'msg boss' : role === 'coordinator' ? 'msg coordinator' : 'msg'
    const timeStr = msg.ts ? new Date(msg.ts).toTimeString().slice(0, 8) : ''
    const metaTag = msg.meta ? `<span class="mtag">${escapeHtml(msg.meta)}</span>` : ''

    const extras: string[] = []
    let body = ''
    if (msg.type === 'decision') {
      const dec = decById.get(msg.decision_id || '')
      const chosen = dec?.choice
      const opts = (dec?.options || msg.options || []).map((o) => {
        const isChosen = o === chosen
        return `<span class="opt${isChosen ? ' chosen' : ''}">${isChosen ? '✓ ' : ''}${escapeHtml(o)}</span>`
      }).join('')
      let statusNote = ''
      if (dec?.status === 'resolved') {
        statusNote = `<div class="dec-status">${isZh ? '已拍板' : 'Resolved'}: ${escapeHtml(dec.choice || '')}${dec.note ? ` · ${escapeHtml(dec.note)}` : ''}</div>`
      }
      extras.push(`<div class="dec"><div class="dec-t">${escapeHtml(msg.title || (isZh ? '待拍板' : 'Decision'))}</div><div>${fmtText(msg.text)}</div><div class="dec-opts">${opts}</div>${statusNote}</div>`)
    } else {
      body = fmtText(msg.text)
      const rationale = normalizeRationale(msg.rationale, lang)
      if (rationale) {
        const lis = rationale.items.map((it) => `<li>${fmtText(it)}</li>`).join('')
        extras.push(`<details class="rationale"><summary>${escapeHtml(rationale.summary)}</summary><ul>${lis}</ul></details>`)
      }
      if (msg.evidence) {
        const evs = (Array.isArray(msg.evidence) ? msg.evidence : [msg.evidence]).map((e) => `<div>${escapeHtml(String(e))}</div>`).join('')
        extras.push(`<div class="ev">${evs}</div>`)
      }
      if (msg.card && typeof msg.card === 'object' && (msg.card.title || msg.card.items?.length)) {
        const ct = msg.card.title ? `<div class="subcard-title">${escapeHtml(msg.card.title)}</div>` : ''
        const lis = (msg.card.items || []).map((x) => `<li>${fmtText(String(x))}</li>`).join('')
        extras.push(`<div class="subcard">${ct}${lis ? `<ul>${lis}</ul>` : ''}</div>`)
      }
    }
    if (msg.reply_to) {
      extras.push(`<div class="replyto">↩ ${replyLabel(isZh)} <code>${escapeHtml(msg.reply_to)}</code></div>`)
    }

    const receipts = (state.receipts[msg.id] || [])
      .map((r) => `<span class="rcpt">${escapeHtml(r.detail || r.status)}</span>`)
      .join('')
    return `<div class="${cls}"><div class="av">${avHtml}<span class="pill ${roleCss[role]}">${escapeHtml(ROLE_LABELS[lang][role])}</span></div><div class="mb"><div class="sd"><strong>${escapeHtml(name)}</strong><span>${escapeHtml(timeStr)}</span>${metaTag}</div><div class="bb">${body}${extras.join('')}</div>${receipts ? `<div class="rcpts">${receipts}</div>` : ''}</div></div>`
  }).join('\n')

  const pinRows: string[] = []
  if (state.announcement_title) pinRows.push(`<div><strong>${isZh ? '公告：' : 'Pinned: '}</strong>${escapeHtml(state.announcement_title)}</div>`)
  if (state.goal) pinRows.push(`<div><strong>${isZh ? '目标：' : 'Goal: '}</strong>${escapeHtml(state.goal)}</div>`)
  if (state.acceptance) pinRows.push(`<div><strong>${isZh ? '验收：' : 'Acceptance: '}</strong>${escapeHtml(state.acceptance)}</div>`)
  const pinned = pinRows.length ? `<div class="pin">${pinRows.join('')}</div>` : ''

  return `<!DOCTYPE html>
<html lang="${isZh ? 'zh-CN' : 'en'}">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(state.announcement_title || state.title || 'Project Group')}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#f8f9fb;--surface:#fff;--fg:#18181b;--muted:#71717a;--border:#e4e4e7;--subtle:#f4f4f5;--accent:#2563eb;--bubble-lead:#eff6ff;--bubble-boss:#fffbeb}
@media(prefers-color-scheme:dark){:root{--bg:#111215;--surface:#18191d;--fg:#f4f4f5;--muted:#9ca3af;--border:#2a2c34;--subtle:#202229;--accent:#60a5fa;--bubble-lead:#1d283a;--bubble-boss:#342615}}
body{font-family:Inter,"Noto Sans CJK SC","Noto Sans SC",-apple-system,sans-serif;font-size:13.5px;line-height:1.58;background:var(--bg);color:var(--fg);padding:20px 16px 40px}
.shell{max-width:920px;margin:0 auto;background:var(--surface);border:1px solid var(--border);border-radius:14px;overflow:hidden}
.top{display:flex;justify-content:space-between;align-items:center;padding:14px 18px;border-bottom:1px solid var(--border);font-weight:650}
.pin{padding:10px 18px;background:var(--subtle);border-bottom:1px solid var(--border);font-size:12.5px;color:var(--muted)}
.pin strong{color:var(--fg)}
.members{display:flex;flex-wrap:wrap;gap:8px;padding:10px 18px;border-bottom:1px solid var(--border)}
.m-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border-radius:999px;background:var(--subtle);font-size:11.5px}
.m-chip .meta{color:var(--muted);font-family:ui-monospace,Menlo,monospace;font-size:10.5px}
.stream{display:flex;flex-direction:column;gap:14px;padding:18px;background:var(--bg)}
.sys{align-self:center;font-size:11.5px;color:var(--muted)}
.msg{display:flex;gap:10px;align-items:flex-start}.msg.boss{flex-direction:row-reverse}
.av{position:relative;width:36px;height:36px;flex-shrink:0}
.av-img,.av-img-sm{width:100%;height:100%;border-radius:10px;display:block;object-fit:cover}
.av-img-sm{width:18px;height:18px;border-radius:50%}
.pill{position:absolute;bottom:-5px;left:50%;transform:translateX(-50%);border-radius:999px;font-size:9px;font-weight:700;color:#fff;padding:1.5px 5px;border:1.5px solid var(--bg);white-space:nowrap}
.r-boss{background:#d97706}.r-owner{background:#2563eb}.r-advisor{background:#7c3aed}.r-worker{background:#059669}.r-auditor{background:#0284c7}
.mb{max-width:78%;display:flex;flex-direction:column;gap:4px}.msg.boss .mb{align-items:flex-end}
.sd{display:flex;gap:6px;font-size:12px;color:var(--muted);align-items:center}.sd strong{color:var(--fg)}
.mtag{font-size:10.5px;color:var(--muted);background:var(--subtle);padding:0 6px;border-radius:999px}
.bb{padding:9px 13px;border-radius:4px 14px 14px 14px;background:var(--surface);border:1px solid var(--border);word-break:break-word}
.msg.coordinator .bb{background:var(--bubble-lead)}.msg.boss .bb{border-radius:14px 4px 14px 14px;background:var(--bubble-boss)}
.bb code{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;padding:1px 4px;border-radius:4px;background:rgba(127,127,127,.16)}
.mention{padding:0 4px;border-radius:4px;background:rgba(37,99,235,.12);color:#1d4ed8;font-weight:600}
@media(prefers-color-scheme:dark){.mention{background:rgba(96,165,250,.16);color:#93c5fd}}
.replyto{margin-top:6px;font-size:11px;color:var(--muted)}
.ev{margin-top:6px;padding:6px 8px;border-radius:6px;background:var(--subtle);font-family:ui-monospace,monospace;font-size:11px;color:var(--muted)}
.rationale{margin-top:8px;padding-top:6px;border-top:1px dashed var(--border);font-size:12px;color:var(--muted)}
.rationale summary{cursor:pointer;font-weight:550}
.rationale ul,.subcard ul{padding-left:16px;margin-top:4px}
.subcard{margin-top:8px;padding:8px 10px;border-radius:8px;background:var(--subtle);font-size:12px}
.subcard-title{font-weight:600;margin-bottom:3px}
.dec{margin-top:8px;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--subtle)}
.dec-t{font-weight:650;margin-bottom:4px}
.dec-opts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.opt{font-size:11.5px;padding:3px 10px;border-radius:999px;border:1px solid var(--border);background:var(--surface);color:var(--muted)}
.opt.chosen{border-color:#059669;background:rgba(16,185,129,.14);color:#059669;font-weight:600}
.dec-status{margin-top:6px;font-size:11.5px;color:#059669}
.rcpts{display:flex;gap:6px;flex-wrap:wrap}.rcpt{font-size:10.5px;color:var(--muted);background:var(--subtle);padding:1px 7px;border-radius:999px}
.risk-low{background:rgba(16,185,129,.14);color:#059669}.risk-standard{background:rgba(14,165,233,.14);color:#0284c7}.risk-high{background:rgba(239,68,68,.14);color:#dc2626}
.risk-pill{font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px}
</style>
</head>
<body>
<div class="shell">
  <div class="top"><span>${escapeHtml(state.announcement_title || state.title || 'Project Group')} (${state.members.length})</span><span class="risk-pill ${riskInfo[1]}">${isZh ? '风险 · ' + riskInfo[0] : 'Risk · ' + riskInfo[0]}</span></div>
  ${pinned}
  ${memberChips.length ? `<div class="members">${memberChips.join('')}</div>` : ''}
  <div class="stream">${rows}</div>
</div>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${symbols.join('')}</defs></svg>
</body>
</html>
`
}

export const RPC_BUDGET_BYTES = 720 * 1024

export function serializedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/**
 * Trim a snapshot's `messages` from the head to stay under the RPC budget, honoring an explicit
 * `limit` (tail count) and `beforeSeq` filter.
 */
export function capMessagesForBudget(
  state: GroupStateSnapshot,
  limit?: number,
  beforeSeq?: number,
  wrap: (snapshot: GroupStateSnapshot) => unknown = (snapshot) => snapshot,
): GroupStateSnapshot {
  const messages = beforeSeq == null ? state.messages : state.messages.filter((message) => message.seq < beforeSeq)
  const requested = limit != null && Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : messages.length
  const snapshot = (start: number): GroupStateSnapshot => ({
    ...state,
    messages: messages.slice(start),
    hasMoreMessages: start > 0,
    earliestLoadedSeq: start > 0 ? messages[start]?.seq ?? null : null,
  })
  const fits = (page: GroupStateSnapshot): boolean => serializedBytes(wrap(page)) < RPC_BUDGET_BYTES
  let first = Math.max(0, messages.length - requested)
  let last = messages.length
  const requestedPage = snapshot(first)
  if (fits(requestedPage)) return requestedPage
  if (!fits(snapshot(last))) {
    // Avatars are optional, and a group may contain many individually valid images.
    state = { ...state, members: state.members.map(({ avatarDataUri: _avatar, ...member }) => member) }
    if (!fits(snapshot(last))) throw new Error('Group metadata exceeds the response size limit')
  }
  while (first < last) {
    const middle = Math.floor((first + last) / 2)
    if (fits(snapshot(middle))) last = middle
    else first = middle + 1
  }
  return snapshot(first)
}

/** Limit each chunk by its escaped JSON string size, keeping Unicode code points intact. */
export function splitJsonStringChunks(s: string, maxContentBytes: number): string[] {
  const chunks: string[] = []
  let cur = ''
  let curBytes = 0
  for (const ch of s) {
    const b = serializedBytes(ch) - 2
    if (curBytes + b > maxContentBytes && cur.length > 0) {
      chunks.push(cur)
      cur = ch
      curBytes = b
    } else {
      cur += ch
      curBytes += b
    }
  }
  if (cur || chunks.length === 0) chunks.push(cur)
  return chunks
}
