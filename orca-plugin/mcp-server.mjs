#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP server for dev-orchestration Project Group Chat (ADR-0003).
 * Exposes group_post, group_status, group_decision, and group_read over JSON-RPC 2.0,
 * appending atomically to the same out-of-tree events.jsonl stream used by group_chat.py & orca-plugin.
 */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import * as readline from 'node:readline'

const SCHEMA_VERSION = 1
const EVENTS_FILENAME = 'events.jsonl'
const MEMBER_REF_RE = /(@?)\{([A-Za-z0-9_-]+)\}/g
const FLOCK_BIN = '/usr/bin/flock'
const LOCK_TIMEOUT_MS = 3000

function safeRealpath(p) {
  try { return fs.realpathSync(p) } catch { return path.resolve(p) }
}

function defaultStateRoot() {
  if (process.env.ORCA_GROUP_STATE_ROOT) return path.resolve(process.env.ORCA_GROUP_STATE_ROOT)
  const xdg = process.env.XDG_STATE_HOME
  const base = xdg && xdg.trim() ? xdg.trim() : path.join(os.homedir(), '.local', 'state')
  return path.resolve(base, 'dev-orchestration')
}

function canonicalWorkspaceRoot(cwd) {
  const resolved = safeRealpath(path.resolve(cwd || process.cwd()))
  try {
    const out = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: resolved,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (out) {
      const common = path.isAbsolute(out) ? path.resolve(out) : path.resolve(resolved, out)
      return safeRealpath(path.basename(common) === '.git' ? path.dirname(common) : common)
    }
  } catch {
    // non-git fallback
  }
  return resolved
}

function resolveGroupDir(explicitDir, cwd) {
  if (explicitDir) return path.resolve(explicitDir)
  const envDir = process.env.DEV_ORCHESTRATION_GROUP_DIR || process.env.ORCA_GROUP_DIR
  if (envDir) return path.resolve(envDir)
  const root = canonicalWorkspaceRoot(cwd)
  const hash = crypto.createHash('sha1').update(root).digest('hex').slice(0, 12)
  return path.join(defaultStateRoot(), 'groups', hash)
}

function readEvents(groupDir, since = 0) {
  const filePath = path.join(groupDir, EVENTS_FILENAME)
  if (!fs.existsSync(filePath)) return []
  const out = []
  for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t) continue
    try {
      const evt = JSON.parse(t)
      if (evt && Number(evt.seq || 0) > since) out.push(evt)
    } catch { /* ignore */ }
  }
  return out
}

function loadGroup(groupDir) {
  let groupId = null
  let initEventId = null
  let active = false
  let disbanded = false
  const members = new Map()
  for (const evt of readEvents(groupDir)) {
    if (evt.type === 'group.init') {
      groupId = typeof evt.data?.group_id === 'string' ? evt.data.group_id : null
      initEventId = typeof evt.id === 'string' ? evt.id : null
      active = true
      disbanded = false
      members.clear()
    } else if (evt.type === 'member.upsert' && evt.data?.id) {
      const prev = members.get(evt.data.id) || { id: evt.data.id, role: 'worker', name: evt.data.id }
      members.set(evt.data.id, { ...prev, ...evt.data })
    } else if (evt.type === 'group.disband') {
      active = false
      disbanded = true
    }
  }
  return { groupId, initEventId, active, disbanded, members }
}

function hasFlock() {
  return process.platform !== 'win32' && fs.existsSync(FLOCK_BIN)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withFlock(groupDir, fn) {
  return new Promise((resolve, reject) => {
    let child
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
    child.stderr.on('data', (d) => { stderr += String(d) })
    child.once('error', (err) => { if (!acquired) reject(err) })
    child.once('exit', (code) => {
      if (!acquired) reject(new Error(`Could not acquire group lock (flock exit ${code}): ${stderr.trim() || 'timeout'}`))
    })
    const chunks = []
    child.stdout.on('data', (d) => {
      chunks.push(d)
      if (!acquired && Buffer.concat(chunks).length >= 1) {
        acquired = true
        run()
      }
    })
    const run = async () => {
      try {
        resolve(await fn())
      } catch (err) {
        reject(err)
      } finally {
        try { child.stdin.end() } catch { /* ignore */ }
      }
    }
    child.stdin.write(Buffer.from([0]))
  })
}

async function withLockfile(groupDir, fn) {
  const digest = crypto.createHash('sha1').update(safeRealpath(groupDir)).digest('hex').slice(0, 16)
  const lockPath = path.join(os.tmpdir(), `dev-orchestration-group-${digest}.lock`)
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    let fd = null
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      if (Date.now() >= deadline) throw new Error(`Timed out acquiring group lock ${lockPath} (fail-closed)`)
      await sleep(10)
      continue
    }
    try {
      return await fn()
    } finally {
      try { fs.closeSync(fd) } catch { /* ignore */ }
      try { fs.unlinkSync(lockPath) } catch { /* ignore */ }
    }
  }
}

