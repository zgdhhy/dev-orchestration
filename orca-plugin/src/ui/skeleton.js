(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})
  const { ICONS } = UI

  const DOM_IDS = {
    title: 'chatTitle',
    cnt: 'chatCnt',
    subSep: 'subSep',
    riskIndicator: 'riskIndicator',
    riskText: 'riskText',
    disbandedPill: 'disbandedPill',
    btnSearch: 'btnSearch',
    btnDrawer: 'btnDrawer',
    btnWide: 'btnWide',
    moreAnchor: 'moreMenuAnchor',
    btnMore: 'btnMore',
    moreMenu: 'moreMenu',
    menuExportHtml: 'menuExportHtml',
    menuExportMd: 'menuExportMd',
    menuDisband: 'menuDisband',
    lblExportHtml: 'lblExportHtml',
    lblExportMd: 'lblExportMd',
    lblDisband: 'lblDisband',
    exportBanner: 'exportBanner',
    exportBannerTxt: 'exportBannerTxt',
    btnExportSaveNow: 'btnExportSaveNow',
    btnExportBannerClose: 'btnExportBannerClose',
    searchBar: 'searchBar',
    searchInput: 'searchInput',
    searchCount: 'searchCount',
    btnSearchClear: 'btnSearchClear',
    searchChips: 'searchChips',
    btnSearchClose: 'btnSearchClose',
    pinned: 'pinnedBar',
    pinnedTxt: 'pinnedTxt',
    pinnedBody: 'pinnedBody',
    stream: 'stream',
    emptyState: 'emptyState',
    loadMoreWrap: 'loadMoreWrap',
    btnLoadMore: 'btnLoadMore',
    msgList: 'msgList',
    sentinel: 'bottomSentinel',
    btnJump: 'btnJumpLatest',
    jumpTxt: 'jumpTxt',
    presence: 'presenceBar',
    composerWrap: 'composerWrap',
    composerBox: 'composerBox',
    btnQuickMention: 'btnQuickMention',
    input: 'composerInput',
    composerHint: 'composerHint',
    send: 'btnSend',
    popup: 'mentionPopup',
    drawerBackdrop: 'drawerBackdrop',
    drawer: 'infoDrawer',
    drawerTitle: 'drawerTitle',
    btnDrawerClose: 'btnDrawerClose',
    drawerEmpty: 'drawerEmpty',
    drawerMembers: 'drawerMembers',
    drawerMeta: 'drawerMeta',
    modal: 'disbandModal',
    disbandTitle: 'disbandTitle',
    disbandDesc: 'disbandDesc',
    disbandGroupTag: 'disbandGroupTag',
    disbandPendingLabel: 'disbandPendingLabel',
    disbandTargets: 'disbandTargets',
    chkClear: 'chkClearState',
    lblClearState: 'lblClearState',
    disbandErr: 'disbandErr',
    btnModalExport: 'btnModalExport',
    btnModalCancel: 'btnModalCancel',
    btnModalConfirm: 'btnModalConfirm',
    toast: 'toast',
  }

  function mountSkeleton(root, surface, drawerOpen) {
    root.innerHTML = `
      <header class="topbar" id="topbar">
        <h1 class="chat-title" id="chatTitle">Project Group</h1>
        <div class="topbar-sub" id="topbarSub">
          <span class="chat-cnt" id="chatCnt"></span>
          <span class="sub-sep" id="subSep" hidden>·</span>
          <span class="risk-indicator" id="riskIndicator" hidden>
            <span class="risk-dot"></span>
            <span class="risk-text" id="riskText"></span>
          </span>
          <span class="status-pill" id="disbandedPill" hidden></span>
        </div>
        <div class="topbar-actions" role="toolbar" id="topbarActions">
          <button class="icon-btn" id="btnSearch" type="button" aria-expanded="false" aria-controls="searchBar">${ICONS.search}</button>
          <button class="icon-btn" id="btnDrawer" type="button" aria-expanded="${drawerOpen ? 'true' : 'false'}" aria-controls="infoDrawer">${ICONS.users}</button>
          ${surface === 'panel' ? `<button class="icon-btn" id="btnWide" type="button">${ICONS.maximize}</button>` : ''}
          <div class="menu-anchor" id="moreMenuAnchor">
            <button class="icon-btn" id="btnMore" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="moreMenu">${ICONS.ellipsis}</button>
            <div class="popover-menu" id="moreMenu" role="menu" hidden>
              <button class="menu-item" id="menuExportHtml" role="menuitem" type="button">${ICONS.fileCode}<span id="lblExportHtml">导出 HTML</span></button>
              <button class="menu-item" id="menuExportMd" role="menuitem" type="button">${ICONS.fileText}<span id="lblExportMd">导出 Markdown</span></button>
              <div class="menu-sep" role="separator"></div>
              <button class="menu-item danger" id="menuDisband" role="menuitem" type="button">${ICONS.trash}<span id="lblDisband">解散群聊…</span></button>
            </div>
          </div>
        </div>
      </header>

      <div class="export-banner" id="exportBanner" role="status" hidden>
        <span class="export-banner-txt" id="exportBannerTxt"></span>
        <div class="export-banner-acts">
          <button class="btn-primary-sm" id="btnExportSaveNow" type="button"></button>
          <button class="icon-btn-sm" id="btnExportBannerClose" type="button">${ICONS.x}</button>
        </div>
      </div>

      <div class="search-bar" id="searchBar" hidden>
        <div class="search-input-wrap">
          <span class="search-icon">${ICONS.searchSm}</span>
          <input class="search-input" id="searchInput" type="text" autocomplete="off" spellcheck="false">
          <span class="search-count" id="searchCount" hidden></span>
          <button class="icon-btn-sm" id="btnSearchClear" type="button" hidden>${ICONS.x}</button>
        </div>
        <div class="search-bar-r">
          <div class="search-chips" id="searchChips" role="tablist">
            <button class="search-chip active" data-filter-mode="all" role="tab" aria-selected="true" type="button">全部</button>
            <button class="search-chip" data-filter-mode="decisions" role="tab" aria-selected="false" type="button">决策</button>
            <button class="search-chip" data-filter-mode="mentions" role="tab" aria-selected="false" type="button">@提及</button>
          </div>
          <button class="icon-btn-sm" id="btnSearchClose" type="button">${ICONS.x}</button>
        </div>
      </div>

      <details class="pinned" id="pinnedBar" hidden>
        <summary class="pinned-summary">
          <div class="pinned-l">
            <span class="pinned-icon">${ICONS.pin}</span>
            <span class="pinned-txt" id="pinnedTxt"></span>
          </div>
          <span class="pinned-chevron">${ICONS.chevronDown}</span>
        </summary>
        <div class="pinned-body slim-scroll" id="pinnedBody"></div>
      </details>

      <div class="workspace" id="workspace">
        <div class="chat-col">
          <div class="stream-stage">
            <div class="stream-wrap slim-scroll" id="stream">
              <div class="stream-inner" id="streamInner">
                <div class="empty-state" id="emptyState" hidden></div>
                <div class="load-more-wrap" id="loadMoreWrap" hidden>
                  <button class="load-more-btn" id="btnLoadMore" type="button"></button>
                </div>
                <div class="msg-list" id="msgList"></div>
                <div class="stream-sentinel" id="bottomSentinel" aria-hidden="true"></div>
              </div>
            </div>
            <button class="jump-pill" id="btnJumpLatest" type="button" hidden>
              ${ICONS.arrowDown}
              <span id="jumpTxt"></span>
            </button>
          </div>

          <button class="presence-bar" id="presenceBar" type="button" hidden></button>

          <div class="composer-wrap" id="composerWrap">
            <div class="mention-popup slim-scroll" id="mentionPopup" role="listbox" hidden></div>
            <div class="composer-box" id="composerBox">
              <button class="composer-at-btn" id="btnQuickMention" type="button">${ICONS.atSign}</button>
              <textarea class="composer-input slim-scroll" id="composerInput" rows="1" aria-autocomplete="list" aria-controls="mentionPopup" aria-expanded="false"></textarea>
              <div class="composer-r">
                <span class="composer-hint" id="composerHint">Enter</span>
                <button class="send-btn" id="btnSend" type="button">${ICONS.arrowUp}</button>
              </div>
            </div>
          </div>
        </div>

        <div class="drawer-backdrop" id="drawerBackdrop" hidden></div>
        <aside class="drawer" id="infoDrawer" ${drawerOpen ? '' : 'hidden'}>
          <div class="drawer-head">
            <span class="drawer-title" id="drawerTitle"></span>
            <button class="icon-btn-sm" id="btnDrawerClose" type="button">${ICONS.x}</button>
          </div>
          <div class="drawer-body slim-scroll" id="drawerBody">
            <div class="drawer-empty" id="drawerEmpty" hidden></div>
            <div class="drawer-members" id="drawerMembers"></div>
            <div class="drawer-meta-sec" id="drawerMeta" hidden></div>
          </div>
        </aside>
      </div>

      <div class="modal-backdrop" id="disbandModal" hidden>
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="disbandTitle" aria-describedby="disbandDesc">
          <h2 class="modal-title" id="disbandTitle"></h2>
          <p class="modal-desc" id="disbandDesc"></p>
          <div class="modal-group-tag" id="disbandGroupTag"></div>
          <div class="modal-pending-box">
            <div class="modal-pending-label" id="disbandPendingLabel"></div>
            <div class="modal-list slim-scroll" id="disbandTargets"></div>
          </div>
          <label class="modal-check">
            <input type="checkbox" id="chkClearState">
            <span id="lblClearState"></span>
          </label>
          <div class="modal-err" id="disbandErr" role="alert" hidden></div>
          <div class="modal-acts">
            <button class="btn-sec" id="btnModalExport" type="button"></button>
            <div class="modal-acts-r">
              <button class="btn-sec" id="btnModalCancel" type="button"></button>
              <button class="btn-danger" id="btnModalConfirm" type="button"></button>
            </div>
          </div>
        </div>
      </div>

      <div class="toast" id="toast" role="status" aria-live="polite"></div>
    `

    const dom = {}
    for (const [key, id] of Object.entries(DOM_IDS)) {
      dom[key] = document.getElementById(id)
    }
    return dom
  }

  UI.mountSkeleton = mountSkeleton
})()
