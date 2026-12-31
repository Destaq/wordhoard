import type { Editor } from './editor.ts'
import { host, tellHost } from './host.ts'
import { isRecord } from './types.ts'
import { modal, tell } from './ui.ts'

// The app's own keyboard bar and menus act on the page through these names.
const names = ['undo', 'redo', 'bold', 'italic', 'heading', 'quote', 'scene', 'link', 'open-link', 'find', 'replace', 'focus',
  'sprint', 'outline', 'jump', 'versions', 'next-chapter', 'previous-chapter', 'today', 'dismiss', 'hide-keyboard'] as const
export type Command = typeof names[number]
export const isCommand = (name: unknown): name is Command => names.some(known => known === name)

const send = (ed: Editor, inputType: string) =>
  ed.dispatchEvent(new InputEvent('beforeinput', {inputType, bubbles: true, cancelable: true}))
const shortcut = (key: string, target: EventTarget, modifiers: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true, ...modifiers}))

// Swap a marker at the start of a line, leaving the selection on the same words.
function mark(ed: Editor, from: number, old: number, marker: string) {
  const {selectionStart: start, selectionEnd: end} = ed
  const move = (at: number) => at < from ? at : Math.max(from, at - old) + marker.length
  ed.setSelectionRange(from, from + old)
  ed.steadily(() => {
    if (marker) ed.insertText(marker)
    else if (old) send(ed, 'deleteContentBackward')
  })
  ed.setSelectionRange(move(start), move(end))
}
const lineStart = (text: string, at: number) => at ? text.lastIndexOf('\n', at - 1) + 1 : 0

// No heading, then the three sizes a manuscript uses, then none again.
function heading(ed: Editor) {
  const text = ed.value, from = lineStart(text, ed.selectionStart)
  const found = /^(#{1,6})[ \t]+/.exec(text.slice(from)), level = found?.[1]?.length ?? 0
  mark(ed, from, found?.[0].length ?? 0, level < 3 ? '#'.repeat(level + 1) + ' ' : '')
}
function quote(ed: Editor) {
  const text = ed.value, first = lineStart(text, ed.selectionStart), rows: {at: number, old: number}[] = []
  let at = first
  for (const line of text.slice(first).split('\n')) {
    if (at > first && at >= ed.selectionEnd) break
    if (line.trim() || at === first) rows.push({at, old: /^ {0,3}>[ \t]?/.exec(line)?.[0].length ?? 0})
    at += line.length + 1
  }
  const quoted = rows.every(row => row.old)
  // From the last line back, so the earlier positions stay right.
  for (const row of rows.reverse()) if (quoted || !row.old) mark(ed, row.at, row.old, quoted ? '' : '> ')
}
// The same keys a writer would press, so a short story starts its next scene.
function scene(ed: Editor) {
  const at = ed.selectionEnd
  ed.setSelectionRange(at)
  ed.insertText((at > lineStart(ed.value, at) ? '\n' : '') + '---')
  send(ed, 'insertParagraph')
}
function openLink(ed: Editor) {
  const node = document.getSelection()?.focusNode, near = node instanceof Element ? node : node?.parentElement
  const link = near && ed.contains(near) ? near.closest('.link') : null
  if (!link) return tell('Put the cursor in a link first.')
  link.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, metaKey: true}))
}

interface App {
  // The editor, if the writer can type in it now.
  editor(): Editor | undefined
  run(action: string): void
  step(delta: number): void
  dismiss(): void
}
export function runCommand(name: Command, app: App) {
  if (name === 'hide-keyboard') return document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined
  if (name === 'dismiss') return modal.open ? app.dismiss() : void shortcut('Escape', document.activeElement ?? document.body)
  // A dialog covers the page, exactly as it does for the shortcuts.
  if (modal.open) return
  switch (name) {
    case 'find': case 'replace': case 'focus': case 'outline': case 'versions': case 'today': return app.run(name)
    case 'sprint': return app.run('tool-timer')
    case 'jump': return app.run('switch')
    case 'next-chapter': return app.step(1)
    case 'previous-chapter': return app.step(-1)
  }
  const ed = app.editor()
  if (!ed) return
  switch (name) {
    case 'undo': return ed.undo()
    case 'redo': return ed.redo()
    case 'bold': send(ed, 'formatBold'); return
    case 'italic': send(ed, 'formatItalic'); return
    case 'heading': return heading(ed)
    case 'quote': return quote(ed)
    case 'scene': return scene(ed)
    case 'link':
      if (ed.selectionStart === ed.selectionEnd) return tell('Select the words to link first.')
      return void shortcut('k', ed, {metaKey: true})
    case 'open-link': return openLink(ed)
  }
}

