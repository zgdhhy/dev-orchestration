(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { ROLE_META, ICONS, esc, renderAgentIconHtml, syncAvatarSlot } = UI

  function setBtnA11y(btn, label) {
    if (!btn) return
    if (btn.title !== label) btn.title = label
    if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label)
  }

  function formatMemberStatus(m, p, disbanded, zh) {
    if (disbanded) return { dotCls: 'status-dot is-done', text: zh ? '已结束' : 'closed' }
    const ps = p && p.state
    if (ps === 'working') return { dotCls: 'status-dot is-working', text: zh ? '工作中' : 'working' }
    if (ps === 'blocked') return { dotCls: 'status-dot is-waiting', text: zh ? '受阻等待' : 'blocked' }
    if (ps === 'waiting') return { dotCls: 'status-dot is-waiting', text: zh ? '等待确认' : 'waiting' }
    if (ps === 'done') return { dotCls: 'status-dot is-done', text: m.status || (zh ? '已完成' : 'done') }
    if (ps === 'idle') return { dotCls: 'status-dot is-done', text: m.status || (zh ? '就绪' : 'idle') }
    if (m.status) {
      const dotCls = /工作中|working|running/i.test(m.status)
        ? 'status-dot is-working'
        : /等待|受阻|block|wait/i.test(m.status)
          ? 'status-dot is-waiting'
          : 'status-dot is-done'
      return { dotCls, text: m.status }
    }
    return { dotCls: 'status-dot is-done', text: '' }
  }

  function bindChrome(ctx) {
    const { dom } = ctx

    function showToast(msg, tone) {
      if (!msg) return
      dom.toast.textContent = msg
      dom.toast.classList.toggle('is-error', tone === 'error')
      dom.toast.classList.add('show')
      clearTimeout(ctx.toastTimer)
      ctx.toastTimer = setTimeout(() => dom.toast.classList.remove('show'), tone === 'error' ? 4400 : 2500)
    }

    function syncDrawerVisibility() {
      dom.drawer.hidden = !ctx.drawerOpen
      dom.drawerBackdrop.hidden = !(ctx.drawerOpen && ctx.isNarrowViewport())
      dom.btnDrawer.classList.toggle('active', ctx.drawerOpen)
      dom.btnDrawer.setAttribute('aria-expanded', ctx.drawerOpen ? 'true' : 'false')
    }

    function syncComposerControls() {
      const zh = ctx.isZhLang()
      const activeGroup = ctx.hasActiveGroup()
      const disbanded = Boolean(ctx.state && ctx.state.disbanded)
      const canCompose = activeGroup && !disbanded

      dom.input.disabled = !canCompose
      dom.btnQuickMention.disabled = !canCompose
      dom.composerBox.classList.toggle('is-disabled', !canCompose)

      const placeholder = ctx.editorPointerState === 'invalid'
        ? (zh ? '当前标签关联的项目群已失效' : "This tab's group is no longer active")
        : !activeGroup
          ? (zh ? '等待项目群启动…' : 'No active project group…')
          : disbanded
            ? (zh ? '群聊已解散（只读），右上角 ⋯ 可导出归档' : 'Group disbanded (read-only) — export via ⋯')
            : (zh ? '输入消息，键入 @ 点名成员…' : 'Write a message, type @ to mention…')
      if (dom.input.placeholder !== placeholder) dom.input.placeholder = placeholder

      const hintTxt = zh ? 'Enter 发送' : 'Enter'
      if (dom.composerHint.textContent !== hintTxt) dom.composerHint.textContent = hintTxt
      dom.send.disabled = !canCompose || ctx.sendPending || dom.input.value.trim().length === 0
    }

    function autoResizeInput() {
      dom.input.style.height = 'auto'
      const h = dom.input.scrollHeight
      if (h > 0) dom.input.style.height = `${Math.min(112, Math.max(24, h))}px`
    }

    function syncControlLabels() {
      const zh = ctx.isZhLang()
      const activeGroup = ctx.hasActiveGroup()
      const disbanded = Boolean(ctx.state && ctx.state.disbanded)
      const a11yPairs = [
        [dom.btnSearch, '搜索与筛选 (Ctrl+F)', 'Search & Filter (Ctrl+F)'],
        [dom.btnDrawer, '成员与运行状态', 'Team Members & Status'],
        [dom.btnWide, '在宽屏标签页打开', 'Open in Wide Tab'],
        [dom.btnMore, '更多操作', 'More Actions'],
        [dom.btnDrawerClose, '关闭成员栏', 'Close Members Drawer'],
        [dom.btnQuickMention, '插入 @提及', 'Mention a Member (@)'],
        [dom.send, '发送消息 (Enter)', 'Send Message (Enter)'],
        [dom.btnSearchClear, '清空关键词', 'Clear Search Query'],
        [dom.btnSearchClose, '关闭搜索 (Esc)', 'Close Search (Esc)'],
        [dom.btnExportBannerClose, '关闭提示', 'Dismiss'],
      ]
      for (let i = 0; i < a11yPairs.length; i++) {
        const [btn, zLbl, eLbl] = a11yPairs[i]
        if (btn) setBtnA11y(btn, zh ? zLbl : eLbl)
      }

      dom.btnSearch.disabled = !activeGroup
      dom.btnSearch.classList.toggle('active', activeGroup && ctx.filterState.open)
      dom.btnSearch.setAttribute('aria-expanded', activeGroup && ctx.filterState.open ? 'true' : 'false')
      if (dom.btnWide) dom.btnWide.disabled = !activeGroup
      dom.btnMore.disabled = !activeGroup

      dom.lblExportHtml.textContent = zh ? '导出 HTML' : 'Export HTML'
      dom.lblExportMd.textContent = zh ? '导出 Markdown' : 'Export Markdown'
      dom.lblDisband.textContent = zh ? '解散群聊…' : 'Disband Group…'
      dom.menuDisband.disabled = !activeGroup || disbanded

      dom.searchBar.hidden = !activeGroup || !ctx.filterState.open
      dom.searchInput.placeholder = zh ? '搜索关键词或成员…' : 'Search keyword or member…'
      dom.btnSearchClear.hidden = dom.searchInput.value.length === 0
      const chipLabels = zh
        ? { all: '全部', decisions: '决策', mentions: '@提及' }
        : { all: 'All', decisions: 'Decisions', mentions: '@Mentions' }
      dom.searchChips.querySelectorAll('.search-chip').forEach((chip) => {
        const mode = chip.getAttribute('data-filter-mode')
        if (chipLabels[mode] && chip.textContent !== chipLabels[mode]) chip.textContent = chipLabels[mode]
        const selected = mode === ctx.filterState.mode
        chip.classList.toggle('active', selected)
        chip.setAttribute('aria-selected', selected ? 'true' : 'false')
      })

      dom.drawer.setAttribute('aria-label', zh ? '团队成员' : 'Team Members')
      syncDrawerVisibility()
      syncComposerControls()
    }

    function hydrateMemberAvatars(snap, gk) {
      if (!snap || !Array.isArray(snap.members) || !gk) return false
      let missingAny = false
      for (let i = 0; i < snap.members.length; i++) {
        const m = snap.members[i]
        if (!m || !m.id) continue
        const cacheKey = `${gk}::${m.id}::${m.avatar || ''}`
        if (m.avatarDataUri) ctx.avatarUriCache.set(cacheKey, m.avatarDataUri)
        else if (ctx.avatarUriCache.has(cacheKey)) m.avatarDataUri = ctx.avatarUriCache.get(cacheKey)
        else if (m.avatar) missingAny = true
      }
      return missingAny
    }

    function syncHeader() {
      const zh = ctx.isZhLang()
      if (!ctx.hasActiveGroup()) {
        const invalid = ctx.editorPointerState === 'invalid'
        const titleTxt = invalid ? (zh ? '失效的项目群标签' : 'Inactive Group Tab') : (zh ? '项目群聊' : 'Project Group')
        const subTxt = invalid ? (zh ? '指针已过期或群聊已移除' : 'Group pointer is stale or removed') : (zh ? '暂无活跃项目群' : 'No active group in workspace')
        const nextSig = `empty::${titleTxt}::${subTxt}`
        if (ctx.headerSig !== nextSig) {
          ctx.headerSig = nextSig
          dom.title.textContent = titleTxt
          dom.title.title = titleTxt
          dom.cnt.textContent = subTxt
          dom.subSep.hidden = true
          dom.riskIndicator.hidden = true
          dom.disbandedPill.hidden = true
        }
        return
      }

      const st = ctx.state
      const titleTxt = st.title || (zh ? '项目群' : 'Project Group')
      const memberCount = Array.isArray(st.members) ? st.members.length : 0
      const cntTxt = zh ? `${memberCount} 位成员` : `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`
      const riskKey = st.risk === 'low' || st.risk === 'high' ? st.risk : 'standard'
      const riskTxt = zh
        ? ({ low: '低风险', standard: '中风险', high: '高风险' }[riskKey])
        : ({ low: 'Low risk', standard: 'Standard risk', high: 'High risk' }[riskKey])
      const disbandedTxt = st.disbanded ? (zh ? '已解散' : 'Disbanded') : ''

      const nextSig = `${titleTxt}::${cntTxt}::${riskKey}::${riskTxt}::${disbandedTxt}`
      if (ctx.headerSig === nextSig) return
      ctx.headerSig = nextSig

      dom.title.textContent = titleTxt
      dom.title.title = `${titleTxt} (${st.group_id})`
      dom.cnt.textContent = cntTxt
      dom.subSep.hidden = false
      dom.riskIndicator.hidden = false
      dom.riskIndicator.className = `risk-indicator risk-${riskKey}`
      dom.riskText.textContent = riskTxt
      dom.disbandedPill.hidden = !disbandedTxt
      if (disbandedTxt) dom.disbandedPill.textContent = disbandedTxt
    }

    function syncPinned() {
      if (!ctx.hasActiveGroup()) {
        dom.pinned.hidden = true
        ctx.pinnedSig = ''
        return
      }
      const zh = ctx.isZhLang()
      const st = ctx.state
      const annTitle = String(st.announcement_title || '').trim()
      const goal = String(st.goal || '').trim()
      const acceptance = String(st.acceptance || '').trim()
      const groupTitle = String(st.title || '').trim()

      if (!annTitle && !goal && !acceptance) {
        dom.pinned.hidden = true
        ctx.pinnedSig = 'none'
        return
      }

      const summaryLine = (annTitle && annTitle !== groupTitle)
        ? annTitle
        : (goal && goal !== groupTitle)
          ? goal
          : acceptance
            ? (zh ? `验收标准：${acceptance}` : `Acceptance: ${acceptance}`)
            : (zh ? '任务目标与验收范围' : 'Goal & Acceptance Scope')

      const nextSig = `${zh}::${summaryLine}::${goal}::${acceptance}::${annTitle}`
      dom.pinned.hidden = false
      if (dom.pinned.open !== ctx.pinnedOpen) dom.pinned.open = ctx.pinnedOpen
      if (ctx.pinnedSig === nextSig) return
      ctx.pinnedSig = nextSig

      dom.pinnedTxt.textContent = summaryLine
      dom.pinnedTxt.title = summaryLine

      const rows = []
      if (annTitle && annTitle !== summaryLine && annTitle !== groupTitle) {
        rows.push(`<div class="pinned-row"><strong>${zh ? '公告：' : 'Notice: '}</strong>${esc(annTitle)}</div>`)
      }
      if (goal) rows.push(`<div class="pinned-row"><strong>${zh ? '目标：' : 'Goal: '}</strong>${esc(goal)}</div>`)
      if (acceptance) rows.push(`<div class="pinned-row"><strong>${zh ? '验收：' : 'Acceptance: '}</strong>${esc(acceptance)}</div>`)
      if (!rows.length && annTitle) rows.push(`<div class="pinned-row">${esc(annTitle)}</div>`)
      dom.pinnedBody.innerHTML = rows.join('')
    }

    function syncPresenceBar() {
      if (!ctx.hasActiveGroup() || ctx.state.disbanded) {
        dom.presence.hidden = true
        ctx.presenceSig = ''
        return
      }
      const zh = ctx.isZhLang()
      const members = Array.isArray(ctx.state.members) ? ctx.state.members : []
      const workingList = []
      const waitingList = []

      for (let i = 0; i < members.length; i++) {
        const m = members[i]
        if (!m || m.role === 'boss') continue
        const p = ctx.state.presence && ctx.state.presence[m.id]
        if (!p || p.state === 'done' || p.state === 'idle') continue
        if (p.state === 'blocked' || p.state === 'waiting') waitingList.push(m)
        else if (p.state === 'working') workingList.push(m)
      }

      const totalActive = workingList.length + waitingList.length
      if (totalActive === 0) {
        dom.presence.hidden = true
        ctx.presenceSig = 'none'
        return
      }

      let html = ''
      if (totalActive <= 2) {
        html = [
          ...workingList.map((m) => `<span class="p-item"><span class="status-dot is-working"></span><strong>${esc(m.name)}</strong><span>${zh ? '工作中' : 'working'}</span></span>`),
          ...waitingList.map((m) => `<span class="p-item"><span class="status-dot is-waiting"></span><strong>${esc(m.name)}</strong><span>${zh ? '等待确认' : 'waiting'}</span></span>`),
        ].join('')
      } else {
        const segments = []
        if (workingList.length) segments.push(`<span class="p-item"><span class="status-dot is-working"></span><strong>${workingList.length}</strong><span>${zh ? '人工作中' : 'working'}</span></span>`)
        if (waitingList.length) segments.push(`<span class="p-item"><span class="status-dot is-waiting"></span><strong>${waitingList.length}</strong><span>${zh ? '人等待确认' : 'waiting'}</span></span>`)
        html = segments.join('')
      }

      dom.presence.hidden = false
      setBtnA11y(dom.presence, zh ? '查看成员运行状态' : 'View member live status')
      if (ctx.presenceSig !== html) {
        ctx.presenceSig = html
        dom.presence.innerHTML = html
      }
    }

    function createMemberRowEntry(memberId) {
      const row = document.createElement('div')
      row.className = 'member-row'
      row.setAttribute('data-member-row', memberId)
      row.innerHTML =
        '<div class="mr-top"><div class="mr-who"><div class="mr-av"></div><div class="mr-id-col">' +
        '<span class="mr-name"></span><span class="role-tag"></span></div></div>' +
        '<span class="mr-status"><span class="status-dot"></span><span class="mr-status-txt"></span></span></div>' +
        '<div class="mr-bottom"><div class="mr-meta"></div><div class="mr-acts"></div></div>'
      return {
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
    }

    function syncDrawer() {
      const zh = ctx.isZhLang()
      if (!ctx.hasActiveGroup()) {
        dom.drawerTitle.textContent = zh ? '团队成员' : 'Members'
        dom.drawerEmpty.hidden = false
        dom.drawerEmpty.textContent = ctx.editorPointerState === 'invalid'
          ? (zh ? '关联的项目群已失效' : 'Group is no longer active')
          : (zh ? '暂无活跃群聊成员' : 'No active group members')
        dom.drawerMembers.hidden = true
        dom.drawerMeta.hidden = true
        return
      }

      const members = Array.isArray(ctx.state.members) ? ctx.state.members : []
      const disbanded = Boolean(ctx.state.disbanded)
      dom.drawerTitle.textContent = zh ? `团队成员 · ${members.length}` : `Members · ${members.length}`
      dom.drawerEmpty.hidden = members.length > 0
      dom.drawerMembers.hidden = members.length === 0

      const activeIds = new Set(members.map((m) => m.id))
      for (const [mId, entry] of ctx.memberNodes.entries()) {
        if (!activeIds.has(mId)) {
          entry.el.remove()
          ctx.memberNodes.delete(mId)
        }
      }

      for (let i = 0; i < members.length; i++) {
        const m = members[i]
        const rm = ROLE_META[m.role] || ROLE_META.worker
        const roleLabel = zh ? rm.zh : rm.en
        const p = ctx.state.presence && ctx.state.presence[m.id]
        const st = formatMemberStatus(m, p, disbanded, zh)
        const isBoss = m.role === 'boss'
        const hasTerminal = Boolean((m.terminal_id && String(m.terminal_id).trim()) || (p && p.terminalId))
        const shortWorktree = m.worktree ? String(m.worktree).split(/[\\/]/).pop() : ''
        const compactMeta = [m.model, m.effort, shortWorktree].filter(Boolean).join(' · ') || m.agent || (isBoss ? (zh ? '当前用户' : 'Human') : '')
        const fullMetaTip = [
          m.agent && `agent: ${m.agent}`,
          m.model && `model: ${m.model}`,
          m.effort && `effort: ${m.effort}`,
          m.worktree && `worktree: ${m.worktree}`,
          m.dispatch_id && `dispatch: ${m.dispatch_id}`,
        ].filter(Boolean).join('\n')

        let entry = ctx.memberNodes.get(m.id)
        if (!entry) {
          entry = createMemberRowEntry(m.id)
          ctx.memberNodes.set(m.id, entry)
          dom.drawerMembers.appendChild(entry.el)
        }

        syncAvatarSlot(entry, entry.avBox, m.avatarDataUri || '', (m.name || '?').slice(0, 1), '', '')

        if (entry.actsBuiltForRole !== m.role) {
          entry.actsBuiltForRole = m.role
          entry.actsEl.innerHTML = isBoss
            ? ''
            : `<button class="mr-act-btn" type="button" data-act-mention-id="${esc(m.id)}">${ICONS.atSignSm}</button>` +
              `<button class="mr-act-btn" type="button" data-act-focus-id="${esc(m.id)}">${ICONS.terminal}</button>`
        }

        const rowSig = `${zh}::${disbanded}::${m.name}::${m.agent || ''}::${rm.css}::${roleLabel}::${st.dotCls}::${st.text}::${compactMeta}::${fullMetaTip}::${hasTerminal}`
        if (entry.sig !== rowSig) {
          entry.sig = rowSig
          const hideDupRole = m.name && m.name.trim().toLowerCase() === roleLabel.trim().toLowerCase()
          entry.nameEl.textContent = m.name
          entry.nameEl.title = m.name
          entry.roleEl.hidden = Boolean(hideDupRole)
          entry.roleEl.className = `role-tag ${rm.css}`
          entry.roleEl.textContent = roleLabel
          entry.statusWrap.hidden = !st.text && isBoss
          entry.statusDot.className = st.dotCls
          entry.statusTxt.textContent = st.text
          entry.metaEl.innerHTML = `${isBoss ? '' : renderAgentIconHtml(m.agent)}<span class="mr-meta-txt">${esc(compactMeta)}</span>`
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
              setBtnA11y(btnT, hasTerminal
                ? (zh ? `定位 ${m.name} 的终端` : `Focus ${m.name}'s terminal`)
                : (zh ? `${m.name} 未关联活跃终端` : `No active terminal linked for ${m.name}`))
            }
          }
        }

        if (dom.drawerMembers.children[i] !== entry.el) {
          dom.drawerMembers.insertBefore(entry.el, dom.drawerMembers.children[i] || null)
        }
      }

      const wts = Array.isArray(ctx.state.worktrees) && ctx.state.worktrees.length ? ctx.state.worktrees.join(', ') : 'main'
      const dispCnt = Array.isArray(ctx.state.dispatches) ? ctx.state.dispatches.length : 0
      const metaSig = `${zh}::${ctx.state.group_id}::${wts}::${dispCnt}`
      dom.drawerMeta.hidden = false
      if (ctx.drawerMetaSig !== metaSig) {
        ctx.drawerMetaSig = metaSig
        dom.drawerMeta.innerHTML = `
          <div class="drawer-meta-h">${zh ? '会话元信息' : 'Session Info'}</div>
          <div class="drawer-meta-line" title="Group ID: ${esc(ctx.state.group_id)}">ID: ${esc(ctx.state.group_id)}</div>
          <div class="drawer-meta-line" title="Worktrees: ${esc(wts)}">${zh ? '工作树' : 'Worktrees'}: ${esc(wts)}</div>
          <div class="drawer-meta-line">${zh ? '子派发' : 'Dispatches'}: ${dispCnt}</div>
        `
      }
    }

    Object.assign(ctx, {
      showToast,
      setBtnA11y,
      syncControlLabels,
      syncDrawerVisibility,
      syncComposerControls,
      autoResizeInput,
      hydrateMemberAvatars,
      syncHeader,
      syncPinned,
      syncPresenceBar,
      formatMemberStatus,
      syncDrawer,
    })
  }

  Object.assign(UI, { setBtnA11y, formatMemberStatus, bindChrome })
})()
