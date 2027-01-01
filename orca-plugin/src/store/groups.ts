/** Project-level multi-group discovery (primary active group + archived/sub-room groups). */
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { GroupAvatarTile, GroupStateSnapshot, ProjectGroupSummary } from '../protocol'
import { loadState } from './reducer'
import { EVENTS_FILENAME, safeRealpath } from './workspace'

export const ARCHIVE_DIRNAME = 'archive'
export const ROOMS_DIRNAME = 'rooms'

function isRealDir(dirPath: string): boolean {
  try {
    const st = fs.lstatSync(dirPath)
    return st.isDirectory() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

function hasRealEventsFile(dirPath: string): boolean {
  try {
    const st = fs.lstatSync(path.join(dirPath, EVENTS_FILENAME))
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

/** Check whether `candidateDir` is a direct non-symlink sub-group under `<primaryGroupDir>/{archive,rooms}`. */
export function isSubGroupDir(primaryGroupDir: string | null, candidateDir: string): boolean {
  if (!primaryGroupDir || !candidateDir) return false
  if (!isRealDir(primaryGroupDir) || !isRealDir(candidateDir)) return false
  const primaryReal = safeRealpath(primaryGroupDir)
  const candReal = safeRealpath(candidateDir)
  for (const sub of [ARCHIVE_DIRNAME, ROOMS_DIRNAME]) {
    const container = path.join(primaryReal, sub)
    if (!isRealDir(container)) continue
    const rel = path.relative(container, candReal)
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep)) {
      return hasRealEventsFile(candReal)
    }
  }
  return false
}

function summarizeGroup(
  gdir: string,
  state: GroupStateSnapshot,
  isPrimary: boolean,
  unreadCount: number,
): ProjectGroupSummary {
  const byId = new Map(state.members.map((m) => [m.id, m]))
  let lastMessagePreview = ''
  let lastMessageFrom = ''
  let lastTs = state.disbanded_at || state.created_at || null

  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i]
    if (m.ts && (!lastTs || m.ts > lastTs)) lastTs = m.ts
    if (!lastMessagePreview && (m.type === 'message' || m.type === 'decision')) {
      const sender = m.from ? byId.get(m.from) : undefined
      lastMessageFrom = sender?.name || m.from || ''
      const raw = m.type === 'decision'
        ? `[${state.lang === 'en' ? 'Decision' : '待拍板'}] ${m.title || m.text}`
        : m.text
      lastMessagePreview = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 110)
      break
    }
  }

  if (!lastMessagePreview) {
    lastMessagePreview = (state.summary || state.goal || '').replace(/\s+/g, ' ').trim().slice(0, 110)
  }

  // Pick up to 4 representative members (prioritizing non-boss, then boss) for the 2x2 group avatar tile.
  const nonBoss = state.members.filter((m) => m.role !== 'boss')
  const picked = (nonBoss.length ? nonBoss : state.members).slice(0, 4)
  const memberAvatars: GroupAvatarTile[] = picked.map((m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    ...(m.avatarDataUri ? { avatarDataUri: m.avatarDataUri } : {}),
  }))

  const openDecisions = state.decisions.filter((d) => d.status === 'open').length
  const messageCount = state.messages.filter((m) => m.type === 'message' || m.type === 'decision').length

  return {
    groupDir: gdir,
    groupKey: state.groupKey!,
    group_id: state.group_id!,
    title: state.title || state.group_id!,
    goal: state.goal || '',
    phase: state.phase || '',
    summary: state.summary || '',
    risk: state.risk,
    lang: state.lang,
    active: state.active,
    disbanded: state.disbanded,
    isPrimary,
    memberCount: state.members.length,
    messageCount,
    openDecisions,
    unreadCount: state.active ? unreadCount : 0,
    created_at: state.created_at,
    updated_at: lastTs,
    lastMessagePreview,
    lastMessageFrom,
    memberAvatars,
  }
}

export interface ListProjectGroupsOptions {
  loadStateFn?: (gdir: string) => GroupStateSnapshot
  getUnreadCount?: (state: GroupStateSnapshot) => number
}

/** Discover the primary group and all archived/room groups under a project's state folder. */
export function listProjectGroups(
  primaryGroupDir: string | null,
  opts?: ListProjectGroupsOptions,
): ProjectGroupSummary[] {
  if (!primaryGroupDir || !isRealDir(primaryGroupDir)) return []
  const loader = opts?.loadStateFn ?? ((d: string) => loadState(d))
  const getUnread = opts?.getUnreadCount ?? (() => 0)
  const candidates: Array<{ dir: string; isPrimary: boolean }> = []

  if (hasRealEventsFile(primaryGroupDir)) {
    candidates.push({ dir: primaryGroupDir, isPrimary: true })
  }

  for (const sub of [ROOMS_DIRNAME, ARCHIVE_DIRNAME]) {
    const container = path.join(primaryGroupDir, sub)
    if (!isRealDir(container)) continue
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(container, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue
      const full = path.join(container, ent.name)
      if (hasRealEventsFile(full)) {
        candidates.push({ dir: full, isPrimary: false })
      }
    }
  }

  const summaries: ProjectGroupSummary[] = []
  const seenKeys = new Set<string>()
  for (const { dir, isPrimary } of candidates) {
    try {
      const state = loader(dir)
      if (!state.group_id || !state.groupKey || seenKeys.has(state.groupKey)) continue
      seenKeys.add(state.groupKey)
      summaries.push(summarizeGroup(dir, state, isPrimary, getUnread(state)))
    } catch {
      // Skip malformed historical folders cleanly
    }
  }

  summaries.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1
    const ta = a.updated_at || a.created_at || 0
    const tb = b.updated_at || b.created_at || 0
    return tb - ta
  })
  return summaries
}
