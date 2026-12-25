import { blockRows, lexSource } from './markdown.ts'
import type { Definitions } from './references.ts'
import type { Element } from './script.ts'
import type { Token, Tokens } from './vendor/marked.esm.ts'

interface Cell { from: number, text: string, tokens?: Token[] }
export interface Block {
  prefix: string
  suffix?: string
  kind?: 'fence' | 'code' | 'table' | 'literal' | 'html'
  fence?: {open: string, prefix: string, close: string}
  separator?: boolean
  quote?: boolean
  item?: boolean
  task?: boolean
  heading?: number
  note?: boolean
  definition?: boolean
  tokens?: Token[]
  cells?: Cell[]
  script?: Element
}

// The common case on a long manuscript is an unchanged line of plain
// prose. Compare its spelling without serializing both token arrays.
function sameTokens(a?: Token[], b?: Token[]) {
  if (a === b) return true
  const first = a?.[0], second = b?.[0]
  if (a?.length === 1 && b?.length === 1 && first?.type === 'text' && second?.type === 'text' &&
      !first.tokens && !second.tokens) return first.raw === second.raw
  return JSON.stringify(a) === JSON.stringify(b)
}

// Even with identical source, adding a definition or extending a block
// elsewhere in the chapter can change an inline token on this line.
export function sameBlock(a?: Block, b?: Block) {
  return a === b || !!a && !!b && a.kind === b.kind && a.prefix === b.prefix && a.suffix === b.suffix &&
    a.separator === b.separator && a.quote === b.quote && a.item === b.item && a.task === b.task &&
    a.heading === b.heading && a.note === b.note && a.script === b.script && a.definition === b.definition &&
    sameTokens(a.tokens, b.tokens) && (a.cells === b.cells || JSON.stringify(a.cells) === JSON.stringify(b.cells))
}

// Keep untrimmed, source-relative cells. The table lexer strips spaces,
// unescapes pipes and adds missing empty cells before tokenizing them.
export function cells(row: string, from = 0, parsed?: Tokens.TableCell[]) {
  const result: Cell[] = []
  for (let i = from; i < row.length; i++) {
    if (row[i] === '\\') i++
    else if (row[i] === '|') {
      result.push({from, text:row.slice(from, i)})
      from = i + 1
    }
  }
  result.push({from, text:row.slice(from)})
  if (parsed) {
    let i = result[0]?.text.trim() ? 0 : -1
    for (const cell of result) {
      const content = parsed[i++]
      if (content && content.text === cell.text.trim()) {
        const lead = cell.text.length - cell.text.trimStart().length
        cell.tokens = withSpaces(content.tokens, cell.text, lead, content.text.length)
      }
    }
  }
  return result
}

const literal = (raw: string): Token => ({type:'text', raw, text:raw})
function withSpaces(tokens: Token[], text: string, start: number, length: number) {
  if (!start && length === text.length) return tokens
  const result = tokens.slice()
  if (start) result.unshift(literal(text.slice(0, start)))
  if (start + length < text.length) result.push(literal(text.slice(start + length)))
  return result
}

