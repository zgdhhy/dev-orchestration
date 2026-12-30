import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { DisbandOutput, ExportArchiveOutput, GroupStateSnapshot, ResolveDecisionOutput, SendMessageOutput } from './protocol'
import { defaultRunOrcaCli } from './router'
import { appendEvent, exportMarkdown, loadState, POINTER_FILENAME, readEvents, resolveGroupDir, writeWorkspacePointer } from './store'
import * as main from './worker'

let worker: TestWorker | undefined
let tempRoot: string | undefined

afterEach(async () => {
  main.setTestCliRunner(null)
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

async function holdGroupLock(groupDir: string): Promise<() => void> {
  const holder = spawn('/usr/bin/flock', ['-x', groupDir, '-c', 'echo ready; cat'], { stdio: ['pipe', 'pipe', 'ignore'] })
  await once(holder.stdout, 'data')
  return () => holder.stdin.end()
}

function waitingForGroupLock(groupDir: string): boolean {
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
    assert.equal(state.workspaceError, 'Remote workspace not supported for local group')
    await mounted.emit('workspace.changed', { context: workspaceContext('ws_1') })
  }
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
