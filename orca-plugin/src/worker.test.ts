import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { DisbandOutput, ExportArchiveOutput, GroupStateSnapshot, ResolveDecisionOutput, SendMessageOutput } from './protocol'
import { parseSshHostMap, resolveRemoteTarget, isValidSshTarget } from './remote'
import { defaultRunOrcaCli, resetInterruptThrottle } from './router'
import { appendEvent, exportMarkdown, loadState, POINTER_FILENAME, readEvents, resolveGroupDir, writeWorkspacePointer } from './store'
import * as main from './worker'

let worker: TestWorker | undefined
let tempRoot: string | undefined

afterEach(async () => {
  resetInterruptThrottle()
  main.setTestCliRunner(null)
  main.setTestSshRunner(null)
  if (worker) {
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
    worker = undefined
  }
  if (tempRoot && fs.existsSync(tempRoot)) {
    fs.rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = undefined
  }
})

async function seedGroup(groupDir: string, wsRoot: string): Promise<void> {
  await appendEvent(groupDir, 'group.init', {
    group_id: 'demo-g1',
    title: '核心模块改造',
    goal: '完成核心接口迁移',
    acceptance: '单测通过',
    risk: 'standard',
    lang: 'zh',
    workspace_root: wsRoot,
  })
  await appendEvent(groupDir, 'member.upsert', { id: 'boss', role: 'boss', name: '老板' })
  await appendEvent(groupDir, 'member.upsert', {
    id: 'owner', role: 'coordinator', name: '林深', agent: 'antigravity',
    dispatch_id: 'ctx_lead01', terminal_id: 'term_lead',
  })
  await appendEvent(groupDir, 'member.upsert', {
    id: 'w1', role: 'worker', name: '夏禾', agent: 'opencode', worktree: 'wt-core',
    dispatch_id: 'ctx_work01', terminal_id: 'term_w1', status: '工作中',
  })
  await appendEvent(groupDir, 'member.upsert', {
    id: 'w2', role: 'worker', name: '周予', agent: 'codex', worktree: 'wt-ui',
    terminal_id: 'term_w2', status: '待命',
  })
  await appendEvent(groupDir, 'decision.open', {
    decision_id: 'dec_merge',
    from: 'owner',
    title: '合入审批',
    text: '确认合入 wt-core？',
    options: ['确认合入', '退回修改'],
    gate_id: 'gate_99',
  })
}

function makeHost(wsRoot: string, stateRoot: string) {
  return mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws_1',
        branch: 'main',
        displayName: 'repo',
        terminals: [{ id: 'term_lead', title: 'Lead' }, { id: 'term_w1', title: 'Worker 1' }],
      },
      'workspace.list': {
        workspaces: [{ id: 'ws_1', kind: 'folder', name: 'repo', path: wsRoot, branch: 'main', hostId: 'local' }],
        truncated: false,
      },
      'agents.list': {
        agents: [
          { terminalId: 'term_w1', title: 'Worker 1', agent: 'opencode', state: 'working', stateStartedAt: 1000, sessionId: 'sess_w1' },
        ],
      },
      'terminal.list': { terminals: [], truncated: false },
      'terminal.focus': { focused: true },
      'editor.open': { opened: true },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true },
    },
    settings: {
      notifyOnDecision: true,
      notifyOnBlocked: true,
      autoCcCoordinator: true,
      stateRoot,
    },
  })
}

