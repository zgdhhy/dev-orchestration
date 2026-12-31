/** Markdown and standalone HTML archive exporters for Project Group Chat snapshots. */
import type { GroupMember, GroupMessage, GroupStateSnapshot, MemberRole } from '../protocol'
import { tokenizeMentions } from './mentions'

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function mdCode(s: string): string {
  if (!s.includes('`')) return `\`${s}\``
  if (!s.includes('``')) return `\`\`${s}\`\``
  return `\`\`\`\n${s}\n\`\`\``
}

function richHtml(text: string, membersById: Map<string, GroupMember>): string {
  return tokenizeMentions(text, membersById)
    .map((tok) => {
      if (tok.kind === 'code') return `<code>${escapeHtml(tok.text)}</code>`
      if (tok.kind === 'mention') return `<span class="mention">@${escapeHtml(tok.text)}</span>`
      return escapeHtml(tok.text)
    })
    .join('')
    .replace(/\n/g, '<br>')
}

function richMarkdown(text: string, membersById: Map<string, GroupMember>): string {
  return tokenizeMentions(text, membersById)
    .map((tok) => {
      if (tok.kind === 'code') return mdCode(tok.text)
      if (tok.kind === 'mention') return `@${tok.text}`
      return tok.text
    })
    .join('')
}

function normalizeRationale(raw: GroupMessage['rationale'], lang: 'zh' | 'en'): { summary: string; items: string[] } | null {
  if (!raw) return null
  const defaultSummary = lang === 'zh' ? '选模与决策依据' : 'Decision rationale'
  if (typeof raw === 'string') {
    const text = raw.trim()
    return text ? { summary: defaultSummary, items: [text] } : null
  }
  if (Array.isArray(raw)) {
    const items = raw.map((x) => String(x).trim()).filter(Boolean)
    return items.length ? { summary: defaultSummary, items } : null
  }
  if (typeof raw === 'object') {
    const summary = String(raw.summary || defaultSummary).trim()
    const items = (raw.items || []).map((x) => String(x).trim()).filter(Boolean)
    return items.length ? { summary, items } : null
  }
  return null
}

const ROLE_LABELS: Record<'zh' | 'en', Record<MemberRole, string>> = {
  zh: { boss: '老板', coordinator: '主控', advisor: '参谋', worker: '执行', auditor: '审计' },
  en: { boss: 'Boss', coordinator: 'Lead', advisor: 'Advisor', worker: 'Worker', auditor: 'Auditor' },
}

function replyLabel(isZh: boolean): string {
  return isZh ? '回复' : 'Reply'
}

