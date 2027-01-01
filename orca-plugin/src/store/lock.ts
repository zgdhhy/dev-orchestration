/** Cross-process exclusive group locking via flock (Linux) or exclusive lockfile (macOS/fallback). */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { assertNotSymlink, safeRealpath } from './workspace'

const FLOCK_BIN = '/usr/bin/flock'
const LOCK_TIMEOUT_MS = 3000
const LOCK_STALE_MS = 5 * 60 * 1000

function hasFlock(): boolean {
  return process.platform !== 'win32' && fs.existsSync(FLOCK_BIN)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function conflictError(message: string): Error {
  const err = new Error(message) as Error & { code?: string }
  err.code = 'conflict'
  return err
}

export class GroupClosedError extends Error {
  readonly code = 'conflict'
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
  const digest = crypto.createHash('sha1').update(safeRealpath(groupDir)).digest('hex').slice(0, 16)
  const lockPath = path.join(os.tmpdir(), `dev-orchestration-group-${digest}.lock`)
  const token = crypto.randomBytes(8).toString('hex')
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    const now = Date.now()
    let fd: number | null = null
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') throw err
      if (lockIsStale(lockPath, now)) {
        try { fs.unlinkSync(lockPath) } catch { /* ignore */ }
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring group lock ${lockPath} (fail-closed)`)
      }
      await sleep(10)
      continue
    }
    try {
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, ts: now, token }))
    } finally {
      fs.closeSync(fd)
    }
    try {
      return await fn()
    } finally {
      try {
        const info = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { token?: string }
        if (info.token === token) fs.unlinkSync(lockPath)
      } catch { /* ignore */ }
    }
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function lockIsStale(lockPath: string, now: number): boolean {
  let raw: string
  try { raw = fs.readFileSync(lockPath, 'utf8') } catch { return false }
  try {
    const info = JSON.parse(raw) as { pid?: number; ts?: number }
    if (typeof info.ts === 'number' && now - info.ts > LOCK_STALE_MS) return true
    if (typeof info.pid === 'number' && !pidAlive(info.pid)) return true
    return false
  } catch {
    try { return now - fs.statSync(lockPath).mtimeMs > 10_000 } catch { return false }
  }
}

export async function withGroupLock<T>(groupDir: string, fn: () => T | Promise<T>, create = false): Promise<T> {
  assertNotSymlink(groupDir)
  if (create) fs.mkdirSync(groupDir, { recursive: true, mode: 0o700 })
  if (!fs.existsSync(groupDir)) throw new GroupClosedError('Group directory was removed; refresh and retry.')
  if (hasFlock()) return withFlock(groupDir, fn)
  return withLockfile(groupDir, fn)
}
