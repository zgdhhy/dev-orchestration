(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})

  function bindEvents(ctx) {
    const { dom, surface } = ctx

    const markTrusted = (e) => {
      if (!e || e.isTrusted !== false) ctx.trustedInteracted = true
    }
    window.addEventListener('pointerdown', markTrusted, { passive: true })
    window.addEventListener('wheel', markTrusted, { passive: true })
    window.addEventListener('focus', () => {
      ctx.trustedInteracted = true
      ctx.maybeMarkRead(false)
    })
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) ctx.maybeMarkRead(false)
    })
    window.addEventListener('resize', () => {
      ctx.syncDrawerVisibility()
      ctx.syncGroupsPaneVisibility()
    })

    dom.stream.addEventListener('scroll', () => {
      const atBot = ctx.getDistanceFromBottom() <= 44
      ctx.followBottom = atBot
      if (atBot) ctx.maybeMarkRead(false)
      ctx.syncJumpPill()
      ctx.persistEditorViewState()
    }, { passive: true })

    if (typeof window.IntersectionObserver === 'function') {
      const io = new window.IntersectionObserver(
        (entries) => {
          for (let i = 0; i < entries.length; i++) {
            ctx.sentinelIntersecting = entries[i].isIntersecting
          }
          if (ctx.sentinelIntersecting) ctx.maybeMarkRead(false)
          ctx.syncJumpPill()
        },
        { root: dom.stream, threshold: 0 }
      )
      io.observe(dom.sentinel)
    }

    dom.stream.addEventListener('click', (e) => {
      const target = e.target
      if (!target || typeof target.closest !== 'function') return

      const copyBtn = target.closest('[data-copy-code]')
      if (copyBtn) {
        const block = copyBtn.closest('.md-code-block')
        const codeEl = block && block.querySelector('pre code')
        const rawCode = codeEl ? codeEl.textContent || '' : ''
        const zh = ctx.isZhLang()
        if (rawCode && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(rawCode).then(() => {
            copyBtn.textContent = zh ? '已复制' : 'Copied'
            setTimeout(() => { copyBtn.textContent = zh ? '复制' : 'Copy' }, 1400)
          }).catch(() => {
            ctx.showToast(zh ? '复制失败' : 'Copy failed', 'error')
          })
        }
        return
      }

      const emptyBtn = target.closest('[data-empty-act]')
      if (emptyBtn) {
        if (emptyBtn.getAttribute('data-empty-act') === 'retry') void ctx.retryLoad()
        return
      }

      const decBtn = target.closest('.decision-btn')
      if (decBtn && !decBtn.disabled) {
        void ctx.submitDecisionChoice(decBtn.getAttribute('data-decision-id'), decBtn.getAttribute('data-choice'))
        return
      }

      const mentionTrigger = target.closest('[data-member-id]')
      if (mentionTrigger && !mentionTrigger.disabled && ctx.state && Array.isArray(ctx.state.members)) {
        const memberId = mentionTrigger.getAttribute('data-member-id')
        const member = ctx.state.members.find((m) => m.id === memberId)
        if (member && member.role !== 'boss') ctx.insertMentionMember(member)
      }
    })

    dom.msgList.addEventListener('toggle', (e) => {
      const det = e.target
      if (det && det.tagName === 'DETAILS') {
        const key = det.getAttribute('data-detail-key')
        if (key) {
          if (det.open) ctx.openDetailsSet.add(key)
          else ctx.openDetailsSet.delete(key)
          ctx.persistEditorViewState()
        }
      }
    }, true)

    dom.pinned.addEventListener('toggle', () => {
      ctx.pinnedOpen = Boolean(dom.pinned.open)
      ctx.pinnedTouchedByUser = true
      ctx.persistEditorViewState()
    })

    dom.btnLoadMore.addEventListener('click', () => void ctx.loadEarlierMessages())

    dom.btnJump.addEventListener('click', () => {
      ctx.trustedInteracted = true
      ctx.followBottom = true
      ctx.unseenMessageIds.clear()
      dom.stream.scrollTop = dom.stream.scrollHeight
      ctx.syncJumpPill()
      ctx.maybeMarkRead(true)
    })

    dom.presence.addEventListener('click', () => {
      ctx.runWithScrollPreserved(() => {
        ctx.drawerOpen = true
        ctx.syncDrawerVisibility()
      })
      ctx.persistEditorViewState()
    })

    dom.drawerMembers.addEventListener('click', (e) => {
      const tile = e.target && e.target.closest ? e.target.closest('[data-member-tile]') : null
      if (!tile) return
      const mId = tile.getAttribute('data-member-tile')
      if (!mId) return
      ctx.selectedMemberId = mId
      ctx.syncDrawer()
    })

    dom.drawerDetail.addEventListener('click', async (e) => {
      const target = e.target
      if (!target || typeof target.closest !== 'function') return

      const mentionBtn = target.closest('[data-act-mention-id]')
      if (mentionBtn && !mentionBtn.disabled && ctx.state) {
        const mId = mentionBtn.getAttribute('data-act-mention-id')
        const member = (ctx.state.members || []).find((m) => m.id === mId)
        if (member) {
          if (ctx.isNarrowViewport()) {
            ctx.drawerOpen = false
            ctx.syncDrawerVisibility()
          }
          ctx.insertMentionMember(member)
        }
        return
      }

      const focusBtn = target.closest('[data-act-focus-id]')
      if (focusBtn && !focusBtn.disabled && ctx.hasActiveGroup()) {
        const mId = focusBtn.getAttribute('data-act-focus-id')
        const zh = ctx.isZhLang()
        try {
          const res = await ctx.pluginRequest('group.focusMember', {
            memberId: mId,
            expectedGroupKey: ctx.currentGroupKey,
            groupDir: ctx.getEffectiveGroupDir(),
          })
          if (!res || !res.focused) {
            ctx.showToast((res && res.reason) || (zh ? '未关联活跃终端' : 'No active linked terminal'), 'error')
          }
        } catch (err) {
          ctx.showToast((err && err.message) || (zh ? '无法定位成员终端' : 'Unable to focus terminal'), 'error')
        }
      }
    })

    dom.popup.addEventListener('mousedown', (e) => {
      const item = e.target && e.target.closest ? e.target.closest('[data-mention-idx]') : null
      if (!item) return
      e.preventDefault()
      const chosen = ctx.mentionState.matches[Number(item.getAttribute('data-mention-idx'))]
      if (chosen) ctx.insertMentionMember(chosen)
    })

    dom.input.addEventListener('compositionstart', () => {
      ctx.isComposing = true
    })
    dom.input.addEventListener('compositionend', () => {
      ctx.isComposing = false
      ctx.runWithScrollPreserved(() => ctx.autoResizeInput())
      ctx.syncComposerControls()
      ctx.updateMentionFromCursor()
    })
    dom.input.addEventListener('input', () => {
      ctx.draftVersion++
      ctx.runWithScrollPreserved(() => ctx.autoResizeInput())
      ctx.syncComposerControls()
      if (!ctx.isComposing) ctx.updateMentionFromCursor()
    })
    dom.input.addEventListener('click', () => {
      if (!ctx.isComposing) ctx.updateMentionFromCursor()
    })
    dom.input.addEventListener('keyup', (e) => {
      if (ctx.isImeEvent(e)) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        ctx.updateMentionFromCursor()
      }
    })

    dom.input.addEventListener('keydown', (e) => {
      ctx.trustedInteracted = true
      if (ctx.isImeEvent(e)) return

      if (ctx.mentionState.active && ctx.mentionState.matches.length) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const len = ctx.mentionState.matches.length
          ctx.mentionState.index = (ctx.mentionState.index + (e.key === 'ArrowDown' ? 1 : len - 1)) % len
          ctx.renderMentionPopup()
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          const chosen = ctx.mentionState.matches[ctx.mentionState.index]
          if (chosen) ctx.insertMentionMember(chosen)
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          ctx.hideMentionPopup()
          return
        }
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (e.repeat) return
        void ctx.sendCurrentMessage()
      }
    })

    dom.btnQuickMention.addEventListener('click', () => {
      if (dom.input.disabled) return
      const pos = typeof dom.input.selectionStart === 'number' ? dom.input.selectionStart : dom.input.value.length
      const end = typeof dom.input.selectionEnd === 'number' ? dom.input.selectionEnd : pos
      const before = dom.input.value.slice(0, pos)
      const prefix = before.length > 0 && !/[\s\n]$/.test(before) ? ' @' : '@'
      ctx.replaceInputRange(prefix, pos, end)
      ctx.draftVersion++
      ctx.autoResizeInput()
      dom.input.focus()
      ctx.updateMentionFromCursor()
    })

    dom.send.addEventListener('click', () => void ctx.sendCurrentMessage())

    dom.btnDrawer.addEventListener('click', () => {
      ctx.runWithScrollPreserved(() => {
        ctx.drawerOpen = !ctx.drawerOpen
        ctx.syncDrawerVisibility()
      })
      ctx.persistEditorViewState()
    })
    dom.btnDrawerClose.addEventListener('click', () => {
      if (!ctx.drawerOpen) return
      ctx.runWithScrollPreserved(() => {
        ctx.drawerOpen = false
        ctx.syncDrawerVisibility()
      })
      ctx.persistEditorViewState()
      dom.btnDrawer.focus()
    })
    dom.drawerBackdrop.addEventListener('click', () => {
      if (!ctx.drawerOpen) return
      ctx.drawerOpen = false
      ctx.syncDrawerVisibility()
      ctx.persistEditorViewState()
    })

    if (dom.btnWide) {
      dom.btnWide.addEventListener('click', async () => {
        if (!ctx.hasActiveGroup()) return
        const zh = ctx.isZhLang()
        try {
          const res = await ctx.pluginRequest('group.openMainTab', {
            expectedGroupKey: ctx.currentGroupKey,
            groupDir: ctx.getEffectiveGroupDir(),
          })
          if (!res || !res.opened) {
            ctx.showToast((res && res.reason) || (zh ? '无法打开宽屏标签页' : 'Unable to open wide tab'), 'error')
          }
        } catch (err) {
          ctx.showToast((err && err.message) || (zh ? '无法打开宽屏标签页' : 'Unable to open wide tab'), 'error')
        }
      })
    }

    dom.btnGroups.addEventListener('click', () => {
      ctx.groupsPaneOpen = !ctx.groupsPaneOpen
      ctx.syncGroupsPaneVisibility()
      if (ctx.groupsPaneOpen) void ctx.fetchProjectGroups(false)
    })
    dom.btnGroupsClose.addEventListener('click', () => {
      ctx.groupsPaneOpen = false
      ctx.syncGroupsPaneVisibility()
    })
    dom.groupsList.addEventListener('click', (e) => {
      const row = e.target && e.target.closest ? e.target.closest('[data-group-dir]') : null
      if (row) {
        void ctx.selectProjectGroup(
          row.getAttribute('data-group-dir'),
          row.getAttribute('data-is-primary') === '1'
        )
      }
    })
    dom.groupsList.addEventListener('keydown', (e) => {
      const row = e.target && e.target.closest ? e.target.closest('[data-group-dir]') : null
      if (row && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault()
        void ctx.selectProjectGroup(
          row.getAttribute('data-group-dir'),
          row.getAttribute('data-is-primary') === '1'
        )
      }
    })

    dom.title.addEventListener('click', () => ctx.startHeaderRename())
    dom.title.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        ctx.startHeaderRename()
      }
    })
    dom.inlineRenameInput.addEventListener('blur', () => void ctx.commitHeaderRename())
    dom.inlineRenameInput.addEventListener('keydown', (e) => {
      if (ctx.isImeEvent(e)) return
      if (e.key === 'Enter') {
        e.preventDefault()
        dom.inlineRenameInput.blur()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        ctx.cancelHeaderRename()
      }
    })

    dom.btnMore.addEventListener('click', () => {
      if (ctx.moreMenuOpen) ctx.closeMoreMenu(false)
      else ctx.openMoreMenu()
    })
    dom.menuExportHtml.addEventListener('click', () => ctx.handleUserExportClick('html'))
    dom.menuExportMd.addEventListener('click', () => ctx.handleUserExportClick('markdown'))
    dom.menuDisband.addEventListener('click', () => ctx.openDisbandModal())

    dom.btnExportSaveNow.addEventListener('click', () => {
      if (ctx.readyExportEntry) ctx.invokeSaveAsSync(ctx.readyExportEntry)
    })
    dom.btnExportBannerClose.addEventListener('click', () => ctx.dismissExportBanner())

    dom.btnModalExport.addEventListener('click', () => ctx.handleUserExportClick('html'))
    dom.btnModalCancel.addEventListener('click', () => ctx.closeDisbandModal(true))
    dom.btnModalConfirm.addEventListener('click', () => void ctx.confirmDisbandGroup())
    dom.modal.addEventListener('mousedown', (e) => {
      if (e.target === dom.modal && !ctx.disbandPending) {
        e.preventDefault()
        ctx.closeDisbandModal(true)
      }
    })

    document.addEventListener('pointerdown', (e) => {
      const t = e.target
      if (ctx.moreMenuOpen && t && !dom.moreAnchor.contains(t)) ctx.closeMoreMenu(false)
      if (ctx.mentionState.active && t && !dom.composerWrap.contains(t)) ctx.hideMentionPopup()
    })

    document.addEventListener('keydown', (e) => {
      if (ctx.isImeEvent(e)) return

      if (ctx.modalOpen) {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          if (!ctx.disbandPending) ctx.closeDisbandModal(true)
          return
        }
        if (e.key === 'Tab') {
          const focusables = Array.from(
            dom.modal.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])')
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

      if (e.key === 'Escape') {
        if (ctx.headerRenaming) {
          e.preventDefault()
          e.stopPropagation()
          ctx.cancelHeaderRename()
          return
        }
        if (ctx.moreMenuOpen) {
          e.preventDefault()
          e.stopPropagation()
          ctx.closeMoreMenu(true)
          return
        }
        if (ctx.mentionState.active) {
          e.preventDefault()
          e.stopPropagation()
          ctx.hideMentionPopup()
          return
        }
        if (ctx.drawerOpen && ctx.isNarrowViewport()) {
          e.preventDefault()
          e.stopPropagation()
          ctx.drawerOpen = false
          ctx.syncDrawerVisibility()
          dom.btnDrawer.focus()
          return
        }
        if (!dom.exportBanner.hidden) {
          e.preventDefault()
          ctx.dismissExportBanner()
        }
      }
    })
  }

  UI.bindEvents = bindEvents
})()
