(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { formatBytes } = UI

  function mismatchError(msg) {
    const err = new Error(msg)
    err.__exportSnapshotMismatch = true
    return err
  }

  function isExportSnapshotConflict(err) {
    if (!err) return false
    if (err.__exportSnapshotMismatch === true) return true
    const code = String(err.code || '').toLowerCase()
    const msg = String(err.message || err || '')
    if (/group identity changed/i.test(msg)) return false
    if (code === 'conflict') return true
    return /conflict|export\s*revision|snapshot.*changed|snapshot.*evicted|mismatch/i.test(msg)
  }

  function bindExportOverlays(ctx) {
    const { dom, orca, surface } = ctx

    // =========================================================================
    // Gesture-Safe Export Pre-Fetch & Synchronous files.saveAs
    // =========================================================================
    function getExportCacheKey(gk, rev, format) {
      return `${gk}::${rev}::${format}`
    }

    function getCachedExportForCurrent(format) {
      if (!ctx.hasActiveGroup() || !ctx.currentGroupKey || !ctx.state) return null
      const rev = ctx.getSnapshotRevision(ctx.state)
      const exact = ctx.exportCache.get(getExportCacheKey(ctx.currentGroupKey, rev, format))
      if (exact) return exact
      const seqKey = `seq:${ctx.state.last_seq || 0}`
      return ctx.exportCache.get(getExportCacheKey(ctx.currentGroupKey, seqKey, format)) || null
    }

    function fetchExportArchive(format) {
      if (!ctx.hasActiveGroup() || !ctx.currentGroupKey || !ctx.state || !orca || !orca.plugin) {
        return Promise.reject(new Error('No active group'))
      }
      const reqGroupKey = ctx.currentGroupKey
      const rev = ctx.getSnapshotRevision(ctx.state)
      const seqTag = `seq:${ctx.state.last_seq || 0}`
      const exactKey = getExportCacheKey(reqGroupKey, rev, format)

      if (ctx.exportCache.has(exactKey)) return Promise.resolve(ctx.exportCache.get(exactKey))
      if (ctx.exportInFlight.has(exactKey)) return ctx.exportInFlight.get(exactKey)

      const reqGroupDir = surface === 'editor' ? ctx.explicitGroupDir || undefined : undefined
      const MAX_EXPORT_RETRIES = 2

      const task = (async () => {
        let lastErr = null
        for (let attempt = 0; attempt <= MAX_EXPORT_RETRIES; attempt++) {
          try {
            const firstRes = await ctx.pluginRequest('group.export', {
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
              if (firstIdx !== 0) throw mismatchError('Unexpected initial export chunk index')
              parts[0] = content

              const zh = ctx.isZhLang()
              const fmtName = format === 'html' ? 'HTML' : 'Markdown'
              for (let idx = 1; idx < totalChunks; idx++) {
                if (ctx.exportPreparingFormat === format && ctx.currentGroupKey === reqGroupKey && !dom.exportBanner.hidden) {
                  dom.exportBannerTxt.textContent = zh
                    ? `正在生成 ${fmtName} 归档 (${idx + 1}/${totalChunks})…`
                    : `Generating ${fmtName} archive (${idx + 1}/${totalChunks})…`
                }
                const chunkPayload = {
                  format,
                  chunkIndex: idx,
                  expectedGroupKey: reqGroupKey,
                  groupDir: reqGroupDir,
                }
                if (exportRev !== undefined) chunkPayload.expectedExportRevision = exportRev
                const chunkRes = await ctx.pluginRequest('group.export', chunkPayload)
                if (!chunkRes || chunkRes.ok === false) {
                  const badChunkErr = new Error((chunkRes && chunkRes.error) || 'Failed to read export chunk')
                  badChunkErr.code = chunkRes && chunkRes.code
                  throw badChunkErr
                }
                if (exportRev !== undefined && chunkRes.exportRevision !== exportRev) {
                  throw mismatchError('Export snapshot revision changed during chunked transfer')
                }
                if (Number.isInteger(chunkRes.totalChunks) && chunkRes.totalChunks !== totalChunks) {
                  throw mismatchError('Export chunk count changed during chunked transfer')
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
            ctx.exportCache.set(exactKey, entry)
            ctx.exportCache.set(getExportCacheKey(reqGroupKey, seqTag, format), entry)
            if (exportRev !== undefined) {
              ctx.exportCache.set(getExportCacheKey(reqGroupKey, exportRev, format), entry)
            }
            return entry
          } catch (err) {
            lastErr = err
            if (attempt < MAX_EXPORT_RETRIES && isExportSnapshotConflict(err)) continue
            throw err
          }
        }
        throw lastErr || new Error('Export failed')
      })().finally(() => {
        ctx.exportInFlight.delete(exactKey)
      })

      ctx.exportInFlight.set(exactKey, task)
      return task
    }

    function prefetchExportsForCurrentGroup(formats) {
      if (!ctx.hasActiveGroup() || !ctx.currentGroupKey) return
      for (let i = 0; i < formats.length; i++) {
        const fmt = formats[i]
        if (!getCachedExportForCurrent(fmt)) {
          fetchExportArchive(fmt).catch(() => {
            // Silent warm-up; errors reported only on explicit user export
          })
        }
      }
    }

    function dismissExportBanner() {
      ctx.readyExportEntry = null
      ctx.exportPreparingFormat = null
      dom.exportBanner.hidden = true
    }

    function showExportBannerReady(entry) {
      const zh = ctx.isZhLang()
      ctx.readyExportEntry = entry
      ctx.exportPreparingFormat = null
      const canSave = Boolean(orca && orca.files && typeof orca.files.saveAs === 'function')
      dom.exportBanner.hidden = false
      if (canSave) {
        const fmtName = entry.format === 'html' ? 'HTML' : 'Markdown'
        dom.exportBannerTxt.textContent = zh
          ? `${fmtName} 归档已就绪 (${formatBytes(entry.sizeBytes)})`
          : `${fmtName} archive ready (${formatBytes(entry.sizeBytes)})`
        dom.btnExportSaveNow.hidden = false
        dom.btnExportSaveNow.disabled = false
        dom.btnExportSaveNow.textContent = zh ? `保存 ${fmtName}…` : `Save ${fmtName}…`
        if (ctx.modalOpen && entry.format === 'html') {
          dom.btnModalExport.textContent = zh ? '保存 HTML…' : 'Save HTML…'
        }
      } else {
        const cliDir = (ctx.state && ctx.state.group_dir) || '<group_dir>'
        dom.exportBannerTxt.textContent = zh
          ? `当前环境不支持文件弹窗，可在终端使用 group_chat.py --dir ${cliDir} 导出`
          : `File dialog requires Orca desktop; export via CLI with --dir ${cliDir}`
        dom.btnExportSaveNow.hidden = true
      }
    }

    function invokeSaveAsSync(entry) {
      // MUST run synchronously inside a user click/key gesture before any await!
      const zh = ctx.isZhLang()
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
        ctx.showToast((err && err.message) || (zh ? '请点击「保存」按钮完成导出' : 'Click Save to complete export'), 'error')
        return
      }

      Promise.resolve(savePromise)
        .then((saved) => {
          if (saved && saved.status === 'saved') {
            dismissExportBanner()
            ctx.showToast(zh ? `已保存 ${entry.suggestedName}` : `Saved ${entry.suggestedName}`)
          }
        })
        .catch(() => {
          showExportBannerReady(entry)
          ctx.showToast(zh ? '归档已准备就绪，请再点一次「保存」完成下载' : 'Archive ready — click Save once more', 'error')
        })
    }

    function handleUserExportClick(format) {
      if (!ctx.hasActiveGroup() || !ctx.currentGroupKey) return
      closeMoreMenu()

      // 1. Synchronous cache hit -> call orca.files.saveAs directly inside user click gesture
      const cached = getCachedExportForCurrent(format)
      if (cached) {
        invokeSaveAsSync(cached)
        return
      }

      // 2. Cache miss -> prepare archive asynchronously, then present crisp 1-click Save button
      const zh = ctx.isZhLang()
      const reqGroupKey = ctx.currentGroupKey
      const fmtName = format === 'html' ? 'HTML' : 'Markdown'
      ctx.exportPreparingFormat = format
      ctx.readyExportEntry = null
      dom.exportBanner.hidden = false
      dom.exportBannerTxt.textContent = zh ? `正在生成 ${fmtName} 归档…` : `Generating ${fmtName} archive…`
      dom.btnExportSaveNow.hidden = false
      dom.btnExportSaveNow.disabled = true
      dom.btnExportSaveNow.textContent = zh ? '生成中…' : 'Preparing…'

      fetchExportArchive(format)
        .then((entry) => {
          if (ctx.currentGroupKey !== reqGroupKey) return
          showExportBannerReady(entry)
        })
        .catch((err) => {
          if (ctx.currentGroupKey !== reqGroupKey) return
          dismissExportBanner()
          ctx.showToast((err && err.message) || (zh ? '导出归档生成失败' : 'Failed to generate export archive'), 'error')
        })
    }

    // =========================================================================
    // Overflow Menu & Disband Modal (Safe Defaults & Focus Trap)
    // =========================================================================
    function openMoreMenu() {
      if (!ctx.hasActiveGroup()) return
      ctx.hideMentionPopup()
      ctx.moreMenuOpen = true
      dom.moreMenu.hidden = false
      dom.btnMore.classList.add('active')
      dom.btnMore.setAttribute('aria-expanded', 'true')
      prefetchExportsForCurrentGroup(['html', 'markdown'])
    }

    function closeMoreMenu(restoreFocus) {
      if (!ctx.moreMenuOpen && dom.moreMenu.hidden) return
      ctx.moreMenuOpen = false
      dom.moreMenu.hidden = true
      dom.btnMore.classList.remove('active')
      dom.btnMore.setAttribute('aria-expanded', 'false')
      if (restoreFocus) dom.btnMore.focus()
    }

    function setModalBusy(busy) {
      ctx.disbandPending = busy
      dom.chkClear.disabled = busy
      dom.btnModalCancel.disabled = busy
      dom.btnModalConfirm.disabled = busy
      dom.btnModalExport.disabled = busy
    }

    function openDisbandModal() {
      if (!ctx.hasActiveGroup() || !ctx.state || ctx.state.disbanded) return
      closeMoreMenu(false)
      ctx.hideMentionPopup()

      const zh = ctx.isZhLang()
      ctx.modalOpen = true
      ctx.modalGroupKey = ctx.currentGroupKey
      ctx.modalReturnFocusEl = document.activeElement

      // Safe default: ALWAYS reset checkbox to UNCHECKED on every open
      dom.chkClear.checked = false
      setModalBusy(false)
      dom.disbandErr.hidden = true
      dom.disbandErr.textContent = ''

      dom.disbandTitle.textContent = zh ? '确认解散当前项目群？' : 'Disband this project group?'
      dom.disbandDesc.textContent = zh
        ? '解散后群聊将转为只读并停止消息路由。解散前可先导出完整 HTML 记录。'
        : 'Disbanding switches this group to read-only and stops message routing. You can export an HTML archive first.'
      dom.disbandGroupTag.textContent = `${ctx.state.title || 'Project Group'} (${ctx.state.group_id})`

      dom.disbandPendingLabel.textContent = zh
        ? '待处理资源清单（仅展示供核对，解散不会自动强制删除工作树或中断会话）：'
        : 'Pending resources (listed for review only — disbanding does NOT auto-delete worktrees or kill sessions):'

      const wts = Array.isArray(ctx.state.worktrees) && ctx.state.worktrees.length
        ? ctx.state.worktrees.join(', ')
        : (zh ? '(无子工作树)' : '(none)')
      const disps = Array.isArray(ctx.state.dispatches) && ctx.state.dispatches.length
        ? ctx.state.dispatches.join(', ')
        : (zh ? '(无子派发记录)' : '(none)')
      dom.disbandTargets.textContent = `Worktrees: ${wts}\nDispatches: ${disps}`

      dom.lblClearState.textContent = zh
        ? '同时清理本群的状态文件与专属头像（不可恢复）'
        : 'Also delete this group’s state files and avatars (irreversible)'

      const hasCachedHtml = Boolean(getCachedExportForCurrent('html'))
      dom.btnModalExport.textContent = hasCachedHtml
        ? (zh ? '先保存 HTML' : 'Save HTML first')
        : (zh ? '先导出 HTML' : 'Export HTML first')
      dom.btnModalCancel.textContent = zh ? '取消' : 'Cancel'
      dom.btnModalConfirm.textContent = zh ? '确认解散' : 'Disband'

      dom.modal.hidden = false
      prefetchExportsForCurrentGroup(['html'])
      dom.btnModalCancel.focus()
    }

    function closeDisbandModal(restoreFocus) {
      if (!ctx.modalOpen && dom.modal.hidden) return
      ctx.modalOpen = false
      ctx.modalGroupKey = null
      ctx.disbandPending = false
      dom.modal.hidden = true
      if (restoreFocus && ctx.modalReturnFocusEl && typeof ctx.modalReturnFocusEl.focus === 'function') {
        ctx.modalReturnFocusEl.focus()
      }
      ctx.modalReturnFocusEl = null
      ctx.maybeMarkRead(false)
    }

    async function confirmDisbandGroup() {
      if (!ctx.modalOpen || ctx.disbandPending || !ctx.modalGroupKey || ctx.modalGroupKey !== ctx.currentGroupKey) return
      const reqGroupKey = ctx.modalGroupKey
      const reqEpoch = ctx.groupEpoch
      const clearState = Boolean(dom.chkClear.checked)

      setModalBusy(true)
      dom.disbandErr.hidden = true

      try {
        const res = await ctx.pluginRequest('group.disband', {
          clearState,
          confirmed: true,
          expectedGroupKey: reqGroupKey,
          groupDir: surface === 'editor' ? ctx.explicitGroupDir || undefined : undefined,
        })
        if (ctx.currentGroupKey === reqGroupKey && ctx.groupEpoch === reqEpoch) {
          closeDisbandModal(false)
          if (res && res.state) ctx.applyState(res.state)
          else await ctx.fetchStateNow(false)
          const zh = ctx.isZhLang()
          ctx.showToast(zh ? '项目群已解散' : 'Project group disbanded')
        }
      } catch (err) {
        if (ctx.modalOpen && ctx.modalGroupKey === reqGroupKey) {
          const zh = ctx.isZhLang()
          dom.disbandErr.hidden = false
          dom.disbandErr.textContent = (err && err.message) || (zh ? '解散失败，请重试' : 'Failed to disband group')
          setModalBusy(false)
          dom.btnModalCancel.focus()
        } else {
          ctx.disbandPending = false
        }
      }
    }

    Object.assign(ctx, {
      dismissExportBanner,
      invokeSaveAsSync,
      handleUserExportClick,
      openMoreMenu,
      closeMoreMenu,
      openDisbandModal,
      closeDisbandModal,
      confirmDisbandGroup,
    })
  }

  UI.bindExportOverlays = bindExportOverlays
})()
