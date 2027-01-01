/** Shared protocol types between the Orca plugin worker, Sidebar Panel, and Custom Editor. */

export type MemberRole = 'boss' | 'coordinator' | 'advisor' | 'worker' | 'auditor'
export type DeliveryRisk = 'low' | 'standard' | 'high'
export type PresenceState = 'working' | 'blocked' | 'waiting' | 'done' | 'idle'
export type GateSyncStatus = 'none' | 'synced' | 'failed' | 'unknown'

export interface GroupMember {
  id: string
  role: MemberRole
  name: string
  agent: string
  model: string
  effort: string
  worktree: string
  dispatch_id: string
  session_id: string
  terminal_id: string
  status: string
  tag: string
  duty?: string
  avatar: string
  avatarDataUri?: string
}

export interface RationaleBlock {
  summary: string
  items: string[]
}

export interface SubCard {
  title: string
  items: string[]
}

export interface GroupMessage {
  id: string
  seq: number
  ts: number
  type: 'system' | 'message' | 'decision'
  from?: string
  text: string
  mentions?: string[]
  directive?: boolean
  rationale?: RationaleBlock | string | string[]
  evidence?: string | string[]
  card?: SubCard
  meta?: string
  reply_to?: string
  decision_id?: string
  title?: string
  options?: string[]
  gate_id?: string | null
}

export interface GroupDecision {
  decision_id: string
  id: string
  seq: number
  ts: number
  from: string
  title: string
  text: string
  options: string[]
  gate_id: string | null
  status: 'open' | 'resolved'
  choice: string | null
  resolved_by: string | null
  resolved_at: number | null
  note: string | null
  gate_sync_status: GateSyncStatus
}

export interface DeliveryReceipt {
  id: string
  seq: number
  ts: number
  target_member_id: string
  target_name: string
  mode: 'orchestration' | 'terminal' | 'fallback_coordinator' | 'queued' | 'failed'
  status: 'delivered' | 'queued' | 'fallback' | 'stored_only' | 'failed'
  detail: string
}

export interface LivePresence {
  terminalId?: string
  sessionId?: string
  paneKey?: string
  state: PresenceState
  updatedAt: number
}

export interface GroupStateSnapshot {
  schema_version: number
  group_dir: string | null
  /** Unique group instance key `${canonicalGroupDir}::${group_id}::${initEventId}`; null when no active/disbanded group. */
  groupKey: string | null
  /** Monotonically increments on any content, presence, or workspace update. */
  viewRevision: number
  /** Persisted read cursor for this group (never global across groups). */
  lastReadSeq: number
  /** Explicit diagnostic when the focused workspace is remote/unresolvable. */
  workspaceError?: string | null
  /** Focused Orca workspaceId that produced this snapshot (for race-free frontend caching). */
  workspaceId?: string | null
  /** True while the worker is resolving/syncing a newly focused remote workspace. */
  syncing?: boolean
  /** True when `messages` was trimmed to the tail (see `earliestLoadedSeq`). */
  hasMoreMessages: boolean
  /** The earliest `seq` still present in `messages` after trimming, or null when nothing was trimmed. */
  earliestLoadedSeq: number | null
  active: boolean
  disbanded: boolean
  group_id: string | null
  title: string
  announcement_title: string
  background: string
  goal: string
  scope: string
  acceptance: string
  phase: string
  summary: string
  risk: DeliveryRisk
  lang: 'zh' | 'en'
  workspace_root: string | null
  created_at: number | null
  disbanded_at: number | null
  last_seq: number
  members: GroupMember[]
  messages: GroupMessage[]
  decisions: GroupDecision[]
  receipts: Record<string, DeliveryReceipt[]>
  dispatches: string[]
  worktrees: string[]
  presence: Record<string, LivePresence>
  unreadCount: number
}

export interface SendMessageInput {
  text: string
  replyTo?: string
  groupDir?: string
  expectedGroupKey?: string
  clientMessageId?: string
}

export interface SendMessageOutput {
  ok: boolean
  eventId: string
  mentions: string[]
  receipts: DeliveryReceipt[]
  state: GroupStateSnapshot
}

