(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { ICONS } = UI

  const DOM_POOL_LIMIT = 6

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

  function getMinMessageSeq(messages) {
    if (!Array.isArray(messages) || !messages.length) return null
    let min = null
    for (let i = 0; i < messages.length; i++) {
      const s = messages[i] && messages[i].seq
      if (Number.isSafeInteger(s) && (min === null || s < min)) min = s
    }
    return min
  }

  function bindHistory(ctx) {
    const { dom, orca, surface } = ctx

    function saveOutgoingGroupState(gk) {
      if (!gk) return
      ctx.perGroupCache.set(gk, {
        draft: dom.input.value,
        draftVersion: ctx.draftVersion,
        openDetails: new Set(ctx.openDetailsSet),
        pinnedOpen: Boolean(dom.pinned.open),
        filterState: { ...ctx.filterState },
        followBottom: ctx.followBottom,
        anchor: ctx.computeCurrentTopAnchor(),
        knownMessageIds: new Set(ctx.knownMessageIds),
        unseenMessageIds: new Set(ctx.unseenMessageIds),
        historyWindow: cloneHistoryWindow(ctx.historyWindow),
      })
    }

    function resetAllFloatingLayers() {
      ctx.hideMentionPopup()
      ctx.closeMoreMenu()
      if (ctx.modalOpen) ctx.closeDisbandModal(false)
      ctx.dismissExportBanner()
    }

    function switchGroupContext(nextGroupKey, nextSnap) {
      if (ctx.currentGroupKey) {
        saveOutgoingGroupState(ctx.currentGroupKey)
        // Park current group's already-rendered DOM nodes into a detached pool so switching back
        // is O(1) with zero DOM rebuild and zero SVG re-decode.
        const msgFrag = document.createDocumentFragment()
        while (dom.msgList.firstChild) msgFrag.appendChild(dom.msgList.firstChild)
        const memberFrag = document.createDocumentFragment()
        while (dom.drawerMembers.firstChild) memberFrag.appendChild(dom.drawerMembers.firstChild)
        ctx.groupDomPool.delete(ctx.currentGroupKey)
        ctx.groupDomPool.set(ctx.currentGroupKey, {
          msgFrag,
          msgNodes: new Map(ctx.msgNodes),
          memberFrag,
          memberNodes: new Map(ctx.memberNodes),
        })
        if (ctx.groupDomPool.size > DOM_POOL_LIMIT) {
          const oldestKey = ctx.groupDomPool.keys().next().value
          if (oldestKey) ctx.groupDomPool.delete(oldestKey)
        }
      }
      ctx.groupEpoch++
      resetAllFloatingLayers()

      ctx.msgNodes.clear()
      dom.msgList.replaceChildren()
      ctx.memberNodes.clear()
      dom.drawerMembers.replaceChildren()
      ctx.headerSig = ''
      ctx.pinnedSig = ''
      ctx.presenceSig = ''
      ctx.drawerMetaSig = ''
      ctx.emptySig = ''
      ctx.preSearchAnchor = null
      ctx.resetFilterScroll = false
      ctx.markReadInFlightSeq = 0
      ctx.markReadQueuedSeq = 0
      ctx.pendingClientMsgId = null
      ctx.pendingClientMsgVersion = -1

      ctx.currentGroupKey = nextGroupKey

      if (nextGroupKey && ctx.groupDomPool.has(nextGroupKey)) {
        const pooled = ctx.groupDomPool.get(nextGroupKey)
        ctx.groupDomPool.delete(nextGroupKey)
        dom.msgList.appendChild(pooled.msgFrag)
        for (const [id, entry] of pooled.msgNodes.entries()) ctx.msgNodes.set(id, entry)
        dom.drawerMembers.appendChild(pooled.memberFrag)
        for (const [id, entry] of pooled.memberNodes.entries()) ctx.memberNodes.set(id, entry)
      }

      if (!nextGroupKey) {
        dom.input.value = ''
        ctx.draftVersion = 0
        ctx.openDetailsSet = new Set()
        ctx.pinnedOpen = false
        ctx.filterState = { open: false, query: '', mode: 'all' }
        dom.searchInput.value = ''
        ctx.followBottom = true
        ctx.knownMessageIds = new Set()
        ctx.unseenMessageIds = new Set()
        ctx.historyWindow = createEmptyHistoryWindow()
        dom.loadMoreWrap.hidden = true
        ctx.autoResizeInput()
        return
      }

      if (nextSnap && typeof nextSnap.lastReadSeq === 'number' && Number.isFinite(nextSnap.lastReadSeq)) {
        const prevAck = ctx.lastAckedSeqByGroup.get(nextGroupKey) || 0
        if (nextSnap.lastReadSeq > prevAck) {
          ctx.lastAckedSeqByGroup.set(nextGroupKey, nextSnap.lastReadSeq)
        }
      }

      const cached = ctx.perGroupCache.get(nextGroupKey)
      const editorVs = !cached ? ctx.restoreEditorViewStateIfAvailable(nextGroupKey) : null
      const msgs = (nextSnap && Array.isArray(nextSnap.messages)) ? nextSnap.messages : []
      const byId = new Map(((nextSnap && nextSnap.members) || []).map((m) => [m.id, m]))

      if (cached) {
        dom.input.value = cached.draft || ''
        ctx.draftVersion = cached.draftVersion || 0
        ctx.openDetailsSet = new Set(cached.openDetails)
        ctx.pinnedOpen = Boolean(cached.pinnedOpen)
        ctx.filterState = { ...cached.filterState }
        dom.searchInput.value = ctx.filterState.query
        ctx.followBottom = cached.followBottom !== false
        ctx.knownMessageIds = new Set(cached.knownMessageIds)
        ctx.unseenMessageIds = new Set(cached.unseenMessageIds)
        ctx.historyWindow = cached.historyWindow ? cloneHistoryWindow(cached.historyWindow) : createEmptyHistoryWindow()
      } else {
        dom.input.value = ''
        ctx.draftVersion = 0
        ctx.openDetailsSet = new Set(editorVs && Array.isArray(editorVs.openDetails) ? editorVs.openDetails : [])
        ctx.pinnedOpen = Boolean(editorVs && editorVs.pinnedOpen)
        if (editorVs && typeof editorVs.drawerOpen === 'boolean') {
          ctx.drawerOpen = editorVs.drawerOpen
        }
        ctx.filterState = { open: false, query: '', mode: 'all' }
        dom.searchInput.value = ''
        ctx.followBottom = editorVs ? editorVs.followBottom !== false : true
        ctx.knownMessageIds = new Set()
        ctx.unseenMessageIds = new Set()
        ctx.historyWindow = createEmptyHistoryWindow()

        const lastRead = (nextSnap && typeof nextSnap.lastReadSeq === 'number') ? nextSnap.lastReadSeq : null
        for (let i = 0; i < msgs.length; i++) {
          const m = msgs[i]
          ctx.knownMessageIds.add(m.id)
          if (lastRead !== null && typeof m.seq === 'number' && m.seq > lastRead) {
            const sender = byId.get(m.from || '')
            const isBoss = (sender && sender.role === 'boss') || m.from === 'boss'
            if (!isBoss && (m.type === 'message' || m.type === 'decision')) {
              ctx.unseenMessageIds.add(m.id)
            }
          }
        }
      }
      ctx.autoResizeInput()
    }

    function upsertMessageIntoHistory(m) {
      if (!m || !m.id) return
      const hw = ctx.historyWindow
      if (Number.isSafeInteger(m.seq)) {
        if (hw.idToSeq.has(m.id)) {
          const oldSeq = hw.idToSeq.get(m.id)
          if (oldSeq !== m.seq) hw.bySeq.delete(oldSeq)
        }
        if (hw.bySeq.has(m.seq)) {
          const prev = hw.bySeq.get(m.seq)
          if (prev && prev.id !== m.id) hw.idToSeq.delete(prev.id)
        }
        hw.bySeq.set(m.seq, m)
        hw.idToSeq.set(m.id, m.seq)
      } else {
        hw.noSeqById.set(m.id, m)
      }
    }

    function recomputeHistoryBounds() {
      const hw = ctx.historyWindow
      let min = null
      let max = null
      for (const s of hw.bySeq.keys()) {
        if (min === null || s < min) min = s
        if (max === null || s > max) max = s
      }
      hw.minSeq = min
      hw.maxSeq = max
    }

    function buildMergedHistoryMessages() {
      const hw = ctx.historyWindow
      const seqList = Array.from(hw.bySeq.values())
      seqList.sort((a, b) => a.seq - b.seq)
      if (hw.noSeqById.size > 0) {
        for (const extra of hw.noSeqById.values()) {
          seqList.push(extra)
        }
      }
      return seqList
    }

    function computeEffectiveHasMore() {
      const hw = ctx.historyWindow
      return Boolean(hw.serverHasMoreBeforeMin && Number.isSafeInteger(hw.minSeq) && hw.minSeq > 1)
    }

    function mergePaginatedHistory(snap) {
      if (!snap || !Array.isArray(snap.messages)) return
      const hw = ctx.historyWindow
      const incoming = snap.messages
      const snapEarliest = Number.isSafeInteger(snap.earliestLoadedSeq)
        ? snap.earliestLoadedSeq
        : getMinMessageSeq(incoming)

      if (!hw.initialized) {
        for (let i = 0; i < incoming.length; i++) upsertMessageIntoHistory(incoming[i])
        recomputeHistoryBounds()
        if (hw.minSeq === null && Number.isSafeInteger(snapEarliest)) hw.minSeq = snapEarliest
        hw.serverHasMoreBeforeMin = Boolean(snap.hasMoreMessages) && Number.isSafeInteger(hw.minSeq) && hw.minSeq > 1
        hw.initialized = true
      } else {
        const prevMin = hw.minSeq
        const prevMax = hw.maxSeq
        // Guard only against a non-overlapping >700 KiB jump where trimmed messages exist in (prevMax, snapEarliest)
        const hasUnloadedMidGap =
          Boolean(snap.hasMoreMessages) &&
          Number.isSafeInteger(snapEarliest) &&
          Number.isSafeInteger(prevMax) &&
          snapEarliest > prevMax

        if (hasUnloadedMidGap) {
          hw.bySeq.clear()
          hw.idToSeq.clear()
          hw.noSeqById.clear()
          for (let i = 0; i < incoming.length; i++) upsertMessageIntoHistory(incoming[i])
          recomputeHistoryBounds()
          hw.serverHasMoreBeforeMin = Boolean(snap.hasMoreMessages) && Number.isSafeInteger(hw.minSeq) && hw.minSeq > 1
        } else {
          // Merge incoming tail with all previously loaded messages by seq/id
          for (let i = 0; i < incoming.length; i++) upsertMessageIntoHistory(incoming[i])
          recomputeHistoryBounds()
          if (!Number.isSafeInteger(hw.minSeq) || hw.minSeq <= 1) {
            hw.serverHasMoreBeforeMin = false
          } else if (prevMin === null || (Number.isSafeInteger(snapEarliest) && snapEarliest <= prevMin)) {
            hw.serverHasMoreBeforeMin = Boolean(snap.hasMoreMessages)
          }
        }
      }

      snap.messages = buildMergedHistoryMessages()
      snap.earliestLoadedSeq = hw.minSeq
      snap.hasMoreMessages = computeEffectiveHasMore()
    }

    function syncLoadMoreButton() {
      const canShow = ctx.hasActiveGroup() && !dom.msgList.hidden && computeEffectiveHasMore()
      if (!canShow) {
        dom.loadMoreWrap.hidden = true
        return
      }
      const zh = ctx.isZhLang()
      dom.loadMoreWrap.hidden = false
      dom.btnLoadMore.disabled = Boolean(ctx.historyWindow.loading)
      dom.btnLoadMore.innerHTML = ctx.historyWindow.loading
        ? `${ICONS.loader}<span>${zh ? '正在加载更早消息…' : 'Loading earlier messages…'}</span>`
        : `<span>${zh ? '加载更早消息' : 'Load earlier messages'}</span>`
    }

    async function loadEarlierMessages() {
      if (!ctx.hasActiveGroup() || !ctx.currentGroupKey || !orca || !orca.plugin) return
      const hw = ctx.historyWindow
      if (hw.loading || !computeEffectiveHasMore()) return
      const beforeSeq = hw.minSeq
      if (!Number.isSafeInteger(beforeSeq) || beforeSeq <= 1) {
        hw.serverHasMoreBeforeMin = false
        syncLoadMoreButton()
        return
      }

      const reqGroupKey = ctx.currentGroupKey
      const reqEpoch = ctx.groupEpoch
      const reqDir = surface === 'editor' ? ctx.explicitGroupDir : undefined

      ctx.trustedInteracted = true
      hw.loading = true
      syncLoadMoreButton()

      try {
        const pageSnap = await ctx.pluginRequest('group.getState', {
          groupDir: reqDir || undefined,
          beforeSeq,
          includeAvatars: false,
        })
        if (ctx.currentGroupKey !== reqGroupKey || ctx.groupEpoch !== reqEpoch || !ctx.state) return
        if (!pageSnap || pageSnap.groupKey !== reqGroupKey) {
          hw.loading = false
          syncLoadMoreButton()
          return
        }

        const pageMsgs = (pageSnap && Array.isArray(pageSnap.messages)) ? pageSnap.messages : []
        const topAnchor = ctx.computeCurrentTopAnchor()
        const prevScrollHeight = dom.stream.scrollHeight
        const prevScrollTop = dom.stream.scrollTop
        const prevMin = hw.minSeq

        for (let i = 0; i < pageMsgs.length; i++) {
          const m = pageMsgs[i]
          if (m && m.id) {
            upsertMessageIntoHistory(m)
            ctx.knownMessageIds.add(m.id)
          }
        }
        recomputeHistoryBounds()

        const newMin = hw.minSeq
        hw.loading = false
        if (pageMsgs.length === 0 || !Number.isSafeInteger(newMin) || newMin <= 1 || (prevMin !== null && newMin >= prevMin)) {
          hw.serverHasMoreBeforeMin = false
        } else {
          hw.serverHasMoreBeforeMin = Boolean(pageSnap && pageSnap.hasMoreMessages)
        }

        ctx.state.messages = buildMergedHistoryMessages()
        ctx.state.earliestLoadedSeq = hw.minSeq
        ctx.state.hasMoreMessages = computeEffectiveHasMore()

        const didMutate = ctx.syncStream()
        syncLoadMoreButton()

        // Preserve exact reading position after prepending older messages above
        if (topAnchor && ctx.msgNodes.has(topAnchor.anchorId)) {
          const streamRect = dom.stream.getBoundingClientRect()
          if (streamRect.height > 0 && topAnchor.mode === 'rect') {
            ctx.applyScrollIntent({ kind: 'anchor', ...topAnchor }, didMutate)
          } else {
            const addedHeight = dom.stream.scrollHeight - prevScrollHeight
            if (addedHeight > 0) dom.stream.scrollTop = prevScrollTop + addedHeight
          }
        } else {
          const addedHeight = dom.stream.scrollHeight - prevScrollHeight
          if (addedHeight > 0) dom.stream.scrollTop = prevScrollTop + addedHeight
        }
        ctx.syncJumpPill()
      } catch (err) {
        hw.loading = false
        syncLoadMoreButton()
        const zh = ctx.isZhLang()
        ctx.showToast((err && err.message) || (zh ? '加载更早消息失败' : 'Failed to load earlier messages'), 'error')
      }
    }

    Object.assign(ctx, {
      saveOutgoingGroupState,
      resetAllFloatingLayers,
      switchGroupContext,
      mergePaginatedHistory,
      syncLoadMoreButton,
      loadEarlierMessages,
    })
  }

  Object.assign(UI, { createEmptyHistoryWindow, bindHistory })
})()
