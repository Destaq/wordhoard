import { watchModal } from './highlight.ts'
import { readHost } from './host.ts'
import { isRecord } from './types.ts'

// WebKit only checks a word while it's typed, and forgets it when a line is
// drawn again. On iOS it doesn't even mark what is typed. So the app checks
// every line near the screen, and the marks are a CSS highlight, which never
// touches the text, the caret or undo.
type Host = (message: Record<string, unknown>) => Promise<unknown> | undefined
interface Part { node: Text, at: number }
interface Mark { range: Range, drawn: AbstractRange, text: string, at: number, length: number }
interface Line { marks: Mark[], missing: string[] }

const ios = readHost().platform === 'ios'
export const canHighlight = typeof Highlight !== 'undefined' && !!CSS.highlights

// The words as the writer sees them. A backslash takes no room, so it doesn't
// split a word. Other markers, code and note numbers do.
export function visibleWords(line: Element | DocumentFragment) {
  const parts: Part[] = []
  let text = ''
  function walk(node: Node) {
    for (const child of node.childNodes) {
      if (child instanceof Text) {
        parts.push({node: child, at: text.length})
        text += child.data
      } else if (child instanceof Element) {
        if (!child.matches('.mk,.bullet,.pipe,code,sup')) walk(child)
        else if (child.textContent !== '\\') text += ' '
      }
    }
  }
  if (!(line instanceof Element && line.matches('.code,.fence'))) walk(line)
  return {text, parts}
}

