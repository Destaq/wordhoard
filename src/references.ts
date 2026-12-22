import { blockRows, lexMarkdown } from './markdown.ts'
import { parsedTokens } from './prose.ts'
import { Lexer, walkTokens, type Links, type Token, type Tokens } from './vendor/marked.esm.ts'

interface Definition { raw: string, link?: Links[string] }
export type Definitions = ReadonlyMap<string, Definition>
interface ListBoundary {
  count: number, action?: 'separate' | 'join', indent?: number, blank?: boolean, code?: string[]
}

interface Reference {
  id: string
  from: number
  to: number
  definition?: string
  boundary?: ListBoundary
  continuation?: string
  link?: Links[string]
}

// Marked removes list and quote prefixes, but leaves the brackets in order.
// Track their positions in the source so we can edit just the parsed labels,
// even when an identical label also occurs in code or an escaped example.
export function references(text: string, definitions?: Definitions) {
  const positions = Array.from(text.matchAll(/[\[\]]/g), m => m.index)
  const brackets = (raw: string) => raw.match(/[\[\]]/g)?.length ?? 0
  const refs: Reference[] = []
  const lexer = new Lexer()
  function visit(tokens: Token[], i: number, beforeList?: string) {
    for (const [index, token] of tokens.entries()) {
      const {raw, type} = token
      const start = i
      i += brackets(raw)
      const from = positions[start], last = positions[i - 1]
      if (i === start || from === undefined || last === undefined) continue
      if (type === 'definition' || type === 'footnote') {
        const id = '^' + token.text
        const definition = type === 'definition' ? raw.trimStart().replace(/\n+$/, '') : undefined
        refs.push({id, from, to:from + id.length + 2, definition})
        if (definition) visit(token.tokens ?? [], start + brackets('[' + id + ']'))
      } else if (type === 'def') {
        const label = Lexer.rules.block.normal.def.exec(raw)?.[1]
        const end = positions[start + brackets(label ?? '') + 1]
        // Marked suppresses indented code immediately after a link definition.
        // Keep the first row without its enclosing quote or list prefixes.
        const next = tokens[index + 1]
        const continuation = next && next.type !== 'code' ? /^(?: {4}| {0,3}\t)[^\n]*/.exec(next.raw)?.[0] : undefined
        if (end !== undefined) refs.push({id:token.tag, from, to:end + 1, definition:raw.trimStart().replace(/\n+$/, ''), continuation,
          link:{href:token.href, title:token.title}})
      } else if (type === 'link' || type === 'image') {
        visit(token.tokens ?? [], start + 1)
        const rules = Lexer.rules.inline.normal
        const match = rules.reflink.exec(raw) ?? rules.nolink.exec(raw)
        if (!match || match[0] !== raw) continue
        // Ask Marked to normalize whitespace, case and escapes just as it
        // did for the matching definition. Shortcuts have no second label.
        const label = match[2] ?? match[1]
        const id = lexer.tokenizer.def('[' + label + ']: /')?.tag
        const end = positions[start + brackets(match[1] ?? '') + 1]
        if (id && end !== undefined) refs.push({id, from:end + 1, to:last + 1})
      } else if (type === 'list') {
        // Setext underlines can reach back across adjacent footnotes.
        let prev = index - 1
        while (tokens[prev]?.type === 'definition') prev--
        visit(token.items, start, tokens[prev]?.type)
      } else if (type === 'list_item') {
        const children = token.tokens ?? [], at = refs.length
        visit(children, start)
        const first = children[0], head = refs[at]
        if (!head || first?.type !== 'definition' && first?.type !== 'def') continue
        // A blank would loosen a tight parent. Changing just one asterisk
        // to a dash would split its siblings into separate lists.
        const nested = !index && beforeList === 'text'
        const siblings = tokens.length > 1 && /^ {0,3}\*/.test(raw)
        const boundary: ListBoundary = {count:0}
        if (nested || !index && beforeList === 'paragraph') boundary.action = 'separate'
        for (const row of blockRows(children)) {
          if (row.index !== boundary.count) break
          if (row.token.type === 'definition' || row.token.type === 'def') {
            boundary.count++
            boundary.blank = row.token.raw.endsWith('\n\n')
            continue
          }
          if (row.token.type === 'code' && row.token.codeBlockStyle === 'indented') boundary.code = row.raw
          if (row.token.type !== 'text') break
          // When Marked stripped no indentation, the line can only
          // continue a nonempty item, including a numbered one.
          const lazy = raw.split('\n')[row.first] === row.raw[0]
          const task = /^\s*\[[ xX]\]/.test(row.token.raw)
          // A leading space or literal checkbox would be consumed as
          // syntax on the marker line. Indent that continuation instead.
          if (!task && (nested || siblings || lazy && !/^\s/.test(row.token.raw))) boundary.action = 'join'
          else if (lazy) boundary.indent = raw.slice(0, raw.indexOf('[')).trimEnd().length + 1
          break
        }
        head.boundary = boundary
      } else if (type === 'table') {
        // A table can discard excess cells at the end of any row.
        let rowStart = start
        const lines = raw.split('\n')
        const rows: Tokens.TableCell[][] = [token.header, [], ...token.rows]
        for (const [line, row] of rows.entries()) {
          visit(row.flatMap(cell => cell.tokens), rowStart)
          rowStart += brackets(lines[line] ?? '')
        }
      } else if ('tokens' in token && token.tokens) visit(token.tokens, start)
    }
  }
  visit(lexMarkdown(text, definitions), 0)
  return refs
}