const cliOk = { ok: true, status: 'ok' as const, stdout: '{"ok":true}', stderr: '' }
const cliFail = { ok: false, status: 'failed' as const, stdout: '', stderr: 'not found' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function waitFor(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 2000
  while (!condition()) {
    assert.ok(Date.now() < deadline, message)
    await delay(10)
  }
}

const HAS_FLOCK_AND_PROC =
  process.platform !== 'win32' &&
  fs.existsSync('/usr/bin/flock') &&
  fs.existsSync(`/proc/${process.pid}/task/${process.pid}/children`)

const fallbackLockReadyAt = new Map<string, number>()

function fallbackLockPath(groupDir: string): string {
  const digest = crypto.createHash('sha1').update(fs.realpathSync(groupDir)).digest('hex').slice(0, 16)
  return path.join(os.tmpdir(), `dev-orchestration-group-${digest}.lock`)
}

async function holdGroupLock(groupDir: string): Promise<() => void> {
  if (HAS_FLOCK_AND_PROC) {
    const holder = spawn('/usr/bin/flock', ['-x', groupDir, '-c', 'echo ready; cat'], { stdio: ['pipe', 'pipe', 'ignore'] })
    await once(holder.stdout, 'data')
    return () => holder.stdin.end()
  }
  const lockPath = fallbackLockPath(groupDir)
  const fd = fs.openSync(lockPath, 'wx', 0o600)
  fallbackLockReadyAt.set(groupDir, Date.now() + 40)
  return () => {
    fallbackLockReadyAt.delete(groupDir)
    try {
      fs.closeSync(fd)
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // ignore
    }
  }
}

function waitingForGroupLock(groupDir: string): boolean {
  if (!HAS_FLOCK_AND_PROC) {
    const readyAt = fallbackLockReadyAt.get(groupDir)
    return readyAt !== undefined && Date.now() >= readyAt
  }
  const pids = fs.readFileSync(`/proc/${process.pid}/task/${process.pid}/children`, 'utf8').match(/\d+/g) ?? []
  return pids.some((pid) => {
    try {
      const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
      return args.includes('--exclusive') && args.includes(groupDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  })
}

function workspaceRow(id: string, workspacePath: string, hostId = 'local') {
  return { id, kind: 'folder', name: id, path: workspacePath, branch: 'main', hostId }
}

function workspaceContext(workspaceId: string) {
  return { workspaceId, branch: 'main', displayName: workspaceId, terminals: [] }
}

function assertResponseBudget(value: unknown): void {
  const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8')
  assert.ok(bytes < 720 * 1024, `response exceeds its 720 KiB ceiling: ${bytes} bytes`)
}

function isConflict(error: unknown): error is Error & { code: 'conflict' } {
  return error instanceof Error && 'code' in error && error.code === 'conflict'
}

test('worker routes @mentions via orchestration first, consolidates Coordinator CC, syncs gates, injects env hook, and disbands cleanly', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)

  const cliCalls: string[][] = []
  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })
  main.setTestCliRunner(async (args) => {
    cliCalls.push(args)
    if (args.includes('dispatch:ctx_work01')) return cliOk
    if (args.includes('gate_99')) return cliOk
    if (args.includes('dispatch:ctx_lead01')) return cliOk
    return cliFail
  })

  const st = (await worker.request('group.getState', { groupDir })) as GroupStateSnapshot
  assert.equal(st.group_id, 'demo-g1')
  assert.equal(st.members.length, 4)
  assert.ok(st.groupKey && st.groupKey.split('::')[1] === 'demo-g1')

  // 1. Direct @mention to w1 routes via orchestration send + a single Coordinator CC
  const sent1 = (await worker.request('group.sendMessage', {
    groupDir,
    text: '@夏禾 请补一条空值边界测试',
  })) as SendMessageOutput
  assert.equal(sent1.ok, true)
  assert.deepEqual(sent1.mentions, ['w1'])
  assert.equal(sent1.receipts[0].mode, 'orchestration')
  assert.equal(sent1.receipts[0].status, 'delivered')
  assert.ok(cliCalls.some((c) => c.includes('send') && c.includes('dispatch:ctx_work01') && c.includes('handoff')))

  // 2. Direct @mention to w2 (no dispatch_id) never hits the terminal; falls back to Coordinator
  const sendCallsBefore = host.calls.filter((c) => c.method === 'terminal.sendText').length
  const sent2 = (await worker.request('group.sendMessage', {
    groupDir,
    text: '@周予 看下按钮间距',
  })) as SendMessageOutput
  assert.equal(sent2.receipts[0].mode, 'fallback_coordinator')
  assert.equal(sent2.receipts[0].status, 'fallback')
  assert.equal(host.calls.filter((c) => c.method === 'terminal.sendText').length, sendCallsBefore)

  // 2b. Busy non-orchestration member receives no raw PTY keystrokes; falls back to Coordinator
  await appendEvent(groupDir, 'member.upsert', {
    id: 'w3', role: 'worker', name: '白露', agent: 'codex', terminal_id: 'term_w3', status: '工作中',
  })
  const sentBusy = (await worker.request('group.sendMessage', {
    groupDir,
    text: '@白露 顺便检查一下边界',
  })) as SendMessageOutput
  assert.equal(sentBusy.receipts[0].mode, 'fallback_coordinator')
  assert.equal(
    host.calls.filter((c) => c.method === 'terminal.sendText' && (c.params as { terminalId?: string })?.terminalId === 'term_w3').length,
    0
  )

  // 3. Decision card resolves idempotently and syncs Orca gate_99 exactly once with persisted status
  const gateCallsBefore = cliCalls.filter((c) => c.includes('gate-resolve') && c.includes('gate_99')).length
  const dec1 = (await worker.request('group.resolveDecision', {
    groupDir,
    decisionId: 'dec_merge',
    choice: '确认合入',
    note: '测试覆盖充分',
  })) as ResolveDecisionOutput
  assert.equal(dec1.idempotent, false)
  assert.equal(dec1.gateSynced, true)
  assert.equal(dec1.gateSyncStatus, 'synced')
  assert.ok(cliCalls.some((c) => c.includes('gate-resolve') && c.includes('gate_99')))

  const dec2 = (await worker.request('group.resolveDecision', {
    groupDir,
    decisionId: 'dec_merge',
    choice: '退回修改',
  })) as ResolveDecisionOutput
  assert.equal(dec2.idempotent, true)
  assert.equal(dec2.state.decisions[0].choice, '确认合入')
  assert.equal(dec2.gateSyncStatus, 'synced')
  assert.equal(cliCalls.filter((c) => c.includes('gate-resolve') && c.includes('gate_99')).length, gateCallsBefore + 1)

  // 4. Live agent.status.changed updates presence & triggers notification on blocked
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws_1',
    paneKey: 'pane_1',
    terminalId: 'term_w1',
    state: 'blocked',
    receivedAt: Date.now(),
  })
  assert.ok(host.callsOf('notifications.show').length >= 1)

  // 5. agent.launch.before hook injects DEV_ORCHESTRATION_GROUP_DIR & DEV_ORCHESTRATION_GROUP_ID
  const hookResult = await worker.hooks.fire('agent.launch.before', {
    agent: 'codex',
    workspaceId: 'ws_1',
    workspaceKind: 'folder',
    command: 'codex',
    env: { EXISTING: '1' },
  })
  assert.ok(hookResult && 'event' in hookResult)
  const nextEnv = (hookResult as { event: { env: Record<string, string> } }).event.env
  assert.equal(nextEnv.DEV_ORCHESTRATION_GROUP_DIR, groupDir)
  assert.equal(nextEnv.DEV_ORCHESTRATION_GROUP_ID, 'demo-g1')
  assert.equal(nextEnv.EXISTING, '1')

  // 6. Export HTML & Markdown + open wide tab + disband with targeted cleanup list
  const expHtml = (await worker.request('group.export', { groupDir, format: 'html' })) as ExportArchiveOutput
  assert.ok(expHtml.content.includes('@夏禾'))
  assert.equal(expHtml.suggestedName, 'project-group-demo-g1.html')
  assert.equal(expHtml.totalChunks, 1)
  assert.equal(expHtml.chunkIndex, 0)

  const opened = (await worker.request('group.openMainTab', { groupDir })) as { opened: boolean; path?: string }
  assert.equal(opened.opened, true)
  assert.equal(opened.path, POINTER_FILENAME)
  assert.ok(fs.existsSync(path.join(wsRoot, POINTER_FILENAME)))
  assert.ok(host.calls.some((c) => c.method === 'editor.open' && (c.params as { workspaceId?: string }).workspaceId === 'ws_1'))

  const disbanded = (await worker.request('group.disband', { groupDir, clearState: true, confirmed: true })) as DisbandOutput
  assert.equal(disbanded.disbanded, true)
  assert.equal(disbanded.cleared, true)
  assert.deepEqual(disbanded.dispatches, ['ctx_lead01', 'ctx_work01'])
  assert.deepEqual(disbanded.worktrees, ['wt-core', 'wt-ui'])
  assert.equal(fs.existsSync(path.join(wsRoot, POINTER_FILENAME)), false)
  assert.equal(fs.existsSync(path.join(groupDir, 'events.jsonl')), false)

  assert.ok(worker.posts.some((p) => p.event === 'group.changed'))
  assert.equal(worker.posts.some((p) => p.event === 'group.state'), false)

  assert.deepEqual(worker.refusals, [])
})

test('getState without groupDir resolves the focused workspace and calls agents.list with {}', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-resolve-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })
  main.setTestCliRunner(async () => cliFail)

  const st = (await worker.request('group.getState', {})) as GroupStateSnapshot
  assert.equal(st.group_id, 'demo-g1')
  assert.equal(st.group_dir, groupDir)

  const agentCalls = host.calls.filter((c) => c.method === 'agents.list')
  assert.ok(agentCalls.length >= 1)
  for (const c of agentCalls) {
    assert.equal((c.params as { workspaceId?: string })?.workspaceId, undefined)
  }

  const opened = (await worker.request('group.openMainTab', {})) as { opened: boolean; path?: string }
  assert.equal(opened.opened, true)
  assert.ok(host.calls.some((c) => c.method === 'editor.open' && (c.params as { workspaceId?: string }).workspaceId === 'ws_1'))
  assert.deepEqual(worker.refusals, [])
})

test('compound workspace IDs (`<uuid>::/abs/path`) resolve without guessing', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-compound-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)

  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: `repo-uuid::${wsRoot}`, branch: 'main', displayName: 'repo', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'list_ws_9', kind: 'worktree', name: 'repo', path: wsRoot, branch: 'main', hostId: 'local' }],
        truncated: false,
      },
      'agents.list': { agents: [] },
      'terminal.list': { terminals: [], truncated: false },
      'terminal.focus': { focused: true },
      'editor.open': { opened: true },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true },
    },
    settings: { stateRoot, autoCcCoordinator: true, notifyOnDecision: true, notifyOnBlocked: true },
  })
  worker = await mountWorker(main, { host })

  const st = (await worker.request('group.getState', {})) as GroupStateSnapshot
  assert.equal(st.group_id, 'demo-g1')
  assert.equal(st.group_dir, groupDir)
  assert.deepEqual(worker.refusals, [])
})

test('disbanded groups reject writes and stale expectedGroupKey raises a conflict', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-disband-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)
  await appendEvent(groupDir, 'group.disband', { by: 'boss', reason: 'done' })

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })
  main.setTestCliRunner(async () => cliOk)

  await assert.rejects(worker.request('group.sendMessage', { groupDir, text: 'hello after disband' }), /disbanded/)
  await assert.rejects(worker.request('group.resolveDecision', { groupDir, decisionId: 'dec_merge', choice: '确认合入' }), /disbanded|read-only/)
  await assert.rejects(worker.request('group.sendMessage', { groupDir, text: 'x', expectedGroupKey: 'stale::key::0' }), /conflict|identity/i)
})

test('at most ONE Coordinator delivery per boss message even with multiple unreachable mentions', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-cc-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })
  const leadCalls: string[][] = []
  main.setTestCliRunner(async (args) => {
    if (args.includes('dispatch:ctx_lead01')) {
      leadCalls.push(args)
      return cliOk
    }
    return cliFail
  })

  await worker.request('group.sendMessage', { groupDir, text: '@周予 看下按钮间距' })
  assert.equal(leadCalls.length, 1)
  assert.deepEqual(worker.refusals, [])
})

