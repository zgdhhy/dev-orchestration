(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})

  function stripUndefined(val) {
    if (Array.isArray(val)) return val.map(stripUndefined)
    if (!val || typeof val !== 'object') return val
    const out = {}
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) out[k] = stripUndefined(v)
    }
    return out
  }

  function isHiddenStyle(st) {
    if (!st) return false
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') {
      return true
    }
    return st.opacity !== '' && st.opacity !== undefined && Number(st.opacity) === 0
  }

  function bindScroll(ctx) {
    const { dom, orca, root, surface } = ctx

    // =========================================================================
    // Editor ViewState Persistence (Scroll Anchor + Open Details <= 16,384 chars)
    // =========================================================================
    function restoreEditorViewStateIfAvailable(gk) {
      if (surface !== 'editor' || !orca || !orca.document || !('getViewState' in orca.document)) return null
      try {
        const vs = orca.document.getViewState()
        if (vs && typeof vs === 'object' && vs.groupKey === gk) return vs
      } catch {
        // Ignore unsupported viewState reads
      }
      return null
    }

    function persistEditorViewState() {
      if (surface !== 'editor' || !ctx.currentGroupKey || !orca || !orca.document || !('setViewState' in orca.document)) {
        return
      }
      try {
        const anchor = computeCurrentTopAnchor()
        const payload = {
          groupKey: ctx.currentGroupKey,
          followBottom: ctx.followBottom,
          anchorId: anchor ? anchor.anchorId : null,
          anchorOffset: anchor && Number.isFinite(anchor.relTop) ? Math.round(anchor.relTop) : 0,
          pinnedOpen: Boolean(dom.pinned.open),
          drawerOpen: Boolean(ctx.drawerOpen),
          openDetails: Array.from(ctx.openDetailsSet).slice(0, 48),
        }
        const serialized = JSON.stringify(payload)
        if (serialized.length <= 12000 && serialized !== ctx.lastSavedEditorViewJson) {
          ctx.lastSavedEditorViewJson = serialized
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
      return Math.max(0, dom.stream.scrollHeight - dom.stream.scrollTop - dom.stream.clientHeight)
    }

    function isAtBottom() {
      if (dom.stream.clientHeight === 0 && dom.stream.scrollHeight === 0) {
        return ctx.followBottom
      }
      return getDistanceFromBottom() <= 44 || (ctx.sentinelIntersecting && getDistanceFromBottom() <= 72)
    }

    function hasActiveStreamSelection() {
      if (typeof window.getSelection !== 'function') return false
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.anchorNode) return false
      return dom.stream.contains(sel.anchorNode)
    }

    function computeCurrentTopAnchor() {
      const streamRect = dom.stream.getBoundingClientRect()
      const useOffsetFallback = streamRect.height === 0 && dom.stream.scrollHeight > 0
      const scrollTop = dom.stream.scrollTop
      const children = dom.msgList.children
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
      if (ctx.resetFilterScroll) return { kind: 'top' }
      if (ctx.isFiltering()) {
        const topAnchor = computeCurrentTopAnchor()
        return topAnchor ? { kind: 'anchor', ...topAnchor } : { kind: 'keep', scrollTop: dom.stream.scrollTop }
      }
      if (ctx.followBottom && isAtBottom() && !hasActiveStreamSelection()) {
        return { kind: 'bottom' }
      }
      const topAnchor = computeCurrentTopAnchor()
      return topAnchor ? { kind: 'anchor', ...topAnchor } : { kind: 'keep', scrollTop: dom.stream.scrollTop }
    }

    function applyScrollIntent(intent, didMutate) {
      if (ctx.resetFilterScroll) {
        ctx.resetFilterScroll = false
        dom.stream.scrollTop = 0
        syncJumpPill()
        return
      }
      if (!didMutate || !intent) {
        syncJumpPill()
        return
      }
      if (intent.kind === 'bottom') {
        dom.stream.scrollTop = dom.stream.scrollHeight
        ctx.followBottom = true
      } else if (intent.kind === 'anchor' && intent.anchorId && ctx.msgNodes.has(intent.anchorId)) {
        const node = ctx.msgNodes.get(intent.anchorId).el
        if (!node.hidden) {
          const newRel = intent.mode === 'offset'
            ? node.offsetTop - dom.stream.scrollTop
            : node.getBoundingClientRect().top - dom.stream.getBoundingClientRect().top
          const delta = newRel - intent.relTop
          if (Math.abs(delta) > 0.5) dom.stream.scrollTop += delta
        }
      } else if (intent.kind === 'top') {
        dom.stream.scrollTop = 0
      }
      syncJumpPill()
    }

    function runWithScrollPreserved(mutatorFn) {
      const intent = captureScrollIntent()
      mutatorFn()
      applyScrollIntent(intent, true)
    }

    function syncJumpPill() {
      if (!ctx.hasActiveGroup() || ctx.mentionState.active) {
        dom.btnJump.hidden = true
        return
      }
      const unreadCnt = ctx.unseenMessageIds.size
      const awayFromBottom = !ctx.followBottom && getDistanceFromBottom() > 56
      if (unreadCnt === 0 && !awayFromBottom) {
        dom.btnJump.hidden = true
        return
      }
      const zh = ctx.isZhLang()
      dom.btnJump.hidden = false
      dom.btnJump.classList.toggle('has-unread', unreadCnt > 0)
      if (unreadCnt > 0) {
        dom.jumpTxt.textContent = zh
          ? `${unreadCnt} 条新消息`
          : `${unreadCnt} new ${unreadCnt === 1 ? 'message' : 'messages'}`
      } else {
        dom.jumpTxt.textContent = zh ? '回到最新' : 'Jump to latest'
      }
    }

    function isElementCssVisible(startEl) {
      if (!startEl) return false
      const canCompute = typeof window.getComputedStyle === 'function'
      let cur = startEl
      while (cur && cur.nodeType === 1) {
        if (cur.hidden) return false
        if (typeof cur.hasAttribute === 'function' && cur.hasAttribute('inert')) return false
        if (isHiddenStyle(cur.style)) return false
        if (canCompute) {
          let cs = null
          try {
            cs = window.getComputedStyle(cur)
          } catch {
            cs = null
          }
          if (isHiddenStyle(cs)) return false
        }
        cur = cur.parentElement
      }
      return true
    }

    function isPanelActuallyVisible() {
      if (document.hidden || document.visibilityState === 'hidden') return false
      if (!root || !dom.stream) return false
      if (dom.stream.clientWidth <= 0 || dom.stream.clientHeight <= 0) return false
      return isElementCssVisible(root) && isElementCssVisible(dom.stream)
    }

    function isGenuinelyVisibleForRead() {
      if (!ctx.hasActiveGroup() || !ctx.currentGroupKey || !ctx.state) return false
      if (!isPanelActuallyVisible()) return false
      if (ctx.modalOpen || ctx.isFiltering()) return false
      const hasFocus = typeof document.hasFocus === 'function' ? document.hasFocus() : false
      if (!hasFocus && !ctx.trustedInteracted) return false
      return isAtBottom()
    }

    function getHighestDisplayedSeq() {
      if (!ctx.state || !Array.isArray(ctx.state.messages)) return 0
      let maxSeq = 0
      for (let i = 0; i < ctx.state.messages.length; i++) {
        const s = ctx.state.messages[i].seq
        if (Number.isSafeInteger(s) && s > maxSeq) maxSeq = s
      }
      if (maxSeq === 0 && Number.isSafeInteger(ctx.state.last_seq) && ctx.state.last_seq > 0) {
        maxSeq = ctx.state.last_seq
      }
      return maxSeq
    }

    function pluginRequest(name, input) {
      return orca.plugin.request(name, input === undefined ? {} : stripUndefined(input))
    }

    function sendMarkReadRpc(gk, seq) {
      if (!orca || !orca.plugin || typeof orca.plugin.request !== 'function') return
      if (!Number.isSafeInteger(seq) || seq < 0) return
      if (!isPanelActuallyVisible()) return
      const targetGroupDir = (surface === 'editor' ? ctx.explicitGroupDir : (ctx.state && ctx.state.group_dir)) || undefined
      ctx.markReadInFlightSeq = seq
      pluginRequest('group.markRead', { seq, groupKey: gk, groupDir: targetGroupDir })
        .then(() => {
          const cur = ctx.lastAckedSeqByGroup.get(gk) || 0
          if (seq > cur) ctx.lastAckedSeqByGroup.set(gk, seq)
        })
        .catch(() => {
          // Will naturally retry on next user scroll/focus/jump interaction
        })
        .finally(() => {
          ctx.markReadInFlightSeq = 0
          if (Number.isSafeInteger(ctx.markReadQueuedSeq) && ctx.markReadQueuedSeq > seq && ctx.currentGroupKey === gk && isPanelActuallyVisible()) {
            const nextSeq = ctx.markReadQueuedSeq
            ctx.markReadQueuedSeq = 0
            sendMarkReadRpc(gk, nextSeq)
          } else {
            ctx.markReadQueuedSeq = 0
          }
        })
    }

    function maybeMarkRead(forceFromUserJump) {
      if (!ctx.hasActiveGroup() || !ctx.currentGroupKey || !ctx.state) return
      if (!isPanelActuallyVisible()) return
      if (!forceFromUserJump && !isGenuinelyVisibleForRead()) return
      if (ctx.isFiltering()) return

      if (ctx.unseenMessageIds.size > 0) {
        ctx.unseenMessageIds.clear()
        syncJumpPill()
      }

      const rawLastSeq = Number.isSafeInteger(ctx.state.last_seq) && ctx.state.last_seq >= 0 ? ctx.state.last_seq : 0
      const targetSeq = Math.max(getHighestDisplayedSeq(), rawLastSeq)
      if (!Number.isSafeInteger(targetSeq) || targetSeq <= 0) return

      const prevAcked = ctx.lastAckedSeqByGroup.get(ctx.currentGroupKey) || 0
      if (targetSeq <= prevAcked) return

      if (ctx.markReadInFlightSeq > 0) {
        if (targetSeq > ctx.markReadInFlightSeq && targetSeq > ctx.markReadQueuedSeq) {
          ctx.markReadQueuedSeq = targetSeq
        }
        return
      }
      sendMarkReadRpc(ctx.currentGroupKey, targetSeq)
    }

    Object.assign(ctx, {
      restoreEditorViewStateIfAvailable,
      persistEditorViewState,
      getDistanceFromBottom,
      isAtBottom,
      hasActiveStreamSelection,
      computeCurrentTopAnchor,
      captureScrollIntent,
      applyScrollIntent,
      runWithScrollPreserved,
      syncJumpPill,
      isElementCssVisible,
      isPanelActuallyVisible,
      isGenuinelyVisibleForRead,
      getHighestDisplayedSeq,
      maybeMarkRead,
      pluginRequest,
      sendMarkReadRpc,
    })
  }

  Object.assign(UI, { stripUndefined, isHiddenStyle, bindScroll })
})()
