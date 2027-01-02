// A live-formatting editor that behaves like a <textarea> holding Markdown.
//
// The text is the single source of truth: `value`, `selectionStart` and
// `selectionEnd` use the same plain-text offsets as a textarea, so word counts,
// search positions, saved files and backups see Markdown (`*italic*`,
// `**bold**`) and never any HTML.
//
// The page shows only the words. Italic and bold text is wrapped in <em> and
// <strong> elements that remember their Markdown delimiter (data-d), and no
// asterisk is ever in the page, so the browser has nothing hidden to trip
// over while editing. Each line is one block. After the browser types or
// deletes inside a line, the editor reads that line back as Markdown, maps
// the caret between page and text positions, and repaints only that line.
// Structural edits (Enter, paste, drop, cut, undo) go through the text model.

import { scriptReturn, scriptRows } from './script.ts'
import { wordConnector } from './journal.ts'
import { paintMatch } from './highlight.ts'
import { withoutRows } from './selection-rows.ts'
import { shortcutModifier } from './shortcuts.ts'
import { sameEnds } from './same-ends.ts'
import { attributed, copiedSource, normalizeTyping, transform, uniform, validIds, validOrigins, validSources } from './origins.ts'
import { isRecord, type EditSelection, type TextRanges } from './types.ts'
import { documentPaste, type PastePlace } from './paste-document.ts'
import { beginCut, takeCut, undoCut, redoCut } from './clipboard.ts'
import { address, inlineTokens, decodeProse, htmlParts, isSceneBreak, itemMarker, listMarkers, literalMarker,
  markdown as renderMarkdown, orderedMarker, safeLink } from './markdown.ts'
import { blocks, cells, sameBlock, splitPoint, type Block } from './blocks.ts'
import { appendDefinitions, bookDefinitions, combineChapters, manuscriptChapters, neededDefinitions, references,
  pasteReferences, splitDefinitions, type Definitions } from './references.ts'
import { glass, longPress } from './glass.ts'
import { hang } from './hanging.ts'
import { parsedProse, plainText } from './prose.ts'
import { elided, type Marks } from './language.ts'
import { curl, foreign, curlText, inWord, marksFor, ownQuotes, quoteKind, quoteStyle, settled, straighten, type Typed } from './quotes.ts'
import { dateLinks } from './at-dates.ts'
import { emptied, follow, manuscriptOf, placeOf } from './places.ts'
import type { Token } from './vendor/marked.esm.ts'
/** What a link at the cursor shows for its address. The app knows the projects. */
export const placeNames = {of:(_id: string) => 'manuscript'}
export { plainText }

export interface Editor extends HTMLDivElement {
  value: string
  readonly definitions?: Definitions
  readOnly: boolean
  reading: boolean
  placeholder: string
  readonly selectionStart: number
  readonly selectionEnd: number
  readonly selected: {start: number, end: number}
  readonly disposed: boolean
  readonly composition?: Promise<void>
  readonly styles: readonly string[]
  readonly selectionBeforeInput: EditSelection | undefined
  setChapters(chapters: readonly string[], definitions: Definitions): void
  setSelectionRange(start: number, end?: number): void
  highlight(start?: number, end?: number): void
  rangeAt(start: number, end: number): Range
  correct(start: number, end: number, text: string): void
  applyReplacement(text: string, caret: number, plan?: Pick<EditSelection, 'matches' | 'replacement'>): void
  choose(start: number, end: number, text: string): void
  plainAt(at: number): boolean
  insertText(text: string): void
  steadily(change: () => void): void
  insertSpeech(phrase: string, start: number, end: number): number
  setReadOnly(locked: boolean): void
  undo(): void
  redo(): void
  caretRect(pos?: number): DOMRect
  dispose(): void
  history(): History
  resume(history: History): void
}
export interface History { text: string, past: Snapshot[], future: Snapshot[], spared?: Spared }
// Straight or curly quotes an Undo gave back. The writer wants those.
interface Spared { text: string, at: number[] }

export interface EchoSelection { source: string, start: number, end: number, text: string }

// A Markdown span can cross emphasis or contain a decoded entity. Check
// both the range the editor will replace and the letters the writer sees.
export function selectEcho(ed: Editor, {source, start, end, text}: EchoSelection) {
  const expected = source.replace(/\r\n?/g, '\n')
  if (ed.value !== expected || !text || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || end <= start || end > expected.length || /[\n<>\[\]]/.test(expected.slice(start, end))) return false
  ed.focus({preventScroll:true})
  ed.setSelectionRange(start, end)
  const selection = document.getSelection()
  if (ed.value === expected && ed.selectionStart === start && ed.selectionEnd === end &&
      selection && ed.contains(selection.anchorNode) && selection.toString() === text &&
      !selection.anchorNode?.parentElement?.closest('.mk,.fence,.note,sup')) return true
  ed.setSelectionRange(start)
  ed.blur()
  return false
}

interface Caret { node: Node, offset: number }
interface Snapshot extends Pick<TextRanges, 'origins' | 'sources' | 'ids'> { start: number, end: number, text: string, replacement?: boolean, cut?: string, pending?: Pending, quote?: boolean, evened?: boolean }
interface Reach { start: number, end: number }
interface Kept { styles: Delimiter[], left: number }
// Some letters typed in a style stay outside its delimiters: spaces at an
// edge, or punctuation Markdown can't mark there. `loose` counts them back
// from the caret, and the next letter takes up the ones in `tail` again.
// Switching a style leaves the letters already typed as they `were`.
interface Pending { at: number, styles: Delimiter[], tail?: string, loose?: number, were?: Pending | null }

const BLOCKS = new Set('DIV,P,LI,H1,H2,H3,H4,H5,H6,BLOCKQUOTE,PRE,UL,OL,TABLE,TR'.split(','))
// The HTML parser drops NUL. Show another character so offsets still match.
const escapes: Record<string, string> = {'&':'&amp;','<':'&lt;','>':'&gt;','\0':'\ufffd'}
const escapeText = (s: string) => s.replace(/[&<>\0]/g, c => escapes[c] ?? c)
// macOS Dictation can commit text directly, replace a phrase (WebKit
// may provide text/plain instead of data), or finish a composition.
const typed = /^insert(Text|ReplacementText|FromComposition|FromDictation|DictationText)$/
const isText = (node: Node): node is Text => node.nodeType === 3
const isElement = (node: Node): node is Element => node.nodeType === 1

// Whitespace on either side of a styled run stays outside its delimiters.
function splitSpaces(text: string) {
  const rest = text.trimStart(), core = rest.trimEnd()
  return {lead: text.slice(0, text.length - rest.length), core, trail: rest.slice(core.length)}
}

// A run carries the location of its visible text in the Markdown and the
// delimiters around it, outermost first. Never edit by slicing a delimiter.
// For a link we keep the entire closing ](destination) as its style.
// A span that crosses a physical line owns only the markers on that line.
type Delimiter = string | {style: string, open: string, close: string}
interface Run {
  text: string
  from: number
  styles: Delimiter[]
  splitAt?: number
  clipped?: boolean
  destination?: {from: number, start: number, end: number, href: string}
  shortcut?: {from: number, to: number, label: string}
  span?: {from: number, to: number}
  token?: string
}
type Style = '*' | '**' | '~~' | '=='
const linkStyle = (url: string) => '](' + url.replaceAll('(', '%28').replaceAll(')', '%29') + ')'
const symbol = (d: Delimiter) => typeof d === 'string' ? d : d.style
const open = (d: Delimiter) => typeof d !== 'string' ? d.open : d.startsWith(']') ? '[' : d
const close = (d: Delimiter) => typeof d !== 'string' ? d.close : d === '[^' || d === '[' ? ']' : d
const kind = (d: Delimiter) => symbol(d).startsWith(']') ? '[' : symbol(d).replaceAll('_', '*')
const literal = (text: string, from = 0, styles: Delimiter[] = []): Run => ({text, from, styles})
const syntax = /[*_~`\[=]/

// Use the reading view's inline lexer, including CommonMark's rules for
// dividing *** between nested spans. Keep raw source (even escapes and HTML)
// for all text so each DOM position round-trips through the model.
function inline(source: string, from = 0, parsed?: Token[]): Run[] {
  if (!parsed && !syntax.test(source)) return [literal(source, from)]
  const runs: Run[] = []
  function visit(tokens: Token[], pos: number, styles: Delimiter[]) {
    for (const token of tokens) {
      const {raw, type} = token
      let d: Delimiter = ''
      if (type === 'fragment') d = {style:token.style, open:token.open, close:token.close}
      else if (type === 'strong' || type === 'highlight') d = raw.slice(0, 2)
      else if (type === 'em') d = raw[0] ?? ''
      else if (type === 'del') d = raw.startsWith('~~') ? '~~' : '~'
      else if (type === 'codespan') d = /^`+/.exec(raw)?.[0] ?? ''
      else if (type === 'footnote') d = '[^'
      else if (type === 'link' && raw.startsWith('[')) {
        const end = 1 + (token.tokens ?? []).reduce((n, t) => n + t.raw.length, 0)
        if (raw[end] === ']') d = raw.slice(end)
      }
      if (!d) runs.push({...literal(raw, pos, styles), token:type})
      else {
        const index = runs.length
        const start = open(d).length, body = raw.slice(start, raw.length - close(d).length)
        const nested = [...styles, d]
        // Canonical DOM order for the shorthand ***both***.
        const children = 'tokens' in token ? token.tokens : undefined
        const child = children?.[0]
        if (d === '*' && child?.type === 'strong' && child.raw === body && body.startsWith('**')) {
          visit(child.tokens ?? [], pos + 3, [...styles, '**', '*'])
        } else if (children?.length && children.map(t => t.raw).join('') === body) {
          visit(children, pos + start, nested)
        } else runs.push(literal(body, pos + start, nested))

        // Use the original token boundary to reopen every delimiter when
        // adjacent spans look identical.
        const first = runs[index], prev = runs[index - 1]
        if (first && prev && shared(prev.styles, first.styles) > styles.length) first.splitAt = styles.length
        const end = pos + raw.length
        if (!styles.length) {
          const span = {from:pos, to:end}
          for (const run of runs.slice(index)) run.span = span
        }
        if (first && type === 'link' && typeof d === 'string') {
          const destination = {from:pos, start:end - d.length + 1, end, href:decodeProse(token.href)}
          for (const run of runs.slice(index)) run.destination = destination
          if (d === ']' || d === '][]') {
            const shortcut = {from:pos + 1, to:end - d.length, label:body}
            for (const run of runs.slice(index)) run.shortcut = shortcut
          }
        }
      }
      pos += raw.length
    }
  }
  visit(parsed ?? inlineTokens(source), from, [])
  return runs
}

// A shortcut's label is also its ID. Preserve that ID before changing
// the visible label. Offsets still refer to the original source.
function expandShortcut(run: Run, label: string) {
  run.styles = run.styles.map(d => d === ']' || d === '][]' ? '][' + label + ']' : d)
}
function expandShortcuts(runs: Run[], start: number, end: number, copying = false) {
  for (const run of runs) {
    const ref = run.shortcut
    if (!ref || start > ref.to || end < ref.from || copying && start <= ref.from && end >= ref.to) continue
    expandShortcut(run, ref.label)
  }
}

