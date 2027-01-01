import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { spawn, type ChildProcess } from 'node:child_process'
import { assert, test } from 'orca/testing'
import {
  appendEvent,
  capMessagesForBudget,
  computeUnreadCount,
  clearGroupState,
  exportMarkdown,
  exportStandaloneHtml,
  extractMentions,
  isSubGroupDir,
  listProjectGroups,
  loadState,
  POINTER_FILENAME,
  readEvents,
  readWorkspacePointer,
  renameGroup,
  writeWorkspacePointer,
} from './store'

test('event stream append, replay, @mentions, email safety, and standalone export', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-'))
  try {
    const groupDir = path.join(tmp, 'group')
    await appendEvent(groupDir, 'group.init', {
      group_id: 'auth-test',
      title: '鉴权改造',
      goal: '完成 OAuth2 验签',
      acceptance: '单测通过',
      risk: 'standard',
      lang: 'zh',
      workspace_root: tmp,
    })
    await appendEvent(groupDir, 'member.upsert', { id: 'boss', role: 'boss', name: '老板' })
    await appendEvent(groupDir, 'member.upsert', {
      id: 'owner', role: 'coordinator', name: '林深', agent: 'antigravity', model: 'gemini-4-neon', effort: 'high',
    })
    await appendEvent(groupDir, 'member.upsert', {
      id: 'w1', role: 'worker', name: '夏禾', agent: 'opencode', model: 'DeepSeek-V4-Pro', effort: 'medium',
      worktree: 'wt-auth', dispatch_id: 'ctx_112233',
    })

    const state1 = loadState(groupDir)
    assert.equal(state1.active, true)
    assert.equal(state1.members.length, 3)
    assert.deepEqual(state1.dispatches, ['ctx_112233'])
    assert.deepEqual(state1.worktrees, ['wt-auth'])
    assert.ok(state1.groupKey && state1.groupKey.startsWith(fs.realpathSync(groupDir)))
    assert.equal(state1.groupKey!.split('::')[1], 'auth-test')
    assert.equal(state1.viewRevision, state1.last_seq)

    const withExample = [...state1.members, { ...state1.members[2], id: 'example', name: '示例' }]
    const mentions = extractMentions('请 @夏禾 核对 sec@example.com 与 用户@example.com 并同步 @{owner}', withExample)
    assert.deepEqual(mentions, ['w1', 'owner'])

    const msgEvt = await appendEvent(groupDir, 'msg.post', {
      from: 'w1',
      text: '@夏禾 记得兼容旧回调字段，邮箱 user@example.com 与 张三@内部.公司 保留原样，行内 `@夏禾` 代码不触发提及',
      mentions: ['w1'],
      directive: true,
      rationale: { summary: '兼容性依据', items: ['旧字段仍在生产使用'] },
      evidence: ['pytest 8/8'],
      card: { title: '验证记录', items: ['单测通过'] },
      meta: '✓ 已交付',
      reply_to: 'evt_prev',
    })
    await appendEvent(groupDir, 'decision.open', {
      decision_id: 'dec_1',
      from: 'owner',
      title: '合入确认',
      text: '确认合入 wt-auth？',
      options: ['立即合入', '先补测'],
      gate_id: 'gate_1',
    })
    await appendEvent(groupDir, 'decision.resolve', { decision_id: 'dec_1', choice: '立即合入', by: 'boss', note: '测试覆盖充分' })
    await appendEvent(groupDir, 'delivery.receipt', { msg_id: msgEvt.event.id, target_member_id: 'w1', target_name: '夏禾', mode: 'orchestration', status: 'delivered', detail: '已直达' })

    const finalState = loadState(groupDir)
    assert.equal(finalState.decisions[0].status, 'resolved')
    assert.equal(finalState.decisions[0].choice, '立即合入')
    assert.equal(finalState.decisions[0].note, '测试覆盖充分')
    assert.equal(finalState.decisions[0].gate_sync_status, 'none')

    const md = exportMarkdown(finalState)
    assert.ok(md.includes('@夏禾'))
    assert.ok(md.includes('立即合入 ✓'))
    assert.ok(md.includes('兼容性依据'))
    assert.ok(md.includes('验证记录'))
    assert.ok(md.includes('✓ 已交付'))
    assert.ok(md.includes('测试覆盖充分'))
    // Lossless email preservation (never the masked string).
    assert.ok(md.includes('user@example.com'))
    assert.ok(md.includes('张三@内部.公司'))
    // reply_to + decision receipts rendered.
    assert.ok(md.includes('evt_prev'))
    assert.ok(md.includes('已直达'))

    const html = exportStandaloneHtml(finalState)
    assert.ok(html.includes('<span class="mention m-worker">@夏禾</span>'))
    assert.ok(html.includes('✓ 立即合入'))
    assert.ok(html.includes('<details class="rationale">'))
    assert.ok(html.includes('<div class="subcard">'))
    assert.ok(html.includes('<div class="dec-status">'))
    assert.ok(html.includes('<span class="rcpt">'))
    assert.ok(html.includes('prefers-color-scheme:dark'))
    assert.ok(html.includes('<code>@夏禾</code>'))
    assert.ok(html.includes('user@example.com'))
    assert.ok(html.includes('张三@内部.公司'))
    assert.ok(html.includes('<div class="replyto">'))

    const ptr = writeWorkspacePointer(tmp, groupDir, 'auth-test', '鉴权改造')
    assert.ok(fs.existsSync(ptr))
    assert.equal(path.basename(ptr), POINTER_FILENAME)
    assert.deepEqual(readWorkspacePointer(tmp), { groupId: 'auth-test', groupDir })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('internationalized (CJK-domain) emails and duplicate-name @{id} resolve correctly', () => {
  const members = [
    { id: 'boss', role: 'boss' as const, name: '老板', agent: '', model: '', effort: '', worktree: '', dispatch_id: '', session_id: '', terminal_id: '', status: '', tag: '', avatar: '' },
    { id: 'w1', role: 'worker' as const, name: '夏禾', agent: '', model: '', effort: '', worktree: '', dispatch_id: '', session_id: '', terminal_id: '', status: '', tag: '', avatar: '' },
    { id: 'w2', role: 'worker' as const, name: '夏禾', agent: '', model: '', effort: '', worktree: '', dispatch_id: '', session_id: '', terminal_id: '', status: '', tag: '', avatar: '' },
  ]
  // CJK email domain is not a mention.
  assert.deepEqual(extractMentions('发到 张三@内部.公司 与 用户@example.com', members), [])
  // @{w2} resolves directly by id even though w1 and w2 share the nickname 夏禾.
  assert.deepEqual(extractMentions('@{w2} 请处理', members), ['w2'])
  assert.deepEqual(extractMentions('@{w1} 与 @{w2}', members), ['w1', 'w2'])
  // Inline code is never a mention.
  assert.deepEqual(extractMentions('参考 `@夏禾` 的写法', members), [])
})

test('disbanded groups are read-only and truncated tails are refused', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-ro-'))
  try {
    const groupDir = path.join(tmp, 'group')
    await appendEvent(groupDir, 'group.init', { group_id: 'ro-1', title: 'RO', risk: 'low' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })
    await appendEvent(groupDir, 'group.disband', { by: 'boss', reason: 'done' })

    const state = loadState(groupDir)
    assert.equal(state.disbanded, true)

    await assert.rejects(appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'hello' }), /disbanded/)
    await assert.rejects(appendEvent(groupDir, 'decision.open', { decision_id: 'd1', from: 'w1', title: 't', text: 'x', options: ['a'] }), /disbanded/)
    await assert.rejects(appendEvent(groupDir, 'member.upsert', { id: 'w1', status: '工作中' }), /disbanded/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-tail-'))
  try {
    const groupDir = path.join(tmp2, 'group')
    await appendEvent(groupDir, 'group.init', { group_id: 'tail-1', title: 'Tail', risk: 'low' })
    fs.appendFileSync(path.join(groupDir, 'events.jsonl'), '{"v":1,"seq":999,"id":"partial"')
    await assert.rejects(appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'x' }), /truncated/)
    const file = path.join(groupDir, 'events.jsonl')
    fs.appendFileSync(file, '\n  \n')
    const corrupt = fs.readFileSync(file, 'utf8')
    await assert.rejects(appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'x' }), /invalid or truncated JSON/)
    assert.equal(fs.readFileSync(file, 'utf8'), corrupt)
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true })
  }
})

