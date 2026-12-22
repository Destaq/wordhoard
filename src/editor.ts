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
import { shortcutModifier } from './shortcuts.ts'
import { attributed, copiedSource, normalizeTyping, transform, uniform, validIds, validOrigins, validSources } from './origins.ts'
import { isRecord, type EditSelection, type TextRanges } from './types.ts'
import { beginCut, takeCut, undoCut, redoCut } from './clipboard.ts'
import { inlineTokens, decodeProse, htmlParts, isSceneBreak, itemMarker, listMarkers, literalMarker,
  markdown as renderMarkdown, orderedMarker, safeLink } from './markdown.ts'
import { blocks, cells, sameBlock, splitPoint, type Block } from './blocks.ts'
import { appendDefinitions, bookDefinitions, combineChapters, manuscriptChapters, neededDefinitions, references,
  pasteReferences, splitDefinitions, type Definitions } from './references.ts'
import { parsedProse, plainText } from './prose.ts'
import type { Token } from './vendor/marked.esm.ts'
export { plainText }

export interface Editor extends HTMLDivElement {
  value: string
  readonly definitions?: Definitions
  readOnly: boolean
  placeholder: string
  readonly selectionStart: number
  readonly selectionEnd: number
  readonly disposed: boolean
  readonly composition?: Promise<void>
  readonly selectionBeforeInput: EditSelection | undefined
  setChapters(chapters: readonly string[], definitions: Definitions): void
  setSelectionRange(start: number, end?: number): void
  highlight(start?: number, end?: number): void
  applyReplacement(text: string, caret: number, plan?: Pick<EditSelection, 'matches' | 'replacement'>): void
  insertText(text: string): void
  insertSpeech(phrase: string, start: number, end: number): number
  setReadOnly(locked: boolean): void
  undo(): void
  redo(): void
  caretRect(pos?: number): DOMRect
  dispose(): void
  history(): History
  resume(history: History): void
}
export interface History { text: string, past: Snapshot[], future: Snapshot[] }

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
interface Snapshot extends Pick<TextRanges, 'origins' | 'sources' | 'ids'> { start: number, end: number, text: string, replacement?: boolean, cut?: string }
interface Pending { at: number, styles: Delimiter[], tail?: string }

const BLOCKS = new Set('DIV,P,LI,H1,H2,H3,H4,H5,H6,BLOCKQUOTE,PRE,UL,OL,TABLE,TR'.split(','))
const escapes: Record<string, string> = {'&':'&amp;','<':'&lt;','>':'&gt;'}
const escapeText = (s: string) => s.replace(/[&<>]/g, c => escapes[c] ?? c)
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
  destination?: {start: number, end: number, href: string}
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
          const destination = {start:end - d.length + 1, end, href:decodeProse(token.href)}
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
  if (wordConnector.test(right.charAt(0)) && !right.startsWith("'")) return ''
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

function htmlRuns(runs: Run[]) {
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
        html += '<span class="mk url">' + escapeText(d.slice(1)) + '</span>'
    }
    for (const d of styles.slice(n)) {
      const href = kind(d) === '[' && destination?.href
      const link = href && safeLink(href) ? ` data-url="${attribute(href)}" class="link"` : ''
      const end = typeof d === 'string' ? '' : ` data-close="${d.close}"`
      const ref = shortcut && kind(d) === '[' ? ' data-shortcut' : ''
      html += `<${tag(d)} data-d="${open(d)}"${end}${link}${ref}>`
    }
    if (token === 'html') html += marker(text)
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

const speechWords = (phrase: string) => phrase.replace(/\r\n?/g, '\n').replace(/^[ \t]+|[ \t]+$/g, '')

