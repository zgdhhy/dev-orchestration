(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { ROLE_META, esc } = UI

  const EMAIL_LOCAL_CHAR_RE = /[\p{L}\p{N}._%+-]/u
  const ASCII_EMAIL_LEFT_RE = /[A-Za-z0-9._%+-]/
  const ASCII_TOKEN_RE = /^[\x00-\x7f]+$/
  const ASCII_WORD_CONT_RE = /[A-Za-z0-9_-]/
  const DOMAIN_AFTER_AT_RE = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+(?:[\p{L}]{2,63}|xn--[A-Za-z0-9-]{2,59})(?![\p{L}\p{N}_-])/u
  const DOMAIN_CONT_CHAR_RE = /[\p{L}\p{N}]/u
  const SAFE_URL_RE = /^(?:https?:\/\/|mailto:)/i

  function splitInlineCode(raw) {
    const src = String(raw == null ? '' : raw)
    const segments = []
    let cursor = 0
    let i = 0
    while (i < src.length) {
      if (src[i] !== '`') {
        i++
        continue
      }
      let ticks = 1
      while (i + ticks < src.length && src[i + ticks] === '`') ticks++
      const fence = src.slice(i, i + ticks)
      let closeIdx = -1
      let searchFrom = i + ticks
      while (searchFrom < src.length) {
        const nextTick = src.indexOf(fence, searchFrom)
        if (nextTick === -1) break
        const nlBetween = src.indexOf('\n', i + ticks)
        if (nlBetween !== -1 && nlBetween < nextTick) break
        const afterFence = nextTick + ticks
        if (afterFence >= src.length || src[afterFence] !== '`') {
          closeIdx = nextTick
          break
        }
        searchFrom = nextTick + 1
      }
      if (closeIdx !== -1 && closeIdx > i + ticks) {
        if (i > cursor) {
          segments.push({ type: 'text', text: src.slice(cursor, i) })
        }
        segments.push({ type: 'code', text: src.slice(i + ticks, closeIdx) })
        i = closeIdx + ticks
        cursor = i
      } else {
        i += ticks
      }
    }
    if (cursor < src.length) {
      segments.push({ type: 'text', text: src.slice(cursor) })
    }
    return segments
  }

  function buildMemberMatcher(members) {
    const list = Array.isArray(members) ? members : []
    const byId = new Map()
    const candidates = []
    for (let i = 0; i < list.length; i++) {
      const m = list[i]
      if (!m || !m.id) continue
      byId.set(m.id, m)
      if (m.name) {
        candidates.push({ token: String(m.name), member: m, isAscii: ASCII_TOKEN_RE.test(String(m.name)), kind: 'name' })
      }
      candidates.push({ token: String(m.id), member: m, isAscii: ASCII_TOKEN_RE.test(String(m.id)), kind: 'id' })
    }
    candidates.sort((a, b) => {
      if (b.token.length !== a.token.length) return b.token.length - a.token.length
      if (a.kind !== b.kind) return a.kind === 'name' ? -1 : 1
      return 0
    })
    return { byId, candidates }
  }

  function tokenizeTextSegment(seg, matcher, outTokens) {
    if (!seg) return
    const { byId, candidates } = matcher
    let plainStart = 0
    let i = 0

    while (i < seg.length) {
      if (seg[i] !== '@') {
        i++
        continue
      }

      const prevChar = i > 0 ? seg[i - 1] : ''
      const rest = seg.slice(i + 1)

      if (prevChar && ASCII_EMAIL_LEFT_RE.test(prevChar)) {
        i++
        continue
      }

      if (prevChar && EMAIL_LOCAL_CHAR_RE.test(prevChar)) {
        const dm = rest.match(DOMAIN_AFTER_AT_RE)
        if (dm) {
          i += 1 + dm[0].length
          continue
        }
      }

      if (rest.startsWith('{')) {
        const closeBrace = rest.indexOf('}')
        if (closeBrace > 1) {
          const explicitId = rest.slice(1, closeBrace)
          if (!/[\s@{]/.test(explicitId) && byId.has(explicitId)) {
            const member = byId.get(explicitId)
            if (i > plainStart) {
              outTokens.push({ type: 'text', text: seg.slice(plainStart, i) })
            }
            outTokens.push({
              type: 'mention',
              memberId: member.id,
              role: member.role || 'worker',
              display: `@${member.name || member.id}`,
              raw: seg.slice(i, i + 1 + closeBrace + 1),
            })
            i += 1 + closeBrace + 1
            plainStart = i
            continue
          }
        }
      }

      let matched = null
      for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
        const c = candidates[cIdx]
        if (!c.token || !rest.startsWith(c.token)) continue
        const nextChar = rest.length > c.token.length ? rest[c.token.length] : ''
        const nextNextChar = rest.length > c.token.length + 1 ? rest[c.token.length + 1] : ''
        if (c.isAscii && nextChar && ASCII_WORD_CONT_RE.test(nextChar)) continue
        if (nextChar === '.' && nextNextChar && DOMAIN_CONT_CHAR_RE.test(nextNextChar)) continue
        matched = c
        break
      }

      if (matched) {
        if (i > plainStart) {
          outTokens.push({ type: 'text', text: seg.slice(plainStart, i) })
        }
        outTokens.push({
          type: 'mention',
          memberId: matched.member.id,
          role: matched.member.role || 'worker',
          display: `@${matched.token}`,
          raw: `@${matched.token}`,
        })
        i += 1 + matched.token.length
        plainStart = i
      } else {
        i++
      }
    }

    if (plainStart < seg.length) {
      outTokens.push({ type: 'text', text: seg.slice(plainStart) })
    }
  }

  function tokenizeRichText(text, members) {
    const codeSplit = splitInlineCode(text)
    const matcher = buildMemberMatcher(members)
    const tokens = []
    for (let i = 0; i < codeSplit.length; i++) {
      const part = codeSplit[i]
      if (part.type === 'code') {
        tokens.push(part)
      } else {
        tokenizeTextSegment(part.text, matcher, tokens)
      }
    }
    return tokens
  }

  function renderMentionedPlain(seg, matcher) {
    const tokens = []
    tokenizeTextSegment(seg, matcher, tokens)
    let out = ''
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      if (t.type === 'mention') {
        out += `<span class="mention" data-member-id="${esc(t.memberId)}">${esc(t.display)}</span>`
      } else {
        out += esc(t.text)
      }
    }
    return out
  }

  function formatInlineStyles(seg, matcher) {
    const placeholders = []
    const stash = (html) => {
      const key = `\u0000MD${placeholders.length}\u0000`
      placeholders.push(html)
      return key
    }

    let work = seg.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, rawUrl) => {
      const url = String(rawUrl || '').trim()
      if (!SAFE_URL_RE.test(url)) return full
      return stash(`<a class="md-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${formatInlineNoLinks(label, matcher)}</a>`)
    })

    work = formatInlineNoLinks(work, matcher)
    return work.replace(/\u0000MD(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] || '')
  }

  function mentionClassForRole(role) {
    const rm = ROLE_META && ROLE_META[role]
    return rm && rm.css ? `mention ${rm.css}` : 'mention'
  }

  function formatInlineNoLinks(seg, matcher) {
    const mentionSlots = []
    const tokens = []
    tokenizeTextSegment(seg, matcher, tokens)
    let escaped = ''
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      if (t.type === 'mention') {
        const key = `\u0001MN${mentionSlots.length}\u0001`
        mentionSlots.push(`<span class="${mentionClassForRole(t.role)}" data-member-id="${esc(t.memberId)}">${esc(t.display)}</span>`)
        escaped += key
      } else {
        escaped += esc(t.text)
      }
    }

    escaped = escaped
      .replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__([^_\n]+?)__(?=[^\w]|$)/g, '$1<strong>$2</strong>')
      .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
      .replace(/(^|[^\w*])\*([^*\n]+?)\*(?=[^\w*]|$)/g, '$1<em>$2</em>')

    return escaped.replace(/\u0001MN(\d+)\u0001/g, (_, idx) => mentionSlots[Number(idx)] || '')
  }

  function renderInlineHtml(text, members, matcherOpt) {
    const matcher = matcherOpt || buildMemberMatcher(members)
    const parts = splitInlineCode(text)
    let html = ''
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (part.type === 'code') {
        const isShortChip = part.text.length > 0 && part.text.length <= 22 && !/\s/.test(part.text)
        html += `<code${isShortChip ? ' class="code-chip"' : ''}>${esc(part.text)}</code>`
      } else {
        html += formatInlineStyles(part.text, matcher)
      }
    }
    return html
  }

  function splitTableRow(line) {
    let trimmed = line.trim()
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
    return trimmed.split('|').map((c) => c.trim())
  }

  function isTableSepLine(line) {
    const t = line.trim()
    if (!t.includes('|') || !t.includes('-')) return false
    const cells = splitTableRow(t)
    return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))
  }

  function isBlockStarter(line, nextLine) {
    const t = line.trim()
    if (!t) return true
    if (/^```/.test(t)) return true
    if (/^#{1,4}\s+/.test(t)) return true
    if (/^(?:---+|\*\*\*+|___+)$/.test(t)) return true
    if (/^>\s?/.test(t)) return true
    if (/^[-*+]\s+/.test(t)) return true
    if (/^\d+\.\s+/.test(t)) return true
    if (t.includes('|') && nextLine !== undefined && isTableSepLine(nextLine)) return true
    return false
  }

  function renderRichHtml(text, members, opts) {
    const raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n')
    const matcher = buildMemberMatcher(members)
    if (opts && opts.inlineOnly) {
      return renderInlineHtml(raw, members, matcher).replace(/\n/g, '<br>')
    }

    const lines = raw.split('\n')
    const blocks = []
    let i = 0

    while (i < lines.length) {
      const line = lines[i]
      const trimmed = line.trim()

      if (!trimmed) {
        i++
        continue
      }

      const fenceMatch = /^```([A-Za-z0-9_.+-]*)\s*$/.exec(trimmed)
      if (fenceMatch) {
        const lang = fenceMatch[1] || ''
        const codeLines = []
        i++
        while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
          codeLines.push(lines[i])
          i++
        }
        if (i < lines.length) i++
        const codeText = codeLines.join('\n')
        const headLbl = lang || 'code'
        blocks.push(
          `<div class="md-code-block">` +
            `<div class="md-code-head"><span>${esc(headLbl)}</span><button class="md-code-copy" type="button" data-copy-code="1">复制</button></div>` +
            `<pre class="md-code-pre slim-scroll"><code>${esc(codeText)}</code></pre>` +
          `</div>`
        )
        continue
      }

      const hMatch = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(trimmed)
      if (hMatch) {
        const lvl = hMatch[1].length
        blocks.push(`<div class="md-h md-h${lvl}">${renderInlineHtml(hMatch[2], members, matcher)}</div>`)
        i++
        continue
      }

      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        blocks.push('<hr class="md-hr">')
        i++
        continue
      }

      if (/^>\s?/.test(trimmed)) {
        const qLines = []
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ''))
          i++
        }
        blocks.push(`<blockquote class="md-quote">${renderInlineHtml(qLines.join('\n'), members, matcher).replace(/\n/g, '<br>')}</blockquote>`)
        continue
      }

      if (trimmed.includes('|') && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
        const headers = splitTableRow(trimmed)
        i += 2
        const bodyRows = []
        while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !/^```/.test(lines[i].trim())) {
          bodyRows.push(splitTableRow(lines[i]))
          i++
        }
        const ths = headers.map((h) => `<th>${renderInlineHtml(h, members, matcher)}</th>`).join('')
        const trs = bodyRows.map((row) => {
          const tds = headers.map((_, colIdx) => `<td>${renderInlineHtml(row[colIdx] || '', members, matcher)}</td>`).join('')
          return `<tr>${tds}</tr>`
        }).join('')
        blocks.push(`<div class="md-table-wrap slim-scroll"><table class="md-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`)
        continue
      }

      if (/^[-*+]\s+/.test(trimmed)) {
        const items = []
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          const content = lines[i].trim().replace(/^[-*+]\s+/, '')
          const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(content)
          if (taskMatch) {
            const checked = taskMatch[1].toLowerCase() === 'x'
            items.push(`<li class="md-task"><span class="md-task-box${checked ? ' is-checked' : ''}">${checked ? '✓' : ''}</span><span>${renderInlineHtml(taskMatch[2], members, matcher)}</span></li>`)
          } else {
            items.push(`<li>${renderInlineHtml(content, members, matcher)}</li>`)
          }
          i++
        }
        blocks.push(`<ul class="md-list">${items.join('')}</ul>`)
        continue
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items = []
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          const content = lines[i].trim().replace(/^\d+\.\s+/, '')
          items.push(`<li>${renderInlineHtml(content, members, matcher)}</li>`)
          i++
        }
        blocks.push(`<ol class="md-list">${items.join('')}</ol>`)
        continue
      }

      const pLines = []
      while (i < lines.length && lines[i].trim() && !isBlockStarter(lines[i], lines[i + 1])) {
        pLines.push(lines[i])
        i++
      }
      if (!pLines.length) {
        pLines.push(lines[i])
        i++
      }
      const pHtml = pLines.map((l) => renderInlineHtml(l, members, matcher)).join('<br>')
      blocks.push(`<p>${pHtml}</p>`)
    }

    if (blocks.length === 0) return ''
    if (blocks.length === 1 && blocks[0].startsWith('<p>') && blocks[0].endsWith('</p>')) {
      return blocks[0].slice(3, -4)
    }
    return blocks.join('')
  }

  window.__projectGroupTokenize = tokenizeRichText
  window.__projectGroupRenderMarkdown = renderRichHtml
  Object.assign(UI, { ASCII_EMAIL_LEFT_RE, tokenizeRichText, renderRichHtml, renderInlineHtml })
})()
