(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const {
    ROLE_META,
    ICONS,
    setTip,
    renderSenderSpecHtml,
    fmtTimeShort,
    fmtTimeFull,
    tokenizeRichText,
    renderRichHtml,
    syncAvatarSlot,
    canGroupMessages,
    buildReceiptsHtml,
  } = UI

  function bindStream(ctx) {
    const { dom } = ctx

    function syncSystemRow(msg, isVis, isFirstVis, members, memberTokenSig, zh) {
      let didMutate = false
      let entry = ctx.msgNodes.get(msg.id)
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
        ctx.msgNodes.set(msg.id, entry)
        dom.msgList.appendChild(row)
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
      return { entry, didMutate }
    }

    function syncMessageRow(msg, isVis, isFirstVis, isGrouped, data) {
      const { members, byId, decById, msgById, memberTokenSig, disbanded, zh } = data
      let didMutate = false
      let entry = ctx.msgNodes.get(msg.id)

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
      const isLead = sender.role === 'coordinator'
      const isRight = isBoss || isLead
      const hoverLines = [
        [sender.name, roleLabel].filter(Boolean).join(' · '),
        [sender.agent, [sender.model, sender.effort].filter(Boolean).join('/'), sender.worktree].filter(Boolean).join(' · '),
        sender.duty ? (zh ? `职责：${sender.duty}` : `Scope: ${sender.duty}`) : '',
      ].filter(Boolean)
      const hoverInfo = hoverLines.join('\n')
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
            <div class="av-stack">
              <button class="av-btn" type="button"></button>
              <span class="av-role-pill"></span>
            </div>
            <div class="av-spacer"></div>
          </div>
          <div class="msg-col">
            <div class="msg-head">
              <button class="sender-name" type="button"></button>
              <span class="sender-spec" hidden></span>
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
          avRolePill: row.querySelector('.av-role-pill'),
          avSpacer: row.querySelector('.av-spacer'),
          senderBtn: row.querySelector('.sender-name'),
          specEl: row.querySelector('.sender-spec'),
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
        ctx.msgNodes.set(msg.id, entry)
        dom.msgList.appendChild(row)
        didMutate = true
      }

      const rowCls = `msg-row${isRight ? ' is-right' : ''}${isBoss ? ' is-boss' : ''}${isLead ? ' is-lead' : ''}${isGrouped ? ' is-grouped' : ''}${isFirstVis ? ' is-first-visible' : ''}`
      if (entry.el.className !== rowCls) {
        entry.el.className = rowCls
        didMutate = true
      }
      if (entry.el.hidden !== !isVis) {
        entry.el.hidden = !isVis
        didMutate = true
      }

      syncAvatarSlot(entry, entry.avBtn, avatarSrc, initialChar, 'av-img', 'av-fallback')

      const headSig = `${sender.id}::${sender.name}::${sender.agent || ''}::${sender.model || ''}::${sender.effort || ''}::${sender.duty || ''}::${rm.css}::${roleLabel}::${isBoss}::${isLead}::${hoverInfo}::${msg.meta || ''}::${shortTs}::${fullTs}`
      if (entry.headSig !== headSig) {
        entry.headSig = headSig
        entry.avBtn.disabled = isBoss
        setTip(entry.avBtn, hoverInfo)
        if (!isBoss) entry.avBtn.setAttribute('data-member-id', sender.id)
        else entry.avBtn.removeAttribute('data-member-id')

        entry.avSpacer.textContent = shortTs
        setTip(entry.avSpacer, fullTs)

        entry.senderBtn.textContent = sender.name
        entry.senderBtn.disabled = isBoss
        setTip(entry.senderBtn, hoverInfo)
        if (!isBoss) entry.senderBtn.setAttribute('data-member-id', sender.id)
        else entry.senderBtn.removeAttribute('data-member-id')

        entry.avRolePill.className = `av-role-pill ${rm.css}`
        entry.avRolePill.textContent = roleLabel

        const specHtml = renderSenderSpecHtml(sender)
        if (specHtml) {
          entry.specEl.hidden = false
          entry.specEl.innerHTML = specHtml
          setTip(entry.specEl, hoverInfo)
        } else {
          entry.specEl.hidden = true
          entry.specEl.innerHTML = ''
          setTip(entry.specEl, '')
        }

        if (msg.meta) {
          const isWarn = /warn|block|卡点|阻断|失败|错误|⚠/i.test(msg.meta)
          entry.metaBadge.hidden = false
          entry.metaBadge.className = `meta-badge${isWarn ? ' is-warn' : ''}`
          entry.metaBadge.textContent = msg.meta
        } else {
          entry.metaBadge.hidden = true
        }

        entry.tsEl.textContent = shortTs
        setTip(entry.tsEl, fullTs)
      }

      if (msg.type === 'decision') {
        const dec = decById.get(msg.decision_id || '') || {
          decision_id: msg.decision_id || '',
          status: 'open',
          options: msg.options || [],
          choice: null,
          note: null,
        }
        const pendingKey = `${ctx.currentGroupKey}::${msg.decision_id || ''}`
        const pChoice = ctx.pendingDecisions.get(pendingKey) || ''
        const dErr = ctx.decisionErrors.get(pendingKey) || ''
        const decSig = `${zh}::${disbanded}::${memberTokenSig}::${msg.title || ''}::${msg.text || ''}::${dec.status}::${dec.choice || ''}::${dec.note || ''}::${dec.gate_id || ''}::${dec.gate_sync_status || ''}::${(dec.options || []).join('\u0001')}::${pChoice}::${dErr}`
        if (entry.decisionSig !== decSig) {
          entry.decisionSig = decSig
          ctx.updateDecisionCardDom(entry.mainBox, msg, dec, members, zh, disbanded)
          didMutate = true
        }
      } else {
        const evSig = Array.isArray(msg.evidence) ? msg.evidence.join('\u0001') : String(msg.evidence || '')
        const ratSig = typeof msg.rationale === 'object' ? JSON.stringify(msg.rationale) : String(msg.rationale || '')
        const cardSig = msg.card ? JSON.stringify(msg.card) : ''
        const cSig = `${zh}::${memberTokenSig}::${msg.text || ''}::${msg.reply_to || ''}::${evSig}::${ratSig}::${cardSig}`
        if (entry.contentSig !== cSig) {
          entry.contentSig = cSig
          entry.mainBox.innerHTML = ctx.buildRegularBubbleHtml(msg, members, msgById, zh)
          didMutate = true
        }
      }

      // Update delivery receipts (check msg.id and decision_id)
      const rawReceipts = []
      if (ctx.state.receipts && Array.isArray(ctx.state.receipts[msg.id])) {
        rawReceipts.push(...ctx.state.receipts[msg.id])
      }
      if (msg.type === 'decision' && msg.decision_id && ctx.state.receipts && Array.isArray(ctx.state.receipts[msg.decision_id])) {
        rawReceipts.push(...ctx.state.receipts[msg.decision_id])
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

      return { entry, didMutate }
    }

    function syncStream() {
      if (!ctx.hasActiveGroup()) {
        dom.loadMoreWrap.hidden = true
        ctx.renderEmptyOrErrorState()
        return false
      }

      const zh = ctx.isZhLang()
      const members = Array.isArray(ctx.state.members) ? ctx.state.members : []
      const byId = new Map(members.map((m) => [m.id, m]))
      const decById = new Map((Array.isArray(ctx.state.decisions) ? ctx.state.decisions : []).map((d) => [d.decision_id, d]))
      const allMessages = Array.isArray(ctx.state.messages) ? ctx.state.messages : []
      const msgById = new Map(allMessages.map((m) => [m.id, m]))
      const memberTokenSig = members.map((m) => `${m.id}:${m.name}:${m.role}`).join('|')
      const disbanded = Boolean(ctx.state.disbanded)

      const currentlyAtBottom = ctx.isAtBottom() && ctx.isPanelActuallyVisible()
      for (let i = 0; i < allMessages.length; i++) {
        const m = allMessages[i]
        if (!ctx.knownMessageIds.has(m.id)) {
          ctx.knownMessageIds.add(m.id)
          const sender = byId.get(m.from || '')
          const isBoss = (sender && sender.role === 'boss') || m.from === 'boss'
          const isReadable = m.type === 'message' || m.type === 'decision'
          if (isReadable && !isBoss && !currentlyAtBottom) {
            ctx.unseenMessageIds.add(m.id)
          }
        }
      }

      if (allMessages.length === 0) {
        const sig = `empty-stream::${zh}`
        dom.loadMoreWrap.hidden = true
        dom.msgList.hidden = true
        dom.emptyState.hidden = false
        if (ctx.emptySig !== sig) {
          ctx.emptySig = sig
          dom.emptyState.innerHTML = `
            <div class="empty-icon">${ICONS.messageSquare}</div>
            <h3>${zh ? '群聊已就绪，等待首条消息' : 'Group ready'}</h3>
            <p>${zh ? '成员状态与协作消息将实时显示在这里。' : 'Messages and decision cards will appear here in real time.'}</p>
          `
        }
        return false
      }

      dom.emptyState.hidden = true
      ctx.emptySig = ''
      dom.msgList.hidden = false

      let didMutate = false
      const activeMsgIdSet = new Set(allMessages.map((m) => m.id))
      for (const [existingId, entry] of ctx.msgNodes.entries()) {
        if (!activeMsgIdSet.has(existingId)) {
          entry.el.remove()
          ctx.msgNodes.delete(existingId)
          didMutate = true
        }
      }

      let prevVisibleMsg = null
      const rowData = { members, byId, decById, msgById, memberTokenSig, disbanded, zh }

      for (let i = 0; i < allMessages.length; i++) {
        const msg = allMessages[i]
        const isFirstVis = i === 0
        const isGrouped = prevVisibleMsg !== null && canGroupMessages(prevVisibleMsg, msg)
        prevVisibleMsg = msg

        const res = msg.type === 'system'
          ? syncSystemRow(msg, true, isFirstVis, members, memberTokenSig, zh)
          : syncMessageRow(msg, true, isFirstVis, isGrouped, rowData)
        if (res.didMutate) didMutate = true

        if (dom.msgList.children[i] !== res.entry.el) {
          dom.msgList.insertBefore(res.entry.el, dom.msgList.children[i] || null)
          didMutate = true
        }
      }

      ctx.syncLoadMoreButton()
      return didMutate
    }

    Object.assign(ctx, { syncSystemRow, syncMessageRow, syncStream })
  }

  UI.bindStream = bindStream
})()
