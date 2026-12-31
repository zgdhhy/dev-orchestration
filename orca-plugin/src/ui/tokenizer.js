(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { esc } = UI

  // =========================================================================
  // Accurate Rich-Text Tokenizer (Inline Code + Full Emails + Real @Members)
  // =========================================================================
  const EMAIL_LOCAL_CHAR_RE = /[\p{L}\p{N}._%+-]/u
  const ASCII_EMAIL_LEFT_RE = /[A-Za-z0-9._%+-]/
  const ASCII_TOKEN_RE = /^[\x00-\x7f]+$/
  const ASCII_WORD_CONT_RE = /[A-Za-z0-9_-]/
  const DOMAIN_AFTER_AT_RE = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+(?:[\p{L}]{2,63}|xn--[A-Za-z0-9-]{2,59})(?![\p{L}\p{N}_-])/u
  const DOMAIN_CONT_CHAR_RE = /[\p{L}\p{N}]/u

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
        // Ensure exact fence length match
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

      // 1. Reject ASCII word/email continuation on the left (e.g. user@w1)
      if (prevChar && ASCII_EMAIL_LEFT_RE.test(prevChar)) {
        i++
        continue
      }

      // 2. Mask full emails including CJK local-parts & IDN domains (e.g. 用户@example.com, 张三@内部.公司)
      if (prevChar && EMAIL_LOCAL_CHAR_RE.test(prevChar)) {
        const dm = rest.match(DOMAIN_AFTER_AT_RE)
        if (dm) {
          i += 1 + dm[0].length
          continue
        }
      }

      // 3. Explicit @{id} syntax: resolve member ID directly so duplicate names never collide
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
              display: `@${member.name || member.id}`,
              raw: seg.slice(i, i + 1 + closeBrace + 1),
            })
            i += 1 + closeBrace + 1
            plainStart = i
            continue
          }
        }
      }

      // 4. Longest-match against real group members (names & IDs), stopping cleanly before punctuation
      let matched = null
      for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
        const c = candidates[cIdx]
        if (!c.token || !rest.startsWith(c.token)) continue
        const nextChar = rest.length > c.token.length ? rest[c.token.length] : ''
        const nextNextChar = rest.length > c.token.length + 1 ? rest[c.token.length + 1] : ''

        // Reject ASCII prefix collisions (e.g. @w1 inside @w10 or @w1_sub)
        if (c.isAscii && nextChar && ASCII_WORD_CONT_RE.test(nextChar)) {
          continue
        }
        // Reject domain-like suffix collisions (e.g. member id "example" inside "@example.com")
        if (nextChar === '.' && nextNextChar && DOMAIN_CONT_CHAR_RE.test(nextNextChar)) {
          continue
        }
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

  function renderRichHtml(text, members) {
    const tokens = tokenizeRichText(text, members)
    let html = ''
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      if (t.type === 'code') {
        const isShortChip = t.text.length > 0 && t.text.length <= 20 && !/\s/.test(t.text)
        html += `<code${isShortChip ? ' class="code-chip"' : ''}>${esc(t.text)}</code>`
      } else if (t.type === 'mention') {
        html += `<span class="mention" data-member-id="${esc(t.memberId)}">${esc(t.display)}</span>`
      } else {
        html += esc(t.text).replace(/\n/g, '<br>')
      }
    }
    return html
  }

  // Expose tokenizer for deterministic unit/DOM verification
  window.__projectGroupTokenize = tokenizeRichText
  Object.assign(UI, { ASCII_EMAIL_LEFT_RE, tokenizeRichText, renderRichHtml })
})()
