(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { ROLE_META, esc, renderAgentIconHtml, ASCII_EMAIL_LEFT_RE, resolveEffectiveGateSyncStatus } = UI

  function bindComposer(ctx) {
    const { dom, surface } = ctx

    // =========================================================================
    // Mention Autocomplete & Disambiguation
    // =========================================================================
    function hasDuplicateMemberName(member) {
      if (!ctx.state || !Array.isArray(ctx.state.members) || !member || !member.name) return false
      let count = 0
      for (let i = 0; i < ctx.state.members.length; i++) {
        if (ctx.state.members[i] && ctx.state.members[i].name === member.name) {
          count++
          if (count > 1) return true
        }
      }
      return false
    }

    function replaceInputRange(replacement, start, end) {
      if (typeof dom.input.setRangeText === 'function') {
        dom.input.setRangeText(replacement, start, end, 'end')
      } else {
        dom.input.value = dom.input.value.slice(0, start) + replacement + dom.input.value.slice(end)
      }
    }

    function insertMentionMember(member) {
      if (!member || member.role === 'boss' || dom.input.disabled) return
      const token = hasDuplicateMemberName(member) ? `@{${member.id}}` : `@${member.name || member.id}`
      const selStart = typeof dom.input.selectionStart === 'number' ? dom.input.selectionStart : dom.input.value.length
      const selEnd = typeof dom.input.selectionEnd === 'number' ? dom.input.selectionEnd : selStart

      if (ctx.mentionState.active && ctx.mentionState.start >= 0 && ctx.mentionState.start <= selStart) {
        replaceInputRange(`${token} `, ctx.mentionState.start, selEnd)
      } else {
        const before = dom.input.value.slice(0, selStart)
        const needLeadSpace = before.length > 0 && !/[\s\n]$/.test(before)
        replaceInputRange(`${needLeadSpace ? ' ' : ''}${token} `, selStart, selEnd)
      }

      ctx.draftVersion++
      hideMentionPopup()
      ctx.autoResizeInput()
      ctx.syncComposerControls()
      dom.input.focus()
    }

    function hideMentionPopup() {
      if (!ctx.mentionState.active && dom.popup.hidden) return
      ctx.mentionState = { active: false, start: -1, query: '', matches: [], index: 0 }
      dom.popup.hidden = true
      dom.popup.innerHTML = ''
      dom.input.setAttribute('aria-expanded', 'false')
      dom.input.removeAttribute('aria-activedescendant')
      ctx.syncJumpPill()
    }

    function renderMentionPopup() {
      if (!ctx.mentionState.active || !ctx.mentionState.matches.length) {
        hideMentionPopup()
        return
      }
      const zh = ctx.isZhLang()
      dom.popup.hidden = false
      dom.input.setAttribute('aria-expanded', 'true')
      const activeOptId = `mention-opt-${ctx.mentionState.index}`
      dom.input.setAttribute('aria-activedescendant', activeOptId)

      dom.popup.innerHTML = ctx.mentionState.matches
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
          const selected = idx === ctx.mentionState.index
          const mentionIcon = renderAgentIconHtml(m.agent)
          return `<button class="mention-item${selected ? ' is-selected' : ''}" id="${optId}" role="option" aria-selected="${selected ? 'true' : 'false'}" data-mention-idx="${idx}" type="button">
            <span class="mention-item-l">
              <span class="mention-av">${avInner}</span>
              <span class="mention-name">@${esc(m.name)}</span>
              <span class="role-tag ${rm.css}">${esc(roleLbl)}</span>
            </span>
            <span class="mention-item-meta">${mentionIcon}<span class="mention-item-spec">${esc(spec)}</span></span>
          </button>`
        })
        .join('')

      const selEl = document.getElementById(activeOptId)
      if (selEl && typeof selEl.scrollIntoView === 'function') {
        selEl.scrollIntoView({ block: 'nearest' })
      }
      ctx.syncJumpPill()
    }

    function updateMentionFromCursor() {
      if (ctx.isComposing || !ctx.hasActiveGroup() || ctx.state.disbanded || !Array.isArray(ctx.state.members)) {
        return hideMentionPopup()
      }
      const pos = typeof dom.input.selectionStart === 'number' ? dom.input.selectionStart : dom.input.value.length
      const textBefore = dom.input.value.slice(0, pos)
      const atIdx = textBefore.lastIndexOf('@')
      if (atIdx === -1) return hideMentionPopup()

      if (atIdx > 0 && ASCII_EMAIL_LEFT_RE.test(textBefore[atIdx - 1])) {
        return hideMentionPopup()
      }
      const rawQuery = textBefore.slice(atIdx + 1)
      if (/[\s\n@]/.test(rawQuery)) return hideMentionPopup()

      const query = rawQuery.toLowerCase()
      const matches = ctx.state.members.filter(
        (m) =>
          m &&
          m.role !== 'boss' &&
          (!query ||
            String(m.name || '').toLowerCase().includes(query) ||
            String(m.id || '').toLowerCase().includes(query) ||
            String(m.role || '').toLowerCase().includes(query))
      )
      if (!matches.length) return hideMentionPopup()

      const prevIdx = ctx.mentionState.active ? Math.min(ctx.mentionState.index, matches.length - 1) : 0
      ctx.mentionState = { active: true, start: atIdx, query, matches, index: prevIdx }
      renderMentionPopup()
    }

    // =========================================================================
    // Send Message (IME-Safe, Double-Send Guarded, Draft-Version Checked)
    // =========================================================================
    async function sendCurrentMessage() {
      if (ctx.sendPending || ctx.isComposing) return
      if (!ctx.hasActiveGroup() || !ctx.currentGroupKey || ctx.state.disbanded) return
      const text = dom.input.value.trim()
      if (!text) return

      const sentGroupKey = ctx.currentGroupKey
      const sentEpoch = ctx.groupEpoch
      const sentDraftVer = ctx.draftVersion
      if (ctx.pendingClientMsgVersion !== sentDraftVer || !ctx.pendingClientMsgId) {
        ctx.pendingClientMsgId = `cmsg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        ctx.pendingClientMsgVersion = sentDraftVer
      }
      const clientMessageId = ctx.pendingClientMsgId

      ctx.sendPending = true
      ctx.trustedInteracted = true
      ctx.syncComposerControls()

      try {
        const res = await ctx.pluginRequest('group.sendMessage', {
          text,
          clientMessageId,
          expectedGroupKey: sentGroupKey,
          groupDir: surface === 'editor' ? ctx.explicitGroupDir || undefined : undefined,
        })

        if (ctx.currentGroupKey === sentGroupKey && ctx.groupEpoch === sentEpoch) {
          if (ctx.draftVersion === sentDraftVer) {
            dom.input.value = ''
            ctx.draftVersion++
            ctx.pendingClientMsgId = null
            ctx.pendingClientMsgVersion = -1
            hideMentionPopup()
            ctx.runWithScrollPreserved(() => ctx.autoResizeInput())
          }
          ctx.followBottom = true
          if (res && res.state) ctx.applyState(res.state)
          else ctx.queueStateFetch(false)
        } else if (ctx.perGroupCache.has(sentGroupKey)) {
          const saved = ctx.perGroupCache.get(sentGroupKey)
          if (saved && saved.draftVersion === sentDraftVer) {
            saved.draft = ''
            saved.draftVersion++
          }
        }
      } catch (err) {
        const zh = ctx.isZhLang()
        ctx.showToast(
          (err && err.message) || (zh ? '消息发送失败，草稿已保留' : 'Failed to send message; draft preserved'),
          'error'
        )
        if (ctx.currentGroupKey === sentGroupKey) ctx.queueStateFetch(false)
      } finally {
        ctx.sendPending = false
        ctx.syncComposerControls()
      }
    }

    // =========================================================================
    // Decision Resolution (Lock Card, Spinner, Error Recovery & Re-Enable)
    // =========================================================================
    async function submitDecisionChoice(decisionId, choice) {
      if (!decisionId || !choice || !ctx.hasActiveGroup() || !ctx.currentGroupKey || ctx.state.disbanded) return
      const reqGroupKey = ctx.currentGroupKey
      const reqEpoch = ctx.groupEpoch
      const pendingKey = `${reqGroupKey}::${decisionId}`
      if (ctx.pendingDecisions.has(pendingKey)) return

      ctx.trustedInteracted = true
      ctx.pendingDecisions.set(pendingKey, choice)
      ctx.decisionErrors.delete(pendingKey)
      ctx.runWithScrollPreserved(() => ctx.syncStream())

      try {
        const res = await ctx.pluginRequest('group.resolveDecision', {
          decisionId,
          choice,
          expectedGroupKey: reqGroupKey,
          groupDir: surface === 'editor' ? ctx.explicitGroupDir || undefined : undefined,
        })
        ctx.pendingDecisions.delete(pendingKey)

        if (ctx.currentGroupKey === reqGroupKey && ctx.groupEpoch === reqEpoch) {
          const zh = ctx.isZhLang()
          if (res && res.state) {
            ctx.applyState(res.state)
            const actualDec = (res.state.decisions || []).find((d) => d.decision_id === decisionId)
            const winningChoice = (actualDec && actualDec.choice) || choice
            const gateStatus = resolveEffectiveGateSyncStatus(actualDec, res)
            if (gateStatus === 'failed') {
              ctx.showToast(
                zh ? `已记录「${winningChoice}」，但 Gate 同步失败` : `Recorded "${winningChoice}", but gate sync failed`,
                'error'
              )
            } else if (gateStatus === 'unknown') {
              ctx.showToast(
                zh ? `已记录「${winningChoice}」，Gate 同步状态待确认` : `Recorded "${winningChoice}"; gate sync status unconfirmed`,
                'error'
              )
            } else {
              ctx.showToast(zh ? `已确认：${winningChoice}` : `Resolved: ${winningChoice}`)
            }
          } else {
            await ctx.fetchStateNow(false)
            ctx.showToast(zh ? `已确认：${choice}` : `Resolved: ${choice}`)
          }
        }
      } catch (err) {
        ctx.pendingDecisions.delete(pendingKey)
        const zh = ctx.isZhLang()
        const errMsg = (err && err.message) || (zh ? '提交失败，请重试' : 'Submission failed; please retry')
        if (ctx.currentGroupKey === reqGroupKey && ctx.groupEpoch === reqEpoch) {
          ctx.decisionErrors.set(pendingKey, errMsg)
          ctx.showToast(errMsg, 'error')
          await ctx.fetchStateNow(false)
          ctx.runWithScrollPreserved(() => ctx.syncStream())
        }
      }
    }

    // =========================================================================
    // Search & Filter Lifecycle (Preserving Pre-Search Scroll Anchor)
    // =========================================================================
    function applyFilterChange() {
      ctx.resetFilterScroll = true
      if (ctx.hasActiveGroup()) {
        const didMutate = ctx.syncStream()
        ctx.applyScrollIntent({ kind: 'top' }, didMutate)
      }
    }

    function openSearchBar() {
      if (!ctx.hasActiveGroup()) return
      hideMentionPopup()
      ctx.closeMoreMenu(false)
      if (!ctx.filterState.open) {
        ctx.preSearchAnchor = {
          followBottom: ctx.followBottom,
          anchor: ctx.computeCurrentTopAnchor(),
          scrollTop: dom.stream.scrollTop,
        }
        ctx.runWithScrollPreserved(() => {
          ctx.filterState.open = true
          ctx.syncControlLabels()
        })
      } else {
        ctx.syncControlLabels()
      }
      dom.searchInput.focus()
      dom.searchInput.select()
    }

    function closeOrClearSearch(keepOpen) {
      const hadActiveFilter = ctx.isFiltering()
      ctx.filterState.query = ''
      ctx.filterState.mode = 'all'
      dom.searchInput.value = ''

      if (!keepOpen) ctx.filterState.open = false
      ctx.syncControlLabels()

      if (ctx.hasActiveGroup()) {
        if (!keepOpen && ctx.preSearchAnchor) {
          const saved = ctx.preSearchAnchor
          ctx.preSearchAnchor = null
          ctx.syncStream()
          if (saved.followBottom) {
            ctx.followBottom = true
            dom.stream.scrollTop = dom.stream.scrollHeight
          } else if (saved.anchor && ctx.msgNodes.has(saved.anchor.anchorId)) {
            ctx.followBottom = false
            ctx.applyScrollIntent({ kind: 'anchor', ...saved.anchor }, true)
          } else {
            dom.stream.scrollTop = saved.scrollTop
          }
          ctx.syncJumpPill()
          ctx.maybeMarkRead(false)
        } else if (hadActiveFilter) {
          ctx.resetFilterScroll = keepOpen
          const didMutate = ctx.syncStream()
          ctx.applyScrollIntent(keepOpen ? { kind: 'top' } : { kind: 'bottom' }, didMutate)
          ctx.maybeMarkRead(false)
        }
      }
    }

    Object.assign(ctx, {
      hasDuplicateMemberName,
      replaceInputRange,
      insertMentionMember,
      hideMentionPopup,
      renderMentionPopup,
      updateMentionFromCursor,
      sendCurrentMessage,
      submitDecisionChoice,
      applyFilterChange,
      openSearchBar,
      closeOrClearSearch,
    })
  }

  UI.bindComposer = bindComposer
})()
