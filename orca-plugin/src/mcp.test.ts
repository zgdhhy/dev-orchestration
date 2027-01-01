import { spawn } from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { appendEvent, loadState } from './store'

const MCP_SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp-server.mjs')

function runMcpSession(requests: Array<Record<string, unknown>>, env: Record<string, string>): Promise<Array<Record<string, unknown>>> {
  return runMcpRaw(requests.map((r) => JSON.stringify(r)), env)
}

function runMcpRaw(lines: string[], env: Record<string, string>, onSpawn?: (pid: number) => Promise<void>): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_SERVER], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const responses: Array<Record<string, unknown>> = []
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buf += chunk
      let idx = buf.indexOf('\n')
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line) responses.push(JSON.parse(line) as Record<string, unknown>)
        idx = buf.indexOf('\n')
      }
    })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (c: string) => { stderr += c })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`mcp-server exited ${code}: ${stderr}`))
      else resolve(responses)
    })
    for (const line of lines) {
      child.stdin.write(`${line}\n`)
    }
    child.stdin.end()
    if (onSpawn && child.pid) void onSpawn(child.pid).catch(reject)
  })
}

test('mcp-server.mjs exposes group tools and appends atomically to shared events.jsonl', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-'))
  try {
    const groupDir = path.join(tmp, 'grp')
    await appendEvent(groupDir, 'group.init', { group_id: 'mcp-1', title: 'MCP 联调', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'owner', role: 'coordinator', name: '林深' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })

    const res = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'group_post', arguments: { text: '收到任务，正在处理并同步 @{owner}', evidence: ['pytest 8/8'] } } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'group_status', arguments: { status: '已交付', duty: '负责鉴权模块联调' } } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'group_brief', arguments: { phase: '独立审计', summary: '已完成联调并进入独立审计' } } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'group_decision', arguments: { title: '发布确认', text: '是否立即发布？', options: ['发布', '暂缓'] } } },
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'group_read', arguments: { since: 0 } } },
      ],
      { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_MEMBER: 'w1' }
    )

    assert.equal(res.length, 7)
    const tools = ((res[1].result as { tools: Array<{ name: string }> }).tools).map((t) => t.name)
    assert.deepEqual(tools, ['group_post', 'group_status', 'group_brief', 'group_decision', 'group_read'])

    const state = loadState(groupDir)
    const posted = state.messages.find((m) => m.type === 'message' && m.from === 'w1')
    assert.ok(posted)
    assert.ok(posted.text.includes('@林深'))
    assert.deepEqual(posted.mentions, ['owner'])
    assert.equal(state.members.find((m) => m.id === 'w1')?.status, '已交付')
    assert.equal(state.members.find((m) => m.id === 'w1')?.duty, '负责鉴权模块联调')
    assert.equal(state.phase, '独立审计')
    assert.equal(state.summary, '已完成联调并进入独立审计')
    assert.equal(state.decisions.length, 1)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('MCP group_post delivers worker-to-worker @mentions directly and CCs the Coordinator', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-route-'))
  try {
    const groupDir = path.join(tmp, 'grp')
    const log = path.join(tmp, 'orca.log')
    const mockCli = path.join(tmp, 'mock-orca')
    fs.writeFileSync(mockCli, `#!${process.execPath}\nconst fs = require('fs'); fs.appendFileSync(process.env.MOCK_ORCA_LOG, JSON.stringify(process.argv.slice(2)) + '\\n'); process.stdout.write(JSON.stringify({ ok: true }))\n`, { mode: 0o700 })
    await appendEvent(groupDir, 'group.init', { group_id: 'mcp-route', title: '路由联调', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'owner', role: 'coordinator', name: '林深', dispatch_id: 'ctx_lead01' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾', dispatch_id: 'ctx_work01' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w2', role: 'worker', name: '周予', dispatch_id: 'ctx_work02' })

    const res = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'group_post', arguments: { from: 'w1', text: '@{w2} 请确认接口字段' } } },
      ],
      {
        DEV_ORCHESTRATION_GROUP_DIR: groupDir,
        DEV_ORCHESTRATION_GROUP_ROUTE: '1',
        ORCA_CLI_COMMAND: mockCli,
        MOCK_ORCA_LOG: log,
      }
    )
    const payload = JSON.parse((res[0].result as { content: Array<{ text: string }> }).content[0].text) as {
      routing: Array<{ target_member_id: string; status: string }>
    }
    assert.deepEqual(payload.routing.map((r) => r.target_member_id), ['w2', 'owner'])
    assert.ok(payload.routing.every((r) => r.status === 'delivered'))
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[])
    assert.equal(calls.length, 2)
    assert.equal(calls[0][calls[0].indexOf('--to') + 1], 'dispatch:ctx_work02')
    assert.ok(!calls[0].includes('--interrupt'))
    assert.equal(calls[1][calls[1].indexOf('--to') + 1], 'dispatch:ctx_lead01')
    const state = loadState(groupDir)
    assert.equal(state.receipts[Object.keys(state.receipts)[0]].length, 2)

    // Boss posts are routed by the plugin router, and routing can be disabled explicitly.
    const boss = await runMcpSession(
      [{ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'group_post', arguments: { from: 'owner', text: '@{w2} 请复核' } } }],
      { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_ROUTE: '1', ORCA_CLI_COMMAND: mockCli, MOCK_ORCA_LOG: log }
    )
    const bossPayload = JSON.parse((boss[0].result as { content: Array<{ text: string }> }).content[0].text) as { routing: unknown[] }
    assert.equal(bossPayload.routing.length, 1)
    const disabled = await runMcpSession(
      [{ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'group_post', arguments: { from: 'w1', text: '@{w2} 再确认' } } }],
      { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_ROUTE: '0', ORCA_CLI_COMMAND: mockCli, MOCK_ORCA_LOG: log }
    )
    const disabledPayload = JSON.parse((disabled[0].result as { content: Array<{ text: string }> }).content[0].text) as { routing: unknown[] }
    assert.deepEqual(disabledPayload.routing, [])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('MCP recovers a stale lock file left by a crashed writer and cleans it after release', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-stale-'))
  try {
    const groupDir = path.join(tmp, 'grp')
    await appendEvent(groupDir, 'group.init', { group_id: 'stale-1', title: '陈旧锁', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })
    const digest = crypto.createHash('sha1').update(fs.realpathSync(groupDir)).digest('hex').slice(0, 16)
    const lockPath = path.join(os.tmpdir(), `dev-orchestration-group-${digest}.lock`)
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999999, ts: 0, token: 'dead' }))
    const res = await runMcpSession(
      [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'group_post', arguments: { from: 'w1', text: '陈旧锁恢复' } } }],
      { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_ROUTE: '0' }
    )
    const payload = JSON.parse((res[0].result as { content: Array<{ text: string }> }).content[0].text) as { ok?: boolean }
    assert.equal(payload.ok, true)
    assert.equal(fs.existsSync(lockPath), false)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('MCP writes reject deleted and replaced streams and corrupt JSON tails under flock', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-races-'))
  const methods = ['group_post', 'group_status', 'group_decision']
  const useFlockProc = process.platform !== 'win32' && fs.existsSync('/usr/bin/flock') && fs.existsSync('/proc')
  const applyMutation = (mutation: string, stream: string, original: string): string | null => {
    if (mutation === 'delete') {
      fs.unlinkSync(stream)
      return null
    }
    let next = original
    if (mutation === 'replace') next = original.replace('"group_id":"original"', '"group_id":"new"')
    if (mutation === 'same-id') next = original.replace('"old_init"', '"new_init"')
    if (mutation === 'corrupt') next = original + '{"bad":\n  \n'
    if (mutation === 'disband') {
      next = original + JSON.stringify({ v: 1, seq: 3, ts: 1, id: 'closed', type: 'group.disband', data: {} }) + '\n'
    }
    fs.writeFileSync(stream, next)
    return next
  }
  try {
    for (const mutation of ['delete', 'replace', 'same-id', 'corrupt', 'disband']) {
      await Promise.all(methods.map(async (method) => {
        const dir = path.join(tmp, `${mutation}-${method}`)
        const stream = path.join(dir, 'events.jsonl')
        await appendEvent(dir, 'group.init', { group_id: 'original' }, { id: 'old_init' })
        await appendEvent(dir, 'member.upsert', { id: 'w1' })
        const original = fs.readFileSync(stream, 'utf8')
        let expected: string | null = original
        const request = JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: method, arguments: { title: 'Decision', text: 'Test', options: ['yes'], status: 'busy' } },
        })
        const env = {
          DEV_ORCHESTRATION_GROUP_DIR: dir,
          DEV_ORCHESTRATION_GROUP_ID: mutation === 'replace' ? '' : 'original',
          DEV_ORCHESTRATION_GROUP_MEMBER: 'w1',
        }
        let toolResp: Record<string, unknown> | undefined
        if (useFlockProc) {
          const holder = spawn('/usr/bin/flock', ['-x', dir, '-c', 'echo ready; cat'], { stdio: ['pipe', 'pipe', 'ignore'] })
          try {
            await once(holder.stdout, 'data')
            const responses = await runMcpRaw([request], env, async (pid) => {
              const deadline = Date.now() + 2000
              while (!fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim()) {
                assert.ok(Date.now() < deadline, 'MCP did not request the stream lock')
                await delay(10)
              }
              expected = applyMutation(mutation, stream, original)
              holder.stdin.end()
            })
            toolResp = responses[0]
          } finally {
            holder.stdin.end()
          }
        } else {
          // Lockfile fallback (e.g. macOS without /usr/bin/flock or /proc): hold the wx lockfile,
          // warm up the MCP child with a ping, send the write request so loadGroup runs before
          // lock acquisition, mutate the stream while locked, then release the lockfile.
          const digest = crypto.createHash('sha1').update(fs.realpathSync(dir)).digest('hex').slice(0, 16)
          const lockPath = path.join(os.tmpdir(), `dev-orchestration-group-${digest}.lock`)
          let lockFd: number | null = fs.openSync(lockPath, 'wx', 0o600)
          const releaseLock = (): void => {
            if (lockFd !== null) {
              try { fs.closeSync(lockFd) } catch { /* ignore */ }
              lockFd = null
            }
            try { fs.unlinkSync(lockPath) } catch { /* ignore */ }
          }
          try {
            const responses = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
              const child = spawn(process.execPath, [MCP_SERVER], {
                env: { ...process.env, ...env },
                stdio: ['pipe', 'pipe', 'pipe'],
              })
              const resps: Array<Record<string, unknown>> = []
              let buf = ''
              let stderr = ''
              let pinged = false
              child.stdout.setEncoding('utf8')
              child.stdout.on('data', (chunk: string) => {
                buf += chunk
                let idx = buf.indexOf('\n')
                while (idx >= 0) {
                  const line = buf.slice(0, idx).trim()
                  buf = buf.slice(idx + 1)
                  if (line) {
                    const parsed = JSON.parse(line) as Record<string, unknown>
                    resps.push(parsed)
                    if (!pinged && parsed.id === 0) {
                      pinged = true
                      child.stdin.write(`${request}\n`)
                      child.stdin.end()
                      void delay(100).then(() => {
                        expected = applyMutation(mutation, stream, original)
                        releaseLock()
                      }).catch(reject)
                    }
                  }
                  idx = buf.indexOf('\n')
                }
              })
              child.stderr.setEncoding('utf8')
              child.stderr.on('data', (c: string) => { stderr += c })
              child.on('error', reject)
              child.on('close', (code) => {
                if (code !== 0) reject(new Error(`mcp-server exited ${code}: ${stderr}`))
                else resolve(resps)
              })
              child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping', params: {} })}\n`)
            })
            toolResp = responses.find((r) => r.id === 1)
          } finally {
            releaseLock()
          }
        }
        assert.equal((toolResp?.result as { isError?: boolean })?.isError, true, `${method} accepted ${mutation}`)
        assert.match(JSON.stringify(toolResp), /existing regular|identity changed|invalid or truncated JSON|disbanded/)
        assert.equal(fs.existsSync(stream) ? fs.readFileSync(stream, 'utf8') : null, expected)
      }))
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('mcp-server rejects invalid input and disbanded groups', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-hard-'))
  try {
    const groupDir = path.join(tmp, 'grp')
    await appendEvent(groupDir, 'group.init', { group_id: 'mcp-hard', title: 'Hard', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })

    const env = { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_MEMBER: 'w1' }
    const callRes = (id: number, name: string, args: Record<string, unknown>) => ({
      jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args },
    })

    const res = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        callRes(10, 'group_post', { text: '   ' }),
        callRes(11, 'group_post', { from: 'nope', text: 'hi' }),
        callRes(12, 'group_decision', { title: 't', text: 'x', options: [] }),
        callRes(13, 'group_status', { member: 'nope', status: '工作中' }),
      ],
      env
    )
    const byId = new Map(res.map((r) => [r.id as number, r]))
    assert.ok((byId.get(10)?.result as { isError?: boolean })?.isError)
    assert.match(JSON.stringify(byId.get(10)), /empty/)
    assert.ok((byId.get(11)?.result as { isError?: boolean })?.isError)
    assert.match(JSON.stringify(byId.get(11)), /Unknown member/)
    assert.ok((byId.get(12)?.result as { isError?: boolean })?.isError)
    assert.match(JSON.stringify(byId.get(12)), /option/)
    assert.ok((byId.get(13)?.result as { isError?: boolean })?.isError)
    assert.match(JSON.stringify(byId.get(13)), /Unknown member/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-disband-'))
  try {
    const groupDir = path.join(tmp2, 'grp')
    await appendEvent(groupDir, 'group.init', { group_id: 'mcp-dis', title: 'Dis', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })
    await appendEvent(groupDir, 'group.disband', { by: 'boss', reason: 'done' })

    const res = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'group_post', arguments: { text: 'hello' } } },
      ],
      { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_MEMBER: 'w1' }
    )
    const r20 = res.find((r) => r.id === 20)
    assert.ok((r20?.result as { isError?: boolean })?.isError)
    assert.match(JSON.stringify(r20), /disbanded/)
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true })
  }
})