async function withGroupLock(groupDir, fn) {
  if (hasFlock()) return withFlock(groupDir, fn)
  return withLockfile(groupDir, fn)
}

function scanStream(filePath) {
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error('No existing regular events.jsonl stream inside the group lock')
  const raw = fs.readFileSync(filePath, 'utf8')
  const lines = raw.trimEnd().split('\n')
  let lastSeq = 0
  let groupId = null
  let initEventId = null
  let disbanded = false
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t) continue
    try {
      const parsed = JSON.parse(t)
      if (typeof parsed?.seq === 'number' && parsed.seq > lastSeq) lastSeq = parsed.seq
      if (parsed?.type === 'group.init') {
        groupId = typeof parsed.data?.group_id === 'string' ? parsed.data.group_id : null
        initEventId = typeof parsed.id === 'string' ? parsed.id : null
        disbanded = false
      } else if (parsed?.type === 'group.disband') {
        disbanded = true
      }
    } catch {
      if (i === lines.length - 1) throw new Error('events.jsonl ends with an invalid or truncated JSON line; refusing to append')
    }
  }
  return { lastSeq, missingLf: raw.length > 0 && !raw.endsWith('\n'), groupId, initEventId, disbanded }
}

async function appendEvent(groupDir, type, data, expectedGroup) {
  return withGroupLock(groupDir, () => {
    const filePath = path.join(groupDir, EVENTS_FILENAME)
    const scan = scanStream(filePath)
    if (expectedGroup.envId && scan.groupId !== expectedGroup.envId) {
      throw new Error(`DEV_ORCHESTRATION_GROUP_ID mismatch (injected=${expectedGroup.envId}, actual=${scan.groupId})`)
    }
    if (!scan.groupId || !scan.initEventId || scan.groupId !== expectedGroup.groupId || scan.initEventId !== expectedGroup.initEventId) {
      throw new Error('Group identity changed inside the lock; refusing to append')
    }
    if (scan.disbanded) {
      throw new Error(`Group is disbanded; refusing to append '${type}' (read-only)`)
    }
    const evt = {
      v: SCHEMA_VERSION,
      seq: scan.lastSeq + 1,
      id: `evt_${crypto.randomBytes(6).toString('hex')}`,
      ts: Date.now(),
      type,
      data,
    }
    let line = `${JSON.stringify(evt)}\n`
    if (scan.missingLf) line = `\n${line}`
    const fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0))
    try {
      fs.writeSync(fd, line, undefined, 'utf8')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    return evt
  })
}

