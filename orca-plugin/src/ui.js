(function () {
  'use strict'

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

  const ICONS = {
    search: svgWrap('<circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path>'),
    searchSm: svgWrap('<circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path>', 'gc-ico-sm'),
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
    atSign: svgWrap('<circle cx="12" cy="12" r="4"></circle><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"></path>'),
    atSignSm: svgWrap('<circle cx="12" cy="12" r="4"></circle><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"></path>', 'gc-ico-sm'),
    arrowDown: svgWrap('<path d="M12 5v14"></path><path d="m19 12-7 7-7-7"></path>', 'gc-ico-sm'),
    arrowUp: svgWrap('<path d="M12 19V5"></path><path d="m5 12 7-7 7 7"></path>'),
    messageSquare: svgWrap('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>'),
    alertTriangle: svgWrap('<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>'),
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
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

  // =========================================================================
  // Main UI Entry Point
  // =========================================================================
  window.initProjectGroupUI = function initProjectGroupUI(opts) {
    const surface = (opts && opts.surface) === 'editor' ? 'editor' : 'panel'
    const orca = window.orca || null

    // Core identity & request state
    let state = null
    let currentGroupKey = null
    let groupEpoch = 0
    let requestSeq = 0

    // Editor document binding state (strictly isolated from workspace focus)
    let explicitGroupDir = null
    let expectedPointerGroupId = null
    let lastEditorDocVersion = -1
    let editorPointerState = surface === 'editor' ? 'waiting' : 'ready'
    let editorPointerEpoch = 0
    let editorErrorReason = null
    let workspaceLoadError = null

    // Coalesced fetch state for 'group.changed'
    let fetchInFlight = false
    let fetchDirty = false
    let fetchNeedAvatars = false
    let changeDebounceTimer = null
    let changeFirstQueuedAt = 0

    // Avatar cache across compact getState({ includeAvatars: false }) calls
    const avatarUriCache = new Map() // `${groupKey}::${memberId}::${avatar}` -> dataUri
    const avatarRefetchAttempted = new Set()

    // Per-group view state preservation (drafts, open details, filter, scroll, unread)
    const perGroupCache = new Map()
    let openDetailsSet = new Set()
    let pinnedOpen = false
    let draftVersion = 0
    let pendingClientMsgId = null
    let pendingClientMsgVersion = -1
    let sendPending = false
    let isComposing = false

    // Incremental DOM caches
    const msgNodes = new Map() // messageId -> { el, avatarImg, ...sigs }
    const memberNodes = new Map() // memberId -> { el, avatarImg, ...sigs }
    let headerSig = ''
    let pinnedSig = ''
    let presenceSig = ''
    let drawerMetaSig = ''
    let emptySig = ''

    // Drawer, popups, modal, search
    let drawerOpen = surface === 'editor' && (typeof window.innerWidth !== 'number' || window.innerWidth >= 760)
    let moreMenuOpen = false
    let modalOpen = false
    let modalGroupKey = null
    let modalReturnFocusEl = null
    let disbandPending = false
    let mentionState = { active: false, start: -1, query: '', matches: [], index: 0 }
    let filterState = { open: false, query: '', mode: 'all' }
    let preSearchAnchor = null
    let resetFilterScroll = false

    // Scroll & Honest Read Cursor state
    let followBottom = true
    let sentinelIntersecting = true
    let trustedInteracted = false
    let knownMessageIds = new Set()
    let unseenMessageIds = new Set()
    const lastAckedSeqByGroup = new Map()
    let markReadInFlightSeq = 0
    let markReadQueuedSeq = 0

    // Decision submission, pagination & Gesture-safe export cache
    const pendingDecisions = new Map() // `${groupKey}::${decisionId}` -> choice
    const decisionErrors = new Map() // `${groupKey}::${decisionId}` -> errorText
    const exportCache = new Map() // `${groupKey}::${rev}::${format}` -> ExportEntry
    const exportInFlight = new Map() // `${groupKey}::${rev}::${format}` -> Promise
    let readyExportEntry = null // Currently surfaced 1-click export entry in banner
    let exportPreparingFormat = null
    function createEmptyHistoryWindow() {
      return {
        initialized: false,
        bySeq: new Map(),
        idToSeq: new Map(),
        noSeqById: new Map(),
        minSeq: null,
        maxSeq: null,
        serverHasMoreBeforeMin: false,
        loading: false,
      }
    }

    let historyWindow = createEmptyHistoryWindow()

    let toastTimer = null
    let lastSavedEditorViewJson = ''

    function isZhLang() {
      if (state && (state.lang === 'en' || state.lang === 'zh')) {
        return state.lang !== 'en'
      }
      if (orca && typeof orca.locale === 'string' && orca.locale) {
        return !orca.locale.toLowerCase().startsWith('en')
      }
      return true
    }

    function syncDocLang() {
      const zh = isZhLang()
      const target = zh ? 'zh-CN' : 'en'
      if (document.documentElement.lang !== target) {
        document.documentElement.lang = target
      }
    }

    function computeGroupKey(snap) {
      if (!snap || !snap.group_id) return null
      if (typeof snap.groupKey === 'string' && snap.groupKey) return snap.groupKey
      return [snap.group_dir || '', snap.group_id || '', snap.created_at || ''].join('::')
    }

    function getSnapshotRevision(snap) {
      if (!snap) return 0
      if (typeof snap.viewRevision === 'number' && Number.isFinite(snap.viewRevision)) {
        return snap.viewRevision
      }
      return typeof snap.last_seq === 'number' ? snap.last_seq : 0
    }

    function isNarrowViewport() {
      return typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth < 760
    }

    function isImeEvent(e) {
      return Boolean(isComposing || (e && (e.isComposing || e.keyCode === 229 || e.which === 229)))
    }

    // =========================================================================
    // Build Static App Skeleton Once (Never Nuke Root or Stream!)
    // =========================================================================
    const root = document.getElementById('app')
    root.innerHTML = `
      <header class="topbar" id="topbar">
        <h1 class="chat-title" id="chatTitle">Project Group</h1>
        <div class="topbar-sub" id="topbarSub">
          <span class="chat-cnt" id="chatCnt"></span>
          <span class="sub-sep" id="subSep" hidden>·</span>
          <span class="risk-indicator" id="riskIndicator" hidden>
            <span class="risk-dot"></span>
            <span class="risk-text" id="riskText"></span>
          </span>
          <span class="status-pill" id="disbandedPill" hidden></span>
        </div>
        <div class="topbar-actions" role="toolbar" id="topbarActions">
          <button class="icon-btn" id="btnSearch" type="button" aria-expanded="false" aria-controls="searchBar">${ICONS.search}</button>
          <button class="icon-btn" id="btnDrawer" type="button" aria-expanded="${drawerOpen ? 'true' : 'false'}" aria-controls="infoDrawer">${ICONS.users}</button>
          ${surface === 'panel' ? `<button class="icon-btn" id="btnWide" type="button">${ICONS.maximize}</button>` : ''}
          <div class="menu-anchor" id="moreMenuAnchor">
            <button class="icon-btn" id="btnMore" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="moreMenu">${ICONS.ellipsis}</button>
            <div class="popover-menu" id="moreMenu" role="menu" hidden>
              <button class="menu-item" id="menuExportHtml" role="menuitem" type="button">${ICONS.fileCode}<span id="lblExportHtml">导出 HTML</span></button>
              <button class="menu-item" id="menuExportMd" role="menuitem" type="button">${ICONS.fileText}<span id="lblExportMd">导出 Markdown</span></button>
              <div class="menu-sep" role="separator"></div>
              <button class="menu-item danger" id="menuDisband" role="menuitem" type="button">${ICONS.trash}<span id="lblDisband">解散群聊…</span></button>
            </div>
          </div>
        </div>
      </header>

      <div class="export-banner" id="exportBanner" role="status" hidden>
        <span class="export-banner-txt" id="exportBannerTxt"></span>
        <div class="export-banner-acts">
          <button class="btn-primary-sm" id="btnExportSaveNow" type="button"></button>
          <button class="icon-btn-sm" id="btnExportBannerClose" type="button">${ICONS.x}</button>
        </div>
      </div>

      <div class="search-bar" id="searchBar" hidden>
        <div class="search-input-wrap">
          <span class="search-icon">${ICONS.searchSm}</span>
          <input class="search-input" id="searchInput" type="text" autocomplete="off" spellcheck="false">
          <span class="search-count" id="searchCount" hidden></span>
          <button class="icon-btn-sm" id="btnSearchClear" type="button" hidden>${ICONS.x}</button>
        </div>
        <div class="search-bar-r">
          <div class="search-chips" id="searchChips" role="tablist">
            <button class="search-chip active" data-filter-mode="all" role="tab" aria-selected="true" type="button">全部</button>
            <button class="search-chip" data-filter-mode="decisions" role="tab" aria-selected="false" type="button">决策</button>
            <button class="search-chip" data-filter-mode="mentions" role="tab" aria-selected="false" type="button">@提及</button>
          </div>
          <button class="icon-btn-sm search-close" id="btnSearchClose" type="button">${ICONS.x}</button>
        </div>
      </div>

      <details class="pinned" id="pinnedBar" hidden>
        <summary class="pinned-summary">
          <div class="pinned-l">
            <span class="pinned-icon">${ICONS.pin}</span>
            <span class="pinned-txt" id="pinnedTxt"></span>
          </div>
          <span class="pinned-chevron">${ICONS.chevronDown}</span>
        </summary>
        <div class="pinned-body slim-scroll" id="pinnedBody"></div>
      </details>

      <div class="workspace" id="workspace">
        <div class="chat-col">
          <div class="stream-stage">
            <div class="stream-wrap slim-scroll" id="stream">
              <div class="stream-inner" id="streamInner">
                <div class="empty-state" id="emptyState" hidden></div>
                <div class="load-more-wrap" id="loadMoreWrap" hidden>
                  <button class="load-more-btn" id="btnLoadMore" type="button"></button>
                </div>
                <div class="msg-list" id="msgList"></div>
                <div class="stream-sentinel" id="bottomSentinel" aria-hidden="true"></div>
              </div>
            </div>
            <button class="jump-pill" id="btnJumpLatest" type="button" hidden>
              ${ICONS.arrowDown}
              <span id="jumpTxt"></span>
            </button>
          </div>

          <button class="presence-bar" id="presenceBar" type="button" hidden></button>

          <div class="composer-wrap" id="composerWrap">
            <div class="mention-popup slim-scroll" id="mentionPopup" role="listbox" hidden></div>
            <div class="composer-box" id="composerBox">
              <button class="composer-at-btn" id="btnQuickMention" type="button">${ICONS.atSign}</button>
              <textarea class="composer-input slim-scroll" id="composerInput" rows="1" aria-autocomplete="list" aria-controls="mentionPopup" aria-expanded="false"></textarea>
              <div class="composer-r">
                <span class="composer-hint" id="composerHint">Enter</span>
                <button class="send-btn" id="btnSend" type="button">${ICONS.arrowUp}</button>
              </div>
            </div>
          </div>
        </div>

        <div class="drawer-backdrop" id="drawerBackdrop" hidden></div>
        <aside class="drawer" id="infoDrawer" ${drawerOpen ? '' : 'hidden'}>
          <div class="drawer-head">
            <span class="drawer-title" id="drawerTitle"></span>
            <button class="icon-btn-sm" id="btnDrawerClose" type="button">${ICONS.x}</button>
          </div>
          <div class="drawer-body slim-scroll" id="drawerBody">
            <div class="drawer-empty" id="drawerEmpty" hidden></div>
            <div class="drawer-members" id="drawerMembers"></div>
            <div class="drawer-meta-sec" id="drawerMeta" hidden></div>
          </div>
        </aside>
      </div>

      <div class="modal-backdrop" id="disbandModal" hidden>
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="disbandTitle" aria-describedby="disbandDesc">
          <h2 class="modal-title" id="disbandTitle"></h2>
          <p class="modal-desc" id="disbandDesc"></p>
          <div class="modal-group-tag" id="disbandGroupTag"></div>
          <div class="modal-pending-box">
            <div class="modal-pending-label" id="disbandPendingLabel"></div>
            <div class="modal-list slim-scroll" id="disbandTargets"></div>
          </div>
          <label class="modal-check">
            <input type="checkbox" id="chkClearState">
            <span id="lblClearState"></span>
          </label>
          <div class="modal-err" id="disbandErr" role="alert" hidden></div>
          <div class="modal-acts">
            <button class="btn-sec" id="btnModalExport" type="button"></button>
            <div class="modal-acts-r">
              <button class="btn-sec" id="btnModalCancel" type="button"></button>
              <button class="btn-danger" id="btnModalConfirm" type="button"></button>
            </div>
          </div>
        </div>
      </div>

      <div class="toast" id="toast" role="status" aria-live="polite"></div>
    `

    const elTitle = document.getElementById('chatTitle')
    const elCnt = document.getElementById('chatCnt')
    const elSubSep = document.getElementById('subSep')
    const elRiskIndicator = document.getElementById('riskIndicator')
    const elRiskText = document.getElementById('riskText')
    const elDisbandedPill = document.getElementById('disbandedPill')
    const elBtnSearch = document.getElementById('btnSearch')
    const elBtnDrawer = document.getElementById('btnDrawer')
    const elBtnWide = document.getElementById('btnWide')
    const elMoreAnchor = document.getElementById('moreMenuAnchor')
    const elBtnMore = document.getElementById('btnMore')
    const elMoreMenu = document.getElementById('moreMenu')
    const elMenuExportHtml = document.getElementById('menuExportHtml')
    const elMenuExportMd = document.getElementById('menuExportMd')
    const elMenuDisband = document.getElementById('menuDisband')
    const elLblExportHtml = document.getElementById('lblExportHtml')
    const elLblExportMd = document.getElementById('lblExportMd')
    const elLblDisband = document.getElementById('lblDisband')

    const elExportBanner = document.getElementById('exportBanner')
    const elExportBannerTxt = document.getElementById('exportBannerTxt')
    const elBtnExportSaveNow = document.getElementById('btnExportSaveNow')
    const elBtnExportBannerClose = document.getElementById('btnExportBannerClose')

    const elSearchBar = document.getElementById('searchBar')
    const elSearchInput = document.getElementById('searchInput')
    const elSearchCount = document.getElementById('searchCount')
    const elBtnSearchClear = document.getElementById('btnSearchClear')
    const elSearchChips = document.getElementById('searchChips')
    const elBtnSearchClose = document.getElementById('btnSearchClose')

    const elPinned = document.getElementById('pinnedBar')
    const elPinnedTxt = document.getElementById('pinnedTxt')
    const elPinnedBody = document.getElementById('pinnedBody')

    const elStream = document.getElementById('stream')
    const elEmptyState = document.getElementById('emptyState')
    const elLoadMoreWrap = document.getElementById('loadMoreWrap')
    const elBtnLoadMore = document.getElementById('btnLoadMore')
    const elMsgList = document.getElementById('msgList')
    const elSentinel = document.getElementById('bottomSentinel')
    const elBtnJump = document.getElementById('btnJumpLatest')
    const elJumpTxt = document.getElementById('jumpTxt')

    const elPresence = document.getElementById('presenceBar')

    const elComposerWrap = document.getElementById('composerWrap')
    const elComposerBox = document.getElementById('composerBox')
    const elBtnQuickMention = document.getElementById('btnQuickMention')
    const elInput = document.getElementById('composerInput')
    const elComposerHint = document.getElementById('composerHint')
    const elSend = document.getElementById('btnSend')
    const elPopup = document.getElementById('mentionPopup')

    const elDrawerBackdrop = document.getElementById('drawerBackdrop')
    const elDrawer = document.getElementById('infoDrawer')
    const elDrawerTitle = document.getElementById('drawerTitle')
    const elBtnDrawerClose = document.getElementById('btnDrawerClose')
    const elDrawerEmpty = document.getElementById('drawerEmpty')
    const elDrawerMembers = document.getElementById('drawerMembers')
    const elDrawerMeta = document.getElementById('drawerMeta')

    const elModal = document.getElementById('disbandModal')
    const elDisbandTitle = document.getElementById('disbandTitle')
    const elDisbandDesc = document.getElementById('disbandDesc')
    const elDisbandGroupTag = document.getElementById('disbandGroupTag')
    const elDisbandPendingLabel = document.getElementById('disbandPendingLabel')
    const elDisbandTargets = document.getElementById('disbandTargets')
    const elChkClear = document.getElementById('chkClearState')
    const elLblClearState = document.getElementById('lblClearState')
    const elDisbandErr = document.getElementById('disbandErr')
    const elBtnModalExport = document.getElementById('btnModalExport')
    const elBtnModalCancel = document.getElementById('btnModalCancel')
    const elBtnModalConfirm = document.getElementById('btnModalConfirm')

    const elToast = document.getElementById('toast')

    // =========================================================================
    // Toast & Accessible Bilingual Controls
    // =========================================================================
    function showToast(msg, tone) {
      if (!msg) return
      elToast.textContent = msg
      elToast.classList.toggle('is-error', tone === 'error')
      elToast.classList.add('show')
      clearTimeout(toastTimer)
      toastTimer = setTimeout(() => {
        elToast.classList.remove('show')
      }, tone === 'error' ? 4400 : 2500)
    }

    function setBtnA11y(btn, label) {
      if (!btn) return
      if (btn.title !== label) btn.title = label
      if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label)
    }

    function isFiltering() {
      return filterState.mode !== 'all' || filterState.query.trim().length > 0
    }

    function hasActiveGroup() {
      return Boolean(state && state.group_id && editorPointerState === 'ready')
    }

    function syncControlLabels() {
      const zh = isZhLang()
      const activeGroup = hasActiveGroup()
      const disbanded = Boolean(state && state.disbanded)

      setBtnA11y(elBtnSearch, zh ? '搜索与筛选 (Ctrl+F)' : 'Search & Filter (Ctrl+F)')
      setBtnA11y(elBtnDrawer, zh ? '成员与运行状态' : 'Team Members & Status')
      if (elBtnWide) setBtnA11y(elBtnWide, zh ? '在宽屏标签页打开' : 'Open in Wide Tab')
      setBtnA11y(elBtnMore, zh ? '更多操作' : 'More Actions')
      setBtnA11y(elBtnDrawerClose, zh ? '关闭成员栏' : 'Close Members Drawer')
      setBtnA11y(elBtnQuickMention, zh ? '插入 @提及' : 'Mention a Member (@)')
      setBtnA11y(elSend, zh ? '发送消息 (Enter)' : 'Send Message (Enter)')
      setBtnA11y(elBtnSearchClear, zh ? '清空关键词' : 'Clear Search Query')
      setBtnA11y(elBtnSearchClose, zh ? '关闭搜索 (Esc)' : 'Close Search (Esc)')
      setBtnA11y(elBtnExportBannerClose, zh ? '关闭提示' : 'Dismiss')

      elBtnSearch.disabled = !activeGroup
      elBtnSearch.classList.toggle('active', activeGroup && filterState.open)
      elBtnSearch.setAttribute('aria-expanded', activeGroup && filterState.open ? 'true' : 'false')

      elBtnDrawer.classList.toggle('active', drawerOpen)
      elBtnDrawer.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false')

      if (elBtnWide) elBtnWide.disabled = !activeGroup
      elBtnMore.disabled = !activeGroup

      elLblExportHtml.textContent = zh ? '导出 HTML' : 'Export HTML'
      elLblExportMd.textContent = zh ? '导出 Markdown' : 'Export Markdown'
      elLblDisband.textContent = zh ? '解散群聊…' : 'Disband Group…'
      elMenuDisband.disabled = !activeGroup || disbanded

      // Search bar controls (NEVER overwrite elBtnSearch SVG with textContent!)
      elSearchBar.hidden = !activeGroup || !filterState.open
      elSearchInput.placeholder = zh ? '搜索关键词或成员…' : 'Search keyword or member…'
      elBtnSearchClear.hidden = elSearchInput.value.length === 0
      const chipLabels = zh
        ? { all: '全部', decisions: '决策', mentions: '@提及' }
        : { all: 'All', decisions: 'Decisions', mentions: '@Mentions' }
      elSearchChips.querySelectorAll('.search-chip').forEach((chip) => {
        const mode = chip.getAttribute('data-filter-mode')
        if (chipLabels[mode] && chip.textContent !== chipLabels[mode]) {
          chip.textContent = chipLabels[mode]
        }
        const selected = mode === filterState.mode
        chip.classList.toggle('active', selected)
        chip.setAttribute('aria-selected', selected ? 'true' : 'false')
      })

      elDrawer.setAttribute('aria-label', zh ? '团队成员' : 'Team Members')
      syncDrawerVisibility()
      syncComposerControls()
    }

    function syncDrawerVisibility() {
      elDrawer.hidden = !drawerOpen
      elDrawerBackdrop.hidden = !(drawerOpen && isNarrowViewport())
      elBtnDrawer.classList.toggle('active', drawerOpen)
      elBtnDrawer.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false')
    }

    function syncComposerControls() {
      const zh = isZhLang()
      const activeGroup = hasActiveGroup()
      const disbanded = Boolean(state && state.disbanded)
      const canCompose = activeGroup && !disbanded

      elInput.disabled = !canCompose
      elBtnQuickMention.disabled = !canCompose
      elComposerBox.classList.toggle('is-disabled', !canCompose)

      let placeholder
      if (editorPointerState === 'invalid') {
        placeholder = zh ? '当前标签关联的项目群已失效' : "This tab's group is no longer active"
      } else if (!activeGroup) {
        placeholder = zh ? '等待项目群启动…' : 'No active project group…'
      } else if (disbanded) {
        placeholder = zh ? '群聊已解散（只读），右上角 ⋯ 可导出归档' : 'Group disbanded (read-only) — export via ⋯'
      } else {
        placeholder = zh ? '输入消息，键入 @ 点名成员…' : 'Write a message, type @ to mention…'
      }
      if (elInput.placeholder !== placeholder) {
        elInput.placeholder = placeholder
      }

      const hintTxt = zh ? 'Enter 发送' : 'Enter'
      if (elComposerHint.textContent !== hintTxt) elComposerHint.textContent = hintTxt

      const hasText = elInput.value.trim().length > 0
      elSend.disabled = !canCompose || sendPending || !hasText
    }

    function autoResizeInput() {
      elInput.style.height = 'auto'
      const h = elInput.scrollHeight
      if (h > 0) {
        elInput.style.height = `${Math.min(112, Math.max(24, h))}px`
      }
    }

    // =========================================================================
    // Editor ViewState Persistence (Scroll Anchor + Open Details <= 16,384 chars)
    // =========================================================================
    function restoreEditorViewStateIfAvailable(gk) {
      if (surface !== 'editor' || !orca || !orca.document || !('getViewState' in orca.document)) return null
      try {
        const vs = orca.document.getViewState()
        if (vs && typeof vs === 'object' && vs.groupKey === gk) {
          return vs
        }
      } catch {
        // Ignore unsupported viewState reads
      }
      return null
    }

    function persistEditorViewState() {
      if (surface !== 'editor' || !currentGroupKey || !orca || !orca.document || !('setViewState' in orca.document)) {
        return
      }
      try {
        const anchor = computeCurrentTopAnchor()
        const payload = {
          groupKey: currentGroupKey,
          followBottom,
          anchorId: anchor ? anchor.anchorId : null,
          anchorOffset: anchor && Number.isFinite(anchor.relTop) ? Math.round(anchor.relTop) : 0,
          pinnedOpen: Boolean(elPinned.open),
          drawerOpen: Boolean(drawerOpen),
          openDetails: Array.from(openDetailsSet).slice(0, 48),
        }
        const serialized = JSON.stringify(payload)
        if (serialized.length <= 12000 && serialized !== lastSavedEditorViewJson) {
          lastSavedEditorViewJson = serialized
          orca.document.setViewState(payload)
        }
      } catch {
        // Never fail UI rendering on setViewState limits
      }
    }

    // =========================================================================
    // Scroll Anchoring, Jump Pill & Honest Visibility-Gated markRead
    // =========================================================================
    function getDistanceFromBottom() {
      return Math.max(0, elStream.scrollHeight - elStream.scrollTop - elStream.clientHeight)
    }

    function isAtBottom() {
      if (elStream.clientHeight === 0 && elStream.scrollHeight === 0) {
        return followBottom
      }
      return getDistanceFromBottom() <= 44 || (sentinelIntersecting && getDistanceFromBottom() <= 72)
    }

    function hasActiveStreamSelection() {
      if (typeof window.getSelection !== 'function') return false
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.anchorNode) return false
      return elStream.contains(sel.anchorNode)
    }

    function computeCurrentTopAnchor() {
      const streamRect = elStream.getBoundingClientRect()
      const useOffsetFallback = streamRect.height === 0 && elStream.scrollHeight > 0
      const scrollTop = elStream.scrollTop
      const children = elMsgList.children
      for (let i = 0; i < children.length; i++) {
        const node = children[i]
        if (node.hidden) continue
        const msgId = node.getAttribute('data-msg-id')
        if (!msgId) continue
        if (useOffsetFallback) {
          if (node.offsetTop + node.offsetHeight >= scrollTop) {
            return { anchorId: msgId, relTop: node.offsetTop - scrollTop, mode: 'offset' }
          }
        } else {
          const rect = node.getBoundingClientRect()
          if (rect.bottom >= streamRect.top + 4) {
            return { anchorId: msgId, relTop: rect.top - streamRect.top, mode: 'rect' }
          }
        }
      }
      return null
    }

    function captureScrollIntent() {
      if (resetFilterScroll) {
        return { kind: 'top' }
      }
      if (isFiltering()) {
        const topAnchor = computeCurrentTopAnchor()
        return topAnchor ? { kind: 'anchor', ...topAnchor } : { kind: 'keep', scrollTop: elStream.scrollTop }
      }
      if (followBottom && isAtBottom() && !hasActiveStreamSelection()) {
        return { kind: 'bottom' }
      }
      const topAnchor = computeCurrentTopAnchor()
      if (topAnchor) {
        return { kind: 'anchor', ...topAnchor }
      }
      return { kind: 'keep', scrollTop: elStream.scrollTop }
    }

    function applyScrollIntent(intent, didMutate) {
      if (resetFilterScroll) {
        resetFilterScroll = false
        elStream.scrollTop = 0
        syncJumpPill()
        return
      }
      if (!didMutate || !intent) {
        syncJumpPill()
        return
      }
      if (intent.kind === 'bottom') {
        elStream.scrollTop = elStream.scrollHeight
        followBottom = true
      } else if (intent.kind === 'anchor' && intent.anchorId && msgNodes.has(intent.anchorId)) {
        const node = msgNodes.get(intent.anchorId).el
        if (!node.hidden) {
          if (intent.mode === 'offset') {
            const newRel = node.offsetTop - elStream.scrollTop
            const delta = newRel - intent.relTop
            if (Math.abs(delta) > 0.5) elStream.scrollTop += delta
          } else {
            const streamRect = elStream.getBoundingClientRect()
            const rect = node.getBoundingClientRect()
            const newRel = rect.top - streamRect.top
            const delta = newRel - intent.relTop
            if (Math.abs(delta) > 0.5) elStream.scrollTop += delta
          }
        }
      } else if (intent.kind === 'top') {
        elStream.scrollTop = 0
      }
      syncJumpPill()
    }

    function runWithScrollPreserved(mutatorFn) {
      const intent = captureScrollIntent()
      mutatorFn()
      applyScrollIntent(intent, true)
    }

    function syncJumpPill() {
      if (!hasActiveGroup() || mentionState.active) {
        elBtnJump.hidden = true
        return
      }
      const unreadCnt = unseenMessageIds.size
      const awayFromBottom = !followBottom && getDistanceFromBottom() > 56
      if (unreadCnt === 0 && !awayFromBottom) {
        elBtnJump.hidden = true
        return
      }
      const zh = isZhLang()
      elBtnJump.hidden = false
      elBtnJump.classList.toggle('has-unread', unreadCnt > 0)
      if (unreadCnt > 0) {
        elJumpTxt.textContent = zh
          ? `${unreadCnt} 条新消息`
          : `${unreadCnt} new ${unreadCnt === 1 ? 'message' : 'messages'}`
      } else {
        elJumpTxt.textContent = zh ? '回到最新' : 'Jump to latest'
      }
    }

    function isElementCssVisible(startEl) {
      if (!startEl) return false
      const canCompute = typeof window.getComputedStyle === 'function'
      let cur = startEl
      while (cur && cur.nodeType === 1) {
        if (cur.hidden) return false
        if (typeof cur.hasAttribute === 'function' && cur.hasAttribute('inert')) return false
        const inlineSt = cur.style
        if (inlineSt) {
          if (inlineSt.display === 'none' || inlineSt.visibility === 'hidden' || inlineSt.visibility === 'collapse') {
            return false
          }
          if (inlineSt.opacity !== '' && inlineSt.opacity !== undefined && Number(inlineSt.opacity) === 0) {
            return false
          }
        }
        if (canCompute) {
          let cs = null
          try {
            cs = window.getComputedStyle(cur)
          } catch {
            cs = null
          }
          if (cs) {
            if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
              return false
            }
            if (cs.opacity !== '' && cs.opacity !== undefined && Number(cs.opacity) === 0) {
              return false
            }
          }
        }
        cur = cur.parentElement
      }
      return true
    }

    function isPanelActuallyVisible() {
      if (document.hidden || document.visibilityState === 'hidden') return false
      if (!root || !elStream) return false
      if (elStream.clientWidth <= 0 || elStream.clientHeight <= 0) return false
      if (!isElementCssVisible(root) || !isElementCssVisible(elStream)) return false
      return true
    }

    function isGenuinelyVisibleForRead() {
      if (!hasActiveGroup() || !currentGroupKey || !state) return false
      if (!isPanelActuallyVisible()) return false
      if (modalOpen || isFiltering()) return false
      const hasFocus = typeof document.hasFocus === 'function' ? document.hasFocus() : false
      if (!hasFocus && !trustedInteracted) return false
      return isAtBottom()
    }

    function getHighestDisplayedSeq() {
      if (!state || !Array.isArray(state.messages)) return 0
      let maxSeq = 0
      for (let i = 0; i < state.messages.length; i++) {
        const s = state.messages[i].seq
        if (Number.isSafeInteger(s) && s > maxSeq) maxSeq = s
      }
      if (maxSeq === 0 && Number.isSafeInteger(state.last_seq) && state.last_seq > 0) {
        maxSeq = state.last_seq
      }
      return maxSeq
    }

    function maybeMarkRead(forceFromUserJump) {
      if (!hasActiveGroup() || !currentGroupKey || !state) return
      if (!isPanelActuallyVisible()) return
      if (!forceFromUserJump && !isGenuinelyVisibleForRead()) return
      if (isFiltering()) return

      if (unseenMessageIds.size > 0) {
        unseenMessageIds.clear()
        syncJumpPill()
      }

      const rawLastSeq = Number.isSafeInteger(state.last_seq) && state.last_seq >= 0 ? state.last_seq : 0
      const targetSeq = Math.max(getHighestDisplayedSeq(), rawLastSeq)
      if (!Number.isSafeInteger(targetSeq) || targetSeq <= 0) return

      const prevAcked = lastAckedSeqByGroup.get(currentGroupKey) || 0
      if (targetSeq <= prevAcked) return

      if (markReadInFlightSeq > 0) {
        if (targetSeq > markReadInFlightSeq && targetSeq > markReadQueuedSeq) {
          markReadQueuedSeq = targetSeq
        }
        return
      }

      sendMarkReadRpc(currentGroupKey, targetSeq)
    }

    function stripUndefined(val) {
      if (Array.isArray(val)) return val.map(stripUndefined)
      if (!val || typeof val !== 'object') return val
      const out = {}
      for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) out[k] = stripUndefined(v)
      }
      return out
    }

    function pluginRequest(name, input) {
      return orca.plugin.request(name, input === undefined ? {} : stripUndefined(input))
    }

    function sendMarkReadRpc(gk, seq) {
      if (!orca || !orca.plugin || typeof orca.plugin.request !== 'function') return
      if (!Number.isSafeInteger(seq) || seq < 0) return
      if (!isPanelActuallyVisible()) return
      const targetGroupDir = (surface === 'editor' ? explicitGroupDir : (state && state.group_dir)) || undefined
      markReadInFlightSeq = seq
      pluginRequest('group.markRead', {
        seq,
        groupKey: gk,
        groupDir: targetGroupDir,
      })
        .then(() => {
          const cur = lastAckedSeqByGroup.get(gk) || 0
          if (seq > cur) lastAckedSeqByGroup.set(gk, seq)
        })
        .catch(() => {
          // Will naturally retry on next user scroll/focus/jump interaction
        })
        .finally(() => {
          markReadInFlightSeq = 0
          if (Number.isSafeInteger(markReadQueuedSeq) && markReadQueuedSeq > seq && currentGroupKey === gk && isPanelActuallyVisible()) {
            const nextSeq = markReadQueuedSeq
            markReadQueuedSeq = 0
            sendMarkReadRpc(gk, nextSeq)
          } else {
            markReadQueuedSeq = 0
          }
        })
    }

    // =========================================================================
    // Group Switching & Per-Group State Isolation
    // =========================================================================
    function cloneHistoryWindow(hw) {
      return {
        initialized: Boolean(hw && hw.initialized),
        bySeq: new Map(hw && hw.bySeq ? hw.bySeq : []),
        idToSeq: new Map(hw && hw.idToSeq ? hw.idToSeq : []),
        noSeqById: new Map(hw && hw.noSeqById ? hw.noSeqById : []),
        minSeq: hw && Number.isSafeInteger(hw.minSeq) ? hw.minSeq : null,
        maxSeq: hw && Number.isSafeInteger(hw.maxSeq) ? hw.maxSeq : null,
        serverHasMoreBeforeMin: Boolean(hw && hw.serverHasMoreBeforeMin),
        loading: false,
      }
    }

    function saveOutgoingGroupState(gk) {
      if (!gk) return
      const topAnchor = computeCurrentTopAnchor()
      perGroupCache.set(gk, {
        draft: elInput.value,
        draftVersion,
        openDetails: new Set(openDetailsSet),
        pinnedOpen: Boolean(elPinned.open),
        filterState: { ...filterState },
        followBottom,
        anchor: topAnchor,
        knownMessageIds: new Set(knownMessageIds),
        unseenMessageIds: new Set(unseenMessageIds),
        historyWindow: cloneHistoryWindow(historyWindow),
      })
    }

    function resetAllFloatingLayers() {
      hideMentionPopup()
      closeMoreMenu()
      if (modalOpen) closeDisbandModal(false)
      dismissExportBanner()
    }

    function switchGroupContext(nextGroupKey, nextSnap) {
      if (currentGroupKey) {
        saveOutgoingGroupState(currentGroupKey)
      }
      groupEpoch++
      resetAllFloatingLayers()

      // Clear DOM caches cleanly on group switch ONLY
      msgNodes.clear()
      elMsgList.replaceChildren()
      memberNodes.clear()
      elDrawerMembers.replaceChildren()
      headerSig = ''
      pinnedSig = ''
      presenceSig = ''
      drawerMetaSig = ''
      emptySig = ''
      preSearchAnchor = null
      resetFilterScroll = false
      markReadInFlightSeq = 0
      markReadQueuedSeq = 0
      pendingClientMsgId = null
      pendingClientMsgVersion = -1

      currentGroupKey = nextGroupKey

      if (!nextGroupKey) {
        elInput.value = ''
        draftVersion = 0
        openDetailsSet = new Set()
        pinnedOpen = false
        filterState = { open: false, query: '', mode: 'all' }
        elSearchInput.value = ''
        followBottom = true
        knownMessageIds = new Set()
        unseenMessageIds = new Set()
        historyWindow = createEmptyHistoryWindow()
        elLoadMoreWrap.hidden = true
        autoResizeInput()
        return
      }

      if (nextSnap && typeof nextSnap.lastReadSeq === 'number' && Number.isFinite(nextSnap.lastReadSeq)) {
        const prevAck = lastAckedSeqByGroup.get(nextGroupKey) || 0
        if (nextSnap.lastReadSeq > prevAck) {
          lastAckedSeqByGroup.set(nextGroupKey, nextSnap.lastReadSeq)
        }
      }

      const cached = perGroupCache.get(nextGroupKey)
      const editorVs = !cached ? restoreEditorViewStateIfAvailable(nextGroupKey) : null
      const msgs = (nextSnap && Array.isArray(nextSnap.messages)) ? nextSnap.messages : []
      const byId = new Map(((nextSnap && nextSnap.members) || []).map((m) => [m.id, m]))

      if (cached) {
        elInput.value = cached.draft || ''
        draftVersion = cached.draftVersion || 0
        openDetailsSet = new Set(cached.openDetails)
        pinnedOpen = Boolean(cached.pinnedOpen)
        filterState = { ...cached.filterState }
        elSearchInput.value = filterState.query
        followBottom = cached.followBottom !== false
        knownMessageIds = new Set(cached.knownMessageIds)
        unseenMessageIds = new Set(cached.unseenMessageIds)
        historyWindow = cached.historyWindow ? cloneHistoryWindow(cached.historyWindow) : createEmptyHistoryWindow()
      } else {
        elInput.value = ''
        draftVersion = 0
        openDetailsSet = new Set(editorVs && Array.isArray(editorVs.openDetails) ? editorVs.openDetails : [])
        pinnedOpen = Boolean(editorVs && editorVs.pinnedOpen)
        if (editorVs && typeof editorVs.drawerOpen === 'boolean') {
          drawerOpen = editorVs.drawerOpen
        }
        filterState = { open: false, query: '', mode: 'all' }
        elSearchInput.value = ''
        followBottom = editorVs ? editorVs.followBottom !== false : true
        knownMessageIds = new Set()
        unseenMessageIds = new Set()
        historyWindow = createEmptyHistoryWindow()

        const lastRead = (nextSnap && typeof nextSnap.lastReadSeq === 'number') ? nextSnap.lastReadSeq : null
        for (let i = 0; i < msgs.length; i++) {
          const m = msgs[i]
          knownMessageIds.add(m.id)
          if (lastRead !== null && typeof m.seq === 'number' && m.seq > lastRead) {
            const sender = byId.get(m.from || '')
            const isBoss = (sender && sender.role === 'boss') || m.from === 'boss'
            if (!isBoss && (m.type === 'message' || m.type === 'decision')) {
              unseenMessageIds.add(m.id)
            }
          }
        }
      }
      autoResizeInput()
    }

    // =========================================================================
    // Avatar Merging &Incremental Subtree Renderers
    // =========================================================================
    function hydrateMemberAvatars(snap, gk) {
      if (!snap || !Array.isArray(snap.members) || !gk) return false
      let missingAny = false
      for (let i = 0; i < snap.members.length; i++) {
        const m = snap.members[i]
        if (!m || !m.id) continue
        const cacheKey = `${gk}::${m.id}::${m.avatar || ''}`
        if (m.avatarDataUri) {
          avatarUriCache.set(cacheKey, m.avatarDataUri)
        } else if (avatarUriCache.has(cacheKey)) {
          m.avatarDataUri = avatarUriCache.get(cacheKey)
        } else if (m.avatar) {
          missingAny = true
        }
      }
      return missingAny
    }

    function syncHeader() {
      const zh = isZhLang()
      const active = hasActiveGroup()
      if (!active) {
        const titleTxt = editorPointerState === 'invalid'
          ? (zh ? '失效的项目群标签' : 'Inactive Group Tab')
          : (zh ? '项目群聊' : 'Project Group')
        const subTxt = editorPointerState === 'invalid'
          ? (zh ? '指针已过期或群聊已移除' : 'Group pointer is stale or removed')
          : (zh ? '暂无活跃项目群' : 'No active group in workspace')
        const nextSig = `empty::${titleTxt}::${subTxt}`
        if (headerSig !== nextSig) {
          headerSig = nextSig
          elTitle.textContent = titleTxt
          elTitle.title = titleTxt
          elCnt.textContent = subTxt
          elSubSep.hidden = true
          elRiskIndicator.hidden = true
          elDisbandedPill.hidden = true
        }
        return
      }

      const titleTxt = state.title || (zh ? '项目群' : 'Project Group')
      const memberCount = Array.isArray(state.members) ? state.members.length : 0
      const cntTxt = zh ? `${memberCount} 位成员` : `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`
      const riskKey = state.risk === 'low' || state.risk === 'high' ? state.risk : 'standard'
      const riskTxt = zh
        ? ({ low: '低风险', standard: '中风险', high: '高风险' }[riskKey])
        : ({ low: 'Low risk', standard: 'Standard risk', high: 'High risk' }[riskKey])
      const disbandedTxt = state.disbanded ? (zh ? '已解散' : 'Disbanded') : ''

      const nextSig = `${titleTxt}::${cntTxt}::${riskKey}::${riskTxt}::${disbandedTxt}`
      if (headerSig === nextSig) return
      headerSig = nextSig

      elTitle.textContent = titleTxt
      elTitle.title = `${titleTxt} (${state.group_id})`
      elCnt.textContent = cntTxt
      elSubSep.hidden = false
      elRiskIndicator.hidden = false
      elRiskIndicator.className = `risk-indicator risk-${riskKey}`
      elRiskText.textContent = riskTxt

      if (disbandedTxt) {
        elDisbandedPill.hidden = false
        elDisbandedPill.textContent = disbandedTxt
      } else {
        elDisbandedPill.hidden = true
      }
    }

    function syncPinned() {
      if (!hasActiveGroup()) {
        elPinned.hidden = true
        pinnedSig = ''
        return
      }
      const zh = isZhLang()
      const annTitle = String(state.announcement_title || '').trim()
      const goal = String(state.goal || '').trim()
      const acceptance = String(state.acceptance || '').trim()
      const groupTitle = String(state.title || '').trim()

      if (!annTitle && !goal && !acceptance) {
        elPinned.hidden = true
        pinnedSig = 'none'
        return
      }

      // Avoid mindlessly repeating the exact group title right below the header
      let summaryLine = ''
      if (annTitle && annTitle !== groupTitle) {
        summaryLine = annTitle
      } else if (goal && goal !== groupTitle) {
        summaryLine = goal
      } else if (acceptance) {
        summaryLine = zh ? `验收标准：${acceptance}` : `Acceptance: ${acceptance}`
      } else {
        summaryLine = zh ? '任务目标与验收范围' : 'Goal & Acceptance Scope'
      }

      const nextSig = `${zh}::${summaryLine}::${goal}::${acceptance}::${annTitle}`
      elPinned.hidden = false
      if (elPinned.open !== pinnedOpen) {
        elPinned.open = pinnedOpen
      }
      if (pinnedSig === nextSig) return
      pinnedSig = nextSig

      elPinnedTxt.textContent = summaryLine
      elPinnedTxt.title = summaryLine

      const rows = []
      if (annTitle && annTitle !== summaryLine && annTitle !== groupTitle) {
        rows.push(`<div class="pinned-row"><strong>${zh ? '公告：' : 'Notice: '}</strong>${esc(annTitle)}</div>`)
      }
      if (goal) {
        rows.push(`<div class="pinned-row"><strong>${zh ? '目标：' : 'Goal: '}</strong>${esc(goal)}</div>`)
      }
      if (acceptance) {
        rows.push(`<div class="pinned-row"><strong>${zh ? '验收：' : 'Acceptance: '}</strong>${esc(acceptance)}</div>`)
      }
      if (!rows.length && annTitle) {
        rows.push(`<div class="pinned-row">${esc(annTitle)}</div>`)
      }
      elPinnedBody.innerHTML = rows.join('')
    }

    function canGroupMessages(prevMsg, curMsg) {
      if (!prevMsg || !curMsg) return false
      if (prevMsg.type !== 'message' || curMsg.type !== 'message') return false
      if (!prevMsg.from || prevMsg.from !== curMsg.from) return false
      if (curMsg.meta || prevMsg.meta) return false
      if (curMsg.reply_to) return false
      if (!isSameCalendarDay(prevMsg.ts, curMsg.ts)) return false
      const dt = (curMsg.ts || 0) - (prevMsg.ts || 0)
      return dt >= 0 && dt <= 120000
    }

    function formatReceiptLabel(r, zh) {
      if (r.detail && r.status !== 'failed') return r.detail
      if (r.status === 'delivered') return zh ? `已送达 ${r.target_name || ''}`.trim() : `Delivered ${r.target_name || ''}`.trim()
      if (r.status === 'queued') return zh ? `已入队 ${r.target_name || ''}`.trim() : `Queued ${r.target_name || ''}`.trim()
      if (r.status === 'stored_only') return zh ? '仅存群聊' : 'Stored in group'
      if (r.status === 'fallback') return r.detail || (zh ? '已转交主控' : 'Forwarded to Lead')
      if (r.status === 'failed') return r.detail ? (zh ? `同步失败：${r.detail}` : `Failed: ${r.detail}`) : (zh ? '投递失败' : 'Delivery failed')
      return r.detail || r.status || ''
    }

    function resolveEffectiveGateSyncStatus(dec, res) {
      if (!dec || !dec.gate_id) return 'none'
      const resSt = res && typeof res.gateSyncStatus === 'string' ? res.gateSyncStatus : null
      const decSt = typeof dec.gate_sync_status === 'string' ? dec.gate_sync_status : null

      // If either the response or the persisted decision marks the gate as synced, NEVER report failure (even on duplicate/idempotent resolve!)
      if (resSt === 'synced' || decSt === 'synced' || (res && res.gateSynced === true)) {
        return 'synced'
      }
      if (resSt === 'failed' || resSt === 'unknown') return resSt
      if (decSt === 'failed' || decSt === 'unknown') return decSt
      if (resSt === 'none' || decSt === 'none') return 'none'

      // Legacy fallback only when neither gateSyncStatus nor gate_sync_status is present and non-idempotent call explicitly returned gateSynced: false
      if (res && resSt === null && decSt === null && !res.idempotent && res.gateSynced === false) {
        return 'failed'
      }
      return 'none'
    }

    function buildReceiptsHtml(receipts, zh) {
      if (!Array.isArray(receipts) || !receipts.length) return ''
      return receipts
        .map((r) => {
          const cls = r.status === 'failed'
            ? 'receipt-chip is-failed'
            : r.status === 'fallback'
              ? 'receipt-chip is-warn'
              : 'receipt-chip'
          const label = formatReceiptLabel(r, zh)
          const tip = [r.target_name, r.mode, r.detail || r.status].filter(Boolean).join(' · ')
          return `<span class="${cls}" title="${esc(tip)}">${esc(label)}</span>`
        })
        .join('')
    }

    function normalizeRationale(rationale, zh) {
      if (!rationale) return null
      if (typeof rationale === 'string') {
        const s = rationale.trim()
        return s ? { summary: zh ? '决策依据' : 'Rationale', items: [s] } : null
      }
      if (Array.isArray(rationale)) {
        const items = rationale.map((x) => String(x || '').trim()).filter(Boolean)
        return items.length ? { summary: zh ? `决策依据 · ${items.length}` : `Rationale · ${items.length}`, items } : null
      }
      if (typeof rationale === 'object' && Array.isArray(rationale.items)) {
        const items = rationale.items.map((x) => String(x || '').trim()).filter(Boolean)
        if (!items.length) return null
        const sum = String(rationale.summary || '').trim() || (zh ? `决策依据 · ${items.length}` : `Rationale · ${items.length}`)
        return { summary: sum, items }
      }
      return null
    }

    function normalizeEvidence(evidence) {
      if (!evidence) return []
      const rawList = Array.isArray(evidence) ? evidence : [evidence]
      const lines = []
      for (let i = 0; i < rawList.length; i++) {
        const item = String(rawList[i] == null ? '' : rawList[i]).trim()
        if (item) lines.push(item)
      }
      return lines
    }

    function buildRegularBubbleHtml(msg, members, msgById, zh) {
      let html = ''
      if (msg.reply_to) {
        const target = msgById.get(msg.reply_to)
        const quoteTxt = target
          ? `${target.from ? `@${target.from}: ` : ''}${String(target.text || target.title || '').slice(0, 80)}`
          : msg.reply_to
        html += `<div class="reply-quote">${esc(quoteTxt)}</div>`
      }

      html += `<div class="bubble-text">${renderRichHtml(msg.text, members)}</div>`

      if (msg.card && (msg.card.title || (Array.isArray(msg.card.items) && msg.card.items.length))) {
        const cItems = Array.isArray(msg.card.items)
          ? `<ul>${msg.card.items.map((it) => `<li>${renderRichHtml(it, members)}</li>`).join('')}</ul>`
          : ''
        html += `<div class="subcard">${msg.card.title ? `<div class="subcard-title">${esc(msg.card.title)}</div>` : ''}${cItems}</div>`
      }

      const rat = normalizeRationale(msg.rationale, zh)
      if (rat) {
        const dKey = `rat:${msg.id}`
        const isOpen = openDetailsSet.has(dKey) ? ' open' : ''
        html += `<details class="msg-details is-rationale" data-detail-key="${esc(dKey)}"${isOpen}>
          <summary class="msg-details-sum">
            <span class="msg-details-sum-l">${ICONS.listChecks}<span>${esc(rat.summary)}</span></span>
            <span class="msg-details-chev">${ICONS.chevronDown}</span>
          </summary>
          <div class="msg-details-body">
            <ul>${rat.items.map((it) => `<li>${renderRichHtml(it, members)}</li>`).join('')}</ul>
          </div>
        </details>`
      }

      const evLines = normalizeEvidence(msg.evidence)
      if (evLines.length === 1 && evLines[0].length <= 76 && !evLines[0].includes('\n')) {
        html += `<div class="evidence-inline">${ICONS.fileCheck}<span>${esc(evLines[0])}</span></div>`
      } else if (evLines.length > 0) {
        const dKey = `evi:${msg.id}`
        const isOpen = openDetailsSet.has(dKey) ? ' open' : ''
        const totalLines = evLines.reduce((acc, l) => acc + l.split('\n').length, 0)
        const countNum = Math.max(evLines.length, totalLines)
        const sumTxt = zh ? `验证记录 · ${countNum}` : `Evidence · ${countNum}`
        html += `<details class="msg-details is-evidence" data-detail-key="${esc(dKey)}"${isOpen}>
          <summary class="msg-details-sum">
            <span class="msg-details-sum-l">${ICONS.fileCheck}<span>${esc(sumTxt)}</span></span>
            <span class="msg-details-chev">${ICONS.chevronDown}</span>
          </summary>
          <div class="msg-details-body">${evLines.map((l) => `<div>${esc(l)}</div>`).join('')}</div>
        </details>`
      }

      return html
    }

    function updateDecisionCardDom(cardEl, msg, dec, members, zh, disbanded) {
      const decId = msg.decision_id || ''
      const pendingKey = `${currentGroupKey}::${decId}`
      const pendingChoice = pendingDecisions.get(pendingKey) || null
      const errTxt = decisionErrors.get(pendingKey) || null
      const resolved = dec.status === 'resolved'
      const options = Array.isArray(dec.options) && dec.options.length ? dec.options : (msg.options || [])

      cardEl.classList.toggle('is-resolved', resolved)
      cardEl.classList.toggle('is-pending', Boolean(pendingChoice))

      let headEl = cardEl.querySelector('.decision-head')
      let bodyEl = cardEl.querySelector('.decision-body')
      let optsEl = cardEl.querySelector('.decision-opts')
      let footEl = cardEl.querySelector('.decision-foot')

      if (!headEl) {
        cardEl.innerHTML = `
          <div class="decision-head">
            <div class="decision-title-wrap">${ICONS.gitBranch}<span class="decision-title"></span></div>
            <span class="decision-status"></span>
          </div>
          <div class="decision-body"></div>
          <div class="decision-opts"></div>
          <div class="decision-foot" hidden></div>
        `
        headEl = cardEl.querySelector('.decision-head')
        bodyEl = cardEl.querySelector('.decision-body')
        optsEl = cardEl.querySelector('.decision-opts')
        footEl = cardEl.querySelector('.decision-foot')
      }

      const titleSpan = headEl.querySelector('.decision-title')
      const titleTxt = msg.title || dec.title || (zh ? '待拍板事项' : 'Decision Required')
      if (titleSpan.textContent !== titleTxt) titleSpan.textContent = titleTxt

      const statusSpan = headEl.querySelector('.decision-status')
      statusSpan.className = `decision-status ${resolved ? 'is-done' : ''}`
      const statusHtml = resolved
        ? `${ICONS.check}<span>${zh ? '已拍板' : 'Resolved'}</span>`
        : pendingChoice
          ? `${ICONS.loader}<span>${zh ? '提交中…' : 'Submitting…'}</span>`
          : disbanded
            ? `<span>${zh ? '已关闭' : 'Closed'}</span>`
            : `${ICONS.clock}<span>${zh ? '待拍板' : 'Open'}</span>`
      if (statusSpan.getAttribute('data-sig') !== statusHtml) {
        statusSpan.setAttribute('data-sig', statusHtml)
        statusSpan.innerHTML = statusHtml
      }

      const bodyHtml = renderRichHtml(msg.text || dec.text || '', members)
      if (bodyEl.getAttribute('data-sig') !== bodyHtml) {
        bodyEl.setAttribute('data-sig', bodyHtml)
        bodyEl.innerHTML = bodyHtml
      }

      // Reconcile buttons in-place so focus is preserved across unrelated updates
      const existingBtns = Array.from(optsEl.querySelectorAll('.decision-btn'))
      const sameOptList =
        existingBtns.length === options.length &&
        existingBtns.every((b, idx) => b.getAttribute('data-choice') === String(options[idx]))

      if (!sameOptList) {
        optsEl.innerHTML = options
          .map((opt) => {
            const s = String(opt)
            const longCls = s.length >= 14 ? ' is-long' : ''
            return `<button class="decision-btn${longCls}" type="button" data-decision-id="${esc(decId)}" data-choice="${esc(s)}"><span class="opt-icon" hidden></span><span class="opt-label">${esc(s)}</span></button>`
          })
          .join('')
      }

      optsEl.querySelectorAll('.decision-btn').forEach((btn) => {
        const opt = btn.getAttribute('data-choice')
        const isChosen = resolved && dec.choice === opt
        const isLoading = !resolved && pendingChoice === opt
        const shouldDisable = Boolean(resolved || pendingChoice || disbanded)

        btn.disabled = shouldDisable
        btn.classList.toggle('is-chosen', isChosen)
        btn.classList.toggle('is-loading', isLoading)

        const iconSlot = btn.querySelector('.opt-icon')
        if (isChosen) {
          iconSlot.hidden = false
          if (iconSlot.getAttribute('data-ico') !== 'check') {
            iconSlot.setAttribute('data-ico', 'check')
            iconSlot.innerHTML = ICONS.check
          }
        } else if (isLoading) {
          iconSlot.hidden = false
          if (iconSlot.getAttribute('data-ico') !== 'loader') {
            iconSlot.setAttribute('data-ico', 'loader')
            iconSlot.innerHTML = ICONS.loader
          }
        } else {
          iconSlot.hidden = true
          iconSlot.removeAttribute('data-ico')
          iconSlot.innerHTML = ''
        }
      })

      const cardGateStatus = resolved ? resolveEffectiveGateSyncStatus(dec, null) : 'none'
      if (errTxt && !resolved) {
        footEl.hidden = false
        footEl.className = 'decision-foot is-error'
        footEl.textContent = errTxt
      } else if (resolved && (dec.note || dec.choice || cardGateStatus === 'failed' || cardGateStatus === 'unknown')) {
        const parts = []
        if (dec.choice) parts.push(zh ? `已选：${dec.choice}` : `Selected: ${dec.choice}`)
        if (dec.note) parts.push(dec.note)
        if (cardGateStatus === 'failed') {
          parts.push(zh ? '⚠ Gate 同步失败' : '⚠ Gate sync failed')
        } else if (cardGateStatus === 'unknown') {
          parts.push(zh ? '⚠ Gate 同步状态未知' : '⚠ Gate sync status unknown')
        }
        footEl.hidden = false
        footEl.className = (cardGateStatus === 'failed' || cardGateStatus === 'unknown')
          ? 'decision-foot is-warn'
          : 'decision-foot'
        footEl.textContent = parts.join(' · ')
      } else {
        footEl.hidden = true
        footEl.textContent = ''
      }
    }

    function renderEmptyOrErrorState() {
      const zh = isZhLang()
      let modeSig = ''
      let html = ''

      if (editorPointerState === 'waiting') {
        modeSig = `waiting::${zh}`
        html = `
          <div class="empty-icon">${ICONS.messageSquare}</div>
          <h3>${zh ? '正在加载项目群标签…' : 'Loading project group tab…'}</h3>
          <p>${zh ? '正在读取此标签页绑定的群聊指针文档。' : 'Reading the group pointer document for this tab.'}</p>
        `
      } else if (editorPointerState === 'invalid') {
        const reason = editorErrorReason || (zh ? '指针文件已删除、损坏或对应的临时项目群已结束。' : 'The pointer file was deleted, malformed, or its group session has ended.')
        modeSig = `invalid::${zh}::${reason}`
        html = `
          <div class="empty-icon is-error">${ICONS.alertTriangle}</div>
          <h3>${zh ? '此标签对应的项目群已失效' : "This tab's group is no longer active"}</h3>
          <p>${esc(reason)}</p>
          <div class="empty-acts">
            <button class="btn-sec" data-empty-act="retry" type="button">${zh ? '重试加载' : 'Retry'}</button>
          </div>
        `
      } else if (!state || !state.group_id) {
        const wsErr = (state && state.workspaceError) || workspaceLoadError || ''
        modeSig = `nogroup::${zh}::${wsErr}`
        if (wsErr) {
          html = `
            <div class="empty-icon is-error">${ICONS.alertTriangle}</div>
            <h3>${zh ? '暂时无法解析工作区项目群' : 'Unable to resolve workspace group'}</h3>
            <p>${esc(wsErr)}</p>
            <div class="empty-acts">
              <button class="btn-sec" data-empty-act="retry" type="button">${zh ? '重试' : 'Retry'}</button>
            </div>
          `
        } else {
          html = `
            <div class="empty-icon">${ICONS.messageSquare}</div>
            <h3>${zh ? '当前工作区暂无活跃项目群' : 'No active project group'}</h3>
            <p>${zh ? '在 Orca 对话中触发 <code>$dev-orchestration</code> 启动多角色编排后，这里将实时呈现协作对话、拍板卡片与成员运行状态。' : 'Trigger <code>$dev-orchestration</code> in an Orca chat to view live team collaboration, decision cards, and agent status here.'}</p>
            <div class="empty-acts">
              <button class="btn-sec" data-empty-act="retry" type="button">${zh ? '刷新状态' : 'Refresh'}</button>
            </div>
          `
        }
      }

      elMsgList.hidden = true
      elEmptyState.hidden = false
      if (emptySig !== modeSig) {
        emptySig = modeSig
        elEmptyState.innerHTML = html
      }
    }

    function getMinMessageSeq(messages) {
      if (!Array.isArray(messages) || !messages.length) return null
      let min = null
      for (let i = 0; i < messages.length; i++) {
        const s = messages[i] && messages[i].seq
        if (Number.isSafeInteger(s) && (min === null || s < min)) min = s
      }
      return min
    }

    function upsertMessageIntoHistory(m) {
      if (!m || !m.id) return
      if (Number.isSafeInteger(m.seq)) {
        if (historyWindow.idToSeq.has(m.id)) {
          const oldSeq = historyWindow.idToSeq.get(m.id)
          if (oldSeq !== m.seq) historyWindow.bySeq.delete(oldSeq)
        }
        if (historyWindow.bySeq.has(m.seq)) {
          const prev = historyWindow.bySeq.get(m.seq)
          if (prev && prev.id !== m.id) historyWindow.idToSeq.delete(prev.id)
        }
        historyWindow.bySeq.set(m.seq, m)
        historyWindow.idToSeq.set(m.id, m.seq)
      } else {
        historyWindow.noSeqById.set(m.id, m)
      }
    }

    function recomputeHistoryBounds() {
      let min = null
      let max = null
      for (const s of historyWindow.bySeq.keys()) {
        if (min === null || s < min) min = s
        if (max === null || s > max) max = s
      }
      historyWindow.minSeq = min
      historyWindow.maxSeq = max
    }

    function buildMergedHistoryMessages() {
      const seqList = Array.from(historyWindow.bySeq.values())
      seqList.sort((a, b) => a.seq - b.seq)
      if (historyWindow.noSeqById.size > 0) {
        for (const extra of historyWindow.noSeqById.values()) {
          seqList.push(extra)
        }
      }
      return seqList
    }

    function computeEffectiveHasMore() {
      return Boolean(
        historyWindow.serverHasMoreBeforeMin &&
        Number.isSafeInteger(historyWindow.minSeq) &&
        historyWindow.minSeq > 1
      )
    }

    function mergePaginatedHistory(snap) {
      if (!snap || !Array.isArray(snap.messages)) return
      const incoming = snap.messages
      const snapEarliest = Number.isSafeInteger(snap.earliestLoadedSeq)
        ? snap.earliestLoadedSeq
        : getMinMessageSeq(incoming)

      if (!historyWindow.initialized) {
        for (let i = 0; i < incoming.length; i++) {
          upsertMessageIntoHistory(incoming[i])
        }
        recomputeHistoryBounds()
        if (historyWindow.minSeq === null && Number.isSafeInteger(snapEarliest)) {
          historyWindow.minSeq = snapEarliest
        }
        historyWindow.serverHasMoreBeforeMin =
          Boolean(snap.hasMoreMessages) &&
          Number.isSafeInteger(historyWindow.minSeq) &&
          historyWindow.minSeq > 1
        historyWindow.initialized = true
        snap.messages = buildMergedHistoryMessages()
        snap.earliestLoadedSeq = historyWindow.minSeq
        snap.hasMoreMessages = computeEffectiveHasMore()
        return
      }

      const prevMin = historyWindow.minSeq
      const prevMax = historyWindow.maxSeq

      // Guard only against a non-overlapping >700 KiB jump where trimmed messages exist in (prevMax, snapEarliest)
      const hasUnloadedMidGap =
        Boolean(snap.hasMoreMessages) &&
        Number.isSafeInteger(snapEarliest) &&
        Number.isSafeInteger(prevMax) &&
        snapEarliest > prevMax

      if (hasUnloadedMidGap) {
        historyWindow.bySeq.clear()
        historyWindow.idToSeq.clear()
        historyWindow.noSeqById.clear()
        for (let i = 0; i < incoming.length; i++) {
          upsertMessageIntoHistory(incoming[i])
        }
        recomputeHistoryBounds()
        historyWindow.serverHasMoreBeforeMin =
          Boolean(snap.hasMoreMessages) &&
          Number.isSafeInteger(historyWindow.minSeq) &&
          historyWindow.minSeq > 1
      } else {
        // Merge incoming tail with all previously loaded messages by seq/id (never dropping shifted tail entries like m397/m398!)
        for (let i = 0; i < incoming.length; i++) {
          upsertMessageIntoHistory(incoming[i])
        }
        recomputeHistoryBounds()

        if (!Number.isSafeInteger(historyWindow.minSeq) || historyWindow.minSeq <= 1) {
          historyWindow.serverHasMoreBeforeMin = false
        } else if (prevMin === null || (Number.isSafeInteger(snapEarliest) && snapEarliest <= prevMin)) {
          historyWindow.serverHasMoreBeforeMin = Boolean(snap.hasMoreMessages)
        }
        // When snapEarliest > prevMin (shifted tail window), preserve our existing serverHasMoreBeforeMin for prevMin!
      }

      snap.messages = buildMergedHistoryMessages()
      snap.earliestLoadedSeq = historyWindow.minSeq
      snap.hasMoreMessages = computeEffectiveHasMore()
    }

    function syncLoadMoreButton() {
      const canShow = hasActiveGroup() && !elMsgList.hidden && computeEffectiveHasMore()
      if (!canShow) {
        elLoadMoreWrap.hidden = true
        return
      }
      const zh = isZhLang()
      elLoadMoreWrap.hidden = false
      elBtnLoadMore.disabled = Boolean(historyWindow.loading)
      if (historyWindow.loading) {
        elBtnLoadMore.innerHTML = `${ICONS.loader}<span>${zh ? '正在加载更早消息…' : 'Loading earlier messages…'}</span>`
      } else {
        elBtnLoadMore.innerHTML = `<span>${zh ? '加载更早消息' : 'Load earlier messages'}</span>`
      }
    }

    async function loadEarlierMessages() {
      if (!hasActiveGroup() || !currentGroupKey || !orca || !orca.plugin) return
      if (historyWindow.loading || !computeEffectiveHasMore()) return
      const beforeSeq = historyWindow.minSeq
      if (!Number.isSafeInteger(beforeSeq) || beforeSeq <= 1) {
        historyWindow.serverHasMoreBeforeMin = false
        syncLoadMoreButton()
        return
      }

      const reqGroupKey = currentGroupKey
      const reqEpoch = groupEpoch
      const reqDir = surface === 'editor' ? explicitGroupDir : undefined

      trustedInteracted = true
      historyWindow.loading = true
      syncLoadMoreButton()

      try {
        const pageSnap = await pluginRequest('group.getState', {
          groupDir: reqDir || undefined,
          beforeSeq,
          includeAvatars: false,
        })
        if (currentGroupKey !== reqGroupKey || groupEpoch !== reqEpoch || !state) return
        if (!pageSnap || pageSnap.groupKey !== reqGroupKey) {
          historyWindow.loading = false
          syncLoadMoreButton()
          return
        }

        const pageMsgs = (pageSnap && Array.isArray(pageSnap.messages)) ? pageSnap.messages : []
        const topAnchor = computeCurrentTopAnchor()
        const prevScrollHeight = elStream.scrollHeight
        const prevScrollTop = elStream.scrollTop
        const prevMin = historyWindow.minSeq

        for (let i = 0; i < pageMsgs.length; i++) {
          const m = pageMsgs[i]
          if (m && m.id) {
            upsertMessageIntoHistory(m)
            knownMessageIds.add(m.id)
          }
        }
        recomputeHistoryBounds()

        const newMin = historyWindow.minSeq
        historyWindow.loading = false
        if (pageMsgs.length === 0 || !Number.isSafeInteger(newMin) || newMin <= 1 || (prevMin !== null && newMin >= prevMin)) {
          historyWindow.serverHasMoreBeforeMin = false
        } else {
          historyWindow.serverHasMoreBeforeMin = Boolean(pageSnap && pageSnap.hasMoreMessages)
        }

        state.messages = buildMergedHistoryMessages()
        state.earliestLoadedSeq = historyWindow.minSeq
        state.hasMoreMessages = computeEffectiveHasMore()

        const didMutate = syncStream()
        syncLoadMoreButton()

        // Preserve exact reading position after prepending older messages above
        if (topAnchor && msgNodes.has(topAnchor.anchorId)) {
          const streamRect = elStream.getBoundingClientRect()
          if (streamRect.height > 0 && topAnchor.mode === 'rect') {
            applyScrollIntent({ kind: 'anchor', ...topAnchor }, didMutate)
          } else {
            const addedHeight = elStream.scrollHeight - prevScrollHeight
            if (addedHeight > 0) elStream.scrollTop = prevScrollTop + addedHeight
          }
        } else {
          const addedHeight = elStream.scrollHeight - prevScrollHeight
          if (addedHeight > 0) elStream.scrollTop = prevScrollTop + addedHeight
        }
        syncJumpPill()
      } catch (err) {
        historyWindow.loading = false
        syncLoadMoreButton()
        const zh = isZhLang()
        showToast((err && err.message) || (zh ? '加载更早消息失败' : 'Failed to load earlier messages'), 'error')
      }
    }

    function syncStream() {
      if (!hasActiveGroup()) {
        elLoadMoreWrap.hidden = true
        renderEmptyOrErrorState()
        elSearchCount.hidden = true
        return false
      }

      const zh = isZhLang()
      const members = Array.isArray(state.members) ? state.members : []
      const byId = new Map(members.map((m) => [m.id, m]))
      const decById = new Map((Array.isArray(state.decisions) ? state.decisions : []).map((d) => [d.decision_id, d]))
      const allMessages = Array.isArray(state.messages) ? state.messages : []
      const msgById = new Map(allMessages.map((m) => [m.id, m]))
      const memberTokenSig = members.map((m) => `${m.id}:${m.name}:${m.role}`).join('|')
      const disbanded = Boolean(state.disbanded)

      // Track newly arrived readable incoming messages for Jump Pill
      const currentlyAtBottom = isAtBottom() && !isFiltering() && isPanelActuallyVisible()
      for (let i = 0; i < allMessages.length; i++) {
        const m = allMessages[i]
        if (!knownMessageIds.has(m.id)) {
          knownMessageIds.add(m.id)
          const sender = byId.get(m.from || '')
          const isBoss = (sender && sender.role === 'boss') || m.from === 'boss'
          const isReadable = m.type === 'message' || m.type === 'decision'
          if (isReadable && !isBoss && !currentlyAtBottom) {
            unseenMessageIds.add(m.id)
          }
        }
      }

      // Compute filter visibility
      const rawQuery = filterState.query.trim().toLowerCase()
      const filtering = isFiltering()
      const visibleIds = new Set()
      for (let i = 0; i < allMessages.length; i++) {
        const msg = allMessages[i]
        if (!filtering) {
          visibleIds.add(msg.id)
          continue
        }
        if (filterState.mode === 'decisions' && msg.type !== 'decision') continue
        if (filterState.mode === 'mentions') {
          if (msg.type !== 'message') continue
          const hasRecordedMentions = Array.isArray(msg.mentions) && msg.mentions.length > 0
          const hasParsedMentions = !hasRecordedMentions && tokenizeRichText(msg.text, members).some((t) => t.type === 'mention')
          if (!hasRecordedMentions && !hasParsedMentions) continue
        }
        if (rawQuery) {
          const sender = byId.get(msg.from || '') || { name: msg.from || '' }
          const textHit = String(msg.text || '').toLowerCase().includes(rawQuery)
          const titleHit = msg.type === 'decision' && String(msg.title || '').toLowerCase().includes(rawQuery)
          const senderHit = msg.type !== 'system' && String(sender.name || '').toLowerCase().includes(rawQuery)
          const metaHit = msg.meta && String(msg.meta).toLowerCase().includes(rawQuery)
          if (!textHit && !titleHit && !senderHit && !metaHit) continue
        }
        visibleIds.add(msg.id)
      }

      if (filtering) {
        elSearchCount.hidden = false
        elSearchCount.textContent = `${visibleIds.size} / ${allMessages.length}`
      } else {
        elSearchCount.hidden = true
      }

      if (allMessages.length === 0) {
        const sig = `empty-stream::${zh}`
        elLoadMoreWrap.hidden = true
        elMsgList.hidden = true
        elEmptyState.hidden = false
        if (emptySig !== sig) {
          emptySig = sig
          elEmptyState.innerHTML = `
            <div class="empty-icon">${ICONS.messageSquare}</div>
            <h3>${zh ? '群聊已就绪，等待首条消息' : 'Group ready'}</h3>
            <p>${zh ? '成员状态与协作消息将实时显示在这里。' : 'Messages and decision cards will appear here in real time.'}</p>
          `
        }
        return false
      }

      if (filtering && visibleIds.size === 0) {
        const sig = `no-match::${zh}`
        elLoadMoreWrap.hidden = true
        elMsgList.hidden = true
        elEmptyState.hidden = false
        if (emptySig !== sig) {
          emptySig = sig
          elEmptyState.innerHTML = `
            <div class="empty-icon">${ICONS.search}</div>
            <h3>${zh ? '未找到匹配消息' : 'No matching messages'}</h3>
            <p>${zh ? '当前筛选条件下没有命中消息，可调整关键词或重置筛选。' : 'No messages match your current search or filter.'}</p>
            <div class="empty-acts">
              <button class="btn-sec" data-empty-act="clear-filter" type="button">${zh ? '重置筛选' : 'Clear filters'}</button>
            </div>
          `
        }
        return true
      }

      elEmptyState.hidden = true
      emptySig = ''
      elMsgList.hidden = false

      let didMutate = false
      const activeMsgIdSet = new Set(allMessages.map((m) => m.id))

      // Prune any removed messages (rare, e.g. stream replacement within same key)
      for (const [existingId, entry] of msgNodes.entries()) {
        if (!activeMsgIdSet.has(existingId)) {
          entry.el.remove()
          msgNodes.delete(existingId)
          didMutate = true
        }
      }

      let prevVisibleMsg = null
      let prevVisibleStreamIdx = -2
      let seenAnyVisible = false

      for (let i = 0; i < allMessages.length; i++) {
        const msg = allMessages[i]
        const isVis = visibleIds.has(msg.id)
        const isFirstVis = isVis && !seenAnyVisible
        // Group ONLY when consecutive in the raw stream AND both visible (breaks on filter discontinuity!)
        const isGrouped = isVis && prevVisibleMsg !== null && prevVisibleStreamIdx === i - 1 && canGroupMessages(prevVisibleMsg, msg)

        if (isVis) {
          seenAnyVisible = true
          prevVisibleMsg = msg
          prevVisibleStreamIdx = i
        }

        let entry = msgNodes.get(msg.id)

        // System message row
        if (msg.type === 'system') {
          const cleanSys = String(msg.text || '').replace(/^\s*[—\-–]+\s*|\s*[—\-–]+\s*$/g, '').trim()
          const sysSig = `${zh}::${memberTokenSig}::${cleanSys}`
          if (!entry || entry.kind !== 'system') {
            if (entry) entry.el.remove()
            const row = document.createElement('div')
            row.className = 'msg-row is-system'
            row.setAttribute('data-msg-id', msg.id)
            const notice = document.createElement('div')
            notice.className = 'sys-notice'
            notice.innerHTML = renderRichHtml(cleanSys, members)
            row.appendChild(notice)
            entry = { el: row, kind: 'system', contentSig: sysSig }
            msgNodes.set(msg.id, entry)
            elMsgList.appendChild(row)
            didMutate = true
          } else if (entry.contentSig !== sysSig) {
            entry.contentSig = sysSig
            entry.el.querySelector('.sys-notice').innerHTML = renderRichHtml(cleanSys, members)
            didMutate = true
          }
          if (entry.el.hidden !== !isVis) {
            entry.el.hidden = !isVis
            didMutate = true
          }
          entry.el.classList.toggle('is-first-visible', isFirstVis)
          continue
        }

        // Regular message or Decision card row
        const sender = byId.get(msg.from || '') || {
          id: msg.from || '?',
          role: 'worker',
          name: msg.from || '?',
          model: '',
          effort: '',
          worktree: '',
          agent: '',
          avatarDataUri: '',
        }
        const rm = ROLE_META[sender.role] || ROLE_META.worker
        const roleLabel = zh ? rm.zh : rm.en
        const isBoss = sender.role === 'boss'
        const isCoord = sender.role === 'coordinator'
        const hoverInfo = [sender.name, sender.agent, [sender.model, sender.effort].filter(Boolean).join('/'), sender.worktree]
          .filter(Boolean)
          .join(' · ')
        const shortTs = fmtTimeShort(msg.ts)
        const fullTs = fmtTimeFull(msg.ts)
        const avatarSrc = sender.avatarDataUri || ''
        const initialChar = (sender.name || '?').slice(0, 1)

        if (!entry || entry.kind !== msg.type) {
          if (entry) entry.el.remove()
          const row = document.createElement('div')
          row.setAttribute('data-msg-id', msg.id)
          row.innerHTML = `
            <div class="msg-gutter">
              <button class="av-btn" type="button"></button>
              <div class="av-spacer"></div>
            </div>
            <div class="msg-col">
              <div class="msg-head">
                <button class="sender-name" type="button"></button>
                <span class="role-tag"></span>
                <span class="meta-badge" hidden></span>
                <time class="sender-ts"></time>
              </div>
              ${msg.type === 'decision' ? '<div class="decision-card"></div>' : '<div class="bubble"></div>'}
              <div class="msg-receipts" hidden></div>
            </div>
          `
          entry = {
            el: row,
            kind: msg.type,
            avBtn: row.querySelector('.av-btn'),
            avSpacer: row.querySelector('.av-spacer'),
            senderBtn: row.querySelector('.sender-name'),
            roleTag: row.querySelector('.role-tag'),
            metaBadge: row.querySelector('.meta-badge'),
            tsEl: row.querySelector('.sender-ts'),
            mainBox: row.querySelector(msg.type === 'decision' ? '.decision-card' : '.bubble'),
            receiptsBox: row.querySelector('.msg-receipts'),
            avatarSrc: null,
            avatarInitial: null,
            headSig: '',
            contentSig: '',
            decisionSig: '',
            receiptsSig: '',
          }
          msgNodes.set(msg.id, entry)
          elMsgList.appendChild(row)
          didMutate = true
        }

        const rowCls = `msg-row${isBoss ? ' is-boss' : ''}${isCoord ? ' is-coordinator' : ''}${isGrouped ? ' is-grouped' : ''}${isFirstVis ? ' is-first-visible' : ''}`
        if (entry.el.className !== rowCls) {
          entry.el.className = rowCls
          didMutate = true
        }
        if (entry.el.hidden !== !isVis) {
          entry.el.hidden = !isVis
          didMutate = true
        }

        // Update avatar ONLY when src or initial actually changed (zero img flicker!)
        if (avatarSrc) {
          if (entry.avatarSrc !== avatarSrc) {
            entry.avatarSrc = avatarSrc
            entry.avatarInitial = null
            let img = entry.avBtn.querySelector('img.av-img')
            if (!img) {
              entry.avBtn.innerHTML = '<img class="av-img" alt="">'
              img = entry.avBtn.querySelector('img.av-img')
            }
            img.src = avatarSrc
          }
        } else if (entry.avatarSrc !== '' || entry.avatarInitial !== initialChar) {
          entry.avatarSrc = ''
          entry.avatarInitial = initialChar
          entry.avBtn.innerHTML = `<span class="av-fallback">${esc(initialChar)}</span>`
        }

        // Update sender header metadata if changed
        const headSig = `${sender.id}::${sender.name}::${rm.css}::${roleLabel}::${isBoss}::${hoverInfo}::${msg.meta || ''}::${shortTs}::${fullTs}`
        if (entry.headSig !== headSig) {
          entry.headSig = headSig
          entry.avBtn.disabled = isBoss
          entry.avBtn.title = hoverInfo
          if (!isBoss) entry.avBtn.setAttribute('data-member-id', sender.id)
          else entry.avBtn.removeAttribute('data-member-id')

          entry.avSpacer.textContent = shortTs
          entry.avSpacer.title = fullTs

          entry.senderBtn.textContent = sender.name
          entry.senderBtn.disabled = isBoss
          entry.senderBtn.title = hoverInfo
          if (!isBoss) entry.senderBtn.setAttribute('data-member-id', sender.id)
          else entry.senderBtn.removeAttribute('data-member-id')

          const hideDupRole = sender.name && sender.name.trim().toLowerCase() === roleLabel.trim().toLowerCase()
          entry.roleTag.hidden = Boolean(hideDupRole)
          entry.roleTag.className = `role-tag ${rm.css}`
          entry.roleTag.textContent = roleLabel

          if (msg.meta) {
            const isWarn = /warn|block|卡点|阻断|失败|错误|⚠/i.test(msg.meta)
            entry.metaBadge.hidden = false
            entry.metaBadge.className = `meta-badge${isWarn ? ' is-warn' : ''}`
            entry.metaBadge.textContent = msg.meta
          } else {
            entry.metaBadge.hidden = true
          }

          entry.tsEl.textContent = shortTs
          entry.tsEl.title = fullTs
        }

        // Update main content or decision card ONLY when changed
        if (msg.type === 'decision') {
          const dec = decById.get(msg.decision_id || '') || {
            decision_id: msg.decision_id || '',
            status: 'open',
            options: msg.options || [],
            choice: null,
            note: null,
          }
          const pendingKey = `${currentGroupKey}::${msg.decision_id || ''}`
          const pChoice = pendingDecisions.get(pendingKey) || ''
          const dErr = decisionErrors.get(pendingKey) || ''
          const decSig = `${zh}::${disbanded}::${memberTokenSig}::${msg.title || ''}::${msg.text || ''}::${dec.status}::${dec.choice || ''}::${dec.note || ''}::${dec.gate_id || ''}::${dec.gate_sync_status || ''}::${(dec.options || []).join('\u0001')}::${pChoice}::${dErr}`
          if (entry.decisionSig !== decSig) {
            entry.decisionSig = decSig
            updateDecisionCardDom(entry.mainBox, msg, dec, members, zh, disbanded)
            didMutate = true
          }
        } else {
          const evSig = Array.isArray(msg.evidence) ? msg.evidence.join('\u0001') : String(msg.evidence || '')
          const ratSig = typeof msg.rationale === 'object' ? JSON.stringify(msg.rationale) : String(msg.rationale || '')
          const cardSig = msg.card ? JSON.stringify(msg.card) : ''
          const cSig = `${zh}::${memberTokenSig}::${msg.text || ''}::${msg.reply_to || ''}::${evSig}::${ratSig}::${cardSig}`
          if (entry.contentSig !== cSig) {
            entry.contentSig = cSig
            entry.mainBox.innerHTML = buildRegularBubbleHtml(msg, members, msgById, zh)
            didMutate = true
          }
        }

        // Update delivery receipts (check msg.id and decision_id)
        const rawReceipts = []
        if (state.receipts && Array.isArray(state.receipts[msg.id])) {
          rawReceipts.push(...state.receipts[msg.id])
        }
        if (msg.type === 'decision' && msg.decision_id && state.receipts && Array.isArray(state.receipts[msg.decision_id])) {
          rawReceipts.push(...state.receipts[msg.decision_id])
        }
        const rSig = rawReceipts.length
          ? `${zh}::` + rawReceipts.map((r) => `${r.id}:${r.status}:${r.detail}`).join('|')
          : ''
        if (entry.receiptsSig !== rSig) {
          entry.receiptsSig = rSig
          if (rawReceipts.length) {
            entry.receiptsBox.hidden = false
            entry.receiptsBox.innerHTML = buildReceiptsHtml(rawReceipts, zh)
          } else {
            entry.receiptsBox.hidden = true
            entry.receiptsBox.innerHTML = ''
          }
          didMutate = true
        }

        // Ensure DOM order matches allMessages if an out-of-band insertion ever occurred
        if (elMsgList.children[i] !== entry.el) {
          elMsgList.insertBefore(entry.el, elMsgList.children[i] || null)
          didMutate = true
        }
      }

      syncLoadMoreButton()
      return didMutate
    }

    function syncPresenceBar() {
      if (!hasActiveGroup() || state.disbanded) {
        elPresence.hidden = true
        presenceSig = ''
        return
      }
      const zh = isZhLang()
      const members = Array.isArray(state.members) ? state.members : []
      const workingList = []
      const waitingList = []

      for (let i = 0; i < members.length; i++) {
        const m = members[i]
        if (!m || m.role === 'boss') continue
        const p = state.presence && state.presence[m.id]
        if (!p || p.state === 'done' || p.state === 'idle') continue
        if (p.state === 'blocked' || p.state === 'waiting') {
          waitingList.push(m)
        } else if (p.state === 'working') {
          workingList.push(m)
        }
      }

      const totalActive = workingList.length + waitingList.length
      if (totalActive === 0) {
        elPresence.hidden = true
        presenceSig = 'none'
        return
      }

      let html = ''
      if (totalActive <= 2) {
        const parts = [
          ...workingList.map((m) => `<span class="p-item"><span class="status-dot is-working"></span><strong>${esc(m.name)}</strong><span>${zh ? '工作中' : 'working'}</span></span>`),
          ...waitingList.map((m) => `<span class="p-item"><span class="status-dot is-waiting"></span><strong>${esc(m.name)}</strong><span>${zh ? '等待确认' : 'waiting'}</span></span>`),
        ]
        html = parts.join('')
      } else {
        // Compact single-line summary when many members are active (clicking opens Member Drawer)
        const segments = []
        if (workingList.length) {
          segments.push(`<span class="p-item"><span class="status-dot is-working"></span><strong>${workingList.length}</strong><span>${zh ? '人工作中' : 'working'}</span></span>`)
        }
        if (waitingList.length) {
          segments.push(`<span class="p-item"><span class="status-dot is-waiting"></span><strong>${waitingList.length}</strong><span>${zh ? '人等待确认' : 'waiting'}</span></span>`)
        }
        html = segments.join('')
      }

      elPresence.hidden = false
      setBtnA11y(elPresence, zh ? '查看成员运行状态' : 'View member live status')
      if (presenceSig !== html) {
        presenceSig = html
        elPresence.innerHTML = html
      }
    }

    function formatMemberStatus(m, p, disbanded, zh) {
      if (disbanded) {
        return { dotCls: 'status-dot is-done', text: zh ? '已结束' : 'closed' }
      }
      if (p && p.state) {
        if (p.state === 'working') return { dotCls: 'status-dot is-working', text: zh ? '工作中' : 'working' }
        if (p.state === 'blocked') return { dotCls: 'status-dot is-waiting', text: zh ? '受阻等待' : 'blocked' }
        if (p.state === 'waiting') return { dotCls: 'status-dot is-waiting', text: zh ? '等待确认' : 'waiting' }
        if (p.state === 'done') return { dotCls: 'status-dot is-done', text: m.status || (zh ? '已完成' : 'done') }
        if (p.state === 'idle') return { dotCls: 'status-dot is-done', text: m.status || (zh ? '就绪' : 'idle') }
      }
      if (m.status) {
        const isWork = /工作中|working|running/i.test(m.status)
        const isWait = /等待|受阻|block|wait/i.test(m.status)
        return {
          dotCls: isWork ? 'status-dot is-working' : isWait ? 'status-dot is-waiting' : 'status-dot is-done',
          text: m.status,
        }
      }
      return { dotCls: 'status-dot is-done', text: '' }
    }

    function syncDrawer() {
      const zh = isZhLang()
      if (!hasActiveGroup()) {
        elDrawerTitle.textContent = zh ? '团队成员' : 'Members'
        elDrawerEmpty.hidden = false
        elDrawerEmpty.textContent = editorPointerState === 'invalid'
          ? (zh ? '关联的项目群已失效' : 'Group is no longer active')
          : (zh ? '暂无活跃群聊成员' : 'No active group members')
        elDrawerMembers.hidden = true
        elDrawerMeta.hidden = true
        return
      }

      const members = Array.isArray(state.members) ? state.members : []
      const disbanded = Boolean(state.disbanded)
      elDrawerTitle.textContent = zh ? `团队成员 · ${members.length}` : `Members · ${members.length}`
      elDrawerEmpty.hidden = members.length > 0
      elDrawerMembers.hidden = members.length === 0

      const activeIds = new Set(members.map((m) => m.id))
      for (const [mId, entry] of memberNodes.entries()) {
        if (!activeIds.has(mId)) {
          entry.el.remove()
          memberNodes.delete(mId)
        }
      }

      for (let i = 0; i < members.length; i++) {
        const m = members[i]
        const rm = ROLE_META[m.role] || ROLE_META.worker
        const roleLabel = zh ? rm.zh : rm.en
        const p = state.presence && state.presence[m.id]
        const st = formatMemberStatus(m, p, disbanded, zh)
        const avatarSrc = m.avatarDataUri || ''
        const initial = (m.name || '?').slice(0, 1)
        const isBoss = m.role === 'boss'
        const hasTerminal = Boolean((m.terminal_id && String(m.terminal_id).trim()) || (p && p.terminalId))

        const shortWorktree = m.worktree ? String(m.worktree).split(/[\\/]/).pop() : ''
        const compactMeta = [m.model, m.effort, shortWorktree].filter(Boolean).join(' · ') || m.agent || (isBoss ? (zh ? '当前用户' : 'Human') : '')
        const fullMetaTip = [
          m.agent ? `agent: ${m.agent}` : '',
          m.model ? `model: ${m.model}` : '',
          m.effort ? `effort: ${m.effort}` : '',
          m.worktree ? `worktree: ${m.worktree}` : '',
          m.dispatch_id ? `dispatch: ${m.dispatch_id}` : '',
        ].filter(Boolean).join('\n')

        let entry = memberNodes.get(m.id)
        if (!entry) {
          const row = document.createElement('div')
          row.className = 'member-row'
          row.setAttribute('data-member-row', m.id)
          row.innerHTML = `
            <div class="mr-top">
              <div class="mr-who">
                <div class="mr-av"></div>
                <div class="mr-id-col">
                  <span class="mr-name"></span>
                  <span class="role-tag"></span>
                </div>
              </div>
              <span class="mr-status"><span class="status-dot"></span><span class="mr-status-txt"></span></span>
            </div>
            <div class="mr-bottom">
              <div class="mr-meta"></div>
              <div class="mr-acts"></div>
            </div>
          `
          entry = {
            el: row,
            avBox: row.querySelector('.mr-av'),
            nameEl: row.querySelector('.mr-name'),
            roleEl: row.querySelector('.role-tag'),
            statusWrap: row.querySelector('.mr-status'),
            statusDot: row.querySelector('.status-dot'),
            statusTxt: row.querySelector('.mr-status-txt'),
            metaEl: row.querySelector('.mr-meta'),
            actsEl: row.querySelector('.mr-acts'),
            avatarSrc: null,
            avatarInitial: null,
            actsBuiltForRole: null,
            sig: '',
          }
          memberNodes.set(m.id, entry)
          elDrawerMembers.appendChild(row)
        }

        // Preserve avatar <img> element unless URI actually changed
        if (avatarSrc) {
          if (entry.avatarSrc !== avatarSrc) {
            entry.avatarSrc = avatarSrc
            entry.avatarInitial = null
            let img = entry.avBox.querySelector('img')
            if (!img) {
              entry.avBox.innerHTML = '<img alt="">'
              img = entry.avBox.querySelector('img')
            }
            img.src = avatarSrc
          }
        } else if (entry.avatarSrc !== '' || entry.avatarInitial !== initial) {
          entry.avatarSrc = ''
          entry.avatarInitial = initial
          entry.avBox.innerHTML = `<span>${esc(initial)}</span>`
        }

        if (entry.actsBuiltForRole !== m.role) {
          entry.actsBuiltForRole = m.role
          if (isBoss) {
            entry.actsEl.innerHTML = ''
          } else {
            entry.actsEl.innerHTML = `
              <button class="mr-act-btn" type="button" data-act-mention-id="${esc(m.id)}">${ICONS.atSignSm}</button>
              <button class="mr-act-btn" type="button" data-act-focus-id="${esc(m.id)}">${ICONS.terminal}</button>
            `
          }
        }

        const rowSig = `${zh}::${disbanded}::${m.name}::${rm.css}::${roleLabel}::${st.dotCls}::${st.text}::${compactMeta}::${fullMetaTip}::${hasTerminal}`
        if (entry.sig !== rowSig) {
          entry.sig = rowSig
          const hideDupDrawerRole = m.name && m.name.trim().toLowerCase() === roleLabel.trim().toLowerCase()
          entry.nameEl.textContent = m.name
          entry.nameEl.title = m.name
          entry.roleEl.hidden = Boolean(hideDupDrawerRole)
          entry.roleEl.className = `role-tag ${rm.css}`
          entry.roleEl.textContent = roleLabel

          entry.statusWrap.hidden = !st.text && isBoss
          entry.statusDot.className = st.dotCls
          entry.statusTxt.textContent = st.text

          entry.metaEl.textContent = compactMeta
          entry.metaEl.title = fullMetaTip || compactMeta

          if (!isBoss) {
            const btnM = entry.actsEl.querySelector('[data-act-mention-id]')
            const btnT = entry.actsEl.querySelector('[data-act-focus-id]')
            if (btnM) {
              btnM.disabled = disbanded
              setBtnA11y(btnM, zh ? `在输入框 @${m.name}` : `Mention @${m.name}`)
            }
            if (btnT) {
              btnT.disabled = !hasTerminal
              setBtnA11y(
                btnT,
                hasTerminal
                  ? (zh ? `定位 ${m.name} 的终端` : `Focus ${m.name}'s terminal`)
                  : (zh ? `${m.name} 未关联活跃终端` : `No active terminal linked for ${m.name}`)
              )
            }
          }
        }

        if (elDrawerMembers.children[i] !== entry.el) {
          elDrawerMembers.insertBefore(entry.el, elDrawerMembers.children[i] || null)
        }
      }

      const wts = Array.isArray(state.worktrees) && state.worktrees.length ? state.worktrees.join(', ') : 'main'
      const dispCnt = Array.isArray(state.dispatches) ? state.dispatches.length : 0
      const metaSig = `${zh}::${state.group_id}::${wts}::${dispCnt}`
      elDrawerMeta.hidden = false
      if (drawerMetaSig !== metaSig) {
        drawerMetaSig = metaSig
        elDrawerMeta.innerHTML = `
          <div class="drawer-meta-h">${zh ? '会话元信息' : 'Session Info'}</div>
          <div class="drawer-meta-line" title="Group ID: ${esc(state.group_id)}">ID: ${esc(state.group_id)}</div>
          <div class="drawer-meta-line" title="Worktrees: ${esc(wts)}">${zh ? '工作树' : 'Worktrees'}: ${esc(wts)}</div>
          <div class="drawer-meta-line">${zh ? '子派发' : 'Dispatches'}: ${dispCnt}</div>
        `
      }
    }

    // =========================================================================
    // Main State Reconciliation Entry
    // =========================================================================
    function applyState(nextSnap) {
      // Guard against stale viewRevision overwriting newer state within the same group
      const incomingKey = computeGroupKey(nextSnap)
      if (incomingKey && incomingKey === currentGroupKey && state) {
        const curRev = getSnapshotRevision(state)
        const nextRev = getSnapshotRevision(nextSnap)
        if (
          typeof nextSnap.viewRevision === 'number' &&
          typeof state.viewRevision === 'number' &&
          nextRev < curRev
        ) {
          return
        }
      }

      let missingAvatars = false
      if (incomingKey) {
        missingAvatars = hydrateMemberAvatars(nextSnap, incomingKey)
      }

      const isGroupChange = incomingKey !== currentGroupKey
      if (isGroupChange) {
        switchGroupContext(incomingKey, nextSnap)
      }

      if (incomingKey) {
        mergePaginatedHistory(nextSnap)
      }

      state = nextSnap
      workspaceLoadError = null
      syncDocLang()
      syncHeader()
      syncPinned()
      syncControlLabels()

      const scrollIntent = isGroupChange ? null : captureScrollIntent()
      const didMutate = syncStream()

      if (isGroupChange) {
        const restoredVs = surface === 'editor' && incomingKey ? restoreEditorViewStateIfAvailable(incomingKey) : null
        const cached = incomingKey ? perGroupCache.get(incomingKey) : null
        if (cached && !cached.followBottom && cached.anchor && msgNodes.has(cached.anchor.anchorId)) {
          applyScrollIntent({ kind: 'anchor', ...cached.anchor }, true)
        } else if (restoredVs && restoredVs.followBottom === false && restoredVs.anchorId && msgNodes.has(restoredVs.anchorId)) {
          applyScrollIntent({ kind: 'anchor', anchorId: restoredVs.anchorId, relTop: restoredVs.anchorOffset || 0, mode: 'rect' }, true)
        } else {
          elStream.scrollTop = elStream.scrollHeight
          followBottom = true
          syncJumpPill()
        }
      } else {
        applyScrollIntent(scrollIntent, didMutate)
      }

      syncPresenceBar()
      syncDrawer()
      syncComposerControls()
      persistEditorViewState()

      // If a newly joined member has an avatar path not yet in our cache, fetch avatars once
      if (missingAvatars && incomingKey && !avatarRefetchAttempted.has(`${incomingKey}::${(state.members || []).length}`)) {
        avatarRefetchAttempted.add(`${incomingKey}::${(state.members || []).length}`)
        queueStateFetch(true)
      }

      // Check honest read cursor AFTER render settles
      maybeMarkRead(false)
    }

    // =========================================================================
    // Mention Autocomplete & Disambiguation
    // =========================================================================
    function hasDuplicateMemberName(member) {
      if (!state || !Array.isArray(state.members) || !member || !member.name) return false
      let count = 0
      for (let i = 0; i < state.members.length; i++) {
        if (state.members[i] && state.members[i].name === member.name) {
          count++
          if (count > 1) return true
        }
      }
      return false
    }

    function insertMentionMember(member) {
      if (!member || member.role === 'boss' || elInput.disabled) return
      const token = hasDuplicateMemberName(member) ? `@{${member.id}}` : `@${member.name || member.id}`
      const selStart = typeof elInput.selectionStart === 'number' ? elInput.selectionStart : elInput.value.length
      const selEnd = typeof elInput.selectionEnd === 'number' ? elInput.selectionEnd : selStart

      if (mentionState.active && mentionState.start >= 0 && mentionState.start <= selStart) {
        const replacement = `${token} `
        if (typeof elInput.setRangeText === 'function') {
          elInput.setRangeText(replacement, mentionState.start, selEnd, 'end')
        } else {
          elInput.value = elInput.value.slice(0, mentionState.start) + replacement + elInput.value.slice(selEnd)
        }
      } else {
        const before = elInput.value.slice(0, selStart)
        const needLeadSpace = before.length > 0 && !/[\s\n]$/.test(before)
        const replacement = `${needLeadSpace ? ' ' : ''}${token} `
        if (typeof elInput.setRangeText === 'function') {
          elInput.setRangeText(replacement, selStart, selEnd, 'end')
        } else {
          elInput.value = before + replacement + elInput.value.slice(selEnd)
        }
      }

      draftVersion++
      hideMentionPopup()
      autoResizeInput()
      syncComposerControls()
      elInput.focus()
    }

    function hideMentionPopup() {
      if (!mentionState.active && elPopup.hidden) return
      mentionState = { active: false, start: -1, query: '', matches: [], index: 0 }
      elPopup.hidden = true
      elPopup.innerHTML = ''
      elInput.setAttribute('aria-expanded', 'false')
      elInput.removeAttribute('aria-activedescendant')
      syncJumpPill()
    }

    function renderMentionPopup() {
      if (!mentionState.active || !mentionState.matches.length) {
        hideMentionPopup()
        return
      }
      const zh = isZhLang()
      elPopup.hidden = false
      elInput.setAttribute('aria-expanded', 'true')
      const activeOptId = `mention-opt-${mentionState.index}`
      elInput.setAttribute('aria-activedescendant', activeOptId)

      elPopup.innerHTML = mentionState.matches
        .map((m, idx) => {
          const rm = ROLE_META[m.role] || ROLE_META.worker
          const roleLbl = zh ? rm.zh : rm.en
          const dup = hasDuplicateMemberName(m)
          const spec = [dup ? `#${m.id}` : '', m.model, m.worktree ? String(m.worktree).split(/[\\/]/).pop() : '']
            .filter(Boolean)
            .join(' · ')
          const avInner = m.avatarDataUri
            ? `<img src="${m.avatarDataUri}" alt="">`
            : esc((m.name || '?').slice(0, 1))
          const optId = `mention-opt-${idx}`
          const selected = idx === mentionState.index
          return `<button class="mention-item${selected ? ' is-selected' : ''}" id="${optId}" role="option" aria-selected="${selected ? 'true' : 'false'}" data-mention-idx="${idx}" type="button">
            <span class="mention-item-l">
              <span class="mention-av">${avInner}</span>
              <span class="mention-name">@${esc(m.name)}</span>
              <span class="role-tag ${rm.css}">${esc(roleLbl)}</span>
            </span>
            <span class="mention-item-meta">${esc(spec)}</span>
          </button>`
        })
        .join('')

      const selEl = document.getElementById(activeOptId)
      if (selEl && typeof selEl.scrollIntoView === 'function') {
        selEl.scrollIntoView({ block: 'nearest' })
      }
      syncJumpPill()
    }

    function updateMentionFromCursor() {
      if (isComposing || !hasActiveGroup() || state.disbanded || !Array.isArray(state.members)) {
        return hideMentionPopup()
      }
      const pos = typeof elInput.selectionStart === 'number' ? elInput.selectionStart : elInput.value.length
      const textBefore = elInput.value.slice(0, pos)
      const atIdx = textBefore.lastIndexOf('@')
      if (atIdx === -1) return hideMentionPopup()

      // Reject ASCII word/email char immediately before @
      if (atIdx > 0 && ASCII_EMAIL_LEFT_RE.test(textBefore[atIdx - 1])) {
        return hideMentionPopup()
      }
      const rawQuery = textBefore.slice(atIdx + 1)
      if (/[\s\n@]/.test(rawQuery)) return hideMentionPopup()

      const query = rawQuery.toLowerCase()
      const matches = state.members.filter(
        (m) =>
          m &&
          m.role !== 'boss' &&
          (!query ||
            String(m.name || '').toLowerCase().includes(query) ||
            String(m.id || '').toLowerCase().includes(query) ||
            String(m.role || '').toLowerCase().includes(query))
      )
      if (!matches.length) return hideMentionPopup()

      const prevIdx = mentionState.active ? Math.min(mentionState.index, matches.length - 1) : 0
      mentionState = { active: true, start: atIdx, query, matches, index: prevIdx }
      renderMentionPopup()
    }

    // =========================================================================
    // Send Message (IME-Safe, Double-Send Guarded, Draft-Version Checked)
    // =========================================================================
    async function sendCurrentMessage() {
      if (sendPending || isComposing) return
      if (!hasActiveGroup() || !currentGroupKey || state.disbanded) return
      const rawVal = elInput.value
      const text = rawVal.trim()
      if (!text) return

      const sentGroupKey = currentGroupKey
      const sentEpoch = groupEpoch
      const sentDraftVer = draftVersion
      if (pendingClientMsgVersion !== sentDraftVer || !pendingClientMsgId) {
        pendingClientMsgId = `cmsg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        pendingClientMsgVersion = sentDraftVer
      }
      const clientMessageId = pendingClientMsgId

      sendPending = true
      trustedInteracted = true
      syncComposerControls()

      try {
        const res = await pluginRequest('group.sendMessage', {
          text,
          clientMessageId,
          expectedGroupKey: sentGroupKey,
          groupDir: surface === 'editor' ? explicitGroupDir || undefined : undefined,
        })

        // Clear draft ONLY if still in same group and user hasn't typed new text while waiting
        if (currentGroupKey === sentGroupKey && groupEpoch === sentEpoch) {
          if (draftVersion === sentDraftVer) {
            elInput.value = ''
            draftVersion++
            pendingClientMsgId = null
            pendingClientMsgVersion = -1
            hideMentionPopup()
            runWithScrollPreserved(() => autoResizeInput())
          }
          followBottom = true
          if (res && res.state) {
            applyState(res.state)
          } else {
            queueStateFetch(false)
          }
        } else if (perGroupCache.has(sentGroupKey)) {
          const saved = perGroupCache.get(sentGroupKey)
          if (saved && saved.draftVersion === sentDraftVer) {
            saved.draft = ''
            saved.draftVersion++
          }
        }
      } catch (err) {
        const zh = isZhLang()
        showToast(
          (err && err.message) || (zh ? '消息发送失败，草稿已保留' : 'Failed to send message; draft preserved'),
          'error'
        )
        if (currentGroupKey === sentGroupKey) {
          queueStateFetch(false)
        }
      } finally {
        sendPending = false
        syncComposerControls()
      }
    }

    // =========================================================================
    // Decision Resolution (Lock Card, Spinner, Error Recovery & Re-Enable)
    // =========================================================================
    async function submitDecisionChoice(decisionId, choice) {
      if (!decisionId || !choice || !hasActiveGroup() || !currentGroupKey || state.disbanded) return
      const reqGroupKey = currentGroupKey
      const reqEpoch = groupEpoch
      const pendingKey = `${reqGroupKey}::${decisionId}`
      if (pendingDecisions.has(pendingKey)) return

      trustedInteracted = true
      pendingDecisions.set(pendingKey, choice)
      decisionErrors.delete(pendingKey)
      runWithScrollPreserved(() => syncStream())

      try {
        const res = await pluginRequest('group.resolveDecision', {
          decisionId,
          choice,
          expectedGroupKey: reqGroupKey,
          groupDir: surface === 'editor' ? explicitGroupDir || undefined : undefined,
        })
        pendingDecisions.delete(pendingKey)

        if (currentGroupKey === reqGroupKey && groupEpoch === reqEpoch) {
          const zh = isZhLang()
          if (res && res.state) {
            applyState(res.state)
            const actualDec = (res.state.decisions || []).find((d) => d.decision_id === decisionId)
            const winningChoice = (actualDec && actualDec.choice) || choice
            const gateStatus = resolveEffectiveGateSyncStatus(actualDec, res)
            if (gateStatus === 'failed') {
              showToast(
                zh ? `已记录「${winningChoice}」，但 Gate 同步失败` : `Recorded "${winningChoice}", but gate sync failed`,
                'error'
              )
            } else if (gateStatus === 'unknown') {
              showToast(
                zh ? `已记录「${winningChoice}」，Gate 同步状态待确认` : `Recorded "${winningChoice}"; gate sync status unconfirmed`,
                'error'
              )
            } else {
              showToast(zh ? `已确认：${winningChoice}` : `Resolved: ${winningChoice}`)
            }
          } else {
            await fetchStateNow(false)
            showToast(zh ? `已确认：${choice}` : `Resolved: ${choice}`)
          }
        }
      } catch (err) {
        pendingDecisions.delete(pendingKey)
        const zh = isZhLang()
        const errMsg = (err && err.message) || (zh ? '提交失败，请重试' : 'Submission failed; please retry')
        if (currentGroupKey === reqGroupKey && groupEpoch === reqEpoch) {
          decisionErrors.set(pendingKey, errMsg)
          showToast(errMsg, 'error')
          await fetchStateNow(false)
          runWithScrollPreserved(() => syncStream())
        }
      }
    }

    // =========================================================================
    // Gesture-Safe Export Pre-Fetch & Synchronous files.saveAs
    // =========================================================================
    function getExportCacheKey(gk, rev, format) {
      return `${gk}::${rev}::${format}`
    }

    function getCachedExportForCurrent(format) {
      if (!hasActiveGroup() || !currentGroupKey || !state) return null
      const rev = getSnapshotRevision(state)
      const exact = exportCache.get(getExportCacheKey(currentGroupKey, rev, format))
      if (exact) return exact
      // Also check if an entry for the exact same last_seq exists (presence-only rev bump doesn't change archive!)
      const seqKey = `seq:${state.last_seq || 0}`
      return exportCache.get(getExportCacheKey(currentGroupKey, seqKey, format)) || null
    }

    function fetchExportArchive(format) {
      if (!hasActiveGroup() || !currentGroupKey || !state || !orca || !orca.plugin) {
        return Promise.reject(new Error('No active group'))
      }
      const reqGroupKey = currentGroupKey
      const rev = getSnapshotRevision(state)
      const seqTag = `seq:${state.last_seq || 0}`
      const exactKey = getExportCacheKey(reqGroupKey, rev, format)

      if (exportCache.has(exactKey)) {
        return Promise.resolve(exportCache.get(exactKey))
      }
      if (exportInFlight.has(exactKey)) {
        return exportInFlight.get(exactKey)
      }

      const reqGroupDir = surface === 'editor' ? explicitGroupDir || undefined : undefined
      const MAX_EXPORT_RETRIES = 2

      function isExportSnapshotConflict(err) {
        if (!err) return false
        if (err.__exportSnapshotMismatch === true) return true
        const code = String(err.code || '').toLowerCase()
        const msg = String(err.message || err || '')
        if (/group identity changed/i.test(msg)) return false
        if (code === 'conflict') return true
        return /conflict|export\s*revision|snapshot.*changed|snapshot.*evicted|mismatch/i.test(msg)
      }

      const task = (async () => {
        let lastErr = null
        for (let attempt = 0; attempt <= MAX_EXPORT_RETRIES; attempt++) {
          try {
            const firstRes = await pluginRequest('group.export', {
              format,
              chunkIndex: 0,
              expectedGroupKey: reqGroupKey,
              groupDir: reqGroupDir,
            })

            const exportRev = firstRes && firstRes.exportRevision !== undefined ? firstRes.exportRevision : undefined
            let content = String((firstRes && firstRes.content) || '')
            const totalChunks = firstRes && Number.isInteger(firstRes.totalChunks) ? firstRes.totalChunks : 1

            if (totalChunks > 1) {
              const parts = new Array(totalChunks)
              const firstIdx = firstRes && Number.isInteger(firstRes.chunkIndex) && firstRes.chunkIndex >= 0
                ? firstRes.chunkIndex
                : 0
              if (firstIdx !== 0) {
                const idxErr = new Error('Unexpected initial export chunk index')
                idxErr.__exportSnapshotMismatch = true
                throw idxErr
              }
              parts[0] = content

              const zh = isZhLang()
              const fmtName = format === 'html' ? 'HTML' : 'Markdown'
              for (let idx = 1; idx < totalChunks; idx++) {
                if (exportPreparingFormat === format && currentGroupKey === reqGroupKey && !elExportBanner.hidden) {
                  elExportBannerTxt.textContent = zh
                    ? `正在生成 ${fmtName} 归档 (${idx + 1}/${totalChunks})…`
                    : `Generating ${fmtName} archive (${idx + 1}/${totalChunks})…`
                }
                const chunkPayload = {
                  format,
                  chunkIndex: idx,
                  expectedGroupKey: reqGroupKey,
                  groupDir: reqGroupDir,
                }
                if (exportRev !== undefined) {
                  chunkPayload.expectedExportRevision = exportRev
                }
                const chunkRes = await pluginRequest('group.export', chunkPayload)
                if (!chunkRes || chunkRes.ok === false) {
                  const badChunkErr = new Error((chunkRes && chunkRes.error) || 'Failed to read export chunk')
                  badChunkErr.code = chunkRes && chunkRes.code
                  throw badChunkErr
                }
                if (exportRev !== undefined && chunkRes.exportRevision !== exportRev) {
                  const revErr = new Error('Export snapshot revision changed during chunked transfer')
                  revErr.__exportSnapshotMismatch = true
                  throw revErr
                }
                if (Number.isInteger(chunkRes.totalChunks) && chunkRes.totalChunks !== totalChunks) {
                  const cntErr = new Error('Export chunk count changed during chunked transfer')
                  cntErr.__exportSnapshotMismatch = true
                  throw cntErr
                }
                parts[idx] = String(chunkRes.content || '')
              }
              content = parts.join('')
            }

            const entry = {
              groupKey: reqGroupKey,
              rev,
              exportRevision: exportRev,
              format,
              suggestedName: (firstRes && firstRes.suggestedName) || `project-group.${format === 'html' ? 'html' : 'md'}`,
              mimeType: (firstRes && firstRes.mimeType) || (format === 'html' ? 'text/html' : 'text/markdown'),
              content,
              sizeBytes: typeof TextEncoder === 'function' ? new TextEncoder().encode(content).length : content.length,
              generatedAt: Date.now(),
            }
            exportCache.set(exactKey, entry)
            exportCache.set(getExportCacheKey(reqGroupKey, seqTag, format), entry)
            if (exportRev !== undefined) {
              exportCache.set(getExportCacheKey(reqGroupKey, exportRev, format), entry)
            }
            return entry
          } catch (err) {
            lastErr = err
            if (attempt < MAX_EXPORT_RETRIES && isExportSnapshotConflict(err)) {
              continue
            }
            throw err
          }
        }
        throw lastErr || new Error('Export failed')
      })().finally(() => {
        exportInFlight.delete(exactKey)
      })

      exportInFlight.set(exactKey, task)
      return task
    }

    function prefetchExportsForCurrentGroup(formats) {
      if (!hasActiveGroup() || !currentGroupKey) return
      for (let i = 0; i < formats.length; i++) {
        const fmt = formats[i]
        if (!getCachedExportForCurrent(fmt)) {
          fetchExportArchive(fmt).catch(() => {
            // Silent warm-up; errors reported only if user explicitly requests export
          })
        }
      }
    }

    function dismissExportBanner() {
      readyExportEntry = null
      exportPreparingFormat = null
      elExportBanner.hidden = true
    }

    function showExportBannerReady(entry) {
      const zh = isZhLang()
      readyExportEntry = entry
      exportPreparingFormat = null
      const canSave = Boolean(orca && orca.files && typeof orca.files.saveAs === 'function')
      elExportBanner.hidden = false
      if (canSave) {
        const fmtName = entry.format === 'html' ? 'HTML' : 'Markdown'
        elExportBannerTxt.textContent = zh
          ? `${fmtName} 归档已就绪 (${formatBytes(entry.sizeBytes)})`
          : `${fmtName} archive ready (${formatBytes(entry.sizeBytes)})`
        elBtnExportSaveNow.hidden = false
        elBtnExportSaveNow.disabled = false
        elBtnExportSaveNow.textContent = zh ? `保存 ${fmtName}…` : `Save ${fmtName}…`
        if (modalOpen && entry.format === 'html') {
          elBtnModalExport.textContent = zh ? '保存 HTML…' : 'Save HTML…'
        }
      } else {
        const cliDir = (state && state.group_dir) || '<group_dir>'
        elExportBannerTxt.textContent = zh
          ? `当前环境不支持文件弹窗，可在终端使用 group_chat.py --dir ${cliDir} 导出`
          : `File dialog requires Orca desktop; export via CLI with --dir ${cliDir}`
        elBtnExportSaveNow.hidden = true
      }
    }

    function invokeSaveAsSync(entry) {
      // MUST run synchronously inside a user click/key gesture before any await!
      const zh = isZhLang()
      if (!orca || !orca.files || typeof orca.files.saveAs !== 'function') {
        showExportBannerReady(entry)
        return
      }
      let savePromise
      try {
        savePromise = orca.files.saveAs({
          suggestedName: entry.suggestedName,
          mimeType: entry.mimeType,
          data: entry.content,
        })
      } catch (err) {
        showExportBannerReady(entry)
        showToast((err && err.message) || (zh ? '请点击「保存」按钮完成导出' : 'Click Save to complete export'), 'error')
        return
      }

      Promise.resolve(savePromise)
        .then((saved) => {
          if (saved && saved.status === 'saved') {
            dismissExportBanner()
            showToast(zh ? `已保存 ${entry.suggestedName}` : `Saved ${entry.suggestedName}`)
          }
          // status === 'cancelled' -> user closed dialog; no error toast
        })
        .catch(() => {
          // Keep cached archive and offer 1-click fresh-gesture button
          showExportBannerReady(entry)
          showToast(zh ? '归档已准备就绪，请再点一次「保存」完成下载' : 'Archive ready — click Save once more', 'error')
        })
    }

    function handleUserExportClick(format) {
      if (!hasActiveGroup() || !currentGroupKey) return
      closeMoreMenu()

      // 1. Synchronous cache hit -> call orca.files.saveAs directly inside user click gesture!
      const cached = getCachedExportForCurrent(format)
      if (cached) {
        invokeSaveAsSync(cached)
        return
      }

      // 2. Cache miss -> prepare archive asynchronously, then present crisp 1-click Save button
      const zh = isZhLang()
      const reqGroupKey = currentGroupKey
      const fmtName = format === 'html' ? 'HTML' : 'Markdown'
      exportPreparingFormat = format
      readyExportEntry = null
      elExportBanner.hidden = false
      elExportBannerTxt.textContent = zh ? `正在生成 ${fmtName} 归档…` : `Generating ${fmtName} archive…`
      elBtnExportSaveNow.hidden = false
      elBtnExportSaveNow.disabled = true
      elBtnExportSaveNow.textContent = zh ? '生成中…' : 'Preparing…'

      fetchExportArchive(format)
        .then((entry) => {
          if (currentGroupKey !== reqGroupKey) return
          showExportBannerReady(entry)
        })
        .catch((err) => {
          if (currentGroupKey !== reqGroupKey) return
          dismissExportBanner()
          showToast((err && err.message) || (zh ? '导出归档生成失败' : 'Failed to generate export archive'), 'error')
        })
    }

    // =========================================================================
    // Overflow Menu & Disband Modal (Safe Defaults & Focus Trap)
    // =========================================================================
    function openMoreMenu() {
      if (!hasActiveGroup()) return
      hideMentionPopup()
      moreMenuOpen = true
      elMoreMenu.hidden = false
      elBtnMore.classList.add('active')
      elBtnMore.setAttribute('aria-expanded', 'true')
      // Warm export cache immediately so menu item click hits synchronous saveAs!
      prefetchExportsForCurrentGroup(['html', 'markdown'])
    }

    function closeMoreMenu(restoreFocus) {
      if (!moreMenuOpen && elMoreMenu.hidden) return
      moreMenuOpen = false
      elMoreMenu.hidden = true
      elBtnMore.classList.remove('active')
      elBtnMore.setAttribute('aria-expanded', 'false')
      if (restoreFocus) elBtnMore.focus()
    }

    function openDisbandModal() {
      if (!hasActiveGroup() || !state || state.disbanded) return
      closeMoreMenu(false)
      hideMentionPopup()

      const zh = isZhLang()
      modalOpen = true
      modalGroupKey = currentGroupKey
      disbandPending = false
      modalReturnFocusEl = document.activeElement

      // Safe default: ALWAYS reset checkbox to UNCHECKED on every open!
      elChkClear.checked = false
      elChkClear.disabled = false
      elDisbandErr.hidden = true
      elDisbandErr.textContent = ''
      elBtnModalCancel.disabled = false
      elBtnModalConfirm.disabled = false
      elBtnModalExport.disabled = false

      elDisbandTitle.textContent = zh ? '确认解散当前项目群？' : 'Disband this project group?'
      elDisbandDesc.textContent = zh
        ? '解散后群聊将转为只读并停止消息路由。解散前可先导出完整 HTML 记录。'
        : 'Disbanding switches this group to read-only and stops message routing. You can export an HTML archive first.'
      elDisbandGroupTag.textContent = `${state.title || 'Project Group'} (${state.group_id})`

      elDisbandPendingLabel.textContent = zh
        ? '待处理资源清单（仅展示供核对，解散不会自动强制删除工作树或中断会话）：'
        : 'Pending resources (listed for review only — disbanding does NOT auto-delete worktrees or kill sessions):'

      const wts = Array.isArray(state.worktrees) && state.worktrees.length
        ? state.worktrees.join(', ')
        : (zh ? '(无子工作树)' : '(none)')
      const disps = Array.isArray(state.dispatches) && state.dispatches.length
        ? state.dispatches.join(', ')
        : (zh ? '(无子派发记录)' : '(none)')
      elDisbandTargets.textContent = `Worktrees: ${wts}\nDispatches: ${disps}`

      elLblClearState.textContent = zh
        ? '同时清理本群的状态文件与专属头像（不可恢复）'
        : 'Also delete this group’s state files and avatars (irreversible)'

      const hasCachedHtml = Boolean(getCachedExportForCurrent('html'))
      elBtnModalExport.textContent = hasCachedHtml
        ? (zh ? '先保存 HTML' : 'Save HTML first')
        : (zh ? '先导出 HTML' : 'Export HTML first')
      elBtnModalCancel.textContent = zh ? '取消' : 'Cancel'
      elBtnModalConfirm.textContent = zh ? '确认解散' : 'Disband'

      elModal.hidden = false
      prefetchExportsForCurrentGroup(['html'])
      elBtnModalCancel.focus()
    }

    function closeDisbandModal(restoreFocus) {
      if (!modalOpen && elModal.hidden) return
      modalOpen = false
      modalGroupKey = null
      disbandPending = false
      elModal.hidden = true
      if (restoreFocus && modalReturnFocusEl && typeof modalReturnFocusEl.focus === 'function') {
        modalReturnFocusEl.focus()
      }
      modalReturnFocusEl = null
      maybeMarkRead(false)
    }

    async function confirmDisbandGroup() {
      if (!modalOpen || disbandPending || !modalGroupKey || modalGroupKey !== currentGroupKey) return
      const reqGroupKey = modalGroupKey
      const reqEpoch = groupEpoch
      const clearState = Boolean(elChkClear.checked)

      disbandPending = true
      elDisbandErr.hidden = true
      elChkClear.disabled = true
      elBtnModalCancel.disabled = true
      elBtnModalConfirm.disabled = true
      elBtnModalExport.disabled = true

      try {
        const res = await pluginRequest('group.disband', {
          clearState,
          confirmed: true,
          expectedGroupKey: reqGroupKey,
          groupDir: surface === 'editor' ? explicitGroupDir || undefined : undefined,
        })
        if (currentGroupKey === reqGroupKey && groupEpoch === reqEpoch) {
          closeDisbandModal(false)
          if (res && res.state) {
            applyState(res.state)
          } else {
            await fetchStateNow(false)
          }
          const zh = isZhLang()
          showToast(zh ? '项目群已解散' : 'Project group disbanded')
        }
      } catch (err) {
        disbandPending = false
        if (modalOpen && modalGroupKey === reqGroupKey) {
          const zh = isZhLang()
          const msg = (err && err.message) || (zh ? '解散失败，请重试' : 'Failed to disband group')
          elDisbandErr.hidden = false
          elDisbandErr.textContent = msg
          elChkClear.disabled = false
          elBtnModalCancel.disabled = false
          elBtnModalConfirm.disabled = false
          elBtnModalExport.disabled = false
          elBtnModalCancel.focus()
        }
      }
    }

    // =========================================================================
    // Search & Filter Lifecycle (Preserving Pre-Search Scroll Anchor)
    // =========================================================================
    function openSearchBar() {
      if (!hasActiveGroup()) return
      hideMentionPopup()
      closeMoreMenu(false)
      if (!filterState.open) {
        preSearchAnchor = {
          followBottom,
          anchor: computeCurrentTopAnchor(),
          scrollTop: elStream.scrollTop,
        }
        runWithScrollPreserved(() => {
          filterState.open = true
          syncControlLabels()
        })
      } else {
        syncControlLabels()
      }
      elSearchInput.focus()
      elSearchInput.select()
    }

    function closeOrClearSearch(keepOpen) {
      const hadActiveFilter = isFiltering()
      filterState.query = ''
      filterState.mode = 'all'
      elSearchInput.value = ''

      if (!keepOpen) {
        filterState.open = false
      }
      syncControlLabels()

      if (hasActiveGroup()) {
        if (!keepOpen && preSearchAnchor) {
          const saved = preSearchAnchor
          preSearchAnchor = null
          syncStream()
          if (saved.followBottom) {
            followBottom = true
            elStream.scrollTop = elStream.scrollHeight
          } else if (saved.anchor && msgNodes.has(saved.anchor.anchorId)) {
            followBottom = false
            applyScrollIntent({ kind: 'anchor', ...saved.anchor }, true)
          } else {
            elStream.scrollTop = saved.scrollTop
          }
          syncJumpPill()
          maybeMarkRead(false)
        } else if (hadActiveFilter) {
          resetFilterScroll = keepOpen
          const didMutate = syncStream()
          applyScrollIntent(keepOpen ? { kind: 'top' } : { kind: 'bottom' }, didMutate)
          maybeMarkRead(false)
        }
      }
    }

    // =========================================================================
    // Backend RPC Fetching & Live Subscriptions ('group.changed' + 'group.state')
    // =========================================================================
    function queueStateFetch(needAvatars) {
      if (surface === 'editor' && editorPointerState !== 'ready') return
      if (needAvatars) fetchNeedAvatars = true

      if (fetchInFlight) {
        fetchDirty = true
        return
      }

      const now = Date.now()
      if (!changeFirstQueuedAt) changeFirstQueuedAt = now
      const elapsed = now - changeFirstQueuedAt

      if (elapsed >= 180) {
        clearTimeout(changeDebounceTimer)
        changeDebounceTimer = null
        changeFirstQueuedAt = 0
        const incAv = fetchNeedAvatars
        fetchNeedAvatars = false
        void fetchStateNow(incAv)
        return
      }

      if (!changeDebounceTimer) {
        changeDebounceTimer = setTimeout(() => {
          changeDebounceTimer = null
          changeFirstQueuedAt = 0
          const incAv = fetchNeedAvatars
          fetchNeedAvatars = false
          void fetchStateNow(incAv)
        }, 48)
      }
    }

    async function fetchStateNow(includeAvatars, expectedPtrEpoch) {
      if (!orca || !orca.plugin || typeof orca.plugin.request !== 'function') return
      if (surface === 'editor' && editorPointerState !== 'ready') return

      const myReqSeq = ++requestSeq
      const myPtrEpoch = expectedPtrEpoch !== undefined ? expectedPtrEpoch : editorPointerEpoch
      const reqDir = surface === 'editor' ? explicitGroupDir : undefined

      fetchInFlight = true
      try {
        const snap = await pluginRequest('group.getState', {
          groupDir: reqDir || undefined,
          includeAvatars: Boolean(includeAvatars || !currentGroupKey),
        })

        // Discard out-of-order responses
        if (myReqSeq < requestSeq) return
        if (surface === 'editor' && (myPtrEpoch !== editorPointerEpoch || reqDir !== explicitGroupDir)) return

        if (surface === 'editor') {
          const invalidGroup =
            !snap ||
            !snap.group_id ||
            (expectedPointerGroupId && snap.group_id !== expectedPointerGroupId)
          if (invalidGroup) {
            const zh = isZhLang()
            editorPointerState = 'invalid'
            editorErrorReason = (snap && snap.workspaceError) ||
              (zh ? '此标签绑定的项目群不存在或已被清理。' : 'The group referenced by this tab does not exist or was cleared.')
            switchGroupContext(null, null)
            state = null
            syncDocLang()
            syncHeader()
            syncPinned()
            syncControlLabels()
            renderEmptyOrErrorState()
            syncPresenceBar()
            syncDrawer()
            return
          }
        }

        applyState(snap)
      } catch (err) {
        if (myReqSeq < requestSeq) return
        const zh = isZhLang()
        if (surface === 'editor') {
          editorPointerState = 'invalid'
          editorErrorReason = (err && err.message) || (zh ? '无法读取此标签绑定的项目群状态。' : 'Unable to load state for this tab’s group.')
          switchGroupContext(null, null)
          state = null
          syncHeader()
          syncPinned()
          syncControlLabels()
          renderEmptyOrErrorState()
          syncPresenceBar()
          syncDrawer()
        } else {
          workspaceLoadError = (err && err.message) || (zh ? '无法加载项目群状态' : 'Failed to load project group state')
          if (!state) {
            syncHeader()
            syncControlLabels()
            renderEmptyOrErrorState()
          } else {
            showToast(workspaceLoadError, 'error')
          }
        }
      } finally {
        fetchInFlight = false
        if (fetchDirty) {
          fetchDirty = false
          const incAv = fetchNeedAvatars
          fetchNeedAvatars = false
          queueStateFetch(incAv)
        }
      }
    }

    function handleEditorDocument(doc) {
      if (!doc || typeof doc !== 'object') return
      if (typeof doc.version === 'number') {
        if (doc.version < lastEditorDocVersion) return
        lastEditorDocVersion = doc.version
      }

      const rawText =
        doc.content && doc.content.kind === 'text' && typeof doc.content.text === 'string'
          ? doc.content.text
          : typeof doc.text === 'string'
            ? doc.text
            : null

      const zh = isZhLang()
      if (!rawText || !rawText.trim()) {
        editorPointerEpoch++
        explicitGroupDir = null
        expectedPointerGroupId = null
        editorPointerState = 'invalid'
        editorErrorReason = zh ? '指针文件为空或已被移除。' : 'The group pointer file is empty or was removed.'
        switchGroupContext(null, null)
        state = null
        syncHeader()
        syncPinned()
        syncControlLabels()
        renderEmptyOrErrorState()
        syncPresenceBar()
        syncDrawer()
        return
      }

      let parsed
      try {
        parsed = JSON.parse(rawText)
      } catch {
        parsed = null
      }

      const validPtr =
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.groupDir === 'string' &&
        parsed.groupDir.trim().length > 0 &&
        (parsed.schemaVersion === undefined || parsed.schemaVersion === 1)

      if (!validPtr) {
        editorPointerEpoch++
        explicitGroupDir = null
        expectedPointerGroupId = null
        editorPointerState = 'invalid'
        editorErrorReason = zh ? '指针文件格式无效，无法定位项目群。' : 'Invalid pointer document format.'
        switchGroupContext(null, null)
        state = null
        syncHeader()
        syncPinned()
        syncControlLabels()
        renderEmptyOrErrorState()
        syncPresenceBar()
        syncDrawer()
        return
      }

      const nextDir = parsed.groupDir.trim()
      const nextGid = typeof parsed.groupId === 'string' && parsed.groupId.trim() ? parsed.groupId.trim() : null
      const changedBinding = nextDir !== explicitGroupDir || nextGid !== expectedPointerGroupId || editorPointerState !== 'ready'

      explicitGroupDir = nextDir
      expectedPointerGroupId = nextGid
      editorPointerState = 'ready'
      editorErrorReason = null

      if (changedBinding) {
        const epoch = ++editorPointerEpoch
        void fetchStateNow(true, epoch)
      }
    }

    async function retryLoad() {
      trustedInteracted = true
      if (surface === 'editor') {
        if (orca && orca.document && typeof orca.document.get === 'function') {
          try {
            const doc = await orca.document.get()
            lastEditorDocVersion = -1
            handleEditorDocument(doc)
            return
          } catch {
            // Fall through if document.get rejected
          }
        }
        if (explicitGroupDir) {
          editorPointerState = 'ready'
          editorErrorReason = null
          void fetchStateNow(true, ++editorPointerEpoch)
        } else {
          renderEmptyOrErrorState()
        }
      } else {
        void fetchStateNow(true)
      }
    }

    // =========================================================================
    // Event Delegation & Strict Layered Keyboard / Pointer Handling
    // =========================================================================

    // Track genuine user interaction for honest markRead
    const markTrusted = (e) => {
      if (!e || e.isTrusted !== false) {
        trustedInteracted = true
      }
    }
    window.addEventListener('pointerdown', markTrusted, { passive: true })
    window.addEventListener('wheel', markTrusted, { passive: true })
    window.addEventListener('focus', () => {
      trustedInteracted = true
      maybeMarkRead(false)
    })
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) maybeMarkRead(false)
    })
    window.addEventListener('resize', () => {
      syncDrawerVisibility()
    })

    // Stream scroll tracking + IntersectionObserver bottom sentinel
    elStream.addEventListener('scroll', () => {
      if (!isFiltering()) {
        const atBot = getDistanceFromBottom() <= 44
        followBottom = atBot
        if (atBot) {
          maybeMarkRead(false)
        }
      }
      syncJumpPill()
      persistEditorViewState()
    }, { passive: true })

    if (typeof window.IntersectionObserver === 'function') {
      const io = new window.IntersectionObserver(
        (entries) => {
          for (let i = 0; i < entries.length; i++) {
            sentinelIntersecting = entries[i].isIntersecting
          }
          if (sentinelIntersecting) {
            maybeMarkRead(false)
          }
          syncJumpPill()
        },
        { root: elStream, threshold: 0 }
      )
      io.observe(elSentinel)
    }

    // Delegated clicks inside #stream (Decision options, @mention clicks, empty-state actions)
    elStream.addEventListener('click', (e) => {
      const target = e.target
      if (!target || typeof target.closest !== 'function') return

      const emptyBtn = target.closest('[data-empty-act]')
      if (emptyBtn) {
        const act = emptyBtn.getAttribute('data-empty-act')
        if (act === 'retry') void retryLoad()
        else if (act === 'clear-filter') closeOrClearSearch(true)
        return
      }

      const decBtn = target.closest('.decision-btn')
      if (decBtn && !decBtn.disabled) {
        const decId = decBtn.getAttribute('data-decision-id')
        const choice = decBtn.getAttribute('data-choice')
        void submitDecisionChoice(decId, choice)
        return
      }

      const mentionTrigger = target.closest('[data-member-id]')
      if (mentionTrigger && !mentionTrigger.disabled) {
        const memberId = mentionTrigger.getAttribute('data-member-id')
        if (state && Array.isArray(state.members)) {
          const member = state.members.find((m) => m.id === memberId)
          if (member && member.role !== 'boss') {
            insertMentionMember(member)
          }
        }
      }
    })

    // Track <details> open/close state inside stream without re-rendering
    elMsgList.addEventListener('toggle', (e) => {
      const det = e.target
      if (det && det.tagName === 'DETAILS') {
        const key = det.getAttribute('data-detail-key')
        if (key) {
          if (det.open) openDetailsSet.add(key)
          else openDetailsSet.delete(key)
          persistEditorViewState()
        }
      }
    }, true)

    elPinned.addEventListener('toggle', () => {
      pinnedOpen = Boolean(elPinned.open)
      persistEditorViewState()
    })

    elBtnLoadMore.addEventListener('click', () => {
      void loadEarlierMessages()
    })

    // Jump pill click -> exit filter, scroll to bottom, markRead immediately
    elBtnJump.addEventListener('click', () => {
      trustedInteracted = true
      if (filterState.open || isFiltering()) {
        filterState.open = false
        filterState.query = ''
        filterState.mode = 'all'
        elSearchInput.value = ''
        preSearchAnchor = null
        syncControlLabels()
        syncStream()
      }
      followBottom = true
      unseenMessageIds.clear()
      elStream.scrollTop = elStream.scrollHeight
      syncJumpPill()
      maybeMarkRead(true)
    })

    // Presence bar click -> open/toggle Member Drawer
    elPresence.addEventListener('click', () => {
      runWithScrollPreserved(() => {
        drawerOpen = true
        syncDrawerVisibility()
      })
      persistEditorViewState()
    })

    // Delegated clicks inside Member Drawer
    elDrawerMembers.addEventListener('click', async (e) => {
      const target = e.target
      if (!target || typeof target.closest !== 'function') return

      const mentionBtn = target.closest('[data-act-mention-id]')
      if (mentionBtn && !mentionBtn.disabled && state) {
        const mId = mentionBtn.getAttribute('data-act-mention-id')
        const member = (state.members || []).find((m) => m.id === mId)
        if (member) {
          if (isNarrowViewport()) {
            drawerOpen = false
            syncDrawerVisibility()
          }
          insertMentionMember(member)
        }
        return
      }

      const focusBtn = target.closest('[data-act-focus-id]')
      if (focusBtn && !focusBtn.disabled && hasActiveGroup()) {
        const mId = focusBtn.getAttribute('data-act-focus-id')
        const zh = isZhLang()
        try {
          const res = await pluginRequest('group.focusMember', {
            memberId: mId,
            expectedGroupKey: currentGroupKey,
            groupDir: surface === 'editor' ? explicitGroupDir || undefined : undefined,
          })
          if (!res || !res.focused) {
            showToast((res && res.reason) || (zh ? '未关联活跃终端' : 'No active linked terminal'), 'error')
          }
        } catch (err) {
          showToast((err && err.message) || (zh ? '无法定位成员终端' : 'Unable to focus terminal'), 'error')
        }
      }
    })

    // Mention popup pointer selection
    elPopup.addEventListener('mousedown', (e) => {
      const item = e.target && e.target.closest ? e.target.closest('[data-mention-idx]') : null
      if (!item) return
      e.preventDefault()
      const idx = Number(item.getAttribute('data-mention-idx'))
      const chosen = mentionState.matches[idx]
      if (chosen) insertMentionMember(chosen)
    })

    // Composer IME, input, cursor & keyboard handlers
    elInput.addEventListener('compositionstart', () => {
      isComposing = true
    })
    elInput.addEventListener('compositionend', () => {
      isComposing = false
      runWithScrollPreserved(() => autoResizeInput())
      syncComposerControls()
      updateMentionFromCursor()
    })
    elInput.addEventListener('input', () => {
      draftVersion++
      runWithScrollPreserved(() => autoResizeInput())
      syncComposerControls()
      if (!isComposing) updateMentionFromCursor()
    })
    elInput.addEventListener('click', () => {
      if (!isComposing) updateMentionFromCursor()
    })
    elInput.addEventListener('keyup', (e) => {
      if (isImeEvent(e)) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        updateMentionFromCursor()
      }
    })

    elInput.addEventListener('keydown', (e) => {
      trustedInteracted = true
      // Strictly yield to IME during composition (never send or swallow candidate Enter/Arrows/Esc)
      if (isImeEvent(e)) return

      if (mentionState.active && mentionState.matches.length) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          mentionState.index = (mentionState.index + 1) % mentionState.matches.length
          renderMentionPopup()
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          mentionState.index = (mentionState.index - 1 + mentionState.matches.length) % mentionState.matches.length
          renderMentionPopup()
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          const chosen = mentionState.matches[mentionState.index]
          if (chosen) insertMentionMember(chosen)
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          hideMentionPopup()
          return
        }
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (e.repeat) return
        void sendCurrentMessage()
      }
    })

    elBtnQuickMention.addEventListener('click', () => {
      if (elInput.disabled) return
      const pos = typeof elInput.selectionStart === 'number' ? elInput.selectionStart : elInput.value.length
      const end = typeof elInput.selectionEnd === 'number' ? elInput.selectionEnd : pos
      const before = elInput.value.slice(0, pos)
      const prefix = before.length > 0 && !/[\s\n]$/.test(before) ? ' @' : '@'
      if (typeof elInput.setRangeText === 'function') {
        elInput.setRangeText(prefix, pos, end, 'end')
      } else {
        elInput.value = before + prefix + elInput.value.slice(end)
      }
      draftVersion++
      autoResizeInput()
      elInput.focus()
      updateMentionFromCursor()
    })

    elSend.addEventListener('click', () => void sendCurrentMessage())

    // Toolbar & Menu Buttons
    elBtnSearch.addEventListener('click', () => {
      if (!hasActiveGroup()) return
      if (filterState.open) closeOrClearSearch(false)
      else openSearchBar()
    })

    elSearchInput.addEventListener('input', () => {
      filterState.query = elSearchInput.value
      elBtnSearchClear.hidden = elSearchInput.value.length === 0
      resetFilterScroll = true
      if (hasActiveGroup()) {
        const didMutate = syncStream()
        applyScrollIntent({ kind: 'top' }, didMutate)
      }
    })

    elBtnSearchClear.addEventListener('click', () => {
      elSearchInput.value = ''
      filterState.query = ''
      elBtnSearchClear.hidden = true
      resetFilterScroll = true
      if (hasActiveGroup()) {
        const didMutate = syncStream()
        applyScrollIntent({ kind: 'top' }, didMutate)
      }
      elSearchInput.focus()
    })

    elSearchChips.addEventListener('click', (e) => {
      const chip = e.target && e.target.closest ? e.target.closest('[data-filter-mode]') : null
      if (!chip) return
      const nextMode = chip.getAttribute('data-filter-mode') || 'all'
      if (filterState.mode === nextMode) return
      filterState.mode = nextMode
      syncControlLabels()
      resetFilterScroll = true
      if (hasActiveGroup()) {
        const didMutate = syncStream()
        applyScrollIntent({ kind: 'top' }, didMutate)
      }
    })

    elBtnSearchClose.addEventListener('click', () => closeOrClearSearch(false))

    function toggleDrawer() {
      runWithScrollPreserved(() => {
        drawerOpen = !drawerOpen
        syncDrawerVisibility()
      })
      persistEditorViewState()
    }
    elBtnDrawer.addEventListener('click', toggleDrawer)
    elBtnDrawerClose.addEventListener('click', () => {
      if (!drawerOpen) return
      runWithScrollPreserved(() => {
        drawerOpen = false
        syncDrawerVisibility()
      })
      persistEditorViewState()
      elBtnDrawer.focus()
    })
    elDrawerBackdrop.addEventListener('click', () => {
      if (!drawerOpen) return
      drawerOpen = false
      syncDrawerVisibility()
      persistEditorViewState()
    })

    if (elBtnWide) {
      elBtnWide.addEventListener('click', async () => {
        if (!hasActiveGroup()) return
        const zh = isZhLang()
        try {
          const res = await pluginRequest('group.openMainTab', {
            expectedGroupKey: currentGroupKey,
            groupDir: undefined,
          })
          if (!res || !res.opened) {
            showToast((res && res.reason) || (zh ? '无法打开宽屏标签页' : 'Unable to open wide tab'), 'error')
          }
        } catch (err) {
          showToast((err && err.message) || (zh ? '无法打开宽屏标签页' : 'Unable to open wide tab'), 'error')
        }
      })
    }

    elBtnMore.addEventListener('click', () => {
      if (moreMenuOpen) closeMoreMenu(false)
      else openMoreMenu()
    })
    elMenuExportHtml.addEventListener('click', () => handleUserExportClick('html'))
    elMenuExportMd.addEventListener('click', () => handleUserExportClick('markdown'))
    elMenuDisband.addEventListener('click', () => openDisbandModal())

    // 1-Click Gesture-Safe Export Banner buttons
    elBtnExportSaveNow.addEventListener('click', () => {
      if (readyExportEntry) {
        invokeSaveAsSync(readyExportEntry)
      }
    })
    elBtnExportBannerClose.addEventListener('click', () => dismissExportBanner())

    // Disband Modal buttons & strict backdrop click
    elBtnModalExport.addEventListener('click', () => handleUserExportClick('html'))
    elBtnModalCancel.addEventListener('click', () => closeDisbandModal(true))
    elBtnModalConfirm.addEventListener('click', () => void confirmDisbandGroup())
    elModal.addEventListener('mousedown', (e) => {
      if (e.target === elModal && !disbandPending) {
        e.preventDefault()
        closeDisbandModal(true)
      }
    })

    // Outside pointerdown closes Overflow Menu and Mention Popup cleanly
    document.addEventListener('pointerdown', (e) => {
      const t = e.target
      if (moreMenuOpen && t && !elMoreAnchor.contains(t)) {
        closeMoreMenu(false)
      }
      if (mentionState.active && t && !elComposerWrap.contains(t)) {
        hideMentionPopup()
      }
    })

    // Unified Global Keyboard Shortcuts & Strict Layered Escape Order:
    // 1. Disband Modal (plus Tab focus trap; blocks Ctrl/Cmd+F penetration)
    // 2. Overflow Menu / Mention Popup
    // 3. Overlay Member Drawer (<760px)
    // 4. Search Bar
    document.addEventListener('keydown', (e) => {
      if (isImeEvent(e)) return

      // Modal focus trap & modal-first Escape
      if (modalOpen) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          if (!disbandPending) closeDisbandModal(true)
          return
        }
        if (e.key === 'Tab') {
          const focusables = Array.from(
            elModal.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])')
          )
          if (focusables.length > 0) {
            const first = focusables[0]
            const last = focusables[focusables.length - 1]
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault()
              last.focus()
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault()
              first.focus()
            }
          }
        }
        return
      }

      // Ctrl/Cmd+F opens Search Bar when an active group is present
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (!hasActiveGroup()) return
        e.preventDefault()
        openSearchBar()
        return
      }

      if (e.key === 'Escape') {
        // Layer 2: Overflow Menu or Mention Popup
        if (moreMenuOpen) {
          e.preventDefault()
          e.stopPropagation()
          closeMoreMenu(true)
          return
        }
        if (mentionState.active) {
          e.preventDefault()
          e.stopPropagation()
          hideMentionPopup()
          return
        }
        // Layer 3: Overlay Member Drawer (<760px)
        if (drawerOpen && isNarrowViewport()) {
          e.preventDefault()
          e.stopPropagation()
          drawerOpen = false
          syncDrawerVisibility()
          elBtnDrawer.focus()
          return
        }
        // Layer 4: Search Bar
        if (filterState.open) {
          e.preventDefault()
          e.stopPropagation()
          closeOrClearSearch(false)
          return
        }
        if (!elExportBanner.hidden) {
          e.preventDefault()
          dismissExportBanner()
        }
      }
    })

    // =========================================================================
    // Subscribe BEFORE First Fetch (Zero Missed Events, Editor Isolates Binding)
    // =========================================================================
    syncDocLang()
    syncHeader()
    syncControlLabels()
    renderEmptyOrErrorState()

    if (orca && typeof orca.on === 'function') {
      orca.on('theme', () => {
        // CSS variables on html.light / html.dark update automatically without DOM rebuild
      })
    }

    if (orca && orca.plugin && typeof orca.plugin.on === 'function') {
      // Primary compact change notification from w_be
      orca.plugin.on('group.changed', (ev) => {
        if (surface === 'editor') {
          if (editorPointerState !== 'ready' || !explicitGroupDir) return
          if (ev && ev.groupDir && ev.groupDir !== explicitGroupDir) return
        }
        if (
          ev &&
          state &&
          currentGroupKey &&
          ev.groupKey === currentGroupKey &&
          typeof ev.revision === 'number' &&
          typeof state.viewRevision === 'number' &&
          ev.revision <= state.viewRevision
        ) {
          return
        }
        const needAv =
          !currentGroupKey ||
          Boolean(ev && ev.groupKey && ev.groupKey !== currentGroupKey) ||
          Boolean(ev && (ev.kind === 'avatars' || ev.kind === 'init'))
        queueStateFetch(needAv)
      })

      // Backward-compatible full snapshot push fallback (NEVER blindly calls markRead!)
      orca.plugin.on('group.state', (nextState) => {
        if (surface === 'editor') {
          if (editorPointerState !== 'ready' || !explicitGroupDir) return
          if (nextState && nextState.group_dir && nextState.group_dir !== explicitGroupDir) return
        }
        applyState(nextState)
      })

      orca.plugin.on('group.notice', (notice) => {
        if (notice && notice.message) {
          showToast(notice.message, notice.level === 'error' ? 'error' : undefined)
        }
      })
    }

    // Boot: Editor waits strictly for its first document replay; Panel fetches active workspace focus
    if (surface === 'editor') {
      if (orca && orca.document && typeof orca.document.onDidChange === 'function') {
        orca.document.onDidChange((doc) => {
          handleEditorDocument(doc)
        })
      } else {
        const zh = isZhLang()
        editorPointerState = 'invalid'
        editorErrorReason = zh ? '当前视图缺少编辑器文档上下文。' : 'Editor document context is unavailable.'
        syncHeader()
        syncControlLabels()
        renderEmptyOrErrorState()
      }
    } else {
      void fetchStateNow(true)
    }
  }
})()
