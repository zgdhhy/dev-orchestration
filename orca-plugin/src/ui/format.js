(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})

  const ROLE_META = {
    boss: { zh: '老板', en: 'Boss', css: 'r-boss' },
    coordinator: { zh: '主控', en: 'Lead', css: 'r-owner' },
    advisor: { zh: '参谋', en: 'Advisor', css: 'r-advisor' },
    worker: { zh: '执行', en: 'Worker', css: 'r-worker' },
    auditor: { zh: '审计', en: 'Auditor', css: 'r-auditor' },
  }

  // Static inline Lucide-style SVGs (zero external CDN dependencies)
  function svgWrap(inner, cls) {
    return `<svg class="${cls || 'gc-ico'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  }

  const AT_SIGN_PATH = '<circle cx="12" cy="12" r="4"></circle><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"></path>'

  const ICONS = {
    users: svgWrap('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M22 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path>'),
    maximize: svgWrap('<polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line>'),
    ellipsis: svgWrap('<circle cx="12" cy="12" r="1.25" fill="currentColor"></circle><circle cx="19" cy="12" r="1.25" fill="currentColor"></circle><circle cx="5" cy="12" r="1.25" fill="currentColor"></circle>'),
    fileCode: svgWrap('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><path d="m10 13-2 2 2 2"></path><path d="m14 17 2-2-2-2"></path>', 'gc-ico-sm'),
    fileText: svgWrap('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line>', 'gc-ico-sm'),
    trash: svgWrap('<path d="M3 6h18"></path><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path>', 'gc-ico-sm'),
    pin: svgWrap('<line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"></path>', 'gc-ico-sm'),
    chevronDown: svgWrap('<path d="m6 9 6 6 6-6"></path>', 'gc-ico-sm'),
    x: svgWrap('<path d="M18 6 6 18"></path><path d="m6 6 12 12"></path>', 'gc-ico-sm'),
    listChecks: svgWrap('<path d="m3 17 2 2 4-4"></path><path d="m3 7 2 2 4-4"></path><path d="M13 6h8"></path><path d="M13 12h8"></path><path d="M13 18h8"></path>', 'gc-ico-sm'),
    fileCheck: svgWrap('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><path d="m9 15 2 2 4-4"></path>', 'gc-ico-sm'),
    gitBranch: svgWrap('<line x1="6" y1="3" x2="6" y2="15"></line><circle cx="18" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><path d="M18 9a9 9 0 0 1-9 9"></path>', 'gc-ico-sm'),
    clock: svgWrap('<circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline>', 'gc-ico-sm'),
    check: svgWrap('<path d="M20 6 9 17l-5-5"></path>', 'gc-ico-sm'),
    loader: svgWrap('<path d="M21 12a9 9 0 1 1-6.219-8.56"></path>', 'gc-ico-sm gc-spin'),
    terminal: svgWrap('<polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line>', 'gc-ico-sm'),
    atSign: svgWrap(AT_SIGN_PATH),
    atSignSm: svgWrap(AT_SIGN_PATH, 'gc-ico-sm'),
    arrowDown: svgWrap('<path d="M12 5v14"></path><path d="m19 12-7 7-7-7"></path>', 'gc-ico-sm'),
    arrowUp: svgWrap('<path d="M12 19V5"></path><path d="m5 12 7-7 7 7"></path>'),
    messageSquare: svgWrap('<path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"></path><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"></path>'),
    groupsList: svgWrap('<path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"></path><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"></path>'),
    chevronLeft: svgWrap('<path d="m15 18-6-6 6-6"></path>'),
    alertTriangle: svgWrap('<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>'),
  }

  const AGENT_LOGO_FILES = {
    antigravity: { src: './logos/antigravity.svg', label: 'Antigravity' },
    codex: { src: './logos/codex.svg', label: 'Codex' },
    gemini: { src: './logos/gemini.svg', label: 'Gemini' },
    'gemini-cli': { src: './logos/gemini.svg', label: 'Gemini' },
  }

  const OPENCODE_LOGO_SVG =
    '<svg class="agent-ico" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true">' +
    '<path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"/></svg>'

  const OPENAI_LOGO_SVG =
    '<svg class="agent-ico" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true">' +
    '<path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"/></svg>'

  const CLAUDE_LOGO_SVG =
    '<svg class="agent-ico" viewBox="0 0 24 24" fill="#D97757" aria-hidden="true">' +
    '<path d="M12 2.2l1.65 6.45 5.45-3.8-3.8 5.45L21.8 12l-6.5 1.7 3.8 5.45-5.45-3.8L12 21.8l-1.65-6.45-5.45 3.8 3.8-5.45L2.2 12l6.5-1.7-3.8-5.45 5.45 3.8z"/></svg>'

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function renderAgentIconHtml(agent) {
    const raw = String(agent || '').trim()
    if (!raw) return ''
    const key = raw.toLowerCase()
    if (key === 'opencode' || key === 'opencode2') {
      return `<span class="agent-ico-wrap" title="OpenCode">${OPENCODE_LOGO_SVG}</span>`
    }
    if (key === 'openai') {
      return `<span class="agent-ico-wrap" title="OpenAI">${OPENAI_LOGO_SVG}</span>`
    }
    if (key === 'claude' || key === 'claude-code' || key === 'anthropic') {
      return `<span class="agent-ico-wrap" title="Claude">${CLAUDE_LOGO_SVG}</span>`
    }
    const logo = AGENT_LOGO_FILES[key]
    if (logo) {
      return `<span class="agent-ico-wrap" title="${esc(logo.label)}"><img class="agent-ico" src="${logo.src}" alt="${esc(logo.label)}"></span>`
    }
    const ch = raw.slice(0, 1).toUpperCase()
    return `<span class="agent-mono" title="${esc(raw)}" aria-hidden="true">${esc(ch)}</span>`
  }

  function renderSenderSpecHtml(member) {
    if (!member || member.role === 'boss') return ''
    const icon = renderAgentIconHtml(member.agent)
    const model = String(member.model || '').trim()
    const effort = String(member.effort || '').trim()
    if (!icon && !model) return ''
    let modelHtml = ''
    if (model) {
      const effKey = effort.toLowerCase()
      const effCls = (effKey === 'xhigh' || effKey === 'max' || effKey === 'ultra' || effKey === 'persistent')
        ? ' is-extreme'
        : (effKey === 'high' ? ' is-high' : '')
      const effHtml = effort ? `<span class="sender-eff${effCls}">/${esc(effort)}</span>` : ''
      modelHtml = `<span class="sender-model"><span class="sender-model-name">${esc(model)}</span>${effHtml}</span>`
    } else if (member.agent) {
      modelHtml = `<span class="sender-model"><span class="sender-model-name">${esc(member.agent)}</span></span>`
    }
    return `${icon}${modelHtml}`
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n)
  }

  function fmtTimeShort(ts) {
    if (!ts) return ''
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return ''
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }

  function fmtTimeFull(ts) {
    if (!ts) return ''
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return ''
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  }

  function isSameCalendarDay(tsA, tsB) {
    if (!tsA || !tsB) return false
    const a = new Date(tsA)
    const b = new Date(tsB)
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    )
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(1, Math.round(bytes || 0))} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  function setTip(el, text) {
    if (!el) return
    const clean = String(text || '').trim()
    if (el.hasAttribute('title')) el.removeAttribute('title')
    if (clean) el.setAttribute('data-tip', clean)
    else el.removeAttribute('data-tip')
  }

  function fmtGroupTime(ts, zh) {
    if (!ts) return ''
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return ''
    const now = new Date()
    if (isSameCalendarDay(ts, now.getTime())) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
    if (isSameCalendarDay(ts, yesterday.getTime())) return zh ? '昨天' : 'Yest'
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
  }

  Object.assign(UI, {
    ROLE_META,
    ICONS,
    esc,
    setTip,
    renderAgentIconHtml,
    renderSenderSpecHtml,
    pad2,
    fmtTimeShort,
    fmtTimeFull,
    fmtGroupTime,
    isSameCalendarDay,
    formatBytes,
  })
})()
