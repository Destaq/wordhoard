import { replaceMarkdown, unevenQuotes } from './editor.ts'
import { lexMarkdown } from './markdown.ts'
import { bodyText } from './prose.ts'
import { marksFor, quoteStyle } from './quotes.ts'
import { bookDefinitions, type Definitions } from './references.ts'
import { searchText } from './search-text.ts'
import type { Chapter, Project } from './types.ts'
import { walkTokens } from './vendor/marked.esm.ts'

export interface FindOptions { caseSensitive?: boolean, wholeWord?: boolean }
export interface Match { from: number, to: number, start: number, end: number, replacement?: string }

export function findMatches(view: ReturnType<typeof searchText>, query: string, options: FindOptions = {}) {
  if (!query) return []
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Beside words, straight and curly quotes are the same. On its own, a mark
  // may be the very kind the writer wants to replace.
  const literal = /[\p{L}\p{N}]/u.test(query) ? escaped.replace(/['‘’‚]/g, "['‘’‚]").replace(/["“”„]/g, '["“”„]')
    : escaped.replace(/['’]/g, "['’]")
  // A name should also match its possessive, but never the start of another
  // name, including one with a combining accent or a non-Latin letter.
  const letter = /[\p{L}\p{N}\p{M}\p{Pc}]/u.source
  const pattern = options.wholeWord ? '(?<!' + letter + ')' + literal + '(?!' + letter + ')' : literal
  const re = new RegExp(pattern, options.caseSensitive ? 'gu' : 'giu')
  const matches: Match[] = []
  let cell = 0
  for (let m = re.exec(view.text); m; m = re.exec(view.text)) {
    const from = m.index, to = from + m[0].length
    // Ignore a phrase spanning cells, then try again at the next cell.
    while ((view.cellBreaks[cell] ?? Infinity) < from) cell++
    const edge = view.cellBreaks[cell]
    if (edge !== undefined && edge < to) { re.lastIndex = edge + 1; continue }
    matches.push({from, to, ...view.sourceRange(from, to)})
  }
  return matches
}

// Emptying a styled label can retire the entire link, even though the
// remaining prose is correct. Check resolved targets, including references.
function links(text: string, definitions?: Definitions) {
  const targets: string[] = []
  if (text.includes('[')) walkTokens(lexMarkdown(text, definitions), token => {
    if (token.type === 'image' || token.type === 'link' && token.raw.startsWith('['))
      targets.push(JSON.stringify([token.type, token.href, token.title]))
  })
  return targets
}

// Matches and replacement strings are literal, including dollar signs. Work
// from the original offsets so a replacement can itself contain the query.
// The editor uses LF offsets for both the document and the returned caret.
export function replacementEdit(source: string, visible: string, matches: Match[], replacement: string, definitions?: Definitions) {
  const first = matches[0]
  if (!first) return {text:source, caret:0}
  if (matches.length * replacement.length > 16 * 1024 ** 2) throw Error('The result would exceed the text limit.')
  let at = 0, expected = ''
  for (const {from, to} of matches) {
    expected += visible.slice(at, from) + replacement
    at = to
  }
  expected += visible.slice(at)
  const before = links(source, definitions)
  const edit = source === visible
    ? {text:expected, caret:first.start + replacement.length}
    : replaceMarkdown(source, matches, replacement, definitions)
  const after = links(edit.text, definitions)
  if (before.length !== after.length || before.some((target, i) => target !== after[i]))
    throw Error('This replacement would change a link. Try a smaller selection.')
  // Structural punctuation can change the reading of adjacent prose. Refuse
  // an ambiguous edit rather than silently change words outside the matches.
  const result = bodyText(edit.text, definitions)
  const compact = (s: string) => s.replace(/\s+/g, ' ').trim()
  if (result !== expected && compact(result) !== compact(expected))
    throw Error('This replacement would change the surrounding Markdown. Try a smaller selection.')
  return edit
}

// Chapters outside the editor retain their original line endings.
export function replaceMatches(source: string, visible: string, matches: Match[], replacement: string, definitions?: Definitions) {
  const {text} = replacementEdit(source.replace(/\r\n?/g, '\n'), visible, matches, replacement, definitions)
  return withEndings(source, text)
}
function withEndings(source: string, text: string) {
  if (!source.includes('\r')) return text
  const endings = source.matchAll(/\r\n?|\n/g)
  return text.replace(/\n/g, () => endings.next().value?.[0] ?? '\n')
}

export interface ChapterChanges {
  chapter: Chapter
  visible: string
  matches: Match[]
  text: string
}

// Build the entire plan before presenting it. Save the exact text reviewed
// by the writer, with no second search over the live manuscript at commit.
export function manuscriptChanges(project: Project, query: string, replacement: string, options: FindOptions = {}) {
  const definitions = bookDefinitions(project.chapters.map(c => c.text))
  const changes: ChapterChanges[] = []
  for (const chapter of project.chapters) {
    const view = searchText(chapter.text, definitions)
    const matches = findMatches(view, query, options).filter(m => view.text.slice(m.from, m.to) !== replacement)
    if (!matches.length) continue
    const text = replaceMatches(chapter.text, view.text, matches, replacement, definitions)
    changes.push({chapter, visible:view.text, matches, text})
  }
  return changes
}

// Give every quote the same kind the writer types now, straight or curly.
// Code, links and measurements such as 6'2" keep theirs.
export function quoteChanges(project: Pick<Project, 'chapters'> & {kind?: Project['kind']}) {
  const texts = project.chapters.map(c => c.text), definitions = bookDefinitions(texts)
  const marks = quoteStyle() === 'straight' ? undefined : marksFor(texts)
  const changes: ChapterChanges[] = []
  for (const chapter of project.chapters) {
    const source = chapter.text.replace(/\r\n?/g, '\n')
    const found = unevenQuotes(source, marks, definitions, project.kind === 'script')
    if (!found.length) continue
    let text = '', at = 0
    for (const {start, end, replacement} of found) { text += source.slice(at, start) + replacement; at = end }
    // The preview shows the source, which also has the notes Find skips.
    const matches = found.map(m => ({...m, from:m.start, to:m.end}))
    changes.push({chapter, visible:source, matches, text:withEndings(chapter.text, text + source.slice(at))})
  }
  return changes
}
