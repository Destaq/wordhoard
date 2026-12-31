import { Lexer, Marked, Parser, Tokenizer } from './vendor/marked.esm.ts'
import type { Token, TokenizerAndRendererExtension, TokensList } from './vendor/marked.esm.ts'
import purify from './vendor/purify.es.mts'
import { decodeHTMLStrict } from './vendor/entities/decode.ts'
import { manuscriptOf } from './places.ts'
import { sameEnds } from './same-ends.ts'
import { isSceneMark } from './types.ts'
import { bookDefinitions, chapterMarkdown, manuscriptChapters, type Correction, type Definitions } from './references.ts'

export const decodeProse = (text: string) => text.includes('&') ? decodeHTMLStrict(text) : text
// Bare hashes (#, ### or # # #) are a scene break. Whitespace after them starts a heading,
// even if the writer hasn't given the heading a title yet.
const ornament = /(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,}|(?:#+|#(?:[ \t]+#)+)(?![ \t])|[⁂❧•·🌙🐑☾✦*~]+|[⁂❧•·🌙🐑☾✦~]+(?:[ \t]+[⁂❧•·🌙🐑☾✦~]+)+)[ \t]*/u
const formerOrnament = /(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,}|#(?![ \t])|[⁂❧•·🌙🐑☾✦*~]+)[ \t]*/u
const sceneLine = (mark: RegExp) => new RegExp('^[ \\t]*' + mark.source + '$', 'u')
const scene = sceneLine(ornament), formerScene = sceneLine(formerOrnament)
export const isSceneBreak = (line: string) => (former ? formerScene : scene).test(line)

// The mark to draw for a scene break, an empty string for a blank space, or
// nothing for the plain break of the page or book. Without a choice for the
// manuscript, an ornament stays as typed and typing marks become the plain one.
// places keeps the links between pages of the app, for the app itself.
export interface Look { sceneBreak?: string, places?: boolean }
export const asterisks = '* * *'
export function breakMark(line: string, {sceneBreak}: Look = {}) {
  if (isSceneMark(sceneBreak)) return sceneBreak === 'blank' ? '' : sceneBreak
  return /[⁂❧•·🌙🐑☾✦]/u.test(line) ? line.trim() : undefined
}

// Text pasted from other apps can mark a line break with one of these: a
// vertical tab, a form feed, or the line and paragraph marks of Unicode.
export const pastedBreak = /[\v\f\x85\u2028\u2029]/g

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
    start(src) { return (this.lexer as ManuscriptLexer).next('highlight', src) },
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
    const newline = (this.lexer as ManuscriptLexer).next('note', src)
    if (newline < Infinity) return newline + 1
  },
  tokenizer(src) {
    const match = /^ {0,3}\[\^([^\s\]]+)\]:[ \t]*([^\n]*)(?:\n|$)/.exec(src)
    if (match) return {type: 'definition', raw: match[0], text: match[1], tokens: this.lexer.inline(match[2] ?? '')}
  },
  renderer() { return '' },
}

// Exported files carry corrections that match only the rules which wrote them,
// so read those files by the same rules: 1 for Wordhoard 1.0.7 and earlier,
// 2 for the versions up to 1.1.0. Text in the journal itself has no such marks.
export let rules = 3, former = false
export function formerly<T>(read: () => T, by = 1) {
  const before = rules
  function follow(version: number) {
    rules = version
    former = version === 1
  }
  follow(by)
  recent = []
  latest = undefined
  try { return read() } finally {
    follow(before)
    recent = []
    latest = undefined
  }
}

const grammar = new Marked({extensions: syntax})
const withNotes = new Marked({extensions: [...syntax, definition]})

// Comments and words in angle brackets, as in <sigh> or <I can hear you>, are
// prose. Exclude them from HTML blocks, tags and the HTML that Marked skips when
// looking for emphasis. Formatting tags, attributes and addresses are markup.
// Words a writer is likely to use this way, such as <title> or <button>, are
// markup only when they have attributes or a slash. <Mark> and <Li> can be people.
const names = 'a|abbr|article|b|big|blockquote|br|caption|center|cite|code|col|colgroup|dd|del|details|dfn|div|dl|dt|em|figcaption|figure|font|footer|h[1-6]|header|hr|html|i|iframe|img|input|ins|kbd|label|li|mark|ol|p|pre|q|rp|rt|ruby|s|samp|script|section|small|span|strike|strong|style|sub|summary|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul|var|wbr'
const capitals = 'Blockquote|Br|Div|H[1-6]|Hr|Img|Span|Strike|Strong|Table|Tbody|Td|Thead|Tr|Ul'
const closing = '/(?:address|aside|audio|body|button|dialog|form|head|legend|main|map|math|menu|meter|nav|noscript|object|option|output|picture|progress|select|svg|textarea|time|title|video)'
const attribute = `\\s+(?:[\\w:.-]+\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'=<>\`]+)|hidden|checked|disabled|open|async|defer)`
const markup = `(?:/?(?:${names}|${names.toUpperCase()}|${capitals})|${closing}|/?[\\w-]+(?=\\s+[\\w:.-]+=["']))(?:${attribute})*\\s*(?:/?>|$)|[a-zA-Z][\\w+.-]+:[^\\s<>]+>|[^\\s<>]+@[^\\s<>]+>`
const proseTag = `<(?=/?[a-zA-Z])(?!${markup})`
const comment = /<(?=!--)/, proseAngle = new RegExp(comment.source + '|' + proseTag)
// WebKit only stops at the first character if the caret comes first. After
// a lookahead it tries the rule at each character left in the chapter.
const proseRule = (rule: RegExp, angle = proseAngle) =>
  new RegExp((rule.global ? '' : '^') + '(?! {0,3}(?:' + angle.source + '))(?:' + rule.source + ')', rule.flags)