test('explicit @mention of the Coordinator is delivered exactly once (no direct + CC double-send)', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-ccmention-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })
  const leadCalls: string[][] = []
  main.setTestCliRunner(async (args) => {
    if (args.includes('dispatch:ctx_lead01')) {
      leadCalls.push(args)
      return cliOk
    }
    return cliFail
  })

  const sent = (await worker.request('group.sendMessage', { groupDir, text: '@林深 请复核' })) as SendMessageOutput
  assert.equal(sent.mentions[0], 'owner')
  assert.equal(leadCalls.length, 1)
  await appendEvent(groupDir, 'member.upsert', { id: 'owner', dispatch_id: 'run_012' })
  await appendEvent(groupDir, 'member.upsert', { id: 'alias', name: 'alias', dispatch_id: 'run:run_012' })
  const addressed: string[] = []
  main.setTestCliRunner(async (args) => {
    addressed.push(args[args.indexOf('--to') + 1])
    return cliFail
  })
  const aliasFirst = await worker.request('group.sendMessage', { groupDir, text: '@alias @林深 请复核' })
  assert.deepEqual(aliasFirst.mentions, ['alias', 'owner'])
  assert.deepEqual(addressed, ['run:run_012'])
  addressed.length = 0
  await worker.request('group.sendMessage', { groupDir, text: '@林深 @alias 请复核' })
  assert.deepEqual(addressed, ['run:run_012'])
  assert.deepEqual(worker.refusals, [])
})

test('rapid boss messages coalesce into the urgent queue after the interrupt throttle fills', async () => {
  resetInterruptThrottle()
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-throttle-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })
  const targetCalls: string[][] = []
  main.setTestCliRunner(async (args) => {
    if (args.includes('dispatch:ctx_work01')) {
      targetCalls.push(args)
      return cliOk
    }
    return cliFail
  })

  for (const text of ['@夏禾 第一条', '@夏禾 第二条', '@夏禾 第三条']) {
    await worker.request('group.sendMessage', { groupDir, text })
  }
  const interrupts = targetCalls.filter((c) => c.includes('--interrupt'))
  const queued = targetCalls.filter((c) => !c.includes('--interrupt') && c.includes('--priority') && c.includes('urgent'))
  assert.equal(interrupts.length, 2)
  assert.equal(queued.length, 1)
  resetInterruptThrottle()
  assert.deepEqual(worker.refusals, [])
})

test('global env override never shadows an unrelated local workspace, and a later workspace.changed wins', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-env-'))
  const wsA = path.join(tempRoot, 'a')
  const wsB = path.join(tempRoot, 'b')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsA, { recursive: true })
  fs.mkdirSync(wsB, { recursive: true })
  const gdirA = resolveGroupDir(wsA, { stateRoot })!
  const gdirB = resolveGroupDir(wsB, { stateRoot })!
  await seedGroup(gdirA, wsA)
  await appendEvent(gdirB, 'group.init', { group_id: 'demo-b', title: 'B', risk: 'low', lang: 'zh', workspace_root: wsB })
  await appendEvent(gdirB, 'member.upsert', { id: 'boss', role: 'boss', name: '老板' })

  const envDir = path.join(tempRoot, 'env-group')
  const prevEnv = process.env.DEV_ORCHESTRATION_GROUP_DIR
  process.env.DEV_ORCHESTRATION_GROUP_DIR = envDir

  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws_1', branch: 'main', displayName: 'repo', terminals: [] },
      'workspace.list': { workspaces: [{ id: 'ws_1', kind: 'folder', name: 'repo', path: wsA, branch: 'main', hostId: 'local' }], truncated: false },
      'agents.list': { agents: [] },
      'terminal.list': { terminals: [], truncated: false },
      'terminal.focus': { focused: true },
      'editor.open': { opened: true },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true },
    },
    settings: { stateRoot, autoCcCoordinator: true, notifyOnDecision: true, notifyOnBlocked: true },
  })
  worker = await mountWorker(main, { host })
  try {
    const st = (await worker.request('group.getState', {})) as GroupStateSnapshot
    assert.equal(st.group_id, 'demo-g1')
    assert.notEqual(st.group_dir, envDir)

    // Switch to workspace B.
    host.respond('workspace.readContext', { workspaceId: 'ws_2', branch: 'main', displayName: 'repo-b', terminals: [] })
    host.respond('workspace.list', { workspaces: [{ id: 'ws_2', kind: 'folder', name: 'repo-b', path: wsB, branch: 'main', hostId: 'local' }], truncated: false })
    await worker.emit('workspace.changed', { context: { workspaceId: 'ws_2', branch: 'main', displayName: 'repo-b', terminals: [] } })
    const stB = (await worker.request('group.getState', {})) as GroupStateSnapshot
    assert.equal(stB.group_id, 'demo-b')
    assert.deepEqual(worker.refusals, [])
  } finally {
    if (prevEnv) process.env.DEV_ORCHESTRATION_GROUP_DIR = prevEnv
    else delete process.env.DEV_ORCHESTRATION_GROUP_DIR
  }
})

test('defaultRunOrcaCli requires valid JSON with ok:true (empty/non-JSON stdout is not success)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-cli-'))
  const okScript = path.join(tmp, 'ok-cli')
  fs.writeFileSync(okScript, '#!/bin/sh\necho \'{"ok":true}\'\n', { mode: 0o755 })
  const emptyScript = path.join(tmp, 'empty-cli')
  fs.writeFileSync(emptyScript, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const nonJsonScript = path.join(tmp, 'nonjson-cli')
  fs.writeFileSync(nonJsonScript, '#!/bin/sh\necho hello\n', { mode: 0o755 })

  const prev = process.env.ORCA_CLI_COMMAND
  try {
    process.env.ORCA_CLI_COMMAND = okScript
    const ok = await defaultRunOrcaCli(['--json'])
    assert.equal(ok.ok, true)
    assert.equal(ok.status, 'ok')

    process.env.ORCA_CLI_COMMAND = emptyScript
    const empty = await defaultRunOrcaCli(['--json'])
    assert.equal(empty.ok, false)
    assert.equal(empty.status, 'unknown')

    process.env.ORCA_CLI_COMMAND = nonJsonScript
    const nonJson = await defaultRunOrcaCli(['--json'])
    assert.equal(nonJson.ok, false)
    assert.equal(nonJson.status, 'unknown')
  } finally {
    if (prev) process.env.ORCA_CLI_COMMAND = prev
    else delete process.env.ORCA_CLI_COMMAND
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('clearing a separate group does not break the focused group (per-binding watchers)', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-multi-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDirB = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDirB, wsRoot)
  const groupDirC = path.join(stateRoot, 'groups', 'cafe01234567')
  await appendEvent(groupDirC, 'group.init', { group_id: 'demo-c', title: 'C', risk: 'low', lang: 'zh', workspace_root: wsRoot })
  await appendEvent(groupDirC, 'member.upsert', { id: 'boss', role: 'boss', name: '老板' })
  writeWorkspacePointer(wsRoot, groupDirC, 'demo-c', 'C')

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })
  main.setTestCliRunner(async () => cliOk)

  const stB = (await worker.request('group.getState', {})) as GroupStateSnapshot
  assert.equal(stB.group_id, 'demo-g1')

  const editor = await worker.request('group.getState', { groupDir: groupDirC })
  assert.equal(editor.group_id, 'demo-c')
  const before = worker.posts.length
  await appendEvent(groupDirC, 'msg.post', { from: 'boss', text: 'External editor message' })
  await waitFor(() => worker!.posts.slice(before).some((post) => {
    const payload = post.payload as { groupKey?: string; kind?: string }
    return payload.groupKey === editor.groupKey && payload.kind === 'content'
  }), 'editor binding did not receive an external append')

  const dis = (await worker.request('group.disband', { groupDir: groupDirC, clearState: true, confirmed: true })) as DisbandOutput
  assert.equal(dis.cleared, true)

  const stB2 = (await worker.request('group.getState', {})) as GroupStateSnapshot
  assert.equal(stB2.group_id, 'demo-g1')
  await assert.rejects(worker.request('group.disband', { clearState: true }), /explicit confirmation/)
  assert.equal(loadState(groupDirB).active, true)

  const cleared = await worker.request('group.disband', { clearState: true, confirmed: true })
  assert.equal(cleared.cleared, true)
  assert.equal(fs.existsSync(path.join(groupDirB, 'events.jsonl')), false)
  const afterClear = worker.posts.length
  await appendEvent(groupDirB, 'group.init', { group_id: 'reinitialized', workspace_root: wsRoot })
  const latest = loadState(groupDirB)
  await waitFor(() => worker!.posts.slice(afterClear).some((post) => {
    return (post.payload as { groupKey?: string }).groupKey === latest.groupKey
  }), 'focused workspace did not receive group reinitialization')
  const launch = await worker.hooks.fire('agent.launch.before', {
    workspaceId: 'ws_1', workspaceKind: 'folder', agent: 'codex', command: 'codex', env: {},
  })
  assert.equal(launch.kind === 'continue' && launch.event.env.DEV_ORCHESTRATION_GROUP_ID, 'reinitialized')
  assert.deepEqual(worker.refusals, [])
})