// Recognition supplies a phrase without the spaces at either join. Infer
// them from visible runs, never from their hidden Markdown delimiters.
export function speechEdit(text: string, start: number, end: number, phrase: string, definitions?: Definitions, style?: Pending) {
  const words = speechWords(phrase)
  if (!words) return {text, caret:start, words, insert:''}
  const {first, last, a, b} = section(text, start, end, definitions)
  const left = visible(clip(first, 0, a)), right = visible(clip(last, b, Infinity))
  const inWord = (a: string, b: string) => /[\p{L}\p{M}\p{N}]$/u.test(a) && /^[\p{L}\p{N}]/u.test(b)
  const attachedLeft = wordConnector.test(left.slice(-1)) && inWord(left.slice(0, -1), visible(clip(first, a, Infinity)))
  const attachedRight = wordConnector.test(right.charAt(0)) && inWord(visible(clip(last, 0, b)), right.slice(1))
  const before = attachedLeft ? '' : spaceBetween(left, words)
  const after = attachedRight ? '' : spaceBetween(words, right)
  const tail = style?.tail ?? '', insert = before + words + after
  const edit = editMarkdown(text, start - tail.length, end, tail + insert, style?.styles,
    definitions, {phrase:true, separator:after.length})
  return {...edit, words, insert}
}

