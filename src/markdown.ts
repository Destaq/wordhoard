import { Lexer, Marked, Parser } from './vendor/marked.esm.ts'
import type { Token, TokenizerAndRendererExtension, TokensList } from './vendor/marked.esm.ts'
import purify from './vendor/purify.es.mts'
import { decodeHTMLStrict } from './vendor/entities/decode.ts'
import { bookDefinitions, manuscriptChapters, type Definitions } from './references.ts'

export const decodeProse = (text: string) => text.includes('&') ? decodeHTMLStrict(text) : text

// Don't resolve relative addresses against the journal's http or wordhoard origin.
export function safeLink(url: string) {
  if (!/^https?:\/\/[^/]/i.test(url) || /[\p{Cc}\s<>"\\]/u.test(url)) return false
  try {
    return !!new URL(url).hostname
  } catch { return false }
}

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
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

// Marked calls back into these methods to parse nested constructs. Stop
// before it can overflow the stack or build an unsafe tree for a renderer.
class ManuscriptLexer extends Lexer {
  definitions?: Definitions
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
    if (tokens === this.tokens && this.definitions) {
      for (const [id, def] of this.definitions) if (def.link) this.tokens.links[id] ??= def.link
    }
    return result
  }
}

function tokenize(text: string, inline: boolean, definitions?: Definitions): Token[] {
  const rules = !inline && text.includes('[^') ? withNotes : grammar
  const lexer = new ManuscriptLexer({...rules.defaults, breaks: !inline})
  if (text.includes('<!--')) {
    const grammar = lexer.tokenizer.rules
    grammar.block = {...grammar.block, html:proseRule(grammar.block.html)}
    grammar.inline = {...grammar.inline, tag:proseRule(grammar.inline.tag), blockSkip:proseRule(grammar.inline.blockSkip)}
  }
  lexer.definitions = definitions
  return inline ? lexer.inlineTokens(text) : lexer.lex(text)
}
export const inlineTokens = (source: string) => tokenize(source, true)

// Painting the editor and counting its prose happen in the same input event.
let recent: {source: string, definitions?: Definitions, tokens: Token[]} | undefined
export function lexMarkdown(source: string, definitions?: Definitions) {
  if (recent?.source === source && recent.definitions === definitions) return recent.tokens
  if (!recent) queueMicrotask(() => { recent = undefined })
  const tokens = tokenize(source, false, definitions)
  recent = {source, definitions, tokens}
  return tokens
}

// Other Markdown readers would hide this text. Code already displays
// it literally, so leave the source of code examples unchanged.
export function exportMarkdown(source: string) {
  if (!source.includes('<!--')) return source
  const code = new Set<number>()
  const tagged = source.replace(/<!--/g, (_, at: number) => '<!--' + at + ' ')
  withNotes.walkTokens(lexMarkdown(tagged), token => {
    if (token.type === 'code' || token.type === 'codespan') {
      for (const m of token.raw.matchAll(/<!--(\d+) /g)) code.add(Number(m[1]))
    }
  })
  return source.replace(/<!--/g, (raw, at: number) => {
    let start = at
    while (source[start - 1] === '\\') start--
    return code.has(at) || (at - start) % 2 ? raw : '&lt;!--'
  })
}

export { combineChapters } from './references.ts'

const rawTags = new Set(['p','br','strong','em','del','code','pre','h1','h2','h3','h4',
  'blockquote','ul','ol','li','hr','table','thead','tbody','th','tr','td'])

const htmlTag = proseRule(Lexer.rules.inline.normal.tag)

// HTML blocks may contain several tags and intervening prose. Preserve
// the exact tag text only in the editable source.
export function htmlParts(text: string, write: (s: string) => string, markup: (tag: string) => string) {
  let out = '', pos = 0
  while (pos < text.length) {
    const at = text.indexOf('<', pos)
    if (at < 0) break
    out += write(text.slice(pos, at))
    const tag = htmlTag.exec(text.slice(at))?.[0]
    if (!tag) {
      out += write('<')
      pos = at + 1
      continue
    }
    pos = at + tag.length
    out += markup(tag)
  }
  return out + write(text.slice(pos))
}

// Only emit known tag names, never attributes or raw text from the source.
export function safeHtml(text: string, plain = false) {
  return htmlParts(text, s => plain ? decodeProse(s) : escape(decodeProse(s)), tag => {
    const match = /^<(\/?)([a-z0-9-]+)/i.exec(tag), name = match?.[2]?.toLowerCase()
    if (!name || !rawTags.has(name)) return ''
    if (!plain) return '<' + match?.[1] + name + '>'
    return name === 'br' || name === 'hr' || (match?.[1] && !['strong','em','del','code'].includes(name)) ? '\n' : ''
  })
}

// The block lexer finds definitions first, then the renderer numbers them in
// order of first use. Keep both maps private to this document.
export function renderMarkdown(text: string | string[]): string {
  // Parse chapters separately so an unfinished fence cannot swallow the
  // next chapter. The book shares destinations and one set of endnotes.
  const chapters = Array.isArray(text) ? manuscriptChapters(text) : [text]
  const definitions = chapters.length > 1 ? bookDefinitions(chapters) : undefined
  const tokens = chapters.flatMap(chapter => lexMarkdown(chapter, definitions))
  const notes = new Map<string, Token[]>(), numbers = new Map<string, number>()
  withNotes.walkTokens(tokens, token => {
    if (token.type === 'definition') notes.set(token.text, token.tokens ?? [])
  })
  const reader = new Marked({
    breaks: true,
    extensions: [...syntax, definition, {
      name: 'footnote',
      renderer({raw}) {
        const id = raw.slice(2, -1)
        if (notes.has(id) && !numbers.has(id)) numbers.set(id, numbers.size + 1)
        return '<sup>' + (numbers.get(id) ?? escape(id)) + '</sup>'
      },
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
      checkbox({checked}) { return `<input type="checkbox" aria-label="Task" disabled${checked ? ' checked' : ''}> ` },
      link({href, tokens}) {
        href = decodeProse(href)
        const label = this.parser.parseInline(tokens)
        return safeLink(href) ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label
      },
    },
  })
  const body = reader.parser(tokens)
  if (!notes.size) return body
  for (const id of notes.keys()) if (!numbers.has(id)) numbers.set(id, numbers.size + 1)
  const items = [...numbers.keys()].map(id => '<li>' + Parser.parseInline(notes.get(id) ?? [], reader.defaults) + '</li>')
  return body + '<ol class="footnotes">' + items.join('') + '</ol>'
}

function sanitize(html: string) {
  const attrs = ['target','rel','class','align','start','type','disabled','checked','aria-label']
  return purify.sanitize(html, {
    ALLOWED_TAGS: [...rawTags,'mark','a','sup','h5','h6','input'],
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

export function htmlDocument(title: string, text: string | string[]) {
  const name = escape(title)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name}</title>
<style>
body{margin:2em auto;padding:0 1em;max-width:65ch;font:1.2rem/1.65 Georgia,serif;color:#252924;overflow-wrap:anywhere}
h1,h2,h3,h4,h5,h6{line-height:1.25;break-after:avoid}
h4{font-size:1.08em}h5{font-size:1em}h6{font-size:.94em}
a{color:#236e50}mark{color:inherit;background:#d5eedf;print-color-adjust:exact}
blockquote{border-left:2px solid #b3daca;padding-left:1em}
pre{white-space:pre-wrap}code{font-size:.87em}
table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:.3em .6em}
@media screen{table{display:block;max-width:100%;overflow-x:auto}}
li:has(>input,>p>input){list-style:none}li:has(>input:checked,>p>input:checked){color:#686e66}
.footnotes{border-top:1px solid #bbb;margin-top:2em;padding-top:1em;font-size:.9em}
@media print{body{max-width:none;font-size:12pt;margin:0}}
</style></head>
<body><h1>${name}</h1>${markdown(text)}</body></html>`
}
