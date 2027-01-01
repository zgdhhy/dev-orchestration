/** Atomic JSONL event stream reader, writer, decision resolver, and disband/clear lifecycle. */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { conflictError, GroupClosedError, withGroupLock } from './lock'
import { loadState, reduceEvents } from './reducer'
import {
  assertNotSymlink,
  computeGroupKey,
  EVENTS_FILENAME,
  removeWorkspacePointer,
  SAFE_SLUG_RE,
  SCHEMA_VERSION,
} from './workspace'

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
const WRITE_EVENT_TYPES = new Set(['msg.post', 'decision.open', 'decision.resolve', 'member.upsert', 'group.update'])
const DEFERRED_EVENT_TYPES = new Set(['decision.gate_sync', 'delivery.receipt'])
/** Metadata-only event types allowed on both active and disbanded groups (still require an existing group). */
const METADATA_EVENT_TYPES = new Set(['group.rename'])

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

export interface AppendResult {
  event: StreamEvent
  idempotent: boolean
}

export interface AppendOptions {
  id?: string
  ts?: number
  clientMessageId?: string
  expectedGroupKey?: string
}

function verifyGroupKey(groupDir: string, scan: StreamScan, expectedGroupKey?: string): string | null {
  const key = computeGroupKey(groupDir, scan.groupId, scan.initEventId)
  if (expectedGroupKey !== undefined && key !== expectedGroupKey) {
    throw conflictError('Group identity changed inside the lock; refresh and retry.')
  }
  return key
}

/** Core append that assumes the caller already holds the group lock. */
function appendEventLocked(groupDir: string, type: string, data: Record<string, unknown>, opts?: AppendOptions): AppendResult {
  const filePath = path.join(groupDir, EVENTS_FILENAME)
  const scan = scanStream(filePath)
  if (scan.tailTruncated) {
    throw new Error(`events.jsonl ends with an invalid or truncated JSON line; refusing to append (${filePath})`)
  }

  if ((DEFERRED_EVENT_TYPES.has(type) || METADATA_EVENT_TYPES.has(type)) && (!scan.groupId || !scan.initEventId)) {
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

export interface DisbandOptions {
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

/** Rename a group (active or disbanded) atomically under the exclusive group lock. */
export async function renameGroup(
  groupDir: string,
  title: string,
  opts?: { expectedGroupKey?: string; by?: string },
): Promise<AppendResult> {
  const cleanTitle = String(title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80)
  if (!cleanTitle) throw new Error('Group title cannot be empty.')
  return appendEvent(
    groupDir,
    'group.rename',
    { title: cleanTitle, by: opts?.by || 'boss' },
    { expectedGroupKey: opts?.expectedGroupKey },
  )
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
