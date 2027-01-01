(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { ROLE_META, ICONS, esc, setTip, renderAgentIconHtml, syncAvatarSlot } = UI

  function setBtnA11y(btn, label) {
    if (!btn) return
    setTip(btn, label)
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
        [dom.btnGroups, '返回群组列表', 'Back to Groups'],
        [dom.btnDrawer, '成员与运行状态', 'Team Members & Status'],
        [dom.btnWide, '在宽屏标签页打开', 'Open in Wide Tab'],
        [dom.btnMore, '更多操作', 'More Actions'],
        [dom.btnDrawerClose, '关闭成员栏', 'Close Members Drawer'],
        [dom.btnQuickMention, '插入 @提及', 'Mention a Member (@)'],
        [dom.send, '发送消息 (Enter)', 'Send Message (Enter)'],
        [dom.btnExportBannerClose, '关闭提示', 'Dismiss'],
      ]
      for (let i = 0; i < a11yPairs.length; i++) {
        const [btn, zLbl, eLbl] = a11yPairs[i]
        if (btn) setBtnA11y(btn, zh ? zLbl : eLbl)
      }

      if (dom.btnWide) dom.btnWide.disabled = !activeGroup
      dom.btnMore.disabled = !activeGroup

      dom.lblExportHtml.textContent = zh ? '导出 HTML' : 'Export HTML'
      dom.lblExportMd.textContent = zh ? '导出 Markdown' : 'Export Markdown'
      dom.lblDisband.textContent = zh ? '解散群聊…' : 'Disband Group…'
      dom.menuDisband.disabled = !activeGroup || disbanded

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
          dom.topbarAvatar.hidden = true
          dom.topbarAvatar.innerHTML = ''
          dom.title.textContent = titleTxt
          dom.title.classList.remove('is-editable')
          setTip(dom.title, '')
          dom.cnt.textContent = subTxt
          dom.subSep.hidden = true
          dom.riskIndicator.hidden = true
          dom.disbandedPill.hidden = true
        }
        return
      }

      const st = ctx.state
      const titleTxt = st.title || (zh ? '项目群' : 'Project Group')
      const members = Array.isArray(st.members) ? st.members : []
      const memberCount = members.length
      const cntTxt = zh ? `${memberCount} 位成员` : `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`
      const riskKey = st.risk === 'low' || st.risk === 'high' ? st.risk : 'standard'
      const riskTxt = zh
        ? ({ low: '低风险', standard: '中风险', high: '高风险' }[riskKey])
        : ({ low: 'Low risk', standard: 'Standard risk', high: 'High risk' }[riskKey])
      const disbandedTxt = st.disbanded ? (zh ? '已归档' : 'Archived') : ''
      const avSig = members.filter((m) => m.role !== 'boss').slice(0, 4).map((m) => `${m.id}:${m.avatarDataUri ? 1 : 0}`).join(',')

      const nextSig = `${titleTxt}::${cntTxt}::${riskKey}::${riskTxt}::${disbandedTxt}::${avSig}`
      if (ctx.headerSig === nextSig) return
      ctx.headerSig = nextSig

      dom.topbarAvatar.hidden = false
      dom.topbarAvatar.innerHTML = UI.buildGroupAvatarHtml(members, titleTxt, { compact: true })
      dom.title.textContent = titleTxt
      dom.title.classList.add('is-editable')
      setTip(dom.title, zh ? '点击直接修改群名称' : 'Click to rename group')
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
      const background = String(st.background || '').trim()
      const goal = String(st.goal || '').trim()
      const scope = String(st.scope || '').trim()
      const acceptance = String(st.acceptance || '').trim()
      const phase = String(st.phase || '').trim()
      const summary = String(st.summary || '').trim()
      const groupTitle = String(st.title || '').trim()
      const dutyMembers = (Array.isArray(st.members) ? st.members : []).filter((m) => m && m.role !== 'boss' && m.duty)

      if (!annTitle && !background && !goal && !scope && !acceptance && !phase && !summary && !dutyMembers.length) {
        dom.pinned.hidden = true
        ctx.pinnedSig = 'none'
        return
      }

      const summaryLine = summary
        || (goal && goal !== groupTitle ? goal : '')
        || (annTitle && annTitle !== groupTitle ? annTitle : '')
        || background
        || (acceptance ? (zh ? `验收标准：${acceptance}` : `Acceptance: ${acceptance}`) : (zh ? '任务背景与验收范围' : 'Task Context & Scope'))

      const dutySig = dutyMembers.map((m) => `${m.id}:${m.name}:${m.duty}`).join('|')
      const nextSig = `${zh}::${phase}::${summaryLine}::${background}::${goal}::${scope}::${acceptance}::${annTitle}::${summary}::${dutySig}`
      dom.pinned.hidden = false

      // Auto-expand Task Context Brief on first view when rich context exists so newcomers grasp the task immediately
      if (!ctx.pinnedTouchedByUser && (background || scope || summary || dutyMembers.length)) {
        ctx.pinnedOpen = true
      }
      if (dom.pinned.open !== ctx.pinnedOpen) dom.pinned.open = ctx.pinnedOpen
      if (ctx.pinnedSig === nextSig) return
      ctx.pinnedSig = nextSig

      if (phase) {
        dom.pinnedPhase.hidden = false
        dom.pinnedPhase.textContent = phase
      } else {
        dom.pinnedPhase.hidden = true
      }

      dom.pinnedTxt.textContent = summaryLine
      setTip(dom.pinnedTxt, summaryLine)

      const rows = []
      if (background) rows.push(`<div class="pinned-row"><strong>${zh ? '背景' : 'Context'}</strong><span>${esc(background)}</span></div>`)
      if (goal) rows.push(`<div class="pinned-row"><strong>${zh ? '目标' : 'Goal'}</strong><span>${esc(goal)}</span></div>`)
      if (scope) rows.push(`<div class="pinned-row"><strong>${zh ? '范围' : 'Scope'}</strong><span>${esc(scope)}</span></div>`)
      if (acceptance) rows.push(`<div class="pinned-row"><strong>${zh ? '验收' : 'Accept'}</strong><span>${esc(acceptance)}</span></div>`)
      if (summary && summary !== goal) rows.push(`<div class="pinned-row"><strong>${zh ? '进展' : 'Status'}</strong><span>${esc(summary)}</span></div>`)
      if (annTitle && annTitle !== summaryLine && annTitle !== groupTitle) {
        rows.push(`<div class="pinned-row"><strong>${zh ? '公告' : 'Notice'}</strong><span>${esc(annTitle)}</span></div>`)
      }
      if (!rows.length && annTitle) rows.push(`<div class="pinned-row"><span>${esc(annTitle)}</span></div>`)
      if (dutyMembers.length) {
        const chips = dutyMembers.map((m) => {
          const rm = ROLE_META[m.role] || ROLE_META.worker
          return `<span class="duty-chip"><span class="duty-chip-role">${esc(m.name)}·${esc(zh ? rm.zh : rm.en)}</span><span>${esc(m.duty)}</span></span>`
        }).join('')
        rows.push(`<div class="pinned-duties">${chips}</div>`)
      }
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

    function createMemberTileEntry(memberId) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'member-tile'
      btn.setAttribute('data-member-tile', memberId)
      btn.innerHTML =
        '<div class="mt-av-stack">' +
          '<div class="mt-av"></div>' +
          '<span class="mt-role-pill"></span>' +
          '<span class="mt-live-dot" hidden></span>' +
        '</div>' +
        '<span class="mt-name"></span>'
      return {
        el: btn,
        avBox: btn.querySelector('.mt-av'),
        rolePill: btn.querySelector('.mt-role-pill'),
        liveDot: btn.querySelector('.mt-live-dot'),
        nameEl: btn.querySelector('.mt-name'),
        avatarSrc: null,
        avatarInitial: null,
        sig: '',
      }
    }

    function cleanWorktreeLabel(wt) {
      const raw = String(wt || '').trim()
      if (!raw || raw === 'main' || raw === 'current' || raw === '.') return ''
      return raw.split(/[\\/]/).pop() || ''
    }

    function renderSelectedMemberDetail(members, disbanded, zh) {
      if (!members.length) {
        dom.drawerDetail.hidden = true
        ctx.drawerDetailSig = ''
        return
      }
      let m = members.find((x) => x.id === ctx.selectedMemberId)
      if (!m) {
        m = members.find((x) => {
          if (x.role === 'boss') return false
          const ps = ctx.state.presence && ctx.state.presence[x.id] && ctx.state.presence[x.id].state
          return ps === 'working' || ps === 'blocked' || ps === 'waiting'
        }) || members.find((x) => x.role !== 'boss') || members[0]
        ctx.selectedMemberId = m.id
      }
      const rm = ROLE_META[m.role] || ROLE_META.worker
      const roleLabel = zh ? rm.zh : rm.en
      const p = ctx.state.presence && ctx.state.presence[m.id]
      const st = formatMemberStatus(m, p, disbanded, zh)
      const isBoss = m.role === 'boss'
      const hasTerminal = Boolean((m.terminal_id && String(m.terminal_id).trim()) || (p && p.terminalId))
      const shortWt = cleanWorktreeLabel(m.worktree)
      const modelStr = [m.model, m.effort].filter(Boolean).join('/')
      const specText = [modelStr, shortWt].filter(Boolean).join(' · ') || m.agent || (isBoss ? (zh ? '当前用户' : 'Owner') : '')
      const tone = st.dotCls.includes('is-working')
        ? 'is-working'
        : st.dotCls.includes('is-waiting')
          ? 'is-waiting'
          : ''

      const detSig = `${zh}::${disbanded}::${m.id}::${m.name}::${m.role}::${m.agent || ''}::${m.duty || ''}::${st.text}::${tone}::${specText}::${hasTerminal}::${m.avatarDataUri ? 1 : 0}`
      dom.drawerDetail.hidden = false
      if (ctx.drawerDetailSig === detSig) return
      ctx.drawerDetailSig = detSig

      const avInner = m.avatarDataUri
        ? `<img src="${m.avatarDataUri}" alt="">`
        : `<span>${esc((m.name || '?').slice(0, 1))}</span>`
      const statusHtml = (!isBoss && st.text)
        ? `<span class="mdet-status${tone ? ' ' + tone : ''}">${esc(st.text)}</span>`
        : ''
      const specHtml = specText
        ? `<div class="mdet-spec">${isBoss ? '' : renderAgentIconHtml(m.agent)}<span class="mdet-spec-txt">${esc(specText)}</span></div>`
        : ''
      const dutyHtml = m.duty ? `<div class="mdet-duty">${esc(m.duty)}</div>` : ''
      const actsHtml = isBoss
        ? ''
        : `<div class="mdet-acts">` +
            `<button class="mdet-btn" type="button" data-act-mention-id="${esc(m.id)}"${disbanded ? ' disabled' : ''}>${ICONS.atSignSm}<span>${esc(m.name)}</span></button>` +
            `<button class="mdet-btn" type="button" data-act-focus-id="${esc(m.id)}"${hasTerminal ? '' : ' disabled'}>${ICONS.terminal}<span>${zh ? '打开终端' : 'Terminal'}</span></button>` +
          `</div>`

      dom.drawerDetail.innerHTML =
        `<div class="mdet-head">` +
          `<div class="mdet-av-stack"><div class="mdet-av">${avInner}</div><span class="mt-role-pill ${rm.css}">${esc(roleLabel)}</span></div>` +
          `<div class="mdet-info"><div class="mdet-name-row"><span class="mdet-name">${esc(m.name)}</span>${statusHtml}</div>${specHtml}</div>` +
        `</div>` +
        dutyHtml +
        actsHtml
    }

    function syncDrawer() {
      const zh = ctx.isZhLang()
      if (!ctx.hasActiveGroup()) {
        dom.drawerTitle.textContent = zh ? '群成员' : 'Members'
        dom.drawerEmpty.hidden = false
        dom.drawerEmpty.textContent = ctx.editorPointerState === 'invalid'
          ? (zh ? '关联的项目群已失效' : 'Group is no longer active')
          : (zh ? '暂无活跃群聊成员' : 'No active group members')
        dom.drawerMembers.hidden = true
        dom.drawerDetail.hidden = true
        dom.drawerMeta.hidden = true
        return
      }

      const members = Array.isArray(ctx.state.members) ? ctx.state.members : []
      const disbanded = Boolean(ctx.state.disbanded)
      dom.drawerTitle.textContent = zh ? `群成员 · ${members.length}` : `Members · ${members.length}`
      dom.drawerEmpty.hidden = members.length > 0
      dom.drawerMembers.hidden = members.length === 0

      renderSelectedMemberDetail(members, disbanded, zh)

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
        const isSelected = m.id === ctx.selectedMemberId
        const isWorking = !isBoss && st.dotCls.includes('is-working')
        const isWaiting = !isBoss && st.dotCls.includes('is-waiting')
        const tipLines = [
          `${m.name} · ${roleLabel}`,
          [m.agent, [m.model, m.effort].filter(Boolean).join('/'), cleanWorktreeLabel(m.worktree)].filter(Boolean).join(' · '),
          m.duty || '',
        ].filter(Boolean).join('\n')

        let entry = ctx.memberNodes.get(m.id)
        if (!entry) {
          entry = createMemberTileEntry(m.id)
          ctx.memberNodes.set(m.id, entry)
          dom.drawerMembers.appendChild(entry.el)
        }

        syncAvatarSlot(entry, entry.avBox, m.avatarDataUri || '', (m.name || '?').slice(0, 1), '', '')

        const tileSig = `${zh}::${m.name}::${rm.css}::${roleLabel}::${isSelected}::${isWorking}::${isWaiting}::${tipLines}`
        if (entry.sig !== tileSig) {
          entry.sig = tileSig
          entry.el.classList.toggle('is-selected', isSelected)
          entry.el.setAttribute('aria-pressed', isSelected ? 'true' : 'false')
          setTip(entry.el, tipLines)
          entry.rolePill.className = `mt-role-pill ${rm.css}`
          entry.rolePill.textContent = roleLabel
          entry.liveDot.hidden = !(isWorking || isWaiting)
          entry.liveDot.className = `mt-live-dot${isWorking ? ' is-working' : isWaiting ? ' is-waiting' : ''}`
          entry.nameEl.textContent = m.name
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
          <div class="drawer-meta-row"><span>${zh ? '群组 ID' : 'Group ID'}</span><span class="drawer-meta-val" data-tip="${esc(ctx.state.group_id)}">${esc(ctx.state.group_id)}</span></div>
          <div class="drawer-meta-row"><span>${zh ? '工作树' : 'Worktree'}</span><span class="drawer-meta-val" data-tip="${esc(wts)}">${esc(wts)}</span></div>
          <div class="drawer-meta-row"><span>${zh ? '子派发' : 'Dispatches'}</span><span class="drawer-meta-val">${dispCnt}</span></div>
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
