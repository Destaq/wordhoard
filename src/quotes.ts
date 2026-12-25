import { bookLanguage, elided, quoteMarks, type Marks } from './language.ts'
import { isRecord } from './types.ts'

// Browsers and web views change some of the quotes a writer types and miss
// others, so a text ends up with both kinds. Wordhoard does it by itself, for
// each quote as it's typed. The Mac app passes on the writer's own setting and
// marks. Where the keyboard sees to the quotes, as on an iPhone, leave them be.
let mode: 'curly' | 'straight' | 'keyboard' = 'keyboard'
let known: Record<string, Marks> = {}

const isMarks = (value: unknown): value is Marks =>
  Array.isArray(value) && value.length === 4 && value.every(mark => typeof mark === 'string' && /^\s?[^\s\p{L}\p{N}]\s?$/u.test(mark))
export function useQuotes(settings: unknown) {
  mode = !isRecord(settings) || typeof settings.on !== 'boolean' ? 'keyboard' : settings.on ? 'curly' : 'straight'
  const marks = isRecord(settings) && isRecord(settings.marks) ? settings.marks : {}
  known = Object.fromEntries(Object.entries(marks).filter((entry): entry is [string, Marks] => isMarks(entry[1])))
}
export const quoteStyle = () => mode

export function marksFor(texts: readonly string[]): Marks {
  const language = bookLanguage(texts, navigator.language)
  const [open, close, openInner, closeInner] = known[language] ?? known[language.slice(0, 2)] ?? quoteMarks(language)
  return [open, close, openInner, closeInner, language]
}