// A typed or dictated phrase continues the current style on each nonempty
// line. Leave its caret before any space added for the following word.
interface EditOptions { phrase?: boolean, separator?: number, exact?: boolean }
export function editMarkdown(text: string, start: number, end: number, insert: string, typing?: Delimiter[],
  definitions?: Definitions, {phrase = false, separator = 0, exact = false}: EditOptions = {}) {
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
  const lo = edge(first, a, 'left')
  // A selection ending just before indentation can still cut off the
  // opener on the preceding line. Include the continued span in the edit.
  const continuation = first !== last ? last.find(fromPreviousLine)?.span : undefined
  const hi = Math.max(edge(last, b, 'right'), continuation?.to ?? b)
  const before = clip(first, lo, a, balance ? 'both' : undefined)
  const after = clip(last, b, hi, balance ? 'both' : undefined)
  const left = stylesAt(first, a), right = stylesAt(last, b)
  const styles = typing ?? (left === right ? left : left.slice(0, shared(left, right)))
  const inherited = balance ? styles.map(symbol) : styles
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
    if (typing) {
      for (const mark of ['*', '**']) {
        if (typing.includes(mark)) runs = flank(runs, mark, text.slice(from, from + lo), text.slice(end + hi - b, to))
      }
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
  if (typing && !breaks) {
    const expected = visible(clip(first, 0, a)) + visible(lineRuns(insert)) + visible(clip(last, b, Infinity))
    if (visible(section(result, from, from, definitions).first) !== expected)
      return editMarkdown(text, start, end, insert, undefined, definitions, {phrase, separator})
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
const wordAfter = /^\**[^\s\p{P}\p{S}]/u
function flank(runs: Run[], mark: string, before = '', after = '') {
  const result: Run[] = []
  const marked = (r?: Run) => r?.styles.some(d => kind(d) === mark)
  for (const [i, run] of runs.entries()) {
    if (!marked(run)) { result.push(run); continue }
    const prev = runs[i - 1], next = runs[i + 1]
    let text = run.text
    const plain = run.styles.filter(d => kind(d) !== mark)
    if (!marked(prev) && /[^\s\p{P}\p{S}]\**$/u.test(prev?.text ?? before)) {
      const lead = /^[\p{P}\p{S}]+/u.exec(text)?.[0] ?? ''
      if (lead) result.push(literal(lead, 0, plain))
      text = text.slice(lead.length)
    }
    const trail = !marked(next) && wordAfter.test(next?.text ?? after)
      ? /[\p{P}\p{S}]+$/u.exec(text)?.[0] ?? '' : ''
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

export function renderLine(line: string, state?: Block | Block['kind']) {
  const block = typeof state === 'string' ? {prefix:'', kind:state} : state ?? blocks([line])[0] ?? {prefix:''}
  const {kind, prefix, suffix, task, heading, quote, note} = block
  const code = kind === 'code' || kind === 'fence'
  if (!line) return {kind:code ? 'ln ' + kind : block.script ? 'ln ' + block.script : 'ln', html:'<br>'}
  if (!code && isSceneBreak(line)) return {kind:'ln break', html:escapeText(line)}
  if (block.definition) return {kind:'ln', html:marker(line)}
  if (code || kind === 'literal') return {kind:code ? 'ln ' + kind : 'ln', html:escapeText(line)}
  if (kind === 'html') return {kind:'ln', html:htmlParts(line, proseHtml, marker)}
  const parts = block.cells ?? (!state && /^\s*\|.*\|/.test(line) ? cells(line) : segments(line, block))
  const body = parts.map(({text, tokens}) => htmlRuns(inline(text, 0, tokens))).join('<span class="pipe">|</span>') + marker(suffix ?? '')
  let cls = 'ln'
  if (block.script) cls += ' ' + block.script
  if (quote) cls += ' quote'
  if (heading) cls += ' h' + heading
  if (note) cls += ' note'
  if (kind === 'table') cls += ' table'
  if (task !== undefined) {
    const source = prefix.trimEnd()
    const label = attribute(plainText(line.slice(prefix.length))) || 'Task'
    const box = `<input type="checkbox" contenteditable="false" aria-label="${label}" data-source="${attribute(source)}"${task ? ' checked' : ''}>`
    return {kind:cls + ' task' + (task ? ' done' : ''), html:box + prefix.slice(source.length) + body}
  }
  const head = block.item ? '<span class="bullet">' + escapeText(prefix) + '</span>' : marker(prefix)
  return {kind:cls + (block.item ? ' item' : ''), html:head + body}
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
const index = (parent: Node, node: ChildNode): number => Array.prototype.indexOf.call(parent.childNodes, node)
const hasBody = (d: string, text: string) => d === '[' || (d.startsWith('`') ? text.length > 0 : !!text.trim())

// Markdown for the inline content of `node`, and where a DOM position
// (target) falls in it. Spaces at the edges of italic or bold text go outside
// the delimiters, since `*word *` is not valid Markdown; `outer` reports a
// target that landed in such a space.
function markdown(node: Element, target?: Caret, flag = {outer: false}): {text: string, at: number, outer: boolean} {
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
      const inner = markdown(n, target, flag), d = n.dataset.d ??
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
function openLink(ev: MouseEvent, target: Element) {
  if (!shortcutModifier(ev)) return
  const url = target.closest<HTMLElement>('.link')?.dataset.url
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
    const div = document.createElement('div'), {kind, html} = renderLine(line, context[i])
    div.dir = 'auto'
    div.className = kind
    div.innerHTML = html
    el.append(div)
  }
  for (const box of el.querySelectorAll('input')) box.tabIndex = -1
  el.addEventListener('click', ev => { if (ev.target instanceof Element) openLink(ev, ev.target) })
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
function clipboardMarkdown(text: string, html: string): {markdown:string, list?:boolean} {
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
  const readOnly = () => el.contentEditable === 'false'
  function setReadOnly(locked: boolean) {
    el.contentEditable = locked ? 'false' : mode
    el.setAttribute('aria-readonly', String(locked))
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
  let own = false, disposed = false
  let past: Snapshot[] = [], future: Snapshot[] = [], lastKind = '', lastTime = 0, lastCaret = -1
  let before: Snapshot = {text: '', start: 0, end: 0}
  let pendingSelection: EditSelection | undefined, selectionBeforeInput: EditSelection | undefined
  let pending: Pending | null = null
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
    const {kind, html} = renderLine(text, context[i])
    if (painted.get(div)?.kind !== kind) {
      div.className = kind + (div.classList.contains('on') ? ' on' : '')
    }
    const changed = div.innerHTML !== html
    if (changed) div.innerHTML = html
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
  // DOM position of a text offset. Inside italic text the caret goes inside
  // the <em>; at its edges, on the side the offset is on.
  function locate(pos: number): Caret {
    const i = lineIndex(pos)
    pos -= lineStart(i)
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
        lines[i] = markdown(here).text
        touched.add(i)
      } else lines = Array.from(el.children, (div, i) => {
        const prev = painted.get(div)
        if (div !== here && prev && div.textContent === prev.shown) return prev.text
        const text = markdown(div).text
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
    for (let i = old.length - tail - 1; i >= head; i--) {
      const div = el.children[i]
      if (div) { active.delete(div); div.remove() }
    }
    el.insertBefore(lineFragment(head, lines.length - tail), el.children[head] || null)
    setEmpty()
  }

  function snapshot(selection = readSelection() || saved) {
    committed = undefined
    before = {text: value(), ...selection}
  }
  // Consecutive keystrokes without a pause or caret move form one undo
  // step. Start a fresh step when an open chapter crosses midnight.
  function remember(kind: string) {
    const now = Date.now()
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
    lastCaret = saved.end
    // A drop or dictation can target a different range from the caret.
    // Count only the original selection, excluding rewrapped delimiters.
    announce(type, data, selection)
  }
  function replace(start: number, end: number, text: string, type = 'insertText', internal = false, cut?: string) {
    const result = editMarkdown(value(), start, end, text, undefined, definitions, {phrase:typed.test(type)})
    apply({text: result.text, start: result.caret, end: result.caret}, type, type === 'insertText' ? 'type' : '',
      text, {start, end, internal}, cut)
  }
  function typeStyled(start: number, data: string, type: string, internal: boolean) {
    if (!pending) return
    const {styles, tail = ''} = pending, text = tail + data
    const result = editMarkdown(composition ? before.text : value(), start - tail.length, start, text, styles, definitions, {phrase:true})
    apply({text:result.text, start:result.caret, end:result.caret}, type, type === 'insertText' ? 'type' : '', data, {start, end:start, internal})
    const {first, a, rows} = section(value(), saved.end, saved.end, definitions)
    const actual = stylesAt(first, a)
    if (/\s$/.test(data) || styles.length !== actual.length || styles.some(d => !actual.includes(d))) {
      // Before another word, *Wait*! becomes *Wait!* once a space
      // follows. Only carry characters from this typing run.
      const trailing = /[ \t]*[\p{P}\p{S}]*$/u.exec(text)?.[0] ?? ''
      const carry = !syntax.test(trailing) && value().endsWith(trailing, saved.end) &&
        (/\s$/.test(trailing) || wordAfter.test(rows[0]?.slice(a) ?? ''))
      pending = {at:saved.end, styles, tail:carry ? trailing : ''}
    }
  }
  function restore(state: Snapshot, inputType: 'historyUndo' | 'historyRedo') {
    snapshot()
    before.replacement = state.replacement
    if (state.cut) {
      if (inputType === 'historyRedo') {
        redoCut(state.cut)
        before.cut = state.cut
      } else if (undoCut(state.cut)) before.cut = state.cut
    }
    if (inputType === 'historyUndo') future.push(before)
    else past.push(before)
    pending = null
    setText(state.text)
    select(state.start, state.end)
    // Undo/redo of Find is the same structural edit in the opposite direction.
    announce(inputType, undefined, {start:before.start, end:before.end, restore:state, internal:state.replacement})
    lastKind = ''
  }
  function undo() {
    if (!canEdit()) return
    const state = past.pop()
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
    const current = pending?.at === start ? pending.styles : stylesAt(first, a)
    if (locked(context[0]) || !current.every(editable)) return
    const other = current.filter(d => kind(d) !== mark)
    pending = {at: start, styles: current.length === other.length ? [...current, mark] : other}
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
    const {start, end} = readSelection() || saved
    const all = value(), from = start ? all.lastIndexOf('\n', start - 1) + 1 : 0
    const current = all.slice(from, start)
    const i = lineIndex(start), block = context[i]
    const quote = block?.quote ? /^(?: {0,3}>[ \t]?)+/.exec(current)?.[0] ?? '' : ''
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
    if (ev.inputType === 'historyUndo') { ev.preventDefault(); return undo() }
    if (ev.inputType === 'historyRedo') { ev.preventDefault(); return redo() }
    if (composition || ev.isComposing) return
    const prior = lines
    if (!canEdit()) return ev.preventDefault()
    const data = (ev.data || ev.dataTransfer?.getData('text/plain'))?.replace(/\r\n?/g, '\n')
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
      return replace(saved.start, saved.end, data, ev.inputType, internal)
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
      : undefined
    const sel = replacing && target || readSelection() || saved
    const text = typed.test(ev.inputType) ? data : ''
    if (ev.cancelable && (deleting || text)) {
      const {start, end} = sel
      // A native keystroke at either edge of emphasis can invalidate its
      // delimiter. Use the same flanking rules as the first styled letter.
      const typing = start === end && ev.inputType === 'insertText' && !!data
      if (typing && pending?.at !== start && /[\p{P}\p{S}]/u.test(data) &&
          (value()[start] === '*' || value()[start - 1] === '*')) {
        const i = lineIndex(start)
        const styles = stylesAt(lineRuns(lines[i] ?? '', context[i]), start - lineStart(i))
        if (styles.includes('*') || styles.includes('**')) pending = {at:start, styles}
      }
      if (text && start === end && pending?.at === start) {
        ev.preventDefault()
        return typeStyled(start, text, ev.inputType, internal)
      }
      pending = null
      // Browser target ranges already account for graphemes, word deletes
      // and hidden delimiters. Take over selections and structural deletes.
      if (start !== end || replacing || text?.includes('\n')) {
        ev.preventDefault()
        return replace(start, end, text ?? '', ev.inputType, internal)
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
          return apply({text: all.slice(0, start) + data + all.slice(start), start: at, end: at}, ev.inputType, 'type', data, {start, end, internal})
        }
      }
      if (deleting) {
        const all = value(), backward = ev.inputType.endsWith('Backward')
        const at = backward ? start - 1 : start
        const a = target?.start ?? at, b = target?.end ?? at + 1
        if (all[at] === '\n') {
          ev.preventDefault()
          return replace(at, at + 1, '', ev.inputType)
        }
        // Even without target ranges, deleting the final character of a
        // fragment must take its matching delimiter on another line too.
        const fragment = parent?.closest('[data-close]')
        const finalLetter = fragment && node instanceof Text && fragment.textContent.trim().length === 1 &&
          node.data[(cursor?.focusOffset ?? 0) - (backward ? 1 : 0)] === all[at] && /\S/.test(all[at] ?? '')
        if (finalLetter || target && a < b && (fragment || shortcut || a < start - 1 || b > start + 1 || syntax.test(all.slice(Math.max(0, a - 2), b + 2)))) {
          ev.preventDefault()
          return replace(a, b, '', ev.inputType)
        }
      }
    }
    snapshot(sel)
    pendingSelection = {...(target ?? sel), internal}
  })
  // Capture, so the text is current before the page's own input listeners run.
  el.addEventListener('input', ev => {
    selectionBeforeInput = pendingSelection ? {...pendingSelection, capture:before} : saved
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
    pending = null
    if (outer && saved.start === saved.end) {
      const {first, a} = section(value(), saved.end, saved.end, definitions)
      const run = first.findLast(r => r.from < a && r.styles.length)
      if (run) pending = {at: saved.end, styles: run.styles, tail: /[ \t]+$/.exec(value().slice(0, saved.end))?.[0]}
    }
  }, true)
  el.addEventListener('compositionstart', () => {
    if (!canEdit()) return
    snapshot()
    composition = new Promise(resolve => { finishComposition = resolve })
  })
  el.addEventListener('compositionend', ev => {
    if (!composition) return
    try {
      sync()
      if (!ev.data && value() === before.text) return
      const {start, end, text} = before
      // Reuse the ordinary style writer only for a confirmed insertion
      // at the pending caret. An IME can also replace earlier text.
      if (ev.data && pending?.at === start && start === end &&
          value() === text.slice(0, start) + ev.data + text.slice(end)) {
        typeStyled(start, ev.data, 'insertCompositionText', false)
      } else {
        pending = null
        remember('')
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
  el.addEventListener('keydown', ev => {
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
    openLink(ev, ev.target)
  })
  function copy(data: DataTransfer, action: 'cut' | 'copy' | 'drag' = 'copy') {
    const {start, end} = readSelection() || saved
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
    if (range && allowed) replace(range.start, range.end, '', 'deleteByCut', false, range.cut)
  })
  type DragSource = Pick<Snapshot, 'text' | 'start' | 'end'>
  function paste(data: DataTransfer, start: number, end: number, type: 'insertFromPaste' | 'insertFromDrop', move?: DragSource) {
    const source = readClipboard(data, el.dataset.project, !!move)
    let current = value()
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
      const plain = data.getData('text/plain')
      const {markdown, list} = clipboardMarkdown(plain, type === 'insertFromPaste' ? data.getData('text/html') : '')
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
  function dropPoint({clientX:x, clientY:y, target}: DragEvent) {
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
    if (composition) return
    const sel = readSelection()
    if (sel) { saved = sel; markActive(sel.start, sel.end) }
    // Dictation keeps the original insertion range even if WebKit clears the selection.
    if (readOnly()) return
    const moved = (at: number) => !sel || sel.start !== at || sel.end !== at
    if (pending && moved(pending.at)) pending = null
  }
  // Browsers may create a fresh selection at zero *before* firing focus.
  // Ignore that range until we restore ours. A pointer's default action
  // places its own caret after focus and selectionchange tracks it normally.
  el.addEventListener('focus', () => {
    if (!composition) select(saved.start, saved.end)
  })
  el.addEventListener('blur', () => {
    if (!composition) saved = readSelection() ?? saved
    // When the whole window loses focus the caret stays in the page, and the
    // emoji panel or another tool can still type there.
    deferredSelection = document.activeElement !== el
    markActive(0, -1)
  })

  // Where the caret is drawn, even while the editor doesn't have focus.
  function caretRect(pos?: number) {
    const sel = document.getSelection()
    const at = pos === undefined && !deferredSelection && inside(sel) ? {node: sel.focusNode, offset: sel.focusOffset} : locate(pos ?? saved.end)
    const range = document.createRange()
    range.setStart(at.node, at.offset)
    const rects = range.getClientRects()
    return rects[rects.length - 1] ?? (lineOf(el, at.node) || el).getBoundingClientRect()
  }

  let clearMatch: (() => void) | undefined
  function highlight(start?: number, end?: number) {
    clearMatch?.()
    clearMatch = undefined
    if (disposed || start === undefined || end === undefined || end <= start) return
    const range = document.createRange(), a = locate(start), b = locate(end)
    range.setStart(a.node, a.offset)
    range.setEnd(b.node, b.offset)
    clearMatch = paintMatch(range)
  }
  el.addEventListener('input', () => highlight(), true)
  const editor = Object.assign(el, {
    value: '', selectionStart: 0, selectionEnd: 0, selectionBeforeInput, placeholder: '', readOnly: false, disposed: false,
    setSelectionRange: select, setReadOnly, undo, redo, caretRect, highlight,
    setChapters(siblings: readonly string[], refs: Definitions) {
      const {start, end} = readSelection() ?? saved
      chapters = siblings
      definitions = refs.size ? refs : undefined
      setText(value())
      select(start, end)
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
      const {start, end} = readSelection() || saved
      replace(start, end, text)
    },
    insertSpeech(phrase: string, start: number, end: number) {
      if (disposed) return start
      const style = start === end && pending?.at === start ? pending : undefined
      const edit = speechEdit(value(), start, end, phrase, definitions, style)
      if (!edit.words) return start
      apply({text:edit.text, start:edit.caret, end:edit.caret}, 'insertFromDictation', '', edit.insert, {start, end})
      if (style && edit.words.endsWith('\n')) pending = {at:edit.caret, styles:style.styles}
      return edit.caret
    },
    history: () => ({text: value(), past, future}),
    // Undo continues when the writer comes back to a chapter.
    resume(history: History) {
      if (history.text !== value()) return
      past = history.past
      future = history.future
    },
    dispose() {
      disposed = true
      highlight()
      document.removeEventListener('selectionchange', track)
    },
  })
  Object.defineProperties(editor, {
    definitions: {get: () => definitions},
    readOnly: {get: readOnly, set: setReadOnly},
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
        pending = null
        pendingSelection = selectionBeforeInput = undefined
        saved = {start: 0, end: 0}
        deferredSelection = false
      },
    },
    selectionStart: {get: () => (readSelection() || saved).start},
    selectionEnd: {get: () => (readSelection() || saved).end},
    disposed: {get: () => disposed},
    composition: {get: () => composition},
    selectionBeforeInput: {get: () => selectionBeforeInput},
    placeholder: {get: () => el.dataset.placeholder || '', set: (text: string) => { el.dataset.placeholder = text }},
  })
  build()
  document.addEventListener('selectionchange', track)
  return editor
}

// Shared by Settings and the keyboard shortcut outside the writing surface.
export const formattingHelp = `
  <p class="hint">Select words to format them, or choose a style and start typing. On Windows and Linux, use Ctrl for ⌘.</p>
  <dl class="formats">
    <dt>Italic</dt><dd><code>*word* or _word_</code><kbd>⌘ I</kbd></dd>
    <dt>Bold</dt><dd><code>**word** or __word__</code><kbd>⌘ B</kbd></dd>
    <dt>Bold italic</dt><dd><code>***word***</code><kbd>⌘ B then ⌘ I</kbd></dd>
    <dt>Highlight</dt><dd><code>==revise==</code><kbd>⌘ Shift H</kbd></dd>
    <dt>Strike</dt><dd><code>~~cut~~</code><kbd>⌘ Shift X</kbd></dd>
    <dt>Inline code</dt><dd><code>\`code\`</code></dd>
    <dt>Link</dt><dd><code>[text](https://example.org)</code><kbd>⌘ K</kbd></dd>
    <dt>Open link</dt><dd><kbd>⌘ click</kbd></dd>
    <dt>Footnote</dt><dd><code>word[^1]\n[^1]: A note.</code></dd>
    <dt>Headings</dt><dd><code># Title</code> to <code>###### Title</code></dd>
    <dt>Quote</dt><dd><code>&gt; A quotation</code></dd>
    <dt>Lists</dt><dd><code>- item   * item   + item\n1. item   2) item</code></dd>
    <dt>Tasks</dt><dd><code>- [ ] Draft\n- [x] Revise</code></dd>
    <dt>New scene</dt><dd><code>---</code>, <code>***</code> or <code>⁂</code> on its own line, then Return</dd>
    <dt>Code block</dt><dd><code>\`\`\`\nCode here\n\`\`\`</code></dd>
    <dt>Table</dt><dd><code>| Who | Where |\n| --- | ----- |\n| Ada | Rome  |</code></dd>
  </dl>
  <p class="hint">Press Enter to continue a list or quote. Press it again on a blank line to finish. Click a checkbox to mark a task done.</p>
  <h3>Keyboard shortcuts</h3>
  <dl class="formats">
    <dt>Jump to a document</dt><dd><kbd>⌘ P</kbd></dd>
    <dt>Outline</dt><dd><kbd>⌘ O</kbd></dd>
    <dt>Previous / next scene</dt><dd><kbd>⌘ [ / ]</kbd></dd>
    <dt>Previous / next chapter or act</dt><dd><kbd>⌘ Shift [ / ]</kbd></dd>
    <dt>New chapter or act</dt><dd><kbd>⌘ Enter</kbd></dd>
    <dt>Find</dt><dd><kbd>⌘ F</kbd></dd>
    <dt>Replace</dt><dd><kbd>⌘ Shift F</kbd></dd>
    <dt>Undo</dt><dd><kbd>⌘ Z</kbd></dd>
    <dt>Redo</dt><dd><kbd>⌘ Shift Z</kbd> or Ctrl Y on Windows and Linux</dd>
    <dt>Cut, copy, paste</dt><dd><kbd>⌘ X, ⌘ C, ⌘ V</kbd></dd>
    <dt>Save</dt><dd><kbd>⌘ S</kbd></dd>
    <dt>Focus mode</dt><dd><kbd>F11 or ⌘ Shift Enter</kbd></dd>
    <dt>Exit focus mode</dt><dd><kbd>Esc</kbd></dd>
    <dt>Insert a tab</dt><dd><kbd>Tab</kbd></dd>
    <dt>Leave editor</dt><dd><kbd>Shift Tab</kbd></dd>
    <dt>Formatting</dt><dd><kbd>?</kbd> outside the editor</dd>
  </dl>`