// Without paragraphs, a whole chapter can be a single line. Its sentences
// stay the same pieces when the writer changes one of them.
export const pieces = (text: string) => text.length <= 4000 ? [text] :
  text.split(/(?<=[.!?…]["'”’)]*\s)/).flatMap(part => part.match(/[^]{1,4000}(?!\S)|[^]{1,4000}/g) ?? [])

// macOS keeps a.b, a_b, a-b and a’s together as one word, but leaves out the
// quote mark, the apostrophe or the double hyphen at the end of a word.
const word = /[\p{L}\p{M}\p{N}]+(?:['’._\u00ad\u2011-][\p{L}\p{M}\p{N}]+)*/gu
const letters = /^(?:[\p{L}\p{M}\p{N}'’]|-(?!-))*$/u
const typing = /^insert(Text|CompositionText|FromComposition)$|^delete(Content|Word|SoftLine|HardLine)/

function validSpans(value: unknown, count: number): value is number[][] {
  return Array.isArray(value) && value.length === count &&
    value.every(spans => Array.isArray(spans) && spans.length % 2 === 0 && spans.every(Number.isSafeInteger))
}

export function setupSpelling(root: HTMLElement, host: Host,
    correct: (range: Range, text: string, y: number) => void, unsupported: () => void) {
  const highlight = new Highlight()
  const shown = new Map<Element, Line>(), changed = new Set<Element>()
  // What the system said about each piece of text. Until it has seen a new one,
  // the words it has already called misspelled keep their marks.
  const known = new Map<string, number[]>(), wrong = new Set<string>()
  let on = false, composing = false, behind = false, frame = 0, busy = false, answered = false, round = 0
  let unwatch: (() => void) | undefined
  let typed: {node: Node, offset: number} | undefined, held: Element | undefined
  let target: {mark: Mark, y: number} | undefined
  // While accents or characters are composed here, its marks move along with
  // their words. The others don't, as WebKit draws slower when it has to follow.
  let composed: Element | undefined

  const schedule = () => { if (on && !composing && !behind) frame ||= requestAnimationFrame(update) }

  function clear(line: Element) {
    for (const {drawn} of shown.get(line)?.marks ?? []) highlight.delete(drawn)
    shown.delete(line)
  }

  // Wait until the word at the caret is finished, as other Mac apps do.
  function caret(line: Element, parts: Part[]) {
    if (!typed || !line.contains(typed.node)) return -1
    const {node, offset} = typed, point = document.createRange()
    point.setStart(node, offset)
    let at = 0
    for (const part of parts) {
      if (part.node === node) return part.at + offset
      if (point.comparePoint(part.node, 0) <= 0) at = part.at + part.node.length
    }
    return at
  }

  function draw(line: Element) {
    clear(line)
    const {text, parts} = visibleWords(line), stop = caret(line, parts)
    const marks: Mark[] = [], missing: string[] = []
    let start = 0, first = 0
    if (/\S/.test(text)) for (const piece of pieces(text)) {
      let spans = known.get(piece)
      if (!spans) {
        missing.push(piece)
        spans = [...piece.matchAll(word)].flatMap(m => wrong.has(m[0]) ? [m.index, m[0].length] : [])
      }
      for (let i = 0; i < spans.length; i += 2) {
        const at = spans[i] ?? 0, length = spans[i + 1] ?? 0, from = start + at, to = from + length
        if (from < stop && letters.test(text.slice(from, stop))) { held = line; continue }
        // Spans come in order, so carry on from the same text node.
        while (from >= (parts[first + 1]?.at ?? Infinity)) first++
        let last = first
        while (to > (parts[last + 1]?.at ?? Infinity)) last++
        const a = parts[first], b = parts[last]
        if (!a || !b) continue
        const range = document.createRange()
        range.setStart(a.node, Math.min(from - a.at, a.node.length))
        range.setEnd(b.node, Math.min(to - b.at, b.node.length))
        const drawn = line === composed ? range : new StaticRange(range)
        highlight.add(drawn)
        marks.push({range, drawn, text: piece, at, length})
      }
      start += piece.length
    }
    shown.set(line, {marks, missing})
  }

  // Lines are in order down the page, so look for the first one in view.
  function near(margin: number, lines: Set<Element>) {
    for (const el of root.querySelectorAll('.live-editor,.chapter-copy')) {
      const box = el.getBoundingClientRect()
      // The layout for printing hides the editor.
      if (!box.height || box.bottom < -margin || box.top > innerHeight + margin) continue
      let from = 0, to = el.children.length
      while (from < to) {
        const middle = from + to >> 1
        if ((el.children[middle]?.getBoundingClientRect().bottom ?? 0) < -margin) from = middle + 1
        else to = middle
      }
      for (let line = el.children[from]; line; line = line.nextElementSibling ?? undefined) {
        if (line.getBoundingClientRect().top > innerHeight + margin) break
        lines.add(line)
      }
    }
  }

  function update() {
    frame = 0
    // A screen above and below as well, so a scroll finds its marks ready.
    const lines = new Set<Element>()
    near(0, lines)
    near(innerHeight, lines)
    for (const line of [...shown.keys()]) if (!lines.has(line)) clear(line)
    for (const line of lines) if (!shown.has(line) || changed.has(line)) draw(line)
    changed.clear()
    void ask()
  }

  function trim() {
    if (wrong.size > 2000) wrong.clear()
    if (known.size < 2000) return
    const used = new Set([...shown.keys()].flatMap(line => pieces(visibleWords(line).text)))
    for (const piece of known.keys()) if (!used.has(piece)) known.delete(piece)
  }

  async function ask() {
    if (busy || !on) return
    const texts = new Set<string>()
    let size = 0
    for (const {missing} of shown.values()) for (const text of missing) {
      if (texts.size < 200 && size < 20000) { texts.add(text); size += text.length }
    }
    if (!texts.size) return
    busy = true
    const asked = [...texts], turn = round
    let timer: number | undefined, pause = 100
    try {
      const late = new Promise<null>(resolve => { timer = window.setTimeout(resolve, 5000, null) })
      const reply = await Promise.race([host({action: 'spelling', texts: asked}), late])
      if (reply !== null && !validSpans(reply, asked.length)) throw Error('Couldn’t check the spelling.')
      answered ||= !!reply
      if (reply && on && turn === round) {
        for (const [i, text] of asked.entries()) {
          const spans = reply[i] ?? []
          known.set(text, spans)
          for (const [token] of text.matchAll(word)) wrong.delete(token)
          for (let j = 0; j < spans.length; j += 2) wrong.add(text.slice(spans[j], (spans[j] ?? 0) + (spans[j + 1] ?? 0)))
        }
        for (const [line, {missing}] of [...shown]) if (missing.some(text => texts.has(text))) draw(line)
        trim()
      }
    } catch {
      pause = 1000
      // An app without this check leaves it to the browser.
      if (!answered) { show(false); unsupported() }
    } finally {
      clearTimeout(timer)
      setTimeout(() => { busy = false; void ask() }, pause)
    }
  }

  // The dictionary or language may be different now.
  function recheck(forget?: string) {
    if (forget) wrong.delete(forget)
    known.clear()
    round++
    for (const line of shown.keys()) changed.add(line)
    schedule()
  }

  const observer = new MutationObserver(records => {
    for (const {target} of records) {
      const line = (target instanceof Element ? target : target.parentElement)?.closest('.ln')
      if (line) changed.add(line)
    }
    schedule()
  })
  const size = new ResizeObserver(schedule)
  function onInput(ev: Event) {
    const caret = document.getSelection(), node = caret?.focusNode
    typed = ev instanceof InputEvent && typing.test(ev.inputType) && node && caret.isCollapsed ?
      {node, offset: caret.focusOffset} : undefined
  }
  function onSelection() {
    const caret = document.getSelection()
    if (ios) tellSelected(caret)
    if (!typed || caret?.focusNode === typed.node && caret.focusOffset === typed.offset) return
    typed = undefined
    if (held) changed.add(held)
    held = undefined
    schedule()
  }
  // iOS has its own menu for a selected word, with its corrections. The app only
  // adds a way to learn the word, or to forget one it has learned.
  let told = '-'
  function tellSelected(selection: Selection | null) {
    const range = selection?.isCollapsed === false && selection.rangeCount ? selection.getRangeAt(0) : undefined
    // A word is on one line, and a long selection takes time to read.
    const line = range && [...shown].find(([line]) => line.contains(range.startContainer) && line.contains(range.endContainer))?.[1]
    const at = range && line?.marks.find(mark =>
      mark.range.isPointInRange(range.startContainer, range.startOffset) && mark.range.isPointInRange(range.endContainer, range.endOffset))
    const chosen = line && !at ? range?.toString().trim() ?? '' : ''
    const text = at ? at.text.slice(at.at, at.at + at.length) : /^\S{1,100}$/.test(chosen) ? chosen : ''
    const key = (at ? '+' : '-') + text
    if (key === told) return
    told = key
    host({action: 'misspelling', text, at: 0, length: at ? text.length : 0})?.catch(() => {})
  }
  // The Mac app adds the corrections to its own menu, which opens after this event.
  function onMenu(ev: MouseEvent) {
    // The pointer may be on something in front of the word, like the sticky bar.
    const line = [...shown].find(([line]) => ev.target instanceof Node && line.contains(ev.target))?.[1]
    const mark = line?.marks.find(({range}) => [...range.getClientRects()].some(box =>
      ev.clientX >= box.left && ev.clientX <= box.right && ev.clientY >= box.top && ev.clientY <= box.bottom))
    target = mark && {mark, y: ev.clientY}
    const {text, at, length} = mark ?? {text: '', at: 0, length: 0}
    host({action: 'misspelling', text, at, length})?.catch(() => {})
  }
  function onNative(event: Event) {
    const detail: unknown = event instanceof CustomEvent ? event.detail : null
    if (!isRecord(detail) || typeof detail.word !== 'string') return
    if (detail.kind === 'learned') recheck(detail.word)
    if (detail.kind !== 'correct' || !target) return
    const {mark: {range, text, at, length}, y} = target
    target = undefined
    if (visibleWords(range.cloneContents()).text === text.slice(at, at + length)) correct(range, detail.word, y)
  }
  const onFocus = () => recheck()
  // Leave the text alone while accents or characters are being composed.
  function onComposition(ev: Event) {
    composing = ev.type === 'compositionstart'
    if (composed) changed.add(composed)
    const node = document.getSelection()?.focusNode ?? null
    composed = composing ? [...shown.keys()].find(line => line.contains(node)) : undefined
    if (composed) draw(composed)
    schedule()
  }

  function clearAll() {
    cancelAnimationFrame(frame)
    frame = 0
    CSS.highlights.delete('spelling')
    highlight.clear()
    shown.clear(); changed.clear()
    held = target = undefined
  }
  function onModal(open: boolean) {
    behind = open
    if (open) return clearAll()
    CSS.highlights.set('spelling', highlight)
    schedule()
  }

  function show(next: boolean) {
    if (next === on) return
    on = next
    const listen = on ? 'addEventListener' : 'removeEventListener'
    root[listen]('input', onInput)
    root[listen]('compositionstart', onComposition)
    root[listen]('compositionend', onComposition)
    document[listen]('selectionchange', onSelection)
    if (!ios) document[listen]('contextmenu', onMenu as EventListener)
    window[listen]('scroll', schedule)
    window[listen]('resize', schedule)
    window[listen]('focus', onFocus)
    window[listen]('wordhoard-native', onNative)
    if (on) {
      observer.observe(root, {childList: true, characterData: true, subtree: true})
      size.observe(root)
      unwatch = watchModal(onModal)
      return
    }
    if (told !== '-') tellSelected(null)
    unwatch?.()
    observer.disconnect()
    size.disconnect()
    clearAll()
    known.clear(); wrong.clear()
    typed = composed = undefined
    composing = false
    round++
  }
  return {show}
}
