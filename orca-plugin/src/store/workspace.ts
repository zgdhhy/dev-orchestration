/** Out-of-tree workspace resolution, canonical git root lookup, and workspace pointer helpers. */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import type { DeliveryRisk, MemberRole } from '../protocol'

const execFileAsync = promisify(execFile)

export const SCHEMA_VERSION = 1
export const EVENTS_FILENAME = 'events.jsonl'
export const POINTER_FILENAME = '.orca-group.json'
export const CJK_RE = /[\u4e00-\u9fff]/
export const SAFE_SLUG_RE = /[^A-Za-z0-9_-]+/g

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

export function normalizeRole(raw: unknown): MemberRole {
  const key = String(raw || 'worker').trim().toLowerCase()
  return ROLE_ALIASES[key] ?? 'worker'
}

export function normalizeRisk(raw: unknown): DeliveryRisk {
  const key = String(raw || 'standard').trim().toLowerCase()
  return RISK_ALIASES[key] ?? 'standard'
}

export function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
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

function resolveGitCommonDirRoot(resolvedCwd: string, rawOut: string): string {
  const out = rawOut.trim()
  if (!out) return resolvedCwd
  const common = path.isAbsolute(out) ? path.resolve(out) : path.resolve(resolvedCwd, out)
  const dir = path.basename(common) === '.git' ? path.dirname(common) : common
  return safeRealpath(dir)
}

export function canonicalWorkspaceRoot(cwd: string): string {
  const resolved = safeRealpath(path.resolve(cwd))
  try {
    const out = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: resolved,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return resolveGitCommonDirRoot(resolved, out)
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
    root = resolveGitCommonDirRoot(resolved, stdout)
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

/** Unique group instance key, null when there is no active (or surviving disbanded) group. */
export function computeGroupKey(groupDir: string | null, groupId: string | null, initEventId: string | null): string | null {
  if (!groupDir || !groupId || !initEventId) return null
  return `${safeRealpath(groupDir)}::${groupId}::${initEventId}`
}

/** Refuse to write through a symlink so we never overwrite a symlink's target. */
export function assertNotSymlink(filePath: string): void {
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

export function gitInfoExcludePath(workspaceRoot: string): string | null {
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
    const existingExclude = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : ''
    if (!existingExclude.split(/\r?\n/).includes(POINTER_FILENAME)) {
      const sep = !existingExclude || existingExclude.endsWith('\n') ? '' : '\n'
      fs.writeFileSync(excludePath, `${existingExclude}${sep}${POINTER_FILENAME}\n`, 'utf8')
    }
  }
  return pointerPath
}

export interface WorkspacePointer {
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

export function removeWorkspacePointer(workspacePath: string, groupDir: string, groupId: string): void {
  try {
    const pointer = readWorkspacePointer(workspacePath)
    if (pointer?.groupId === groupId && pointer.groupDir === path.resolve(groupDir)) {
      fs.unlinkSync(path.join(workspacePath, POINTER_FILENAME))
    }
  } catch {
    // A missing, unreadable, or unsafe pointer is left in place.
  }
}