export function exportMarkdown(state: GroupStateSnapshot): string {
  const isZh = state.lang !== 'en'
  const lang = isZh ? 'zh' : 'en'
  const colon = isZh ? '：' : ': '
  const byId = new Map(state.members.map((m) => [m.id, m]))
  const decById = new Map(state.decisions.map((d) => [d.decision_id, d]))
  const riskLabel = isZh
    ? { low: '低', standard: '中', high: '高' }[state.risk]
    : { low: 'Low', standard: 'Standard', high: 'High' }[state.risk]

  const title = state.announcement_title || state.title || '项目群'
  const lines: string[] = [
    isZh
      ? `> **📌 群公告 · ${title}**（风险：${riskLabel}）`
      : `> **📌 Pinned · ${title}** (Risk: ${riskLabel})`,
  ]
  const bits: string[] = []
  if (state.goal) bits.push(`**${isZh ? '目标' : 'Goal'}**${colon}${state.goal}`)
  if (state.acceptance) bits.push(`**${isZh ? '验收' : 'Acceptance'}**${colon}${state.acceptance}`)
  if (bits.length) lines.push(`> ${bits.join(isZh ? ' ｜ ' : ' | ')}`)
  lines.push('')

  for (const msg of state.messages) {
    if (msg.type === 'system') {
      lines.push(`*— ${richMarkdown(msg.text, byId)} —*`)
      continue
    }
    const sender = byId.get(msg.from || '') || { id: msg.from || '?', role: 'worker' as MemberRole, name: msg.from || '?', agent: '', model: '', effort: '', worktree: '', tag: '' }
    const roleLbl = ROLE_LABELS[lang][sender.role]
    const head = sender.role === 'boss'
      ? (sender.name === roleLbl ? roleLbl : `${roleLbl} · ${sender.name}`)
      : sender.role === 'coordinator'
        ? `${roleLbl} · ${sender.name}`
        : `\`[${roleLbl}]\` ${sender.name}`

    const metaBits = sender.role === 'boss'
      ? [msg.meta].filter(Boolean)
      : [sender.agent, [sender.model, sender.effort].filter(Boolean).join('/'), sender.worktree, sender.tag, msg.meta].filter(Boolean)
    const metaStr = metaBits.length ? (isZh ? `（${metaBits.join(' · ')}）` : ` (${metaBits.join(' · ')})`) : ''

    const body = richMarkdown(msg.text, byId)
    if (msg.type === 'decision') {
      const dec = decById.get(msg.decision_id || '')
      lines.push(`- **${head}**${metaStr}${colon}**[${msg.title || (isZh ? '待拍板' : 'Decision')}]** ${body}`)
      for (const [idx, opt] of (dec?.options || msg.options || []).entries()) {
        lines.push(`  ${idx + 1}. ${opt}${opt === dec?.choice ? ' ✓' : ''}`)
      }
      if (dec?.status === 'resolved') {
        lines.push(`  - **${isZh ? '已拍板' : 'Resolved'}**: ${dec.choice}${dec.note ? ` · ${dec.note}` : ''}`)
      }
      if (msg.reply_to) lines.push(`  - ↩ ${replyLabel(isZh)} \`${msg.reply_to}\``)
      // Decision receipts must be rendered (do NOT `continue` before them).
      for (const r of state.receipts[msg.id] || []) lines.push(`  - _${r.detail || r.status}_`)
      continue
    }

    lines.push(`- **${head}**${metaStr}${colon}${body}`)
    if (msg.reply_to) lines.push(`  - ↩ ${replyLabel(isZh)} \`${msg.reply_to}\``)
    const rationale = normalizeRationale(msg.rationale, lang)
    if (rationale) {
      lines.push(`  - **${rationale.summary}**: ${rationale.items.map((it) => richMarkdown(it, byId)).join('; ')}`)
    }
    if (msg.evidence) {
      const list = Array.isArray(msg.evidence) ? msg.evidence : [msg.evidence]
      for (const item of list) lines.push(`  - \`${item}\``)
    }
    if (msg.card && typeof msg.card === 'object' && msg.card.items?.length) {
      const citems = msg.card.items.map((x) => richMarkdown(String(x), byId))
      if (msg.card.title) lines.push(`  - **${msg.card.title}**: ${citems.join('; ')}`)
      else for (const x of citems) lines.push(`  - ${x}`)
    }
    for (const r of state.receipts[msg.id] || []) lines.push(`  - _${r.detail || r.status}_`)
  }

  const statuses = state.members.filter((m) => m.role !== 'boss' && m.status).map((m) => `${m.name}(${m.status})`)
  if (statuses.length) lines.push('', `> **${isZh ? '状态' : 'Status'}**${colon}${statuses.join(' · ')}`)
  return `${lines.join('\n').trimEnd()}\n`
}

function avatarSymbolId(memberId: string): string {
  return `av-${memberId.replace(/[^A-Za-z0-9_-]/g, '_')}`
}

function svgInnerFromDataUri(uri: string): { inner: string; viewBox: string | null } | null {
  if (!uri || !uri.startsWith('data:image/svg+xml;base64,')) return null
  try {
    const raw = Buffer.from(uri.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8')
    const m = /<svg[^>]*>([\s\S]*)<\/svg>/i.exec(raw)
    if (!m) return null
    const vb = /<svg[^>]*viewBox="([^"]+)"/i.exec(raw)
    return { inner: m[1], viewBox: vb ? vb[1] : null }
  } catch {
    return null
  }
}

function renderAvatarTag(av: string | null | undefined, className: string): string {
  if (!av) return ''
  if (av.startsWith('#')) return `<svg class="${className}"><use href="${av}"/></svg>`
  return `<img class="${className}" src="${av}" alt="">`
}