test('1050-message pages, write responses, and escaped exports stay within the serialized byte budget', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-big-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await appendEvent(groupDir, 'group.init', { group_id: 'big-1', title: 'Big', risk: 'low', lang: 'zh', workspace_root: wsRoot })
  await appendEvent(groupDir, 'member.upsert', { id: 'boss', role: 'boss', name: '老板' })
  await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })

  // Seed 1050 messages directly (~990B each) to avoid 1050 flock round-trips.
  const filler = '\\'.repeat(555)
  let buf = ''
  for (let i = 0; i < 1050; i++) {
    const evt = { v: 1, seq: 4 + i, id: `evt_big_${i}`, ts: Date.now(), type: 'msg.post', data: { from: 'w1', text: `${i} ${filler}` } }
    buf += `${JSON.stringify(evt)}\n`
  }
  fs.appendFileSync(path.join(groupDir, 'events.jsonl'), buf)
  await appendEvent(groupDir, 'decision.open', { decision_id: 'large-decision', title: 'Large group', options: ['yes'] })

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })

  const st = await worker.request('group.getState', { limit: 1050 })
  assertResponseBudget(st)
  assert.equal(st.hasMoreMessages, true)
  assert.equal(st.earliestLoadedSeq, st.messages[0].seq)
  assert.ok(st.earliestLoadedSeq! > 3)
  const older = await worker.request('group.getState', { limit: 1050, beforeSeq: st.earliestLoadedSeq! })
  assertResponseBudget(older)
  assert.equal(older.messages.at(-1)?.seq, st.earliestLoadedSeq! - 1)

  const beforeRename = exportMarkdown(loadState(groupDir))
  const first = await worker.request('group.export', { format: 'markdown', chunkSize: 2 * 1024 * 1024 })
  assertResponseBudget(first)
  assert.ok(first.totalChunks > 1)
  await assert.rejects(worker.request('group.export', { format: 'markdown', chunkIndex: 1 }), isConflict)
  await assert.rejects(worker.request('group.export', { format: 'markdown', chunkIndex: 1, expectedExportRevision: 'expired' }), isConflict)

  await appendEvent(groupDir, 'member.upsert', { id: 'w1', name: 'Renamed mid-export' })
  const parts = [first.content]
  for (let index = 1; index < first.totalChunks; index++) {
    const part: ExportArchiveOutput = await worker.request('group.export', { format: 'markdown', chunkIndex: index, expectedExportRevision: first.exportRevision })
    assertResponseBudget(part)
    assert.equal(part.exportRevision, first.exportRevision)
    assert.equal(part.chunkIndex, index)
    assert.equal(part.totalChunks, first.totalChunks)
    parts.push(part.content)
  }
  assert.ok(parts.join('') === beforeRename, 'chunked export does not match the original snapshot')
  const afterRename = await worker.request('group.export', { format: 'markdown' })
  assert.notEqual(afterRename.exportRevision, first.exportRevision)
  assert.match(afterRename.content, /Renamed mid-export/)

  const sent = await worker.request('group.sendMessage', { text: 'Latest' })
  const resolved = await worker.request('group.resolveDecision', { decisionId: 'large-decision', choice: 'yes' })
  const disbanded = await worker.request('group.disband', {})
  for (const result of [sent, resolved, disbanded]) {
    assertResponseBudget(result)
    assert.equal(result.state.hasMoreMessages, true)
    assert.equal(result.state.earliestLoadedSeq, result.state.messages[0].seq)
  }
  assert.deepEqual(worker.refusals, [])
})

test('markRead rejects NaN, non-integers, negatives, and non-numbers', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-mark-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })

  await assert.rejects(worker.request('group.markRead', { seq: 'abc' as unknown as number }), /invalid_params|safe integer/)
  await assert.rejects(worker.request('group.markRead', { seq: NaN }), /invalid_params|safe integer/)
  await assert.rejects(worker.request('group.markRead', { seq: -1 }), /invalid_params|safe integer/)
  await assert.rejects(worker.request('group.markRead', { seq: 1.5 }), /invalid_params|safe integer/)
  assert.deepEqual(worker.refusals, [])
})

test('write RPCs and confirmed palette disband pin the initial instance when a key is omitted', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-swap-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot)
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)
  worker = await mountWorker(main, { host: makeHost(wsRoot, stateRoot) })
  main.setTestCliRunner(async () => cliOk)
  await worker.request('group.getState', {})

  const stream = path.join(groupDir, 'events.jsonl')
  const original = fs.readFileSync(stream, 'utf8')
  const operations = [
    () => worker!.request('group.sendMessage', { text: 'Original group only' }),
    () => worker!.request('group.resolveDecision', { decisionId: 'dec_merge', choice: '确认合入' }),
    () => worker!.request('group.disband', {}),
    () => worker!.command('group.disband', { confirmed: true }),
  ]
  for (const [index, run] of operations.entries()) {
    fs.writeFileSync(stream, original)
    const release = await holdGroupLock(groupDir)
    const refused = assert.rejects(run(), (error) => isConflict(error) && /identity/.test(error.message))
    const originalInit = readEvents(groupDir)[0]
    const replacement = original.replace(originalInit.id, `new_init_${index}`).replace('demo-g1', 'replacement')
    try {
      await waitFor(() => waitingForGroupLock(groupDir), 'worker never reached the stream lock')
      fs.writeFileSync(stream, replacement)
    } finally {
      release()
    }
    await refused
    assert.equal(fs.readFileSync(stream, 'utf8'), replacement)
  }
})

test('disband waits for the clear lock and a late gate completion appends neither sync nor receipt', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-delayed-gate-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot)
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)
  worker = await mountWorker(main, { host: makeHost(wsRoot, stateRoot) })
  const gateEntered = deferred<void>()
  const finishGate = deferred<typeof cliOk>()
  const calls: string[][] = []
  main.setTestCliRunner(async (args) => {
    calls.push(args)
    if (args.includes('gate-resolve')) {
      gateEntered.resolve()
      return finishGate.promise
    }
    return cliOk
  })

  const resolving = worker.request('group.resolveDecision', { decisionId: 'dec_merge', choice: '确认合入' })
  await gateEntered.promise
  await worker.request('group.disband', {})
  finishGate.resolve(cliOk)
  const result = await resolving
  const stream = path.join(groupDir, 'events.jsonl')
  assert.equal(result.state.disbanded, true)
  assert.equal(result.gateSyncStatus, 'none')
  assert.equal(calls.length, 1)
  assert.deepEqual(readEvents(groupDir).slice(-2).map((event) => event.type), ['decision.resolve', 'group.disband'])

  const release = await holdGroupLock(groupDir)
  const pending = worker.request('group.disband', { clearState: true, confirmed: true })
  try {
    await waitFor(() => waitingForGroupLock(groupDir), 'clear did not wait for the exclusive stream lock')
    assert.equal(fs.existsSync(stream), true)
    assert.equal(loadState(groupDir).disbanded, true)
  } finally {
    release()
  }
  assert.equal((await pending).cleared, true)
  assert.equal(fs.existsSync(stream), false)
})