// WebKit doesn't compile every rule. Where one of the others doesn't match at the
// start, it still goes on to the end of the chapter, once for each paragraph. The
// y flag keeps a rule to the start, but remembers where the last match ended.
class Anchored extends RegExp {
  constructor(rule: RegExp) { super(rule.source, rule.flags.replace('y', '') + 'y') }
  override exec(text: string) {
    this.lastIndex = 0
    return super.exec(text)
  }
}

// Four or more digits start prose. Marked checks the first list marker
// and subsequent items separately, including in nested lists. Enter and
// export read the same marker, gap and optional task from the source.
const listRule = (rule: RegExp) => new Anchored(new RegExp('^(?! {0,3}\\d{4})' + rule.source, rule.flags))
export const itemMarker = /^([ \t]*)([-*+]|(\d{1,3})([.)]))([ \t]+|(?=[\r\n]|$))(\[[ xX]\][ \t]+)?/
export function orderedMarker(raw: string) {
  const match = itemMarker.exec(raw)
  return match?.[3] && /^ {0,3}$/.test(match[1] ?? '') ? match[2] : undefined
}

// Marked embeds the thematic break in several continuation rules.
// Replace just that part so its other interruptions stay intact.
const blockRules = Lexer.rules.block.gfm
const gfm = Object.fromEntries(Object.entries(blockRules).map(([name, rule]) => [name, new Anchored(rule)])) as typeof blockRules
const {other} = new Lexer().tokenizer.rules
const others = {...other, tableHeader:new Anchored(other.tableHeader), listInterruptsParagraph:new Anchored(other.listInterruptsParagraph)}
function sceneRules(mark: RegExp) {
  const interruption = '[ \\t]*' + mark.source + '(?:\\n+|$)'
  const interrupt = (rule: RegExp) => new Anchored(new RegExp(rule.source.replaceAll(gfm.hr.source.slice(1), interruption), 'u'))
  return {
    blocks:{hr:new Anchored(new RegExp('^' + interruption, 'u')), paragraph:interrupt(gfm.paragraph), blockquote:interrupt(gfm.blockquote),
      table:interrupt(gfm.table)},
    item:(spaces: number) => new RegExp('^ {0,' + spaces + '}' + mark.source + '(?:\\n+|$)', 'u'),
    indented:new Anchored(new RegExp('^(?: {4}| {0,3}\\t)' + interruption, 'u')),
    inner:new RegExp('\\n' + interruption, 'u'),
  }
}
const sceneBreaks = sceneRules(ornament), formerBreaks = sceneRules(formerOrnament)

// Marked checks the first and each subsequent line of a Setext heading
// for a comment opener. Keep those boundaries after escaping too, so even
// a line of equals signs in a multiline code span can stay untouched.
const setext = (rule: RegExp) => new Anchored(new RegExp(rule.source.replaceAll('(?!', '(?! {0,3}&lt;!--|')))
const list = listRule(gfm.list), lheading = setext(gfm.lheading), lheadingAfterDef = setext(gfm.lheadingAfterDef)

// A line opening with a tag like <main> ends a paragraph. <main road> doesn't.
const tagStart = '(?:<\\/?(?:address|'
const unbroken = (rule: RegExp) => new Anchored(new RegExp(rule.source.replaceAll(tagStart, '(?!' + proseTag + ')' + tagStart), rule.flags))
const unbrokenBlocks = {paragraph:unbroken(sceneBreaks.blocks.paragraph), blockquote:unbroken(sceneBreaks.blocks.blockquote), table:unbroken(sceneBreaks.blocks.table),
  lheading:unbroken(lheading), lheadingAfterDef:unbroken(lheadingAfterDef)}

