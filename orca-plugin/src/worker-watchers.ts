/** Per-binding filesystem watchers and stat signatures for local Project Group directories. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { EVENTS_FILENAME } from './store'

interface WatcherEntry {
  dirWatcher: fs.FSWatcher | null
  debounceTimer: ReturnType<typeof setTimeout> | null
  safetyTimer: ReturnType<typeof setTimeout> | null
  generation: number
  lastStatSig: string
}

export interface GroupWatcher {
  watch(groupDir: string | null): void
  stopAll(): void
  dispose(): void
}

function findExistingAncestor(p: string): string {
  let cur = path.resolve(p)
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) return cur
    cur = parent
  }
  return cur
}

export function statSignature(groupDir: string): string {
  const parts: string[] = []
  for (const rel of ['', EVENTS_FILENAME, 'avatars']) {
    const p = rel ? path.join(groupDir, rel) : groupDir
    try {
      const st = fs.statSync(p)
      parts.push(`${rel}:${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`)
    } catch {
      parts.push(`${rel}:missing`)
    }
  }
  return parts.join('|')
}

export function createGroupWatcher(onChanged: (groupDir: string) => void): GroupWatcher {
  const watchers = new Map<string, WatcherEntry>()
  let disposed = false

  function getEntry(gdir: string): WatcherEntry {
    let entry = watchers.get(gdir)
    if (!entry) {
      entry = { dirWatcher: null, debounceTimer: null, safetyTimer: null, generation: 0, lastStatSig: '' }
      watchers.set(gdir, entry)
    }
    return entry
  }

  function clearEntry(entry: WatcherEntry): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = null
    }
    if (entry.safetyTimer) {
      clearTimeout(entry.safetyTimer)
      entry.safetyTimer = null
    }
    if (entry.dirWatcher) {
      try {
        entry.dirWatcher.close()
      } catch {
        // ignore
      }
      entry.dirWatcher = null
    }
  }

  function scheduleBroadcast(entry: WatcherEntry, groupDir: string): void {
    if (disposed) return
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer)
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null
      onChanged(groupDir)
    }, 60)
    try {
      entry.debounceTimer.unref()
    } catch {
      // ignore
    }
  }

  function mountWatch(entry: WatcherEntry, groupDir: string, gen: number): void {
    if (disposed || gen !== entry.generation) return
    if (entry.dirWatcher) {
      try {
        entry.dirWatcher.close()
      } catch {
        // ignore
      }
      entry.dirWatcher = null
    }
    const resolved = path.resolve(groupDir)
    const exists = fs.existsSync(resolved)
    const anchor = exists ? resolved : findExistingAncestor(resolved)
    if (!fs.existsSync(anchor)) return
    const isAncestor = anchor !== resolved
    const child = path.relative(anchor, resolved).split(path.sep)[0]
    try {
      entry.dirWatcher = fs.watch(anchor, (_eventType, filename) => {
        if (gen !== entry.generation) return
        if (isAncestor) {
          if (filename != null && String(filename) !== child) return
          mountWatch(entry, groupDir, gen)
        } else if (!fs.existsSync(resolved)) {
          mountWatch(entry, groupDir, gen)
        }
        scheduleBroadcast(entry, groupDir)
      })
      entry.dirWatcher.on('error', () => {
        if (gen === entry.generation) scheduleBroadcast(entry, groupDir)
      })
    } catch {
      // best-effort; the safety poll still reconciles.
    }
  }

  function safetyPoll(entry: WatcherEntry, groupDir: string, gen: number): void {
    if (disposed || gen !== entry.generation || !groupDir) return
    const sig = statSignature(groupDir)
    if (sig !== entry.lastStatSig) {
      entry.lastStatSig = sig
      mountWatch(entry, groupDir, gen)
      onChanged(groupDir)
    }
    entry.safetyTimer = setTimeout(() => safetyPoll(entry, groupDir, gen), 3000)
    try {
      entry.safetyTimer.unref()
    } catch {
      // ignore
    }
  }

  function stopAll(): void {
    for (const entry of watchers.values()) {
      entry.generation++
      clearEntry(entry)
    }
    watchers.clear()
  }

  function watch(groupDir: string | null): void {
    if (!groupDir || disposed || watchers.has(groupDir)) return
    const entry = getEntry(groupDir)
    entry.generation++
    clearEntry(entry)
    const gen = entry.generation
    entry.lastStatSig = statSignature(groupDir)
    mountWatch(entry, groupDir, gen)
    entry.safetyTimer = setTimeout(() => safetyPoll(entry, groupDir, gen), 3000)
    try {
      entry.safetyTimer.unref()
    } catch {
      // ignore
    }
  }

  function dispose(): void {
    disposed = true
    stopAll()
  }

  return { watch, stopAll, dispose }
}
