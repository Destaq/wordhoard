import { bookLanguage, elided, quoteMarks, type Marks } from './language.ts'
import { isRecord } from './types.ts'

// Browsers and web views change some of the quotes a writer types and miss
// others, so a text ends up with both kinds. Wordhoard does it by itself, for
// each quote as it's typed. The Mac app passes on the writer's own setting and
// marks. Where the keyboard sees to the quotes, as on an iPhone that checks the
// spelling, leave them be.
let mode: 'curly' | 'straight' | 'keyboard' = 'keyboard'
let known: Record<string, Marks> = {}

const isMarks = (value: unknown): value is Marks =>
  Array.isArray(value) && value.length === 4 && value.every(mark => typeof mark === 'string' && /^\s?[^\s\p{L}\p{N}]\s?$/u.test(mark))
export function useQuotes(settings: unknown) {
  mode = !isRecord(settings) || typeof settings.on !== 'boolean' ? 'keyboard' : settings.on ? 'curly' : 'straight'
  const marks = isRecord(settings) && isRecord(settings.marks) ? settings.marks : {}
  known = Object.fromEntries(Object.entries(marks).filter((entry): entry is [string, Marks] => isMarks(entry[1])))
}
// An iPhone only curls quotes where its spell check is on. That is the writer's
// setting on the page, and always off in the other fields.
let checks = false
export function keyboardCurls(on: boolean) { checks = on }
export const quoteStyle = (field = false) => mode !== 'keyboard' || !follows || checks && !field || typedKind === 'straight' ? mode : 'curly'

