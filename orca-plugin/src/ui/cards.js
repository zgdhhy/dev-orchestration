(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { ICONS, esc, isSameCalendarDay, renderRichHtml } = UI

  function syncAvatarSlot(entry, container, src, initial, imgCls, fallbackCls) {
    if (src) {
      if (entry.avatarSrc !== src) {
        entry.avatarSrc = src
        entry.avatarInitial = null
        const sel = imgCls ? `img.${imgCls}` : 'img'
        let img = container.querySelector(sel)
        if (!img) {
          container.innerHTML = imgCls ? `<img class="${imgCls}" alt="">` : '<img alt="">'
          img = container.querySelector(sel)
        }
        img.src = src
      }
    } else if (entry.avatarSrc !== '' || entry.avatarInitial !== initial) {
      entry.avatarSrc = ''
      entry.avatarInitial = initial
      container.innerHTML = fallbackCls
        ? `<span class="${fallbackCls}">${esc(initial)}</span>`
        : `<span>${esc(initial)}</span>`
    }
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

    // If either response or persisted decision marks the gate synced, never report failure
    if (resSt === 'synced' || decSt === 'synced' || (res && res.gateSynced === true)) {
      return 'synced'
    }
    if (resSt === 'failed' || resSt === 'unknown') return resSt
    if (decSt === 'failed' || decSt === 'unknown') return decSt
    if (resSt === 'none' || decSt === 'none') return 'none'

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

  function bindCards(ctx) {
    const { dom } = ctx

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
        const isOpen = ctx.openDetailsSet.has(dKey) ? ' open' : ''
        html += `<details class="msg-details" data-detail-key="${esc(dKey)}"${isOpen}>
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
        const isOpen = ctx.openDetailsSet.has(dKey) ? ' open' : ''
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
      const pendingKey = `${ctx.currentGroupKey}::${decId}`
      const pendingChoice = ctx.pendingDecisions.get(pendingKey) || null
      const errTxt = ctx.decisionErrors.get(pendingKey) || null
      const resolved = dec.status === 'resolved'
      const options = Array.isArray(dec.options) && dec.options.length ? dec.options : (msg.options || [])

      cardEl.classList.toggle('is-resolved', resolved)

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
        btn.disabled = Boolean(resolved || pendingChoice || disbanded)
        btn.classList.toggle('is-chosen', isChosen)
        btn.classList.toggle('is-loading', isLoading)

        const iconSlot = btn.querySelector('.opt-icon')
        if (isChosen || isLoading) {
          const icoKey = isChosen ? 'check' : 'loader'
          iconSlot.hidden = false
          if (iconSlot.getAttribute('data-ico') !== icoKey) {
            iconSlot.setAttribute('data-ico', icoKey)
            iconSlot.innerHTML = ICONS[icoKey]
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
        if (cardGateStatus === 'failed') parts.push(zh ? '⚠ Gate 同步失败' : '⚠ Gate sync failed')
        else if (cardGateStatus === 'unknown') parts.push(zh ? '⚠ Gate 同步状态未知' : '⚠ Gate sync status unknown')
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
      const zh = ctx.isZhLang()
      let modeSig = ''
      let html = ''

      if (ctx.editorPointerState === 'waiting') {
        modeSig = `waiting::${zh}`
        html = `
          <div class="empty-icon">${ICONS.messageSquare}</div>
          <h3>${zh ? '正在加载项目群标签…' : 'Loading project group tab…'}</h3>
          <p>${zh ? '正在读取此标签页绑定的群聊指针文档。' : 'Reading the group pointer document for this tab.'}</p>
        `
      } else if (ctx.editorPointerState === 'invalid') {
        const reason = ctx.editorErrorReason || (zh ? '指针文件已删除、损坏或对应的临时项目群已结束。' : 'The pointer file was deleted, malformed, or its group session has ended.')
        modeSig = `invalid::${zh}::${reason}`
        html = `
          <div class="empty-icon is-error">${ICONS.alertTriangle}</div>
          <h3>${zh ? '此标签对应的项目群已失效' : "This tab's group is no longer active"}</h3>
          <p>${esc(reason)}</p>
          <div class="empty-acts">
            <button class="btn-sec" data-empty-act="retry" type="button">${zh ? '重试加载' : 'Retry'}</button>
          </div>
        `
      } else if (ctx.state && ctx.state.syncing) {
        modeSig = `syncing::${zh}`
        html = `
          <div class="empty-icon">${ICONS.loader}</div>
          <h3>${zh ? '正在同步远端工作区项目群…' : 'Syncing remote workspace group…'}</h3>
          <p>${zh ? '正在通过 SSH 读取远端事件流与成员状态，请稍候。' : 'Fetching remote event stream and member state over SSH…'}</p>
        `
      } else if (!ctx.state || !ctx.state.group_id) {
        const wsErr = (ctx.state && ctx.state.workspaceError) || ctx.workspaceLoadError || ''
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

      dom.msgList.hidden = true
      dom.emptyState.hidden = false
      if (ctx.emptySig !== modeSig) {
        ctx.emptySig = modeSig
        dom.emptyState.innerHTML = html
      }
    }

    Object.assign(ctx, {
      canGroupMessages,
      resolveEffectiveGateSyncStatus,
      buildReceiptsHtml,
      buildRegularBubbleHtml,
      updateDecisionCardDom,
      renderEmptyOrErrorState,
    })
  }

  Object.assign(UI, {
    syncAvatarSlot,
    canGroupMessages,
    formatReceiptLabel,
    resolveEffectiveGateSyncStatus,
    buildReceiptsHtml,
    normalizeRationale,
    normalizeEvidence,
    bindCards,
  })
})()