// Live chapters keep their own declarations across edits to other chapters.
// A split, restore or direct text change must invalidate that chapter alone.
type Source = {text: string}
const declarationsByChapter = new WeakMap<Source, {text: string, definitions: Definitions}>()
function localDefinitions(source: string | Source) {
  const text = typeof source === 'string' ? source : source.text
  if (typeof source !== 'string') {
    const cached = declarationsByChapter.get(source)
    if (cached?.text === text) return cached.definitions
  }
  const definitions = new Map<string, Definition>()
  // Within a chapter Marked uses the first link, while the reader's
  // endnote list uses the last definition of a repeated footnote.
  if (text.includes(']:')) for (const {id, definition, link} of references(text)) {
    if (definition && (!link || !definitions.has(id))) definitions.set(id, {raw:definition, link})
  }
  if (typeof source !== 'string') declarationsByChapter.set(source, {text, definitions})
  return definitions
}

// A local definition takes priority, then the first in manuscript order.
export function bookDefinitions(chapters: readonly (string | Source)[], fallback?: Definitions): Definitions {
  const result = new Map<string, Definition>()
  for (const source of chapters)
    for (const [id, def] of localDefinitions(source)) if (!result.has(id)) result.set(id, def)
  if (fallback) for (const [id, def] of fallback) if (!result.has(id)) result.set(id, def)
  return result
}

// Preserve the end of a document when appending a chapter or definitions.
export function beforeAppend(source: string) {
  if (!source.includes('```') && !source.includes('~~~') && !source.includes('<')) return source
  const last = lexMarkdown(source).findLast(token => token.type !== 'space')
  if (last?.type === 'html') {
    // Ask Marked whether the raw HTML block would keep going past a blank line.
    const extended = last.raw + '\n\n# Next'
    const block = Lexer.rules.block.normal.html.exec(extended)
    return block?.[1] && block[0] === extended ? source + '</' + block[1] + '>' : source
  }
  if (last?.type !== 'code' || last.codeBlockStyle === 'indented') return source
  const opening = /^ {0,3}(`+|~+)/.exec(last.raw)?.[1]
  const closing = /\n {0,3}(`+|~+)[ \t]*\n?$/.exec(last.raw)?.[1]
  if (!opening || closing?.startsWith(opening)) return source
  return source + (source.endsWith('\n') ? '' : '\n') + opening
}

