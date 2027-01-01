(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { ICONS, esc, setTip, fmtGroupTime } = UI

  function buildGroupAvatarHtml(membersOrTiles, fallbackTitle, opts) {
    const raw = Array.isArray(membersOrTiles) ? membersOrTiles : []
    const nonBoss = raw.filter((m) => m && m.role !== 'boss')
    const tiles = (nonBoss.length ? nonBoss : raw).slice(0, 4)
    const isSingle = tiles.length <= 1
    const sizeCls = opts && opts.compact ? ' is-compact' : ''
    const inner = tiles.length === 0
      ? `<span class="group-av-tile">${esc((fallbackTitle || '群').slice(0, 1))}</span>`
      : tiles
        .map((t) =>
          t.avatarDataUri
            ? `<span class="group-av-tile"><img src="${t.avatarDataUri}" alt=""></span>`
            : `<span class="group-av-tile">${esc((t.name || '?').slice(0, 1))}</span>`
        )
        .join('')
    const unread = opts && opts.unreadCount > 0
      ? `<span class="group-unread-dot">${opts.unreadCount > 99 ? '99+' : opts.unreadCount}</span>`
      : ''
    const live = opts && opts.live ? '<span class="group-live-dot" aria-hidden="true"></span>' : ''
    return `<div class="group-av${isSingle ? ' is-single' : ''}${sizeCls}">${inner}${live}${unread}</div>`
  }

  function bindGroups(ctx) {
    const { dom, orca, root } = ctx

    function syncGroupsPaneVisibility() {
      const narrow = ctx.isNarrowViewport()
      dom.groupsPane.hidden = !ctx.groupsPaneOpen
      root.classList.toggle('is-groups-home', Boolean(ctx.groupsPaneOpen && narrow))
      // In wide split mode, hide the redundant back button while the left groups sidebar is already open.
      dom.btnGroups.hidden = Boolean(!narrow && ctx.groupsPaneOpen)
      dom.btnGroups.classList.toggle('active', false)
      dom.btnGroups.setAttribute('aria-expanded', ctx.groupsPaneOpen ? 'true' : 'false')
      dom.btnGroupsClose.hidden = narrow
    }

    function syncGroupsBadge() {
      const list = Array.isArray(ctx.projectGroups) ? ctx.projectGroups : []
      const totalUnread = list.reduce((acc, g) => acc + (g.unreadCount || 0), 0)
      if (totalUnread > 0) {
        dom.groupsBadge.hidden = false
        dom.groupsBadge.textContent = totalUnread > 99 ? '99+' : String(totalUnread)
      } else {
        dom.groupsBadge.hidden = true
      }
    }

    function renderGroupsList() {
      const zh = ctx.isZhLang()
      const list = Array.isArray(ctx.projectGroups) ? ctx.projectGroups : []

      dom.groupsHeadTitle.textContent = ctx.projectName || (zh ? '项目群组' : 'Project Groups')
      dom.groupsHeadSub.textContent = String(list.length)
      setTip(dom.btnGroupsClose, zh ? '收起群组栏' : 'Collapse sidebar')
      syncGroupsBadge()

      if (list.length === 0) {
        dom.groupsList.innerHTML = `<div class="groups-empty">
          <div class="groups-empty-ico">${ICONS.messageSquare}</div>
          <div class="groups-empty-title">${zh ? '暂无项目群聊' : 'No project groups'}</div>
          <p class="groups-empty-desc">${
            zh
              ? '在对话中触发 <code class="groups-empty-cmd">$dev-orchestration</code> 启动协作后，群聊会汇集在这里'
              : 'Trigger <code class="groups-empty-cmd">$dev-orchestration</code> in chat to start a group'
          }</p>
        </div>`
        return
      }

      const activeKey = ctx.currentGroupKey || ''
      dom.groupsList.innerHTML = list.map((g) => {
        const isCurrent = g.groupKey === activeKey
        const timeStr = fmtGroupTime(g.updated_at || g.created_at, zh)
        const previewPrefix = g.lastMessageFrom ? `${g.lastMessageFrom}: ` : ''
        const previewTxt = g.lastMessagePreview
          ? `${previewPrefix}${g.lastMessagePreview}`
          : (g.goal || (zh ? '暂无消息' : 'No messages'))

        const metaBits = []
        if (g.openDecisions > 0) metaBits.push(`<span class="group-tag is-decision">${g.openDecisions}</span>`)
        else if (g.disbanded) metaBits.push(`<span class="group-tag">${zh ? '归档' : 'Done'}</span>`)

        return `<div class="group-row${isCurrent ? ' is-active' : ''}" role="button" tabindex="0" data-group-dir="${esc(g.groupDir)}" data-group-key="${esc(g.groupKey)}" data-is-primary="${g.isPrimary ? '1' : '0'}">
          ${buildGroupAvatarHtml(g.memberAvatars, g.title, { live: g.active && !g.disbanded, unreadCount: g.unreadCount })}
          <div class="group-row-main">
            <div class="group-row-top">
              <span class="group-row-name">${esc(g.title)}</span>
              <span class="group-row-time">${esc(timeStr)}</span>
            </div>
            <div class="group-row-sub">
              <span class="group-row-preview">${esc(previewTxt)}</span>
              ${metaBits.length ? `<span class="group-row-meta">${metaBits.join('')}</span>` : ''}
            </div>
          </div>
        </div>`
      }).join('')
    }

    async function fetchProjectGroups(forceRefresh) {
      if (!orca || !orca.plugin || typeof orca.plugin.request !== 'function') return
      try {
        const res = await ctx.pluginRequest('group.listGroups', {
          groupDir: ctx.surface === 'editor' ? (ctx.explicitGroupDir || undefined) : undefined,
          forceRefresh: Boolean(forceRefresh),
        })
        if (!res || !res.ok) return
        ctx.projectName = res.projectName || ''
        ctx.primaryGroupDir = res.primaryGroupDir || null
        ctx.projectGroups = Array.isArray(res.groups) ? res.groups : []
        renderGroupsList()
      } catch { /* non-fatal */ }
    }

    async function selectProjectGroup(groupDir, isPrimary) {
      if (!groupDir) return
      ctx.trustedInteracted = true
      if (ctx.surface === 'editor') {
        ctx.explicitGroupDir = groupDir
        ctx.expectedPointerGroupId = null
        ctx.editorPointerState = 'ready'
        ctx.editorErrorReason = null
      } else {
        ctx.selectedGroupDir = isPrimary ? null : groupDir
      }
      if (ctx.isNarrowViewport()) {
        ctx.groupsPaneOpen = false
        syncGroupsPaneVisibility()
      }
      await ctx.fetchStateNow(true)
      renderGroupsList()
    }

    function startHeaderRename() {
      if (!ctx.hasActiveGroup() || !ctx.state || ctx.headerRenaming) return
      ctx.closeMoreMenu(false)
      ctx.headerRenaming = true
      dom.title.hidden = true
      dom.inlineRenameInput.hidden = false
      dom.inlineRenameInput.value = ctx.state.title || ''
      dom.inlineRenameInput.focus()
      dom.inlineRenameInput.select()
    }

    function cancelHeaderRename() {
      if (!ctx.headerRenaming) return
      ctx.headerRenaming = false
      dom.inlineRenameInput.hidden = true
      dom.title.hidden = false
    }

    async function commitHeaderRename() {
      if (!ctx.headerRenaming || !ctx.hasActiveGroup()) return
      const zh = ctx.isZhLang()
      const raw = dom.inlineRenameInput.value
      const dir = ctx.getEffectiveGroupDir()
      const key = ctx.currentGroupKey
      const prevTitle = (ctx.state && ctx.state.title) || ''
      cancelHeaderRename()

      const cleanTitle = String(raw || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80)
      if (!cleanTitle || cleanTitle === prevTitle.trim()) return

      try {
        const res = await ctx.pluginRequest('group.renameGroup', {
          title: cleanTitle,
          groupDir: dir || undefined,
          expectedGroupKey: key || undefined,
        })
        if (res && Array.isArray(res.groups)) ctx.projectGroups = res.groups
        if (res && res.state && (!key || key === ctx.currentGroupKey)) {
          ctx.applyState(res.state)
        }
        renderGroupsList()
        ctx.showToast(zh ? `群名称已更新` : `Group renamed`)
      } catch (err) {
        ctx.showToast((err && err.message) || (zh ? '重命名失败' : 'Rename failed'), 'error')
      }
    }

    Object.assign(ctx, {
      syncGroupsPaneVisibility,
      syncGroupsBadge,
      renderGroupsList,
      fetchProjectGroups,
      selectProjectGroup,
      startHeaderRename,
      cancelHeaderRename,
      commitHeaderRename,
    })
  }

  Object.assign(UI, { buildGroupAvatarHtml, bindGroups })
})()
