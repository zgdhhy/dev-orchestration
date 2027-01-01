/** Event stream reducer, avatar data URI loader, and RPC payload budget helpers. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  DeliveryReceipt,
  GateSyncStatus,
  GroupDecision,
  GroupMember,
  GroupMessage,
  GroupStateSnapshot,
} from '../protocol'
import { readEvents, type StreamEvent } from './stream'
import { CJK_RE, computeGroupKey, normalizeRisk, normalizeRole, SCHEMA_VERSION } from './workspace'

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
    background: '',
    goal: '',
    scope: '',
    acceptance: '',
    phase: '',
    summary: '',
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
      state.background = String(data.background || '')
      state.goal = String(data.goal || '')
      state.scope = String(data.scope || '')
      state.acceptance = String(data.acceptance || '')
      state.phase = String(data.phase || '')
      state.summary = String(data.summary || '')
      state.risk = normalizeRisk(data.risk)
      const explicitLang = String(data.lang || '').toLowerCase()
      state.lang = explicitLang === 'en' ? 'en' : explicitLang === 'zh' ? 'zh' : CJK_RE.test(`${state.title} ${state.goal} ${state.background}`) ? 'zh' : 'en'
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
    } else if (evt.type === 'group.rename') {
      const nextTitle = String(data.title || '').trim()
      if (nextTitle) state.title = nextTitle
    } else if (evt.type === 'group.update') {
      if (typeof data.title === 'string' && data.title.trim()) state.title = data.title.trim()
      if (typeof data.announcement_title === 'string') state.announcement_title = data.announcement_title.trim()
      if (typeof data.background === 'string') state.background = data.background.trim()
      if (typeof data.goal === 'string') state.goal = data.goal.trim()
      if (typeof data.scope === 'string') state.scope = data.scope.trim()
      if (typeof data.acceptance === 'string') state.acceptance = data.acceptance.trim()
      if (typeof data.phase === 'string') state.phase = data.phase.trim()
      if (typeof data.summary === 'string') state.summary = data.summary.trim()
      if (data.risk) state.risk = normalizeRisk(data.risk)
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
          duty: String(data.duty || data.task || '').trim(),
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
        if ('duty' in data && data.duty !== null && data.duty !== undefined) {
          m.duty = String(data.duty).trim()
        } else if ('task' in data && data.task !== null && data.task !== undefined) {
          m.duty = String(data.task).trim()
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
