import { decodeProse, htmlParts, lexMarkdown, safeHtml } from './markdown.ts'
import type { Definitions } from './references.ts'
import type { Token, Tokens } from './vendor/marked.esm.ts'

// Inline formatting can divide a word, blocks and cells can't.
export function plainText(text: string, definitions?: Definitions, includeNotes = true, positions?: number[]) {
  if (!/[*_~`\[=|<&\\]|^[ \t]*(?:#|>|[-+]|\d+[.)])/m.test(text)) return text
  return parsedProse(text, definitions, includeNotes, positions)
}

// Counts and Craft use only the body. Clipboard text and formatting checks
// still include the contents of footnotes written in this document.
export const bodyText = (text: string, definitions?: Definitions, positions?: number[]) => plainText(text, definitions, false, positions)

// Formatting compares like with like even when the last marker disappears.
// The quick path above preserves whitespace which the block lexer normalizes.
export function parsedProse(text: string, definitions?: Definitions, includeNotes = true, positions?: number[]) {
  return parsedTokens(lexMarkdown(text, definitions), includeNotes, text, positions)
}

// Most blocks of a chapter keep their token from one letter to the next, and a
// token never changes. A bracket can hold a footnote, which depends on the rest.
const shown = new WeakMap<Token, string>()

// The scene outline already has the tokens. Only source mapping needs the original text.
export function parsedTokens(tokens: Token[], includeNotes = true, text = '', positions?: number[]) {
  const notes = new Map<string, Token[]>(), order = new Set<string>()
  // Only manuscript statistics need positions. Match each visible leaf in
  // source order, advancing past its complete parent (including destinations).
  let offset = 0, limit = text.length
  // Marked omits the parent quote/list prefix from each continuation
  // line. Match within the parent, keeping the original line offsets.
  function locate(raw: string) {
    if (offset + raw.length <= limit && text.startsWith(raw, offset)) return {start:offset, end:offset + raw.length}
    const [first = '', ...rest] = raw.split('\n')
    const at = text.slice(offset, limit).indexOf(first)
    if (at < 0) return
    const start = offset + at
    let end = start + first.length
    for (const [i, line] of rest.entries()) {
      if (end >= limit || text[end] !== '\n') return
      end++
      const next = text.slice(end, limit)
      const prefix = next.indexOf(line || (i + 1 < rest.length ? '\n' : ''))
      if (prefix < 0 || !/^[> \t]*$/.test(next.slice(0, prefix))) return
      end += prefix + line.length
    }
    return {start, end}
  }
  const fragments: {at: number, raw: string, visible: string}[] = []
  const inline = (tokens: Token[]): string => tokens.map(content).join('')
  const row = (cells: Tokens.TableCell[]) => cells.map(cell => inline(cell.tokens)).join(' ')
  function blocks(tokens: Token[]): string {
    const lines: string[] = []
    for (const t of tokens) {
      if (t.type === 'definition' || t.type === 'checkbox' || t.type === 'def') {
        if (t.type === 'definition') notes.set(t.text, t.tokens ?? [])
        if (positions) offset = locate(t.raw)?.end ?? offset
      } else if (positions || !('tokens' in t || t.type === 'list')) lines.push(content(t))
      else {
        let text = shown.get(t)
        if (text === undefined) {
          text = content(t)
          if (!t.raw.includes('[')) shown.set(t, text)
        }
        lines.push(text)
      }
    }
    return lines.join('\n')
  }
  function content(t: Token): string {
    if (!positions) return render(t)
    const parent = limit, range = locate(t.raw), count = fragments.length
    if (range) { offset = range.start; limit = range.end }
    let at = offset
    const visible = render(t)
    if (visible && count === fragments.length) {
      // The language on an opening fence can also be the first word.
      if (t.type === 'code' && t.codeBlockStyle !== 'indented') at += t.raw.indexOf('\n') + 1
      // A letter in a tag can also be the first letter of a word.
      const source = range ? text.slice(at, limit) : t.raw
      const raw = t.type === 'html' ? htmlParts(source, s => s, tag => safeHtml(tag, true).padEnd(tag.length, ' ')) : source
      fragments.push({at, raw, visible})
    }
    if (range) offset = limit
    limit = parent
    return visible
  }
  function render(t: Token): string {
    switch (t.type) {
      case 'blockquote': case 'list_item': return blocks(t.tokens ?? [])
      case 'list': return blocks(t.items)
      case 'table': return [row(t.header), '', ...t.rows.map(row)].join('\n')
      case 'br': return '\n'
      case 'text': return t.tokens ? inline(t.tokens) : decodeProse(t.text)
      case 'html': return safeHtml(t.text, true)
      case 'footnote': order.add(t.text); return ''
      default:
        if ('tokens' in t && t.tokens) return inline(t.tokens)
        return 'text' in t ? t.text : ''
    }
  }
  const body = blocks(tokens)
  if (positions && body !== text) {
    let next = 0
    for (const {at, raw, visible} of fragments) {
      const index = body.indexOf(visible, next)
      if (index < 0) continue
      next = index + visible.length
      // A decoded entity or an HTML tag can change a leaf's length.
      let cursor = Math.max(0, raw.indexOf(visible))
      for (let i = 0; i < visible.length; i++) {
        if (raw[cursor] === '&' && raw !== visible) {
          const entity = /^&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i.exec(raw.slice(cursor))?.[0]
          if (entity) {
            const decoded = decodeProse(entity)
            if (decoded !== entity && visible.startsWith(decoded, i)) {
              for (let n = 0; n < decoded.length; n++) positions[index + i + n] = at + cursor
              cursor += entity.length
              i += decoded.length - 1
              continue
            }
          }
        }
        if (raw[cursor] !== visible[i]) {
          const match = raw.indexOf(visible.charAt(i), cursor)
          if (match >= 0) cursor = match
        }
        positions[index + i] = at + cursor++
      }
    }
  }
  if (!includeNotes) return body
  for (const id of notes.keys()) order.add(id)
  const endnotes = [...order].filter(id => notes.has(id)).map(id => inline(notes.get(id) ?? []))
  return [body, ...endnotes].join('\n')
}