function openingQuote(left: string) {
  const quote = left.slice(-1)
  if (!/["'“‘]/.test(quote)) return false
  if (/(?:^|[\s([{—–])[*_~`]*["'“‘]$/u.test(left)) return true
  // After a comma or colon, look for the other end of the dialogue on this line.
  if (!/[,:]/.test(left.charAt(left.length - 2))) return false
  const opener = quote === '“' ? '„' : quote === '‘' ? '‚' : quote
  const at = left.lastIndexOf(opener, left.length - 2)
  return at < 0 || at < left.lastIndexOf('\n') || /\s/.test(left.charAt(at + 1))
}

function spaceBetween(left: string, right: string) {
  if (!left || !right || /[\s([{„‚«—–]$/u.test(left) || /^[\s.,;:!?…%)\]}”»—–]/u.test(right)) return ''
  if (wordConnector.test(left.slice(-1)) && !/['’]$/.test(left)) return ''
  // ’Tis and ’90s are words of their own, unlike the ’s of a name.
  if (wordConnector.test(right.charAt(0)) && !right.startsWith("'") && !(right.startsWith('’') && elided(right.slice(1), 'en'))) return ''
  // A new result may start with a suffix ('s notebook) or open a quotation.
  if (/[\p{L}\p{M}\p{N}]$/u.test(left) && /^'(?:s|d|m|t|ll|re|ve)(?![\p{L}\p{M}\p{N}])/iu.test(right)) return ''
  if (openingQuote(left) || /^["'“‘](?:$|[\s.,;:!?…%)\]}—–*_~`])/u.test(right)) return ''
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。！？、，]$/u.test(left) &&
      /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。！？、，]/u.test(right)) return ''
  return ' '
}

function shared(a: Delimiter[], b: Delimiter[]) {
  let i = 0
  while (i < a.length && a[i] === b[i]) {
    // Adjacent footnotes refer to separate notes, even without a space.
    if (a[i] === '[^' && a !== b) break
    i++
  }
  return i
}

const marker = (s: string) => s ? '<span class="mk">' + escapeText(s) + '</span>' : ''
const attribute = (s: string) => escapeText(s).replaceAll('"', '&quot;')

// Map a decoded character back to its original spelling on the next edit.
function proseHtml(text: string) {
  let html = '', start = 0
  for (const m of text.matchAll(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi)) {
    const value = decodeProse(m[0])
    if (m[0] === value) continue
    html += escapeText(text.slice(start, m.index)) +
      `<span contenteditable="false" data-source="${attribute(m[0])}">${escapeText(value)}</span>`
    start = m.index + m[0].length
  }
  return html + escapeText(text.slice(start))
}
// A date after an @ links to its day. The element adds nothing to the text.
function datedHtml(text: string, write: (s: string) => string) {
  let html = '', at = 0
  for (const {day, start, end} of dateLinks(text)) {
    html += write(text.slice(at, start)) + `<span class="link" data-day="${day}" role="link">${write(text.slice(start, end))}</span>`
    at = end
  }
  return html + write(text.slice(at))
}

function htmlRuns(runs: Run[], places = true) {
  let html = '', prev: Delimiter[] = []
  const tag = (d: Delimiter) => {
    switch (kind(d)) {
      case '*': return 'em'
      case '**': return 'strong'
      case '~': case '~~': return 'del'
      case '==': return 'mark'
      case '[': return 'span'
      case '[^': return 'sup'
      default: return 'code'
    }
  }
  for (const {styles, text, splitAt, destination, token, shortcut} of [...runs, literal('')]) {
    const n = Math.min(splitAt ?? Infinity, shared(prev, styles))
    for (const d of prev.slice(n).reverse()) {
      html += '</' + tag(d) + '>'
      if (typeof d === 'string' && d.startsWith(']') && d.length > 1)
        html += '<span class="mk url">' + (places && manuscriptOf(d.slice(2, -1)) ? `<span contenteditable="false" data-source="${attribute(d.slice(1))}">(${placeNames.of(manuscriptOf(d.slice(2, -1))!)})</span>`
          : escapeText(d.slice(1))) + '</span>'
    }
    for (const d of styles.slice(n)) {
      const href = kind(d) === '[' && destination?.href
      const id = href && places && manuscriptOf(href)
      const link = id ? ` data-manuscript="${id}" class="link" role="link"` : href && safeLink(href) ? ` data-url="${attribute(href)}" class="link" role="link"` : ''
      const end = typeof d === 'string' ? '' : ` data-close="${d.close}"`
      const ref = shortcut && kind(d) === '[' ? ' data-shortcut' : ''
      html += `<${tag(d)} data-d="${open(d)}"${end}${link}${ref}>`
    }
    const plain = !token || token === 'text'
    if (plain && places && text.includes('@') && !styles.some(d => kind(d) === '[' || kind(d) === '[^' || kind(d).startsWith('`')))
      html += datedHtml(text, token ? proseHtml : escapeText)
    else if (token === 'html') html += marker(text)
    else if (token === 'text') html += proseHtml(text)
    else if (token === 'escape') html += marker(text.slice(0, 1)) + escapeText(text.slice(1))
    else html += escapeText(text)
    prev = styles
  }
  return html
}

// Clip the visible runs at source offsets. A missing left or right delimiter
// is supplied by the run itself, even for selections crossing several lines.
function clip(runs: Run[], start: number, end: number, balance?: 'open' | 'close' | 'both'): Run[] {
  const out: Run[] = []
  let fragments: Map<Delimiter, Delimiter> | undefined
  const complete = (d: Delimiter) => {
    if (!balance || typeof d === 'string') return d
    if (balance === 'both' || (balance === 'open' ? d.close : d.open)) return d.style
    if (d[balance]) return d
    // shared() compares identity. Nested runs must share one outer span.
    fragments ??= new Map()
    if (!fragments.has(d)) fragments.set(d, {...d, [balance]:d.style})
    return fragments.get(d) ?? d
  }
  for (const run of runs) {
    const {from, text, splitAt} = run
    const a = Math.max(start, from), b = Math.min(end, from + text.length)
    // An empty label belongs to the right side of a split at its caret.
    if (a < b || (!text && from >= start && from < end)) {
      // A copied fragment needs both markers. At a line break only supply
      // the one on the cut side, leaving the other end on its original line.
      const styles = balance ? run.styles.map(complete) : run.styles
      out.push({...run, styles, text:text.slice(a - from, b - from), from:a, clipped:b - a < text.length,
        splitAt:a === from ? splitAt : undefined})
    }
  }
  return out
}

// Spaces common to two styled words belong inside the span. At either
// edge move them out, so e.g. splitting "*one two*" yields "*one*" and " *two*".
function trimRuns(runs: Run[]) {
  const out: Run[] = []
  let spaces = '', styles: Delimiter[] = []
  for (const run of runs) {
    const link = kind(run.styles.at(-1) ?? '') === '['
    const {lead, core, trail} = symbol(run.styles.at(-1) ?? '').startsWith('`') || link && !run.clipped
      ? {lead: '', core: run.text, trail: ''} : splitSpaces(run.text)
    spaces += lead
    styles = styles.slice(0, shared(styles, run.styles))
    if (!core && (!link || run.clipped)) continue
    if (spaces) out.push(literal(spaces, 0, styles))
    out.push({...run, text:core})
    spaces = trail
    styles = run.styles
  }
  if (spaces) out.push(literal(spaces))
  return out
}

const lengthOf = (runs: Run[]) => runs.reduce((n, run) => n + run.text.length, 0)
const visible = (runs: Run[]) => runs.map(r => r.text).join('')

// Underscores cannot split a word. Conversely, when two italic passages
// touch opposite ends of the same bold span, ***a* b *c*** is ambiguous to
// CommonMark. Use __ for that outer pair, retaining * around each passage.
function delimiters(runs: Run[]) {
  const boundary = (i: number) => Math.min(shared(runs[i - 1]?.styles ?? [], runs[i]?.styles ?? []), runs[i]?.splitAt ?? Infinity)
  for (const [i, run] of runs.entries()) {
    const depth = boundary(i)
    for (let k = depth; k < run.styles.length; k++) {
      const d = run.styles[k]
      if (typeof d !== 'string' || (d !== '**' && !d.startsWith('_'))) continue
      let end = i + 1
      while (end < runs.length && boundary(end) > k) end++
      // Letters in a neighbouring span can have delimiters between them
      // and this underscore. Only a directly adjacent letter matters.
      const prev = runs[i - 1], next = runs[end]
      const innerWord = depth === k && prev?.styles.length === k && /[\p{L}\p{N}]$/u.test(prev.text) ||
        boundary(end) === k && next?.styles.length === k && /^[\p{L}\p{N}]/u.test(next.text)
      const splitItalic = d === '**' && run.styles[k + 1] === '*' && runs[end - 1]?.styles[k + 1] === '*' &&
        runs.slice(i, end).some(r => r.styles[k + 1] !== '*')
      if (d.startsWith('_') && innerWord || splitItalic && !innerWord) {
        for (const r of runs.slice(i, end)) {
          r.styles = r.styles.slice()
          // Joining "*_one_\ntwo*" makes the underscores intraword.
          // The outer emphasis already covers this word.
          if (innerWord && r.styles[k - 1] === kind(d)) r.styles.splice(k, 1)
          else r.styles[k] = splitItalic ? '__' : kind(d)
        }
      }
    }
  }
  return runs
}

// Serialize neighbouring runs together. A gap has three possible positions:
// inside the span to its left, between the spans, or inside the right one.
// Map selection and caret while writing, including when a pair disappears.
function write(runs: Run[], start = 0, end = start) {
  let text = '', pos = 0, prev: Delimiter[] = []
  let left = 0, gap = 0, right = 0, mapped = false
  for (const run of [...delimiters(trimRuns(runs)), literal('')]) {
    const {styles} = run
    const n = Math.min(shared(prev, styles), run.splitAt ?? Infinity)
    if (pos === end && !mapped) left = text.length
    for (const d of prev.slice(n).reverse()) text += close(d)
    if (pos === end && !mapped) { gap = text.length; mapped = true }
    for (const d of styles.slice(n)) text += open(d)
    if (start >= pos && start < pos + run.text.length) right = text.length + start - pos
    if (end > pos && end < pos + run.text.length) left = gap = text.length + end - pos
    text += run.text
    pos += run.text.length
    prev = styles
  }
  return {text, left, gap, right}
}

const locked = (block?: Block) => block?.kind && block.kind !== 'table' || block?.separator

// Use the same token boundaries for painting, formatting and replacement.
// Prefixes, trailing heading marks and table pipes stay in the source.
function segments(row: string, block: Block) {
  const from = block.prefix.length
  return block.cells ?? [{from, text:row.slice(from, row.length - (block.suffix?.length ?? 0)), tokens:block.tokens}]
}

function lineRuns(s: string, block = blocks([s])[0]) {
  if (!block || locked(block) || isSceneBreak(s)) return [literal(s)]
  const runs: Run[] = []
  if (block.prefix) runs.push(literal(block.prefix))
  for (const {from, text, tokens} of segments(s, block)) {
    if (from > block.prefix.length) runs.push(literal('|', from - 1))
    for (const run of inline(text, from, tokens)) runs.push(run)
  }
  if (block.suffix) runs.push(literal(block.suffix, s.length - block.suffix.length))
  return runs
}

// The visible (destination) is editable source even if the other endpoint
// lies in prose or on another line.
function inDestination(runs: Run[], at: number, end = false) {
  return runs.some(({destination: url}) => url && (end ? url.start < at : url.start <= at) && at < url.end)
}

const fromPreviousLine = (run: Run) => run.styles.some(d => !open(d))
const intoNextLine = (run: Run) => run.styles.some(d => !close(d))

function section(text: string, start: number, end: number, definitions?: Definitions) {
  const from = start ? text.lastIndexOf('\n', start - 1) + 1 : 0
  const newline = text.indexOf('\n', end), to = newline < 0 ? text.length : newline
  const lines = text.split('\n'), rows = text.slice(from, to).split('\n')
  const index = from ? text.slice(0, from).split('\n').length - 1 : 0
  const next = index + rows.length
  const state = blocks(lines, definitions)
  const context = state.slice(index, next)
  const firstFence = context[0]?.fence, lastFence = context.at(-1)?.fence
  const first = lineRuns(rows[0] ?? '', context[0])
  const last = rows.length === 1 ? first : lineRuns(rows.at(-1) ?? '', context[rows.length - 1])
  const a = start - from, b = (rows.at(-1)?.length ?? 0) - (to - end)
  const url = inDestination(first, a) || inDestination(last, b, true)
  // Each affected row is written with complete delimiters. Balance its
  // neighbours too, leaving spaces and block prefixes outside.
  function outside(lo: number, hi: number) {
    let prefix = text.slice(0, lo), suffix = text.slice(hi)
    const leading = first.find(fromPreviousLine), trailing = last.findLast(intoNextLine)
    const prev = lines[index - 1], following = lines[next]
    if (leading && prev && lo <= from + leading.from) {
      const run = lineRuns(prev, state[index - 1]).findLast(r => r.text.trim())
      if (run?.span) {
        const at = from - 1 - prev.length + prev.slice(0, run.span.to).trimEnd().length
        const markers = run.styles.filter(d => !close(d)).reverse().map(symbol).join('')
        prefix = prefix.slice(0, at) + markers + prefix.slice(at)
      }
    }
    if (trailing && following && hi >= end - b + trailing.from + trailing.text.length) {
      const run = lineRuns(following, state[next]).find(r => r.text.trim() && r.span)
      if (run?.span) {
        const at = to + 1 - hi + run.span.from + following.slice(run.span.from).search(/\S/)
        const markers = run.styles.filter(d => !open(d)).map(symbol).join('')
        suffix = suffix.slice(0, at) + markers + suffix.slice(at)
      }
    }
    return {prefix, suffix}
  }
  // Copy complete spans verbatim. Only a cut through a style, including
  // one continued from another line, needs the balancing writer.
  const inside = (runs: Run[], at: number) => runs.some(r => r.span &&
    (r.span.from < at || fromPreviousLine(r)) && (at < r.span.to || intoNextLine(r)))
  const balanced = () => !firstFence && !lastFence && !inside(first, a) && !inside(last, b)
  return {from, to, rows, context, first, last, a, b, url, firstFence, lastFence, outside, balanced}
}

export function balancedRange(text: string, start: number, end: number, definitions?: Definitions): string {
  if (start === 0 && end === text.length) return text
  const {rows, first, last, a, b, url, firstFence, lastFence, balanced} = section(text, start, end, definitions)
  if (url || balanced()) return text.slice(start, end)
  // A selected newline may include no letters from the adjacent fragment.
  // Balance the last actual word on each side, then restore the line breaks.
  if (first !== last) {
    const left = first.findLast(r => intoNextLine(r) && r.text.trim())
    const right = last.find(r => fromPreviousLine(r) && r.text.trim())
    if (left && a >= left.from + left.text.trimEnd().length)
      return visible(clip(first, a, Infinity)) + '\n' + balancedRange(text, text.indexOf('\n', start) + 1, end, definitions)
    if (right && b <= right.from + right.text.search(/\S/))
      return balancedRange(text, start, end - b - 1, definitions) + '\n' + visible(clip(last, 0, b))
  }
  expandShortcuts(first, a, first === last ? b : Infinity, true)
  if (first !== last) expandShortcuts(last, 0, b, true)
  if (rows.length === 1) rows[0] = write(clip(first, a, b, 'both')).text
  else {
    rows[0] = write(clip(first, a, Infinity, 'open')).text
    rows[rows.length - 1] = write(clip(last, 0, b, 'close')).text
  }
  if (firstFence) {
    rows[0] = firstFence.prefix.slice(0, a) + rows[0]
    rows.unshift(firstFence.open)
  }
  if (lastFence) rows.push(lastFence.close)
  return rows.join('\n')
}

export function splitMarkdown(text: string, at: number, chapters: readonly string[] = []) {
  return splitDefinitions(text, splitPoint(text, at), chapters)
}

function stylesAt(runs: Run[], at: number) {
  return runs.find(r => r.from <= at && r.from + r.text.length >= at)?.styles ?? []
}
const editable = (d: Delimiter) => !symbol(d).startsWith('`') && d !== '[^'
const emphasis = (d: Delimiter) => ['*', '**', '~~', '~', '=='].includes(kind(d))

// The letters just before a caret, last first, with their styles.
function lettersBefore(runs: Run[], at: number) {
  return runs.flatMap(({from, text, styles}) =>
    text.slice(0, Math.max(0, at - from)).split('').map(char => ({char, styles}))).reverse()
}
// Letters before the caret that aren't inside the wanted delimiters.
function looseEnd(runs: Run[], at: number, wanted: Delimiter[], limit: number) {
  const letters = lettersBefore(runs, at).slice(0, limit)
  const inside = letters.findIndex(letter => covers(letter.styles, wanted))
  return letters.slice(0, inside < 0 ? undefined : inside).reverse().map(letter => letter.char).join('')
}
const covers = (styles: Delimiter[], wanted: Delimiter[]) => wanted.every(d => !emphasis(d) || styles.some(s => kind(s) === kind(d)))

// Only the tokens touching an endpoint can need new delimiters. Splice
// everything else directly from the original source, even on the same line.
function edge(runs: Run[], at: number, side: 'left' | 'right') {
  for (const r of runs) {
    const start = r.span?.from ?? r.from, end = r.span?.to ?? r.from + r.text.length
    if (side === 'left' && start < at && at <= end) return !r.text && at === end ? end : start
    if (side === 'right' && start <= at && at < end) return end
  }
  return at
}

const halfEscape = (before: string) => (/\\+$/.exec(before)?.[0].length ?? 0) % 2 === 1

// Code, tags, addresses, escapes and the names of notes keep the quotes they
// were given.
const verbatim = ({token, styles}: Run) => token === 'html' || token === 'escape' || token === 'link' || styles.some(d => /^(?:`|\[\^)/.test(symbol(d)))
// How much of a run is words. A picture has an address too, and a label that
// stands for its own address is what finds it.
const wordsIn = (run: Run) => verbatim(run) || run.shortcut || run.destination && /^(?:[a-z][a-z\d+.-]*:\/\/|www\.)\S+$/i.test(run.text) ? 0 :
  run.token === 'image' ? /\](?:\(|\[[^\]])/.exec(run.text)?.index ?? 0 : run.text.length

// "[Anna]: it's late" is dialogue. Only an address, perhaps with a title, can
// still become a definition.
const unfinishedDefinition = /^ {0,3}\[(?!\^)[^\]]+\]:\s*(\S+)(?:\s+(?:"[^"]*|'[^']*|\([^)]*)?)?$/

// Whether a mark after this start of a line could belong to code, an address or
// a tag that has no closing half yet.
const unfinishedSyntax = (source: string, quote: string, script: boolean) =>
  /(?:^|[^\\])(?:\\\\)*\\$|\]\([^)]*$|<\/?[a-z][\w-]*(?:\s[^<>]*)?$/i.test(source.slice(-2000)) ||
  quote === "'" && /(?:https?:\/\/|www\.)\S*$/i.test(source.slice(-2000)) || script && /\(CONT$/i.test(source)
const openCode = (source: string) => (source.match(/(?<!\\)`/g)?.length ?? 0) % 2 === 1
const openDefinition = (source: string) => address.test(unfinishedDefinition.exec(source)?.[1] ?? '')

// The words on either side of a quote about to be typed, or undefined where a
// straight one is part of the syntax. That may not have its closing half yet.
function aroundQuote(line: string, a: number, b: number, quote: string, block?: Block, script = false) {
  // Under a paragraph, == is a heading until anything follows it.
  if (locked(block) && !/^ {0,3}=+$/.test(line) || block?.definition && !block.note) return
  const source = line.slice(0, a), runs = lineRuns(line, block)
  if (runs.some(r => a >= r.from && a <= r.from + r.text.length && r.styles.some(d => symbol(d).startsWith('`')) ||
      a > r.from && a < r.from + r.text.length && verbatim(r) || r.destination && a > r.destination.start && a < r.destination.end)) return
  if (unfinishedSyntax(source, quote, script) || openDefinition(source) || openCode(source)) return
  const from = block?.cells?.findLast(cell => cell.from <= a)?.from ?? block?.prefix.length ?? 0
  const words = runs.filter(r => r.token !== 'html' && r.from >= from)
  return {left:visible(clip(words, 0, a)), right:visible(clip(words, b, Infinity))}
}

// A command or a line of a program. Curly quotes would break it.
const program = /&&|[\w\])]\s?=\s?["']|[\w\])]\(["']|\{\s*["']|\["[^"]*",\s*["'[{\d]|^\s*(["'])[^"']*\1\s*:\s*(?:["'[{\d]|true\b|false\b|null\b)|\s-[A-Za-z]\s+["']|["']\$[A-Za-z_{(]|^\s*(?:\$\s)?[a-z][\w./-]*\s(?:.*\s)?--[a-z][\w-]*\s+["']/
const mailbox = /[\w.+'-]*@\w[\w-]*\.\w/y

// Every quote in a line that isn't of the writer's own kind. Without marks the
// text gets straight ones. In a line still being written, a mark can belong to
// syntax that has no closing half yet. `known` are the marks that were there
// before, and `judged` gets what each one among the words should be.
export interface Uneven { start: number, end: number, replacement: string }
function unevenInLine(line: string, block: Block | undefined, use: Marks | undefined, script: boolean, live = false,
    known?: (at: number) => string | undefined, judged?: (at: number, mark: string) => void) {
  const found: Uneven[] = [], wrong = use ? /["']/g : /[“”‘’]/g
  if (line.search(wrong) < 0 || !use && foreign(line) || locked(block) || block?.definition && !block.note) return found
  const words = lineRuns(line, block).filter(r => r.token !== 'html' && r.from >= (block?.prefix.length ?? 0)), all = visible(words)
  if (use && program.test(words.map(run => wordsIn(run) ? run.text.slice(0, wordsIn(run)) : ' ').join(''))) return found
  let at = 0, left = ''
  for (const run of words) {
    let from = 0
    for (const {0: mark, index} of run.text.slice(0, wordsIn(run)).matchAll(wrong)) {
      left += run.text.slice(from, index)
      from = index + 1
      const start = run.from + index, source = live ? line.slice(0, start) : ''
      const syntax = live && (unfinishedSyntax(source, mark, script) || /\[\^[^\]\s]{0,200}$/.test(source) || openDefinition(source) || openCode(source)) ||
        use && (script && /\(CONT$/i.test(left) || mark === "'" && inMailbox(all, at + index))
      const next = syntax ? mark : !use ? straighten(mark) :
        known?.(start) ?? curl(mark, left.slice(-2000), all.slice(at + index + 1, at + index + 501), use)
      if (!syntax) judged?.(start, next)
      if (next !== mark) found.push({start, end:start + 1, replacement:next})
      left += next
    }
    left += run.text.slice(from)
    at += run.text.length
  }
  return found
}
// The apostrophe in o'neil@example.com.
function inMailbox(text: string, at: number) {
  if (!/[\w.+-]/.test(text.charAt(at - 1)) || !text.includes('@', at)) return false
  mailbox.lastIndex = at
  return mailbox.test(text)
}
// The marks in a line that belong to code, a link, a tag or a note's name.
function syntaxQuotes(line: string, block?: Block) {
  if (!/["'“”‘’]/.test(line)) return []
  const words = locked(block) || block?.definition && !block.note ? [] : lineRuns(line, block).filter(r => r.token !== 'html' && r.from >= (block?.prefix.length ?? 0))
  return Array.from(line.matchAll(/["'“”‘’]/g), m => m.index).filter(at => !words.some(r => at >= r.from && at < r.from + wordsIn(r)))
}
export function unevenQuotes(source: string, use?: Marks, definitions?: Definitions, script = false) {
  const found: Uneven[] = [], lines = source.split('\n'), wrong = use ? /["']/ : /[“”‘’]/
  let context: Block[] | undefined, start = 0
  for (const [i, line] of lines.entries()) {
    if (wrong.test(line)) for (const mark of unevenInLine(line, (context ??= lineBlocks(lines, definitions, script))[i], use, script))
      found.push({...mark, start:start + mark.start, end:start + mark.end})
    start += line.length + 1
  }
  return found
}
export function putQuotes(text: string, found: readonly Uneven[]) {
  let out = '', at = 0
  for (const {start, end, replacement} of found) { out += text.slice(at, start) + replacement; at = end }
  return out + text.slice(at)
}

const speechWords = (phrase: string) => phrase.replace(/\r\n?/g, '\n').replace(/^[ \t]+|[ \t]+$/g, '')

// Recognition supplies a phrase without the spaces at either join. Infer
// them from visible runs, never from their hidden Markdown delimiters.
export function speechEdit(text: string, start: number, end: number, phrase: string, definitions?: Definitions, style?: Pending) {
  let words = speechWords(phrase)
  if (!words) return {text, caret:start, words, insert:''}
  const {first, last, a, b} = section(text, start, end, definitions)
  const left = visible(clip(first, 0, a)), right = visible(clip(last, b, Infinity))
  const inWord = (a: string, b: string) => /[\p{L}\p{M}\p{N}]$/u.test(a) && /^[\p{L}\p{N}]/u.test(b)
  const attachedLeft = wordConnector.test(left.slice(-1)) && inWord(left.slice(0, -1), visible(clip(first, a, Infinity)))
  const attachedRight = wordConnector.test(right.charAt(0)) && inWord(visible(clip(last, 0, b)), right.slice(1))
  const before = attachedLeft ? '' : spaceBetween(left, words)
  const after = attachedRight ? '' : spaceBetween(words, right)
  words = ownQuotes(words, left + before, after + right, () => marksFor([text.slice(Math.max(0, start - 3000), end + 1000)]))
  const tail = style?.tail ?? '', insert = before + words + after
  const edit = editMarkdown(text, start - tail.length, end, tail + insert, style?.styles,
    definitions, {phrase:true, separator:after.length})
  return {...edit, words, insert}
}

// A typed or dictated phrase continues the current style on each nonempty
// line. Leave its caret before any space added for the following word.
interface EditOptions { phrase?: boolean, separator?: number, exact?: boolean, italics?: '*' | '_', whole?: boolean }
export function editMarkdown(text: string, start: number, end: number, insert: string, typing?: Delimiter[],
  definitions?: Definitions, {phrase = false, separator = 0, exact = false, italics, whole = false}: EditOptions = {}): {text: string, caret: number} {
  const {from, to, first, last, a, b, context, url, firstFence, lastFence, outside, balanced} = section(text, start, end, definitions)
  expandShortcuts(first, a, first === last ? b : Infinity)
  if (first !== last) expandShortcuts(last, 0, b)
  // A balanced clipboard fragment already supplies its own delimiters.
  // In partial spans preserve the surrounding styles of the destination.
  const within = first === last && !first.some(r => r.span?.to === a || r.span?.from === b) &&
    first.find(r => r.from <= a && r.from + r.text.length >= b)
  if (url || exact && balanced() || (!typing && within && !within.shortcut && insert && !syntax.test(insert) && !insert.includes('\n') &&
    (!within.styles.length || insert === insert.trim()))) {
    return {text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length - separator}
  }
  // Retain code when cutting across a block boundary. An edit directly
  // on a fence is intentional and must be able to change the block.
  if (firstFence && !lastFence && context.at(-1)?.kind !== 'fence') insert = '\n' + firstFence.close + '\n' + insert
  if (lastFence && !firstFence && context[0]?.kind !== 'fence') insert += '\n' + lastFence.open + '\n' + lastFence.prefix.slice(0, b)
  const breaks = insert.includes('\n') || first !== last
  // A replacement can remove an entire fragment even when the newline
  // survives. Supply whole delimiters on both the new and surviving runs.
  const balance = (start !== end || breaks || !insert.trim()) && context.some(block => block.tokens?.some(t => t.type === 'fragment'))
  const lo = whole ? 0 : edge(first, a, 'left')
  // A selection ending just before indentation can still cut off the
  // opener on the preceding line. Include the continued span in the edit.
  const continuation = first !== last ? last.find(fromPreviousLine)?.span : undefined
  const hi = whole ? to - end + b : Math.max(edge(last, b, 'right'), continuation?.to ?? b)
  const spell = (d: Delimiter) => italics && (d === '*' || d === '_') ? italics : d
  const respell = (runs: Run[]) => italics ? runs.map(run => ({...run, styles:run.styles.map(spell)})) : runs
  const before = respell(clip(first, lo, a, balance ? 'both' : undefined))
  const after = respell(clip(last, b, hi, balance ? 'both' : undefined))
  const left = stylesAt(first, a), right = stylesAt(last, b)
  const styles = typing ?? (left === right ? left : left.slice(0, shared(left, right)))
  const inherited = (balance ? styles.map(symbol) : styles).map(spell)
  const rows = insert.split('\n')
  if (rows.length === 1 && after[0]?.from === b && !after[0].text && inherited.some(d => kind(d) === '[')) after.shift()
  const replace = (s: string, i: number) => {
    const prefix = i === 0 ? before : [], suffix = i === rows.length - 1 ? after : []
    const added = locked(context[0]) || inherited.some(d => !editable(d))
      ? [literal(s)] : lineRuns(s, s.includes('[') ? blocks([s], definitions)[0] : undefined)
    if (rows.length === 1 || phrase) {
      // A pasted fragment containing links supplies its own destinations.
      // Keep the other surrounding styles, including across adjacent links.
      const base = added.some(r => r.destination) ? inherited.filter(d => kind(d) !== '[') : inherited
      for (const run of added) {
        const keep = (d: Delimiter) => !base.some(x => kind(x) === kind(d))
        if (run.splitAt !== undefined) run.splitAt = base.length + run.styles.slice(0, run.splitAt).filter(keep).length
        run.styles = base.concat(run.styles.filter(keep))
      }
      // Only an entirely empty label needs a placeholder. Otherwise the
      // two surviving halves can share their emphasis across the deletion.
      if (!s) {
        const link = base.findIndex(d => kind(d) === '[')
        const survives = (run?: Run) => run && shared(run.styles, base) > link
        if (link < 0 || survives(prefix.at(-1)) || survives(suffix[0])) added.length = 0
        else added.splice(0, added.length, literal('', 0, base.slice(0, link + 1)))
      }
    }
    const pos = lengthOf(prefix) + lengthOf(added) - (i === rows.length - 1 ? separator : 0)
    let runs = [...prefix, ...added, ...suffix]
    if (typing || !insert) {
      for (const mark of ['*', '**', '~~']) runs = flank(runs, mark, text.slice(from, from + lo), text.slice(end + hi - b, to))
    }
    return write(runs, pos)
  }
  const head = replace(rows[0] ?? '', 0)
  rows[0] = head.text
  const tail = rows.length === 1 ? head : replace(rows.at(-1) ?? '', rows.length - 1)
  rows[rows.length - 1] = tail.text
  if (phrase && rows.length > 2 && inherited.length) {
    for (let i = 1; i < rows.length - 1; i++) rows[i] = replace(rows[i] ?? '', i).text
  }
  const body = rows.join('\n')
  // Typing over the last word of a span should keep subsequent letters
  // inside it, including when that word was the entire link label.
  const inside = typing !== undefined || inherited.length > 0 && (phrase || rows.length === 1 && /\S$/.test(insert))
  const {prefix, suffix} = balance ? outside(from + lo, end + hi - b) :
    {prefix:text.slice(0, from + lo), suffix:text.slice(end + hi - b)}
  const result = prefix + body + suffix
  if ((typing || !insert) && !breaks && !italics) {
    const expected = visible(clip(first, 0, a)) + visible(lineRuns(insert)) + visible(clip(last, b, Infinity))
    const holds = (s: string) => visible(section(s, from, from, definitions).first) === expected
    if (!holds(result)) {
      // Marked misses some asterisks beside others, and delimiters can touch
      // once the letters between them are gone. Try underscores here, then
      // write the whole line again, before giving up the new style.
      const styles = typing ? [typing, undefined] : [undefined]
      const spellings = [['_', false], ['*', true], ['_', true]] as const
      for (const style of styles) for (const [italics, whole] of spellings) {
        const edit = editMarkdown(text, start, end, insert, style, definitions, {phrase, separator, italics, whole})
        if (holds(edit.text)) return edit
      }
      if (typing) return editMarkdown(text, start, end, insert, undefined, definitions, {phrase, separator})
    }
  }
  const next = phrase && insert.endsWith('\n') && inherited.length && after.length ? tail.right : inside ? tail.left : tail.gap
  const caret = prefix.length + body.length - tail.text.length + next
  return {text:result, caret}
}

// Apply ordered, disjoint matches in one pass. A match can cross formatting
// or a note marker. Insert in its first run and remove only the matched prose
// from subsequent runs. The same writer as a normal edit retires empty spans.
export function replaceMarkdown(source: string, matches: readonly EditSelection[], insert: string, definitions?: Definitions) {
  const lines = source.split('\n'), context = blocks(lines, definitions)
  // In an HTML block the editor paints entire lines literally. Preserve
  // intervening tags when the match crosses into or out of a styled span.
  function htmlRunsForEdit(line: string) {
    const runs: Run[] = []
    let from = 0
    function add(text: string, token: string) {
      runs.push({...literal(text, from), token})
      from += text.length
      return ''
    }
    htmlParts(line, text => add(text, 'text'), tag => add(tag, 'html'))
    return runs
  }
  let i = 0, base = 0, caret: number | undefined
  const text = lines.map((line, index) => {
    const offset = base
    base += line.length + 1
    if ((matches[i]?.start ?? Infinity) >= base) return line
    const block = context[index]
    const runs = block?.kind === 'html' ? htmlRunsForEdit(line) : lineRuns(line, block)
    const shortcuts = new Set<Run['shortcut']>()
    let destination: Run['destination'], position: number | undefined
    for (const [runIndex, run] of runs.entries()) {
      if (run.token === 'html' || run.styles.includes('[^')) continue
      const from = offset + run.from, end = from + run.text.length
      let at = from, out = ''
      for (let match = matches[i]; match && match.start < end; match = matches[i]) {
        if (match.end <= from) { i++; continue }
        // One link can contain several styled runs. Crossing either edge
        // would move the replacement into or out of its label.
        if (match.start >= from) destination = run.destination
        else if (destination !== run.destination) throw Error('This match crosses a link. Replace its label separately.')
        if (run.shortcut) shortcuts.add(run.shortcut)
        if (match.start >= from) {
          const start = run.token === 'escape' ? from : match.start
          out += run.text.slice(at - from, start - from) + insert
          // Track the first insertion in the writer's own runs. Visible
          // offsets alone can't distinguish either side of a hidden note.
          if (match === matches[0]) position = lengthOf(runs.slice(0, runIndex)) + out.length
        }
        at = match.end
        if (at > end) break
        i++
      }
      if (at !== from) run.text = out + run.text.slice(at - from)
    }
    for (const run of runs) if (run.shortcut && shortcuts.has(run.shortcut)) expandShortcut(run, run.shortcut.label)
    const written = write(runs, position), result = written.text
    if (position !== undefined) caret = offset + (insert ? written.left : written.gap)
    if (block?.cells) {
      // Deleting the first cell of "Bob | Miller" would turn its separator
      // into a leading pipe, silently moving every other column to the left.
      const leading = (row: string) => row.slice(block.prefix.length).trimStart().startsWith('|')
      if (leading(result) !== leading(line) || cells(result, block.prefix.length).length !== block.cells.length)
        throw Error('This replacement would change the table columns. Try a smaller selection.')
    }
    return result
  }).join('\n')
  if (caret === undefined) throw Error('Couldn’t locate the replacement safely.')
  return {text, caret}
}

// Asterisks between a word and punctuation cannot open emphasis towards
// the punctuation. The same rule applies in reverse at the closing edge.
// An entity such as &amp; moves whole. HTML, images and web addresses stay.
const wordAfter = /^\**[^\s\p{P}\p{S}]/u
function flank(runs: Run[], mark: string, before = '', after = '') {
  const result: Run[] = []
  for (const [i, run] of runs.entries()) {
    if (!run.text || !run.styles.some(d => kind(d) === mark) || !/text|escape/.test(run.token ?? 'text')) { result.push(run); continue }
    const prev = runs[i - 1], next = runs[i + 1]
    let text = run.text
    const plain = run.styles.filter(d => kind(d) !== mark)
    // The brackets of a link or note count as punctuation, as do backticks.
    const touches = (r?: Run) => !r?.styles.some(d => kind(d) === mark || !/^[*~]/.test(kind(d)) && !run.styles.includes(d))
    if (touches(prev) && /[^\s\p{P}\p{S}]\**$/u.test(prev?.text ?? before)) {
      const lead = /^(?:&#?\w+;|[\p{P}\p{S}])+/u.exec(text)?.[0] ?? ''
      if (lead) result.push(literal(lead, 0, plain))
      text = text.slice(lead.length)
    }
    const trail = touches(next) && wordAfter.test(next?.text ?? after)
      ? /(?:&#?\w+;|[\p{P}\p{S}])+$/u.exec(text)?.[0] ?? '' : ''
    if (text.length > trail.length) result.push({...run, text:text.slice(0, text.length - trail.length)})
    if (trail) result.push(literal(trail, 0, plain))
  }
  return result
}

// Commands and the link dialog inspect the same portions of rows and cells.
function formatParts(text: string, start: number, end: number, definitions?: Definitions) {
  const {rows, context, from, outside} = section(text, start, end, definitions)
  let pos = from, unlinked = false
  const parts = rows.flatMap((row, i) => {
    const base = pos, block = context[i]
    pos += row.length + 1
    if (!block || locked(block) || isSceneBreak(row)) {
      if (!block?.separator && !block?.definition && row.slice(Math.max(0, start - base), end - base).trim()) unlinked = true
      return []
    }
    return segments(row, block).flatMap(({from, text:s, tokens}) => {
      const at = base + from
      const lo = Math.max(start - at, 0)
      const hi = Math.min(end - at, s.length)
      if (hi <= lo) return []
      const runs = inline(s, 0, tokens)
      expandShortcuts(runs, lo, hi)
      for (const run of runs) run.styles = run.styles.map(symbol)
      const middle = clip(runs, lo, hi)
      if (!middle.some(r => r.text.trim())) return []
      const left = edge(runs, lo, 'left'), right = edge(runs, hi, 'right')
      return [{at:at + left, to:at + right, before:clip(runs, left, lo), middle, after:clip(runs, hi, right)}]
    })
  })
  const prose = parts.flatMap(p => p.middle).filter(r => r.text.trim() && r.token !== 'html')
  const href = prose[0]?.destination?.href
  const linked = !unlinked && href !== undefined && prose.every(r => r.destination?.href === href)
  return {parts, prose, outside, linked}
}

// If every selected character has the style, remove it on just that range.
// Otherwise put it around the selection once, retaining all other formatting.
export function formatMarkdown(text: string, start: number, end: number, mark: string | null, definitions?: Definitions) {
  const {parts, prose, outside} = formatParts(text, start, end, definitions)
  const selected = mark ? prose.filter(r => r.styles.every(editable)) : prose
  const same = (d: Delimiter) => kind(d) === (mark ? kind(mark) : '[')
  if (!selected.length) return {text, start, end}
  const remove = !mark || kind(mark) !== '[' && selected.every(r => r.styles.some(same))
  let cursor = parts[0]?.at ?? start, first: number | undefined, last = 0
  const {prefix, suffix} = outside(cursor, parts.at(-1)?.to ?? end)
  let out = prefix
  for (const {at, to, before, middle, after} of parts) {
    // Wrap mixed content once. Existing spans crossing a selection edge
    // must stay outside the new style so the delimiters nest correctly.
    const outer = middle[0]?.styles ?? []
    const depth = middle.reduce((n, r) => Math.min(n, shared(outer, r.styles)), outer.length)
    const left = before.at(-1)?.styles ?? [], right = after[0]?.styles ?? []
    for (const run of middle) {
      if (run.token === 'html' || mark && !run.styles.every(editable)) continue
      // A changed span can now share emphasis with its neighbour. Keep
      // boundaries between distinct links, even with the same address.
      if (run.splitAt !== undefined && kind(run.styles[run.splitAt] ?? '') !== '[') run.splitAt = undefined
      run.styles = run.styles.filter(d => !same(d))
      const at = mark === '~~' ? run.styles.length : Math.max(depth, shared(left, run.styles), shared(right, run.styles))
      if (!remove && mark) run.styles.splice(at, 0, mark)
      if (mark && kind(mark) === '[') run.clipped = true // Leave cell padding outside new labels.
    }
    const lo = lengthOf(before)
    const runs = [...before, ...middle, ...after]
    const emphasis = mark === '*' || mark === '**'
    const result = write(emphasis ? flank(runs, mark) : runs, lo, lo + lengthOf(middle))
    out += text.slice(cursor, at)
    first ??= out.length + result.right
    last = out.length + result.left
    out += result.text
    cursor = to
  }
  out += suffix
  // Validate the whole document so references and multiline emphasis keep
  // their context. Ambiguous delimiters must never become visible text.
  if (parsedProse(out, definitions) !== parsedProse(text, definitions)) return {text, start, end}
  return {text:out, start:first ?? start, end:last}
}

// In a script, the lines around a line decide whether it is a name or an
// action. Lists, code and headings keep their Markdown formatting.
function lineBlocks(lines: string[], definitions?: Definitions, script = false): Block[] {
  const context = blocks(lines, definitions)
  if (!script) return context
  const rows = scriptRows(lines, true)
  return context.map((block, i) => {
    const kind = rows[i]?.kind
    return !kind || kind === 'action' || kind === 'blank' || block.kind || block.heading || block.item || block.quote || block.definition
      ? block : {...block, script:kind}
  })
}

// A script has no links to days or manuscripts: @ starts a name there.
export function renderLine(line: string, state?: Block | Block['kind'], places = true) {
  const block = typeof state === 'string' ? {prefix:'', kind:state} : state ?? blocks([line])[0] ?? {prefix:''}
  const {kind, prefix, suffix, task, heading, quote, note} = block
  const code = kind === 'code' || kind === 'fence'
  if (!line) return {kind:code ? 'ln ' + kind : block.script ? 'ln ' + block.script : 'ln', html:'<br>'}
  if (!code && isSceneBreak(line)) return {kind:'ln break', html:escapeText(line)}
  if (block.definition) return {kind:'ln', html:marker(line)}
  if (code || kind === 'literal') return {kind:code ? 'ln ' + kind : 'ln', html:escapeText(line)}
  if (kind === 'html') return {kind:'ln', html:htmlParts(line, proseHtml, marker)}
  const parts = block.cells ?? (!state && /^\s*\|.*\|/.test(line) ? cells(line) : segments(line, block))
  const body = parts.map(({text, tokens}) => htmlRuns(inline(text, 0, tokens), places)).join('<span class="pipe">|</span>') + marker(suffix ?? '')
  let cls = 'ln'
  if (block.script) cls += ' ' + block.script
  if (quote) cls += ' quote'
  if (heading) cls += ' h' + heading
  if (note) cls += ' note'
  if (kind === 'table') cls += ' table'
  if (task !== undefined) {
    const source = prefix.trimEnd()
    // The spaces before a nested task are part of its box, so the line makes room for them.
    const [indent = ''] = /^[ \t]*/.exec(source.slice(quoteMarks(source).length)) ?? []
    const label = attribute(plainText(line.slice(prefix.length))) || 'Task'
    const box = `<input type="checkbox" contenteditable="false" aria-label="${label}" data-source="${attribute(source)}"${task ? ' checked' : ''}>`
    const gap = prefix.slice(source.length)
    return {kind:cls + ' task' + (task ? ' done' : ''), html:box + gap + body, head:{html:'<input type="checkbox">' + gap, indent:[...indent].reduce((n, c) => n + (c === '\t' ? 1.5 : .5), 0)}}
  }
  if (!block.item) return {kind:cls, html:marker(prefix) + body}
  // An item without words yet is all mark. Until the space is typed it may
  // still become a dash or a number.
  const typed = line.slice(quoteMarks(line).length), bare = !prefix && itemMarker.exec(typed)?.[0] === typed
  if (bare && !/[ \t]$/.test(typed)) return {kind:cls + ' item', html:body}
  const head = itemHead(bare ? line : prefix)
  return {kind:cls + ' item', html:bare ? head : head + body, head:{html:head}}
}

const quoteMarks = (line: string) => /^(?: {0,3}>[ \t]?)+/.exec(line)?.[0] ?? ''
// What was typed stays in the line. style.css draws a bullet in place of a
// hyphen, asterisk or plus, and gives the spaces before it some more room.
function itemHead(prefix: string) {
  const quote = quoteMarks(prefix)
  return marker(quote) + '<span class="bullet">' + escapeText(prefix.slice(quote.length)).replace(/^ +|\t|[-*+](?=[ \t])/g,
    part => `<span class="${/[-*+]/.test(part) ? 'dot' : part === '\t' ? 'nest-tab' : 'nest'}">${part}</span>`) + '</span>'
}

// Pasted HTML uses the same run writer as an edit. Only retain formatting
// we can represent in Markdown, never the original HTML or arbitrary URLs.
export function htmlToMarkdown(html: string, parse = (s: string) => new DOMParser().parseFromString(s, 'text/html'),
  read?: (text: string, marker?: 'generated' | 'positioned') => void) {
  const lines: string[] = []
  const breaks = new Set<number>()
  let runs: Run[] = []
  function flush(node: Element) {
    let line = write(runs).text.trim()
    // A number in the item's text must not become a nested list.
    if (orderedMarker(line) && node.closest('li')) line = literalMarker(line)
    lines.push(line)
    runs = []
  }
  function format(node: Element, outer: string[]) {
    const css = node.getAttribute?.('style') || ''
    const weight = /font-weight:\s*(\d+|bold|normal)/i.exec(css)?.[1]
    const styles = new Set(outer)
    if (node.nodeName === 'STRONG' || node.nodeName === 'B') styles.add('**')
    if (weight) {
      if (weight === 'bold' || +weight >= 600) styles.add('**')
      else styles.delete('**')
    }
    if (node.nodeName === 'EM' || node.nodeName === 'I' || /font-style:\s*italic/i.test(css)) styles.add('*')
    if (/font-style:\s*normal/i.test(css)) styles.delete('*')
    if (node.nodeName === 'MARK') styles.add('==')
    if (node.nodeName === 'DEL' || node.nodeName === 'S') styles.add('~~')
    const href = node.getAttribute?.('href')
    if (node.nodeName === 'A' && href && safeLink(href)) styles.add(linkStyle(href))
    return [...styles]
  }
  function ordinal(node: Element, attribute: 'start' | 'value', fallback: number) {
    const raw = node.getAttribute?.(attribute)?.trim()
    return raw && /^\d+$/.test(raw) && Number.isSafeInteger(+raw) ? +raw : fallback
  }
  // Reading view prints nonstandard markers as text. Consume that label
  // once, only when it agrees with the item's numeric value.
  function pastedMarker(item: Element, number: number) {
    const label = item.firstElementChild, written = label?.textContent ?? ''
    if (label && label === item.firstChild && label.matches('span.marker') &&
        orderedMarker(written) === written && Number(written.slice(0, -1)) === number) {
      label.remove()
      return written
    }
  }
  function walk(node: Element, styles: string[]) {
    let next = node.nodeName === 'OL' ? ordinal(node, 'start', 1) : undefined
    for (const child of node.childNodes) {
      if (isText(child)) {
        read?.(child.data)
        runs.push(literal(child.data.replace(/\s+/g, ' '), 0, styles))
        continue
      }
      if (!isElement(child) || /^(SCRIPT|STYLE|META|TITLE|HEAD|TEMPLATE)$/.test(child.nodeName)) continue
      if (child.nodeName === 'BR') {
        flush(node)
        breaks.add(lines.length)
        read?.('\n')
        continue
      }
      const block = BLOCKS.has(child.nodeName)
      if (block && runs.length) flush(node)
      const start = lines.length
      const heading = /^H([1-6])$/.exec(child.nodeName)?.[1]
      if (heading) runs.push(literal('#'.repeat(+heading) + ' '))
      let marker = child.nodeName === 'LI' ? '- ' : ''
      if (marker && next !== undefined) {
        next = ordinal(child, 'value', next)
        const written = pastedMarker(child, next)
        marker = (written ?? next + '.') + ' '
        next++
        read?.(marker.trimEnd(), written ? 'positioned' : 'generated')
        // Years and longer numbers are prose. Fall back to a bullet
        // so the generated number can't earn writing credit.
        if (!orderedMarker(marker)) marker = '- '
      } else if (marker && node.nodeName === 'UL') read?.('-', 'generated')
      walk(child, format(child, styles))
      if (block) flush(child)
      if (child.nodeName === 'BLOCKQUOTE') {
        for (let i = start; i < lines.length; i++) if (lines[i]) lines[i] = '> ' + lines[i]
      }
      if (marker) {
        // Nested lists and later paragraphs align under the first word.
        let first = true
        for (let i = start; i < lines.length; i++) {
          if (!lines[i]) continue
          lines[i] = (first ? marker : ' '.repeat(marker.length)) + lines[i]
          first = false
        }
        if (first) lines[start] = marker.trimEnd()
      }
    }
  }
  const body = parse(html).body
  walk(body, [])
  if (runs.length) flush(body)
  // A <br> continues the paragraph. Block elements start new ones.
  return lines.map((line, i) => (breaks.has(i) ? '\n' : '\n\n') + line).join('').replace(/\n{3,}/g, '\n\n').trim()
}

function lineOf(el: Element, node: Node | null) {
  while (node && node.parentNode !== el) node = node.parentNode
  return node instanceof Element ? node : null
}
// Whether a line shows anything between the caret and one of its ends.
function shownBeside(line: Element, node: Node, offset: number, left: boolean) {
  const range = document.createRange()
  range.selectNodeContents(line)
  if (left) range.setEnd(node, offset)
  else range.setStart(node, offset)
  const part = range.cloneContents()
  if (!line.matches('.on')) for (const mark of part.querySelectorAll('.mk')) mark.remove()
  return !!part.textContent || !!part.querySelector('input')
}
const index = (parent: Node, node: ChildNode): number => Array.prototype.indexOf.call(parent.childNodes, node)
const hasBody = (d: string, text: string) => d === '[' || (d.startsWith('`') ? text.length > 0 : !!text.trim())

// Markdown for the inline content of `node`, and where a DOM position
// (target) falls in it. Spaces at the edges of italic or bold text go outside
// the delimiters, since `*word *` is not valid Markdown; `outer` reports a
// target that landed in such a space.
function markdown(node: Element, target?: Caret, flag = {outer: false}, italics?: '*' | '_' | ''): {text: string, at: number, outer: boolean} {
  let text = '', at = -1
  const kids = node.childNodes
  for (let i = 0; i <= kids.length; i++) {
    if (at < 0 && target && target.node === node && target.offset === i) at = text.length
    if (i === kids.length) break
    const n = kids[i]
    if (n instanceof Text) {
      if (at < 0 && target && target.node === n) at = text.length + Math.min(target.offset, n.data.length)
      text += n.data
    } else if (n instanceof HTMLElement && n.nodeName !== 'BR') {
      if (n.dataset.source) {
        if (target && n.contains(target.node)) at = text.length + (target.offset ? n.dataset.source.length : 0)
        text += n.dataset.source
        continue
      }
      // Chrome can turn an <em> into <span style="font-style: italic"> while merging lines.
      const inner = markdown(n, target, flag, italics)
      const d = italics === '' ? '' : italics && /^[*_]$/.test(n.dataset.d ?? '') ? italics : n.dataset.d ??
        (n.style.fontStyle === 'italic' ? '*' : /bold|[6-9]00/.test(n.style.fontWeight) ? '**' : '')
      if (n.dataset.close !== undefined) {
        if (at < 0 && inner.at >= 0) at = text.length + d.length + inner.at
        text += d + inner.text + n.dataset.close
      } else if (d && hasBody(d, inner.text)) {
        const {lead, core, trail} = d === '[' || d.startsWith('`') ? {lead:'', core:inner.text, trail:''} : splitSpaces(inner.text)
        if (at < 0 && inner.at >= 0) {
          const a = inner.at
          if (a < lead.length) at = text.length + a
          else if (a <= lead.length + core.length) at = text.length + a + d.length
          else { at = text.length + a + d.length + close(d).length; flag.outer = true }
        }
        text += lead + d + core + close(d) + trail
      } else {
        // Empty italic or bold text vanishes along with its delimiters.
        if (at < 0 && inner.at >= 0) at = text.length + inner.at
        text += inner.text
      }
    }
  }
  return {text, at, outer: flag.outer}
}

// Marked misses some asterisks beside others, and underscores don't work
// inside a word. Use whichever leaves no marker on the page.
function lineMarkdown(div: Element) {
  const {text} = markdown(div)
  if (!div.querySelector('[data-d] [data-d],[data-d="_"]')) return text
  const words = markdown(div, undefined, undefined, '').text
  const holds = (s: string) => visible(lineRuns(s)) === words
  if (holds(text)) return text
  return (['*', '_'] as const).map(italics => markdown(div, undefined, undefined, italics).text).find(holds) ?? text
}

// Keep balanced Markdown between Wordhoard windows. Other apps receive
// sanitized rich text and visible text without delimiters.
function selectedMarkdown({text, start, end}: Snapshot, definitions?: Definitions, chapters: readonly string[] = []) {
  const fragment = balancedRange(text, start, end, definitions)
  const markdown = start && text[start - 1] !== '\n' ? literalDefinition(fragment, text, start) : fragment
  const refs = definitions && markdown.includes('[^')
    ? bookDefinitions(manuscriptChapters([text, ...chapters])) : bookDefinitions([text], definitions)
  return {markdown, refs, extra:neededDefinitions(markdown, refs)}
}
function clipping(source: Snapshot, definitions?: Definitions, chapters?: readonly string[]) {
  const {text:all, start} = source, {markdown, refs, extra} = selectedMarkdown(source, definitions, chapters)
  // A fragment such as "3. Then" can look like a list once removed
  // from its sentence. Keep the source marker's actual block context.
  let list: boolean | undefined
  const first = markdown.search(/\S/)
  if (listMarkers(markdown).has(first)) {
    const at = start + first
    // A balanced cut from fenced code includes its original opener.
    list = !!blocks(all.split('\n'), definitions)[all.slice(0, at).split('\n').length - 1]?.fence ||
      listMarkers(all, definitions).has(at)
  }
  const visible = list === false ? literalMarker(markdown) : markdown
  const text = appendDefinitions(visible, extra)
  return {markdown, text, plain:text === visible ? plainText(text) : parsedProse(visible, refs),
    html:renderMarkdown(text), definitions:extra.join('\n\n'), list}
}
// A click opens a link, and leaves the caret where the writer had it: a click
// beside the link or the arrow keys are for changing its words. Until the
// button is up again it may also be the start of a selection, so the browser
// does what it always does and the place is given back with the click.
//
// A finger can't aim beside a link. While the keyboard is away a tap opens it.
// While writing it places the caret, and a second tap on the link opens it.
// VoiceOver presses a link without a pointer.
interface Press { link: HTMLElement, x: number, y: number, back(): boolean }
let pressed: Press | undefined, tapped: Element | undefined, finger = false
const opens = (link: HTMLElement | null) => !!link && (!!placeOf(link) || !!link.dataset.url && safeLink(link.dataset.url))
const linkOf = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('.link') : null
const plain = (ev: MouseEvent) => !ev.button && !ev.shiftKey && !ev.altKey && (shortcutModifier(ev) || !ev.metaKey && !ev.ctrlKey)
function pressLinks(root: HTMLElement, place: () => () => boolean) {
  root.addEventListener('pointerdown', ev => { finger = ev.pointerType !== 'mouse'; tapped = undefined })
  root.addEventListener('mousedown', ev => {
    const link = linkOf(ev.target)
    pressed = undefined
    if (!link || !opens(link) || !plain(ev)) return
    if (!finger) {
      // A second click belongs to the first, which has opened the link.
      if (ev.detail > 1) ev.preventDefault()
      else pressed = {link, x:ev.clientX, y:ev.clientY, back:place()}
      return
    }
    // Nobody writes on a page that is only read, even if it kept the focus.
    const writing = document.activeElement === root && !root.closest('.reading')
    if (writing && !link.contains(document.getSelection()?.focusNode ?? null)) return
    tapped = link
    // Don't bring up the keyboard for a page that is about to go.
    if (!writing) ev.preventDefault()
  })
}
function openLink(ev: MouseEvent) {
  // The marks of a line can move a link away from under the pointer.
  const press = ev.detail ? pressed : undefined, moved = !!press && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > 8
  const link = press?.link ?? linkOf(ev.target), place = placeOf(link)
  const tap = !!link && tapped === link
  pressed = tapped = undefined
  if (!link || !opens(link) || !plain(ev) || moved || ev.detail > 1 && !tap) return
  // Letting go of a selection is not a click on the link under it.
  if (ev.detail && !tap && !shortcutModifier(ev) && (finger || document.getSelection()?.isCollapsed === false)) return
  if (press && !press.back()) return
  ev.preventDefault()
  // A click in another chapter would open that one.
  ev.stopPropagation()
  if (place) follow(link, place)
  else openUrl(ev, link)
}
function openUrl(ev: Event, link: HTMLElement | null) {
  const url = link?.dataset.url
  if (!url || !safeLink(url)) return
  ev.preventDefault()
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.target = '_blank'
  anchor.rel = 'noopener noreferrer'
  anchor.click()
}

// Another chapter on the page, drawn by the same renderer as the editor.
export interface ChapterCopy { el: HTMLElement, offsetAt(node: Node, offset: number): number }
interface Prose { readonly text: string, readonly definitions?: Definitions, offsetAt: ChapterCopy['offsetAt'] }
const copies = new WeakMap<Element, Prose>()
export function chapterCopy(source: string, definitions?: Definitions, script = false): ChapterCopy {
  const text = source.replace(/\r\n?/g, '\n'), lines = text.split('\n'), context = lineBlocks(lines, definitions, script)
  const el = document.createElement('div')
  el.className = 'chapter-copy' + (script ? ' script' : '')
  el.classList.toggle('blank', !text)
  for (const [i, line] of lines.entries()) {
    const div = document.createElement('div'), {kind, html, head} = renderLine(line, context[i], !script)
    div.dir = 'auto'
    div.className = kind
    div.innerHTML = html
    hang(div, kind, script, head)
    el.append(div)
  }
  for (const box of el.querySelectorAll('input')) box.tabIndex = -1
  pressLinks(el, () => {
    // These words take no caret, but pressing them takes it from the chapter being written.
    const field = document.activeElement
    return () => {
      const selection = document.getSelection()
      if (!(field instanceof HTMLElement) || field === document.body) {
        selection?.removeAllRanges()
        return true
      }
      // WebKit goes to a caret that is off the screen all the same.
      const {scrollX, scrollY} = window
      field.focus({preventScroll: true})
      if (field.isContentEditable && selection?.rangeCount) selection.collapseToEnd()
      if (window.scrollY !== scrollY) window.scrollTo(scrollX, scrollY)
      return true
    }
  })
  el.addEventListener('click', openLink)
  function offsetAt(node: Node, offset: number) {
    const div = lineOf(el, node), i = node === el ? offset : div ? index(el, div) : 0
    let start = 0
    for (const line of lines.slice(0, i)) start += line.length + 1
    if (!div) return Math.min(start, text.length)
    const {at} = markdown(div, {node, offset})
    return start + Math.max(0, Math.min(at, lines[i]?.length ?? 0))
  }
  copies.set(el, {text, definitions, offsetAt})
  return {el, offsetAt}
}

// Where a range on the page is in its chapter's Markdown.
export function sourceRange({startContainer, startOffset, endContainer, endOffset}: Range) {
  const node = startContainer instanceof Element ? startContainer : startContainer.parentElement
  const el = node?.closest('.live-editor,.chapter-copy'), prose = el && copies.get(el)
  if (!prose || !el.contains(endContainer)) return
  return {el, text:prose.text, start:prose.offsetAt(startContainer, startOffset), end:prose.offsetAt(endContainer, endOffset)}
}

// Fallback for markup the browser restructured: blocks and <br> become lines.
function flatten(node: Node): string {
  let out = ''
  node.childNodes.forEach(n => {
    if (n instanceof Text) out += n.data
    else if (n.nodeName === 'BR') { if (n.nextSibling) out += '\n' }
    else if (n.nodeType === 1 && BLOCKS.has(n.nodeName)) {
      if (out && !out.endsWith('\n')) out += '\n'
      out += flatten(n)
      if (n.nextSibling) out += '\n'
    } else if (n instanceof HTMLElement && n.dataset.source) out += n.dataset.source
    else if (n instanceof HTMLElement && n.dataset.close !== undefined) {
      out += (n.dataset.d ?? '') + flatten(n) + n.dataset.close
    } else if (n instanceof HTMLElement && n.dataset.d) {
      const inner = flatten(n)
      out += hasBody(n.dataset.d, inner) ? n.dataset.d + inner + close(n.dataset.d) : inner
    } else if (n.nodeType === 1 || n.nodeType === 11) out += flatten(n)
  })
  return out
}

// Other apps get ordinary text and HTML. Wordhoard gets the original
// Markdown, plus just the definitions needed outside its source document.
const WORDHOARD = 'application/x-wordhoard'
// A selection from inside a sentence can become a definition when parsed
// on its own. Escape the colon before pasteReferences moves it elsewhere.
// A real declaration further on in the selection still travels normally.
function literalDefinition(markdown: string, source?: string, start = 0) {
  if (!/^[ \t]*\[.*\]:/.test(markdown)) return markdown
  const first = references(markdown).find(r => r.definition)
  if (!first || markdown.slice(0, first.from).trim()) return markdown
  if (source && references(source).some(r => r.definition && r.from === start + first.from)) return markdown
  return markdown.slice(0, first.to) + '\\' + markdown.slice(first.to)
}

// Measure the drop from the untouched edge of the source. A cut across
// lines can close and reopen emphasis between that edge and the caret.
// Skip just those markers, keeping positions inside URLs and footnotes.
function dropAfterCut(source: string, start: number, at: number, cut: string) {
  const left = at < start, side = left ? source.slice(0, at) : source.slice(at)
  if (left ? cut.startsWith(side) : cut.endsWith(side)) return left ? at : cut.length - side.length
  let distance = side.replace(/[*_~=]/g, '').length
  let pos = left ? 0 : cut.length
  while (distance && (left ? pos < cut.length : pos > 0)) {
    if (!/[*_~=]/.test(cut.charAt(left ? pos : pos - 1))) distance--
    pos += left ? 1 : -1
  }
  return pos
}

const internalText = (data: DataTransfer) => data.types?.includes(WORDHOARD) || !!data.getData(WORDHOARD)
function readClipboard(data: DataTransfer, projectId?: string, dragging = false) {
  const raw = data.getData(WORDHOARD)
  if (!raw) return
  try {
    const clip: unknown = JSON.parse(raw)
    if (isRecord(clip) && typeof clip.markdown === 'string' && typeof clip.definitions === 'string') {
      const {markdown, definitions} = clip
      const token = typeof clip.cut === 'string' ? clip.cut : undefined
      const cut = !dragging && markdown && takeCut(token) ? token : undefined
      const known = validOrigins(clip.origins, markdown) ? clip.origins : undefined
      const ids = known && validIds(clip.ids, known) ? clip.ids : undefined
      // Every identified word can be credited in only one place, so pasting
      // a cut again or a copy earns nothing while the words exist elsewhere.
      // Another book may not be loaded here, so a copy counts only at home.
      const traced = ids && (token || clip.home === (projectId ?? 'journal'))
      const runs = dragging || cut || traced ? known : undefined
      const transfer = runs?.every(([, , kind, date], i) => !date || kind === 'legacy' || ids?.[i])
      const origins = runs && transfer ? runs : uniform(markdown, 'pasted')
      // Activity attributed to a chapter by a split or join is meaningful
      // only inside that manuscript. The dated origins travel everywhere.
      const sources = transfer && projectId && projectId === clip.projectId && validSources(clip.sources, origins) ? clip.sources : undefined
      return {markdown, definitions, origins, ids:transfer ? ids : undefined, sources, cut,
        list:typeof clip.list === 'boolean' ? clip.list : undefined}
    }
  } catch {} // A malformed payload still has ordinary clipboard formats.
}
type ClipboardSource = Pick<Snapshot, 'text' | 'origins' | 'sources' | 'ids'> & {id?: string}
interface ClipboardDetails {
  html?: string
  markdown?: string
  definitions?: string
  source?: ClipboardSource
  cut?: string
  copied?: boolean
  list?: boolean
  projectId?: string
}
function writeClipboard(data: DataTransfer, text: string,
    {html, markdown = text, definitions = '', source, cut, copied, list, projectId}: ClipboardDetails = {}) {
  if (html) data.setData('text/html', html)
  data.setData('text/plain', text)
  const {origins, ids, sources} = source ?? {}
  data.setData(WORDHOARD, JSON.stringify({markdown, definitions, origins, ids, cut, list, sources,
    projectId:sources && projectId, home:copied && ids ? projectId ?? 'journal' : undefined}))
}

// Only accept converted HTML when it agrees with the visible text.
function clipboardMarkdown(text: string, html: string, place?: Partial<PastePlace>): {markdown:string, list?:boolean} {
  const document = documentPaste(text, html, place)
  if (document) return document
  if (/<(em|i|strong|b|del|s|mark|a|ol|ul)\b|font-style:\s*italic|font-weight:\s*(bold|[6-9]00)/i.test(html)) {
    // Explicit markers are text in Reading view, while the browser can
    // omit generated labels. Ignore a number or bullet only at its item.
    let current = {label:'', text:'', positioned:false}
    const items = [current]
    const converted = htmlToMarkdown(html, undefined, (part, marker) => {
      if (marker) {
        current = {label:part, text:'', positioned:marker === 'positioned'}
        items.push(current)
      } else current.text += part
    })
    const list = items.length > 1 && !items[0]?.text.trim()
    // Lists may have blank lines and indented labels. Preserve all
    // other whitespace, including tabs and repeated spaces in prose.
    const clean = (s: string) => {
      const value = s.trim().replace(/\r\n?/g, '\n')
      return items.length > 1 ? value.replace(/\n+/g, '\n') : value
    }
    const visible = clean(text)
    const prose = clean(plainText(!list && orderedMarker(converted) ? literalMarker(converted) : converted))
    let body = '', labeled = ''
    for (const {label, text:raw, positioned} of items) {
      const text = clean(raw)
      if (body && text) body += '\n'
      if (labeled && text) labeled += '\n'
      body += text
      while (label && /[^\S\n]/.test(visible.charAt(labeled.length))) labeled += visible.charAt(labeled.length)
      const bullet = visible.charAt(labeled.length)
      const marker = label === '-' && /[•●◦]/.test(bullet) ? bullet : label
      // Chromium can omit the gap after an absolutely positioned label
      // or put a paragraph-wrapped item on the next line.
      if (marker) for (const gap of positioned ? [' ', '', '\n'] : [' ']) {
        if (!visible.startsWith(marker + gap + text, labeled.length)) continue
        labeled += marker + gap
        break
      }
      labeled += text
    }
    if (prose === visible || items.length > 1 && prose === body && labeled === visible) {
      const {lead, trail} = splitSpaces(text)
      // Clipboard indentation before a list can turn it into code.
      return {markdown:(list ? lead.replace(/[^\S\r\n]/g, '') : lead) + converted + trail, list}
    }
  }
  return {markdown:text}
}

// Reading view, earlier versions and past days also contain the writer's text.
export function installClipboard() {
  function copy(ev: ClipboardEvent | DragEvent) {
    const data = 'clipboardData' in ev ? ev.clipboardData : ev.dataTransfer
    const dragging = ev.type === 'dragstart'
    if (ev.defaultPrevented || !data || dragging && internalText(data)) return
    const field = document.activeElement
    if (field && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
      const {selectionStart:start, selectionEnd:end} = field
      if (start == null || end == null || start === end || field.type === 'password') return
      if (!dragging) ev.preventDefault()
      writeClipboard(data, field.value.slice(start, end))
      if (ev.type === 'cut' && !field.readOnly) {
        field.setRangeText('', start, end, 'start')
        field.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'deleteByCut'}))
      }
      return
    }
    const selection = document.getSelection()
    if (!selection?.rangeCount || selection.isCollapsed) {
      if (dragging) writeClipboard(data, data.getData('text/plain'))
      return
    }
    const range = selection.getRangeAt(0), node = range.commonAncestorContainer
    const element = isElement(node) ? node : node.parentElement
    if (!dragging) ev.preventDefault()
    // The other chapters on a manuscript page still know their Markdown.
    const still = element?.closest('.chapter-copy'), book = element?.closest('.book')
    const parts = (still ? [still] : [...book?.querySelectorAll('.chapter-copy,#editor') ?? []]).flatMap(el => {
      const chapter = range.intersectsNode(el) && copies.get(el)
      if (!chapter) return []
      const start = el.contains(range.startContainer) ? chapter.offsetAt(range.startContainer, range.startOffset) : 0
      const end = el.contains(range.endContainer) ? chapter.offsetAt(range.endContainer, range.endOffset) : chapter.text.length
      return start < end ? [clipping({text:chapter.text, start, end}, chapter.definitions)] : []
    })
    const [part] = parts
    if (part && parts.length === 1) return writeClipboard(data, part.plain, part)
    if (part) {
      const markdown = combineChapters(parts.map(p => p.text))
      return writeClipboard(data, parts.map(p => p.plain.trim()).join('\n\n'), {html:renderMarkdown(markdown), markdown})
    }
    // Keep controls and hidden UI out of HTML when copying across views.
    const article = element?.closest('.prose, .ins-excerpts, .row.hit')
    if (!article || !element) return writeClipboard(data, selection.toString())
    // cloneContents omits styling and list containers around the selection.
    let content: Node = range.cloneContents()
    const item = element.matches('ol > li') && element.textContent === content.textContent ? element : null
    for (let el: Element | null = element; el && (el === item || el.matches('em,strong,del,code,mark,a,ol')); el = el.parentElement) {
      const wrapper = el.cloneNode(false)
      wrapper.appendChild(content)
      content = wrapper
    }
    const box = document.createElement('div')
    box.append(content)
    withoutRows(box)
    const text = selection.toString()
    const {markdown, list} = clipboardMarkdown(text, box.innerHTML)
    // Reading view has already rendered actual definitions and list
    // markers. A number selected from a sentence is literal prose.
    const literal = !list && orderedMarker(markdown) ? literalMarker(markdown) : literalDefinition(markdown)
    writeClipboard(data, text, {html:box.innerHTML, markdown:literal, list})
  }
  document.addEventListener('copy', copy)
  document.addEventListener('cut', copy)
  document.addEventListener('dragstart', copy)
}

export function createEditor(askLink?: (accept: (url: string) => void, linked: boolean) => void,
  chapters: readonly string[] = [], beforeEdit?: () => void, other = bookDefinitions(chapters),
  getDocument?: () => ClipboardSource | undefined, script = false): Editor {
  let definitions = other.size ? other : undefined
  const el = document.createElement('div')
  el.contentEditable = 'plaintext-only'
  if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'
  const mode = el.contentEditable
  el.tabIndex = 0
  // A save that locks the page and a reader who looks at it are two reasons.
  // Either one alone keeps the text as it is.
  let held = false, reading = false
  const readOnly = () => held || reading
  function showLock() {
    el.contentEditable = readOnly() ? 'false' : mode
    el.setAttribute('aria-readonly', String(readOnly()))
  }
  function setReadOnly(locked: boolean) {
    held = locked
    showLock()
  }
  // While someone reads, `saved` stays where the writer left the caret. What
  // the reader selects is only for copying and Find.
  function setReading(on: boolean) {
    if (on === reading) return
    if (on) {
      saved = readSelection() || saved
      pending = null
      deferredSelection = false
    }
    reading = on
    showLock()
    if (on) markActive(0, -1)
    else select(saved.start, saved.end)
  }
  function canEdit() {
    if (composition || disposed) return false
    if (!readOnly()) beforeEdit?.()
    return !readOnly()
  }
  el.setAttribute('role', 'textbox')
  el.setAttribute('aria-multiline', 'true')
  el.className = 'live-editor' + (script ? ' script' : '')

  let lines = [''], context: Block[] = []
  let saved = {start: 0, end: 0}
  let deferredSelection = false
  let composition: Promise<void> | undefined, finishComposition: (() => void) | undefined
  let committed: string | undefined
  let beside: Pending | undefined
  let own = false, disposed = false
  let past: Snapshot[] = [], future: Snapshot[] = [], lastKind = '', lastTime = 0, lastCaret = -1
  let before: Snapshot = {text: '', start: 0, end: 0}, linesBefore = lines, contextBefore = context, replaced = false
  let evened: EditSelection['quotes'], spared: Spared | undefined, steady = false
  let pendingSelection: EditSelection | undefined, selectionBeforeInput: EditSelection | undefined
  let pending: Pending | null = null, kept: Kept | undefined, composedStyle: Delimiter[] | undefined
  // The last quote typed, and the straight one Undo brings back.
  let quote: Typed | undefined, straight: {key: string, mark: string} | undefined
  const active = new Set<Element>()
  const painted = new WeakMap<Element, {text: string, kind: string, shown: string}>()

  // Input listeners read the same chapter repeatedly. Each edit replaces
  // the lines array, so join its strings just once for that version.
  let joined = lines, source = ''
  function value() {
    if (joined !== lines) { joined = lines; source = lines.join('\n') }
    return source
  }
  function lineStart(i: number) {
    let n = 0
    for (let k = 0; k < i; k++) n += (lines[k]?.length ?? 0) + 1
    return n
  }
  function lineIndex(pos: number) {
    let i = 0
    for (const text of lines) {
      if (i === lines.length - 1 || pos <= text.length) break
      pos -= text.length + 1
      i++
    }
    return i
  }
  // Not 'empty': that class centres the app's empty-state panels, caret included.
  const setEmpty = () => el.classList.toggle('blank', lines.length === 1 && !lines[0])

  function paint(div: Element, text: string, i: number) {
    const {kind, html, head} = renderLine(text, context[i], !script)
    if (painted.get(div)?.kind !== kind) {
      div.className = kind + (div.classList.contains('on') ? ' on' : '')
    }
    const changed = div.innerHTML !== html
    if (changed) div.innerHTML = html
    hang(div, kind, script, head)
    painted.set(div, {text, kind, shown: div.textContent})
    return changed
  }
  function lineFragment(from: number, to: number) {
    const fragment = document.createDocumentFragment()
    for (let i = from; i < to; i++) {
      const div = document.createElement('div')
      div.dir = 'auto'
      paint(div, lines[i] ?? '', i)
      fragment.append(div)
    }
    return fragment
  }
  function build() {
    context = lineBlocks(lines, definitions, script)
    el.replaceChildren(lineFragment(0, lines.length))
    active.clear()
    setEmpty()
  }
  // True when every child is still one of our line blocks.
  function regularLine(div: Element) {
    if (div.nodeName !== 'DIV' || !div.classList.contains('ln')) return false
    const br = div.getElementsByTagName('br')
    return (br.length === 0 || (br.length === 1 && div.lastChild === br[0])) && !div.querySelector('div,p')
  }
  function regular() {
    if (!el.firstChild || el.childNodes.length !== el.children.length) return false
    for (const div of el.children) if (!regularLine(div)) return false
    return true
  }

  // Text offset of a DOM position. `lines` must already match the page.
  function point(node: Node, offset: number, flag?: {outer: boolean}) {
    if (node === el) return offset >= el.childNodes.length ? value().length : lineStart(offset)
    const div = lineOf(el, node)
    if (!div) return 0
    const i = index(el, div)
    const {at} = markdown(div, {node, offset}, flag)
    return lineStart(i) + Math.max(0, Math.min(at, lines[i]?.length ?? 0))
  }
  copies.set(el, {get text() { return value() }, get definitions() { return definitions }, offsetAt:point})
  function inside(sel: Selection | null): sel is Selection & {anchorNode: Node, focusNode: Node} {
    return !!sel?.rangeCount && el.contains(sel.anchorNode) && el.contains(sel.focusNode)
  }
  function readSelection(irregular = false, flag?: {outer: boolean}) {
    if (deferredSelection) return null
    const sel = document.getSelection()
    if (!inside(sel)) return null
    const at = (node: Node, offset: number) => {
      if (!irregular) return point(node, offset, flag)
      const range = document.createRange()
      range.setStart(el, 0)
      range.setEnd(node, offset)
      return flatten(range.cloneContents()).length
    }
    const a = at(sel.anchorNode, sel.anchorOffset)
    if (sel.anchorNode === sel.focusNode && sel.anchorOffset === sel.focusOffset) return {start:a, end:a}
    const b = at(sel.focusNode, sel.focusOffset)
    return {start: Math.min(a, b), end: Math.max(a, b)}
  }
  // The browser types inside a note's brackets from either side of them. New
  // words go outside. A further digit or a label being retyped stays inside.
  function besideNote(at: number, text = ''): Pending | undefined {
    const i = lineIndex(at), start = lineStart(i), line = lines[i] ?? '', a = at - start
    // Most keys are pressed nowhere near a bracket.
    if (!/[\[\]^]/.test(line.slice(Math.max(0, a - 1), a + 1))) return
    const note = lineRuns(line, context[i]).find((r, n) => r.styles.includes('[^') &&
      (!n && a < r.from || [0, r.text.length, r.text.length + 1].includes(a - r.from)))
    if (!note) return
    const to = a <= note.from ? Math.min(at, start + note.from - 2) : start + note.from + note.text.length + 1
    if (to > at && (/^\d+$/.test(text) || at === lastCaret && /^[\p{L}\p{N}]*$/u.test(text) &&
      !before.text.startsWith(value().slice(0, to)))) return
    return pending?.at === to ? pending : {at:to, styles:note.styles.filter(d => d !== '[^')}
  }
  // DOM position of a text offset. Inside italic text the caret goes inside
  // the <em>; at its edges, on the side the offset is on.
  function locate(pos: number, i = lineIndex(pos), from = lineStart(i)): Caret {
    pos -= from
    const div = el.childNodes[i]
    if (!div) return {node: el, offset: 0}
    let m = 0, best: Caret | null = null
    function walk(node: Node): boolean {
      for (const n of node.childNodes) {
        if (n instanceof Text) {
          const end = m + n.data.length
          if (pos >= m && pos < end) { best = {node: n, offset: pos - m}; return true }
          if (pos === end) best = {node: n, offset: n.data.length}
          m = end
        } else if (n instanceof HTMLElement && n.nodeName !== 'BR') {
          if (n.dataset.source) {
            const end = m + n.dataset.source.length
            if (pos < end) { best = {node, offset: index(node, n)}; return true }
            m = end
            best = {node, offset: index(node, n) + 1}
            continue
          }
          const d = n.dataset.d
          // All painted data-d elements have delimiters, even when their
          // entire visible content is whitespace or an empty link label.
          if (d === undefined) { if (walk(n)) return true; continue }
          // Opening delimiter: stay before the element.
          if (pos < m + d.length) {
            if (pos !== m || !best) best = {node, offset: index(node, n)}
            return true
          }
          m += d.length
          if (pos === m) best = {node: n, offset: 0}
          if (walk(n)) return true
          // Closing delimiter: at its start the caret is inside, past it outside.
          if (pos === m) return true
          const closing = n.dataset.close ?? close(d)
          if (pos < m + closing.length) { best = {node, offset: index(node, n) + 1}; return true }
          m += closing.length
          if (pos === m) best = {node, offset: index(node, n) + 1}
        }
      }
      return false
    }
    walk(div)
    return best || {node: div, offset: 0}
  }
  function markActive(start: number, end: number) {
    const want = new Set<Element>()
    if (document.activeElement === el) {
      let pos = 0
      for (const [i, text] of lines.entries()) {
        if (pos > end) break
        if (pos + text.length >= start) {
          const div = el.childNodes[i]
          if (div instanceof Element) want.add(div)
        }
        pos += text.length + 1
      }
    }
    for (const div of active) if (!want.has(div)) div.classList.remove('on')
    active.clear()
    for (const div of want) { div.classList.add('on'); active.add(div) }
  }
  function select(start: number, end = start) {
    const length = value().length
    start = Math.max(0, Math.min(start, length))
    end = Math.max(start, Math.min(end, length))
    saved = {start, end}
    if (reading) return
    // Find can edit while its input has focus. A browser selection in a
    // reused paragraph still describes the old document until we refocus.
    deferredSelection = document.activeElement !== el
    if (deferredSelection) return
    // Show heading and quote marks first, so the caret can land on them.
    markActive(start, end)
    const a = locate(start), b = start === end ? a : locate(end)
    document.getSelection()?.setBaseAndExtent(a.node, a.offset, b.node, b.offset)
  }

  // Bring the text in line with the page after the browser edited it.
  // Returns true when the caret sits in a space just after italic text.
  function sync(typing = false) {
    const flag = {outer: false}
    const sel = document.getSelection()
    const here = inside(sel) ? lineOf(el, sel.focusNode) : null
    // A character inserted at a caret in the same line doesn't require
    // walking every other paragraph's DOM. Keep the full check for IME,
    // replacement ranges and any change to the block structure.
    const i = typing && before.start === before.end ? lineIndex(before.start) : -1
    const single = here && i >= 0 && el.childNodes.length === lines.length && el.children.length === lines.length &&
      el.children[i] === here && regularLine(here)
    if (single || regular()) {
      const touched = new Set<number>()
      if (single) {
        lines = lines.slice()
        lines[i] = lineMarkdown(here)
        touched.add(i)
      } else lines = Array.from(el.children, (div, i) => {
        const prev = painted.get(div)
        if (div !== here && prev && div.textContent === prev.shown) return prev.text
        const text = lineMarkdown(div)
        touched.add(i)
        return text
      })
      const at = readSelection(false, flag)
      let repainted = false
      const old = context
      context = lineBlocks(lines, definitions, script)
      context.forEach((block, i) => { if (!sameBlock(block, old[i])) touched.add(i) })
      for (const i of touched) {
        const div = el.children[i]
        if (div) repainted = paint(div, lines[i] ?? '', i) || repainted
      }
      if (repainted && at) select(at.start, at.end)
    } else {
      const at = readSelection(true)
      lines = flatten(el).split('\n')
      build()
      if (at) select(at.start, at.end)
    }
    setEmpty()
    const now = readSelection()
    if (now) { saved = now; markActive(now.start, now.end) }
    lastCaret = saved.end
    return flag.outer
  }
  // Replace every line, reusing the unchanged lines at both ends.
  function setText(text: string) {
    const old = lines, prev = context
    lines = text.split('\n')
    if (el.children.length !== old.length || !regular()) return build()
    context = lineBlocks(lines, definitions, script)
    let head = 0, tail = 0
    while (head < old.length && head < lines.length && old[head] === lines[head] && sameBlock(prev[head], context[head])) head++
    while (tail < old.length - head && tail < lines.length - head &&
      old.at(-1 - tail) === lines.at(-1 - tail) && sameBlock(prev.at(-1 - tail), context.at(-1 - tail))) tail++
    // A new element makes WebKit lay out every paragraph again. When only one
    // line changes, as with a curled quote, draw it in the one it has.
    const only = old.length === lines.length && head + tail === lines.length - 1 && el.children[head]
    if (only) {
      paint(only, lines[head] ?? '', head)
      return setEmpty()
    }
    const selection = document.activeElement === el ? document.getSelection() : null
    // Read once. After a removal Chromium works the selection out again.
    let ends = inside(selection) ? [selection.anchorNode, selection.focusNode] : []
    // Don't look up each line by number. After a removal the browser counts
    // the children again from the top.
    let div = el.children[head] ?? null
    for (let i = head; div && i < old.length - tail; i++) {
      const line = div
      div = line.nextElementSibling
      active.delete(line)
      // Once its line is gone, the selection counts the lines above it instead.
      // WebKit then counts them again for each line of the chapter it styles.
      // Every caller selects anew, so take the selection out of the line first.
      if (ends.some(node => node === el || line.contains(node))) {
        selection?.removeAllRanges()
        ends = []
      }
      line.remove()
    }
    el.insertBefore(lineFragment(head, lines.length - tail), el.children[head] || null)
    setEmpty()
  }

  function snapshot(selection = readSelection() || saved) {
    committed = undefined
    before = {text: value(), ...selection}
    linesBefore = lines
    contextBefore = context
    if (pending?.at === selection.start && pending.at === selection.end) before.pending = pending
  }
  // Consecutive keystrokes without a pause or caret move form one undo
  // step. Start a fresh step when an open chapter crosses midnight.
  function remember(kind: string) {
    const now = Date.now()
    if (past.at(-1)?.quote) past.pop()
    if (!(kind && kind === lastKind && now - lastTime < 2000 && new Date(now).getDate() === new Date(lastTime).getDate() &&
          before.start === before.end && before.start === lastCaret && past.length)) {
      past.push(before)
      if (past.length > 400) past.shift()
    }
    future = []
    lastKind = kind
    lastTime = now
  }
  function announce(inputType: string, data?: string, selection?: EditSelection) {
    own = true
    pendingSelection = selection ?? {start:before.start, end:before.start}
    el.dispatchEvent(new InputEvent('input', {bubbles: true, inputType, data}))
    own = false
  }
  function apply(next: Snapshot, type: string, merge = '', data?: string, selection?: EditSelection, cut?: string) {
    // A composition already captured its undo state before the browser
    // inserted the first candidate into the live DOM.
    if (!composition) snapshot()
    pending = null
    // Replacing a selection with identical words can change who typed them.
    if (next.text === before.text && selection?.start === selection?.end && !selection?.restore) return select(next.start, next.end)
    if (type === 'insertReplacementText' && selection?.internal) before.replacement = true
    if (cut) before.cut = cut
    remember(type === 'deleteByCut' ? type : merge)
    if (next.text !== value()) setText(next.text)
    select(next.start, next.end)
    evenOut(type, selection)
    lastCaret = saved.end
    offerStraight()
    // A drop or dictation can target a different range from the caret.
    // Count only the original selection, excluding rewrapped delimiters.
    announce(type, data, selection)
  }
  // One Undo right after a quote gives the straight one back, as in other Mac
  // apps. Later on, Undo takes it with the words around it.
  function offerStraight() {
    if (!straight) return
    const {key, mark} = straight, {end} = saved, at = end - mark.length, all = value()
    straight = undefined
    if (all.slice(at, end) !== mark) return
    quote = {at, key, mark}
    if (mark === key) return
    const caret = at + key.length
    past.push({text:all.slice(0, at) + key + all.slice(end), start:caret, end:caret, quote:true, evened:true})
  }
  // Marks that stay as they are, because they were undone or belong to a number,
  // keep their place in the text while it changes around them.
  function sparedIn(all: string) {
    if (!spared) return []
    if (spared.text !== all) {
      const old = spared.text, {head, tail} = sameEnds(old, all), end = old.length - tail, by = all.length - old.length
      const at = spared.at.flatMap(n => n < head ? [n] : n >= end ? [n + by] : [])
      spared = at.length ? {text:all, at} : undefined
    }
    return spared?.at ?? []
  }
  function spareUndone(from: string) {
    const all = value(), kept = sparedIn(all), kind = quoteKind(all)
    if (!kind) return
    const {head, tail} = sameEnds(from, all), end = all.length - tail, use = kind === 'curly' ? marksAt(head) : undefined
    const at = [...kept]
    for (let i = lineIndex(head), start = lineStart(i); i < lines.length && start < end; start += (lines[i++]?.length ?? 0) + 1)
      for (const mark of unevenInLine(lines[i] ?? '', context[i], use, script))
        if (start + mark.start >= head && start + mark.start < end) at.push(start + mark.start)
    if (at.length) spared = {text:all, at:[...new Set(at)]}
  }
  // A paragraph the writer changes gets one kind of quotes throughout, in the
  // same undo step. Every other paragraph stays as it is, so nothing is saved
  // or synced that nobody worked on.
  function evenOut(type: string, selection?: EditSelection) {
    evened = undefined
    const kept = sparedIn(value())
    if (steady || !/^(?:insert|delete)/.test(type) || type === 'insertLink' || selection?.restore ||
      type === 'insertReplacementText' && (!selection || selection.internal)) return
    const old = linesBefore
    let head = 0, tail = 0
    while (head < old.length && head < lines.length && old[head] === lines[head]) head++
    while (tail < old.length - head && tail < lines.length - head && old.at(-1 - tail) === lines.at(-1 - tail)) tail++
    const changed = lines.slice(head, lines.length - tail)
    if (!changed.some(line => /["'“”‘’]/.test(line))) return
    const all = value(), kind = quoteKind(all)
    if (!kind) return
    let start = lineStart(head)
    const use = kind === 'curly' ? marksAt(start) : undefined, matches: Uneven[] = [], from = start
    const was = old.slice(head, old.length - tail), wasText = was.join('\n'), nowText = changed.join('\n')
    const ends = sameEnds(wasText, nowText), end = wasText.length - ends.tail, by = nowText.length - wasText.length
    // Where a mark that was there before is now, unless the edit took it.
    const place = (at: number) => at < ends.head ? at : at >= end ? at + by : -1
    // Halfway through a word in front of a quotation, its first mark would look
    // like the last one. So go by how each mark stood before this edit.
    const known = new Map<number, string>(), stay = new Set(kept)
    if (use) {
      let at = 0
      for (const [i, line] of was.entries()) {
        unevenInLine(line, contextBefore[head + i], use, script, false, undefined, (n, mark) => {
          if (place(at + n) >= 0) known.set(place(at + n), mark)
        })
        at += line.length + 1
      }
    }
    for (const [i, line] of changed.entries()) {
      const here = start - from
      for (const mark of unevenInLine(line, context[head + i], use, script, true,
        at => stay.has(start + at) ? line[at] : known.get(here + at), (at, mark) => { if (mark === line[at]) stay.add(start + at) }))
        if (!stay.has(start + mark.start)) matches.push({...mark, start:start + mark.start, end:start + mark.end})
      start += line.length + 1
    }
    // A link whose bracket is gone for a moment looks like words. Its marks
    // stay, or it would be no link once the bracket is back.
    if (matches.length) {
      let at = 0
      for (const [i, line] of was.entries()) {
        for (const n of syntaxQuotes(line, contextBefore[head + i])) {
          const now = from + place(at + n), found = place(at + n) < 0 ? -1 : matches.findIndex(m => m.start === now)
          if (found >= 0) { matches.splice(found, 1); stay.add(now) }
        }
        at += line.length + 1
      }
    }
    if (stay.size) spared = {text:all, at:[...stay]}
    if (!matches.length) return
    const moved = (at: number) => matches.reduce((n, m) => m.end <= at ? n + m.replacement.length - 1 : n, at)
    // The mark just typed can be one of them.
    const typed = straight && matches.find(m => m.end === saved.end)
    if (straight && typed && straight.mark === all.slice(typed.start, typed.end)) straight.mark = typed.replacement
    const text = putQuotes(all, matches), last = past.at(-1)
    if (spared) spared = {text, at:spared.at.map(moved)}
    if (last) last.evened = true
    evened = {text:all, matches}
    const caret = {start:moved(saved.start), end:moved(saved.end)}
    setText(text)
    select(caret.start, caret.end)
    lastCaret = saved.end
  }
  function marksAt(at: number) {
    const nearby = value().slice(Math.max(0, at - 3000), at + 1000)
    // A new page says little about its language, but the chapters beside it do.
    return marksFor(nearby.length < 300 ? [nearby, ...chapters.slice(0, 2)] : [nearby])
  }
  // Undefined where a straight mark belongs to the syntax.
  function curled(start: number, end: number, text: string) {
    if (quoteStyle() !== 'curly' || !/["']/.test(text)) return text
    const i = lineIndex(start), from = lineStart(i), line = lines[i] ?? ''
    const around = aroundQuote(line, start - from, Math.min(line.length, end - from), text, context[i], script)
    if (!around) return
    if (program.test(text)) return
    const marks = marksAt(start)
    if (!text.includes('\n')) return curlText(text, around.left, around.right, marks)
    // Several lines can bring syntax of their own.
    const head = line.slice(0, start - from)
    for (const found of unevenQuotes(head + text, marks, definitions, script).reverse())
      if (found.start >= head.length) text = text.slice(0, found.start - head.length) + found.replacement + text.slice(found.end - head.length)
    return text
  }
  // Put an apostrophe right once the letters after it have shown what it is.
  function settleQuote(at: number, next: string) {
    const last = quote
    quote = undefined
    if (last?.key !== "'" || quoteStyle() !== 'curly') return false
    const all = value(), i = lineIndex(last.at), from = lineStart(i), row = lines[i] ?? '', a = last.at - from, b = a + last.mark.length
    if (at < from + b || at > from + row.length || row.slice(a, b) !== last.mark) return false
    const since = row.slice(b, at - from) + next
    if (inWord.test(since)) quote = last
    const mark = settled(last, row.slice(0, a), since + row.slice(at - from), marksAt(last.at))
    if (!mark || mark.length !== last.mark.length) return false
    last.mark = mark
    setText(all.slice(0, last.at) + mark + all.slice(last.at + mark.length))
    select(at)
    return true
  }
  function replace(start: number, end: number, text: string, type = 'insertText', internal = false, cut?: string) {
    start = titleCut(start, end)
    const result = editMarkdown(value(), start, end, text, undefined, definitions, {phrase:typed.test(type)})
    apply({text: result.text, start: result.caret, end: result.caret}, type, type === 'insertText' ? 'type' : '',
      text, {start, end, internal}, cut)
  }
  // The backslash before a bracket or star at the end of a title goes with
  // it, or it would escape the closing bracket of the link.
  function titleCut(start: number, end: number) {
    const all = value(), close = all.indexOf('](wordhoard:manuscript/', start)
    return start < end && close >= start && close <= end && halfEscape(all.slice(0, start)) ? start - 1 : start
  }
  function remove(start: number, end: number, type: string, cut?: string) {
    const style = kept ?? keptStyle(start, end)
    kept = undefined
    start = titleCut(start, end)
    let {text, caret} = editMarkdown(value(), start, end, '', undefined, definitions)
    // A title without its words would leave an address that nobody can see. A
    // mark such as ** can stand between it and the caret.
    const opening = text.lastIndexOf('[](wordhoard:manuscript/', caret + 4), address = opening >= caret - 4 && emptied(text.slice(opening, opening + 100))
    if (address) text = text.slice(0, caret = opening) + text.slice(opening + address)
    apply({text, start:caret, end:caret}, type, '', '', {start, end, internal:false}, cut)
    if (!address) keepStyle(style)
  }
  function typeStyled(start: number, end: number, {styles, tail = ''}: Pick<Pending, 'styles' | 'tail'>, data: string, type: string, internal: boolean) {
    const text = tail + data
    const result = editMarkdown(composition ? before.text : value(), start - tail.length, end, text, styles, definitions, {phrase:true})
    apply({text:result.text, start:result.caret, end:result.caret}, type, type === 'insertText' ? 'type' : '', data, {start, end, internal})
    const {first, a, rows} = section(value(), saved.end, saved.end, definitions)
    const actual = stylesAt(first, a)
    if (/\s$/.test(data) || styles.length !== actual.length || styles.some(d => !actual.includes(d))) {
      // Before another word, *Wait*! becomes *Wait!* once a space
      // follows. Only carry characters from this typing run.
      const trailing = /[ \t]*[\p{P}\p{S}]*$/u.exec(text)?.[0] ?? ''
      const carry = !syntax.test(trailing) && value().endsWith(trailing, saved.end) &&
        (/\s$/.test(trailing) || wordAfter.test(rows[0]?.slice(a) ?? ''))
      pending = {at:saved.end, styles, tail:carry ? trailing : '',
        loose:looseEnd(first, a, styles, text.length).length}
    }
  }
  function rowAt(at: number) {
    const i = lineIndex(at), text = lines[i] ?? ''
    return {text, block:context[i], runs:lineRuns(text, context[i]), a:at - lineStart(i)}
  }
  // Typing goes on in the style of the first letter taken away, as in other
  // word processors. Spaces between words are saved outside the delimiters,
  // so they take the style of the word before them, unless the writer has
  // chosen another since. Read all of it before the text changes.
  function keptStyle(start: number, end: number, forward = false): Kept | undefined {
    const {start:caret} = readSelection() || saved
    // Deleting ahead leaves the letters behind the caret as they were.
    if (forward) start = end = caret
    const {text, block, runs, a} = rowAt(start), b = a + end - start
    const chosen = pending?.at === caret ? pending : undefined
    if (locked(block) || !chosen && !syntax.test(text)) return
    const current = forward || chosen?.were === undefined ? chosen : chosen.were
    const from = caret - (current?.loose ?? current?.tail?.length ?? 0)
    let styles: Delimiter[]
    if (current && (forward || start >= from && start <= caret)) styles = current.styles
    else if (forward) styles = stylesAt(runs, a)
    else {
      const run = runs.find(r => r.from + r.text.length > a && r.from < b)
      const space = !run || !run.text.slice(Math.max(0, a - run.from)).search(/\s/)
      if (!space) styles = run.styles
      else {
        const own = run?.styles ?? []
        const word = lettersBefore(runs, a).find(({char}) => /\S/.test(char))?.styles
        styles = !word ? current?.styles ?? own : !covers(word, own) ? own :
          current ? word.filter(d => !emphasis(d) || covers(current.styles, [d])) : word
      }
    }
    let left = current && start >= from ? start - from : 0
    if (!left) {
      const before = lettersBefore(runs, a), outside = before.findIndex(letter => !covers(letter.styles, styles))
      left = outside < 0 ? before.length : outside
    }
    return {styles, left}
  }
  // The address of a manuscript shows as one word that nobody can edit. Taking
  // it away leaves the title as ordinary words, and taking away the last
  // letters of the title leaves nothing.
  function unlink({start, end}: Reach, forward: boolean, target?: Reach) {
    const {text, runs, a} = rowAt(end), from = end - a, caret = start === end
    const link = runs.find(({destination:to}) => to && manuscriptOf(to.href) && a > to.from + 1 &&
      (forward && caret ? a < to.end : a <= to.end || /^[*_~]+$/.test(text.slice(to.end, a))))?.destination
    if (!link) return false
    const label = text.slice(link.from + 1, link.start - 1), rest = [...plainText(label)]
    const last = caret && !forward && a === link.start - 1 && (rest.length === 1 || !!target && target.start >= from + link.from && target.start <= from + link.from + 1)
    const cut = target?.start ?? end - 1
    if (caret && !forward && !last && a === link.start - 1 && halfEscape(value().slice(0, cut))) { remove(cut, end, 'deleteContentBackward'); return true }
    if ((caret ? a - link.start + (forward ? 1 : 0) : start - from - link.start + 1) < 0 && !last) return false
    const all = value(), left = last ? '' : label, at = from + link.from + left.length
    apply({text:all.slice(0, from + link.from) + left + all.slice(from + link.end), start:at, end:at}, last ? 'deleteContentBackward' : 'formatRemove',
      '', last ? '' : undefined, last ? {start:from + link.from, end:from + link.end, internal:false} : undefined)
    return true
  }
  // Remember a style the Markdown can no longer hold at the caret, along with
  // any spaces and punctuation the next letter brings back into its span.
  function keepStyle(kept?: Kept) {
    if (!kept || saved.start !== saved.end) return
    const {block, runs, a} = rowAt(saved.end)
    const actual = stylesAt(runs, a)
    if (locked(block) || !actual.every(editable)) return
    const styles = kept.styles.map(symbol).filter(d => emphasis(d) || actual.some(x => symbol(x) === d))
    const loose = looseEnd(runs, a, styles, kept.left)
    // A delimiter among those letters keeps them apart from the next one.
    const tail = !syntax.test(loose) && value().endsWith(loose, saved.end) ? loose : ''
    // Beside a delimiter the browser may type on its other side.
    const edge = syntax.test(value().slice(Math.max(0, saved.end - 1), saved.end + 1))
    if (edge || tail || !covers(actual, styles) || !covers(styles, actual))
      pending = {at:saved.end, styles, tail, loose:loose.length}
  }
  // A closing marker typed by hand ends its style, and a space typed after it
  // can be deleted again without going back into that style.
  function endStyle(data: string) {
    if (!syntax.test(data) || saved.start !== saved.end) return
    const {runs, a} = rowAt(saved.end)
    if (runs.some(r => r.span?.to === a) && !stylesAt(runs, a).length) pending = {at:saved.end, styles:[]}
  }
  // Chrome doesn't say what a deletion will take in a plain-text editor.
  // Extend the caret by the same step, then put it back.
  function reach(inputType: string) {
    const sel = document.getSelection()
    const [, unit = '', way = ''] = /^delete(Content|Word|SoftLine|HardLine)(Backward|Forward)$/.exec(inputType) ?? []
    if (!unit || !inside(sel) || !sel.isCollapsed || !sel.modify) return
    const {focusNode, focusOffset} = sel
    sel.modify('extend', way.toLowerCase(),
      {Content:'character', Word:'word', SoftLine:'lineboundary', HardLine:'paragraphboundary'}[unit])
    const range = readSelection()
    document.getSelection()?.collapse(focusNode, focusOffset)
    return range && range.start < range.end ? range : undefined
  }
  // Text typed over a selection takes the style of its first letter. A link
  // or note only stays when both ends of the selection are inside it.
  function replacedStyle(start: number, end: number) {
    const {first, last, a, b, context, url} = section(value(), start, end, definitions)
    const run = first.find(r => r.from + r.text.length > a && r.from < (first === last ? b : Infinity))
    const left = stylesAt(first, a), both = left.slice(0, shared(left, stylesAt(last, b)))
    if (!run || url || context.some(locked) || !run.styles.every(editable) || !both.every(editable)) return
    return run.styles.filter(d => emphasis(d) || both.includes(d)).map(symbol)
  }
  function restore(state: Snapshot, inputType: 'historyUndo' | 'historyRedo') {
    snapshot()
    before.replacement = state.replacement
    before.evened = state.evened
    if (state.cut) {
      if (inputType === 'historyRedo') {
        redoCut(state.cut)
        before.cut = state.cut
      } else if (undoCut(state.cut)) before.cut = state.cut
    }
    if (inputType === 'historyUndo') future.push(before)
    else past.push(before)
    setText(state.text)
    select(state.start, state.end)
    if (inputType === 'historyUndo' && state.evened) spareUndone(before.text)
    pending = state.pending ?? null
    // Undo/redo of Find is the same structural edit in the opposite direction.
    announce(inputType, undefined, {start:before.start, end:before.end, restore:state, internal:state.replacement})
    lastKind = ''
  }
  function undo() {
    if (!canEdit()) return
    const state = past.pop()
    if (state?.quote) {
      // Only the mark changes back. Whoever wrote these words still did.
      const doc = getDocument?.(), all = value()
      if (doc?.text === all && all.length === state.text.length) Object.assign(state, {origins:doc.origins, sources:doc.sources, ids:doc.ids})
      else if (doc) Object.assign(state, copiedSource(doc, 0, all.length, state.text), {text:state.text})
      delete state.quote
    }
    quote = undefined
    if (state) restore(state, 'historyUndo')
  }
  function redo() {
    if (!canEdit()) return
    const state = future.pop()
    if (state) restore(state, 'historyRedo')
  }
  // With a collapsed selection, remember the styles for the next keystroke.
  // This also handles adding italic inside bold and turning just one off.
  function toggle(mark: Style) {
    const {start, end} = readSelection() || saved
    if (start !== end) {
      const type = {'*':'formatItalic', '**':'formatBold', '~~':'formatStrikeThrough', '==':'formatBackColor'}[mark]
      return apply(formatMarkdown(value(), start, end, mark, definitions), type)
    }
    const {first, a, context} = section(value(), start, end, definitions)
    expandShortcuts(first, a, a)
    const chosen = pending?.at === start ? pending : null
    const current = chosen?.styles ?? stylesAt(first, a)
    if (locked(context[0]) || !current.every(editable)) return
    const other = current.filter(d => kind(d) !== mark)
    pending = {at: start, styles: current.length === other.length ? [...current, mark] : other,
      were: chosen?.were === undefined ? chosen : chosen.were}
  }

  function link() {
    const {start, end} = readSelection() || saved
    const text = value()
    if (start === end || !askLink) return
    const {linked} = formatParts(text, start, end, definitions)
    askLink(url => {
      if (!canEdit() || !(url ? safeLink(url) : linked) || !el.isConnected || value() !== text) return
      el.focus({preventScroll: true})
      select(start, end)
      apply(formatMarkdown(text, start, end, url ? linkStyle(url) : null, definitions), url ? 'insertLink' : 'formatRemove')
    }, linked)
  }

  // Enter continues a list or quote. An empty item ends the list, and each
  // new task starts unchecked, even after a completed task.
  function newline(step = false) {
    finishBreak()
    const {start, end} = readSelection() || saved
    if (start === end) settleQuote(start, '\n')
    const style = keptStyle(start, end, start === end)
    breakLine(start, end, step)
    // The next paragraph goes on in the same style.
    if (style) keepStyle({...style, left:0})
    if (pending) pending.loose = Math.max(0, saved.end - start)
  }
  // An iPhone turns the hyphens of a scene break into dashes. Restore them
  // before the line ends.
  function finishBreak() {
    const {start, end} = readSelection() || saved
    const i = lineIndex(start), line = lines[i] ?? ''
    if (!glass.dashes || start !== end || start !== lineStart(i) + line.length || locked(context[i])) return
    const quote = context[i]?.quote ? quoteMarks(line) : ''
    if (/^[ \t]*(?:[–—]-+|-[–—]-*)[ \t]*$/.test(line.slice(quote.length)))
      replace(start - line.length + quote.length, start, '---', 'insertReplacementText')
  }
  function breakLine(start: number, end: number, step: boolean) {
    const all = value(), from = start ? all.lastIndexOf('\n', start - 1) + 1 : 0
    const current = all.slice(from, start)
    const i = lineIndex(start), block = context[i]
    const quote = block?.quote ? quoteMarks(current) : ''
    const body = current.slice(quote.length)
    // A generated "* " is also a scene ornament. Only finish it when it
    // repeats the marker, indentation and quote of the preceding item.
    const continued = /^[ \t]*\*[ \t]+$/.test(body) && context[i - 1]?.item && lines[i - 1]?.startsWith(current)
    const list = (block?.item || continued) && itemMarker.exec(body)
    let insert = '\n'
    if (!locked(block) && list && list[5]) {
      const [, indent = '', marker = '', number, suffix = '', gap = '', task] = list
      if (body.slice(list[0].length).trim()) {
        insert += quote
        if (!number || +number < 999) insert += indent + (number ? +number + 1 + suffix : marker) + gap + (task ? '[ ] ' : '')
      } else if (start === end && !all.slice(start, all.indexOf('\n', start) + 1 || undefined).trim())
        return replace(from, start, lines[i - 1]?.trim() ? '\n' : '', 'insertParagraph')
    } else if (!locked(block) && quote && body.trim()) insert += quote
    else if (script && step && !locked(block) && start === end)
      insert = scriptReturn(lines, i, start === lineStart(i) + (lines[i]?.length ?? 0))
    replace(start, end, insert, 'insertParagraph')
  }

  // WebKit may report the last candidate again after compositionend.
  // A new composition or edit starts a fresh snapshot and clears this guard.
  const repeatsCommit = (ev: InputEvent) => committed && ev.data === committed &&
    (ev.inputType === 'insertFromComposition' || ev.inputType === 'insertCompositionText')
  el.addEventListener('beforeinput', ev => {
    if (readOnly() || repeatsCommit(ev)) return ev.preventDefault()
    // The drop handler owns both halves of a local drag.
    if (ev.inputType === 'deleteByDrag') return ev.preventDefault()
    // A page has one native history. Undo in the Find bar or a dialog must
    // not go on to the writing behind it once the field has nothing left,
    // apart from a replacement made there.
    if (ev.inputType.startsWith('history')) {
      const focused = document.activeElement, last = (ev.inputType === 'historyUndo' ? past : future).at(-1)
      if (!el.contains(focused) && focused?.closest('input,textarea,dialog') && !last?.replacement) return ev.preventDefault()
    }
    if (ev.inputType === 'historyUndo') { ev.preventDefault(); return undo() }
    if (ev.inputType === 'historyRedo') { ev.preventDefault(); return redo() }
    // WebKit deletes the selection before it sends compositionstart.
    replaced = !composition && ev.inputType === 'deleteByComposition' && canEdit()
    if (replaced) snapshot()
    if (composition || ev.isComposing) return
    const prior = lines
    if (!canEdit()) return ev.preventDefault()
    let data = (ev.data || ev.dataTransfer?.getData('text/plain'))?.replace(/\r\n?/g, '\n')
    const internal = !!ev.dataTransfer && internalText(ev.dataTransfer)
    if (ev.cancelable && (internal || data) &&
        (ev.inputType === 'insertFromPaste' || ev.inputType === 'insertFromDrop')) {
      ev.preventDefault()
      const {start, end} = readSelection() || saved
      const clipboard = ev.dataTransfer ?? new DataTransfer()
      if (!ev.dataTransfer && data) clipboard.setData('text/plain', data)
      return paste(clipboard, start, end, ev.inputType)
    }
    // Opening a new day's page replaced the DOM range the browser targeted.
    if (lines !== prior && ev.cancelable && ev.inputType.startsWith('insert') && data) {
      ev.preventDefault()
      return replace(saved.start, saved.end, !internal && curled(saved.start, saved.end, data) || data, ev.inputType, internal)
    }
    switch (ev.inputType) {
      case 'insertParagraph': case 'insertLineBreak': ev.preventDefault(); return newline(ev.inputType === 'insertParagraph')
      case 'formatBold': ev.preventDefault(); return toggle('**')
      case 'formatItalic': ev.preventDefault(); return toggle('*')
      case 'formatStrikeThrough': ev.preventDefault(); return toggle('~~')
    }
    if (ev.inputType.startsWith('format')) return ev.preventDefault()
    // Native corrections and deletions can target a different range from
    // the selection. Preserve that source range even for native DOM edits.
    const replacing = ev.inputType === 'insertReplacementText'
    const deleting = ev.inputType.startsWith('delete')
    const range = (replacing || deleting) && ev.getTargetRanges?.()[0]
    const target = range && !range.collapsed && el.contains(range.startContainer) && el.contains(range.endContainer)
      ? {start:point(range.startContainer, range.startOffset), end:point(range.endContainer, range.endOffset)}
      : deleting && !range ? reach(ev.inputType) : undefined
    const sel = replacing && target || readSelection() || saved
    let taken = false
    straight = undefined
    if (data && !internal && ev.cancelable && /^insert(Text|ReplacementText|FromDictation|DictationText)$/.test(ev.inputType)) {
      taken = ev.inputType === 'insertText' && sel.start === sel.end && settleQuote(sel.start, data)
      const key = data, mark = curled(sel.start, sel.end, key)
      if (mark && ev.inputType === 'insertText' && /^["']$/.test(key)) straight = {key, mark}
      data = mark ?? key
      taken ||= data !== key
    }
    const text = typed.test(ev.inputType) ? data : ''
    if (/^delete(Content|Word)/.test(ev.inputType) && ev.cancelable && unlink(sel, ev.inputType.endsWith('Forward'), target)) return ev.preventDefault()
    if (deleting) {
      const {start, end} = sel.start === sel.end ? target ?? sel : sel
      const forward = sel.start === sel.end && end > sel.start
      kept = keptStyle(start === end && !forward ? Math.max(0, start - 1) : start, end, forward || ev.inputType.endsWith('Forward') && sel.start === sel.end)
    } else kept = undefined
    if (ev.cancelable && (deleting || text)) {
      const {start, end} = sel
      const note = text && start === end && besideNote(start, text)
      if (note) {
        ev.preventDefault()
        // A note just opened runs on to the next bracket in its line.
        if (value()[start - 1] === '^' && before.text === value().slice(0, start - 1) + value().slice(start)) return replace(start, end, text, ev.inputType, internal)
        pending = note
        return typeStyled(note.at, note.at, note, text, ev.inputType, internal)
      }
      // A native keystroke beside emphasis can invalidate its delimiter,
      // or land on the other side of it. Use the same flanking rules as the first styled letter.
      const typing = start === end && ev.inputType === 'insertText' ? data : ''
      if (typing && pending?.at !== start && /[*~]/.test(value().slice(Math.max(0, start - 1), start + 1))) {
        const {runs, a} = rowAt(start), styles = stylesAt(runs, a)
        if (/[\p{P}\p{S}]/u.test(typing) ? styles.some(emphasis) : !styles.length && /[*~]/.test(value().charAt(start)))
          pending = {at:start, styles}
      }
      if (text && start === end && pending?.at === start && (pending.styles.length || !syntax.test(text))) {
        ev.preventDefault()
        return typeStyled(start, start, pending, text, ev.inputType, internal)
      }
      if (text && start !== end && !replacing && !text.includes('\n')) {
        const styles = replacedStyle(start, end)
        if (styles) {
          ev.preventDefault()
          return typeStyled(start, end, {styles}, text, ev.inputType, internal)
        }
      }
      // Browser target ranges already account for graphemes, word deletes
      // and hidden delimiters. Take over selections and structural deletes.
      if (start !== end || replacing || text?.includes('\n')) {
        ev.preventDefault()
        return deleting ? remove(start, end, ev.inputType) : replace(start, end, text ?? '', ev.inputType, internal)
      }
      const cursor = document.getSelection()
      const node = cursor?.focusNode
      const parent = node instanceof Element ? node : node?.parentElement
      const shortcut = parent?.closest('[data-shortcut]')
      if (shortcut && data) {
        ev.preventDefault()
        return replace(start, end, text ?? '', ev.inputType, internal)
      }
      // WebKit may insert into the previous element even when the caret
      // sits after it. Honour a closing marker the writer just typed.
      if (ev.inputType === 'insertText' && data && cursor?.focusNode instanceof Element) {
        const previous = cursor.focusNode.childNodes[cursor.focusOffset - 1]
        // A closing fragment has an empty opener on this line.
        if (previous instanceof HTMLElement && previous.dataset.d !== undefined) {
          ev.preventDefault()
          const all = value(), at = start + data.length
          apply({text: all.slice(0, start) + data + all.slice(start), start: at, end: at}, ev.inputType, 'type', data, {start, end, internal})
          return endStyle(data)
        }
      }
      if (text && taken) {
        ev.preventDefault()
        // A space at the end of bold text belongs after its delimiter.
        const all = value(), at = start + text.length, {runs, a} = rowAt(start), styles = stylesAt(runs, a)
        if (/\s/.test(text) && styles.some(emphasis)) return typeStyled(start, start, {styles}, text, ev.inputType, internal)
        return apply({text: all.slice(0, start) + text + all.slice(start), start: at, end: at}, ev.inputType, 'type', text, {start, end, internal})
      }
      if (deleting) {
        const all = value(), backward = ev.inputType.endsWith('Backward')
        // At the edge of a line the caret can sit inside emphasis, a link or
        // a note. Take the line break itself, not the delimiter next to it.
        let at = backward ? start - 1 : start
        if (/[^\p{L}\p{N}\s]/u.test(all[at] ?? '') && cursor && node) {
          const row = lineOf(el, node), i = lineIndex(start)
          if (row && !shownBeside(row, node, cursor.focusOffset, backward)) at = lineStart(i) + (backward ? -1 : lines[i]?.length ?? 0)
        }
        const a = target?.start ?? at, b = target?.end ?? at + 1
        if (all[at] === '\n') {
          ev.preventDefault()
          return remove(at, at + 1, ev.inputType)
        }
        // Even without target ranges, deleting the final character of a
        // fragment must take its matching delimiter on another line too.
        const fragment = parent?.closest('[data-close]')
        const finalLetter = fragment && node instanceof Text && fragment.textContent.trim().length === 1 &&
          node.data[(cursor?.focusOffset ?? 0) - (backward ? 1 : 0)] === all[at] && /\S/.test(all[at] ?? '')
        if (finalLetter || target && a < b && (fragment || shortcut || a < start - 1 || b > start + 1 || syntax.test(all.slice(Math.max(0, a - 2), b + 2)))) {
          ev.preventDefault()
          return remove(a, b, ev.inputType)
        }
      }
    }
    snapshot(sel)
    pending = null
    pendingSelection = {...(target ?? sel), internal}
  })
  // Capture, so the text is current before the page's own input listeners run.
  el.addEventListener('input', ev => {
    selectionBeforeInput = pendingSelection ? {...pendingSelection, capture:before} : saved
    if (own && evened) selectionBeforeInput = {...selectionBeforeInput, quotes:evened}
    evened = undefined
    pendingSelection = undefined
    // A final speech result can still arrive while typing is locked.
    if (own) return
    // A noncancelable edit (for instance the tail of a composition) may
    // have changed the page after dictation reserved its insertion range.
    if (readOnly()) {
      ev.stopImmediatePropagation()
      build()
      select(saved.start, saved.end)
      return
    }
    if (composition || ev.isComposing) {
      lines = regular() ? Array.from(el.children, div => markdown(div).text) : flatten(el).split('\n')
      return ev.stopImmediatePropagation()
    }
    if (repeatsCommit(ev)) {
      committed = undefined
      const text = value()
      sync()
      if (value() === text) return ev.stopImmediatePropagation()
    }
    remember(typed.test(ev.inputType) ? 'type' : ev.inputType?.startsWith('delete') ? ev.inputType : '')
    const outer = sync(ev.inputType === 'insertText' && !!ev.data && !ev.data.includes('\n'))
    evenOut(ev.inputType ?? '', selectionBeforeInput)
    if (evened) selectionBeforeInput = {...selectionBeforeInput, quotes:evened}
    evened = undefined
    pending = null
    if (outer && saved.start === saved.end) {
      const {first, a} = section(value(), saved.end, saved.end, definitions)
      const run = first.findLast(r => r.from < a && r.styles.length)
      if (run) pending = {at: saved.end, styles: run.styles, tail: /[ \t]+$/.exec(value().slice(0, saved.end))?.[0]}
    }
    if (ev.inputType === 'insertText' && ev.data) endStyle(ev.data)
    offerStraight()
    if (kept && ev.inputType?.startsWith('delete')) keepStyle(kept)
    kept = undefined
  }, true)
  el.addEventListener('compositionstart', () => {
    if (!canEdit()) return
    if (!replaced) snapshot()
    replaced = false
    beside = before.start === before.end ? besideNote(before.start) : undefined
    if (beside) { pending = beside; before.start = before.end = beside.at }
    composedStyle = before.start === before.end ? undefined : replacedStyle(before.start, before.end)
    composition = new Promise(resolve => { finishComposition = resolve })
  })
  el.addEventListener('compositionend', ev => {
    if (!composition) return
    try {
      const {start, end, text} = before
      // The browser joins the paragraphs of a selection as plain text.
      if (text.slice(start, end).includes('\n')) {
        const edit = editMarkdown(text, start, end, ev.data, composedStyle, definitions, {phrase:true})
        lines = edit.text.split('\n')
        build()
        select(edit.caret)
      } else sync()
      if (!ev.data && value() === text) return
      // Reuse the ordinary style writer only for a confirmed insertion
      // at the pending caret. An IME can also replace earlier text.
      const native = value() === text.slice(0, start) + ev.data + text.slice(end)
      const added = !!ev.data && start === end && (native || !!beside && pending?.at === start)
      // The browser composed these words inside the brackets of a note.
      if (added && !native) setText(text)
      // Some keyboards compose accents with the quote key.
      const mark = added ? curled(start, start + (native ? ev.data.length : 0), ev.data) : undefined, data = mark ?? ev.data
      if (mark && /^["']$/.test(ev.data)) straight = {key:ev.data, mark}
      if (added && pending?.at === start) {
        typeStyled(start, start, pending, data, 'insertCompositionText', false)
      } else if (data !== ev.data) {
        const at = start + data.length
        apply({text:text.slice(0, start) + data + text.slice(end), start:at, end:at}, 'insertCompositionText', '', data, {start, end, internal:false})
      } else if (ev.data && composedStyle && plainText(value()) ===
          plainText(editMarkdown(text, start, end, ev.data, composedStyle, definitions, {phrase:true}).text)) {
        typeStyled(start, end, {styles:composedStyle}, ev.data, 'insertCompositionText', false)
      } else {
        pending = null
        remember('')
        evenOut('insertCompositionText')
        announce('insertCompositionText', ev.data, {start, end})
      }
      committed = ev.data
    } finally {
      // Release navigation only after the page has recorded the final edit.
      composition = undefined
      finishComposition?.()
      finishComposition = undefined
    }
  })
  // The link the caret is in, or right beside, and where it starts.
  function linkAt(at: number) {
    for (const link of el.children[lineIndex(at)]?.querySelectorAll<HTMLElement>('.link') ?? []) {
      const next = link.nextElementSibling, last = next?.classList.contains('url') ? next : link
      if (point(link, 0) <= at && at <= point(last, last.childNodes.length)) return link
    }
  }
  // While a link is held down, the page looks as it did before.
  let holding = false
  pressLinks(el, () => {
    // A reader has no caret to give back.
    if (reading) return () => true
    const {end} = readSelection() || saved, field = document.activeElement
    holding = !composition
    return () => {
      // Words were selected on the way, or an accent was being typed. The
      // caret has moved, so this click was not for the link.
      if (!holding) return false
      holding = false
      if (field === el) {
        select(end)
        return true
      }
      saved = {start:end, end}
      document.getSelection()?.removeAllRanges()
      el.blur()
      if (field instanceof HTMLElement && field !== document.body) field.focus({preventScroll: true})
      return true
    }
  })
  const letGo = () => { if (holding) { holding = false; track() } }
  // The click, if there is one, comes first.
  const release = () => { if (holding) setTimeout(letGo) }
  document.addEventListener('mouseup', release, true)
  el.addEventListener('keydown', letGo, true)
  // Words being dragged away take the mouseup with them.
  el.addEventListener('dragstart', letGo)
  el.addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && ev.altKey && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.isComposing && !composition) {
      const {start, end} = readSelection() || saved, link = start === end ? linkAt(start) : undefined, place = placeOf(link ?? null)
      if (link && place) { ev.preventDefault(); return void follow(link, place) }
      if (link) return openUrl(ev, link)
    }
    if (readOnly()) return
    if (!shortcutModifier(ev) || ev.altKey || ev.isComposing) return
    const key = ev.key.toLowerCase()
    // Native Select All can start after an inactive heading or quote
    // marker. Reveal the selected lines before locating both endpoints.
    if (key === 'a' && !ev.shiftKey && !composition) { ev.preventDefault(); select(0, value().length) }
    else if (key === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo() }
    else if (key === 'y' && ev.ctrlKey) { ev.preventDefault(); redo() }
    else if (key === 'b' && !ev.shiftKey) { ev.preventDefault(); if (canEdit()) toggle('**') }
    else if (key === 'i' && !ev.shiftKey) { ev.preventDefault(); if (canEdit()) toggle('*') }
    else if (key === 'x' && ev.shiftKey) { ev.preventDefault(); if (canEdit()) toggle('~~') }
    else if (key === 'h' && ev.shiftKey) { ev.preventDefault(); if (canEdit()) toggle('==') }
    else if (key === 'k' && !ev.shiftKey) { ev.preventDefault(); if (canEdit()) link() }
  })
  // Keep a pointer click on a task from moving the writing caret. Keyboard
  // activation still gives the replacement checkbox focus.
  el.addEventListener('mousedown', ev => {
    if (ev.target instanceof HTMLInputElement) ev.preventDefault()
  })
  el.addEventListener('click', ev => {
    if (!(ev.target instanceof Element)) return
    const box = ev.target
    if (box instanceof HTMLInputElement && box.dataset.source && box.parentElement) {
      ev.preventDefault()
      if (!canEdit() || !el.contains(box)) return
      const i = index(el, box.parentElement), focus = document.activeElement === box
      const at = lineStart(i) + (context[i]?.prefix.lastIndexOf('[') ?? -1) + 1
      const all = value(), text = all.slice(0, at) + (all[at] === ' ' ? 'x' : ' ') + all.slice(at + 1)
      apply({text, ...(readSelection() || saved)}, 'insertReplacementText')
      if (focus) el.children[i]?.querySelector('input')?.focus({preventScroll: true})
      return
    }
    openLink(ev)
  })
  function copy(data: DataTransfer, action: 'cut' | 'copy' | 'drag' = 'copy') {
    const {start, end} = readSelection() || !reading && saved || {start:0, end:0}
    if (start === end) return
    const {markdown, plain, html, definitions:extra, list} = clipping({text:value(), start, end}, definitions, chapters)
    const doc = getDocument?.()
    const cut = action === 'cut' ? beginCut() : undefined
    const source = doc && copiedSource(attributed(doc, doc.id), start, end, markdown)
    const copied = action === 'copy'
    writeClipboard(data, plain, {
      html, markdown, definitions:extra, list, projectId:el.dataset.project, cut, copied,
      source:copied && !source?.ids ? undefined : source,
    })
    return {start, end, cut}
  }
  el.addEventListener('copy', ev => {
    if (ev.clipboardData && copy(ev.clipboardData)) ev.preventDefault()
  })
  el.addEventListener('cut', ev => {
    ev.preventDefault()
    const allowed = canEdit()
    const range = ev.clipboardData && copy(ev.clipboardData, allowed ? 'cut' : 'copy')
    if (range && allowed) remove(range.start, range.end, 'deleteByCut', range.cut)
  })
  type DragSource = Pick<Snapshot, 'text' | 'start' | 'end'>
  function paste(data: DataTransfer, start: number, end: number, type: 'insertFromPaste' | 'insertFromDrop', move?: DragSource) {
    const source = readClipboard(data, el.dataset.project, !!move)
    let current = value()
    if (start === end) start = end = besideNote(start)?.at ?? start
    if (move) {
      if (!source?.markdown || move.text !== current || start >= move.start && start <= move.end) return
      const cut = editMarkdown(current, move.start, move.end, '', undefined, definitions)
      start = end = dropAfterCut(current, move.start, start, cut.text)
      current = cut.text
    }
    // A rich list has a known source. Plain text needs at least two
    // items before it can force a paragraph boundary.
    function separateList(text: string, list?: boolean) {
      const markers = listMarkers(text), first = text.search(/\S/)
      const size = markers.get(first)
      if (size && (list ?? size > 1)) {
        if (!start || source && text === current.slice(start, end)) return text
        const prefix = current.slice(0, start) + text.slice(0, first)
        if (/(?:^|\n)[ \t]*\n$/.test(prefix)) return text
        return (/(?:^|\n)[ \t]*$/.test(prefix) ? '\n' : '\n\n') + text
      }
      // Leave inline spelling alone. Escape a lone marker only if it
      // would actually start a list here, including inside a quote.
      let destination: Map<number, number> | undefined
      let out = '', from = 0
      for (const [at, count] of markers) {
        // Internal and rich copies already carry their later blocks.
        if (at !== first && (source || list !== undefined || count > 1)) continue
        destination ??= listMarkers(current.slice(0, start) + text + current.slice(end), definitions)
        if (!destination.has(start + at)) continue
        out += text.slice(from, at)
        from = at + (orderedMarker(text.slice(at))?.length ?? 1)
        out += literalMarker(text.slice(at, from))
      }
      return out + text.slice(from)
    }
    if (!source?.markdown) {
      const plain = data.getData('text/plain').replaceAll('\0', '')
      const {markdown, list} = clipboardMarkdown(plain, type === 'insertFromPaste' ? data.getData('text/html') : '',
        {before:current.slice(0, start), after:current.slice(end), chapters, script})
      if (markdown) replace(start, end, separateList(markdown.replace(/\r\n?/g, '\n'), list), type, internalText(data))
      return
    }
    const incoming = normalizeTyping({text:source.markdown, origins:source.origins, ids:source.ids, sources:source.sources})
    const {text:markdown, origins, ids, sources} = incoming
    const selection: EditSelection = {start, end, internal:true, origins, ids, sources}
    // A partial cut can temporarily split a single span or leave an empty
    // link. Putting it straight back restores the original delimiters too.
    const cut = !move && lastKind === 'deleteByCut' && start === end && start === lastCaret && past.at(-1)
    if (cut) {
      const original = selectedMarkdown(cut, definitions, chapters)
      if (original.markdown === markdown && original.extra.join('\n\n') === source.definitions) {
        if (source.cut && cut.cut === source.cut) selection.restore = cut
        return apply({text:cut.text, start:cut.end, end:cut.end}, type, '', markdown, selection)
      }
    }
    const clip = source.definitions || markdown.includes(']:')
      ? pasteReferences(markdown, source.definitions, current.slice(0, start) + current.slice(end), chapters, start)
      : {text:markdown, extra:[], definitions}
    // The insertion can gain a paragraph break or a renamed reference.
    const insert = separateList(clip.text, source.list)
    const result = editMarkdown(current, start, end, insert, undefined, clip.definitions, {exact:true})
    const text = appendDefinitions(result.text, clip.extra)
    if (insert !== markdown) {
      const remapped = copiedSource(incoming, 0, markdown.length, insert)
      selection.origins = remapped.origins
      selection.sources = remapped.sources
      selection.ids = remapped.ids
    }
    if (move) {
      const cutDoc = transform(getDocument?.() ?? move, current, 'pasted', undefined, move, '', definitions)
      selection.restore = transform(cutDoc, text, 'pasted', undefined, selection, insert, clip.definitions)
    }
    apply({text, start:result.caret, end:result.caret}, type, '', insert, selection)
  }
  el.addEventListener('paste', ev => {
    ev.preventDefault()
    if (!ev.clipboardData || !canEdit()) return
    const {start, end} = readSelection() || saved
    paste(ev.clipboardData, start, end, 'insertFromPaste')
  })
  let dragging: DragSource | undefined
  el.addEventListener('dragstart', ev => {
    const range = ev.dataTransfer && copy(ev.dataTransfer, 'drag')
    if (!range || !ev.dataTransfer) return ev.preventDefault()
    ev.dataTransfer.effectAllowed = 'copyMove'
    dragging = {text:value(), ...range}
  })
  el.addEventListener('dragend', () => { dragging = undefined })
  el.addEventListener('dragover', ev => {
    if (ev.dataTransfer && !readOnly()) {
      ev.preventDefault()
      ev.dataTransfer.dropEffect = dragging && !ev.altKey ? 'move' : 'copy'
    }
  })
  function dropPoint({clientX:x, clientY:y, target}: MouseEvent) {
    const caret = document.caretPositionFromPoint?.(x, y)
    if (caret && el.contains(caret.offsetNode)) return point(caret.offsetNode, caret.offset)
    const range = document.caretRangeFromPoint?.(x, y)
    if (range && el.contains(range.startContainer)) return point(range.startContainer, range.startOffset)
    // Some web views expose neither API. Measure the carets in the hit
    // paragraph once at drop time, including wrapped and styled text.
    if (!Number.isFinite(x) || !Number.isFinite(y)) return saved.end
    const row = lineOf(el, target instanceof Element ? target : null) ?? Array.from(el.children).find(child => {
      const rect = child.getBoundingClientRect()
      return rect.height && rect.top <= y && y <= rect.bottom
    })
    if (!row) return saved.end
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), probe = document.createRange()
    let closest: Caret | undefined, distance = Infinity
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text)) continue
      for (let offset = 0; offset <= node.length; offset++) {
        if (/[\uDC00-\uDFFF]/.test(node.data.charAt(offset))) continue
        probe.setStart(node, offset)
        probe.collapse(true)
        const rect = probe.getBoundingClientRect()
        if (!rect.height) continue
        const d = Math.hypot(x - rect.left, Math.max(0, rect.top - y, y - rect.bottom))
        if (d < distance) { distance = d; closest = {node, offset} }
      }
    }
    return closest ? point(closest.node, closest.offset) : row.textContent ? saved.end : point(row, 0)
  }
  el.addEventListener('drop', ev => {
    ev.preventDefault()
    if (!ev.dataTransfer || !canEdit()) return
    const pos = dropPoint(ev)
    const move = ev.altKey ? undefined : dragging
    dragging = undefined
    el.focus({preventScroll: true})
    paste(ev.dataTransfer, pos, pos, 'insertFromDrop', move)
  })
  const track = () => {
    if (composition || reading) return
    const sel = readSelection()
    if (holding && (!sel || sel.start === sel.end)) return
    holding = false
    // A click below a link can leave WebKit's caret inside the name it shows,
    // where typing does nothing.
    const at = document.getSelection()?.anchorNode
    if (sel && sel.start === sel.end && !readOnly() && (at instanceof Element ? at : at?.parentElement)?.closest('[contenteditable=false]')) select(sel.start)
    if (sel) {
      saved = sel
      // Showing or hiding markers would move the text under a selection handle.
      if (!glass.freezeMarkers || sel.start === sel.end) markActive(sel.start, sel.end)
    }
    // Dictation keeps the original insertion range even if WebKit clears the selection.
    if (readOnly()) return
    const moved = (at: number) => !sel || sel.start !== at || sel.end !== at
    if (pending && moved(pending.at)) pending = null
  }
  // Browsers may create a fresh selection at zero *before* firing focus.
  // Ignore that range until we restore ours. A pointer's default action
  // places its own caret after focus and selectionchange tracks it normally.
  el.addEventListener('focus', () => {
    if (composition || holding || reading) return
    // A finger that is still down selects the word under it, once it has gone.
    // Before that there is only a caret, even if words were selected: iOS
    // stretches a selection to wherever the finger is, and typing would replace
    // all of that.
    const held = glass.firstTouch ? longPress(press => {
      if (!(press.target instanceof Node) || !el.contains(press.target)) return
      const at = dropPoint(press), word = press.target !== el
      return {at, y: press.clientY, lift() {
        if (document.activeElement !== el) return
        if (word) selectWord(at)
        else select(at)
      }}
    }) : undefined
    // iOS scrolls to the caret, above the keyboard. If that would take the held
    // word off the screen, the caret goes there at once.
    if (held) select(hides(held.y) ? held.at : saved.end)
    else select(saved.start, saved.end)
  })
  function hides(y: number) {
    const {top, bottom} = caretRect(saved.end), room = window.innerHeight / 2
    const moved = y - (top < 0 ? top : Math.max(0, bottom - room))
    return moved < 0 || moved > window.innerHeight
  }
  if (glass.firstTouch) el.addEventListener('dblclick', ev => {
    const at = readSelection()
    if (at && at.start === at.end && ev.target !== el && !(ev.target instanceof HTMLInputElement)) selectWord(at.end)
  })
  function selectWord(at: number) {
    const text = value(), from = text.lastIndexOf('\n', at - 1) + 1, to = text.indexOf('\n', at)
    const parts = new Intl.Segmenter(undefined, {granularity:'word'}).segment(text.slice(from, to < 0 ? undefined : to))
    const word = [...parts].find(part => part.isWordLike && from + part.index <= at && at <= from + part.index + part.segment.length)
    if (word) select(from + word.index, from + word.index + word.segment.length)
    else select(at)
  }
  el.addEventListener('blur', () => {
    if (reading) return
    if (!composition) saved = readSelection() ?? saved
    // When the whole window loses focus the caret stays in the page, and the
    // emoji panel or another tool can still type there.
    deferredSelection = document.activeElement !== el
    markActive(0, -1)
  })

  // Where the caret is drawn, even while the editor doesn't have focus.
  function caretRect(pos?: number) {
    const sel = document.getSelection()
    const at = pos === undefined && !deferredSelection && !reading && inside(sel) ? {node: sel.focusNode, offset: sel.focusOffset} : locate(pos ?? saved.end)
    const range = document.createRange()
    range.setStart(at.node, at.offset)
    const rects = range.getClientRects()
    return rects[rects.length - 1] ?? (lineOf(el, at.node) || el).getBoundingClientRect()
  }

  // Find asks for hundreds of ranges in the same text. Count its lines once.
  let counted: string[] | undefined, starts: number[] = []
  function rangeAt(start: number, end: number) {
    if (counted !== lines) {
      let at = 0
      starts = lines.map(text => (at += text.length + 1) - text.length - 1)
      counted = lines
    }
    let i = 0, after = starts.length
    while (after - i > 1) {
      const middle = i + after >> 1
      if ((starts[middle] ?? 0) <= start) i = middle
      else after = middle
    }
    const from = starts[i] ?? 0, range = document.createRange()
    const a = locate(start, i, from), b = end <= from + (lines[i]?.length ?? 0) ? locate(end, i, from) : locate(end)
    range.setStart(a.node, a.offset)
    range.setEnd(b.node, b.offset)
    return range
  }
  let clearMatch: (() => void) | undefined
  function highlight(start?: number, end?: number) {
    clearMatch?.()
    clearMatch = undefined
    if (disposed || start === undefined || end === undefined || end <= start) return
    clearMatch = paintMatch(rangeAt(start, end))
  }
  el.addEventListener('input', () => highlight(), true)
  const place = () => !reading && readSelection() || saved
  // Bold, italic and so on at the caret, including a style just chosen for the next word.
  function styles() {
    const {start} = place(), i = lineIndex(start)
    const found = pending?.at === start ? pending.styles : stylesAt(lineRuns(lines[i] ?? '', context[i]), start - lineStart(i))
    return found.map(kind)
  }
  const editor = Object.assign(el, {
    styles: [] as readonly string[],
    value: '', selectionStart: 0, selectionEnd: 0, selectionBeforeInput, placeholder: '', readOnly: false, disposed: false,
    reading: false, selected: saved, setSelectionRange: select, setReadOnly, undo, redo, caretRect, highlight, rangeAt,
    setChapters(siblings: readonly string[], refs: Definitions) {
      const {start, end} = place()
      chapters = siblings
      definitions = refs.size ? refs : undefined
      setText(value())
      select(start, end)
    },
    // A spelling the writer picked from the menu, like a correction WebKit makes.
    correct(start: number, end: number, text: string) {
      const original = value()
      if (disposed || !canEdit() || value() !== original) return
      replace(start, end, curled(start, end, text) ?? text, 'insertReplacementText')
    },
    // What was chosen from the list after an @ takes the place of what was typed.
    choose(start: number, end: number, text: string) {
      const original = value()
      if (disposed || !canEdit() || value() !== original) return
      const at = start + text.length
      apply({text:original.slice(0, start) + text + original.slice(end), start:at, end:at}, 'insertReplacementText', '', text, {start, end, internal:false})
    },
    // Where typing now would be ordinary words, not code or a link.
    plainAt(at: number) {
      const {text, block, runs, a} = rowAt(at), left = text.slice(0, a)
      return !script && !locked(block) && left.split('`').length % 2 === 1 && !/\]\([^)\s]*$/.test(left) && !block?.definition && !stylesAt(runs, a).some(d => /^[[`]/.test(kind(d))) &&
        !runs.some(({destination:url}) => url && url.from < a && a < url.end)
    },
    applyReplacement(text: string, caret: number, plan?: Pick<EditSelection, 'matches' | 'replacement'>) {
      // The before-edit clock check can open today's entry.
      const original = lines
      if (disposed || !canEdit() || lines !== original) return
      // One undo step, even for Replace all. The replacement wasn't typed.
      apply({text, start:caret, end:caret}, 'insertReplacementText', '', undefined,
        {...saved, internal:true, ...plan})
    },
    insertText(text: string) {
      if (!canEdit()) return
      let {start, end} = readSelection() || saved
      if (start === end) start = end = besideNote(start, text)?.at ?? start
      replace(start, end, curled(start, end, text) ?? text)
    },
    insertSpeech(phrase: string, start: number, end: number) {
      if (disposed) return start
      if (start === end) start = end = besideNote(start, phrase)?.at ?? start
      const styles = start === end ? undefined : replacedStyle(start, end)
      const style = start === end && pending?.at === start ? pending : styles && {at:start, styles}
      const edit = speechEdit(value(), start, end, phrase, definitions, style)
      if (!edit.words) return start
      apply({text:edit.text, start:edit.caret, end:edit.caret}, 'insertFromDictation', '', edit.insert, {start, end})
      if (style && edit.words.endsWith('\n')) pending = {at:saved.end, styles:style.styles}
      return saved.end
    },
    history: () => ({text: value(), past, future, spared}),
    // Undo continues when the writer comes back to a chapter.
    resume(history: History) {
      if (history.text !== value()) return
      past = history.past
      future = history.future
      spared = history.spared
    },
    // Changes that only add or remove a marker leave the words as they are.
    steadily(change: () => void) {
      steady = true
      try { change() } finally { steady = false }
    },
    dispose() {
      disposed = true
      highlight()
      document.removeEventListener('selectionchange', track)
      document.removeEventListener('mouseup', release, true)
    },
  })
  Object.defineProperties(editor, {
    definitions: {get: () => definitions},
    readOnly: {get: readOnly, set: setReadOnly},
    reading: {get: () => reading, set: setReading},
    value: {
      get: value,
      set(text: string) {
        lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
        build()
        committed = undefined
        past = []; future = []; lastKind = ''
        // Some system tools edit without announcing it first. The first
        // undo must still return to this text, never to a blank page.
        before = {text: value(), start: 0, end: 0}
        linesBefore = lines
        contextBefore = context
        pending = null
        pendingSelection = selectionBeforeInput = undefined
        saved = {start: 0, end: 0}
        deferredSelection = false
      },
    },
    selectionStart: {get: () => place().start},
    selectionEnd: {get: () => place().end},
    selected: {get: () => readSelection() || (reading ? {start:0, end:0} : saved)},
    disposed: {get: () => disposed},
    styles: {get: styles},
    composition: {get: () => composition},
    selectionBeforeInput: {get: () => selectionBeforeInput},
    placeholder: {get: () => el.dataset.placeholder || '', set: (text: string) => { el.dataset.placeholder = text }},
  })
  build()
  document.addEventListener('selectionchange', track)
  return editor
}

// Shared by Settings and the keyboard shortcut outside the writing surface.
// The iPhone and iPad page lists the Markdown but no keyboard shortcuts.
export function formattingHelp(ios: boolean) {
  const keys = (shortcut: string) => ios ? '' : `<kbd>${shortcut}</kbd>`
  return `
  <p class="hint">Select words to format them, or choose a style and start typing.</p>
  <dl class="formats">
    <dt>Italic</dt><dd><code>*word* or _word_</code>${keys('⌘ I')}</dd>
    <dt>Bold</dt><dd><code>**word** or __word__</code>${keys('⌘ B')}</dd>
    <dt>Bold italic</dt><dd><code>***word***</code>${keys('⌘ B then ⌘ I')}</dd>
    <dt>Highlight</dt><dd><code>==revise==</code>${keys('⌘ Shift H')}</dd>
    <dt>Strike</dt><dd><code>~~cut~~</code>${keys('⌘ Shift X')}</dd>
    <dt>Inline code</dt><dd><code>\`code\`</code></dd>
    <dt>Link</dt><dd><code>[text](https://example.org)</code>${keys('⌘ K')}</dd>
    <dt>Day or manuscript</dt><dd><span>Type <code>@</code> at the start of a word and choose from the list. Go on with <code>dec 31</code>, <code>next friday</code> or a title to find it.${ios ? '' : ' Press <kbd>Tab</kbd> to choose the first one.'}</span></dd>
    ${ios ? '<dt>Open a link</dt><dd>Tap it. If the keyboard is showing, the first tap places the cursor. Tap again to open it.</dd>'
      : '<dt>Open link</dt><dd><span>Click it, or press <kbd>Option Enter</kbd> with the cursor in it. To change its words, click beside it and use the arrow keys.</span></dd>'}
    <dt>Footnote</dt><dd><code>word[^1]\n[^1]: A note.</code></dd>
    <dt>Headings</dt><dd><code># Title</code> to <code>###### Title</code></dd>
    <dt>Quote</dt><dd><code>&gt; A quotation</code></dd>
    <dt>Lists</dt><dd><code>- item   * item   + item\n1. item   2) item</code></dd>
    <dt>Tasks</dt><dd><code>- [ ] Draft\n- [x] Revise</code></dd>
    <dt>New scene</dt><dd><code>---</code>, <code>***</code> or <code>⁂</code> on its own line, then Return</dd>
    <dt>Code block</dt><dd><code>\`\`\`\nCode here\n\`\`\`</code></dd>
    <dt>Table</dt><dd><code>| Who | Where |\n| --- | ----- |\n| Ada | Rome  |</code></dd>
  </dl>
  <p class="hint">Press ${ios ? 'Return' : 'Enter'} to continue a list or quote. Press it again on a blank line to finish. ${ios ? 'Tap' : 'Click'} a checkbox to mark a task done.</p>
  <p class="hint">A full date after an @, such as @December 31, 2026, is a link even if you skip the list. Exports keep the words without these links.</p>${ios ? '' : `
  <h3>Keyboard shortcuts</h3>
  <dl class="formats">
    <dt>Open another day or chapter</dt><dd><kbd>⌘ P</kbd></dd>
    <dt>Outline</dt><dd><kbd>⌘ O</kbd></dd>
    <dt>Previous / next scene</dt><dd><kbd>⌘ [ / ]</kbd></dd>
    <dt>Previous / next chapter or act</dt><dd><kbd>⌘ Shift [ / ]</kbd></dd>
    <dt>New chapter or act</dt><dd><kbd>⌘ Enter</kbd></dd>
    <dt>Find</dt><dd><kbd>⌘ F</kbd></dd>
    <dt>Search manuscript or journal</dt><dd><kbd>⌘ Shift F</kbd></dd>
    <dt>Replace</dt><dd><kbd>⌘ Option F</kbd></dd>
    <dt>Undo</dt><dd><kbd>⌘ Z</kbd></dd>
    <dt>Redo</dt><dd><kbd>⌘ Shift Z</kbd></dd>
    <dt>Cut, copy, paste</dt><dd><kbd>⌘ X, ⌘ C, ⌘ V</kbd></dd>
    <dt>Save</dt><dd><kbd>⌘ S</kbd></dd>
    <dt>Focus mode</dt><dd><kbd>F11 or ⌘ Shift Enter</kbd></dd>
    <dt>Exit focus mode</dt><dd><kbd>Esc</kbd></dd>
    <dt>Insert a tab</dt><dd><kbd>Tab</kbd></dd>
    <dt>Leave editor</dt><dd><kbd>Shift Tab</kbd></dd>
    <dt>Go to the tools</dt><dd><kbd>Esc</kbd>, then <kbd>Tab</kbd></dd>
    <dt>How to format text</dt><dd><kbd>?</kbd> outside the editor</dd>
  </dl>`}`
}
