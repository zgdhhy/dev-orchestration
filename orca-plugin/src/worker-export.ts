/** Chunked archive export RPC with bounded LRU/TTL snapshot caching. */
import type { ExportArchiveInput, ExportArchiveOutput, GroupStateSnapshot } from './protocol'
import {
  conflictError,
  exportMarkdown,
  exportStandaloneHtml,
  RPC_BUDGET_BYTES,
  serializedBytes,
  splitJsonStringChunks,
} from './store'

export interface ExportSnapshot {
  groupKey: string
  expiresAt: number
  suggestedName: string
  mimeType: string
  content: string
  chunkEnds: number[]
}

export interface ExportCache {
  snapshots: Map<string, ExportSnapshot>
  counter: number
}

export interface ExportHandlerDeps {
  resolveTrustedGroup: (explicitGroupDir?: string) => Promise<{ gdir: string; state: GroupStateSnapshot } | null>
  computeState: (gdir: string | null, base?: GroupStateSnapshot) => Promise<GroupStateSnapshot>
  expectedKey: (state: GroupStateSnapshot, requested?: string) => string
  invalidParams: (message: string) => Error
}

const EXPORT_CACHE_LIMIT = 6
const EXPORT_TTL_MS = 60_000

export function createExportCache(): ExportCache {
  return { snapshots: new Map<string, ExportSnapshot>(), counter: 0 }
}

export async function handleGroupExport(
  req: ExportArchiveInput,
  cache: ExportCache,
  deps: ExportHandlerDeps,
): Promise<ExportArchiveOutput> {
  const chunkIndex = req.chunkIndex ?? 0
  if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0) throw deps.invalidParams('Invalid export chunk index')
  if (req.format !== 'markdown' && req.format !== 'html') throw deps.invalidParams('Invalid export format')
  const binding = await deps.resolveTrustedGroup(req.groupDir)
  if (!binding) throw conflictError('No trusted Project Group to export.')
  const { gdir, state } = binding
  const groupKey = deps.expectedKey(state, req.expectedGroupKey)
  const cacheKey = (revision: string): string => `${gdir}::${req.format}::${revision}`
  const now = Date.now()
  for (const [key, snapshot] of cache.snapshots) {
    if (snapshot.expiresAt <= now) cache.snapshots.delete(key)
  }

  let exportRevision: string
  let snapshot: ExportSnapshot
  if (chunkIndex > 0) {
    const key = cacheKey(req.expectedExportRevision ?? '')
    const cached = cache.snapshots.get(key)
    if (!req.expectedExportRevision || !cached || cached.groupKey !== groupKey) {
      throw conflictError('Export snapshot expired or changed; restart at chunk 0.')
    }
    exportRevision = req.expectedExportRevision
    snapshot = cached
    cache.snapshots.delete(key)
    cache.snapshots.set(key, snapshot)
  } else {
    const view = await deps.computeState(gdir, state)
    exportRevision = `${groupKey}@${state.last_seq}@${view.viewRevision}@${++cache.counter}`
    const slug = state.group_id!.replace(/[^A-Za-z0-9_-]+/g, '-')
    const markdown = req.format === 'markdown'
    const suggestedName = `project-group-${slug}.${markdown ? 'md' : 'html'}`
    const mimeType = markdown ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8'
    const content = markdown ? exportMarkdown(view) : exportStandaloneHtml(view)
    const overhead = serializedBytes({
      ok: true, suggestedName, mimeType, content: '', totalChunks: content.length + 1,
      chunkIndex: content.length, exportRevision,
    })
    const capacity = RPC_BUDGET_BYTES - overhead - 1
    if (capacity < 6) throw conflictError('Export metadata exceeds the response size limit.')
    const chunkSize = req.chunkSize ?? capacity
    if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw deps.invalidParams('Invalid export chunk size')
    const chunks = splitJsonStringChunks(content, Math.min(capacity, Math.max(6, chunkSize)))
    let end = 0
    const chunkEnds = chunks.map((chunk) => (end += chunk.length))
    snapshot = { groupKey, expiresAt: Date.now() + EXPORT_TTL_MS, suggestedName, mimeType, content, chunkEnds }
    if (chunkEnds.length > 1) {
      cache.snapshots.set(cacheKey(exportRevision), snapshot)
      if (cache.snapshots.size > EXPORT_CACHE_LIMIT) {
        const oldest = cache.snapshots.keys().next().value!
        cache.snapshots.delete(oldest)
      }
    }
  }
  const { suggestedName, mimeType, content, chunkEnds } = snapshot
  if (chunkIndex >= chunkEnds.length) throw deps.invalidParams('Export chunk index is out of range')
  const output = {
    ok: true, suggestedName, mimeType, exportRevision, totalChunks: chunkEnds.length, chunkIndex,
    content: content.slice(chunkEnds[chunkIndex - 1] ?? 0, chunkEnds[chunkIndex]),
  }
  if (serializedBytes(output) >= RPC_BUDGET_BYTES) throw new Error('Export chunk exceeds the response size limit')
  return output
}
