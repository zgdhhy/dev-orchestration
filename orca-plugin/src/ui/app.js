(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const SNAPSHOT_CACHE_LIMIT = 16

  function extractUiRepoKey(wid) {
    if (!wid || typeof wid !== 'string') return ''
    const parts = wid.split('::')
    if (parts.length < 2) return ''
    const clean = String((parts.length >= 3 ? parts[parts.length - 2] : parts[0]) || '').trim()
    return !clean || clean.includes('/') || clean.includes('\\') ? '' : `repo:${clean}`
  }

  function computeGroupKey(snap) {
    if (!snap || !snap.group_id) return null
    if (typeof snap.groupKey === 'string' && snap.groupKey) return snap.groupKey
    return [snap.group_dir || '', snap.group_id || '', snap.created_at || ''].join('::')
  }

  function getSnapshotRevision(snap) {
    if (!snap) return 0
    if (typeof snap.viewRevision === 'number' && Number.isFinite(snap.viewRevision)) return snap.viewRevision
    return typeof snap.last_seq === 'number' ? snap.last_seq : 0
  }

  function isNarrowViewport() {
    return typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth < 820
  }

  function createContext(surface, orca, root, dom, initialDrawerOpen) {
    const ctx = {
      surface, orca, root, dom,
      state: null, currentGroupKey: null, groupEpoch: 0, requestSeq: 0,
      explicitGroupDir: null, selectedGroupDir: null, expectedPointerGroupId: null, lastEditorDocVersion: -1,
      editorPointerState: surface === 'editor' ? 'waiting' : 'ready',
      editorPointerEpoch: 0, editorErrorReason: null, workspaceLoadError: null,
      projectName: '', primaryGroupDir: null, projectGroups: [],
      groupsPaneOpen: true, headerRenaming: false,
      fetchInFlight: false, fetchDirty: false, fetchNeedAvatars: false,
      changeDebounceTimer: null, changeFirstQueuedAt: 0,
      avatarUriCache: new Map(), avatarRefetchAttempted: new Set(),
      perGroupCache: new Map(), groupDomPool: new Map(), snapshotByWorkspace: new Map(),
      activeWorkspaceId: '', openDetailsSet: new Set(), pinnedOpen: false, pinnedTouchedByUser: false,
      draftVersion: 0, pendingClientMsgId: null, pendingClientMsgVersion: -1,
      sendPending: false, isComposing: false,
      msgNodes: new Map(), memberNodes: new Map(),
      headerSig: '', pinnedSig: '', presenceSig: '', drawerDetailSig: '', drawerMetaSig: '', emptySig: '',
      selectedMemberId: null,
      drawerOpen: initialDrawerOpen, moreMenuOpen: false,
      modalOpen: false, modalGroupKey: null, modalReturnFocusEl: null, disbandPending: false,
      mentionState: { active: false, start: -1, query: '', matches: [], index: 0 },
      followBottom: true, sentinelIntersecting: true, trustedInteracted: false,
      knownMessageIds: new Set(), unseenMessageIds: new Set(),
      lastAckedSeqByGroup: new Map(), markReadInFlightSeq: 0, markReadQueuedSeq: 0,
      pendingDecisions: new Map(), decisionErrors: new Map(),
      exportCache: new Map(), exportInFlight: new Map(),
      readyExportEntry: null, exportPreparingFormat: null,
      historyWindow: UI.createEmptyHistoryWindow(),
      toastTimer: null, lastSavedEditorViewJson: '',
      computeGroupKey, getSnapshotRevision, isNarrowViewport,
      getEffectiveGroupDir() {
        return surface === 'editor' ? (ctx.explicitGroupDir || undefined) : (ctx.selectedGroupDir || undefined)
      },
      isZhLang() {
        if (ctx.state && (ctx.state.lang === 'en' || ctx.state.lang === 'zh')) return ctx.state.lang !== 'en'
        if (orca && typeof orca.locale === 'string' && orca.locale) return !orca.locale.toLowerCase().startsWith('en')
        return true
      },
      syncDocLang() {
        const target = ctx.isZhLang() ? 'zh-CN' : 'en'
        if (document.documentElement.lang !== target) document.documentElement.lang = target
      },
      isImeEvent(e) {
        return Boolean(ctx.isComposing || (e && (e.isComposing || e.keyCode === 229 || e.which === 229)))
      },
      hasActiveGroup() {
        return Boolean(ctx.state && ctx.state.group_id && ctx.editorPointerState === 'ready')
      },
    }
    return ctx
  }

  window.initProjectGroupUI = function initProjectGroupUI(opts) {
    const surface = (opts && opts.surface) === 'editor' ? 'editor' : 'panel'
    const orca = window.orca || null
    const root = document.getElementById('app')
    const initialDrawerOpen = surface === 'editor' && (typeof window.innerWidth === 'number' && window.innerWidth >= 1180)
    const dom = UI.mountSkeleton(root, surface, initialDrawerOpen)
    const ctx = createContext(surface, orca, root, dom, initialDrawerOpen)

    function cacheWorkspaceSnapshot(wid, snap) {
      if (!wid || !snap || snap.syncing || surface === 'editor') return
      ctx.snapshotByWorkspace.delete(wid)
      ctx.snapshotByWorkspace.set(wid, snap)
      if (snap.group_id) {
        const rk = extractUiRepoKey(wid)
        if (rk) {
          ctx.snapshotByWorkspace.delete(rk)
          ctx.snapshotByWorkspace.set(rk, snap)
        }
      }
      if (ctx.snapshotByWorkspace.size > SNAPSHOT_CACHE_LIMIT) {
        const oldest = ctx.snapshotByWorkspace.keys().next().value
        if (oldest) ctx.snapshotByWorkspace.delete(oldest)
      }
    }

    function setInvalidEditorState(reason, clearPointer) {
      if (clearPointer) {
        ctx.editorPointerEpoch++
        ctx.explicitGroupDir = null
        ctx.expectedPointerGroupId = null
      }
      ctx.editorPointerState = 'invalid'
      ctx.editorErrorReason = reason
      ctx.switchGroupContext(null, null)
      ctx.state = null
      ctx.syncDocLang()
      ctx.syncHeader()
      ctx.syncPinned()
      ctx.syncControlLabels()
      if (typeof ctx.renderGroupsList === 'function') ctx.renderGroupsList()
      ctx.renderEmptyOrErrorState()
      ctx.syncPresenceBar()
      ctx.syncDrawer()
    }

    function applyState(nextSnap, fromWorkspaceCache) {
      const snapWid = nextSnap && typeof nextSnap.workspaceId === 'string' ? nextSnap.workspaceId : ''
      if (!fromWorkspaceCache) {
        if (snapWid) ctx.activeWorkspaceId = snapWid
        const keyWid = snapWid || ctx.activeWorkspaceId
        if (keyWid) cacheWorkspaceSnapshot(keyWid, nextSnap)
      }

      const incomingKey = computeGroupKey(nextSnap)
      if (
        !fromWorkspaceCache && incomingKey && incomingKey === ctx.currentGroupKey && ctx.state &&
        typeof nextSnap.viewRevision === 'number' && typeof ctx.state.viewRevision === 'number' &&
        getSnapshotRevision(nextSnap) < getSnapshotRevision(ctx.state)
      ) {
        return
      }

      const missingAvatars = incomingKey ? ctx.hydrateMemberAvatars(nextSnap, incomingKey) : false
      const isGroupChange = incomingKey !== ctx.currentGroupKey
      if (isGroupChange) ctx.switchGroupContext(incomingKey, nextSnap)
      if (incomingKey) ctx.mergePaginatedHistory(nextSnap)

      ctx.state = nextSnap
      ctx.workspaceLoadError = null
      if (surface === 'panel' && !incomingKey && !nextSnap.syncing && !nextSnap.workspaceError) {
        ctx.selectedGroupDir = null
        if (ctx.isNarrowViewport() && !ctx.groupsPaneOpen) {
          ctx.groupsPaneOpen = true
          ctx.syncGroupsPaneVisibility()
        }
      }
      ctx.syncDocLang()
      ctx.syncHeader()
      ctx.syncPinned()
      ctx.syncControlLabels()
      if (typeof ctx.renderGroupsList === 'function') ctx.renderGroupsList()

      const scrollIntent = isGroupChange ? null : ctx.captureScrollIntent()
      const didMutate = ctx.syncStream()

      if (isGroupChange) {
        const restoredVs = surface === 'editor' && incomingKey ? ctx.restoreEditorViewStateIfAvailable(incomingKey) : null
        const cached = incomingKey ? ctx.perGroupCache.get(incomingKey) : null
        if (cached && !cached.followBottom && cached.anchor && ctx.msgNodes.has(cached.anchor.anchorId)) {
          ctx.applyScrollIntent({ kind: 'anchor', ...cached.anchor }, true)
        } else if (restoredVs && restoredVs.followBottom === false && restoredVs.anchorId && ctx.msgNodes.has(restoredVs.anchorId)) {
          ctx.applyScrollIntent({ kind: 'anchor', anchorId: restoredVs.anchorId, relTop: restoredVs.anchorOffset || 0, mode: 'rect' }, true)
        } else {
          dom.stream.scrollTop = dom.stream.scrollHeight
          ctx.followBottom = true
          ctx.syncJumpPill()
        }
      } else {
        ctx.applyScrollIntent(scrollIntent, didMutate)
      }

      ctx.syncPresenceBar()
      ctx.syncDrawer()
      ctx.syncComposerControls()
      ctx.persistEditorViewState()

      const avKey = `${incomingKey}::${(ctx.state.members || []).length}`
      if (missingAvatars && incomingKey && !ctx.avatarRefetchAttempted.has(avKey)) {
        ctx.avatarRefetchAttempted.add(avKey)
        queueStateFetch(true)
      }
      ctx.maybeMarkRead(false)
    }

    function queueStateFetch(needAvatars, immediate) {
      if (surface === 'editor' && ctx.editorPointerState !== 'ready') return
      if (needAvatars) ctx.fetchNeedAvatars = true
      if (ctx.fetchInFlight) {
        ctx.fetchDirty = true
        return
      }
      const fireNow = () => {
        clearTimeout(ctx.changeDebounceTimer)
        ctx.changeDebounceTimer = null
        ctx.changeFirstQueuedAt = 0
        const incAv = ctx.fetchNeedAvatars
        ctx.fetchNeedAvatars = false
        void fetchStateNow(incAv)
      }
      if (immediate) return fireNow()
      const now = Date.now()
      if (!ctx.changeFirstQueuedAt) ctx.changeFirstQueuedAt = now
      if (now - ctx.changeFirstQueuedAt >= 180) return fireNow()
      if (!ctx.changeDebounceTimer) ctx.changeDebounceTimer = setTimeout(fireNow, 48)
    }

    async function fetchStateNow(includeAvatars, expectedPtrEpoch, forceRefresh) {
      if (!orca || !orca.plugin || typeof orca.plugin.request !== 'function') return
      if (surface === 'editor' && ctx.editorPointerState !== 'ready') return

      const myReqSeq = ++ctx.requestSeq
      const myPtrEpoch = expectedPtrEpoch !== undefined ? expectedPtrEpoch : ctx.editorPointerEpoch
      const reqDir = ctx.getEffectiveGroupDir()

      ctx.fetchInFlight = true
      try {
        const snap = await ctx.pluginRequest('group.getState', {
          groupDir: reqDir || undefined,
          includeAvatars: Boolean(includeAvatars || !ctx.currentGroupKey),
          ...(forceRefresh ? { forceRefresh: true } : {}),
        })

        if (myReqSeq < ctx.requestSeq) return
        if (surface === 'editor' && (myPtrEpoch !== ctx.editorPointerEpoch || reqDir !== ctx.explicitGroupDir)) return

        if (surface === 'editor') {
          const invalidGroup = !snap || !snap.group_id || (ctx.expectedPointerGroupId && snap.group_id !== ctx.expectedPointerGroupId)
          if (invalidGroup) {
            const zh = ctx.isZhLang()
            setInvalidEditorState(
              (snap && snap.workspaceError) || (zh ? '此标签绑定的项目群不存在或已被清理。' : 'The group referenced by this tab does not exist or was cleared.'),
              false
            )
            return
          }
        }
        applyState(snap)
      } catch (err) {
        if (myReqSeq < ctx.requestSeq) return
        const zh = ctx.isZhLang()
        if (surface === 'editor') {
          setInvalidEditorState((err && err.message) || (zh ? '无法读取此标签绑定的项目群状态。' : 'Unable to load state for this tab’s group.'), false)
        } else {
          ctx.workspaceLoadError = (err && err.message) || (zh ? '无法加载项目群状态' : 'Failed to load project group state')
          if (!ctx.state) {
            ctx.syncHeader()
            ctx.syncControlLabels()
            ctx.renderEmptyOrErrorState()
          } else {
            ctx.showToast(ctx.workspaceLoadError, 'error')
          }
        }
      } finally {
        ctx.fetchInFlight = false
        if (ctx.fetchDirty) {
          ctx.fetchDirty = false
          const incAv = ctx.fetchNeedAvatars
          ctx.fetchNeedAvatars = false
          queueStateFetch(incAv)
        }
      }
    }

    function handleEditorDocument(doc) {
      if (!doc || typeof doc !== 'object') return
      if (typeof doc.version === 'number') {
        if (doc.version < ctx.lastEditorDocVersion) return
        ctx.lastEditorDocVersion = doc.version
      }

      const rawText = doc.content && doc.content.kind === 'text' && typeof doc.content.text === 'string'
        ? doc.content.text
        : typeof doc.text === 'string' ? doc.text : null
      const zh = ctx.isZhLang()
      if (!rawText || !rawText.trim()) {
        setInvalidEditorState(zh ? '指针文件为空或已被移除。' : 'The group pointer file is empty or was removed.', true)
        return
      }

      let parsed = null
      try { parsed = JSON.parse(rawText) } catch { parsed = null }
      const validPtr =
        parsed && typeof parsed === 'object' && typeof parsed.groupDir === 'string' &&
        parsed.groupDir.trim().length > 0 && (parsed.schemaVersion === undefined || parsed.schemaVersion === 1)
      if (!validPtr) {
        setInvalidEditorState(zh ? '指针文件格式无效，无法定位项目群。' : 'Invalid pointer document format.', true)
        return
      }

      const nextDir = parsed.groupDir.trim()
      const nextGid = typeof parsed.groupId === 'string' && parsed.groupId.trim() ? parsed.groupId.trim() : null
      const changedBinding = nextDir !== ctx.explicitGroupDir || nextGid !== ctx.expectedPointerGroupId || ctx.editorPointerState !== 'ready'
      ctx.explicitGroupDir = nextDir
      ctx.expectedPointerGroupId = nextGid
      ctx.editorPointerState = 'ready'
      ctx.editorErrorReason = null
      if (changedBinding) {
        void fetchStateNow(true, ++ctx.editorPointerEpoch)
        void ctx.fetchProjectGroups(false)
      }
    }

    async function retryLoad() {
      ctx.trustedInteracted = true
      if (surface === 'editor') {
        if (orca && orca.document && typeof orca.document.get === 'function') {
          try {
            const doc = await orca.document.get()
            ctx.lastEditorDocVersion = -1
            handleEditorDocument(doc)
            return
          } catch {
            // Fall through if document.get rejected
          }
        }
        if (ctx.explicitGroupDir) {
          ctx.editorPointerState = 'ready'
          ctx.editorErrorReason = null
          void fetchStateNow(true, ++ctx.editorPointerEpoch)
        } else {
          ctx.renderEmptyOrErrorState()
        }
      } else {
        void fetchStateNow(true, undefined, true)
      }
    }

    Object.assign(ctx, { applyState, queueStateFetch, fetchStateNow, handleEditorDocument, retryLoad })
    if (typeof UI.initTooltip === 'function') UI.initTooltip()
    UI.bindScroll(ctx)
    UI.bindHistory(ctx)
    UI.bindCards(ctx)
    UI.bindChrome(ctx)
    UI.bindGroups(ctx)
    UI.bindStream(ctx)
    UI.bindComposer(ctx)
    UI.bindExportOverlays(ctx)
    UI.bindEvents(ctx)

    // Initial render & Orca subscriptions BEFORE first fetch
    ctx.syncDocLang()
    ctx.syncHeader()
    ctx.syncControlLabels()
    ctx.syncGroupsPaneVisibility()
    ctx.renderEmptyOrErrorState()

    if (orca && typeof orca.on === 'function' && surface !== 'editor') {
      orca.on('workspace.changed', (payload) => {
        const nextWid = payload && payload.context && typeof payload.context.workspaceId === 'string'
          ? payload.context.workspaceId : ''
        if (nextWid && nextWid !== ctx.activeWorkspaceId) {
          ctx.requestSeq++
          ctx.activeWorkspaceId = nextWid
          ctx.selectedGroupDir = null
          const rk = extractUiRepoKey(nextWid)
          const cachedSnap = ctx.snapshotByWorkspace.get(nextWid) || (rk ? ctx.snapshotByWorkspace.get(rk) : null)
          if (cachedSnap) {
            applyState(cachedSnap, true)
            void ctx.fetchProjectGroups(false)
            return
          }
        } else if (nextWid) {
          ctx.activeWorkspaceId = nextWid
        }
        queueStateFetch(true, true)
        void ctx.fetchProjectGroups(false)
      })
    }

    if (orca && orca.plugin && typeof orca.plugin.on === 'function') {
      orca.plugin.on('group.changed', (ev) => {
        const isWorkspaceSwitch = Boolean(ev && ev.kind === 'workspace')
        if (isWorkspaceSwitch && surface !== 'editor') {
          ctx.selectedGroupDir = null
        }
        if (ev && (ev.kind === 'workspace' || ev.kind === 'rename' || ev.kind === 'disband' || ev.kind === 'content')) {
          void ctx.fetchProjectGroups(false)
        }
        const activeDir = ctx.getEffectiveGroupDir()
        if (surface === 'editor') {
          if (ctx.editorPointerState !== 'ready' || !ctx.explicitGroupDir) return
          if (ev && ev.groupDir && ev.groupDir !== ctx.explicitGroupDir) return
        } else if (!isWorkspaceSwitch && activeDir && ev && ev.groupDir && ev.groupDir !== activeDir) {
          return
        }
        if (
          !isWorkspaceSwitch && ev && ctx.state && ctx.currentGroupKey && ev.groupKey === ctx.currentGroupKey &&
          typeof ev.revision === 'number' && typeof ctx.state.viewRevision === 'number' &&
          ev.revision <= ctx.state.viewRevision
        ) {
          return
        }
        const needAv = isWorkspaceSwitch || !ctx.currentGroupKey ||
          Boolean(ev && ev.groupKey && ev.groupKey !== ctx.currentGroupKey) ||
          Boolean(ev && (ev.kind === 'avatars' || ev.kind === 'init'))
        queueStateFetch(needAv, Boolean(ev && (ev.kind === 'workspace' || ev.kind === 'rename')))
      })

      orca.plugin.on('group.state', (nextState) => {
        if (surface === 'editor') {
          if (ctx.editorPointerState !== 'ready' || !ctx.explicitGroupDir) return
          if (nextState && nextState.group_dir && nextState.group_dir !== ctx.explicitGroupDir) return
        }
        applyState(nextState)
      })

      orca.plugin.on('group.notice', (notice) => {
        if (notice && notice.message) {
          ctx.showToast(notice.message, notice.level === 'error' ? 'error' : undefined)
        }
      })
    }

    // Boot: Editor waits strictly for its first document replay; Panel fetches active workspace focus
    if (surface === 'editor') {
      if (orca && orca.document && typeof orca.document.onDidChange === 'function') {
        orca.document.onDidChange((doc) => handleEditorDocument(doc))
      } else {
        setInvalidEditorState(ctx.isZhLang() ? '当前视图缺少编辑器文档上下文。' : 'Editor document context is unavailable.', false)
      }
      void ctx.fetchProjectGroups(false)
    } else {
      void fetchStateNow(true)
      void ctx.fetchProjectGroups(false)
    }
  }
})()