test('exact and cached remote workspace identities beat a local row at the same path', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-remote-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot)
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await seedGroup(groupDir, wsRoot)
  const host = makeHost(wsRoot, stateRoot)
  const remote = `remote-uuid::${wsRoot}`
  host.respond('workspace.list', { workspaces: [
    workspaceRow('ws_1', wsRoot), workspaceRow('remote-list', wsRoot, 'ssh:remote'),
    workspaceRow('wsl-list', '//wsl.localhost/Ubuntu/project'),
  ], truncated: false })
  const mounted = await mountWorker(main, { host })
  worker = mounted
  main.setTestCliRunner(async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return { ok: true, status: 'ok', stdout: JSON.stringify({ ok: true, result: { hosts: [{ kind: 'ssh', id: 'remote', name: 'remote-box' }] } }), stderr: '' }
    }
    return { ok: false, status: 'failed', stdout: '', stderr: 'unexpected cli' }
  })
  main.setTestSshRunner(async () => ({ ok: false, stdout: '', stderr: 'ssh connection refused' }))
  await mounted.request('group.getState', {})
  await mounted.emit('workspace.created', { workspaceId: remote, workspaceListId: 'remote-list', path: wsRoot, kind: 'folder', branch: 'main' })

  for (const id of [remote, 'remote-list', `unknown-uuid::${wsRoot}`, 'wsl-list']) {
    const launch = await mounted.hooks.fire('agent.launch.before', {
      workspaceId: id, workspaceKind: 'folder', agent: 'codex', command: 'codex', env: {},
    })
    assert.equal(launch.kind, 'continue')
    if (launch.kind === 'continue') assert.deepEqual(launch.event.env, {})
    await mounted.emit('workspace.changed', { context: workspaceContext(id) })
    const state = await mounted.request('group.getState', {})
    assert.equal(state.groupKey, null)
    assert.ok(state.workspaceError, `expected workspaceError for ${id}`)
    if (id === remote || id === 'remote-list') {
      assert.match(state.workspaceError!, /sshHostMap/)
    }
    await mounted.emit('workspace.changed', { context: workspaceContext('ws_1') })
  }
})

test('SSH remote bridge syncs state, routes @mentions and gates to paired environment, writes remote pointer, and clears cleanly', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-ssh-ok-'))
  const stateRoot = path.join(tempRoot, 'state')
  const remoteWs = '/home/zhao/dev/demo-app'
  const remoteGroupDir = '/home/zhao/.local/state/dev-orchestration/groups/abcdef123456'
  const initEvt = {
    v: 1, seq: 1, id: 'evt_init1', ts: 1000, type: 'group.init',
    data: { group_id: 'ssh-g1', title: '远端联调群', goal: '打通 SSH', acceptance: '全部通过', risk: 'standard', lang: 'zh', workspace_root: remoteWs },
  }
  const bossEvt = { v: 1, seq: 2, id: 'evt_b1', ts: 1001, type: 'member.upsert', data: { id: 'boss', role: 'boss', name: '老板' } }
  const leadEvt = {
    v: 1, seq: 3, id: 'evt_l1', ts: 1002, type: 'member.upsert',
    data: { id: 'owner', role: 'coordinator', name: '林深', agent: 'antigravity', dispatch_id: 'ctx_lead_r', terminal_id: 'term_r_lead' },
  }
  const decEvt = {
    v: 1, seq: 4, id: 'evt_d1', ts: 1003, type: 'decision.open',
    data: { decision_id: 'dec_r1', from: 'owner', title: '远端发布', text: '是否部署？', options: ['立即部署', '暂缓'], gate_id: 'gate_r1' },
  }
  const remoteEvents: Array<Record<string, unknown>> = [initEvt, bossEvt, leadEvt, decEvt]
  const remoteKey = `${remoteGroupDir}::ssh-g1::evt_init1`
  let remoteDisbanded = false
  let pointerWritten: Record<string, unknown> | null = null
  const sshTargetsUsed: string[] = []
  const cliCalls: string[][] = []
  const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>').toString('base64')

  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws_remote', branch: 'main', displayName: 'demo-app', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'ws_remote', kind: 'worktree', name: 'demo-app', path: remoteWs, branch: 'main', hostId: 'ssh:ssh-123' }],
        truncated: false,
      },
      'agents.list': { agents: [] },
      'terminal.list': { terminals: [], truncated: false },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true },
    },
    settings: {
      stateRoot,
      sshHostMap: JSON.stringify({ 'myUbuntu-1': { ssh: 'ubuntu-alias', environment: 'myUbuntu-1' } }),
    },
  })

  const mounted = await mountWorker(main, { host })
  worker = mounted
  main.setTestCliRunner(async (args) => {
    cliCalls.push(args)
    if (args[0] === 'host' && args[1] === 'list') {
      return {
        ok: true,
        status: 'ok',
        stdout: JSON.stringify({
          ok: true,
          result: {
            hosts: [
              { kind: 'local', id: 'local', name: 'this machine' },
              { kind: 'ssh', id: 'ssh-123', name: 'myUbuntu-1', connected: true },
              { kind: 'environment', id: 'env-123', name: 'myUbuntu-1', platform: 'linux' },
            ],
          },
        }),
        stderr: '',
      }
    }
    if (args[0] === 'orchestration' && (args[1] === 'send' || args[1] === 'gate-resolve')) {
      return { ok: true, status: 'ok', stdout: JSON.stringify({ ok: true }), stderr: '' }
    }
    return { ok: false, status: 'failed', stdout: '', stderr: 'unexpected cli' }
  })

  main.setTestSshRunner(async (target, _cmd, stdinJson) => {
    sshTargetsUsed.push(target)
    const req = JSON.parse(stdinJson) as Record<string, unknown>
    const op = req.op
    if (op === 'resolve_and_sync') {
      const sig = `v:${remoteEvents.length}:${remoteDisbanded}`
      const changed = req.prev_sig !== sig
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          canonicalRoot: remoteWs,
          groupDir: remoteGroupDir,
          sig,
          exists: remoteEvents.length > 0,
          changed,
          eventsContent: changed ? remoteEvents.map((e) => JSON.stringify(e)).join('\n') + '\n' : undefined,
          avatarNames: ['gc-ssh-g1-owner.svg'],
          avatars: (req.known_avatars as string[] || []).includes('gc-ssh-g1-owner.svg') ? undefined : { 'gc-ssh-g1-owner.svg': svgB64 },
          remoteGroupKey: remoteEvents.length > 0 ? remoteKey : null,
          groupId: remoteEvents.length > 0 ? 'ssh-g1' : null,
          initEventId: remoteEvents.length > 0 ? 'evt_init1' : null,
        }),
        stderr: '',
      }
    }
    if (op === 'stat') {
      return {
        ok: true,
        stdout: JSON.stringify({ ok: true, canonicalRoot: remoteWs, groupDir: remoteGroupDir, sig: `v:${remoteEvents.length}:${remoteDisbanded}`, exists: remoteEvents.length > 0 }),
        stderr: '',
      }
    }
    if (op === 'append_event') {
      assert.equal(req.expected_group_key, remoteKey)
      const evt = { v: 1, seq: remoteEvents.length + 1, id: `evt_r${remoteEvents.length + 1}`, ts: 2000 + remoteEvents.length, type: req.type, data: req.data }
      remoteEvents.push(evt)
      return { ok: true, stdout: JSON.stringify({ ok: true, idempotent: false, event: evt, remoteGroupKey: remoteKey }), stderr: '' }
    }
    if (op === 'resolve_decision') {
      assert.equal(req.expected_group_key, remoteKey)
      const evt = { v: 1, seq: remoteEvents.length + 1, id: `evt_rd${remoteEvents.length + 1}`, ts: 2100, type: 'decision.resolve', data: { decision_id: req.decision_id, choice: req.choice, by: req.by, note: req.note, gate_id: req.gate_id } }
      remoteEvents.push(evt)
      return { ok: true, stdout: JSON.stringify({ ok: true, idempotent: false, choice: req.choice, note: req.note || null, remoteGroupKey: remoteKey }), stderr: '' }
    }
    if (op === 'write_pointer') {
      pointerWritten = req
      return { ok: true, stdout: JSON.stringify({ ok: true, pointerPath: `${remoteWs}/${POINTER_FILENAME}` }), stderr: '' }
    }
    if (op === 'disband') {
      assert.equal(req.expected_group_key, remoteKey)
      remoteDisbanded = true
      if (req.clear_state) remoteEvents.length = 0
      else remoteEvents.push({ v: 1, seq: remoteEvents.length + 1, id: 'evt_disband', ts: 2500, type: 'group.disband', data: req.data })
      return { ok: true, stdout: JSON.stringify({ ok: true, cleared: Boolean(req.clear_state), remoteGroupKey: remoteKey }), stderr: '' }
    }
    return { ok: false, stdout: '', stderr: `unknown op ${String(op)}` }
  })

  // Force resync with test runners installed.
  await mounted.emit('workspace.changed', { context: workspaceContext('ws_remote') })
  const state = await mounted.request('group.getState', {})
  assert.equal(state.group_id, 'ssh-g1')
  assert.equal(state.workspaceError, null)
  assert.ok(sshTargetsUsed.every((t) => t === 'ubuntu-alias'))

  // Custom editor lookup by remote groupDir works without touching local fs.
  const editorState = await mounted.request('group.getState', { groupDir: remoteGroupDir })
  assert.equal(editorState.group_id, 'ssh-g1')

  // agent.launch.before injects remote groupDir and group_id (fast path).
  const launch = await mounted.hooks.fire('agent.launch.before', {
    workspaceId: 'ws_remote', workspaceKind: 'worktree', agent: 'codex', command: 'codex', env: {},
  })
  assert.equal(launch.kind, 'continue')
  if (launch.kind === 'continue') {
    assert.equal(launch.event.env.DEV_ORCHESTRATION_GROUP_DIR, remoteGroupDir)
    assert.equal(launch.event.env.DEV_ORCHESTRATION_GROUP_ID, 'ssh-g1')
  }

  // Send message routes via --environment myUbuntu-1 and persists receipt remotely.
  const sent = await mounted.request('group.sendMessage', { text: '@林深 看下远端构建' }) as SendMessageOutput
  assert.equal(sent.ok, true)
  const sendCall = cliCalls.find((c) => c[0] === 'orchestration' && c[1] === 'send')
  assert.ok(sendCall)
  assert.equal(sendCall![sendCall!.indexOf('--environment') + 1], 'myUbuntu-1')

  // Resolve decision syncs gate with --environment myUbuntu-1.
  const resolved = await mounted.request('group.resolveDecision', { decisionId: 'dec_r1', choice: '立即部署' }) as ResolveDecisionOutput
  assert.equal(resolved.gateSynced, true)
  const gateCall = cliCalls.find((c) => c[0] === 'orchestration' && c[1] === 'gate-resolve')
  assert.ok(gateCall)
  assert.equal(gateCall![gateCall!.indexOf('--environment') + 1], 'myUbuntu-1')

  // Wide tab pointer writes remotely and opens editor.
  const opened = await mounted.request('group.openMainTab', {})
  assert.equal(opened.opened, true)
  assert.equal((pointerWritten as Record<string, unknown> | null)?.workspace_root, remoteWs)
  assert.equal((pointerWritten as Record<string, unknown> | null)?.group_dir, remoteGroupDir)

  // Disband clears remote and local cache and hints --environment myUbuntu-1.
  const disbanded = await mounted.request('group.disband', { clearState: true, confirmed: true }) as DisbandOutput
  assert.equal(disbanded.cleared, true)
  assert.equal(remoteEvents.length, 0)

  // SSH target validation & sshHostMap parser reject unsafe option-like targets.
  assert.equal(isValidSshTarget('-oProxyCommand=evil'), false)
  assert.equal(isValidSshTarget('user@my-host.local'), true)
  const parsedMap = parseSshHostMap('{"myUbuntu-1":"my-alias","bad":123}')
  assert.deepEqual(parsedMap, { 'myUbuntu-1': { ssh: 'my-alias' } })
  const badRes = resolveRemoteTarget('ssh:id', [{ kind: 'ssh', id: 'id', name: '-bad-host' }], {})
  assert.equal(badRes.target, null)
})