export function inlineStyle(token: Token) {
  return token.type === 'strong' || token.type === 'highlight' ? token.raw.slice(0, 2) :
    token.type === 'em' ? token.raw.slice(0, 1) :
    token.type === 'del' || token.type === 'codespan' ? token.raw.match(/^`+|^~+/)?.[0] : ''
}

// Emphasis and code can span several lines. Each fragment owns only
// the delimiters that actually fall on its line.
function fragment(token: Token, raw: string, first: boolean, last: boolean, children?: Token[]): Token {
  const style = inlineStyle(token)
  if (!style) return literal(raw)
  return {type:'fragment', raw, style, open:first ? style : '', close:last ? style : '', tokens:children}
}

function splitInline(tokens: Token[]) {
  let row: Token[] = []
  const rows = [row]
  for (const token of tokens) {
    if (token.type === 'checkbox') continue
    if (!token.raw.includes('\n')) { row.push(token); continue }
    const children = 'tokens' in token && token.tokens ? splitInline(token.tokens) : []
    const parts = token.raw.split('\n')
    for (const [i, raw] of parts.entries()) {
      if (i) { row = []; rows.push(row) }
      if (raw) row.push(fragment(token, raw, !i, i === parts.length - 1, children[i]))
    }
  }
  return rows
}

// Recover each exact prefix from the original row and the inline body.
function layout(lines: string[], tokens: Token[]) {
  const rows: (Block & {paragraph?: boolean})[] = lines.map(() => ({prefix:''}))
  function walk(tokens: Token[], start: number, nested = false) {
    for (const {token, first, raw, at} of blockRows(tokens, start)) {
      const head = rows[first]
      if (!head) continue
      if (!nested && token.type === 'paragraph') head.paragraph = true
      if (token.type === 'list') { walk(token.items, first, true); continue }
      if (token.type === 'list_item') {
        head.item = true
        if (token.task) head.task = token.checked
        walk(token.tokens ?? [], first, true)
        continue
      }
      if (token.type === 'blockquote') {
        for (const row of rows.slice(first, first + raw.length)) row.quote = true
        walk(token.tokens ?? [], first, true)
        continue
      }
      const inline = 'tokens' in token && token.tokens ? splitInline(token.tokens) : []
      const opener = token.type === 'code' && token.codeBlockStyle !== 'indented' ? raw[0] : ''
      const fence = opener?.trimStart().match(/^`+|^~+/)?.[0]
      const closed = fence && raw.length > 1 && /^ {0,3}(`+|~+)[ \t]*$/.exec(raw.at(-1) ?? '')?.[1]?.startsWith(fence)
      if (fence && !closed) while (raw.length <= at - first) raw.push('')
      for (const [i, part] of raw.entries()) {
        const row = rows[first + i], line = lines[first + i] ?? ''
        if (!row) continue
        if (token.type === 'code') {
          row.kind = fence && (!i || closed && i === raw.length - 1) ? 'fence' : 'code'
          if (row.kind === 'code' && fence && opener) {
            // A copied code fragment needs its quote or list container,
            // including the prefix of a partially selected body line.
            const prefix = line.slice(0, Math.max(0, line.lastIndexOf(part)))
            row.fence = {open:lines[first] ?? opener, prefix, close:prefix + fence}
          }
        } else if (token.type === 'table') {
          row.kind = 'table'
          row.separator = i === 1
          row.prefix = line.slice(0, Math.max(0, line.lastIndexOf(part)))
          row.cells = cells(line, row.prefix.length, i ? token.rows[i - 2] : token.header)
        } else if (token.type === 'html' || token.type === 'def' || token.type === 'literal') {
          row.kind = token.type === 'html' ? 'html' : 'literal'
          if (token.type === 'def') row.definition = true
        } else if (token.type === 'heading' && !inline[i]) {
          row.kind = 'literal' // Setext underline
        } else if (inline[i]) {
          if (token.type === 'heading') row.heading = token.depth
          if (token.type === 'definition') row.note = true
          const body = inline[i].map(t => t.raw).join('')
          const start = line.lastIndexOf(body)
          if (start < 0) continue
          row.prefix = line.slice(0, start)
          row.suffix = line.slice(start + body.length)
          row.tokens = inline[i]
        }
      }
    }
  }
  walk(tokens, 0)
  return rows
}

// The lines of tokens kept from the last version of a chapter stay the same
// objects, so the editor can tell at once that they need no new drawing.
const known = new WeakMap<Token[], ReturnType<typeof layout>>()
function lineAt(lines: string[], length: number) {
  let i = 0
  while (length > 0 && i < lines.length) length -= (lines[i++]?.length ?? 0) + 1
  return i
}
export function blocks(lines: string[], definitions?: Definitions) {
  const {tokens, reused} = lexSource(lines.join('\n'), definitions)
  let rows = known.get(tokens)
  if (rows) return rows
  const old = reused && known.get(reused.tokens)
  if (old) {
    const head = lineAt(lines, reused.start), tail = lineAt(lines, reused.end)
    // Split the copy, so that these rows don't hold the whole chapter either.
    const part = reused.part.split('\n').slice(0, tail - head)
    rows = [...old.slice(0, head), ...layout(part, reused.middle), ...old.slice(old.length - (lines.length - tail))]
  } else rows = layout(lines, tokens)
  known.set(tokens, rows)
  return rows
}

// Only the start of a top-level paragraph can begin a new chapter.
export function splitPoint(source: string, at: number) {
  const lines = source.split('\n'), rows = blocks(lines)
  let pos = 0, point = 0, body = false
  for (const [i, line] of lines.entries()) {
    if (pos > at) break
    const row = rows[i]
    if (body && row?.paragraph) point = pos
    if (line.trim() && !row?.note && !row?.definition) body = true
    pos += line.length + 1
  }
  return point
}