const letter = /[\p{L}\p{M}\p{N}]$/u, digit = /\p{N}$/u
const feet = /\p{N}['′’]\s?\p{N}+$/u
const marks = /["'“”„‘’‚‛‹›«»]+$/
// Emphasis typed by hand shows its first marker until the last one is there.
const marker = /(?<=^|[\s([{—–\-/"'“„‘‚‹«])[*_~=]+$/

// The mark that closes the speech still open on this line, if any. A passage
// can hold the marks of another language, so go by the one it was opened with.
function closing(left: string, [open, close]: Marks) {
  if (open === close) return (left.split(open).length - 1) % 2 ? close : ''
  let last = -1, found = ''
  for (const [a, b] of [[open, close], ['“', '”'], ['„', '“'], ['«', '»']] as const) {
    const at = left.lastIndexOf(a.trim())
    // In „these“ the same mark closes, unless it stands before a word.
    if (at > last && (a.trim() !== close.trim() || /(?:^|[\s([{])$/.test(left.slice(0, at))) && !left.includes(b.trim(), at + 1)) { last = at; found = b }
  }
  return found
}

// `left` and `right` are the words around the quote, without any Markdown.
export function curl(mark: string, left: string, right: string, use: Marks): string {
  const [open, close, openInner, closeInner, language = ''] = use
  left = left.replace(marker, '')
  const speech = closing(left, use)
  // An apostrophe inside a word closes nothing.
  const at = openInner === closeInner ? -1 : left.lastIndexOf(openInner.trim())
  const inner = at >= 0 && !new RegExp(closeInner.trim() + '(?![\\p{L}\\p{N}])', 'u').test(left.slice(at + 1))
  const word = left.replace(marks, ''), dash = /[—–\-/]$/.test(word)
  const start = !word || /[\s([{]$/.test(word) || dash && !(mark === '"' ? speech : inner)
  if (mark === '"') {
    // A space before the closing mark is ordinary in French.
    if (speech && /\s$/.test(left) && /^\s/.test(speech)) return speech.trim()
    if (start) return speech && left.endsWith(open) ? close : open
    // Inches and seconds, as in 6'2". After a number, only speech can end.
    return digit.test(left) && (!speech || feet.test(left)) ? mark : speech || close
  }
  if (letter.test(left) && /^\p{L}/u.test(right)) return '’'
  if (digit.test(left) && !inner) return mark
  if (!start) return inner ? closeInner : '’'
  if (inner && left.endsWith(openInner)) return closeInner
  return elided(right, language) ? '’' : openInner
}

const near = 2000
export function curlText(text: string, left: string, right: string, use: Marks) {
  let done = left.slice(-near), from = 0
  const start = done.length
  for (const {0: mark, index} of text.matchAll(/["']/g)) {
    done += text.slice(from, index)
    from = index + 1
    done += curl(mark, done.slice(-near), text.slice(from, from + 20) + right.slice(0, 20), use)
  }
  return done.slice(start) + text.slice(from)
}
export const straighten = (text: string) => text.replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"')

// Only the next letters tell some quotes apart: ‘ becomes ’ in ’tis and the
// ’90s, and the straight mark in 1990's was no measurement after all. Don't
// wait for the end of the word, which may be the last one: ’em can still
// become ‘embers. Only ’n, the start of so many words, has to wait.
export const inWord = /^[\p{L}\p{N}]{1,8}$/u
export interface Typed { at: number, key: string, mark: string, open?: string }
export function settled(typed: Typed, before: string, after: string, [,,,, language = '']: Marks) {
  const {key, mark} = typed
  if (key !== "'" || mark === '’' && !typed.open) return
  if (letter.test(before)) return /^\p{L}/u.test(after) ? '’' : undefined
  const now = after.toLowerCase() !== 'n' && elided(after, language) ? '’' : typed.open ?? mark
  if (now === mark) return
  typed.open ??= mark
  return now
}

// Correcting only the quotes is what macOS does when it curls them itself.
export const sameButQuotes = (a: string, b: string) => {
  const plain = (text: string) => straighten(text).replace(/\s?[«»]\s?/g, '"')
  return a !== b && plain(a) === plain(b)
}

// The other fields are the browser's own, so keep its Undo there as well.
const fields = '#title,#find-with,#all-with,#tool-prompt-list,[name=author],[name=legalName],[name=byline],[name=display],[name=address]'
const words = (event: InputEvent) => event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
export function installQuotes() {
  document.addEventListener('beforeinput', event => {
    if (mode === 'keyboard' || event.inputType !== 'insertReplacementText') return
    const field = event.target, range = event.getTargetRanges?.()[0]
    let old = ''
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
      old = field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
    else if (range) {
      const live = document.createRange()
      live.setStart(range.startContainer, range.startOffset)
      live.setEnd(range.endContainer, range.endOffset)
      old = live.toString()
    }
    if (!sameButQuotes(old, words(event))) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)

  let last: Typed & {field: Element} | undefined, busy = false
  type Field = HTMLInputElement | HTMLTextAreaElement
  function put(field: Field, start: number, end: number, text: string) {
    field.setSelectionRange(start, end)
    if (document.execCommand?.('insertText', false, text)) return
    field.setRangeText(text, start, end, 'end')
    field.dispatchEvent(new InputEvent('input', {inputType: 'insertText', data: text, bubbles: true}))
  }
  document.addEventListener('beforeinput', event => {
    const field = event.target, data = words(event), typed = last
    if (busy) return
    last = undefined
    if (mode === 'keyboard' || !data || !event.cancelable || !/^insert(Text|ReplacementText|FromDictation|DictationText)$/.test(event.inputType) ||
        !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || !field.matches(fields)) return
    const {value, selectionStart, selectionEnd} = field, at = selectionStart ?? 0, end = selectionEnd ?? at
    const from = value.lastIndexOf('\n', at - 1) + 1, right = value.slice(end).split('\n', 1)[0] ?? ''
    let before = value.slice(from, at), apostrophe: string | undefined
    if (mode === 'curly' && typed?.field === field && typed.at >= from && typed.at < at && at === end && value.charAt(typed.at) === typed.mark) {
      const since = value.slice(typed.at + 1, at) + data
      apostrophe = settled(typed, value.slice(from, typed.at), since + right, marksFor([value]))
      if (apostrophe) before = before.slice(0, typed.at - from) + (typed.mark = apostrophe) + before.slice(typed.at + 1 - from)
      if (inWord.test(since)) last = typed
    }
    const mark = mode === 'straight' ? event.inputType === 'insertText' ? data : straighten(data) : /["']/.test(data) ? curlText(data, before, right, marksFor([value])) : data
    if (mark !== data || apostrophe) {
      event.preventDefault()
      busy = true
      if (typed && apostrophe) put(field, typed.at, typed.at + 1, apostrophe)
      put(field, at, end, mark)
      busy = false
    }
    if (/^["']$/.test(data)) last = {field, at, key: data, mark}
  }, true)
  // Undo selects a mark it brings back. The next key mustn't replace it.
  document.addEventListener('input', event => {
    const field = event.target
    if (!(event instanceof InputEvent) || event.inputType !== 'historyUndo' ||
        !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || !field.matches(fields)) return
    const {value, selectionStart, selectionEnd} = field
    if (/^["'‘]$/.test(value.slice(selectionStart ?? 0, selectionEnd ?? 0))) field.setSelectionRange(selectionEnd, selectionEnd)
  }, true)
}