// A copied selection includes any definitions the writer selected. An
// excerpt starts only at references in the text and headings being printed.
function resolveDefinitions(source: string, definitions: Definitions, excerpt: boolean, cover = '') {
  const extra: string[] = []
  const {defs, uses} = declarations(source, definitions)
  if (cover.includes('[')) uses.push(...declarations(cover, definitions).uses)
  const needed = new Set(uses.map(use => use.id))
  const local = new Map<string, Declaration>()
  for (const d of defs) {
    // As in bookDefinitions, the first link and the last footnote win.
    if (!local.has(d.id) || !definitions.get(d.id)?.link) local.set(d.id, d)
    if (!excerpt) needed.add(d.id)
  }
  // Iterating the growing set visits each cited note once, even in a cycle.
  for (const id of needed) {
    const here = local.get(id)
    if (here) {
      for (const child of here.children) needed.add(child)
      continue
    }
    const def = definitions.get(id)
    if (!def) continue
    extra.push(def.raw)
    if (!def.link) for (const child of references(def.raw, definitions)) {
      if (!child.definition) needed.add(child.id)
    }
  }
  // Remove adjacent definitions at the start of an item as a single
  // range. An extra blank row could turn the rest of the item into code.
  const unused: Declaration[] = []
  let end = 0
  for (const [i, d] of defs.entries()) {
    const prev = i < end ? defs[i - 1] : undefined
    if (d.boundary) end = i + d.boundary.count
    const last = unused.at(-1)
    if (needed.has(d.id) && local.get(d.id) === d) {
      // If a definition survives, let it take the marker instead.
      if (prev && last?.to === prev.to && last.boundary) last.boundary.action = 'join'
      continue
    }
    if (!prev) unused.push(d)
    else if (last?.to === prev.to) {
      last.to = d.to
      last.continuation = d.continuation
    } else unused.push({...d, from:prev.to})
  }
  return {extra, unused}
}

export function neededDefinitions(source: string, definitions: Definitions) {
  if (!definitions.size || !source.includes('[')) return []
  return resolveDefinitions(source, definitions, false).extra
}

export function appendDefinitions(source: string, extra: string[]) {
  if (!extra.length) return source
  const body = beforeAppend(source)
  const gap = !body || body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n'
  return body + gap + extra.join('\n\n')
}

export function withDefinitions(source: string, definitions: Definitions) {
  return appendDefinitions(source, neededDefinitions(source, definitions))
}

interface Declaration {
  id: string, from: number, to: number, raw: string, children: string[], boundary?: ListBoundary, continuation?: string
}

// Count rows to find the end of a multiline title. Marked strips quote
// and list prefixes from every row of the definition. A shortcut's label
// insertion point can coincide with the end of its parent definition.
function declarations(source: string, definitions: Definitions) {
  const defs: Declaration[] = [], uses: {id: string, from: number}[] = []
  const newline = /\r\n?|\n/g
  for (const {id, from, definition, boundary, continuation} of references(source, definitions)) {
    const parent = defs.at(-1)
    if (definition) {
      // Marked normalizes line endings. Keep offsets in the original draft.
      newline.lastIndex = from
      let to = from
      for (const _ of definition.split('\n')) {
        to = newline.exec(source)?.index ?? source.length
        if (to === source.length) break
      }
      defs.push({id, from, to, raw:definition, children:[], boundary, continuation})
    } else if (parent && from <= parent.to) parent.children.push(id)
    else uses.push({id, from})
  }
  return {defs, uses}
}

