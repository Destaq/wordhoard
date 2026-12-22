import { decodeProse, isSceneBreak, lexMarkdown, orderedMarker, parseDocument, visitHtml } from './markdown.ts'
import type { Definitions } from './references.ts'
import type { Token, Tokens } from './vendor/marked.esm.ts'

interface Format {
  bold?: boolean
  italic?: boolean
  strike?: boolean
  highlight?: boolean
  code?: boolean
  superscript?: boolean
}
export interface Run extends Format { text: string }
export interface Paragraph {
  kind: 'body' | 'heading' | 'break' | 'quote' | 'list' | 'code'
  runs: Run[]
  depth?: number
}
export interface Table {
  kind: 'table'
  rows: {runs: Run[], align: Tokens.TableCell['align']}[][]
}
type Block = Paragraph | Table
type Reference = (id: string) => string

function style(type: string): Format {
  switch (type) {
    case 'strong': return {bold:true}
    case 'em': return {italic:true}
    case 'del': return {strike:true}
    case 'highlight': return {highlight:true}
    case 'code': case 'codespan': return {code:true}
    default: return {}
  }
}

// Links and images contribute their children, never their destinations.
// Escapes, literal fallback and code tokens already contain their final text.
function inline(tokens: Token[], reference: Reference, format: Format = {}, context: 'paragraph' | 'heading' | 'span' = 'span') {
  const runs: (Run & {divider?: boolean})[] = []
  const tags: Format[] = []
  const lists: {ordered:boolean, next:number}[] = []
  const paragraph = context === 'paragraph'
  const child = context === 'heading' ? 'heading' : 'span'
  for (const [i, token] of tokens.entries()) {
    // Inside a span both line breaks must be explicit. Check the original
    // source, before decoding entities or removing escapes and code markers.
    if (context !== 'heading' && !format.code && (tokens[i - 1]?.type === 'br' || paragraph && !i) &&
        (tokens[i + 1]?.type === 'br' || paragraph && i === tokens.length - 1) && isSceneBreak(token.raw)) {
      runs.push({text:token.raw, divider:true})
      continue
    }
    switch (token.type) {
      case 'br': runs.push({text:'\n'}); break
      case 'checkbox': break // The list item supplies one marker, even in loose lists.
      case 'footnote': runs.push({...format, text:reference(token.text), superscript:true}); break
      case 'html':
        visitHtml(token.text, text => {
          if (text) runs.push({...format, text})
        }, (name, closing, span) => {
          if (!span) {
            runs.push({text:'\n', divider:name === 'hr' && !closing})
            if (name === 'ol' || name === 'ul') {
              if (closing) lists.pop()
              else lists.push({ordered:name === 'ol', next:1})
            }
            const list = lists.at(-1)
            if (list && name === 'li' && !closing) runs.push({text:list.ordered ? list.next++ + '. ' : '• '})
          } else if (closing) format = tags.pop() ?? format
          else {
            tags.push(format)
            format = {...format, ...style(name)}
          }
        })
        break
      default:
        if ('tokens' in token && token.tokens) {
          for (const run of inline(token.tokens, reference, {...format, ...style(token.type)}, child)) runs.push(run)
        } else if ('text' in token) {
          const text = token.type === 'text' ? decodeProse(token.text) : token.text
          runs.push({...format, ...style(token.type), text})
        }
    }
  }
  return runs
}

export function titleText(title: string, definitions?: Definitions) {
  const heading = lexMarkdown('## ' + title, definitions)[0]
  if (heading?.type !== 'heading') return title
  return inline(heading.tokens ?? [], () => '').map(r => r.text).join('').trim()
}

const divider = (): Paragraph => ({kind:'break', runs:[{text:'#'}]})

// Wordhoard uses a single newline for a new manuscript paragraph. Keep
// formatting across that break and leave line breaks inside code alone.
function paragraphs(tokens: Token[], reference: Reference, kind: Paragraph['kind']) {
  const result: Paragraph[] = []
  let runs: Run[] = []
  function flush() {
    if (!runs.length) return
    result.push({kind, runs})
    runs = []
  }
  const heading = kind === 'heading'
  for (const run of inline(tokens, reference, heading ? {bold:true} : {}, heading ? 'heading' : 'paragraph')) {
    if (run.divider) {
      flush()
      result.push(divider())
      continue
    }
    if (!run.text.includes('\n')) { runs.push(run); continue }
    for (const [i, text] of run.text.split('\n').entries()) {
      if (i) flush()
      if (text) runs.push({...run, text})
    }
  }
  flush()
  return result
}

function blocks(tokens: Token[], reference: Reference, quote = false, depth = 0): Block[] {
  const out: Block[] = []
  // A single long chapter can exceed the argument limit of push(...lines).
  function append(lines: Block[]) {
    for (const line of lines) out.push(line)
  }
  for (const t of tokens) {
    switch (t.type) {
      case 'space': case 'def': case 'definition': case 'checkbox': break
      case 'hr': out.push(divider()); break
      case 'blockquote':
        append(blocks(t.tokens ?? [], reference, true, depth))
        break
      case 'list':
        for (const item of t.items) {
          const lines = blocks(item.tokens, reference, quote, depth + 1)
          const first = lines[0]
          const mark = orderedMarker(item.raw) ?? (item.task ? '' : '•')
          const box = item.task ? (item.checked ? '☑ ' : '☐ ') : ''
          const marker = {text:(mark ? mark + ' ' : '') + box}
          if (first && first.kind !== 'table' && first.kind !== 'list') {
            first.kind = 'list'
            first.depth = depth
            first.runs.unshift(marker)
          } else out.push({kind:'list', runs:[marker], depth})
          for (const line of lines) {
            // A nested item has already set the depth of its own continuations.
            if (line.kind === 'body' || line.kind === 'quote' || line.kind === 'code') line.depth ??= depth
            out.push(line)
          }
        }
        break
      case 'table': {
        const rows: Tokens.TableCell[][] = [t.header, ...t.rows]
        out.push({kind:'table', rows:rows.map(row => row.map(cell => ({
          runs:inline(cell.tokens, reference, cell.header ? {bold:true} : {}), align:cell.align
        })))})
        break
      }
      case 'code':
        out.push({kind:'code', runs:[{code:true, text:t.text.replace(/\n$/, '')}]})
        break
      case 'heading':
        append(paragraphs(t.tokens ?? [], reference, 'heading'))
        break
      default: {
        const content = 'tokens' in t && t.tokens ? t.tokens : [t]
        append(paragraphs(content, reference, quote ? 'quote' : 'body'))
      }
    }
  }
  return out
}

// A submission starts with the cover heading. Number references as the
// headings and body appear in print, including a chapter title on the cover.
export function wordContent(source: string | string[], layout?: 'book' | 'story' | 'excerpt') {
  const {chapters, reference, endnotes} = parseDocument(source)
  function titleRuns(heading?: Token) {
    return heading?.type === 'heading' ? inline(heading.tokens ?? [], reference) : []
  }
  const cover = layout ? titleRuns(chapters.shift()?.[0]) : []
  const content = chapters.map(tokens => {
    const heading = Array.isArray(source) && layout !== 'story' ? tokens[0] : undefined
    const title = titleRuns(heading)
    if (layout === 'excerpt') cover.push({text:' - '}, ...title)
    return {title, blocks:blocks(heading?.type === 'heading' ? tokens.slice(1) : tokens, reference)}
  })
  const notes = endnotes().map((tokens, i): Paragraph => ({
    kind:'list', runs:[{text:'[' + (i + 1) + '] '}, ...inline(tokens, reference)]
  }))
  return {cover, chapters:content, notes}
}
