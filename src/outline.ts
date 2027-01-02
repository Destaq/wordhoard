import type { Chapter, Project } from './types.ts'
import type { BookPage } from './book-page.ts'
import type { Editor } from './editor.ts'
import { bookDefinitions, type Definitions } from './references.ts'
import { isArticle, isWhole } from './articles.ts'
import { chapterName, scenes, unitTitle, type Scene } from './scenes.ts'
import { $, escape, ib, tell } from './ui.ts'
import { leaveWriting, returnToWriting } from './glass.ts'
import { chapterSize, number, plural } from './journal.ts'

let pinned = false
// Moving over wraps the text again, so keep the line being read in place.
function keepPlace(change: () => void) {
  const line = document.elementsFromPoint(innerWidth * .6, innerHeight * .4).find(el => el.matches('.ln'))
  const before = line?.getBoundingClientRect().top ?? 0
  change()
  if (line) window.scrollBy(0, line.getBoundingClientRect().top - before)
}
// How far a pinned panel was scrolled when another chapter opened.
let scrolled = 0
// The outline marks the scene that crosses a line about a third of the way
// down the window. A scene chosen here starts on that line.
const READING = .31
interface Spot { chapter: Chapter, scene: number }
interface Outlined { text: string, definitions?: Definitions, list: Scene[], lines: number[] }
const outlines = new WeakMap<Chapter, Outlined>()
export function setupOutline(ed: Editor, project: Project, chapter: Chapter, book: Pick<BookPage, 'root' | 'at' | 'open'>, nameChanged: () => void) {
  const trigger = $('[data-action="outline"]')
  // Only pin the panel when it fits in the margin of the full writing column. On
  // an iPad on its side the page moves over instead. 66rem is wider than any
  // iPad held upright, including while the keyboard makes that page look wide.
  const touch = matchMedia('(pointer: coarse)').matches
  const wide = matchMedia(touch ? '(min-width: 66rem)' : '(min-width: 87rem)')
  const move = (change: () => void) => touch && wide.matches ? keepPlace(change) : change()
  let panel: HTMLDialogElement | undefined, timer: number | undefined, sizes: ResizeObserver | undefined
  const story = project.kind === 'story', part = isArticle(project) ? 'Section' : 'Scene', whole = isWhole(project)
  const links = bookDefinitions(project.chapters), definitions = links.size ? links : undefined
  let source: string | undefined, drawn: Scene[] = []
  let shownName = chapterName(project, chapter)
  // The marked chapter and its row, and the marked scene.
  let shown: Chapter | undefined, page: HTMLButtonElement | undefined, marked: HTMLButtonElement | undefined
  // The row that opening from the keyboard focused, until a key is used there.
  let entered: HTMLButtonElement | undefined, browsing = false, placed = 0
  const buttons: HTMLButtonElement[] = [], rows = new Map<string, HTMLButtonElement>()
  // Finding scenes means parsing the chapter, so read each text only once.
  function outlined(c: Chapter) {
    const text = c === chapter ? source ?? ed.value : c.text
    const refs = c === chapter ? ed.definitions : definitions
    const known = outlines.get(c)
    if (known?.text === text && (known.definitions === refs || !text.includes('['))) return known
    // Scenes start at positions in the text with plain line endings, which is
    // also how the page draws it.
    const list = scenes(text, refs, project.kind === 'script', part), plain = text.replace(/\r\n?/g, '\n'), lines: number[] = []
    let line = 0, at = 0
    for (const {start} of list) {
      for (; at < start; at++) if (plain[at] === '\n') line++
      lines.push(line)
    }
    const next = {text, definitions:refs, list, lines}
    outlines.set(c, next)
    return next
  }
  const sceneAt = (pos: number) => story ? 0 : Math.max(0, outlined(chapter).list.findLastIndex(s => s.start <= pos))
  const dockTop = () => document.querySelector('#dock')?.getBoundingClientRect().top ?? innerHeight
  function visible(pos?: number) {
    const {top, bottom} = ed.caretRect(pos)
    return top >= (document.querySelector('.project-top')?.getBoundingClientRect().bottom ?? 0) && bottom <= dockTop()
  }

  // The scene someone chose, or is typing in, stays marked until they scroll.
  // It can be too close to the end of the book to reach the reading line, and
  // each new line moves that end. The page fills in above without moving the
  // editor, so the editor's own place in the window tells whether they did. A
  // hand resting on the trackpad moves it by less than a line.
  let held: {pos: number, top: number} | undefined
  const top = () => ed.getBoundingClientRect().top
  const hold = (pos = ed.selectionStart) => { held = {pos, top:top()} }
  function seen(): Spot {
    if (held && Math.abs(top() - held.top) < 24 && visible(held.pos)) return {chapter, scene:sceneAt(held.pos)}
    held = undefined
    // At the bottom of the page nothing more can reach the reading line.
    const bottom = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 2
    // Scrolling rounds to whole pixels.
    const line = bottom ? dockTop() : innerHeight * READING + 2
    return book.at(line, c => story ? [0] : outlined(c).lines) ?? {chapter, scene:0}
  }
  // While the caret is in sight the writer is working there, so the keys go
  // on from its scene. Once it has scrolled away they go on from the scene
  // being read, or they would jump back to a page left behind. Nobody sees
  // the caret while reading.
  const from = (): Spot => !ed.reading && visible() ? {chapter, scene:sceneAt(ed.selectionStart)} : seen()

  let frame: number | undefined, stale = false
  const schedule = () => { frame ??= requestAnimationFrame(follow) }
  function resized() {
    if (held) held.top = top()
    schedule()
  }
  function follow() {
    frame = undefined
    // While someone types, the scenes are looked up again at the next pause.
    if (panel?.open && !stale) mark(seen())
  }
  function mark({chapter:c, scene}: Spot) {
    const row = rows.get(c.id), focus = document.activeElement
    if (focus && focus === entered && (c !== shown || (story ? row : buttons[scene]) !== marked)) {
      // Opening from the keyboard focuses the marked row. Someone who scrolls
      // the page next is reading, so let go of the row and follow the page.
      entered = undefined
      panel?.focus({preventScroll:true})
    } else if (c !== shown && buttons.some(button => button === focus)) return // The focused row keeps its scene.
    if (row !== page) {
      page?.removeAttribute('aria-current')
      page = row
      row?.setAttribute('aria-current', 'page')
    }
    if (!story) draw(outlined(c).list)
    const button = story ? row : buttons[scene]
    if (button === marked && c === shown) return
    shown = c
    if (!story) {
      marked?.removeAttribute('aria-current')
      button?.setAttribute('aria-current', 'location')
    }
    marked = button
    reveal()
  }
  function reveal() {
    // Leave the panel alone while someone moves through it.
    const focus = document.activeElement
    if (!panel || !marked || browsing || focus !== panel && panel.contains(focus)) return
    const at = marked.getBoundingClientRect(), box = panel.getBoundingClientRect()
    if (at.bottom > box.bottom || at.top < box.top) panel.scrollTop += at.top - box.top - box.height / 3
    placed = panel.scrollTop
  }
  function draw(list: Scene[]) {
    if (!panel || list === drawn) return
    const box = $('.scene-list', panel), previous = drawn
    drawn = list
    // An edit can finish updating after the writer has tabbed into the
    // outline. Keep the buttons and their focus as counts change.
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
  }
  function refresh() {
    stale = false
    if (source !== ed.value) {
      source = ed.value
      const count = rows.get(chapter.id)?.querySelector('small')
      if (count) count.textContent = number(chapterSize({...chapter, text:source}, ed.definitions))
    }
    follow()
  }
  function updateTitle() {
    const name = chapterName(project, chapter)
    if (shownName === name) return
    shownName = name
    nameChanged()
    const row = rows.get(chapter.id)
    if (row) $('span', row).textContent = name
  }
  function edited() {
    clearTimeout(timer)
    held = undefined
    if (panel) hold()
    else if (chapter.title) return
    stale = true
    timer = setTimeout(() => {
      if (!chapter.title) updateTitle()
      refresh()
    }, 180)
  }
  function hide(refocus = true) {
    if (!panel) return
    let y = scrollY
    trigger.setAttribute('aria-expanded', 'false')
    trigger.removeAttribute('aria-controls')
    const closing = panel
    move(() => { closing.close(); closing.remove() })
    // On an iPad the page has just moved over, with the line being read in place.
    if (touch && wide.matches) y = scrollY
    panel = shown = page = marked = entered = undefined
    drawn = []
    buttons.length = 0
    rows.clear()
    window.removeEventListener('scroll', schedule)
    window.removeEventListener('resize', resized)
    sizes?.disconnect()
    wide.removeEventListener('change', resize)
    if (!refocus) return
    returnToWriting(ed)
    // WebKit still scrolls to a caret out of sight. Stay on the page being read.
    if (scrollY !== y) window.scrollTo(scrollX, y)
  }
  // Put the caret's line, or another one, on the reading line.
  function land(pos = ed.selectionStart) {
    window.scrollBy(0, ed.caretRect(pos).top - innerHeight * READING)
    browsing = false
    settle(pos)
  }
  function settle(pos?: number) {
    hold(pos)
    follow()
    reveal()
  }
  function jump({chapter:to, scene}: Spot) {
    const start = outlined(to).list[scene]?.start
    if (start === undefined) return
    if (to !== chapter) return book.open({chapter:to.id, pos:start, scene:true})
    back(start)
  }
  // Return to the chapter being written, at its caret or somewhere else. Someone
  // reading goes to where it starts.
  function back(pos?: number) {
    if (!panel) leaveWriting()
    if (!wide.matches) hide(false)
    returnToWriting(ed)
    if (pos !== undefined) ed.setSelectionRange(pos)
    land(pos === undefined && ed.reading ? 0 : undefined)
  }
  function show(keyboard = false, at?: number) {
    leaveWriting()
    panel = document.createElement('dialog')
    panel.className = 'outline'
    panel.id = 'manuscript-outline'
    panel.tabIndex = -1
    panel.setAttribute('aria-labelledby', 'outline-title')
    panel.innerHTML = `<header><h2 id="outline-title">Outline</h2>${ib('outline', 'x', 'Close outline')}</header>
      ${story ? '' : `<h3>${part === 'Scene' || whole ? part + 's' : 'In this section'} <span>Words</span></h3><div class="scene-list"></div>`}
      ${whole ? '' : `<h3>${unitTitle(project)}s${story ? ' <span>Words</span>' : ''}</h3><div class="outline-chapters">${project.chapters.map(c =>
        `<button type="button" data-action="open" data-id="${project.id}" data-chapter="${c.id}">
          <span>${escape(chapterName(project, c))}</span>${story ? `<small>${number(chapterSize(c, definitions))}</small>` : ''}</button>`).join('')}</div>`}`
    panel.addEventListener('click', ev => {
      const button = ev.target instanceof Element && ev.target.closest('button')
      // The first click of a double-click has already opened this row, and
      // another one may be under the pointer by now.
      if (button && ev.detail > 1) return ev.stopPropagation()
      if (button && button.dataset.scene !== undefined) {
        const spot = {chapter:shown ?? chapter, scene:Number(button.dataset.scene)}
        refresh()
        jump(spot)
      }
      if (ev.target === panel && panel) {
        const box = panel.getBoundingClientRect()
        if (ev.clientX < box.left || ev.clientX > box.right || ev.clientY < box.top || ev.clientY > box.bottom) hide()
      }
    })
    panel.addEventListener('keydown', ev => {
      entered = undefined
      if (!panel || ev.altKey || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.isComposing) return
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return
      const rows = Array.from(panel.querySelectorAll('button'))
      const at = rows.findIndex(row => row === (ev.target === panel ? marked : ev.target))
      if (at < 0) return
      ev.preventDefault()
      const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? rows.length - 1 : at + (ev.key === 'ArrowUp' ? -1 : 1)
      rows[next]?.focus()
    })
    // Only the person scrolls the panel anywhere but where it was placed.
    panel.addEventListener('scroll', () => {
      if (panel?.matches(':hover') && panel.scrollTop !== placed) browsing = true
    }, {passive:true})
    panel.addEventListener('pointerleave', () => { browsing = false })
    panel.addEventListener('focusout', schedule)
    panel.addEventListener('cancel', ev => { ev.preventDefault(); hide() })
    for (const row of panel.querySelectorAll<HTMLButtonElement>('.outline-chapters button')) rows.set(row.dataset.chapter ?? '', row)
    const opening = panel
    ed.before(opening)
    trigger.setAttribute('aria-expanded', 'true')
    trigger.setAttribute('aria-controls', panel.id)
    if (wide.matches) move(() => { opening.open = true })
    else panel.showModal()
    browsing = false
    if (at === undefined) {
      refresh()
      if (keyboard || !wide.matches || trigger.matches(':focus-visible')) {
        entered = marked
        marked?.focus()
      }
    } else {
      // Opening another chapter rebuilds the panel before the page has moved
      // there. List its scenes and leave the rows where they were.
      browsing = true
      mark({chapter, scene:sceneAt(ed.selectionStart)})
      browsing = false
      panel.scrollTop = at
      schedule()
    }
    placed = panel.scrollTop
    window.addEventListener('scroll', schedule, {passive:true})
    window.addEventListener('resize', resized)
    // Chapters filling in, late fonts and a new text size move the page
    // without scrolling it.
    sizes = new ResizeObserver(resized)
    sizes.observe(book.root)
    wide.addEventListener('change', resize)
  }
  function resize() {
    hide()
    pinned = false
  }
  ed.addEventListener('input', edited)
  if (pinned && wide.matches) show(false, scrolled)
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
      const {chapter:here, scene:at} = from(), scene = at + delta
      if (outlined(here).list[scene]) return jump({chapter:here, scene})
      const next = project.chapters[project.chapters.indexOf(here) + delta]
      if (!next) return tell(`At the ${delta < 0 ? 'first' : 'last'} ${part.toLowerCase()}.`)
      jump({chapter:next, scene:delta < 0 ? outlined(next).list.length - 1 : 0})
    },
    // The next or previous chapter, for the keys.
    beside: (delta: number) => project.chapters[project.chapters.indexOf(from().chapter) + delta],
    // Keep the caret's scene marked where the app has just put the writer, or
    // the scene of a match it has just shown them.
    hold: settle,
    land,
    back,
    dispose() {
      scrolled = panel?.scrollTop ?? 0
      clearTimeout(timer)
      ed.removeEventListener('input', edited)
      hide(false)
    },
  }
}