/** Extract ordered unique member ids: resolve @{id} directly by id FIRST, mask code + emails. */
function extractMentionIds(text, membersMap) {
  if (!text) return []
  const candidates = []
  const seenToken = new Set()
  for (const [id, m] of membersMap.entries()) {
    for (const tok of [m.name, id]) {
      if (!tok) continue
      if (!seenToken.has(tok)) {
        seenToken.add(tok)
        candidates.push({ token: tok, id })
      }
    }
  }
  candidates.sort((a, b) => b.token.length - a.token.length)

  const combined = /`[^`]+`|[^\s@，,。:：、；;！？!（）()\[\]【】《》]+@[^\s@，,。:：、；;！？!（）()\[\]【】《》]+\.[^\s@，,。:：、；;！？!（）()\[\]【】《》]+|@\{[A-Za-z0-9_-]+\}|\{[A-Za-z0-9_-]+\}/g

  const found = []
  const seen = new Set()
  const flushPlain = (seg) => {
    let i = 0
    while (i < seg.length) {
      if (seg[i] === '@') {
        if (i > 0 && /[A-Za-z0-9._%+-]/.test(seg[i - 1])) { i++; continue }
        const rest = seg.slice(i + 1)
        for (const c of candidates) {
          if (!rest.startsWith(c.token)) continue
          if (/^[\x00-\x7f]+$/.test(c.token) && rest.length > c.token.length && /[A-Za-z0-9_-]/.test(rest[c.token.length])) continue
          if (!seen.has(c.id)) { seen.add(c.id); found.push(c.id) }
          break
        }
      }
      i++
    }
  }

  let last = 0
  let m
  combined.lastIndex = 0
  while ((m = combined.exec(text))) {
    if (m.index > last) flushPlain(text.slice(last, m.index))
    const span = m[0]
    if (span[0] === '@') {
      const id = span.slice(2, -1)
      if (membersMap.has(id) && !seen.has(id)) { seen.add(id); found.push(id) }
    }
    last = m.index + span.length
  }
  if (last < text.length) flushPlain(text.slice(last))
  return found
}

function expandAndExtractMentions(text, membersMap) {
  const raw = String(text || '')
  const mentions = extractMentionIds(raw, membersMap)
  const expanded = raw.replace(MEMBER_REF_RE, (full, at, mid) => {
    const m = membersMap.get(mid)
    return m ? `${at}${m.name}` : full
  })
  return { text: expanded, mentions }
}

const TOOLS = [
  {
    name: 'group_post',
    description: 'Post a self-contained, outsider-readable milestone update, immediate reply to a Boss @mention, blocker, or delivery summary into the active Project Group Chat. Supports Markdown and @mentions. Prefer matching the group language and explaining what changed, why, and the visible impact in plain language (put commit hashes, branch codes, and test commands in the collapsible evidence array).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Member ID (defaults to ORCA_GROUP_MEMBER).' },
        text: { type: 'string', description: 'Self-contained Markdown message text (supports @nickname and @{member_id}).' },
        evidence: { type: 'array', items: { type: 'string' }, description: 'Optional test/verification evidence lines.' },
        rationale: { type: 'array', items: { type: 'string' }, description: 'Optional collapsible rationale bullets.' },
        meta: { type: 'string', description: 'Optional short tag such as "✓ 已交付" or "⚠ 卡点".' },
        group_dir: { type: 'string', description: 'Optional explicit group state directory.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'group_status',
    description: 'Update your live status badge (and optional responsibility/duty description) in the active Project Group Chat.',
    inputSchema: {
      type: 'object',
      properties: {
        member: { type: 'string', description: 'Member ID (defaults to ORCA_GROUP_MEMBER).' },
        status: { type: 'string', description: 'Short status such as 工作中 / 已交付 / 卡点.' },
        duty: { type: 'string', description: 'Optional one-line description of what this member owns in the task.' },
        group_dir: { type: 'string' },
      },
      required: ['status'],
    },
  },
  {
    name: 'group_brief',
    description: 'Update the shared Task Brief (background, goal, scope, acceptance, current phase, and one-line progress summary) so anyone opening the Project Group Chat immediately understands the task context and current progress.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional updated group title.' },
        background: { type: 'string', description: 'Why this task is needed (context/problem statement).' },
        goal: { type: 'string', description: 'Primary objective of the task.' },
        scope: { type: 'string', description: 'Modules/deliverables in scope.' },
        acceptance: { type: 'string', description: 'Clear acceptance criteria.' },
        phase: { type: 'string', description: 'Current stage, e.g. 需求对齐 / 方案评审 / 并行实现 / 独立审计 / 已交付.' },
        summary: { type: 'string', description: 'Plain-language one-sentence summary of current progress.' },
        group_dir: { type: 'string' },
      },
    },
  },
  {
    name: 'group_decision',
    description: 'Post a clickable Decision Card into the active Project Group Chat.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        text: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        from: { type: 'string' },
        gate_id: { type: 'string' },
        group_dir: { type: 'string' },
      },
      required: ['title', 'text', 'options'],
    },
  },
  {
    name: 'group_read',
    description: 'Read recent events from the active Project Group Chat.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'number', description: 'Only return events with seq > since (default: 0).' },
        group_dir: { type: 'string' },
      },
    },
  },
]

function resolveMember(explicit, members, argName, fallback) {
  const id = explicit || process.env.DEV_ORCHESTRATION_GROUP_MEMBER || process.env.ORCA_GROUP_MEMBER || fallback
  if (!id) throw new Error(`Specify ${argName} or set DEV_ORCHESTRATION_GROUP_MEMBER`)
  if (id !== fallback && !members.has(id)) throw new Error(`Unknown member id '${id}'`)
  return id
}

async function handleToolCall(name, args = {}) {
  const groupDir = resolveGroupDir(args.group_dir)
  const { groupId, initEventId, active, disbanded, members } = loadGroup(groupDir)
  if (!groupId) throw new Error(`No initialized Project Group Chat found at ${groupDir}`)

  if (name === 'group_read') {
    const events = readEvents(groupDir, Number(args.since || 0))
    return { group_dir: groupDir, group_id: groupId, active, disbanded, count: events.length, events }
  }

  if (!active || disbanded) throw new Error('Group is disbanded (read-only)')
  if (!initEventId) throw new Error('Group has no valid initialization event')
  const expectedGroup = { groupId, initEventId, envId: process.env.DEV_ORCHESTRATION_GROUP_ID || null }

  if (name === 'group_status') {
    const member = resolveMember(args.member, members, 'member')
    const status = String(args.status || '')
    const payload = { id: member, status }
    if (typeof args.duty === 'string' && args.duty.trim()) payload.duty = args.duty.trim()
    const evt = await appendEvent(groupDir, 'member.upsert', payload, expectedGroup)
    return { ok: true, seq: evt.seq, member, status }
  }

  if (name === 'group_brief') {
    const fields = ['title', 'background', 'goal', 'scope', 'acceptance', 'phase', 'summary']
    const payload = {}
    for (const f of fields) {
      if (typeof args[f] === 'string') payload[f] = args[f].trim()
    }
    if (Object.keys(payload).length === 0) throw new Error('Specify at least one brief field (background, goal, scope, acceptance, phase, summary, or title)')
    const evt = await appendEvent(groupDir, 'group.update', payload, expectedGroup)
    return { ok: true, seq: evt.seq, updated: payload }
  }

  if (name === 'group_decision') {
    const title = String(args.title || '').trim()
    const rawText = String(args.text || '').trim()
    if (!title) throw new Error('Decision title cannot be empty')
    if (!rawText) throw new Error('Decision text cannot be empty')
    const options = Array.isArray(args.options)
      ? [...new Set(args.options.map(String).map((s) => s.trim()).filter(Boolean))]
      : []
    if (options.length === 0) throw new Error('Decision must have at least one non-empty option')
    const from = resolveMember(args.from, members, 'from', 'owner')
    const decisionId = `dec_${crypto.randomBytes(4).toString('hex')}`
    const { text } = expandAndExtractMentions(rawText, members)
    const evt = await appendEvent(groupDir, 'decision.open', {
      decision_id: decisionId,
      from,
      title,
      text,
      options,
      ...(args.gate_id ? { gate_id: String(args.gate_id) } : {}),
    }, expectedGroup)
    return { ok: true, decision_id: decisionId, seq: evt.seq }
  }

  if (name === 'group_post') {
    const from = resolveMember(args.from, members, 'from')
    const rawText = String(args.text || '').trim()
    if (!rawText) throw new Error('Message text cannot be empty')
    const { text, mentions } = expandAndExtractMentions(rawText, members)
    const data = { from, text, mentions, directive: false }
    if (Array.isArray(args.evidence) && args.evidence.length) data.evidence = args.evidence.map(String)
    if (Array.isArray(args.rationale) && args.rationale.length) {
      data.rationale = { summary: '决策依据', items: args.rationale.map(String) }
    }
    if (args.meta) data.meta = String(args.meta)
    const evt = await appendEvent(groupDir, 'msg.post', data, expectedGroup)
    return { ok: true, id: evt.id, seq: evt.seq, mentions }
  }

  throw new Error(`Unknown tool: ${name}`)
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

async function respond(req) {
  const { id, method, params } = req
  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'dev-orchestration-group', version: '0.1.0' },
        },
      })
    } else if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
    } else if (method === 'tools/call') {
      const output = await handleToolCall(params?.name, params?.arguments || {})
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(output, null, 2) }] },
      })
    } else if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} })
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
    }
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      },
    })
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
let queue = Promise.resolve()
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let req
  try {
    req = JSON.parse(trimmed)
  } catch {
    return // malformed line: keep reading the next one
  }
  if (!req || typeof req !== 'object') return
  if (req.id === undefined || req.id === null) return // notification
  queue = queue.then(() => respond(req)).catch(() => {})
})