export interface ResolveDecisionInput {
  decisionId: string
  choice: string
  note?: string
  groupDir?: string
  expectedGroupKey?: string
}

export interface ResolveDecisionOutput {
  ok: boolean
  idempotent: boolean
  gateSynced: boolean
  gateSyncStatus: GateSyncStatus
  state: GroupStateSnapshot
}

export interface ExportArchiveInput {
  format: 'html' | 'markdown'
  groupDir?: string
  expectedGroupKey?: string
  /** Required after chunk zero to continue the same immutable export. */
  expectedExportRevision?: string
  chunkIndex?: number
  chunkSize?: number
}

export interface ExportArchiveOutput {
  ok: boolean
  suggestedName: string
  mimeType: string
  content: string
  totalChunks: number
  chunkIndex: number
  exportRevision: string
}

export interface DisbandInput {
  clearState?: boolean
  reason?: string
  groupDir?: string
  expectedGroupKey?: string
  /** Required for destructive cleanup or a command-palette confirmation. */
  confirmed?: boolean
}

export interface DisbandOutput {
  ok: boolean
  disbanded: boolean
  cleared: boolean
  dispatches: string[]
  worktrees: string[]
  sessionsCleanCmd: string | null
  worktreeRmCmds: string[]
  state: GroupStateSnapshot
}

export interface GroupAvatarTile {
  id: string
  name: string
  role: MemberRole
  avatarDataUri?: string
}

export interface ProjectGroupSummary {
  groupDir: string
  groupKey: string
  group_id: string
  title: string
  goal: string
  phase: string
  summary: string
  risk: DeliveryRisk
  lang: 'zh' | 'en'
  active: boolean
  disbanded: boolean
  isPrimary: boolean
  memberCount: number
  messageCount: number
  openDecisions: number
  unreadCount: number
  created_at: number | null
  updated_at: number | null
  lastMessagePreview: string
  lastMessageFrom: string
  memberAvatars: GroupAvatarTile[]
}

export interface ListGroupsOutput {
  ok: boolean
  projectName: string
  workspaceRoot: string | null
  primaryGroupDir: string | null
  groups: ProjectGroupSummary[]
}

export interface RenameGroupInput {
  title: string
  groupDir?: string
  expectedGroupKey?: string
}

export interface RenameGroupOutput {
  ok: boolean
  title: string
  state: GroupStateSnapshot
  groups: ProjectGroupSummary[]
}

declare module 'orca' {
  interface PluginRequests {
    'group.getState': { input: { groupDir?: string; includeAvatars?: boolean; limit?: number; beforeSeq?: number; forceRefresh?: boolean } | undefined; output: GroupStateSnapshot }
    'group.listGroups': { input: { groupDir?: string; forceRefresh?: boolean } | undefined; output: ListGroupsOutput }
    'group.renameGroup': { input: RenameGroupInput; output: RenameGroupOutput }
    'group.sendMessage': { input: { text: string; replyTo?: string; groupDir?: string; expectedGroupKey?: string; clientMessageId?: string }; output: SendMessageOutput }
    'group.resolveDecision': { input: { decisionId: string; choice: string; note?: string; groupDir?: string; expectedGroupKey?: string }; output: ResolveDecisionOutput }
    'group.export': { input: ExportArchiveInput; output: ExportArchiveOutput }
    'group.disband': { input: DisbandInput | undefined; output: DisbandOutput }
    'group.focusMember': { input: { memberId: string; groupDir?: string; expectedGroupKey?: string }; output: { focused: boolean; reason?: string } }
    'group.openMainTab': { input: { groupDir?: string; expectedGroupKey?: string } | undefined; output: { opened: boolean; path?: string; reason?: string } }
    'group.markRead': { input: { seq: number; groupKey?: string; groupDir?: string }; output: { unreadCount: number; lastReadSeq: number } }
  }

  interface PluginPanelEvents {
    /** Tiny (<1 KB) notification; the panel re-requests `group.getState` for the full snapshot. */
    'group.changed': { groupKey: string | null; groupDir: string | null; revision: number; kind: 'content' | 'presence' | 'disband' | 'workspace' | 'rename' }
    'group.notice': { level: 'info' | 'warning' | 'error'; message: string }
  }
}