function withoutDefinitions(source: string, defs: Declaration[],
  {from = 0, to = source.length, excerpt = false, marker = ''}: {from?: number, to?: number, excerpt?: boolean, marker?: string} = {}) {
  let out = ''
  for (const def of defs) {
    // A bare asterisk becomes a scene break. Keep its contents in the
    // same list item, even if the first remaining line is indented.
    let prefix = source.slice(from, def.from)
    from = def.to
    const boundary = excerpt ? def.boundary : undefined
    if (marker && (def.continuation || !def.id.startsWith('^'))) {
      // A grouped removal can include the newline after a retained note.
      out += prefix + source.slice(def.from, source.indexOf('[', def.from)) + marker
      continue
    }
    if (boundary && boundary.action !== 'join') {
      // A note may have consumed a blank line. Leaving it behind an empty
      // list marker would end the list before its first paragraph.
      if (boundary.blank) from += /^(?:\r\n?|\n)/.exec(source.slice(from))?.[0].length ?? 0
      prefix = prefix.replace(/\*([ \t]+)$/, '-$1')
      // An empty marker cannot interrupt prose, and a dash can underline
      // it. Add a blank line inside the same quote, only at a list start.
      if (boundary.action === 'separate') prefix = prefix.replace(/(?<=[^\r\n])(\r\n?|\n)([ \t>]*)\S+[ \t]+$/,
        (row, gap: string, indent: string) => gap + indent.trimEnd() + row)
      // An empty item no longer accepts lazy continuations. Give code
      // lines such as an unindented === their original parsed indentation.
      if (boundary.code && boundary.code.length > 1) {
        const start = Math.max(prefix.lastIndexOf('\r'), prefix.lastIndexOf('\n')) + 1
        const margin = prefix.slice(start).replace(/\S+[ \t]+$/, s => ' '.repeat(s.length))
        for (const line of boundary.code) {
          const row = /^(\r\n?|\n)([^\r\n]*)/.exec(source.slice(from))
          if (!row) break
          prefix += row[2] && row[2] === line.trimStart() ? row[1] + margin + line : row[0]
          from += row[0].length
        }
      }
    }
    if (boundary?.action === 'join' || boundary?.indent) {
      const gap = /^(?:\r\n?|\n)[ \t>]*/.exec(source.slice(from))?.[0] ?? ''
      from += gap.length
      if (boundary.action !== 'join' && boundary.indent) prefix += gap + ' '.repeat(boundary.indent)
    } else if (excerpt && def.continuation) {
      const row = /^(?:\r\n?|\n)[^\r\n]*/.exec(source.slice(from))?.[0] ?? ''
      if (row.endsWith(def.continuation)) {
        const prose = def.continuation.replace(/^[ \t]+/, '')
        prefix += row.slice(0, -def.continuation.length)
        from += row.length - prose.length
      }
    }
    out += prefix
  }
  return out + source.slice(from, to)
}

// Split at a block boundary. A link in a footnote travels with that footnote,
// including when the writer kept it as an unreferenced endnote.
export function splitDefinitions(source: string, at: number, chapters: readonly string[]) {
  if (!at) return ['', source] as const
  const [left = '', right = ''] = splitSections(source, [{from:0, to:at}, {from:at, to:source.length}], chapters)
  return [left, right] as const
}

interface SectionRange { from:number, to:number, open?:string, close?:string }
// A decorative break inside a multiline span needs complete delimiters
// on both sides. Apply those before appending any copied definitions.
function sectionText(source: string, range: SectionRange, moved: Declaration[] = []) {
  let text = withoutDefinitions(source, moved, range)
  if (range.open) text = range.open + text.trimStart()
  if (range.close) text = text.trimEnd() + range.close
  return text
}

// Process all cuts against the original source. Splitting the remainder
// again would shift later offsets each time a definition moved.
export function splitSections(source: string, ranges: readonly SectionRange[], chapters: readonly string[]) {
  if (!source.includes(']:')) return ranges.map(range => sectionText(source, range))
  const definitions = bookDefinitions([source, ...chapters])
  const {defs, uses} = declarations(source, definitions)
  const children = new Map(defs.map(d => [d.id, d.children]))
  interface Part extends SectionRange { ids: Set<string>, moved: Declaration[], added: string[] }
  const parts: Part[] = ranges.map(range => ({...range, ids:new Set(), moved:[], added:[]}))
  const targets = new Map<string, Set<Part>>()
  function claim(part: Part, id: string) {
    part.ids.add(id)
    const owners = targets.get(id) ?? new Set<Part>()
    targets.set(id, owners.add(part))
  }
  function follow() {
    for (const part of parts) for (const id of part.ids) {
      for (const child of children.get(id) ?? []) claim(part, child)
    }
  }
  // Uses and declarations are both in source order.
  function owner() {
    let i = 0
    return (from: number) => {
      while ((parts[i]?.to ?? Infinity) <= from) i++
      return parts[i]
    }
  }
  const usePart = owner(), defPart = owner()
  for (const use of uses) {
    const part = usePart(use.from)
    if (part) claim(part, use.id)
  }
  // A link spanning a break originally has just one closing label.
  // Resolve the new copies against this chapter's own definitions too.
  for (const part of parts) if (part.open || part.close) {
    const passage = sectionText(source, part)
    for (const use of declarations(passage, definitions).uses) claim(part, use.id)
  }
  follow()
  const referenced = new Set(targets.keys())
  const origins = defs.map(({id, from}) => {
    // A group of definitions between breaks can lie outside all the prose
    // ranges. Keep unused notes with the next scene or the final one.
    const part = defPart(from) ?? parts.at(-1)
    if (part && !referenced.has(id)) claim(part, id)
    return part && part.from <= from && from < part.to ? part : undefined
  })
  follow()
  // Marked uses the first declaration for a link. Keep later copies
  // behind it even when the first one is appended from another scene.
  const first = new Map<string, Part | undefined>()
  for (const [index, d] of defs.entries()) {
    const origin = origins[index]
    if (!first.has(d.id)) first.set(d.id, origin)
    const reorder = first.get(d.id) !== origin
    if (origin && (!origin.ids.has(d.id) || reorder)) origin.moved.push(d)
    for (const part of targets.get(d.id) ?? []) if (part !== origin || reorder) part.added.push(d.raw)
  }
  return parts.map(part => appendDefinitions(sectionText(source, part, part.moved), part.added))
}