test('remote paired environment worktree resolves when workspace.list omits remote rows or uses multi-segment IDs', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-paired-env-'))
  const localWs = path.join(tempRoot, 'local-repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(localWs)
  const remoteWs = '/home/zhao/开发/营销agent'
  const remoteWtId = `4b31cd4d::${remoteWs}`
  const remoteGroupDir = '/home/zhao/.local/state/dev-orchestration/groups/deadbeef1234'
  const initEvt = {
    v: 1, seq: 1, id: 'evt_p1', ts: 1000, type: 'group.init',
    data: { group_id: 'mkt-1', title: '营销agent', workspace_root: remoteWs, lang: 'zh', risk: 'standard' },
  }
  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: `runtime:env-1::${remoteWtId}`, branch: 'main', displayName: 'main', terminals: [] },
      // Simulate Orca workspace.list returning only local rows (missing the paired runtime's worktrees).
      'workspace.list': {
        workspaces: [
          workspaceRow('local_1', localWs),
          workspaceRow('local_2', path.join(tempRoot, 'other')),
        ],
        truncated: false,
      },
      'agents.list': { agents: [] },
      'terminal.list': { terminals: [], truncated: false },
      'statusBar.update': { ok: true },
    },
    settings: { stateRoot },
  })
  const mounted = await mountWorker(main, { host })
  worker = mounted
  main.setTestCliRunner(async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return {
        ok: true, status: 'ok', stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            hosts: [
              { kind: 'local', id: 'local', name: 'this machine' },
              { kind: 'environment', id: 'env-1', name: 'myUbuntu-1', platform: 'linux' },
            ],
          },
        }),
      }
    }
    if (args[0] === 'worktree' && args[1] === 'list' && args.includes('myUbuntu-1')) {
      return {
        ok: true, status: 'ok', stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              { id: remoteWtId, instanceId: 'inst-1', identity: { key: 'wt2:local:inst-1' }, path: remoteWs, branch: 'refs/heads/main', displayName: 'main' },
            ],
          },
        }),
      }
    }
    return { ok: false, status: 'failed', stdout: '', stderr: 'unexpected' }
  })
  main.setTestSshRunner(async (target, _cmd, stdinJson) => {
    assert.equal(target, 'myUbuntu-1')
    const req = JSON.parse(stdinJson) as Record<string, unknown>
    if (req.op === 'resolve_and_sync') {
      return {
        ok: true, stderr: '',
        stdout: JSON.stringify({
          ok: true, canonicalRoot: remoteWs, groupDir: remoteGroupDir, sig: 's1', exists: true, changed: true,
          eventsContent: `${JSON.stringify(initEvt)}\n`, avatarNames: [], remoteGroupKey: `${remoteGroupDir}::mkt-1::evt_p1`,
          groupId: 'mkt-1', initEventId: 'evt_p1',
        }),
      }
    }
    return { ok: true, stderr: '', stdout: JSON.stringify({ ok: true, canonicalRoot: remoteWs, groupDir: remoteGroupDir, sig: 's1', exists: true }) }
  })

  await mounted.emit('workspace.changed', {
    context: { workspaceId: `runtime:env-1::${remoteWtId}`, branch: 'main', displayName: 'main', terminals: [] },
  })
  const state = await mounted.request('group.getState', {})
  assert.equal(state.workspaceError, null)
  assert.equal(state.group_id, 'mkt-1')
  assert.equal(state.title, '营销agent')

  // Sibling worktree of the same remote repo hits warm cache immediately with zero extra SSH calls within cooldown.
  let sshCallsAfterWarm = 0
  main.setTestSshRunner(async () => {
    sshCallsAfterWarm++
    return { ok: true, stderr: '', stdout: JSON.stringify({ ok: true, canonicalRoot: remoteWs, groupDir: remoteGroupDir, sig: 's1', exists: true, changed: false, avatarNames: [] }) }
  })
  await mounted.emit('workspace.changed', {
    context: { workspaceId: `4b31cd4d::/home/zhao/orca/workspaces/营销agent/wt-visual`, branch: 'wt-visual', displayName: 'wt-visual', terminals: [] },
  })
  const siblingState = await mounted.request('group.getState', {})
  assert.equal(siblingState.group_id, 'mkt-1')
  assert.equal(sshCallsAfterWarm, 0)

  // Regression: when only ONE local row is on branch `main`, a remote 2-segment ID on `main` (different path or different repo UUID at same path) must NOT be hijacked by local row!
  const localMainId = `5049defe::${localWs}`
  const remoteSamePathId = `439a0b57::${localWs}`
  const remoteOtherPath = '/home/zhao/remote-only-app'
  const remoteOtherId = `9999aaaa::${remoteOtherPath}`
  const remoteOtherGroupDir = '/home/zhao/.local/state/dev-orchestration/groups/aaaa11112222'
  await seedGroup(resolveGroupDir(localWs, { stateRoot })!, localWs)
  host.respond('workspace.list', {
    workspaces: [
      { id: localMainId, kind: 'worktree', name: 'main', path: localWs, branch: 'main', hostId: 'local' },
      { id: 'local_other', kind: 'worktree', name: 'feature', path: path.join(tempRoot, 'other'), branch: 'feature', hostId: 'local' },
    ],
    truncated: false,
  })
  main.setTestCliRunner(async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return {
        ok: true, status: 'ok', stderr: '',
        stdout: JSON.stringify({ ok: true, result: { hosts: [{ kind: 'local', id: 'local', name: 'this machine' }, { kind: 'environment', id: 'env-1', name: 'myUbuntu-1', platform: 'linux' }] } }),
      }
    }
    if (args[0] === 'worktree' && args[1] === 'list' && args.includes('myUbuntu-1')) {
      return {
        ok: true, status: 'ok', stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              { id: remoteOtherId, instanceId: 'inst-2', identity: { key: 'wt2:local:inst-2' }, path: remoteOtherPath, branch: 'refs/heads/main', displayName: 'main' },
              { id: remoteSamePathId, instanceId: 'inst-3', identity: { key: 'wt2:local:inst-3' }, path: localWs, branch: 'refs/heads/main', displayName: 'main' },
            ],
          },
        }),
      }
    }
    return { ok: false, status: 'failed', stdout: '', stderr: 'unexpected' }
  })
  main.setTestSshRunner(async (_target, _cmd, stdinJson) => {
    const req = JSON.parse(stdinJson) as Record<string, unknown>
    const ws = String(req.workspace_path || '')
    const isOther = ws === remoteOtherPath
    const gid = isOther ? 'remote-other-grp' : 'remote-samepath-grp'
    const gdir = isOther ? remoteOtherGroupDir : '/home/zhao/.local/state/dev-orchestration/groups/bbbb33334444'
    const evt = { v: 1, seq: 1, id: `evt_${gid}`, ts: 2000, type: 'group.init', data: { group_id: gid, title: gid, workspace_root: ws, lang: 'zh', risk: 'standard' } }
    return {
      ok: true, stderr: '',
      stdout: JSON.stringify({
        ok: true, canonicalRoot: ws, groupDir: gdir, sig: 's2', exists: true, changed: true,
        eventsContent: `${JSON.stringify(evt)}\n`, avatarNames: [], remoteGroupKey: `${gdir}::${gid}::evt_${gid}`,
        groupId: gid, initEventId: `evt_${gid}`,
      }),
    }
  })

  await mounted.emit('workspace.changed', {
    context: { workspaceId: remoteOtherId, branch: 'main', displayName: 'main', terminals: [] },
  })
  const stOther = await mounted.request('group.getState', {})
  assert.equal(stOther.group_id, 'remote-other-grp')

  await mounted.emit('workspace.changed', {
    context: { workspaceId: remoteSamePathId, branch: 'main', displayName: 'main', terminals: [] },
  })
  const stSamePath = await mounted.request('group.getState', {})
  assert.equal(stSamePath.group_id, 'remote-samepath-grp')
})

