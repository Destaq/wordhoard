import { decodeProse, lexMarkdown, safeHtml } from './markdown.ts'
import type { Definitions } from './references.ts'
import type { Token, Tokens } from './vendor/marked.esm.ts'

// Inline formatting can divide a word, blocks and cells can't.
export function plainText(text: string, definitions?: Definitions, includeNotes = true) {
  if (!/[*_~`\[=|<&\\]|^[ \t]*(?:#|>|[-+]|\d+[.)])/m.test(text)) return text
  return parsedProse(text, definitions, includeNotes)
}

// Counts and Craft use only the body. Clipboard text and formatting checks
// still include the contents of footnotes written in this document.
export const bodyText = (text: string, definitions?: Definitions) => plainText(text, definitions, false)

// Formatting compares like with like even when the last marker disappears.
// The quick path above preserves whitespace which the block lexer normalizes.
export function parsedProse(text: string, definitions?: Definitions, includeNotes = true) {
  const notes = new Map<string, Token[]>(), order = new Set<string>()
  const inline = (tokens: Token[]): string => tokens.map(content).join('')
  const row = (cells: Tokens.TableCell[]) => cells.map(cell => inline(cell.tokens)).join(' ')
  function blocks(tokens: Token[]): string {
    const lines: string[] = []
    for (const t of tokens) {
      if (t.type === 'definition') notes.set(t.text, t.tokens ?? [])
      else if (t.type !== 'checkbox' && t.type !== 'def') lines.push(content(t))
    }
    return lines.join('\n')
  }
  function content(t: Token): string {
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
  const body = blocks(lexMarkdown(text, definitions))
  if (!includeNotes) return body
  for (const id of notes.keys()) order.add(id)
  const endnotes = [...order].filter(id => notes.has(id)).map(id => inline(notes.get(id) ?? []))
  return [body, ...endnotes].join('\n')
}