// Identical copies of a shared footnote still have one number in the book.
// Include nested destinations when comparing otherwise identical notes.
function labelsFor(sources: readonly string[]) {
  const used = new Set<string>(), known = new Map<string, Map<string, string>>()
  for (const text of sources) {
    for (const [id] of text.matchAll(/ref-\d+|\[\^[^\s\]]+\]/gi)) {
      used.add((id.startsWith('[') ? id.slice(1, -1) : id).toLowerCase())
    }
  }
  let link = 0
  return (definitions: Definitions, i: number) => {
    const labels = new Map<string, string>()
    for (const [id, def] of definitions) {
      const versions = known.get(id) ?? new Map<string, string>()
      const key = def.link ? JSON.stringify(def.link) : withDefinitions(def.raw, definitions)
      let label = versions.get(key)
      if (!label) {
        label = id
        if (versions.size) {
          if (id.startsWith('^')) {
            do { label = '^' + (i + 1) + '-' + label.slice(1) } while (used.has(label.toLowerCase()))
          } else {
            do { label = 'ref-' + ++link } while (used.has(label))
          }
          used.add(label.toLowerCase())
        }
        versions.set(key, label)
        known.set(id, versions)
      }
      if (label !== id) labels.set(id, label)
    }
    return labels
  }
}

// A combined Markdown book can restore the original label on reimport.
export type Correction = [at: number, length: number, original: string]
function rename(source: string, labels: Map<string, string>, definitions: Definitions, edits?: Correction[]) {
  if (!labels.size) return source
  let out = '', pos = 0
  for (const {id, from, to} of references(source, definitions)) {
    const label = labels.get(id)
    if (!label) continue
    out += source.slice(pos, from)
    edits?.push([out.length, label.length + 2, source.slice(from, to)])
    out += '[' + label + ']'
    pos = to
  }
  return out + source.slice(pos)
}

// The inline fragment and any appended definitions share the same renames.
// Reserve even unresolved IDs in the receiving manuscript before allocating.
export function pasteReferences(source: string, refs: string, destination: string, chapters: readonly string[], at = 0) {
  const incoming = bookDefinitions([source, refs])
  const {defs} = declarations(source, incoming)
  const local = bookDefinitions([destination])
  const receiving = new Map([...bookDefinitions(chapters), ...local])
  const resolve = labelsFor([destination, ...chapters, source, refs])
  resolve(receiving, 0)
  const labels = resolve(incoming, 1)
  // Definitions selected as part of the Markdown stay exactly where the
  // writer put them. Move a definition only if the paste would join it to
  // existing prose on the same line, or a local copy already exists.
  const included = new Set<string>(), moved: Declaration[] = []
  let end = source.length
  for (const d of defs.reverse()) {
    const joinsLeft = at > 0 && destination[at - 1] !== '\n' && source.lastIndexOf('\n', d.from) < 0
    if (at < destination.length && destination[at] !== '\n' && d.to === end) {
      // Move a trailing group together with its adjacent paragraph break.
      end = d.from
      while (source[end - 1] === '\n' && d.from - end < 2) end--
      moved.push({...d, from:end})
    } else if (joinsLeft || local.has(d.id) && !labels.has(d.id)) moved.push(d)
    else included.add(d.id)
  }
  const extra: string[] = []
  for (const [id, def] of incoming) {
    if (!included.has(id) && (!receiving.has(id) || labels.has(id))) extra.push(rename(def.raw, labels, incoming))
  }
  const body = moved.length ? withoutDefinitions(source, moved.reverse()) : source
  const text = rename(body, labels, incoming)
  return {text, extra, definitions:bookDefinitions([text, ...extra], receiving)}
}

