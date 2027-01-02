import { chapterCopy, type ChapterCopy, type Editor } from './editor.ts'
import { bookDefinitions } from './references.ts'
import { glass } from './glass.ts'
import { isWhole } from './articles.ts'
import { unitOf, unitTitle } from './scenes.ts'
import { breakMark } from './markdown.ts'
import type { Chapter, Project } from './types.ts'

// A manuscript reads as one page. The chapter being written is the only
// editor. The rest are still copies in the same type, and a click turns one
// into the editor, so saving, credit and undo only ever deal with a chapter.
// y holds the clicked line in place. near scrolls only as far as it must.
// scene puts pos where the outline puts the start of a scene.
export interface Place { chapter: string, pos: number, y?: number, near?: boolean, scene?: boolean }
interface Section { el: HTMLElement, title: HTMLButtonElement, copy?: ChapterCopy, key?: string }

// Scrolling the page from here would stop or jump a finger's own scroll.
let touches = 0, touched = false, moved = 0
if (typeof window !== 'undefined') {
  const count = (ev: TouchEvent) => { touches = ev.touches.length; touched = true; moved = performance.now() }
  for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) window.addEventListener(type, count, {passive: true, capture: true})
  window.addEventListener('scroll', () => { moved = performance.now() }, {passive: true})
}
const scrolling = () => touched && (touches > 0 || performance.now() - moved < glass.settle)

// The last of these places down the page that starts at or above y. Halving
// the list measures a handful of them, however long the book is.
function lastAbove(count: number, top: (i: number) => number | undefined, y: number) {
  let low = 0, high = count - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((top(middle) ?? Infinity) <= y) low = middle
    else high = middle - 1
  }
  return low
}