// The iPhone doesn't tell apps how its keyboard is set, so go by the last quote
// it typed for the writer. Straight ones may be a choice. Then change nothing.
const typedKey = 'ink:typed-quotes'
let follows = false, typedKind: 'curly' | 'straight' | undefined
export function followKeyboard(on = true) {
  follows = on
  typedKind = undefined
  if (on) try {
    const kept = localStorage.getItem(typedKey)
    if (kept === 'curly' || kept === 'straight') typedKind = kept
  } catch {}
}
export const typesStraight = () => follows && typedKind === 'straight'
function noteTyped(event: InputEvent) {
  if (!follows || !checks || !event.data || !/^insert(?:Text|ReplacementText)$/.test(event.inputType) ||
      event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
  const kind = /^["']$/.test(event.data) ? 'straight' : /^[“”„‘’‚«»]$/.test(event.data) ? 'curly' : typedKind
  if (kind === typedKind) return
  typedKind = kind
  if (kind) try { localStorage.setItem(typedKey, kind) } catch {}
}
// The kind of quotes this writer's text should have, or undefined to leave
// them all. Before the first quote on a phone, `text` has to show the kind.
export function quoteKind(text = '') {
  const style = quoteStyle()
  if (style !== 'keyboard') return style
  if (!follows || typedKind === 'straight') return
  return typedKind || !/["']/.test(text) || /[“”„‘’‚]/.test(text) ? 'curly' : undefined
}

export function marksFor(texts: readonly string[]): Marks {
  const language = bookLanguage(texts, navigator.language)
  const [open, close, openInner, closeInner] = known[language] ?? known[language.slice(0, 2)] ?? quoteMarks(language)
  return [open, close, openInner, closeInner, language]
}

const letter = /[\p{L}\p{M}\p{N}]$/u, digit = /\p{N}$/u
// Chinese, Japanese, Thai and a few others put no space before a quotation.
const unspaced = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const afterUnspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u3000-\u303fー\uff01-\uff65]\p{M}*[,:;.!?]?$/u
const feet = /\p{N}['′’]\s?[\p{N}./]+$/u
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

// Whether the speech still ends later on the line, so that a mark after a
// number has to be inches, as in "It's 10" wide," or "a 4" by 6" card".
function endsLater(right: string, [open, close]: Marks) {
  const line = right.split('\n', 1)[0] ?? ''
  if (/^\s*(?:by|x|×)\s*\p{N}/iu.test(line)) return true
  for (const {0: mark, index} of line.matchAll(/["“”„«»]/g)) {
    if (mark !== '"') return mark === close.trim() && mark !== open.trim()
    const before = line.charAt(index - 1)
    if (!digit.test(before)) return !!before && !/[\s([{—–\-/]/.test(before)
  }
  return false
}

// `left` and `right` are the words around the quote, without any Markdown.
export function curl(mark: string, left: string, right: string, use: Marks): string {
  const [open, close, openInner, closeInner, language = ''] = use
  left = left.slice(left.lastIndexOf('\n') + 1).replace(marker, '')
  const speech = closing(left, use)
  // An apostrophe inside a word closes nothing.
  const at = openInner === closeInner ? -1 : left.lastIndexOf(openInner.trim())
  const inner = at >= 0 && !new RegExp(closeInner.trim() + '(?![\\p{L}\\p{N}])', 'u').test(left.slice(at + 1))
  const word = left.replace(marks, ''), dash = /[—–\-/]$/.test(word)
  const start = !word || /[\s([{]$/.test(word) || (dash || afterUnspaced.test(word)) && !(mark === '"' ? speech : inner)
  if (mark === '"') {
    // A space before the closing mark is ordinary in French.
    if (speech && /\s$/.test(left) && /^\s/.test(speech)) return speech.trim()
    if (start) return speech && left.endsWith(open) ? close : open
    // Inches and seconds, as in 6'2". After a number, only speech can end.
    return digit.test(left) && (!speech || feet.test(left) || endsLater(right, use)) ? mark : speech || close
  }
  if (letter.test(left) && /^\p{L}/u.test(right) && !(afterUnspaced.test(left) && (inner || unspaced.test(right)))) return '’'
  if (digit.test(left) && !inner) return mark
  if (!start) return inner ? closeInner : '’'
  if (inner && left.endsWith(openInner)) return closeInner
  return elided(right, language) ? '’' : openInner
}

const near = 2000, ahead = 500
export function curlText(text: string, left: string, right: string, use: Marks) {
  let done = left.slice(-near), from = 0
  const start = done.length
  for (const {0: mark, index} of text.matchAll(/["']/g)) {
    done += text.slice(from, index)
    from = index + 1
    done += curl(mark, done.slice(-near), text.slice(from, from + ahead) + right.slice(0, ahead), use)
  }
  return done.slice(start) + text.slice(from)
}
export const straighten = (text: string) => text.replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"')
// A line with the marks of another language, as in „so“ or «so», keeps them.
export const foreign = (line: string) => /[„‚‹›«»]/.test(line)
export const straightText = (text: string) => text.replace(/.+/g, line => foreign(line) ? line : straighten(line))
// Quotes of the writer's own kind in words that come from somewhere else.
export function ownQuotes(text: string, left = '', right = '', use: () => Marks = () => marksFor([left + text + right])) {
  const kind = quoteKind(left + text + right)
  return kind === 'straight' ? straightText(text) : kind && /["']/.test(text) ? curlText(text, left, right, use()) : text
}

// Only the next letters tell some quotes apart: ‘ becomes ’ in ’tis and the
// ’90s, and the straight mark in 1990's was no measurement after all. Don't
// wait for the end of the word, which may be the last one: ’em can still
// become ‘embers. Only ’n, the start of so many words, has to wait.
export const inWord = /^[\p{L}\p{N}]{1,8}$/u
export interface Typed { at: number, key: string, mark: string, open?: string }
export function settled(typed: Typed, before: string, after: string, [,,,, language = '']: Marks) {
  const {key, mark} = typed
  if (key !== "'" || mark === '’' && !typed.open) return
  if (letter.test(before)) return /^\p{L}/u.test(after) && !(afterUnspaced.test(before) && unspaced.test(after)) ? '’' : undefined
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
  document.addEventListener('beforeinput', noteTyped, true)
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
    const style = quoteStyle(true), phone = style === 'keyboard', brought = /^insertFrom(Paste|Drop)$/.test(event.inputType)
    // Straight quotes typed on a phone where its keyboard would curl them stay.
    if (phone && (!follows || /^insert(Text|ReplacementText)$/.test(event.inputType))) return
    if (!data || !event.cancelable || !brought && !/^insert(Text|ReplacementText|FromDictation|DictationText)$/.test(event.inputType) ||
        !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || !field.matches(fields)) return
    // A mark pasted without any words may be the very kind the writer wants.
    if (brought && (!/[\p{L}\p{N}]/u.test(data) || /[\r\n]/.test(data) && field instanceof HTMLInputElement)) return
    const {value, selectionStart, selectionEnd} = field, at = selectionStart ?? 0, end = selectionEnd ?? at
    const from = value.lastIndexOf('\n', at - 1) + 1, right = value.slice(end).split('\n', 1)[0] ?? ''
    let before = value.slice(from, at), apostrophe: string | undefined
    if (style === 'curly' && typed?.field === field && typed.at >= from && typed.at < at && at === end && value.charAt(typed.at) === typed.mark) {
      const since = value.slice(typed.at + 1, at) + data
      apostrophe = settled(typed, value.slice(from, typed.at), since + right, marksFor([value]))
      if (apostrophe) before = before.slice(0, typed.at - from) + (typed.mark = apostrophe) + before.slice(typed.at + 1 - from)
      if (inWord.test(since)) last = typed
    }
    const mark = event.inputType === 'insertText' && style === 'straight' ? data :
      style === 'curly' ? curlText(data, before, right, marksFor([value])) : ownQuotes(data, before, right, () => marksFor([value]))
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