// The Tab key indents a paragraph. Leave a tab before a list marker or
// any other punctuation to Markdown, which prints it as an example.
const indent = '^\\t(?![ \\t]*(?:-|\\d{1,3}[.)])[ \\t])[ \\t]*'
const formerTab = new Anchored(new RegExp(indent + /(?:[\p{Pi}\p{Pf}\p{Pd}"'„(¿¡…]|\.{2,}|[*_]*[\p{L}\p{N}])/u.source, 'u'))
// Speech, a dash or an ellipsis can also be formatted, as in *"Come here,"*.
// Code has *(p + 1) and *--p too, so there the formatting has to be closed.
const formatting = /(?:[*_]|==|~~(?!~))/.source, closed = /(?=[^\n]*[^\s*_=~](?:[*_]+|==|~~)(?:[\s.,;:!?…—"”’]|$))/.source
const tab = new Anchored(new RegExp(indent + '(?:[\\p{Pd}(]|' + formatting + '*(?:' + /[\p{L}\p{N}\p{Pi}\p{Pf}"'„‚¿¡…–—―]|\.{2,}/u.source + ')|' +
  formatting + '+[(-]' + closed + ')', 'u'))
const tabbed = (src: string) => (rules < 3 ? formerTab : tab).test(src)
// "[Anne]: Goodbye." is dialogue, not a link definition. An address has a
// slash, a hash, a scheme such as mailto: or a dot inside a name.
export const address = /[/#]|^<?[a-z][a-z\d+.-]+:[^\s>]|[\p{L}\p{N}_-]\.\p{L}{2}|@/iu
// "Yes/no." and "#tired." are dialogue, because an address
// rarely ends like a sentence.
const sentence = /[.!?…][”’"')]*$/, site = /^<?(?:[a-z][a-z\d+.-]+:\/\/|mailto:|www\.|\.{0,2}\/)/i
// So are "yes/no" and "24/7", which have a slash but no address around it.
const choice = /^[\p{L}\p{M}\p{N}]+(?:\/[\p{L}\p{M}\p{N}]+)+$/u
const formerReply = /^[^:/#<>]+[.!?…]$/u
function spoken(src: string) {
  const match = gfm.def.exec(src)
  if (!match || match[1]?.startsWith('^')) return false
  const words = match[2] ?? ''
  return former ? !match[3] && formerReply.test(words) : !address.test(words) || choice.test(words) || sentence.test(words) && !site.test(words)
}
// "~~~ Three days later ~~~" is a divider, and so is a phrase after tildes
// that nothing closes. Either would turn the rest of the chapter into code.
const divider = new Anchored(/^ {0,3}~{3,}[ \t]*[^\s~](?:[^\n]*~[ \t]*(?:\n|$)|(?![^]*\n {0,3}~{3,}[ \t]*(?:\n|$))[^\n]*?[ \t]\S)/)
const spanStart = /[*_~`\[]/
const openMark = (tokens: Token[]): boolean => tokens.some(token =>
  'tokens' in token && token.tokens ? openMark(token.tokens) : /[*_]/.test(token.raw))
class ManuscriptTokenizer extends Tokenizer {
  private scenes = former ? formerBreaks : sceneBreaks

  override heading(src: string) {
    if (!this.scenes.blocks.hr.test(src)) return super.heading(src)
  }

  override fences(src: string) {
    if (former || !divider.test(src)) return super.fences(src)
  }

  override def(src: string) {
    if (former || !spoken(src)) return super.def(src)
  }

  // A straight quote after a bare address isn't part of it. Neither is a curly one.
  override url(src: string) {
    const link = super.url(src), end = former || !link ? -1 : link.raw.search(/[“”„«»]|[‘’‚](?![\p{L}\p{N}])/u)
    return end < 0 ? link : super.url(src.slice(0, end))
  }

  // Indented code cannot interrupt a paragraph. An ornament can end it
  // (including a lazy quote), but after a blank line it's genuine code.
  override code(src: string) {
    const last = this.lexer.state.lastToken?.type
    if (!former && tabbed(src)) return
    if ((last === 'paragraph' || last === 'text' || last === 'blockquote') && this.scenes.indented.test(src)) return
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
    // Older drafts keep dialogue after a decorative line in its paragraph.
    if (spoken(src.slice(rule.raw.length + 1))) return
    if (!spanStart.test(last.text) || /^\n?$|^\n[ \t]*\n/.test(src.slice(rule.raw.length))) return rule
    // Emphasis that's closed before the ornament can't cross it. Otherwise
    // read on, which can mean the rest of a chapter without blank lines.
    if (!/[~`\[<\\]/.test(last.text) && !openMark(this.lexer.inlineTokens(last.text))) return rule
    const rest = gfm.paragraph.exec(src)?.[0]
    if (rest?.includes('\n')) {
      // Forward references are resolved only after the block pass. Keep
      // the label together until the inline lexer has those definitions.
      if (last.text.lastIndexOf('[') > last.text.lastIndexOf(']') && rest.includes(']')) return
      if (!this.breaks(last.text + '\n' + rest).includes(last.text.length + 1)) return
    }
    return rule
  }

  // Marked's rule steps through each paragraph by character, and WebKit is
  // slow at that. Only a line of equals signs further on can need it.
  override lheading(src: string) {
    if ((this.lexer as ManuscriptLexer).next('underline', src) === Infinity) return
    const {block} = this.rules
    const rule = this.lexer.state.lastToken?.type === 'def' ? block.lheadingAfterDef : block.lheading
    const [raw = '', title] = rule.exec(src) ?? []
    // A line of dashes under a paragraph is a scene break, or one being
    // typed. It must never turn the paragraph above into a heading.
    if (!title || /\n[ \t]*-+[ \t]*\n*$/.test(raw)) return
    const {inner, blocks} = this.scenes
    if (inner.test(title) && (!spanStart.test(title) || this.breaks(title).some(at => blocks.hr.test(title.slice(at))))) return
    return super.lheading(src)
  }
}

const marks = {underline:/\n {0,3}=+[ \t]*(?:\n|$)/, note:/\n {0,3}\[\^[^\s\]]+\]:/, highlight:/==/}

// Marked calls back into these methods to parse nested constructs. Stop
// before it can overflow the stack or build an unsafe tree for a renderer.
class ManuscriptLexer extends Lexer {
  definitions?: Definitions
  lookups?: Set<string>
  private depth = 0
  // Marked asks for the next title and note at each paragraph, and for the
  // next highlight at each line or word. Remember where it is in the source
  // being read, instead of searching all that is left of it every time.
  private ahead: {source: string, found: {[kind in keyof typeof marks]?: number}} = {source:'', found:{}}
  next(kind: keyof typeof marks, rest: string) {
    const {source, found} = this.ahead, from = source.length - rest.length
    let at = found[kind] ?? -1
    if (at < from) {
      const next = rest.search(marks[kind])
      at = found[kind] = next < 0 ? Infinity : from + next
    }
    return at - from
  }
  private nested(src: string, tokens: Token[], parse: () => Token[]): Token[] {
    if (this.depth >= 64) throw new RangeError('Deep Markdown nesting')
    const outer = this.ahead
    this.ahead = {source:src, found:{}}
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
    } finally {
      this.depth--
      this.ahead = outer
    }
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
    supply(links, this.definitions)
    return result
  }
}
function supply(links: TokensList['links'], definitions?: Definitions) {
  for (const [id, def] of definitions ?? []) if (def.link) links[id] ??= def.link
  return links
}

function tokenize(text: string, inline: boolean, definitions?: Definitions, lookups?: Set<string>): Token[] {
  const parser = !inline && text.includes('[^') ? withNotes : grammar
  const lexer = new ManuscriptLexer({...parser.defaults, tokenizer:new ManuscriptTokenizer(), breaks: !inline})
  const rules = lexer.tokenizer.rules
  if (!inline) {
    const {blocks, item} = former ? formerBreaks : sceneBreaks
    rules.block = {...gfm, ...blocks, lheading, lheadingAfterDef, list}
    rules.other = {...others, listItemRegex:bullet => listRule(other.listItemRegex(bullet)),
      hrRegex:indent => item(Math.min(3, indent - 1))}
  }
  const angle = former ? comment : proseAngle
  if (text.includes('<') && angle.test(text)) {
    const {block, inline:spans} = rules
    rules.block = {...block, html:new Anchored(proseRule(block.html, angle)), ...!inline && !former ? unbrokenBlocks : {}}
    rules.inline = {...spans, tag:proseRule(spans.tag, angle), blockSkip:proseRule(spans.blockSkip, angle)}
  }
  lexer.definitions = definitions
  if (inline) return lexer.inlineTokens(text)
  lexer.lookups = lookups
  const links = lexer.tokens.links, tokens = lexer.lex(text)
  tokens.links = links
  return tokens
}
export const inlineTokens = (source: string) => tokenize(source, true)

// Painting the editor and counting its prose happen in the same input event,
// in separate listeners. The count can also parse a paragraph on its own.
interface Lexed { source: string, definitions?: Definitions, tokens: Token[], lookups?: Set<string>, exact?: boolean, reused?: Reused }
// The tokens a chapter was put together from, with the offsets of the new ones.
interface Reused { tokens: Token[], start: number, end: number, part: string, middle: Token[] }
let recent: Lexed[] = []
// The last long text stays until the next one, which is most often the same
// chapter with one more letter.
let latest: Lexed | undefined
const long = 2000

// A blank line after a paragraph, a heading, a scene break or a quote ends it,
// whatever follows. After an edit, parse only from the last such line before it to the
// first one after it, and keep the other tokens. Brackets, tags and carriage
// returns can change text further away, and so can a line of tildes that closes
// an earlier one, so a chapter with any is read in full.
const distant = (text: string) => ['[', '<', '\r', '~~~'].some(mark => text.includes(mark))
const settled = (tokens: Token[], i: number) =>
  tokens[i]?.type === 'space' && /^(?:paragraph|heading|hr|blockquote)$/.test(tokens[i - 1]?.type ?? '')
function reparse(source: string, definitions?: Definitions): Omit<Lexed, 'source'> | undefined {
  if (!latest) return
  const {source:old, tokens, exact} = latest, {head, tail} = sameEnds(old, source), shift = source.length - old.length
  if (!exact && distant(old) || distant(source.slice(Math.max(0, head - 2), source.length - tail + 2))) return
  let at = 0, start = 0, first = 0, end = 0, rest = 0
  for (const [i, token] of tokens.entries()) {
    // The offsets only hold if the tokens spell out the source.
    if (!exact && !old.startsWith(token.raw, at)) return
    const from = at
    at += token.raw.length
    if (!settled(tokens, i)) continue
    // The edit can make the blank line longer or indent the line after it, and
    // spaces at the end of the chapter can turn into the start of a paragraph.
    if (at <= head && /^\n\S/.test(source.slice(at - 1, at + 1))) { start = at; first = i + 1 }
    else if (!end && from >= old.length - tail && at < old.length) { end = at; rest = i + 1 }
  }
  if (at !== old.length || !start && !end) return
  if (!end) { end = old.length; rest = tokens.length }
  // A slice keeps the whole text it is from in memory, and tokens are slices.
  // Only a join makes a copy in WebKit. Without one, each paragraph edited in
  // a long chapter would hold another version of all of it.
  const part = [source.slice(start, end + shift), ''].join(' ').slice(0, -1), middle = tokenize(part, false)
  // A block opened by the edit can run on, and nesting too deep to read
  // leaves the whole chapter as plain text.
  if (rest < tokens.length && !settled(middle, middle.length - 1) || middle.some(token => token.type === 'literal') ||
      middle.map(token => token.raw).join('') !== part) return
  const all = [...tokens.slice(0, first), ...middle, ...tokens.slice(rest)]
  return {definitions, tokens:Object.assign(all, {links:supply(Object.create(null), definitions)}), exact:true,
    reused:{tokens, start, end:rest < tokens.length ? end + shift : Infinity, part, middle}}
}

export function lexSource(source: string, definitions?: Definitions): Lexed {
  if (!definitions?.size) definitions = undefined
  const known = recent.find(item => item.source === source && item.definitions === definitions)
  if (known) return known
  if (!recent.length) setTimeout(() => { recent = [] })
  const lookups = source.includes('[') ? new Set<string>() : undefined
  const item: Lexed = {source, ...source.length > long && reparse(source, definitions) ||
    {definitions, tokens:tokenize(source, false, definitions, lookups), lookups}}
  if (source.length > long) latest = item
  recent = [item, ...recent.slice(0, 3)]
  return item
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

// Other readers hide these brackets and renumber dates. Escape only in the
// exported copy, keeping literal code and the original block boundaries.
const numberPrefix = /^\s*\d{4,}[.)](?=[ \t]|$)/
const underline = /^ {0,3}(?:=+|-+)[ \t]*(?:\n|$)/
const anyScene = new RegExp('^[ \\t>]*' + ornament.source + '$', 'mu')
export function exportMarkdown(source: string, edits?: Correction[]) {
  const angle = former ? comment : proseAngle, angles = new RegExp(angle, 'g'), comments = angle.test(source)
  if (!comments && !/\d{4}[.)]/.test(source) && !source.includes('|') &&
      (former || !source.includes(']:') && !/^[ >]*\t/m.test(source) && !anyScene.test(source) &&
        !/^[ \t>]*~~~/m.test(source) && !/[^\r\n]\r?\n[ \t>]*-+[ \t]*\r?(?:\n|$)/.test(source))) return source
  const code = new Set<string>(), separate = new Set<number>(), dividers = new Set<number>(), bare = new Set<number>()
  const dates = new Set<number>(), underlines = new Set<number>(), tabs = new Set<number>(), replies = new Set<number>(), tildes = new Set<number>()
  // Marked strips list and quote prefixes, so tag each opener with its
  // original row and column before descending into the parsed blocks.
  const parts = source.split(/(\r\n?|\n)/)
  const tag = (row: number, at: number) => parts[row * 2]?.startsWith('<!--', at) ? `<!--${row}:${at} ` : `<w${row}-${at} `
  const tagged = comments ? parts.map((line, i) => line.replace(angles, (_, at: number) => tag(i / 2, at)).replace(/(<!--\d+:\d+ )!--/g, '$1')).join('') : source
  const tokens = lexMarkdown(tagged)
  if (comments) withNotes.walkTokens(tokens, token => {
    if (token.type === 'code' || token.type === 'codespan') {
      for (const m of token.raw.matchAll(/<(?:!--|w)\d+[:-]\d+ /g)) code.add(m[0])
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
      // A note ends with its line here. Elsewhere it would absorb the next one.
      if (!former && blocks === tokens && token.type === 'definition' && !token.raw.endsWith('\n\n') &&
          next?.type === 'paragraph' && !underline.test(next.raw.replace('\\', ''))) separate.add(after)
      // Elsewhere a lone # is an empty heading, a lone * an empty bullet, and
      // an ornament touching the prose becomes part of its paragraph.
      if (!former && token.type === 'hr' && !gfm.hr.test(token.raw)) {
        if (/^\s*(?:#[# \t]*|\*)\s*$/.test(token.raw)) bare.add(first)
        // Four spaces after a blank line would turn the ornament into code.
        if (index && blocks[index - 1]?.type !== 'space' && !/^(?: {4}| {0,3}\t)/.test(token.raw)) separate.add(first)
        if (blocks[index + 1] && blocks[index + 1]?.type !== 'space') separate.add(after)
      }
      if ((token.type === 'heading' || token.type === 'table') && numberPrefix.test(raw[0] ?? '')) {
        dates.add(first)
        if (followsContainer) separate.add(first)
      }
      if (!former && token.type !== 'def' && spoken(token.raw.replace(/<w\d+-\d+ /g, '<'))) replies.add(first)
      if (token.type !== 'paragraph' && token.type !== 'text') continue
      // Everywhere else a divider made of tildes opens a block of code.
      if (!former) for (const [i, line] of raw.entries()) if (/^ {0,3}~~~/.test(line)) tildes.add(first + i)
      // Tight lists use text tokens. Only a real line break starts a new
      // prose line, never a newline inside a code span or link destination.
      if (!former && tabbed(token.raw)) tabs.add(first)
      let row = first, leading = true, dated = tabs.has(first)
      for (const part of token.tokens ?? []) {
        if (leading && part.type === 'text') {
          const line = raw[row - first] ?? ''
          if (numberPrefix.test(line)) {
            dates.add(row)
            dated = true
          }
          // Other readers take a line of just dashes for a Setext underline.
          if ((former ? dated : row > first) && underline.test(line)) underlines.add(row)
        }
        leading = part.type === 'br'
        if (part.raw.includes('\n')) row += part.raw.split('\n').length - 1
      }
      // A scene break right under prose would make it a heading elsewhere.
      if (!former && next?.type === 'hr' && /^ {0,3}---/.test(next.raw)) dividers.add(after)
      const opener = /^ {0,3}<!--\d+:\d+ /m.exec(token.raw)
      const escaped = opener && !code.has(opener[0].trimStart())
      if (!escaped && !dated) continue
      if (followsContainer && (opener?.index === 0 || dates.has(first) || tabs.has(first))) separate.add(first)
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
    if (dividers.has(row) && line.includes('---')) return line.replace('---', (s, at: number) => replace(at, s, '- - -'))
    if (tildes.has(row)) return line.replace('~~~', (s, at: number) => replace(at, '', '\\') + s)
    if (underlines.has(row)) return line.replace(/[=-]/, (s, at: number) => replace(at, '', '\\') + s)
    const prefix = separate.has(row) ? (line.match(/^[ \t>]*/)?.[0].trimEnd() ?? '') + (parts[i - 1] ?? '\n') : ''
    if (prefix) replace(0, '', prefix)
    if (bare.has(row)) return prefix + line.replace(/(?:#[# \t]*|\*[ \t]*)$/, (s, at: number) => replace(at, s, '***'))
    // Other readers print a tabbed paragraph as code.
    const [tab = '', quote = ''] = tabs.has(row) ? /^((?: {0,3}> ?)*)[ \t]*/.exec(line) ?? [] : []
    if (tab !== quote) replace(quote.length, tab.slice(quote.length), '')
    // They would hide the whole line of a reply as a definition.
    let date = dates.has(row), reply = replies.has(row)
    const escaped = line.replace(date ? new RegExp(angle.source + '|(?<!\\d)\\d{4,}[.)]', 'g') :
      reply ? new RegExp(angle.source + '|\\]:', 'g') : angles, (raw, at: number) => {
      if (raw === ']:') {
        if (!reply) return raw
        reply = false
        return ']' + replace(at + 1, '', '\\') + ':'
      }
      if (raw !== '<') {
        if (!date) return raw
        date = false
        return raw.slice(0, -1) + replace(at + raw.length - 1, '', '\\') + raw.slice(-1)
      }
      let start = at
      while (line[start - 1] === '\\') start--
      if (code.has(tag(row, at)) || (at - start) % 2) return raw
      return replace(at, '<', '&lt;')
    })
    return prefix + quote + escaped.slice(tab.length)
  }).join('')
}

// A single Return starts a new paragraph here. Other readers join the two
// lines unless the first one ends in two spaces. Leave a line of bare markers
// alone, since a # with a space after it would start a heading.
const words = /[^\s>#*+\\-]|--/
const softEnd = /(?: {2})+(?=(?:\r\n?|\n)(?:[^\r\n]|$)|$)(?<=(?:[^\s>#*+\\-]|--)[^\r\n]*)|\r\n?/g
export function softBreaks(source: string, edits?: Correction[]) {
  let removed = 0
  return source.replace(former ? /\r\n?/g : softEnd, (raw, at: number) => {
    const kept = raw.startsWith(' ') ? '' : '\n'
    edits?.push([at - removed, kept.length, raw])
    removed += raw.length - kept.length
    return kept
  })
}
export function hardBreaks(source: string) {
  if (former || !/[^\r\n]\r?\n[^\r\n]/.test(source)) return source
  const rows = new Set<number>()
  function inline(tokens: Token[], row: number) {
    for (const token of tokens) {
      if (token.type === 'br' && /^ ?\n/.test(token.raw)) rows.add(row)
      else if ('tokens' in token && token.tokens) inline(token.tokens, row)
      row += token.raw.split('\n').length - 1
    }
  }
  function visit(blocks: Token[], start = 0) {
    for (const {token, first} of blockRows(blocks, start)) {
      if (token.type === 'list') visit(token.items, first)
      else if (token.type === 'list_item' || token.type === 'blockquote') visit(token.tokens ?? [], first)
      else if (token.type === 'paragraph' || token.type === 'text') inline(token.tokens ?? [], first)
    }
  }
  visit(lexMarkdown(source))
  return source.split(/(\r\n?|\n)/).map((line, i, all) => rows.has(i / 2) && words.test(line) && all[i + 2]?.trim() ? line + '  ' : line).join('')
}

export { combineChapters } from './references.ts'

const rawTags = new Set(['p','br','strong','em','del','code','pre','h1','h2','h3','h4',
  'blockquote','ul','ol','li','hr','table','thead','tbody','th','tr','td'])

const htmlTag = proseRule(Lexer.rules.inline.normal.tag), formerTag = proseRule(Lexer.rules.inline.normal.tag, comment)

// HTML blocks may contain several tags and intervening prose. Preserve
// the exact tag text only in the editable source.
function scanHtml(text: string, write: (s: string) => void, markup: (tag: string) => void) {
  let pos = 0
  while (pos < text.length) {
    const at = text.indexOf('<', pos)
    if (at < 0) break
    write(text.slice(pos, at))
    const tag = (former ? formerTag : htmlTag).exec(text.slice(at))?.[0]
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

// Number the notes across the whole document while each chapter is rendered.
function renderer(reference: (id: string) => string, look?: Look) {
  return new Marked({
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
        return escape(token.type === 'text' ? decodeProse(token.text) : token.text).replace(pastedBreak, '<br>')
      },
      image({tokens}) { return this.parser.parseInline(tokens) },
      // Encode the mark until sanitize has checked the page around it.
      hr({raw}) {
        const mark = look && breakMark(raw, look)
        return mark === undefined ? '<hr>\n' : '<hr data-mark="' + encodeURIComponent(mark) + '">\n'
      },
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
        const id = look?.places && manuscriptOf(href)
        if (id) return `<span class="link" role="link" tabindex="0" data-manuscript="${id}">${label}</span>`
        return safeLink(href) ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label
      },
    },
  })
}

export function renderMarkdown(text: string | string[], look?: Look): string {
  const {chapters, reference, endnotes} = parseDocument(text)
  const reader = renderer(reference, look)
  const body = reader.parser(chapters.flat())
  const items = endnotes().map(tokens => '<li>' + Parser.parseInline(tokens, reader.defaults) + '</li>')
  if (!items.length) return body
  return body + '<ol class="footnotes">' + items.join('') + '</ol>'
}

// The same HTML with the chapters and notes apart, for typeset exports.
export function renderChapters(texts: string[], look: Look = {}) {
  const {chapters, reference, endnotes} = parseDocument(texts)
  const reader = renderer(reference, look)
  const bodies = chapters.map((tokens, i) => {
    try { return sanitize(reader.parser(tokens)) }
    catch (error) {
      if (!(error instanceof RangeError)) throw error
      return sanitize('<p>' + escape(texts[i] ?? '') + '</p>')
    }
  })
  return {bodies, notes:endnotes().map(tokens => sanitize(Parser.parseInline(tokens, reader.defaults)))}
}

function sanitize(html: string) {
  const attrs = ['target','rel','class','align','start','value','type','disabled','checked','aria-label','dir','data-mark','role','tabindex','data-manuscript']
  // The renderer escapes prose and discards authored attributes. Give
  // each text block its own base direction, including raw HTML blocks.
  html = html.replace(pastedBreak, '\n').replace(/<(p|h[1-6]|li|td|th|pre)(?=[ >])/g, '<$1 dir="auto"')
  return purify.sanitize(html, {
    ALLOWED_TAGS: [...rawTags,'mark','a','sup','span','h5','h6','input'],
    ALLOWED_ATTR: ['href', ...attrs], ADD_URI_SAFE_ATTR: attrs,
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
    ALLOW_ARIA_ATTR: false, ALLOW_DATA_ATTR: false,
  }).replace(/<hr data-mark="([^"]*)">/g, (_, mark: string) => '<hr data-mark="' + escape(decodeURIComponent(mark)) + '">')
}

// Pages for reading pass a look, so that breaks get their marks. The
// clipboard doesn't, since other apps expect a plain rule.
export function markdown(text: string | string[], look?: Look) {
  try { return sanitize(renderMarkdown(text, look)) }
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
export function readingPage(title: string, text: string | string[], only?: number, script?: string, look: Look = {}) {
  if (script !== undefined) return {name:title, heading:escape(title), body:script, html:() => pageHtml(escape(title), escape(title), script)}
  let name = title, heading = escape(title)
  const source = typeof text === 'string' ? text :
    only === undefined ? ['# ' + headingTitle(title), ...text] : chapterMarkdown(text, only)
  let body = markdown(source, look)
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
hr[data-mark]{border:0;height:auto;min-height:1.65em;margin:1em 0;overflow:visible;text-align:center}hr[data-mark]::before{content:attr(data-mark)}
h4{font-size:1.08em}h5{font-size:1em}h6{font-size:.94em}
a{color:#236e50}mark{color:inherit;background:#d5eedf;print-color-adjust:exact}
blockquote{border-inline-start:2px solid #b3daca;padding-inline-start:1em}
ul,ol{padding:0}li{margin-inline-start:40px;text-align:start}
:is(blockquote,li):has(>:first-child:dir(rtl)){direction:rtl}
pre{white-space:pre-wrap}code{font-size:.87em}
:is(.slug,.action,.cue,.paren,.speech,.shift,.center){font-family:'Courier New',monospace;font-size:1rem;margin:1em 0 0}
.slug,.cue{text-transform:uppercase;break-after:avoid}.slug{font-weight:bold}.cue{margin-inline-start:36%}.paren{margin:0;margin-inline:26% 30%}.speech{margin:0;margin-inline:16% 24%}.shift{text-align:right}.center{text-align:center}.joined{margin-top:0}
table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:.3em .6em}
@media screen{table{display:block;max-width:100%;overflow-x:auto}}
ul>li:has(>input,>p>input){list-style:none}li:has(>input:checked,>p>input:checked){color:#686e66}
ol:has(>li>.marker)>li{margin-inline-start:3em}
li:has(>.marker){list-style:none;position:relative}
li>.marker{position:absolute;inset-inline-end:100%;padding-inline-end:.32em;white-space:nowrap}
.footnotes{border-top:1px solid #bbb;margin-top:2em;padding-top:1em;font-size:.9em}
@media print{body{max-width:none;font-size:12pt;margin:0;orphans:2;widows:2}
hr.page{border:0;margin:0;break-after:page}
:is(.slug,.action,.cue,.paren,.speech,.shift,.center){line-height:1}
:is(h1,h2,h3,h4,h5,h6,.slug,.cue,.paren){break-inside:avoid}
:is(h1,h2,h3,h4,h5,h6,.slug,.cue,.paren)::after{content:'';display:block}
:is(h1,h2,h3,h4,h5,h6)::after{height:calc(1.2em + 5.3rem);margin-bottom:calc(-1.2em - 5.3rem)}
.cue::after{height:4.2em;margin-bottom:-4.2em}.paren::after{height:2.2em;margin-bottom:-2.2em}.slug::after{height:6.4em;margin-bottom:-6.4em}
:is(h1,h2,h3,h4,h5,h6,.slug,.cue,.paren):last-child::after{content:none}}
</style></head>
<body><h1 dir="auto">${heading}</h1>${body}</body></html>`
}