// Most labels can stay exactly as written, including forward references
// into later chapters. Rename only a second chapter's own conflicting IDs.
export function manuscriptChapters(sources: readonly string[], edits?: Correction[][]) {
  if (sources.length < 2) return sources
  const resolve = labelsFor(sources)
  return sources.map((text, i) => {
    if (!text.includes(']:')) return text
    const definitions = bookDefinitions([text])
    return rename(text, resolve(definitions, i), definitions, edits?.[i])
  })
}

// Compare blocks, visible prose and destinations in reading order. Dropping
// an uncited endnote may change its own links, never those in the body.
function chapterBlocks(source: string, definitions?: Definitions) {
  const blocks: string[] = []
  function visit(tokens: Token[]) {
    for (const token of tokens) {
      if (token.type === 'def' || token.type === 'definition' || token.type === 'space') continue
      blocks.push(token.type === 'heading' ? 'h' + token.depth : token.type)
      if (token.type === 'list') visit(token.items)
      else if (token.type === 'list_item' || token.type === 'blockquote') visit(token.tokens ?? [])
      else {
        blocks.push(token.type === 'code' ? token.text : parsedTokens([token], false).trim())
        walkTokens([token], part => {
          if (part.type === 'link' || part.type === 'image')
            blocks.push(JSON.stringify([part.type, part.href, part.title]))
        })
      }
    }
    blocks.push('/')
  }
  visit(lexMarkdown(source, definitions))
  return blocks
}

export class ChapterExportError extends Error {}

// Resolve collisions before carrying a footnote into another chapter.
// The cover is printed separately. Its labels use manuscript-wide definitions,
// while the chapter title and body keep their local versions.
export function chapterMarkdown(chapters: readonly string[], index: number, cover = '') {
  const sources = manuscriptChapters(cover ? [...chapters, cover] : chapters)
  const source = sources[index] ?? ''
  if (!source.includes('[') && !cover.includes('[')) return source
  const definitions = bookDefinitions(sources)
  const {extra, unused} = resolveDefinitions(source, definitions, true, cover)
  const chapter = (marker = '') => appendDefinitions(withoutDefinitions(source, unused, {excerpt:true, marker}), extra)
  const excerpt = chapter()
  if (!unused.length) return excerpt
  const before = chapterBlocks(source, definitions)
  function matches(text: string) {
    const after = chapterBlocks(text)
    return before.length === after.length && before.every((block, i) => block === after[i])
  }
  if (matches(excerpt)) return excerpt
  // At the new margin, literal punctuation can become a heading, list or
  // fence. Keep the original indentation behind an inert, unclaimed label.
  const labels = new Set((cover + '\n' + excerpt).toLowerCase().match(/wordhoard-indent\d*/g))
  let label = 'wordhoard-indent'
  for (let i = 2; labels.has(label); i++) label = 'wordhoard-indent' + i
  const protectedText = chapter('[' + label + ']: #')
  if (protectedText !== excerpt && matches(protectedText)) return protectedText
  throw new ChapterExportError('Couldn’t export safely. Check the paragraphs next to link or footnote definitions.')
}

function concatenate(chapters: readonly string[]) {
  return chapters.map((source, i) =>
    i + 1 < chapters.length ? beforeAppend(source) : source).join('\n\n')
}

export function combineChapters(chapters: readonly string[]) {
  return concatenate(manuscriptChapters(chapters))
}

// Resolve collisions in manuscript order before narrowing to the pair.
// A reference in either chapter can belong to an earlier chapter.
export function joinChapterText(chapters: readonly Source[], index: number) {
  const sources = manuscriptChapters(chapters.map(c => c.text))
  return concatenate(sources.slice(index, index + 2).filter(Boolean))
}