test('a slow workspace.list from an older focus cannot publish over a newer focus', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-stale-focus-'))
  const wsA = path.join(tempRoot, 'a')
  const wsB = path.join(tempRoot, 'b')
  const wsC = path.join(tempRoot, 'c')
  const stateRoot = path.join(tempRoot, 'state')
  const rows = [workspaceRow('ws_1', wsC), workspaceRow('ws_a', wsA), workspaceRow('ws_b', wsB)]
  for (const row of rows) {
    fs.mkdirSync(row.path)
    await appendEvent(resolveGroupDir(row.path, { stateRoot })!, 'group.init', { group_id: row.id, workspace_root: row.path })
  }
  const host = makeHost(wsC, stateRoot)
  const listed = { workspaces: rows, truncated: false }
  host.respond('workspace.list', listed)
  worker = await mountWorker(main, { host })
  assert.equal((await worker.request('group.getState', {})).group_id, 'ws_1')

  const slowList = deferred<typeof listed>()
  const started = deferred<void>()
  let listCalls = 0
  host.respond('workspace.list', () => {
    if (++listCalls > 1) return listed
    started.resolve()
    return slowList.promise
  })

  const before = worker.posts.length
  const switchA = worker.emit('workspace.changed', { context: workspaceContext('ws_a') })
  await started.promise
  const switchB = worker.emit('workspace.changed', { context: workspaceContext('ws_b') })
  try {
    await waitFor(() => worker!.posts.slice(before).some((post) => {
      const payload = post.payload as { groupKey?: string }
      return payload.groupKey?.includes('::ws_b::') === true
    }), 'newer focus was blocked behind the old workspace.list')
  } finally {
    slowList.resolve(listed)
  }
  await Promise.all([switchA, switchB])
  assert.equal((await worker.request('group.getState', {})).group_id, 'ws_b')
  assert.equal(worker.posts.slice(before).some((post) => {
    return (post.payload as { groupKey?: string }).groupKey?.includes('::ws_a::')
  }), false)
})

test('opening and cleanup require local bindings and refuse symlinked or mismatched pointers', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-pointer-trust-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const foreignRoot = path.join(tempRoot, 'foreign')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot)
  fs.mkdirSync(foreignRoot)
  const groupB = resolveGroupDir(wsRoot, { stateRoot })!
  const groupC = path.join(stateRoot, 'groups', 'detached')
  await seedGroup(groupB, wsRoot)
  await appendEvent(groupC, 'group.init', { group_id: 'group-c', workspace_root: wsRoot })
  const host = makeHost(wsRoot, stateRoot)
  host.respond('workspace.list', { workspaces: [workspaceRow('ws_1', wsRoot), workspaceRow('ws_foreign', foreignRoot)], truncated: false })
  worker = await mountWorker(main, { host })
  await worker.request('group.getState', {})

  const pointer = path.join(wsRoot, POINTER_FILENAME)
  const detachedPointer = path.join(tempRoot, 'other-pointer')
  const pointerContents = JSON.stringify({ groupId: 'group-c', groupDir: groupC })
  assert.equal((await worker.request('group.openMainTab', { groupDir: groupC })).opened, false)
  assert.equal(fs.existsSync(pointer), false)
  assert.equal(host.callsOf('editor.open').length, 0)

  fs.writeFileSync(detachedPointer, pointerContents)
  fs.symlinkSync(detachedPointer, pointer)
  await assert.rejects(worker.request('group.openMainTab', { groupDir: groupB }), /symlink/)
  await assert.rejects(worker.request('group.sendMessage', { groupDir: groupC, text: 'Test' }), /untrusted/)
  assert.equal(fs.readFileSync(detachedPointer, 'utf8'), pointerContents)
  fs.unlinkSync(pointer)

  writeWorkspacePointer(wsRoot, groupC, 'wrong-id', 'Invalid pointer')
  await assert.rejects(worker.request('group.getState', { groupDir: groupC }), /untrusted/i)
  await assert.rejects(worker.request('group.openMainTab', { groupDir: groupB }), /different Project Group/)

  fs.unlinkSync(pointer)
  await appendEvent(groupC, 'group.init', { group_id: 'group-c', workspace_root: foreignRoot })
  writeWorkspacePointer(wsRoot, groupC, 'group-c', 'Workspace mismatch')
  await assert.rejects(worker.request('group.disband', { groupDir: groupC, clearState: true, confirmed: true }), /untrusted/)
  assert.equal(loadState(groupC).active, true)
  assert.equal(fs.existsSync(pointer), true)

  // A forged workspace_root in the focused hash directory cannot authorize pointer deletion there.
  await appendEvent(groupB, 'group.init', { group_id: 'forged', workspace_root: foreignRoot })
  const foreignPointer = writeWorkspacePointer(foreignRoot, groupB, 'forged', 'Foreign')
  await worker.request('group.disband', {})
  assert.equal(fs.existsSync(foreignPointer), true)
  assert.equal(host.callsOf('editor.open').length, 0)
})