export function exportStandaloneHtml(state: GroupStateSnapshot): string {
  const isZh = state.lang !== 'en'
  const lang = isZh ? 'zh' : 'en'
  const byId = new Map(state.members.map((m) => [m.id, m]))
  const decById = new Map(state.decisions.map((d) => [d.decision_id, d]))
  const roleCss: Record<MemberRole, string> = {
    boss: 'r-boss', coordinator: 'r-owner', advisor: 'r-advisor', worker: 'r-worker', auditor: 'r-auditor',
  }
  const riskInfo = isZh
    ? { low: ['低', 'risk-low'], standard: ['中', 'risk-standard'], high: ['高', 'risk-high'] }[state.risk]
    : { low: ['Low', 'risk-low'], standard: ['Standard', 'risk-standard'], high: ['High', 'risk-high'] }[state.risk]

  const symbols: string[] = []
  const avatarUse = new Map<string, string | null>()
  for (const m of state.members) {
    const dec = m.avatarDataUri ? svgInnerFromDataUri(m.avatarDataUri) : null
    if (dec) {
      const sid = avatarSymbolId(m.id)
      symbols.push(`<symbol id="${sid}"${dec.viewBox ? ` viewBox="${dec.viewBox}"` : ''}>${dec.inner}</symbol>`)
      avatarUse.set(m.id, `#${sid}`)
    } else {
      avatarUse.set(m.id, m.avatarDataUri ? m.avatarDataUri : null)
    }
  }

  const fmtText = (raw: string): string => richHtml(raw, byId)

  const memberChips = state.members
    .filter((m) => m.role !== 'boss')
    .map((m) => {
      const avHtml = renderAvatarTag(avatarUse.get(m.id), 'av-img-sm')
      const spec = [m.model, m.effort, m.worktree].filter(Boolean).join(' / ')
      const metaHtml = spec ? `<span class="meta">${escapeHtml(spec)}</span>` : ''
      return `<span class="m-chip">${avHtml}<strong>${escapeHtml(m.name)}</strong><span>${escapeHtml(ROLE_LABELS[lang][m.role])}</span>${metaHtml}</span>`
    })

  const rows = state.messages.map((msg) => {
    if (msg.type === 'system') {
      return `<div class="sys">— ${fmtText(msg.text)} —</div>`
    }
    const sender = byId.get(msg.from || '') || {
      id: msg.from || 'unknown', role: 'worker' as MemberRole, name: msg.from || '?', agent: '', model: '', effort: '', worktree: '', tag: '',
    }
    const role: MemberRole = sender.role
    const name = sender.name || msg.from || '?'
    const avHtml = renderAvatarTag(avatarUse.get(sender.id), 'av-img')
    const cls = role === 'boss' ? 'msg boss' : role === 'coordinator' ? 'msg coordinator' : 'msg'
    const timeStr = msg.ts ? new Date(msg.ts).toTimeString().slice(0, 8) : ''
    const metaTag = msg.meta ? `<span class="mtag">${escapeHtml(msg.meta)}</span>` : ''

    const extras: string[] = []
    let body = ''
    if (msg.type === 'decision') {
      const dec = decById.get(msg.decision_id || '')
      const chosen = dec?.choice
      const opts = (dec?.options || msg.options || []).map((o) => {
        const isChosen = o === chosen
        return `<span class="opt${isChosen ? ' chosen' : ''}">${isChosen ? '✓ ' : ''}${escapeHtml(o)}</span>`
      }).join('')
      let statusNote = ''
      if (dec?.status === 'resolved') {
        statusNote = `<div class="dec-status">${isZh ? '已拍板' : 'Resolved'}: ${escapeHtml(dec.choice || '')}${dec.note ? ` · ${escapeHtml(dec.note)}` : ''}</div>`
      }
      extras.push(`<div class="dec"><div class="dec-t">${escapeHtml(msg.title || (isZh ? '待拍板' : 'Decision'))}</div><div>${fmtText(msg.text)}</div><div class="dec-opts">${opts}</div>${statusNote}</div>`)
    } else {
      body = fmtText(msg.text)
      const rationale = normalizeRationale(msg.rationale, lang)
      if (rationale) {
        const lis = rationale.items.map((it) => `<li>${fmtText(it)}</li>`).join('')
        extras.push(`<details class="rationale"><summary>${escapeHtml(rationale.summary)}</summary><ul>${lis}</ul></details>`)
      }
      if (msg.evidence) {
        const evs = (Array.isArray(msg.evidence) ? msg.evidence : [msg.evidence]).map((e) => `<div>${escapeHtml(String(e))}</div>`).join('')
        extras.push(`<div class="ev">${evs}</div>`)
      }
      if (msg.card && typeof msg.card === 'object' && (msg.card.title || msg.card.items?.length)) {
        const ct = msg.card.title ? `<div class="subcard-title">${escapeHtml(msg.card.title)}</div>` : ''
        const lis = (msg.card.items || []).map((x) => `<li>${fmtText(String(x))}</li>`).join('')
        extras.push(`<div class="subcard">${ct}${lis ? `<ul>${lis}</ul>` : ''}</div>`)
      }
    }
    if (msg.reply_to) {
      extras.push(`<div class="replyto">↩ ${replyLabel(isZh)} <code>${escapeHtml(msg.reply_to)}</code></div>`)
    }

    const modelSpec = role !== 'boss'
      ? [sender?.agent, [sender?.model, sender?.effort].filter(Boolean).join('/')].filter(Boolean).join(' · ')
      : ''
    const modelTag = modelSpec ? `<span class="mtag">${escapeHtml(modelSpec)}</span>` : ''
    const receipts = (state.receipts[msg.id] || [])
      .map((r) => `<span class="rcpt">${escapeHtml(r.detail || r.status)}</span>`)
      .join('')
    return `<div class="${cls}"><div class="av">${avHtml}<span class="pill ${roleCss[role]}">${escapeHtml(ROLE_LABELS[lang][role])}</span></div><div class="mb"><div class="sd"><strong>${escapeHtml(name)}</strong>${modelTag}<span>${escapeHtml(timeStr)}</span>${metaTag}</div><div class="bb">${body}${extras.join('')}</div>${receipts ? `<div class="rcpts">${receipts}</div>` : ''}</div></div>`
  }).join('\n')

  const pinRows: string[] = []
  if (state.announcement_title) pinRows.push(`<div><strong>${isZh ? '公告：' : 'Pinned: '}</strong>${escapeHtml(state.announcement_title)}</div>`)
  if (state.goal) pinRows.push(`<div><strong>${isZh ? '目标：' : 'Goal: '}</strong>${escapeHtml(state.goal)}</div>`)
  if (state.acceptance) pinRows.push(`<div><strong>${isZh ? '验收：' : 'Acceptance: '}</strong>${escapeHtml(state.acceptance)}</div>`)
  const pinned = pinRows.length ? `<div class="pin">${pinRows.join('')}</div>` : ''

  return `<!DOCTYPE html>
<html lang="${isZh ? 'zh-CN' : 'en'}">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(state.announcement_title || state.title || 'Project Group')}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#f8f9fb;--surface:#fff;--fg:#18181b;--muted:#71717a;--border:#e4e4e7;--subtle:#f4f4f5;--accent:#2563eb;--bubble-lead:#eff6ff;--bubble-boss:#fffbeb}
@media(prefers-color-scheme:dark){:root{--bg:#111215;--surface:#18191d;--fg:#f4f4f5;--muted:#9ca3af;--border:#2a2c34;--subtle:#202229;--accent:#60a5fa;--bubble-lead:#1d283a;--bubble-boss:#342615}}
body{font-family:Inter,"Noto Sans CJK SC","Noto Sans SC",-apple-system,sans-serif;font-size:13.5px;line-height:1.58;background:var(--bg);color:var(--fg);padding:20px 16px 40px}
.shell{max-width:920px;margin:0 auto;background:var(--surface);border:1px solid var(--border);border-radius:14px;overflow:hidden}
.top{display:flex;justify-content:space-between;align-items:center;padding:14px 18px;border-bottom:1px solid var(--border);font-weight:650}
.pin{padding:10px 18px;background:var(--subtle);border-bottom:1px solid var(--border);font-size:12.5px;color:var(--muted)}
.pin strong{color:var(--fg)}
.members{display:flex;flex-wrap:wrap;gap:8px;padding:10px 18px;border-bottom:1px solid var(--border)}
.m-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border-radius:999px;background:var(--subtle);font-size:11.5px}
.m-chip .meta{color:var(--muted);font-family:ui-monospace,Menlo,monospace;font-size:10.5px}
.stream{display:flex;flex-direction:column;gap:14px;padding:18px;background:var(--bg)}
.sys{align-self:center;font-size:11.5px;color:var(--muted)}
.msg{display:flex;gap:10px;align-items:flex-start}.msg.boss{flex-direction:row-reverse}
.av{position:relative;width:36px;height:36px;flex-shrink:0}
.av-img,.av-img-sm{width:100%;height:100%;border-radius:10px;display:block;object-fit:cover}
.av-img-sm{width:18px;height:18px;border-radius:50%}
.pill{position:absolute;bottom:-5px;left:50%;transform:translateX(-50%);border-radius:999px;font-size:9px;font-weight:700;color:#fff;padding:1.5px 5px;border:1.5px solid var(--bg);white-space:nowrap}
.r-boss{background:#d97706}.r-owner{background:#2563eb}.r-advisor{background:#7c3aed}.r-worker{background:#059669}.r-auditor{background:#0284c7}
.mb{max-width:78%;display:flex;flex-direction:column;gap:4px}.msg.boss .mb{align-items:flex-end}
.sd{display:flex;gap:6px;font-size:12px;color:var(--muted);align-items:center}.sd strong{color:var(--fg)}
.mtag{font-size:10.5px;color:var(--muted);background:var(--subtle);padding:0 6px;border-radius:999px}
.bb{padding:9px 13px;border-radius:4px 14px 14px 14px;background:var(--surface);border:1px solid var(--border);word-break:break-word}
.msg.coordinator .bb{background:var(--bubble-lead)}.msg.boss .bb{border-radius:14px 4px 14px 14px;background:var(--bubble-boss)}
.bb code{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;padding:1px 4px;border-radius:4px;background:rgba(127,127,127,.16)}
.mention{padding:0 4px;border-radius:4px;background:rgba(37,99,235,.12);color:#1d4ed8;font-weight:600}
@media(prefers-color-scheme:dark){.mention{background:rgba(96,165,250,.16);color:#93c5fd}}
.replyto{margin-top:6px;font-size:11px;color:var(--muted)}
.ev{margin-top:6px;padding:6px 8px;border-radius:6px;background:var(--subtle);font-family:ui-monospace,monospace;font-size:11px;color:var(--muted)}
.rationale{margin-top:8px;padding-top:6px;border-top:1px dashed var(--border);font-size:12px;color:var(--muted)}
.rationale summary{cursor:pointer;font-weight:550}
.rationale ul,.subcard ul{padding-left:16px;margin-top:4px}
.subcard{margin-top:8px;padding:8px 10px;border-radius:8px;background:var(--subtle);font-size:12px}
.subcard-title{font-weight:600;margin-bottom:3px}
.dec{margin-top:8px;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--subtle)}
.dec-t{font-weight:650;margin-bottom:4px}
.dec-opts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.opt{font-size:11.5px;padding:3px 10px;border-radius:999px;border:1px solid var(--border);background:var(--surface);color:var(--muted)}
.opt.chosen{border-color:#059669;background:rgba(16,185,129,.14);color:#059669;font-weight:600}
.dec-status{margin-top:6px;font-size:11.5px;color:#059669}
.rcpts{display:flex;gap:6px;flex-wrap:wrap}.rcpt{font-size:10.5px;color:var(--muted);background:var(--subtle);padding:1px 7px;border-radius:999px}
.risk-low{background:rgba(16,185,129,.14);color:#059669}.risk-standard{background:rgba(14,165,233,.14);color:#0284c7}.risk-high{background:rgba(239,68,68,.14);color:#dc2626}
.risk-pill{font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px}
</style>
</head>
<body>
<div class="shell">
  <div class="top"><span>${escapeHtml(state.announcement_title || state.title || 'Project Group')} (${state.members.length})</span><span class="risk-pill ${riskInfo[1]}">${isZh ? '风险 · ' + riskInfo[0] : 'Risk · ' + riskInfo[0]}</span></div>
  ${pinned}
  ${memberChips.length ? `<div class="members">${memberChips.join('')}</div>` : ''}
  <div class="stream">${rows}</div>
</div>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${symbols.join('')}</defs></svg>
</body>
</html>
`
}