test('mcp-server rejects a mismatched DEV_ORCHESTRATION_GROUP_ID inside the lock', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-mismatch-'))
  try {
    const groupDir = path.join(tmp, 'grp')
    await appendEvent(groupDir, 'group.init', { group_id: 'mcp-g', title: 'G', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })

    const res = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'group_post', arguments: { text: 'valid text' } } },
      ],
      { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_MEMBER: 'w1', DEV_ORCHESTRATION_GROUP_ID: 'wrong-group-id' }
    )
    const r30 = res.find((r) => r.id === 30)
    assert.ok((r30?.result as { isError?: boolean })?.isError)
    assert.match(JSON.stringify(r30), /mismatch/)
    // The write must NOT have landed.
    assert.equal(loadState(groupDir).messages.length, 0)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('mcp-server keeps reading after malformed JSON-RPC lines', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-mal-'))
  try {
    const groupDir = path.join(tmp, 'grp')
    await appendEvent(groupDir, 'group.init', { group_id: 'mcp-mal', title: 'Mal', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })

    const res = await runMcpRaw(
      [
        'not valid json {',
        'null',
        '',
        '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}',
        '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}',
      ],
      { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_MEMBER: 'w1' }
    )
    assert.equal(res.length, 2)
    assert.equal(res[0].id, 1)
    assert.equal(res[1].id, 2)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('mcp-server repairs a missing trailing LF and resolves duplicate-name @{id} + CJK emails', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-group-mcp-lf-'))
  try {
    const groupDir = path.join(tmp, 'grp')
    await appendEvent(groupDir, 'group.init', { group_id: 'mcp-lf', title: 'LF', risk: 'low', lang: 'zh' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w1', role: 'worker', name: '夏禾' })
    await appendEvent(groupDir, 'member.upsert', { id: 'w2', role: 'worker', name: '夏禾' })
    // Complete JSON line without trailing newline.
    fs.appendFileSync(path.join(groupDir, 'events.jsonl'), '{"v":1,"seq":9,"id":"e9","ts":1,"type":"system.notice","data":{"text":"x"}}')

    const res = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'group_post', arguments: { text: '@{w2} 发到 张三@内部.公司 参考 `@w1`' } } },
      ],
      { DEV_ORCHESTRATION_GROUP_DIR: groupDir, DEV_ORCHESTRATION_GROUP_MEMBER: 'w1' }
    )
    const state = loadState(groupDir)
    assert.equal(state.last_seq, 10)
    const msg = state.messages.find((m) => m.type === 'message')
    assert.ok(msg)
    // duplicate-name @{w2} resolves directly by id; CJK email + inline code are not mentions.
    assert.deepEqual(msg.mentions, ['w2'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