export interface PageState { page: string, title: string, words: number, goal: number, count: boolean, editing: boolean, canUndo: boolean, canRedo: boolean, bold: boolean, italic: boolean, dialog: boolean }
// Tell the app what its bar should show, at most once a frame and only when
// something changed.
export function reportState(read: () => PageState) {
  if (host.platform !== 'ios') return () => {}
  let last = '', due = false
  function update() {
    if (due) return
    due = true
    requestAnimationFrame(() => {
      due = false
      const state = read(), key = JSON.stringify(state)
      if (key === last) return
      last = key
      tellHost({action: 'state', ...state})?.catch(() => { last = '' })
    })
  }
  for (const type of ['selectionchange', 'input', 'focusin', 'focusout', 'click', 'close']) document.addEventListener(type, update, true)
  for (const type of ['savestate', 'creditsettled', 'goalupdated']) window.addEventListener(type, update)
  return update
}

// The header comes back above the text. Show all of it or none, since iOS keeps
// taps under the clock for itself. The page grows a moment after the keyboard
// has gone, and a short one then slides back down.
function wholeHeader() {
  const check = () => {
    const mast = document.querySelector('#mast')?.getBoundingClientRect()
    if (!document.documentElement.dataset.keyboard && mast && mast.top < 0 && mast.bottom > 0) window.scrollTo(0, 0)
  }
  check()
  window.addEventListener('resize', check)
  setTimeout(() => window.removeEventListener('resize', check), 1000)
}

// Far down a long day the header is out of sight, and with it the way to
// Settings and the Library. It comes back when the page opens, when the keyboard
// goes, and when a finger pulls the page down a little, like the bars in Safari.
// Reading on or typing puts it away. A manuscript has a bar of its own.
let headerWatched = false, dragged = -Infinity
export function showHeader() {
  const root = document.documentElement
  if (host.platform !== 'ios') return
  // Whatever the page scrolls by itself from here isn't the finger.
  dragged = -Infinity
  if (!headerWatched) {
    headerWatched = true
    let last = scrollY, back = 0
    window.addEventListener('touchmove', () => { dragged = performance.now() }, {passive: true})
    window.addEventListener('scroll', () => {
      // Past either end the page only springs back.
      const at = Math.max(0, Math.min(scrollY, root.scrollHeight - innerHeight)), by = at - last
      last = at
      if (performance.now() - dragged > 3000) return
      back = by < 0 ? back - by : 0
      if (by > 0) delete root.dataset.header
      else if (back > 24) root.dataset.header = 'shown'
    }, {passive: true})
    document.addEventListener('beforeinput', () => { delete root.dataset.header }, true)
  }
  if (!root.dataset.keyboard) root.dataset.header = 'shown'
}

// The keyboard is the app's to measure. The page only needs to know it's there.
export function watchKeyboard(changed: () => void) {
  window.addEventListener('wordhoard-native', event => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : null
    if (!isRecord(detail) || detail.kind !== 'keyboard') return
    // A phone hides the header meanwhile. Keep the text where it is, except at
    // the very top, where the page should move up or show the header again.
    const text = document.querySelector('main > :not(.project-top,.notice)'), held = scrollY > 0, before = text?.getBoundingClientRect().top ?? 0
    if (detail.visible === 'yes') document.documentElement.dataset.keyboard = 'up'
    else delete document.documentElement.dataset.keyboard
    const moved = (text?.getBoundingClientRect().top ?? 0) - before
    if (held && moved) window.scrollBy(0, moved)
    if (detail.visible === 'yes') delete document.documentElement.dataset.header
    else { wholeHeader(); showHeader() }
    changed()
  })
}
