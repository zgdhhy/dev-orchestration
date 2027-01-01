(function () {
  'use strict'
  const UI = (window.__gcUI = window.__gcUI || {})

  function initTooltip() {
    let tipEl = document.getElementById('gcTooltip')
    if (!tipEl) {
      tipEl = document.createElement('div')
      tipEl.id = 'gcTooltip'
      tipEl.className = 'gc-tooltip'
      tipEl.setAttribute('role', 'tooltip')
      tipEl.hidden = true
      document.body.appendChild(tipEl)
    }

    let activeTarget = null
    let showTimer = null

    function hide() {
      clearTimeout(showTimer)
      showTimer = null
      activeTarget = null
      tipEl.classList.remove('is-visible')
      tipEl.hidden = true
    }

    function positionFor(el) {
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return hide()
      tipEl.hidden = false
      const vw = window.innerWidth || 800
      const vh = window.innerHeight || 600
      const tipRect = tipEl.getBoundingClientRect()
      const pad = 8
      let left = rect.left + rect.width / 2 - tipRect.width / 2
      left = Math.max(pad, Math.min(vw - tipRect.width - pad, left))
      let top = rect.top - tipRect.height - 7
      if (top < pad) top = rect.bottom + 7
      if (top + tipRect.height > vh - pad) top = Math.max(pad, vh - tipRect.height - pad)
      tipEl.style.left = `${Math.round(left)}px`
      tipEl.style.top = `${Math.round(top)}px`
      tipEl.classList.add('is-visible')
    }

    function scheduleShow(el, immediate) {
      const text = el && el.getAttribute ? el.getAttribute('data-tip') : ''
      if (!text || !text.trim()) return hide()
      if (activeTarget === el && !tipEl.hidden) return
      clearTimeout(showTimer)
      activeTarget = el
      const run = () => {
        if (activeTarget !== el || !document.contains(el)) return
        const latest = el.getAttribute('data-tip')
        if (!latest || !latest.trim()) return hide()
        tipEl.textContent = latest
        positionFor(el)
      }
      if (immediate) run()
      else showTimer = setTimeout(run, 260)
    }

    document.addEventListener('pointerover', (e) => {
      const target = e.target && e.target.closest ? e.target.closest('[data-tip]') : null
      if (!target) {
        if (activeTarget) hide()
        return
      }
      scheduleShow(target, false)
    }, true)

    document.addEventListener('pointerout', (e) => {
      if (!activeTarget) return
      const next = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-tip]') : null
      if (next !== activeTarget) hide()
    }, true)

    document.addEventListener('focusin', (e) => {
      const target = e.target && e.target.closest ? e.target.closest('[data-tip]') : null
      if (target) scheduleShow(target, false)
    }, true)

    document.addEventListener('focusout', hide, true)
    document.addEventListener('pointerdown', hide, true)
    document.addEventListener('scroll', hide, true)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') hide()
    }, true)

    return { hide }
  }

  UI.initTooltip = initTooltip
})()