test('missing trailing LF is repaired (complete JSON tail gets a separator)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-lf-'))
  try {
    const groupDir = path.join(tmp, 'group')
    await appendEvent(groupDir, 'group.init', { group_id: 'lf-1', title: 'LF', risk: 'low' })
    // A complete JSON line written WITHOUT a trailing newline.
    fs.appendFileSync(path.join(groupDir, 'events.jsonl'), '{"v":1,"seq":9,"id":"e9","ts":1,"type":"system.notice","data":{"text":"x"}}')
    await appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'hi' })
    const events = readEvents(groupDir)
    assert.equal(events.length, 3)
    assert.equal(events[events.length - 1].type, 'msg.post')
    assert.equal(events[events.length - 1].seq, 10)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('concurrent appends stay serialized with unique increasing seq', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-conc-'))
  try {
    const groupDir = path.join(tmp, 'group')
    await appendEvent(groupDir, 'group.init', { group_id: 'conc-1', title: 'Conc', risk: 'low' })
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => appendEvent(groupDir, 'msg.post', { from: 'w1', text: `msg-${i}` }))
    )
    const state = loadState(groupDir)
    assert.equal(state.last_seq, 21)
    const seqs = state.messages.map((m) => m.seq).sort((a, b) => a - b)
    assert.deepEqual(seqs, Array.from({ length: 20 }, (_, i) => i + 2))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('fail-closed: append rejects when another process holds the group lock', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-lock-'))
  let holder: ChildProcess | null = null
  let lockFd: number | null = null
  let lockPath: string | null = null
  try {
    const groupDir = path.join(tmp, 'group')
    await appendEvent(groupDir, 'group.init', { group_id: 'lock-1', title: 'Lock', risk: 'low' })
    if (process.platform !== 'win32' && fs.existsSync('/usr/bin/flock')) {
      holder = spawn('/usr/bin/flock', [groupDir, '-c', 'sleep 10'], { stdio: 'ignore' })
      await new Promise((r) => setTimeout(r, 250))
    } else {
      const digest = crypto.createHash('sha1').update(fs.realpathSync(groupDir)).digest('hex').slice(0, 16)
      lockPath = path.join(os.tmpdir(), `dev-orchestration-group-${digest}.lock`)
      lockFd = fs.openSync(lockPath, 'wx', 0o600)
    }
    const started = Date.now()
    await assert.rejects(appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'blocked' }), /lock/i)
    assert.ok(Date.now() - started >= 2500, 'should have waited for the lock timeout before failing closed')
  } finally {
    if (holder) holder.kill('SIGKILL')
    if (lockFd !== null) {
      try { fs.closeSync(lockFd) } catch { /* ignore */ }
    }
    if (lockPath) {
      try { fs.unlinkSync(lockPath) } catch { /* ignore */ }
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('clientMessageId idempotency and unread counting', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-idem-'))
  try {
    const groupDir = path.join(tmp, 'group')
    await appendEvent(groupDir, 'group.init', { group_id: 'idem-1', title: 'Idem', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'boss', role: 'boss', name: '老板' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })

    const first = await appendEvent(groupDir, 'msg.post', { from: 'boss', text: 'hello' }, { clientMessageId: 'cm-1' })
    const second = await appendEvent(groupDir, 'msg.post', { from: 'boss', text: 'hello' }, { clientMessageId: 'cm-1' })
    assert.equal(first.idempotent, false)
    assert.equal(second.idempotent, true)
    assert.equal(second.event.id, first.event.id)

    const state = loadState(groupDir)
    assert.equal(state.messages.filter((m) => m.type === 'message').length, 1)

    await appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'worker says hi' })
    await appendEvent(groupDir, 'msg.post', { from: 'boss', text: 'boss echo' })
    await appendEvent(groupDir, 'decision.open', { decision_id: 'd1', from: 'w1', title: 't', text: 'x', options: ['a', 'b'] })
    const after = loadState(groupDir)
    const lastRead = after.last_seq - 1
    assert.equal(computeUnreadCount(after, lastRead), 1)
    assert.equal(after.groupKey!.split('::')[1], 'idem-1')
    assert.equal(after.groupKey!.split('::').length, 3)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('in-lock expectedGroupKey rejects a stale write and gate_sync persists', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-gk-'))
  try {
    const groupDir = path.join(tmp, 'group')
    await appendEvent(groupDir, 'group.init', { group_id: 'gk-1', title: 'GK', risk: 'low' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })

    // A stale group key is rejected inside the lock.
    await assert.rejects(appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'x' }, { expectedGroupKey: 'stale::key::0' }), /identity/i)

    // decision.gate_sync reduces onto gate_sync_status.
    const state = loadState(groupDir)
    const gk = state.groupKey!
    await appendEvent(groupDir, 'decision.open', { decision_id: 'd1', from: 'w1', title: 't', text: 'x', options: ['a'], gate_id: 'g' })
    await appendEvent(groupDir, 'decision.gate_sync', { decision_id: 'd1', status: 'synced', gate_id: 'g' }, { expectedGroupKey: gk })
    const after = loadState(groupDir)
    assert.equal(after.decisions[0].gate_sync_status, 'synced')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('pointer operations and avatar reads refuse symlinks, and clear preflights every target', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-sym-'))
  try {
    const wsRoot = path.join(tmp, 'repo')
    fs.mkdirSync(wsRoot, { recursive: true })
    const target = path.join(tmp, 'target')
    fs.writeFileSync(target, 'original')
    fs.symlinkSync(target, path.join(wsRoot, POINTER_FILENAME))
    assert.throws(() => writeWorkspacePointer(wsRoot, path.join(tmp, 'g'), 'g', 't'), /symlink/)
    assert.throws(() => readWorkspacePointer(wsRoot), /symlink/)
    assert.equal(fs.readFileSync(target, 'utf8'), 'original')
    fs.unlinkSync(path.join(wsRoot, POINTER_FILENAME))

    const groupDir = path.join(tmp, 'group')
    const stream = path.join(groupDir, 'events.jsonl')
    const avatars = path.join(groupDir, 'avatars')
    await appendEvent(groupDir, 'group.init', { group_id: 'slug', workspace_root: wsRoot })
    const key = loadState(groupDir).groupKey!
    await appendEvent(groupDir, 'member.upsert', { id: 'worker', avatar: 'gc-slug-b.svg' })
    const original = fs.readFileSync(stream, 'utf8')
    fs.symlinkSync(tmp, avatars)
    fs.writeFileSync(path.join(tmp, 'gc-slug-b.svg'), 'private')
    assert.equal(loadState(groupDir).members[0].avatarDataUri, undefined)
    await assert.rejects(clearGroupState(groupDir, 'slug', key), /symlink/)
    assert.equal(fs.readFileSync(stream, 'utf8'), original)
    fs.unlinkSync(avatars)
    fs.mkdirSync(avatars)
    const files = ['gc-slug-a.svg', 'gc-slug-b.svg', 'gc-slug-c.txt', 'other.svg']
    for (const f of files) if (f !== 'gc-slug-b.svg') fs.writeFileSync(path.join(avatars, f), '<svg/>')
    const avatar = path.join(avatars, 'gc-slug-b.svg')
    fs.symlinkSync(target, avatar)
    assert.equal(loadState(groupDir).members[0].avatarDataUri, undefined)
    await assert.rejects(clearGroupState(groupDir, 'slug', key), /symlink/)
    assert.equal(fs.readFileSync(stream, 'utf8'), original)
    assert.equal(fs.existsSync(path.join(avatars, 'gc-slug-a.svg')), true)
    fs.unlinkSync(avatar)
    fs.writeFileSync(avatar, Buffer.alloc(256 * 1024 + 1))
    assert.equal(loadState(groupDir).members[0].avatarDataUri, undefined)
    fs.writeFileSync(avatar, '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>')
    const loadedWithAvatar = loadState(groupDir)
    assert.match(loadedWithAvatar.members[0].avatarDataUri!, /^data:image\/svg\+xml;base64,/)
    const exportedHtml = exportStandaloneHtml(loadedWithAvatar)
    assert.ok(exportedHtml.includes('<symbol id="av-worker" viewBox="0 0 16 16">'))
    assert.ok(exportedHtml.includes('<svg class="av-img-sm"><use href="#av-worker"/></svg>'))
    assert.equal(exportedHtml.includes('src="av-worker"'), false)

    fs.unlinkSync(stream)
    fs.symlinkSync(target, stream)
    await assert.rejects(clearGroupState(groupDir, 'slug', key), /symlink/)
    assert.equal(fs.existsSync(avatar), true)
    assert.equal(fs.readFileSync(target, 'utf8'), 'original')
    fs.unlinkSync(stream)
    fs.writeFileSync(stream, original)
    await assert.rejects(clearGroupState(groupDir, 'slug', 'wrong-instance'), /identity/)
    assert.equal(fs.readFileSync(stream, 'utf8'), original)
    assert.equal(await clearGroupState(groupDir, 'slug', key), true)
    assert.equal(fs.existsSync(stream), false)
    assert.deepEqual(fs.readdirSync(avatars).sort(), ['gc-slug-c.txt', 'other.svg'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('exclusive beforeSeq reaches huge older messages and read-only dir clear fails without partial mutation', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-store-edge-'))
  const groupDir = path.join(tmp, 'group')
  try {
    await appendEvent(groupDir, 'group.init', { group_id: 'huge-edge', title: 'Edge', risk: 'low', lang: 'zh', workspace_root: tmp })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '甲' })
    const m0 = (await appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'A'.repeat(390_000) })).event
    const m1 = (await appendEvent(groupDir, 'msg.post', { from: 'w1', text: 'B'.repeat(390_000) })).event
    const full = loadState(groupDir)
    const tail = capMessagesForBudget(full)
    assert.deepEqual(tail.messages.map((m) => m.seq), [m1.seq])
    assert.equal(tail.hasMoreMessages, true)
    assert.equal(tail.earliestLoadedSeq, m1.seq)
    const prev = capMessagesForBudget(full, undefined, tail.earliestLoadedSeq!)
    assert.deepEqual(prev.messages.map((m) => m.seq), [m0.seq])
    assert.equal(prev.hasMoreMessages, false)

    // Read-only groupDir (0500) must fail BEFORE writing group.disband or deleting avatars.
    const avDir = path.join(groupDir, 'avatars')
    fs.mkdirSync(avDir, { recursive: true })
    const avFile = path.join(avDir, 'gc-huge-edge-w1.svg')
    fs.writeFileSync(avFile, '<svg/>')
    const key = full.groupKey!
    fs.chmodSync(groupDir, 0o500)
    try {
      await assert.rejects(
        clearGroupState(groupDir, 'huge-edge', key, {
          data: { by: 'boss', reason: 'test', dispatches: [], worktrees: [] },
          verifiedWorkspacePaths: [],
        }),
        /EACCES|EPERM/
      )
    } finally {
      fs.chmodSync(groupDir, 0o700)
    }
    assert.equal(fs.existsSync(avFile), true)
    assert.equal(loadState(groupDir).disbanded, false)
  } finally {
    fs.chmodSync(groupDir, 0o700)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('project multi-group discovery, rename on active/disbanded groups, and Markdown bubble renderer + XSS safety', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-multi-'))
  const primaryDir = path.join(tmp, 'primary')
  const archivedDir = path.join(primaryDir, 'archive', '1700000000-old-task')
  try {
    await appendEvent(primaryDir, 'group.init', {
      group_id: 'cur-task',
      title: '当前群',
      background: '老系统缺乏灰度控制',
      goal: '落地动态开关',
      scope: '网关与配置中心',
      acceptance: '回归全绿',
      phase: '并行实现',
      summary: '后端已完成，前端联调中',
      risk: 'standard',
      lang: 'zh',
      workspace_root: tmp,
    })
    await appendEvent(primaryDir, 'member.upsert', { id: 'owner', role: 'coordinator', name: '林深', duty: '统筹与验收' })
    await appendEvent(primaryDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾', duty: '实现网关开关' })
    await appendEvent(primaryDir, 'msg.post', {
      from: 'owner',
      text: '## 阶段更新\n请 @夏禾 核对 **边界条件** 与 [设计文档](https://example.com/spec) 和 [恶意](javascript:alert(1))。\n```ts\nconst ok = true // @夏禾\n```\n| 模块 | 状态 |\n|---|---|\n| 网关 | 完成 |',
      mentions: ['w1'],
    })

    await appendEvent(archivedDir, 'group.init', { group_id: 'old-task', title: '历史旧群', goal: '旧需求归档', lang: 'zh', workspace_root: tmp })
    await appendEvent(archivedDir, 'member.upsert', { id: 'owner', role: 'coordinator', name: '林深' })
    await appendEvent(archivedDir, 'group.disband', { by: 'boss', reason: '已完成归档' })

    assert.equal(isSubGroupDir(primaryDir, archivedDir), true)
    assert.equal(isSubGroupDir(primaryDir, path.join(tmp, 'other')), false)

    // Rename both active and archived (disbanded) groups.
    await renameGroup(primaryDir, '动态灰度开关群', { expectedGroupKey: loadState(primaryDir).groupKey! })
    await renameGroup(archivedDir, '历史需求（已改名）', { expectedGroupKey: loadState(archivedDir).groupKey! })
    assert.equal(loadState(primaryDir).title, '动态灰度开关群')
    assert.equal(loadState(archivedDir).title, '历史需求（已改名）')

    const groups = listProjectGroups(primaryDir)
    assert.equal(groups.length, 2)
    assert.equal(groups[0].group_id, 'cur-task')
    assert.equal(groups[0].title, '动态灰度开关群')
    assert.equal(groups[0].active, true)
    assert.equal(groups[0].phase, '并行实现')
    assert.equal(groups[1].group_id, 'old-task')
    assert.equal(groups[1].title, '历史需求（已改名）')
    assert.equal(groups[1].disbanded, true)

    // Standalone HTML export renders coordinator on the right, Markdown blocks, and Task Brief context.
    const html = exportStandaloneHtml(loadState(primaryDir))
    assert.ok(html.includes('msg coordinator right'))
    assert.ok(html.includes('老系统缺乏灰度控制'))
    assert.ok(html.includes('<pre class="md-pre">'))
    assert.ok(html.includes('<strong>边界条件</strong>'))
    assert.ok(html.includes('https://example.com/spec'))
    assert.equal(html.includes('href="javascript:'), false)

    // Verify browser Markdown renderer (`ui/format.js` + `ui/tokenizer.js`) directly in Node VM.
    const sandbox: Record<string, unknown> = { window: {} }
    sandbox.window = sandbox
    vm.createContext(sandbox)
    vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'format.js'), 'utf8'), sandbox)
    vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'tokenizer.js'), 'utf8'), sandbox)
    const renderMd = sandbox.__projectGroupRenderMarkdown as (t: string, m: unknown[]) => string
    const rendered = renderMd(
      '### 标题\n- [x] @夏禾 完成 **核心逻辑** `v1`\n- 联系 user@example.com\n\n> 引用提示\n\n```js\nconst x = "@夏禾";\n```\n\n| 列A | 列B |\n|---|---|\n| 1 | [安全](https://a.test) [危险](javascript:x) |',
      [{ id: 'w1', name: '夏禾', role: 'worker' }]
    )
    assert.ok(rendered.includes('<div class="md-h md-h3">标题</div>'))
    assert.ok(rendered.includes('class="md-task-box is-checked"'))
    assert.ok(rendered.includes('<span class="mention r-worker" data-member-id="w1">@夏禾</span>'))
    assert.ok(rendered.includes('<strong>核心逻辑</strong>'))
    assert.ok(rendered.includes('<blockquote class="md-quote">引用提示</blockquote>'))
    assert.ok(rendered.includes('<div class="md-code-block">'))
    assert.ok(rendered.includes('<table class="md-table">'))
    assert.ok(rendered.includes('href="https://a.test"'))
    assert.equal(rendered.includes('href="javascript:'), false)
    const preMatch = rendered.match(/<pre[\s\S]*?<\/pre>/)
    assert.ok(preMatch && !preMatch[0].includes('class="mention"'))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
