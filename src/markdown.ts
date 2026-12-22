import { Lexer, Marked, Parser, Tokenizer } from './vendor/marked.esm.ts'
import type { Token, TokenizerAndRendererExtension, TokensList } from './vendor/marked.esm.ts'
import purify from './vendor/purify.es.mts'
import { decodeHTMLStrict } from './vendor/entities/decode.ts'
import { bookDefinitions, chapterMarkdown, manuscriptChapters, type Correction, type Definitions } from './references.ts'

export const decodeProse = (text: string) => text.includes('&') ? decodeHTMLStrict(text) : text
// A bare hash is a scene break. Whitespace after it starts a heading,
// even if the writer hasn't given the heading a title yet.
const ornament = /(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,}|#(?![ \t])|[⁂❧•·🌙🐑☾✦*~]+)[ \t]*/u
const scene = new RegExp('^[ \\t]*' + ornament.source + '$', 'u')
export const isSceneBreak = (line: string) => scene.test(line)

// Don't resolve relative addresses against the journal's http or wordhoard origin.
export function safeLink(url: string) {
  if (!/^https?:\/\/[^/]/i.test(url) || /[\p{Cc}\s<>"\\]/u.test(url)) return false
  try {
    return !!new URL(url).hostname
  } catch { return false }
}

export const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')

// Use the same inline grammar in the editor and reader. Marked runs these
// tokenizers outside code spans and fences, preserving each token's source.
const syntax: TokenizerAndRendererExtension[] = [
  {name: 'literal', renderer({text}) { return escape(text) }},
  {
    // Older drafts can include a compound's hyphen inside the formatting,
    // as in well*-known*. CommonMark otherwise leaves these marks literal.
    name: 'compound', level: 'inline',
    tokenizer(src, tokens) {
      const match = /^(\*\*?|~~)([‐‑-][\p{L}\p{M}\p{N}]+|[\p{L}\p{M}\p{N}]+[‐‑-])\1(?![*~])/u.exec(src)
      if (!match) return
      const [raw, mark, text] = match
      if (!text) return
      if (/^[‐‑-]/.test(text) ? !/[\p{L}\p{M}\p{N}]$/u.test(tokens.at(-1)?.raw ?? '')
        : !/^[\p{L}\p{N}]/u.test(src.slice(raw.length))) return
      const type = mark === '~~' ? 'del' : mark === '**' ? 'strong' : 'em'
      return {type, raw, text, tokens:this.lexer.inlineTokens(text)}
    },
  },
  {
    name: 'highlight', level: 'inline',
    start(src) { return src.indexOf('==') },
    tokenizer(src) {
      if (!/^==[^=\s]/.test(src)) return
      // Skip literal equals signs inside inline code and link destinations.
      const boundary = /`[^`\n]*`|\]\([^\n)]*\)|\\.|\n|==/g
      boundary.lastIndex = 2
      for (let m = boundary.exec(src); m; m = boundary.exec(src)) {
        if (m[0] === '\n') return
        if (m[0] !== '==') continue
        const text = src.slice(2, m.index)
        if (/\s$/.test(text)) return
        return {type: 'highlight', raw: src.slice(0, m.index + 2), text, tokens: this.lexer.inlineTokens(text)}
      }
    },
    renderer({tokens}) { return '<mark>' + this.parser.parseInline(tokens ?? []) + '</mark>' },
  },
  {
    name: 'footnote', level: 'inline',
    tokenizer(src) {
      const match = /^\[\^([^\s\]]+)\]/.exec(src)
      if (match) return {type: 'footnote', raw: match[0], text: match[1]}
    },
  },
]
const definition: TokenizerAndRendererExtension = {
  name: 'definition', level: 'block',
  start(src) {
    const newline = src.search(/\n {0,3}\[\^[^\s\]]+\]:/)
    if (newline >= 0) return newline + 1
  },
  tokenizer(src) {
    const match = /^ {0,3}\[\^([^\s\]]+)\]:[ \t]*([^\n]*)(?:\n|$)/.exec(src)
    if (match) return {type: 'definition', raw: match[0], text: match[1], tokens: this.lexer.inline(match[2] ?? '')}
  },
  renderer() { return '' },
}

const grammar = new Marked({extensions: syntax})
const withNotes = new Marked({extensions: [...syntax, definition]})

// Comment syntax is prose. Exclude it from HTML blocks, tags and
// the HTML that Marked skips when looking for emphasis delimiters.
const proseRule = (rule: RegExp) => new RegExp('(?! {0,3}<!--)(?:' + rule.source + ')', rule.flags)

// Four or more digits start prose. Marked checks the first list marker
// and subsequent items separately, including in nested lists. Enter and
// export read the same marker, gap and optional task from the source.
const listRule = (rule: RegExp) => new RegExp('(?! {0,3}\\d{4})' + rule.source, rule.flags)
export const itemMarker = /^([ \t]*)([-*+]|(\d{1,3})([.)]))([ \t]+|(?=[\r\n]|$))(\[[ xX]\][ \t]+)?/
export function orderedMarker(raw: string) {
  const match = itemMarker.exec(raw)
  return match?.[3] && /^ {0,3}$/.test(match[1] ?? '') ? match[2] : undefined
}

// Marked embeds the thematic break in several continuation rules.
// Replace just that part so its other interruptions stay intact.
const gfm = Lexer.rules.block.gfm
const sceneRule = (spaces: number) => new RegExp('^ {0,' + spaces + '}' + ornament.source + '(?:\\n+|$)', 'u')
const interruption = '[ \\t]*' + ornament.source + '(?:\\n+|$)'
const interrupt = (rule: RegExp) => new RegExp(rule.source.replaceAll(gfm.hr.source.slice(1), interruption), 'u')
const paragraph = interrupt(gfm.paragraph)
const blockquote = interrupt(gfm.blockquote)
const table = interrupt(gfm.table)

// Marked checks the first and each subsequent line of a Setext heading
// for a comment opener. Keep those boundaries after escaping too, so even
// a line of equals signs in a multiline code span can stay untouched.
const setext = (rule: RegExp) => new RegExp(rule.source.replaceAll('(?!', '(?! {0,3}&lt;!--|'))
const lheading = setext(gfm.lheading), lheadingAfterDef = setext(gfm.lheadingAfterDef)

const indentedScene = new RegExp('^(?: {4}| {0,3}\\t)' + interruption, 'u')
const hr = new RegExp('^' + interruption, 'u')
const innerScene = new RegExp('\\n' + interruption, 'u')
const spanStart = /[*_~`\[]/
class ManuscriptTokenizer extends Tokenizer {
  override heading(src: string) {
    if (!hr.test(src)) return super.heading(src)
  }

  // Indented code cannot interrupt a paragraph. An ornament can end it
  // (including a lazy quote), but after a blank line it's genuine code.
  override code(src: string) {
    const last = this.lexer.state.lastToken?.type
    if ((last === 'paragraph' || last === 'text' || last === 'blockquote') && indentedScene.test(src)) return
    return super.code(src)
  }

  // Only look ahead if a multiline span could cross an ornament. Marked
  // emits a top-level br only for newlines outside code and emphasis.
  private breaks(text: string) {
    let at = 0
    const offsets: number[] = []
    for (const token of this.lexer.inlineTokens(text)) {
      // A br can consume spaces on both sides of the newline.
      if (token.type === 'br') offsets.push(at + token.raw.indexOf('\n') + 1)
      at += token.raw.length
    }
    return offsets
  }

  // Returning no break lets Marked join the fragments of a paragraph,
  // including the text tokens it uses inside tight lists.
  override hr(src: string) {
    const rule = super.hr(src), last = this.lexer.state.lastToken
    if (!rule || (last?.type !== 'paragraph' && last?.type !== 'text') ||
        gfm.hr.test(src) || gfm.heading.test(src)) return rule
    // A decorative line within a paragraph must not hide dialogue like
    // "[Anne]: Goodbye." by promoting it to a link definition.
    const next = gfm.def.exec(src.slice(rule.raw.length + 1))
    if (next && !next[1]?.startsWith('^') && !next[3] && /^[^:/#<>]+[.!?…]$/u.test(next[2] ?? '')) return
    if (!spanStart.test(last.text)) return rule
    const rest = gfm.paragraph.exec(src)?.[0]
    if (rest?.includes('\n')) {
      // Forward references are resolved only after the block pass. Keep
      // the label together until the inline lexer has those definitions.
      if (last.text.lastIndexOf('[') > last.text.lastIndexOf(']') && rest.includes(']')) return
      if (!this.breaks(last.text + '\n' + rest).includes(last.text.length + 1)) return
    }
    return rule
  }

  override lheading(src: string) {
    const rule = this.lexer.state.lastToken?.type === 'def' ? lheadingAfterDef : lheading
    const [raw = '', title] = rule.exec(src) ?? []
    // A line of dashes under a paragraph is a scene break, or one being
    // typed. It must never turn the paragraph above into a heading.
    if (!title || /\n[ \t]*-+[ \t]*\n*$/.test(raw)) return
    if (innerScene.test(title) && (!spanStart.test(title) || this.breaks(title).some(at => hr.test(title.slice(at))))) return
    return super.lheading(src)
  }
}

// Marked calls back into these methods to parse nested constructs. Stop
// before it can overflow the stack or build an unsafe tree for a renderer.
class ManuscriptLexer extends Lexer {
  definitions?: Definitions
  lookups?: Set<string>
  private depth = 0
  private nested(src: string, tokens: Token[], parse: () => Token[]): Token[] {
    if (this.depth >= 64) throw new RangeError('Deep Markdown nesting')
    this.depth++
    try { return parse() }
    catch (error) {
      if (this.depth > 1 || !(error instanceof RangeError)) throw error
      // Replace only the failed run. Marked keeps a reference to the
      // destination array while processing the remaining paragraphs.
      if (tokens === this.tokens) this.inlineQueue.length = 0
      this.state.inLink = this.state.inRawBlock = false
      tokens.length = 0
      tokens.push({type: 'literal', raw: src, text: src})
      return tokens
    } finally { this.depth-- }
  }
  override inlineTokens(src: string, tokens: Token[] = []) {
    return this.nested(src, tokens, () => super.inlineTokens(src, tokens))
  }
  override blockTokens(src: string, tokens?: Token[], clipped?: boolean): Token[]
  override blockTokens(src: string, tokens?: TokensList, clipped?: boolean): TokensList
  override blockTokens(src: string, tokens: Token[] = [], clipped?: boolean) {
    const result = this.nested(src, tokens, () => super.blockTokens(src, tokens, clipped))
    // Marked has collected all local definitions and has yet to run the
    // inline lexer. Supply missing destinations without changing offsets.
    if (tokens !== this.tokens) return result
    const links = this.tokens.links
    if (this.lookups) {
      // Marked resolves normalized reference labels by lookup, and checks
      // ownership when masking links inside emphasis. Record misses too so
      // adding a formerly missing label invalidates exactly those counts.
      const reads = this.lookups, local = new Set(Object.keys(links))
      const track = (key: string | symbol) => {
        if (typeof key === 'string' && !local.has(key)) reads.add(key)
      }
      this.tokens.links = new Proxy(links, {
        get(links, key) {
          track(key)
          return Reflect.get(links, key)
        },
        getOwnPropertyDescriptor(links, key) {
          track(key)
          return Reflect.getOwnPropertyDescriptor(links, key)
        },
      })
    }
    if (this.definitions) {
      for (const [id, def] of this.definitions) if (def.link) links[id] ??= def.link
    }
    return result
  }
}

function tokenize(text: string, inline: boolean, definitions?: Definitions, lookups?: Set<string>): Token[] {
  const parser = !inline && text.includes('[^') ? withNotes : grammar
  const lexer = new ManuscriptLexer({...parser.defaults, tokenizer:new ManuscriptTokenizer(), breaks: !inline})
  const rules = lexer.tokenizer.rules
  if (!inline) {
    const {block, other} = rules
    rules.block = {...block, hr, blockquote, table, lheading, lheadingAfterDef,
      paragraph, list:listRule(block.list)}
    rules.other = {...other, listItemRegex:bullet => listRule(other.listItemRegex(bullet)),
      hrRegex:indent => sceneRule(Math.min(3, indent - 1))}
  }
  if (text.includes('<!--')) {
    const {block, inline} = rules
    rules.block = {...block, html:proseRule(block.html)}
    rules.inline = {...inline, tag:proseRule(inline.tag), blockSkip:proseRule(inline.blockSkip)}
  }
  lexer.definitions = definitions
  if (inline) return lexer.inlineTokens(text)
  lexer.lookups = lookups
  const links = lexer.tokens.links, tokens = lexer.lex(text)
  tokens.links = links
  return tokens
}
export const inlineTokens = (source: string) => tokenize(source, true)

// Painting the editor and counting its prose happen in the same input event.
let recent: {source: string, definitions?: Definitions, tokens: Token[], lookups?: Set<string>} | undefined
function lexSource(source: string, definitions?: Definitions) {
  if (recent?.source === source && recent.definitions === definitions) return recent
  if (!recent) queueMicrotask(() => { recent = undefined })
  const lookups = source.includes('[') ? new Set<string>() : undefined
  const tokens = tokenize(source, false, definitions, lookups)
  recent = {source, definitions, tokens, lookups}
  return recent
}

export const lexMarkdown = (source: string, definitions?: Definitions) => lexSource(source, definitions).tokens

export function linkLabels(source: string, definitions?: Definitions) {
  if (!source.includes('[')) return []
  const {lookups} = lexSource(source, definitions)
  return Array.from(lookups ?? [], id => ({id, defined:!!definitions?.get(id)?.link}))
}

// Count newlines before descending into containers. Marked strips quote
// and list prefixes, and lazy continuations sometimes omit the newline
// between adjacent blocks from both raw token strings.
export function* blockRows(tokens: Token[], at = 0) {
  let occupied = false
  for (const [index, token] of tokens.entries()) {
    if (occupied && token.type !== 'space') at++
    const first = at, raw = token.raw.split('\n')
    at += raw.length - 1
    occupied = token.type !== 'space' && token.type !== 'checkbox' && raw.at(-1) !== ''
    while (raw.at(-1) === '') raw.pop()
    if (raw.length && token.type !== 'space' && token.type !== 'checkbox')
      yield {token, first, raw, at, index}
  }
}

export const literalMarker = (text: string) => text.replace(/^(\s*\d*)([.)*+-])/, '$1\\$2')

// Map each actual marker to the number of items in its list. Clipboard
// fragments can have different block boundaries in their destination.
export function listMarkers(text: string, definitions?: Definitions) {
  const markers = new Map<number, number>()
  if (!/^[ \t>]*[-*+\d]/m.test(text)) return markers
  const lines = text.split('\n'), starts = [0, ...Array.from(text.matchAll(/\n/g), m => m.index + 1)]
  function visit(tokens: Token[], start = 0) {
    for (const {token, first, raw} of blockRows(tokens, start)) {
      if (token.type === 'list') visit(token.items, first)
      if (token.type === 'list_item') {
        // Marked strips parent list and quote prefixes from the raw item.
        const opener = raw[0]?.trimStart() ?? ''
        const column = lines[first]?.lastIndexOf(opener) ?? -1
        if (column >= 0) markers.set((starts[first] ?? 0) + column, tokens.length)
      }
      if (token.type === 'list_item' || token.type === 'blockquote') visit(token.tokens ?? [], first)
    }
  }
  visit(lexMarkdown(text, definitions))
  return markers
}

// Other readers hide comments and renumber dates. Escape only in the
// exported copy, keeping literal code and the original block boundaries.
const numberPrefix = /^\s*\d{4,}[.)](?=[ \t]|$)/
const underline = /^ {0,3}(?:=+|-+)[ \t]*(?:\n|$)/
export function exportMarkdown(source: string, edits?: Correction[]) {
  if (!source.includes('<!--') && !/\d{4}[.)]/.test(source) && !source.includes('|')) return source
  const code = new Set<string>(), separate = new Set<number>(), dividers = new Set<number>()
  const dates = new Set<number>(), underlines = new Set<number>()
  // Marked strips list and quote prefixes, so tag each opener with its
  // original row and column before descending into the parsed blocks.
  const parts = source.split(/(\r\n?|\n)/)
  const tag = (row: number, at: number) => '<!--' + row + ':' + at + ' '
  const comments = source.includes('<!--')
  const tagged = comments ? parts.map((line, i) => line.replace(/<!--/g, (_, at: number) => tag(i / 2, at))).join('') : source
  const tokens = lexMarkdown(tagged)
  if (comments) withNotes.walkTokens(tokens, token => {
    if (token.type === 'code' || token.type === 'codespan') {
      for (const m of token.raw.matchAll(/<!--\d+:\d+ /g)) code.add(m[0])
    }
  })
  // The next block can sit outside a quote or list whose last child is a
  // table or comment. Carry it down to that child as well.
  function boundaries(blocks: Token[], start = 0, following?: Token) {
    for (const {token, first, raw, index} of blockRows(blocks, start)) {
      const next = blocks[index + 1] ?? following, after = first + raw.length
      const followsContainer = ['table','list','blockquote'].includes(blocks[index - 1]?.type ?? '')
      if (token.type === 'list') {
        boundaries(token.items, first, next)
        // A comment can end a list item that would otherwise accept a
        // lazy continuation (including a definition or Setext heading).
        const last = token.items.at(-1)?.raw ?? ''
        if (next && ['def','definition','paragraph','heading','table'].includes(next.type) &&
            [...last.matchAll(/<!--\d+:\d+ /g)].some(m => !code.has(m[0]))) separate.add(after)
      }
      if (token.type === 'list_item' || token.type === 'blockquote') boundaries(token.tokens ?? [], first, next)
      if (token.type === 'table' && next?.type === 'hr' && !gfm.hr.test(next.raw)) separate.add(after)
      if ((token.type === 'heading' || token.type === 'table') && numberPrefix.test(raw[0] ?? '')) {
        dates.add(first)
        if (followsContainer) separate.add(first)
      }
      if (token.type !== 'paragraph' && token.type !== 'text') continue
      // Tight lists use text tokens. Only a real line break starts a new
      // prose line, never a newline inside a code span or link destination.
      let row = first, leading = true, dated = false
      for (const part of token.tokens ?? []) {
        if (leading && part.type === 'text') {
          const line = raw[row - first] ?? ''
          if (numberPrefix.test(line)) {
            dates.add(row)
            dated = true
          }
          // Escaping the date can turn a literal line into a Setext underline.
          if (dated && underline.test(line)) underlines.add(row)
        }
        leading = part.type === 'br'
        if (part.raw.includes('\n')) row += part.raw.split('\n').length - 1
      }
      const comment = /^ {0,3}<!--\d+:\d+ /m.exec(token.raw)
      const escaped = comment && !code.has(comment[0].trimStart())
      if (!escaped && !dated) continue
      if (followsContainer && (comment?.index === 0 || dates.has(first))) separate.add(first)
      // A Setext underline can reach back across definitions once a date
      // is escaped. A blank just after a footnote belongs to the note,
      // so it protects even a multiline link definition in a tight list.
      let i = index + 1, boundary = after
      let below = blocks[i]
      while (below && !below.raw.endsWith('\n\n')) {
        const ordered = below.type === 'list' && below.ordered && below.start !== 1
        if (below.type === 'def' && boundary > after || ordered && token.type === 'paragraph') {
          separate.add(boundary)
          break
        }
        // Inside a tight list protect the divider beyond the nested items.
        if (below.type !== 'definition' && !ordered) break
        boundary += below.raw.trimEnd().split('\n').length
        below = blocks[++i]
      }
      below ??= following
      if (below?.type === 'hr') dividers.add(boundary)
      if (below?.type === 'heading' && /\n {0,3}(?:=+|-+)/.test(below.raw)) separate.add(boundary)
      if (boundary > after && (below?.type === 'paragraph' || below?.type === 'text') &&
          underline.test(below.raw)) underlines.add(boundary)
    }
  }
  boundaries(tokens)
  // Record just the escaped punctuation in output coordinates. An authored
  // "&lt;" or backslash beside it must stay untouched on book reimport.
  let offset = 0
  return parts.map((line, i) => {
    const start = offset
    offset += line.length
    if (i % 2) return line
    const row = i / 2
    let column = start
    function replace(at: number, original: string, printed: string) {
      edits?.push([column + at, printed.length, original])
      column += printed.length - original.length
      offset += printed.length - original.length
      return printed
    }
    // Spaced dashes keep a divider from becoming a Setext underline
    // without adding a blank line that would loosen a tight list.
    if (dividers.has(row)) return line.replace('---', (s, at: number) => replace(at, s, '- - -'))
    if (underlines.has(row)) return line.replace(/[=-]/, (s, at: number) => replace(at, '', '\\') + s)
    const prefix = separate.has(row) ? (line.match(/^[ \t>]*/)?.[0].trimEnd() ?? '') + (parts[i - 1] ?? '\n') : ''
    if (prefix) replace(0, '', prefix)
    let date = dates.has(row)
    const escaped = line.replace(date ? /<!--|(?<!\d)\d{4,}[.)]/g : /<!--/g, (raw, at: number) => {
      if (raw !== '<!--') {
        if (!date) return raw
        date = false
        return raw.slice(0, -1) + replace(at + raw.length - 1, '', '\\') + raw.slice(-1)
      }
      let start = at
      while (line[start - 1] === '\\') start--
      if (code.has(tag(row, at)) || (at - start) % 2) return raw
      return replace(at, '<', '&lt;') + '!--'
    })
    return prefix + escaped
  }).join('')
}

export { combineChapters } from './references.ts'

const rawTags = new Set(['p','br','strong','em','del','code','pre','h1','h2','h3','h4',
  'blockquote','ul','ol','li','hr','table','thead','tbody','th','tr','td'])

const htmlTag = proseRule(Lexer.rules.inline.normal.tag)

// HTML blocks may contain several tags and intervening prose. Preserve
// the exact tag text only in the editable source.
function scanHtml(text: string, write: (s: string) => void, markup: (tag: string) => void) {
  let pos = 0
  while (pos < text.length) {
    const at = text.indexOf('<', pos)
    if (at < 0) break
    write(text.slice(pos, at))
    const tag = htmlTag.exec(text.slice(at))?.[0]
    if (!tag) {
      write('<')
      pos = at + 1
      continue
    }
    pos = at + tag.length
    markup(tag)
  }
  write(text.slice(pos))
}

export function htmlParts(text: string, write: (s: string) => string, markup: (tag: string) => string) {
  let out = ''
  scanHtml(text, s => { out += write(s) }, tag => { out += markup(tag) })
  return out
}

// Only pass known tag names to renderers, never attributes from the source.
export function visitHtml(text: string, write: (s: string) => void,
  markup: (name: string, closing: boolean, inline: boolean) => void) {
  scanHtml(text, s => write(decodeProse(s)), tag => {
    const match = /^<(\/?)([a-z0-9-]+)/i.exec(tag), name = match?.[2]?.toLowerCase()
    if (name && rawTags.has(name)) markup(name, !!match?.[1], ['strong','em','del','code'].includes(name))
  })
}

export function safeHtml(text: string, plain = false) {
  let out = ''
  visitHtml(text, s => { out += plain ? s : escape(s) }, (name, closing, inline) => {
    if (!plain) out += '<' + (closing ? '/' : '') + name + '>'
    else if (!inline) out += '\n'
  })
  return out
}

// The block lexer finds definitions first, then the renderer numbers them in
// order of first use. Keep both maps private to this document.
export function parseDocument(text: string | string[]) {
  // Parse chapters separately so an unfinished fence cannot swallow the
  // next chapter. The book shares destinations and one set of endnotes.
  const chapters = Array.isArray(text) ? manuscriptChapters(text) : [text]
  const definitions = chapters.length > 1 ? bookDefinitions(chapters) : undefined
  const tokens = chapters.map(chapter => lexMarkdown(chapter, definitions))
  const notes = new Map<string, Token[]>(), numbers = new Map<string, number>()
  for (const chapter of tokens) withNotes.walkTokens(chapter, token => {
    if (token.type === 'definition') notes.set(token.text, token.tokens ?? [])
  })
  function reference(id: string) {
    if (notes.has(id) && !numbers.has(id)) numbers.set(id, numbers.size + 1)
    return String(numbers.get(id) ?? id)
  }
  function endnotes() {
    for (const id of notes.keys()) reference(id)
    return Array.from(numbers.keys(), id => notes.get(id) ?? [])
  }
  return {chapters:tokens, reference, endnotes}
}

export function renderMarkdown(text: string | string[]): string {
  const {chapters, reference, endnotes} = parseDocument(text)
  const reader = new Marked({
    breaks: true,
    extensions: [...syntax, definition, {
      name: 'footnote',
      renderer({text}) { return '<sup>' + escape(reference(text)) + '</sup>' },
    }],
    renderer: {
      // Only generate links and controls ourselves. Never load embedded images.
      html({text}) { return safeHtml(text) },
      // Decode once, then escape. A browser otherwise accepts prefixes of
      // invalid references like &copycat; and changes the displayed words.
      text(token) {
        if ('tokens' in token && token.tokens) return this.parser.parseInline(token.tokens)
        return escape(token.type === 'text' ? decodeProse(token.text) : token.text)
      },
      image({tokens}) { return this.parser.parseInline(tokens) },
      listitem({raw, tokens}) {
        const marker = orderedMarker(raw)
        const body = this.parser.parse(tokens)
        if (!marker) return '<li>' + body + '</li>\n'
        const number = Number(marker.slice(0, -1))
        const label = marker === number + '.' ? '' : '<span class="marker">' + marker + '</span> '
        return '<li value="' + number + '">' + label + body + '</li>\n'
      },
      checkbox({checked}) { return `<input type="checkbox" aria-label="Task" disabled${checked ? ' checked' : ''}> ` },
      link({href, tokens}) {
        href = decodeProse(href)
        const label = this.parser.parseInline(tokens)
        return safeLink(href) ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label
      },
    },
  })
  const body = reader.parser(chapters.flat())
  const items = endnotes().map(tokens => '<li>' + Parser.parseInline(tokens, reader.defaults) + '</li>')
  if (!items.length) return body
  return body + '<ol class="footnotes">' + items.join('') + '</ol>'
}

function sanitize(html: string) {
  const attrs = ['target','rel','class','align','start','value','type','disabled','checked','aria-label','dir']
  // The renderer escapes prose and discards authored attributes. Give
  // each text block its own base direction, including raw HTML blocks.
  html = html.replace(/<(p|h[1-6]|li|td|th|pre)(?=[ >])/g, '<$1 dir="auto"')
  return purify.sanitize(html, {
    ALLOWED_TAGS: [...rawTags,'mark','a','sup','span','h5','h6','input'],
    ALLOWED_ATTR: ['href', ...attrs], ADD_URI_SAFE_ATTR: attrs,
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
    ALLOW_ARIA_ATTR: false, ALLOW_DATA_ATTR: false,
  })
}

export function markdown(text: string | string[]) {
  try { return sanitize(renderMarkdown(text)) }
  catch (error) {
    // Raw HTML tags are separate tokens. Their combined depth can still
    // exceed the DOM's traversal limit during sanitization.
    if (!(error instanceof RangeError)) throw error
    const source = Array.isArray(text) ? text.join('\n\n') : text
    return sanitize(escape(source))
  }
}

// A title can consist entirely of hashes, or end with a literal number
// sign. Keep Markdown's optional closing ## on titles with preceding text.
export function headingTitle(title: string) {
  title = title.replace(/[\r\n]+/g, ' ')
  if (/^#+$/.test(title)) return '\\' + title
  return title.replace(/([ \t])#$/, '$1\\#')
}

// The dialog and HTML file display the title separately, but a manuscript's
// title references must be numbered in the same pass as its chapter text.
export function readingPage(title: string, text: string | string[], only?: number, script?: string) {
  if (script !== undefined) return {name:title, heading:escape(title), body:script, html:() => pageHtml(escape(title), escape(title), script)}
  let name = title, heading = escape(title)
  const source = typeof text === 'string' ? text :
    only === undefined ? ['# ' + headingTitle(title), ...text] : chapterMarkdown(text, only)
  let body = markdown(source)
  if (Array.isArray(text)) {
    const article = document.createElement('article')
    article.innerHTML = body
    const first = article.firstElementChild
    if (first?.localName === (only === undefined ? 'h1' : 'h2')) {
      first.remove()
      body = article.innerHTML
      heading = first.innerHTML
      for (const ref of first.querySelectorAll('sup')) ref.remove()
      name = first.textContent.trim() || 'Untitled'
    }
  }
  return {name, heading, body, html:() => pageHtml(escape(name), heading, body)}
}

export function htmlDocument(title: string, text: string | string[]) {
  return readingPage(title, text).html()
}

function pageHtml(name: string, heading: string, body: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name}</title>
<style>
body{margin:2em auto;padding:0 1em;max-width:65ch;font:1.2rem/1.65 Georgia,serif;color:#252924;overflow-wrap:anywhere}
h1,h2,h3,h4,h5,h6{line-height:1.25;break-after:avoid}
p,li,pre{unicode-bidi:plaintext}
h4{font-size:1.08em}h5{font-size:1em}h6{font-size:.94em}
a{color:#236e50}mark{color:inherit;background:#d5eedf;print-color-adjust:exact}
blockquote{border-left:2px solid #b3daca;padding-left:1em}
pre{white-space:pre-wrap}code{font-size:.87em}
:is(.slug,.action,.cue,.paren,.speech,.shift){font-family:'Courier New',monospace;font-size:1rem;margin:1em 0 0}
.slug,.cue{text-transform:uppercase;break-after:avoid}.slug{font-weight:bold}.cue{margin-left:36%}.paren{margin:0 30% 0 26%}.speech{margin:0 24% 0 16%}.shift{text-align:right}
table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:.3em .6em}
@media screen{table{display:block;max-width:100%;overflow-x:auto}}
ul>li:has(>input,>p>input){list-style:none}li:has(>input:checked,>p>input:checked){color:#686e66}
ol:has(>li>.marker){padding-inline-start:3em}
li:has(>.marker){list-style:none;position:relative}
li>.marker{position:absolute;inset-inline-end:100%;padding-inline-end:.32em;white-space:nowrap}
.footnotes{border-top:1px solid #bbb;margin-top:2em;padding-top:1em;font-size:.9em}
@media print{body{max-width:none;font-size:12pt;margin:0}}
</style></head>
<body><h1 dir="auto">${heading}</h1>${body}</body></html>`
}
