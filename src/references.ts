import { lexMarkdown } from './markdown.ts'
import { Lexer, type Links, type Token, type Tokens } from './vendor/marked.esm.ts'

interface Definition { raw: string, link?: Links[string] }
export type Definitions = ReadonlyMap<string, Definition>

interface Reference {
  id: string
  from: number
  to: number
  definition?: string
  link?: Links[string]
}

// Marked removes list and quote prefixes, but leaves the brackets in order.
// Track their positions in the source so we can edit just the parsed labels,
// even when an identical label also occurs in code or an escaped example.
function references(text: string, definitions?: Definitions) {
  const positions = Array.from(text.matchAll(/[\[\]]/g), m => m.index)
  const brackets = (raw: string) => raw.match(/[\[\]]/g)?.length ?? 0
  const refs: Reference[] = []
  const lexer = new Lexer()
  function visit(tokens: Token[], i: number) {
    for (const token of tokens) {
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
        if (end !== undefined) refs.push({id:token.tag, from, to:end + 1, definition:raw.trimStart().replace(/\n+$/, ''),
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
      } else if (type === 'list') visit(token.items, start)
      else if (type === 'table') {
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

// Keep other chapters out of the editor's per-keystroke parse. A local
// definition takes priority, then the first definition in manuscript order.
export function bookDefinitions(chapters: readonly string[], fallback?: Definitions): Definitions {
  const result = new Map<string, Definition>()
  for (const text of chapters) {
    if (!text.includes(']:')) continue
    for (const {id, definition, link} of references(text)) {
      if (definition && !result.has(id)) result.set(id, {raw:definition, link})
    }
  }
  if (fallback) for (const [id, def] of fallback) if (!result.has(id)) result.set(id, def)
  return result
}

// CommonMark closes a top-level fence at the end of its document. Preserve
// that boundary when another chapter or a set of definitions follows it.
function beforeAppend(source: string) {
  if (!source.includes('```') && !source.includes('~~~')) return source
  const last = lexMarkdown(source).at(-1)
  if (last?.type !== 'code' || last.codeBlockStyle === 'indented') return source
  const opening = /^ {0,3}(`+|~+)/.exec(last.raw)?.[1]
  const closing = /\n {0,3}(`+|~+)[ \t]*\n?$/.exec(last.raw)?.[1]
  if (!opening || closing?.startsWith(opening)) return source
  return source + (source.endsWith('\n') ? '' : '\n') + opening
}

// Carry only definitions needed to read a chapter or clipboard selection
// on its own. Follow references inside footnotes, including cycles.
export function neededDefinitions(source: string, definitions: Definitions) {
  const extra: string[] = []
  if (!definitions.size || !source.includes('[')) return extra
  const refs = references(source, definitions)
  const local = new Set(refs.filter(r => r.definition).map(r => r.id))
  const needed = new Set(refs.filter(r => !r.definition).map(r => r.id))
  for (const id of needed) {
    const def = definitions.get(id)
    if (!def || local.has(id)) continue
    extra.push(def.raw)
    if (!def.link) for (const child of references(def.raw, definitions)) {
      if (!child.definition) needed.add(child.id)
    }
  }
  return extra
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

interface Declaration { id: string, from: number, to: number, raw: string, children: string[] }

// Count rows to find the end of a multiline title. Marked strips quote
// and list prefixes from every row of the definition.
function declarations(source: string, definitions: Definitions) {
  const defs: Declaration[] = [], uses: {id: string, from: number}[] = []
  for (const {id, from, definition} of references(source, definitions)) {
    const parent = defs.at(-1)
    if (definition) {
      let to = from - 1
      for (const _ of definition.split('\n')) to = source.indexOf('\n', to + 1)
      defs.push({id, from, to:to < 0 ? source.length : to, raw:definition, children:[]})
    } else if (parent && from < parent.to) parent.children.push(id)
    else uses.push({id, from})
  }
  return {defs, uses}
}

function withoutDefinitions(source: string, defs: Declaration[], from = 0, to = source.length) {
  let out = ''
  for (const def of defs) {
    out += source.slice(from, def.from)
    from = def.to
  }
  return out + source.slice(from, to)
}

// Split at a block boundary. A link in a footnote travels with that footnote,
// including when the writer kept it as an unreferenced endnote.
export function splitDefinitions(source: string, at: number, chapters: readonly string[]) {
  if (!at || !source.includes(']:')) {
    return [source.slice(0, at), source.slice(at)] as const
  }
  const {defs, uses} = declarations(source, bookDefinitions(chapters))
  const children = new Map(defs.map(d => [d.id, d.children]))
  const left = new Set<string>(), right = new Set<string>()
  const side = (from: number) => from < at ? left : right
  function follow() {
    for (const ids of [left, right]) for (const id of ids) {
      for (const child of children.get(id) ?? []) ids.add(child)
    }
  }
  for (const use of uses) side(use.from).add(use.id)
  follow()
  for (const {id, from} of defs) if (!left.has(id) && !right.has(id)) side(from).add(id)
  follow()
  function half(ids: Set<string>, start: number, end: number) {
    const moved = defs.filter(d => side(d.from) === ids && !ids.has(d.id))
    const added = defs.filter(d => side(d.from) !== ids && ids.has(d.id))
    return appendDefinitions(withoutDefinitions(source, moved, start, end), added.map(d => d.raw))
  }
  return [half(left, 0, at), half(right, at, source.length)] as const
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

function rename(source: string, labels: Map<string, string>, definitions: Definitions) {
  if (!labels.size) return source
  let out = '', pos = 0
  for (const {id, from, to} of references(source, definitions)) {
    const label = labels.get(id)
    if (!label) continue
    out += source.slice(pos, from) + '[' + label + ']'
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
export function manuscriptChapters(sources: readonly string[]) {
  if (sources.length < 2) return sources
  const resolve = labelsFor(sources)
  return sources.map((text, i) => {
    if (!text.includes(']:')) return text
    const definitions = bookDefinitions([text])
    return rename(text, resolve(definitions, i), definitions)
  })
}

// Resolve collisions before carrying a footnote into another chapter.
// A link in the footnote still belongs to the chapter that defined it.
export function chapterMarkdown(chapters: readonly string[], index: number) {
  const sources = manuscriptChapters(chapters)
  const source = sources[index] ?? ''
  return source.includes('[') ? withDefinitions(source, bookDefinitions(sources)) : source
}

export function combineChapters(chapters: readonly string[]) {
  return manuscriptChapters(chapters).map((source, i) =>
    i + 1 < chapters.length ? beforeAppend(source) : source).join('\n\n')
}
