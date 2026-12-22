import type { Chapter, Project } from './types.ts'
import type { Editor } from './editor.ts'
import { chapterName, scenes, type Scene } from './scenes.ts'
import { $, ib, btn, tell } from './ui.ts'
import { number, plural } from './journal.ts'

// Only pin the panel when it fits in the margin of the full writing column.
let pinned = false
export function setupOutline(ed: Editor, project: Project, chapter: Chapter, nameChanged: () => void) {
  const trigger = $('[data-action="outline"]')
  const wide = matchMedia('(min-width: 87rem)')
  let panel: HTMLDialogElement | undefined, timer: number | undefined
  let source: string | undefined, list: Scene[] = []
  let shownName = chapterName(project, chapter)
  let marked: HTMLButtonElement | undefined
  const buttons: HTMLButtonElement[] = []
  function current() {
    const at = ed.selectionStart
    return Math.max(0, list.findLastIndex(s => s.start <= at))
  }
  function follow() {
    if (!panel?.open) return
    const button = buttons[current()]
    if (!button || button === marked) return
    marked?.removeAttribute('aria-current')
    marked = button
    button.setAttribute('aria-current', 'location')
    if (panel.contains(document.activeElement)) return
    const row = button.getBoundingClientRect(), box = panel.getBoundingClientRect()
    if (row.bottom > box.bottom || row.top < box.top) panel.scrollTop += row.top - box.top - box.height / 3
  }
  function refresh() {
    if (source === ed.value) return
    source = ed.value
    const previous = list
    list = scenes(source, ed.definitions)
    if (!panel?.open) return
    // An edit can finish updating after the writer has tabbed into the
    // outline. Keep the buttons and their focus as counts change.
    const box = $('.scene-list', panel)
    while (buttons.length > list.length) {
      const removed = buttons.pop()
      if (removed === document.activeElement) buttons[list.length - 1]?.focus()
      removed?.remove()
    }
    for (const [i, {title, words}] of list.entries()) {
      let button = buttons[i]
      if (!button) {
        button = document.createElement('button')
        button.type = 'button'
        button.dataset.scene = String(i)
        button.innerHTML = '<span></span><small></small>'
        box.append(button)
        buttons.push(button)
      } else if (title === previous[i]?.title && words === previous[i]?.words) continue
      $('span', button).textContent = title
      $('small', button).textContent = number(words)
      button.setAttribute('aria-label', title + ', ' + plural(words, 'word'))
    }
    follow()
  }
  function updateTitle() {
    const name = chapterName(project, chapter)
    if (shownName === name) return
    shownName = name
    nameChanged()
    if (panel?.open) $('.outline-chapters [aria-current]', panel).textContent = name
  }
  function edited() {
    clearTimeout(timer)
    if (!panel?.open && chapter.title) return
    timer = setTimeout(() => {
      if (!chapter.title) updateTitle()
      if (panel?.open) refresh()
    }, 180)
  }
  function hide(refocus = true) {
    if (!panel) return
    trigger.setAttribute('aria-expanded', 'false')
    trigger.removeAttribute('aria-controls')
    panel.close()
    panel.remove()
    panel = undefined
    marked = undefined
    buttons.length = 0
    document.removeEventListener('selectionchange', follow)
    wide.removeEventListener('change', resize)
    if (refocus) ed.focus({preventScroll:true})
  }
  function jump(index: number) {
    const scene = list[index]
    if (!scene) return tell(index < 0 ? 'At the first scene.' : 'At the last scene.')
    if (!wide.matches) hide(false)
    ed.focus({preventScroll:true})
    ed.setSelectionRange(scene.start)
    const rect = ed.caretRect(scene.start)
    window.scrollBy(0, rect.top - innerHeight * .31)
    follow()
  }
  function show(keyboard = false) {
    panel = document.createElement('dialog')
    panel.className = 'outline'
    panel.id = 'manuscript-outline'
    panel.setAttribute('aria-labelledby', 'outline-title')
    const book = project.kind === 'book'
    panel.innerHTML = `<header><h2 id="outline-title">Outline</h2>${ib('outline', 'x', 'Close outline')}</header>
      <h3>${book ? 'Scenes' : 'In this scene'} <span>Words</span></h3><div class="scene-list"></div>
      <h3>${book ? 'Chapters' : 'Scenes'}</h3><div class="outline-chapters">${project.chapters.map(c =>
        btn('open', chapterName(project, c), '', '', `data-id="${project.id}" data-chapter="${c.id}" ${c === chapter ? 'aria-current="page"' : ''}`)).join('')}</div>`
    panel.addEventListener('click', ev => {
      const button = ev.target instanceof Element && ev.target.closest('button')
      if (button && button.dataset.scene !== undefined) {
        refresh()
        jump(Number(button.dataset.scene))
      }
      if (ev.target === panel && panel) {
        const box = panel.getBoundingClientRect()
        if (ev.clientX < box.left || ev.clientX > box.right || ev.clientY < box.top || ev.clientY > box.bottom) hide()
      }
    })
    panel.addEventListener('keydown', ev => {
      if (!panel || ev.altKey || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.isComposing) return
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return
      const rows = Array.from(panel.querySelectorAll('button'))
      const at = rows.findIndex(row => row === ev.target)
      if (at < 0) return
      ev.preventDefault()
      const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? rows.length - 1 : at + (ev.key === 'ArrowUp' ? -1 : 1)
      rows[next]?.focus()
    })
    panel.addEventListener('cancel', ev => { ev.preventDefault(); hide() })
    ed.before(panel)
    trigger.setAttribute('aria-expanded', 'true')
    trigger.setAttribute('aria-controls', panel.id)
    if (wide.matches) panel.open = true
    else panel.showModal()
    source = undefined
    refresh()
    if (keyboard || !wide.matches || trigger.matches(':focus-visible')) marked?.focus()
    document.addEventListener('selectionchange', follow)
    wide.addEventListener('change', resize)
  }
  function resize() {
    hide()
    pinned = false
  }
  ed.addEventListener('input', edited)
  if (pinned && wide.matches) show()
  return {
    toggle(keyboard = false) {
      pinned = !panel && wide.matches
      if (panel) hide()
      else show(keyboard)
    },
    closeOverlay() {
      if (panel && !wide.matches) hide()
    },
    close() {
      if (!panel) return false
      pinned = false
      hide()
      return true
    },
    step(delta: number) {
      refresh()
      jump(current() + delta)
    },
    dispose() {
      clearTimeout(timer)
      ed.removeEventListener('input', edited)
      hide(false)
    },
  }
}