test('truncated workspace.list and in-flight focus switch refuse stale workspace leakage', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-trunc-'))
  const wsA = path.join(tempRoot, 'a')
  const wsB = path.join(tempRoot, 'b')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsA)
  fs.mkdirSync(wsB)
  const dirA = resolveGroupDir(wsA, { stateRoot })!
  const dirB = resolveGroupDir(wsB, { stateRoot })!
  await appendEvent(dirA, 'group.init', { group_id: 'grp-a', workspace_root: wsA })
  await appendEvent(dirB, 'group.init', { group_id: 'grp-b', workspace_root: wsB })

  const host = makeHost(wsA, stateRoot)
  const fullList = { workspaces: [workspaceRow('ws_1', wsA), workspaceRow('ws_b', wsB)], truncated: false }
  host.respond('workspace.list', fullList)
  worker = await mountWorker(main, { host })
  assert.equal((await worker.request('group.getState', {})).group_id, 'grp-a')

  // 1. Truncated list missing a cached remote listId refuses local path fallback.
  const remoteId = `remote-uuid::${wsA}`
  await worker.emit('workspace.created', { workspaceId: remoteId, workspaceListId: 'remote-missing', path: wsA, kind: 'folder', branch: 'main' })
  host.respond('workspace.list', { workspaces: [workspaceRow('ws_1', wsA)], truncated: true })
  const launch = await worker.hooks.fire('agent.launch.before', {
    workspaceId: remoteId, workspaceKind: 'folder', agent: 'codex', command: 'codex', env: {},
  })
  assert.equal(launch.kind, 'continue')
  if (launch.kind === 'continue') assert.deepEqual(launch.event.env, {})
  await worker.emit('workspace.changed', { context: workspaceContext(remoteId) })
  assert.equal((await worker.request('group.getState', {})).groupKey, null)

  // 2. While switching from A -> B is in-flight, default disband waits for B rather than clearing A.
  host.respond('workspace.list', fullList)
  await worker.emit('workspace.changed', { context: workspaceContext('ws_1') })
  assert.equal((await worker.request('group.getState', {})).group_id, 'grp-a')

  const holdB = deferred<typeof fullList>()
  const enteredB = deferred<void>()
  host.respond('workspace.list', () => {
    enteredB.resolve()
    return holdB.promise
  })
  const switching = worker.emit('workspace.changed', { context: workspaceContext('ws_b') })
  await enteredB.promise
  const disbanding = worker.request('group.disband', { clearState: true, confirmed: true })
  holdB.resolve(fullList)
  await switching
  const res = await disbanding
  assert.equal(res.cleared, true)
  assert.equal(loadState(dirA).active, true)
  assert.equal(fs.existsSync(path.join(dirB, 'events.jsonl')), false)
})

test('boss @mention uses urgent --interrupt delivery, supports session_id addressing, and group.listGroups/renameGroup work on active & archived groups', async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-worker-interrupt-'))
  const wsRoot = path.join(tempRoot, 'repo')
  const stateRoot = path.join(tempRoot, 'state')
  fs.mkdirSync(wsRoot, { recursive: true })
  const groupDir = resolveGroupDir(wsRoot, { stateRoot })!
  await appendEvent(groupDir, 'group.init', {
    group_id: 'grp-live', title: '初始群名', goal: '验证插队与改名', phase: '并行实现', lang: 'zh', workspace_root: wsRoot,
  })
  await appendEvent(groupDir, 'member.upsert', { id: 'boss', role: 'boss', name: '老板' })
  await appendEvent(groupDir, 'member.upsert', { id: 'owner', role: 'coordinator', name: '林深', session_id: 'sess-coord-01', duty: '主控统筹' })
  await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾', dispatch_id: 'ctx_w1', duty: '后端实现' })

  const archivedDir = path.join(groupDir, 'archive', '1700000000-past')
  await appendEvent(archivedDir, 'group.init', { group_id: 'grp-past', title: '过去群', goal: '历史记录', lang: 'zh', workspace_root: wsRoot })
  await appendEvent(archivedDir, 'member.upsert', { id: 'owner', role: 'coordinator', name: '林深' })
  await appendEvent(archivedDir, 'group.disband', { by: 'boss', reason: '完成' })

  const host = makeHost(wsRoot, stateRoot)
  worker = await mountWorker(main, { host })

  const cliCalls: string[][] = []
  main.setTestCliRunner(async (args) => {
    cliCalls.push(args)
    return cliOk
  })

  // 1. Boss @mentions worker -> delivers with --interrupt --priority urgent, receipt says 插队直达
  const sentWorker = (await worker.request('group.sendMessage', { text: '@夏禾 立刻回报当前状态' })) as SendMessageOutput
  const workerCall = cliCalls.find((c) => c.includes('dispatch:ctx_w1'))
  assert.ok(workerCall, 'expected worker dispatch delivery')
  assert.ok(workerCall.includes('--interrupt'))
  assert.ok(workerCall.includes('--priority') && workerCall.includes('urgent'))
  assert.ok(sentWorker.receipts.some((r) => r.detail.includes('插队直达')))

  // 2. Boss @mentions Coordinator with session_id (no dispatch_id) -> routes to orca_session_id:sess-coord-01 with --interrupt!
  cliCalls.length = 0
  await worker.request('group.sendMessage', { text: '@林深 立刻确认一下范围' })
  const coordCall = cliCalls.find((c) => c.includes('orca_session_id:sess-coord-01'))
  assert.ok(coordCall, 'expected coordinator session_id delivery')
  assert.ok(coordCall.includes('--interrupt'))

  // 3. group.listGroups discovers both live and archived project groups
  const listed = (await worker.request('group.listGroups', {})) as { ok: boolean; groups: Array<{ group_id: string; title: string; groupDir: string; groupKey: string }> }
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.groups.map((g) => g.group_id), ['grp-live', 'grp-past'])

  // 4. group.renameGroup renames both the active group and the archived sub-group cleanly
  const renamedLive = (await worker.request('group.renameGroup', { title: '重命名后的活跃群' })) as { ok: boolean; title: string; state: { title: string } }
  assert.equal(renamedLive.ok, true)
  assert.equal(renamedLive.state.title, '重命名后的活跃群')

  const pastMeta = listed.groups[1]
  const renamedPast = (await worker.request('group.renameGroup', {
    title: '重命名后的历史群',
    groupDir: pastMeta.groupDir,
    expectedGroupKey: pastMeta.groupKey,
  })) as { ok: boolean; state: { title: string }; groups: Array<{ group_id: string; title: string }> }
  assert.equal(renamedPast.ok, true)
  assert.equal(renamedPast.state.title, '重命名后的历史群')
  assert.equal(renamedPast.groups.find((g) => g.group_id === 'grp-past')?.title, '重命名后的历史群')
  assert.deepEqual(worker.refusals, [])
})
