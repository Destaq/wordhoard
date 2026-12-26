import { decodeProse, htmlParts, lexMarkdown } from './markdown.ts'
import { bodyText } from './prose.ts'
import type { Definitions } from './references.ts'
import type { Token, Tokens } from './vendor/marked.esm.ts'

interface Span { from: number, to: number, start: number, end: number }

// Map the counter's visible prose back to the editor's UTF-16 offsets.
// Most of a document consists of long verbatim runs. Keep just those runs
// and the occasional entity, never two offset tables per character.
export function searchText(source: string, definitions?: Definitions) {
  source = source.replace(/\r\n?/g, '\n')
  const text = bodyText(source, definitions)
  const cellBreaks: number[] = []
  if (text === source) return {
    text, cellBreaks, ordered: true, sourceRange: (start: number, end: number) => ({start, end}), visibleOffset: (at: number) => at,
  }
  const spans: Span[] = []
  let position = 0, ordered = true
  function add(value: string, start: number, end = start + value.length) {
    if (!value) return
    const from = text.indexOf(value, position)
    if (from < 0) return
    position = from + value.length
    ordered &&= start >= (spans.at(-1)?.end ?? 0)
    spans.push({from, to:position, start, end})
  }
  function decoded(raw: string, start: number, cell = false) {
    let i = 0
    if (raw.includes('&') || cell) for (const m of raw.matchAll(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|\\\|/gi)) {
      if (!cell && m[0] === '\\|') continue
      add(raw.slice(i, m.index), start + i)
      i = m.index + m[0].length
      add(m[0] === '\\|' ? '|' : decodeProse(m[0]), start + m.index, start + i)
    }
    add(raw.slice(i), start + i)
  }
  // Marked removes container prefixes and can turn a single tab into several
  // spaces. Anchor the body on its own physical line. Keep expanded spaces
  // separate so they never shift the letters or match a later paragraph.
  function locate(line: string, cursor: number) {
    if (source.startsWith(line, cursor)) return {start:cursor, end:cursor + line.length, skip:0}
    const newline = source.indexOf('\n', cursor)
    const row = source.slice(cursor, newline < 0 ? undefined : newline)
    const body = line.replace(/^[ \t]+/, '')
    const found = row.indexOf(body)
    if (found < 0) return {start:cursor, end:cursor + Math.min(row.length, line.length), skip:0}
    const start = cursor + found
    const skip = line.length - body.length
    if (skip && start - skip >= cursor && source.startsWith(line, start - skip))
      return {start:start - skip, end:start + body.length, skip:0}
    return {start, end:start + body.length, skip}
  }
  function addIndent(indent: string, start: number) {
    let at = start
    while (at && (source[at - 1] === ' ' || source[at - 1] === '\t')) at--
    add(indent, at, start)
  }
  // Skip each entire enclosing token (including any hidden destination)
  // before visiting its neighbour.
  function visit(tokens: Token[], cursor: number, cell = false): number {
    for (const token of tokens) {
      const {type} = token
      if (type === 'br') {
        // Marked can insert an extra break after an indented lazy quote
        // continuation. A break may consume spaces, never the next line.
        const newline = source.indexOf('\n', cursor)
        if (newline >= 0 && /^[ \t]*\\?$/.test(source.slice(cursor, newline))) {
          add('\n', newline)
          cursor = newline + 1
        } else add('\n', cursor, cursor)
        continue
      }
      // Table tokens have already lost the escape before each literal pipe.
      const raw = cell ? token.raw.replaceAll('|', '\\|') : token.raw
      // In a lazy quote continuation neither adjacent block necessarily
      // owns the newline between them.
      if (source[cursor] === '\n' && raw && raw[0] !== '\n') cursor++
      const lines = raw.split('\n')
      const {start, end, skip} = locate(lines[0] ?? '', cursor)
      cursor = end
      for (const line of lines.slice(1)) cursor = locate(line, source.indexOf('\n', cursor) + 1 || source.length).end
      if (type === 'definition' || type === 'def' || type === 'footnote' || type === 'checkbox') continue
      if (type === 'list') visit(token.items, start)
      else if (type === 'list_item') {
        // In "1. 1" the visible number follows the marker.
        const marker = /^\s*(?:[-*+]|\d+[.)])[ \t]+/.exec(raw)?.[0] ?? ''
        visit(token.tokens ?? [], start + marker.length - skip)
      } else if (type === 'table') {
        let row = start
        const rows: Tokens.TableCell[][] = [token.header, [], ...token.rows]
        for (const columns of rows) {
          let at = row
          for (const [i, column] of columns.entries()) {
            // The prose renderer inserts one space between cells. Even
            // an empty cell has a boundary, but no token of its own.
            if (i) {
              const space = text.indexOf(' ', position)
              if (space >= 0) { cellBreaks.push(space); position = space + 1 }
            }
            at = visit(column.tokens, at, true)
          }
          row = source.indexOf('\n', row) + 1
        }
      } else if ('tokens' in token && token.tokens) visit(token.tokens, start, cell)
      else if (type === 'text') {
        if (skip) addIndent(raw.slice(0, skip), start)
        decoded(raw.slice(skip), start, cell)
      } else if (type === 'html') {
        let at = start, row = 0
        if (skip) addIndent(raw.slice(0, skip), start)
        // Each row of a quote or list has a prefix that isn't in the token.
        function pass(part: string, shown: boolean) {
          for (let [i, piece] of part.split('\n').entries()) {
            if (i) {
              const newline = source.indexOf('\n', at), found = locate(lines[++row] ?? '', newline + 1 || source.length)
              if (shown) add('\n', newline)
              if (shown && found.skip) addIndent(piece.slice(0, found.skip), found.start)
              piece = piece.slice(found.skip)
              at = found.start
            }
            if (shown) decoded(piece, at)
            at += piece.length
          }
          return ''
        }
        htmlParts(raw.slice(skip), s => pass(s, true), tag => pass(tag, false))
      } else if (type === 'code' || type === 'codespan' || type === 'escape' || type === 'literal') {
        // CommonMark flattens newlines inside inline code. A quoted line
        // still has its quote prefix in the source, so map rows separately.
        const content = type === 'codespan' && lines.length > 1
          ? raw.replace(/^`+|`+$/g, '').trim() : token.text
        // The second backslash of two is the one that shows.
        let at = type === 'code' && token.codeBlockStyle !== 'indented' ? source.indexOf('\n', start) + 1
          : type === 'escape' ? start + 1 : start
        for (const line of content.split('\n')) {
          const found = locate(line, at)
          if (found.start >= cursor) break
          if (found.skip) addIndent(line.slice(0, found.skip), found.start)
          add(line.slice(found.skip), found.start)
          at = source.indexOf('\n', found.start) + 1
        }
      }
    }
    return cursor
  }
  visit(lexMarkdown(source, definitions), 0)

  function offset(at: number, visible: boolean, end = false) {
    const left = visible ? 'start' : 'from', right = visible ? 'end' : 'to'
    const dest = visible ? 'from' : 'start', limit = visible ? 'to' : 'end'
    let lo = 0, hi = spans.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1, span = spans[mid]
      if (span && span[right] <= (end || visible ? at - 1 : at)) lo = mid + 1
      else hi = mid
    }
    const span = spans[lo]
    if (!span) return visible ? text.length : source.length
    if (at === span[right]) return span[limit]
    if (at <= span[left]) return end ? spans[lo - 1]?.[limit] ?? 0 : span[dest]
    if (span.to - span.from !== span.end - span.start) return end ? span[limit] : span[dest]
    return span[dest] + at - span[left]
  }
  // Text that Marked rewrites, such as broken quotes, can be found in the wrong place.
  return {text, cellBreaks, ordered, sourceRange:(a: number, b: number) => ({start:offset(a, false), end:offset(b, false, true)}),
    visibleOffset:(at: number) => offset(at, true)}
}
