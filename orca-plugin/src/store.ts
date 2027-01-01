/** Public barrel for the out-of-tree events.jsonl store, reducer, locking, and exporters. */
export {
  canonicalWorkspaceRoot,
  canonicalWorkspaceRootAsync,
  computeGroupKey,
  defaultStateRoot,
  EVENTS_FILENAME,
  normalizeRisk,
  normalizeRole,
  POINTER_FILENAME,
  readWorkspacePointer,
  resolveGroupDir,
  safeRealpath,
  SCHEMA_VERSION,
  workspaceHash,
  writeWorkspacePointer,
  type ResolveGroupDirOptions,
  type WorkspacePointer,
} from './store/workspace'
export { computeUnreadCount, extractMentions, tokenizeMentions, type RichToken } from './store/mentions'
export { conflictError, GroupClosedError } from './store/lock'
export {
  appendDecisionResolve,
  appendEvent,
  clearGroupState,
  disbandGroup,
  readEvents,
  renameGroup,
  type AppendOptions,
  type AppendResult,
  type DecisionResolveResult,
  type DisbandOptions,
  type StreamEvent,
} from './store/stream'
export {
  capMessagesForBudget,
  emptyState,
  loadState,
  reduceEvents,
  RPC_BUDGET_BYTES,
  serializedBytes,
  splitJsonStringChunks,
} from './store/reducer'
export { exportMarkdown, exportStandaloneHtml } from './store/export'
export {
  ARCHIVE_DIRNAME,
  isSubGroupDir,
  listProjectGroups,
  ROOMS_DIRNAME,
  type ListProjectGroupsOptions,
} from './store/groups'