export type BookPage = ReturnType<typeof bookPage>
export function bookPage(open: (place: Place) => void) {
  const root = document.createElement('div')
  root.className = 'book'
  const more = document.createElement('button')
  more.type = 'button'
  more.className = 'text-btn new-chapter'
  more.dataset.action = 'append-chapter'
  const sections = new Map<string, Section>()
  let project: Project | undefined, live: Editor | undefined, liveId = ''
  let waiting: Chapter[] = [], timer: number | undefined
  let definitions = bookDefinitions([]), signature = ''

  const label = (chapter: Chapter, i: number) =>
    chapter.title || (project ? isWhole(project) ? project.title : unitTitle(project) + ' ' + (i + 1) : 'Chapter ' + (i + 1))

  // WebKit doesn't anchor scrolling. Hold the line being written in place
  // while the page changes above it.
  // The window scrolls by whole pixels, so make up for the last fraction, or
  // it would drift by a line while a long book fills in.
  let owed = 0
  function steady(change: () => void) {
    const top = live?.isConnected ? live.getBoundingClientRect().top - owed : undefined
    change()
    if (top === undefined || !live?.isConnected) return
    const moved = live.getBoundingClientRect().top - top
    owed = 0
    if (!moved) return
    window.scrollBy(0, moved)
    const left = live.getBoundingClientRect().top - top
    owed = Math.abs(left) < 1 ? left : 0
  }

  function fill(chapter: Chapter) {
    const section = sections.get(chapter.id)
    if (!section || chapter.id === liveId) return
    const key = chapter.text + (chapter.text.includes('[') ? '\0' + signature : '')
    if (section.copy && section.key === key) return
    section.copy?.el.remove()
    section.copy = chapterCopy(chapter.text, definitions, project?.kind === 'script')
    section.key = key
    section.el.append(section.copy.el)
  }

  // Long books arrive in short steps, nearest chapters first.
  function work() {
    timer = undefined
    if (!root.isConnected) return
    if (scrolling()) { timer = window.setTimeout(work, glass.settle); return }
    const until = performance.now() + 12
    steady(() => {
      do {
        const next = waiting.shift()
        if (!next) return
        fill(next)
      } while (performance.now() < until)
    })
    if (waiting.length) timer = window.setTimeout(work)
  }

  function section(id: string) {
    let found = sections.get(id)
    if (!found) {
      const el = document.createElement('section'), heading = document.createElement('h2')
      const title = document.createElement('button')
      title.type = 'button'
      heading.append(title)
      el.append(heading)
      found = {el, title}
      sections.set(id, found)
    }
    return found
  }

  function show(next: Project, chapter: Chapter, editor: Editor, extras: Element[]) {
    clearTimeout(timer)
    timer = undefined
    project = next
    definitions = bookDefinitions(next.chapters)
    signature = JSON.stringify([...definitions])
    const ids = new Set(next.chapters.map(c => c.id))
    for (const [id, {el}] of sections) if (!ids.has(id)) { el.remove(); sections.delete(id) }
    liveId = chapter.id
    live = editor
    const at = next.chapters.indexOf(chapter), kept = editor.closest('section')
    let previous: Element | null = null
    let left: Chapter | undefined
    for (const [i, c] of next.chapters.entries()) {
      const s = section(c.id), name = label(c, i), writing = c === chapter
      if (s.title.textContent !== name) s.title.textContent = name
      s.title.dataset.action = writing ? 'name-chapter' : 'open'
      s.title.title = writing ? 'Rename' : 'Write here'
      s.title.dataset.id = next.id
      s.title.dataset.chapter = c.id
      s.title.dataset.pos = '0'
      s.el.classList.toggle('writing', writing)
      s.el.setAttribute('aria-label', name)
      let wanted: Element | null = previous ? previous.nextElementSibling : root.firstElementChild
      // Moving the editor would take the caret out of it. Move the others.
      if (s.el === kept) while (wanted && wanted !== s.el) {
        const next: Element | null = wanted.nextElementSibling
        root.append(wanted)
        wanted = next
      }
      else if (wanted !== s.el) root.insertBefore(s.el, wanted)
      previous = s.el
      // Clear out the editor this one replaces, here or in the chapter just left.
      for (const child of [...s.el.children]) {
        if (child.id !== 'editor' && child.id !== 'pinned' || child === editor || extras.includes(child)) continue
        child.remove()
        left = c
      }
      if (writing) {
        s.copy?.el.remove()
        s.copy = undefined
        if (editor.parentElement !== s.el) s.el.append(...extras, editor)
      }
    }
    // The style sheet draws this over each break. The text stays as typed.
    const mark = next.kind === 'script' ? undefined : breakMark('', next)
    root.classList.toggle('marked', mark !== undefined)
    root.style.setProperty('--scene', '"' + (mark ?? '').replace(/["\\]/g, '\\$&') + '"')
    root.classList.toggle('single', next.chapters.length === 1 && !chapter.title)
    more.textContent = 'New ' + unitOf(next)
    if (isWhole(next)) more.remove()
    else root.append(more)
    waiting = next.chapters.filter(c => c !== chapter)
      .sort((a, b) => Math.abs(next.chapters.indexOf(a) - at) - Math.abs(next.chapters.indexOf(b) - at))
    if (left) fill(left)
    for (const c of waiting.splice(0, 2)) fill(c)
    if (waiting.length) timer = window.setTimeout(work)
  }

  function caretAt(x: number, y: number) {
    const spot = document.caretPositionFromPoint?.(x, y)
    if (spot) return {node: spot.offsetNode, offset: spot.offset}
    const range = document.caretRangeFromPoint?.(x, y)
    return range ? {node: range.startContainer, offset: range.startOffset} : undefined
  }
  let pressed: {x: number, y: number} | undefined
  root.addEventListener('pointerdown', ev => { pressed = {x:ev.clientX, y:ev.clientY} })
  root.addEventListener('click', ev => {
    // The first click of a double-click has already opened this chapter.
    if (ev.detail > 1 && ev.target instanceof Element && ev.target.closest('section>h2')) return ev.stopPropagation()
    const el = ev.target instanceof Element ? ev.target.closest('.chapter-copy') : null
    if (!el) return
    const found = [...sections].find(([, s]) => s.copy?.el === el)
    if (!found?.[1].copy) return
    if (ev.target instanceof HTMLInputElement) ev.preventDefault()
    // Nobody reading wants a caret in the chapter they touch.
    if (live?.reading) return
    if (ev.button || ev.shiftKey || ev.metaKey || ev.ctrlKey || ev.altKey) return
    // A drag selects text to copy. A click inside that selection still opens.
    const selection = document.getSelection()
    if (selection && !selection.isCollapsed &&
        (!pressed || Math.hypot(ev.clientX - pressed.x, ev.clientY - pressed.y) > 4)) return
    const spot = caretAt(ev.clientX, ev.clientY)
    const pos = spot && el.contains(spot.node) ? found[1].copy.offsetAt(spot.node, spot.offset) : 0
    const range = spot && document.createRange()
    range?.setStart(spot!.node, spot!.offset)
    // A blank line has no text to measure.
    const line = range?.getClientRects()[0] ?? (ev.target instanceof Element ? ev.target.closest('.ln') : null)?.getBoundingClientRect()
    open({chapter: found[0], pos, y: line ? (line.top + line.bottom) / 2 : ev.clientY})
  })

  return {
    root, show, steady, open,
    // The chapter at a height in the window, and which of its scenes, given
    // the lines they start on. A chapter not drawn yet has only its title.
    at(y: number, starts: (chapter: Chapter) => readonly number[]) {
      const chapters = project?.chapters ?? []
      const chapter = chapters[lastAbove(chapters.length, i => sections.get(chapters[i]?.id ?? '')?.el.getBoundingClientRect().top, y)]
      if (!chapter) return
      const text = chapter.id === liveId ? live : sections.get(chapter.id)?.copy?.el, lines = starts(chapter)
      return {chapter, scene: lastAbove(lines.length, i => text?.children[lines[i] ?? 0]?.getBoundingClientRect().top, y)}
    },
    // The space under a chapter belongs to that chapter. A click there goes
    // on from its last word, and one just under a title starts at the top.
    space(y: number) {
      if (!project || !live) return
      const found = [...project.chapters].reverse().find(c => (sections.get(c.id)?.el.getBoundingClientRect().top ?? Infinity) <= y)
      if (!found) return
      const writing = found.id === liveId
      const text = writing ? live : sections.get(found.id)?.copy?.el
      const box = text?.getBoundingClientRect(), above = !!box && y < box.top
      const pos = above ? 0 : writing ? live.value.length : found.text.replace(/\r\n?/g, '\n').length
      if (writing) {
        live.focus({preventScroll: true})
        live.setSelectionRange(pos)
      } else if (box) {
        const half = (parseFloat(getComputedStyle(text!).lineHeight) || 30) / 2
        open({chapter: found.id, pos, y: above ? box.top + half : box.bottom - half})
      } else open({chapter: found.id, pos, near: true})
    },
    // Carry the caret over the edge of a chapter with an unmodified arrow.
    cross(ev: KeyboardEvent) {
      if (!project || !live || !ev.key.startsWith('Arrow') || ev.isComposing || ev.shiftKey || ev.altKey || ev.metaKey || ev.ctrlKey) return
      const {selectionStart: start, selectionEnd: end} = live, length = live.value.length
      if (start !== end) return
      const line = parseFloat(getComputedStyle(live).lineHeight) || 30
      const caret = () => live!.caretRect()
      const up = ev.key === 'ArrowUp' && caret().top - live.caretRect(0).top < line / 2
      const down = ev.key === 'ArrowDown' && live.caretRect(length).bottom - caret().bottom < line / 2
      const back = up || ev.key === 'ArrowLeft' && !start
      if (!back && !down && !(ev.key === 'ArrowRight' && start === length)) return
      const next = project.chapters[project.chapters.findIndex(c => c.id === liveId) + (back ? -1 : 1)]
      if (!next) return
      ev.preventDefault()
      open({chapter: next.id, pos: back ? next.text.replace(/\r\n?/g, '\n').length : 0, near: true})
    },
    dispose() {
      clearTimeout(timer)
      waiting = []
    },
  }
}
