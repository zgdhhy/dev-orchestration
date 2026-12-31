/** Local mirror cache and persisted index for SSH remote Project Groups. */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { isValidSshTarget } from './remote'
import { EVENTS_FILENAME } from './store'

const AVATAR_NAME_RE = /^[A-Za-z0-9._-]+\.svg$/
const MAX_AVATAR_BYTES = 256 * 1024

export interface RemoteSyncPayload {
  ok: boolean
  canonicalRoot: string
  groupDir: string
  sig: string
  exists: boolean
  changed: boolean
  eventsContent?: string
  avatarNames: string[]
  avatars?: Record<string, string>
  remoteGroupKey: string | null
  groupId: string | null
  initEventId: string | null
}

export interface PersistedRemoteEntry {
  workspaceId: string
  listId: string
  hostId: string
  hostName: string
  sshTarget: string
  environment: string | null
  remoteStateRoot: string
  workspacePath: string
  remoteCanonicalRoot: string
  remoteGroupDir: string
  localCacheDir: string
  lastSig: string
  remoteGroupKey: string | null
}

export function remoteCacheDir(localStateRoot: string, sshTarget: string, remoteGroupDir: string): string {
  const key = crypto.createHash('sha1').update(`${sshTarget}::${remoteGroupDir}`).digest('hex').slice(0, 16)
  return path.join(localStateRoot, 'remote-cache', key)
}

export function listCachedAvatarNames(localCachePath: string): string[] {
  const dir = path.join(localCachePath, 'avatars')
  if (!fs.existsSync(dir)) return []
  try {
    return fs.readdirSync(dir).filter((name) => AVATAR_NAME_RE.test(name))
  } catch {
    return []
  }
}

export function applyRemoteSyncToCache(localCachePath: string, payload: RemoteSyncPayload): void {
  fs.mkdirSync(localCachePath, { recursive: true, mode: 0o700 })
  const eventsPath = path.join(localCachePath, EVENTS_FILENAME)
  if (!payload.exists) {
    try {
      if (fs.existsSync(eventsPath)) fs.unlinkSync(eventsPath)
    } catch { /* ignore */ }
    return
  }
  if (payload.changed && typeof payload.eventsContent === 'string') {
    const tmp = `${eventsPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
    fs.writeFileSync(tmp, payload.eventsContent, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, eventsPath)
  }
  if (payload.avatars && Object.keys(payload.avatars).length > 0) {
    const avDir = path.join(localCachePath, 'avatars')
    fs.mkdirSync(avDir, { recursive: true, mode: 0o700 })
    for (const [name, b64] of Object.entries(payload.avatars)) {
      if (!AVATAR_NAME_RE.test(name)) continue
      const buf = Buffer.from(b64, 'base64')
      if (buf.length > MAX_AVATAR_BYTES) continue
      const dest = path.join(avDir, name)
      const tmp = `${dest}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
      fs.writeFileSync(tmp, buf, { mode: 0o600 })
      fs.renameSync(tmp, dest)
    }
  }
}

export function clearLocalRemoteCache(localCachePath: string): void {
  const eventsPath = path.join(localCachePath, EVENTS_FILENAME)
  try {
    if (fs.existsSync(eventsPath)) fs.unlinkSync(eventsPath)
  } catch { /* ignore */ }
}

export function makeRemoteGroupNotice(sshTarget: string, environment: string | null): string {
  const envNote = environment ? `, env=${environment}` : ''
  return `SSH:${sshTarget}${envNote}`
}

function remoteIndexPath(localStateRoot: string): string {
  return path.join(localStateRoot, 'remote-cache', 'index.json')
}

export function loadRemoteIndex(localStateRoot: string): Map<string, PersistedRemoteEntry> {
  const out = new Map<string, PersistedRemoteEntry>()
  const idxPath = remoteIndexPath(localStateRoot)
  try {
    const st = fs.lstatSync(idxPath, { throwIfNoEntry: false })
    if (!st || !st.isFile() || st.isSymbolicLink() || st.size > 512 * 1024) return out
    const raw = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      const e = v as Partial<PersistedRemoteEntry>
      if (
        typeof e.workspaceId === 'string' &&
        typeof e.sshTarget === 'string' && isValidSshTarget(e.sshTarget) &&
        typeof e.workspacePath === 'string' &&
        typeof e.remoteCanonicalRoot === 'string' &&
        typeof e.remoteGroupDir === 'string' &&
        typeof e.localCacheDir === 'string'
      ) {
        out.set(k, {
          workspaceId: e.workspaceId,
          listId: typeof e.listId === 'string' ? e.listId : e.workspaceId,
          hostId: typeof e.hostId === 'string' ? e.hostId : '',
          hostName: typeof e.hostName === 'string' ? e.hostName : e.sshTarget,
          sshTarget: e.sshTarget,
          environment: typeof e.environment === 'string' ? e.environment : null,
          remoteStateRoot: typeof e.remoteStateRoot === 'string' ? e.remoteStateRoot : '',
          workspacePath: e.workspacePath,
          remoteCanonicalRoot: e.remoteCanonicalRoot,
          remoteGroupDir: e.remoteGroupDir,
          localCacheDir: e.localCacheDir,
          lastSig: typeof e.lastSig === 'string' ? e.lastSig : '',
          remoteGroupKey: typeof e.remoteGroupKey === 'string' ? e.remoteGroupKey : null,
        })
      }
    }
  } catch { /* ignore corrupt index */ }
  return out
}

export function saveRemoteIndex(localStateRoot: string, index: Map<string, PersistedRemoteEntry>): void {
  try {
    const idxPath = remoteIndexPath(localStateRoot)
    fs.mkdirSync(path.dirname(idxPath), { recursive: true, mode: 0o700 })
    const obj: Record<string, PersistedRemoteEntry> = {}
    for (const [k, v] of index.entries()) obj[k] = v
    const tmp = `${idxPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
    fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, idxPath)
  } catch { /* best effort cache persistence */ }
}
