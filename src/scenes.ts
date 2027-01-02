import { formatOf, isWhole } from './articles.ts'
import { blocks, inlineStyle } from './blocks.ts'
import { applySplit, plainWords } from './journal.ts'
import { breakMark, exportMarkdown, formerly, hardBreaks, headingTitle, isSceneBreak, lexMarkdown, orderedMarker, rules, softBreaks } from './markdown.ts'
import type { Manuscript } from './manuscript.ts'
import { withoutPlaces } from './places.ts'
import { bodyText, parsedTokens } from './prose.ts'
import { bare, isActHeading, scriptRows } from './script.ts'
import { searchText } from './search-text.ts'
import { beforeAppend, bookDefinitions, manuscriptChapters, splitSections, type Correction, type Definitions } from './references.ts'
import { isSceneMark, type Chapter, type Entry, type Project } from './types.ts'
import { Lexer, walkTokens, type Token } from './vendor/marked.esm.ts'

export interface Scene { start: number, title: string, words: number }
interface Span { open: string, close: string }
interface Section extends Scene, Span { from: number, to: number, prose: string, continuation: boolean }

export { isSceneBreak }

// The pieces a manuscript is kept in. Chapters and acts contain scenes. A
// short story has only scenes, and an article is usually in one piece.
type Look = Pick<Project, 'kind' | 'icon'>
const units = {book:'chapter', story:'scene', script:'act', article:'section'} as const
const formatNames = {book:'Book', story:'Short story', script:'Script', article:'Article'} as const
export const formatName = (project: Look) => formatNames[formatOf(project)]
export const unitOf = (project: Look) => units[formatOf(project)]
export const workOf = (project: Look) => formatOf(project) === 'article' ? 'article' : 'manuscript'
/** What the menus call the text that is open. */
export const textName = (project: Parameters<typeof isWhole>[0]) => isWhole(project) ? 'article' : unitOf(project)
export const unitTitle = (project: Look) => {
  const unit = unitOf(project)
  return unit.charAt(0).toUpperCase() + unit.slice(1)
}

// A line of dashes immediately after prose is a Setext underline in Markdown,
// but the editor displays it as a scene break. Give that break priority.
function heading(token: Token) {
  if (token.type !== 'heading') return ''
  if (isSceneBreak(token.raw.trimEnd().split('\n').at(-1) ?? '')) return ''
  const title = parsedTokens([token], false).trim().replace(/\s+/g, ' ')
  return title.slice(0, 250).replace(/[\uD800-\uDBFF]$/, '')
}

export function firstHeading(text: string, definitions?: Definitions) {
  if (!/^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:=+|-+)[ \t]*$)/m.test(text)) return ''
  for (const token of lexMarkdown(text, definitions)) {
    const title = heading(token)
    if (title) return title
  }
  return ''
}

// What a title can hold without losing more than its style.
const plainInline = new Set(['text', 'escape', 'strong', 'em', 'del', 'codespan', 'highlight', 'compound', 'literal'])
/**
 * The heading a page opens with, in the editor's coordinates. `next` is where the
 * stored text goes on below it. It is missing if the line can't become a title
 * without losing something, such as a link or a footnote.
 */
export function openingHeading(text: string) {
  const source = text.replace(/\r\n?/g, '\n')
  let start = 0
  for (const token of lexMarkdown(source)) {
    if (!token.raw.trim()) { start += token.raw.length; continue }
    const title = heading(token)
    if (!title || token.type !== 'heading') return
    const end = start + token.raw.trimEnd().length
    let whole = parsedTokens([token], false).trim().replace(/\s+/g, ' ') === title
    walkTokens(token.tokens ?? [], part => { whole &&= plainInline.has(part.type) })
    // The blank lines under it go too, but not the indentation after them.
    const lines = (/^.*(?:\n|$)/.exec(source.slice(end))?.[0].length ?? 0), rest = source.slice(end + lines)
    const next = end + lines + (/^(?:[ \t]*\n)+/.exec(rest)?.[0].length ?? (rest.trim() ? 0 : rest.length))
    return {title, start, end, ...(whole && {next:next < source.length ? lineAt(text, source.slice(0, next).split('\n').length - 1) : text.length})}
  }
}
// Where a line starts in a text with any line endings.
function lineAt(text: string, line: number) {
  const ends = /\r\n?|\n/g
  while (line--) ends.exec(text)
  return ends.lastIndex
}

function opening(prose: string) {
  const words = prose.split(/\s+/, 8)
  return words.slice(0, 7).join(' ') + (words.length > 7 ? '…' : '')
}

// A glyph such as ⁂ can sit on its own line inside a long italic passage.
// Use the original inline tokens to keep every resulting span balanced.
function spanningLines(tokens: Token[]) {
  const spans = new Map<number, Span>()
  function visit(tokens: Token[], line: number) {
    for (const token of tokens) {
      if (!token.raw.includes('\n')) continue
      const end = line + token.raw.split('\n').length - 1
      if (end > line + 1) {
        const style = inlineStyle(token) ?? ''
        const open = token.type === 'link' ? '[' : style
        const close = token.type === 'link' ? token.raw.slice(1 + token.text.length) : style
        if (open) for (let i = line + 1; i < end; i++) {
          const outer = spans.get(i)
          spans.set(i, {open:(outer?.open ?? '') + open, close:close + (outer?.close ?? '')})
        }
        if ('tokens' in token && token.tokens) visit(token.tokens, line)
      }
      line = end
    }
  }
  visit(tokens, 0)
  return spans
}

// A decorative line can divide one token. Slice the original visible
// prose so "[Anne]: Goodbye." stays dialogue in the outline.
function passageReader(token: Token) {
  const positions: number[] = []
  const prose = parsedTokens([token], false, token.raw, positions)
  let at = 0
  return (end: number) => {
    const start = at
    while (at < prose.length && (positions[at] ?? at) < end) at++
    return prose.slice(start, at)
  }
}

// Work in the editor's LF-normalized UTF-16 coordinates. A scene starts
// after its marker, or on the heading itself. Retain definitions before a
// heading even though they don't contribute to its label or word count.
function sections(text: string, definitions?: Definitions) {
  const result: Section[] = []
  const local = text.includes(']:') ? bookDefinitions([text], definitions) : definitions
  const whole: Token[] = []
  let at = 0, from = 0, start = 0, title = '', open = '', continuation = false
  function cut(to: number, next: number, span?: Span) {
    const prose = parsedTokens(whole, false).trim()
    if (prose) {
      result.push({from, to, open, close:span?.close ?? '', prose, continuation,
        start, title:title || opening(prose), words:plainWords(prose).length})
      from = next
    } else if (from === start && whole.every(t => !t.raw.trim() || t.type === 'definition' || t.type === 'def')) {
      // splitSections recovers definitions between cuts. Keep other
      // invisible content (e.g. a lone footnote reference) with the prose.
      from = next
    }
    open = span?.open ?? ''
    start = next
    title = ''
    whole.length = 0
    continuation = false
  }
  for (const token of lexMarkdown(text, definitions)) {
    const label = heading(token)
    if (label) {
      cut(at, at)
      title = label
    }
    // A decorative glyph can be a line inside a single Markdown paragraph.
    // Fence contents, table cells and definitions are never boundaries.
    let read: ReturnType<typeof passageReader> | undefined
    if (['paragraph', 'hr', 'heading', 'list', 'blockquote'].includes(token.type)) {
      const lines = token.raw.split('\n')
      let pos = at, last = at, spans: Map<number, Span> | undefined
      let nested: ReturnType<typeof blocks> | undefined
      for (const [i, line] of lines.entries()) {
        const here = pos
        pos += line.length + 1
        if (!isSceneBreak(line)) continue
        if (token.type === 'list' || token.type === 'blockquote') nested ??= blocks(lines, local)
        if (nested?.[i]?.kind) continue
        if (token.type === 'paragraph') spans ??= spanningLines(token.tokens ?? [])
        read ??= passageReader(token)
        if (here > last) whole.push({type:'literal', raw:text.slice(last, here), text:read(here - at)})
        read(pos - at)
        cut(here, Math.min(pos, text.length), spans?.get(i))
        continuation = pos < at + token.raw.length
        last = pos
      }
      if (read && continuation) whole.push({type:'literal', raw:token.raw.slice(last - at), text:read(token.raw.length)})
    }
    if (!read) whole.push(token)
    at += token.raw.length
  }
  const pending = start > 0 && text[start - 1] === '\n' && !text.slice(start).trim() ? start : undefined
  cut(text.length, text.length)
  const last = result.at(-1)
  if (last && text.slice(from).trim()) last.to = text.length
  return {result, pending}
}

// A line such as INT. KITCHEN - DAY or SCENE 2 starts a scene in a script.
function scriptScenes(text: string, definitions?: Definitions): Scene[] {
  const lines = text.split('\n'), rows = scriptRows(lines), result: Scene[] = []
  let start = 0, at = 0, title = ''
  const add = (end: number) => {
    const prose = bodyText(text.slice(start, end), definitions).trim()
    if (prose) result.push({start, title:title || opening(prose), words:plainWords(prose).length})
  }
  for (const [i, line] of lines.entries()) {
    const row = rows[i]
    if (row?.kind === 'slug') {
      add(at)
      start = at
      title = bare(row).toUpperCase()
    }
    at += line.length + 1
  }
  add(text.length)
  return result.length ? result : [{start:0, title:'Scene 1', words:0}]
}

export function scenes(text: string, definitions?: Definitions, script = false, unit = 'Scene'): Scene[] {
  if (script) return scriptScenes(text.replace(/\r\n?/g, '\n'), definitions)
  const {result, pending} = sections(text.replace(/\r\n?/g, '\n'), definitions)
  const outline = result.map(({start, title, words}) => ({start, title, words}))
  // Enter on a final break immediately gives the new scene a destination.
  if (!outline.length || pending !== undefined) {
    outline.push({start:pending ?? 0, title:unit + ' ' + (outline.length + 1), words:0})
  }
  return outline
}

// The map skips empty scenes. Craft needs the same boundaries in editor
// coordinates, even when Markdown has consumed the marker or heading marks.
export function sceneLengths(text: string, definitions?: Definitions, script = false) {
  const list = scenes(text, definitions, script), lengths = list.map(scene => scene.words)
  // ACT ONE right above SCENE 1 isn't a scene of its own.
  if (script) for (const [i, {title, words}] of list.slice(0, -1).entries())
    if (isActHeading(title) && !isActHeading(list[i + 1]!.title) && plainWords(title).length === words) { lengths[i + 1]! += lengths[i]!; lengths[i] = 0 }
  return lengths.filter(Boolean)
}

export function chapterProse(text: string, definitions?: Definitions, script = false) {
  const source = text.replace(/\r\n?/g, '\n')
  const {text:body, sourceRange} = searchText(source, definitions)
  const breaks = (script ? scriptScenes(source, definitions) : sections(source, definitions).result).slice(1).map(scene => scene.start)
  return {source, sourceRange, body, breaks, script}
}
export type ChapterProse = ReturnType<typeof chapterProse>

export function* proseLines({source, sourceRange, body, breaks}: Pick<ChapterProse, 'source' | 'sourceRange' | 'body' | 'breaks'>) {
  let scene = 0
  for (const line of body.matchAll(/[^\n]+/g)) {
    // Marked may turn a tab into several spaces after a list marker.
    const at = line.index + Math.max(0, line[0].search(/\S/))
    const first = sourceRange(at, at + 1).start
    const from = source.lastIndexOf('\n', first - 1) + 1, end = source.indexOf('\n', first)
    while (scene < breaks.length && (breaks[scene] ?? 0) <= from) scene++
    yield {text:line[0], index:line.index, from, to:end < 0 ? source.length : end, scene}
  }
}

// A link across a break becomes two links. Compare each line of the
// label with its resolved destination. Shared notes can be copied to
// multiple chapters, so compare only the links in the body here.
function linkedLines(text: string, definitions: Definitions) {
  const lines: string[] = []
  const body = lexMarkdown(text, definitions).filter(t => t.type !== 'definition')
  walkTokens(body, token => {
    if (token.type !== 'link' && token.type !== 'image') return
    const raw = token.raw.split('\n')
    for (const [i, line] of parsedTokens([token], false).split('\n').entries()) {
      if (!isSceneBreak(raw[i] ?? '')) lines.push(JSON.stringify([line.trim(), token.type, token.href, token.title]))
    }
  })
  return lines
}

// The line that starts a scene in a story isn't kept in its text. Unless the
// writer has chosen a mark, keep the first ornament as the mark of the story.
function keepMark(project: Project, dividers: string) {
  if (project.kind !== 'story' || project.sceneBreak !== undefined) return
  const mark = dividers.split('\n').filter(isSceneBreak).map(line => breakMark(line)).find(isSceneMark)
  if (mark) project.sceneBreak = mark
}

// Apply to the staged copy of the manuscript. Keep the first chapter's
// identity and explicit title. Later chapters get their names from headings.
export function splitScenes(project: Project, chapter: Chapter, entry: Entry): Chapter[] {
  const index = project.chapters.indexOf(chapter)
  if (index < 0) return []
  const text = chapter.text.replace(/\r\n?/g, '\n')
  const others = project.chapters.filter(c => c !== chapter).map(c => c.text)
  const original = bookDefinitions(others)
  const {result} = sections(text, original)
  if (result.length < 2) return []
  const parts = splitSections(text, result, others).map((source, i) => {
    // A lone "2." after a decorative line is still prose in readers where
    // the ornament continues a paragraph. A cut would force a list there.
    const prior = result[i - 1]
    if (prior && orderedMarker(source)) {
      const divider = text.slice(prior.to, result[i]?.from)
      const first = lexMarkdown(source, original)[0]
      const gfm = Lexer.rules.block.gfm
      if (!gfm.hr.test(divider) && !gfm.heading.test(divider) && first?.type === 'list' && first.start !== 1 && first.items.length === 1)
        throw Error('Couldn’t split safely. Add a blank line before the numbered item or escape its marker.')
    }
    source = source.replace(/^\n+|\n+$/g, '')
    // Escape the colon only when the cut exposed a new definition. The
    // label may itself be a shortcut link, so keep its brackets intact.
    if (result[i]?.continuation && source.includes(']:') && lexMarkdown(source)[0]?.type === 'def')
      source = source.replace(']:', ']\\:')
    return {...(i ? {id:crypto.randomUUID(), title:''} : chapter), text:source}
  })
  // Reparse each standalone chapter before touching the manuscript or
  // ledger. The same words alone wouldn't catch lost punctuation.
  const definitions = bookDefinitions([...project.chapters.slice(0, index), ...parts, ...project.chapters.slice(index + 1)])
  const visible = (s: string) => s.trim().replace(/\s+/g, ' ')
  if (parts.some((part, i) => visible(bodyText(part.text, definitions)) !== visible(result[i]?.prose ?? '')))
    throw Error('Couldn’t split safely. Markdown would change the text. Check the lines beside the scene breaks.')
  const before = linkedLines(text, original), after = parts.flatMap(part => linkedLines(part.text, definitions))
  if (before.length !== after.length || before.some((link, i) => link !== after[i]))
    throw Error('Couldn’t split safely. Markdown would change a link. Check the lines beside the scene breaks.')
  applySplit(project, chapter, parts, result.map(scene => scene.start), entry)
  keepMark(project, result.slice(1).map((scene, i) => text.slice(result[i]?.to, scene.from)).join('\n'))
  project.chapters.splice(index, 1, ...parts)
  return parts
}

// Return after a typed break in a short story. Everything after the break
// becomes the next scene, and the marker itself goes. Earlier breaks, which
// may have come with an import, stay as they are.
export function breakAt(text: string, caret: number, definitions?: Definitions) {
  const end = caret - 1, start = text.lastIndexOf('\n', end - 1) + 1
  if (text[end] !== '\n' || !isSceneBreak(text.slice(start, end)) || !text.slice(0, start).trim()) return
  // A list, quotation, table or code block keeps its own lines.
  const row = blocks(text.split('\n'), definitions)[text.slice(0, start).split('\n').length - 1]
  if (row?.kind || row?.item || row?.quote || row?.definition) return
  return {start, end:caret}
}
export function startScene(project: Project, chapter: Chapter, entry: Entry, at: {start: number, end: number}) {
  const text = chapter.text.replace(/\r\n?/g, '\n')
  const before = text.slice(0, at.start).replace(/\n+$/, ''), rest = text.slice(at.end), after = rest.replace(/^\n+/, '')
  const next: Chapter = {id:crypto.randomUUID(), title:'', text:after}
  const parts = [{...chapter, text:before}, next]
  const definitions = bookDefinitions(project.chapters), index = project.chapters.indexOf(chapter)
  const split = bookDefinitions([...project.chapters.slice(0, index), ...parts, ...project.chapters.slice(index + 1)])
  const visible = (s: string) => s.trim().replace(/\s+/g, ' ')
  if (visible(parts.map(part => bodyText(part.text, split)).join(' ')) !==
      visible(bodyText(before, definitions) + ' ' + bodyText(after, definitions))) return
  applySplit(project, chapter, parts, [0, at.end + rest.length - after.length], entry)
  keepMark(project, text.slice(at.start, at.end))
  project.chapters.splice(index, 1, ...parts)
  return next
}

type Passage = Manuscript['chapters'][number]
const headings = new WeakMap<Passage,{text:string, title:string, defs?:Definitions}>()
const references = new WeakMap<Manuscript,{texts:string[], defs:Definitions}>()
function projectLinks(project: Manuscript) {
  const cached = references.get(project)
  if (cached?.texts.length === project.chapters.length && project.chapters.every((c,i) => c.text === cached.texts[i]))
    return cached.defs
  const texts = project.chapters.map(c => c.text), defs = bookDefinitions(texts)
  references.set(project, {texts, defs})
  return defs
}

// An empty title follows its first heading until explicitly renamed. Keep the
// derived name out of storage so subsequent edits still update it.
export function chapterTitle(project: Manuscript, chapter: Passage) {
  if (chapter.title) return chapter.title
  const defs = chapter.text.includes('[') ? projectLinks(project) : undefined
  let cached = headings.get(chapter)
  if (cached?.text !== chapter.text || cached.defs !== defs) {
    cached = {text:chapter.text, title:firstHeading(chapter.text, defs), defs}
    headings.set(chapter, cached)
  }
  return cached.title
}

export function chapterName(project: Manuscript, chapter: Passage) {
  // A heading further down an article isn't its name.
  if (isWhole(project)) return project.title
  return chapterTitle(project, chapter) || unitTitle(project) + ' ' + (project.chapters.indexOf(chapter) + 1)
}

// A leading ## can already serve as the chapter title. Every chapter
// gets a boundary, including a single chapter with an automatic title.
const openingTitle = /^(?:[ \t]*\r?\n)*## [ \t]*\S/
const anyTitle = /^((?:[ \t]*\r?\n)*)#{1,6}( +(?!#+[ \t]*\r?(?:\n|$))\S.*)/
function flatTitle(text: string, edits: Correction[]) {
  let removed = 0
  return text.replace(/[\r\n]+/g, (raw, at: number) => {
    edits.push([at - removed, 1, raw])
    removed += raw.length - 1
    return ' '
  })
}

// Undo has a part for each kind of change, then the number of the rules that
// wrote it. Without a number, a file follows the rules of version 1.0.7. The
// versions up to 1.1.0 know only 2, and lose the fewest marks if it stands last.
const numbers = ['', '', '/2', '/3/2']
interface Marked { label: string, kind: string, undo: string, body: string }
const undoList = (edits: Correction[]) => edits.map(([at, length, raw]) => at + ':' + length + ':' + encodeURIComponent(raw)).join(',')
function writeMarked(chapters: Marked[], by: number) {
  return chapters.map(({label, kind, undo, body}) => {
    const changes = by > 1 ? undo + numbers[by] : undo.replace(/\/+$/, '')
    return `${label}${kind}]: #${chapters.length}${changes ? ' "' + changes + '"' : ''}\n\n${body}`
  })
}
// Older versions can still open a file that their own rules write the same way.
function writeOldest(parts: () => Marked[], by: number) {
  const now = parts(), same = writeMarked(now, 1).join('\n\n')
  while (by < rules && writeMarked(formerly(parts, by), 1).join('\n\n') !== same) by++
  return writeMarked(now, by)
}

// A file never holds a link to another manuscript. Only a version that didn't
// know such links wrote them out, so places keeps them for checking its files.
export function exportChapters(project: Manuscript, mark = true, places = false) {
  if (!mark) return chapterParts(project, false).map(c => c.body)
  // Chapters remember their names, so look up those of other rules on a copy.
  return writeOldest(() => chapterParts({...project, chapters:project.chapters.map(c => ({...c}))}, true, places), 1)
}

// A chapter on its own needs no title, only a way back to what was typed.
export function exportPassage(text: string, places = false) {
  text = text.replaceAll('\0', '')
  if (!places) text = withoutPlaces(text)
  const label = unusedLabel([text])
  function passage(): Marked {
    const lines: Correction[] = [], escapes: Correction[] = []
    const body = hardBreaks(exportMarkdown(softBreaks(text, lines), escapes))
    return {label, kind:'text', undo:[escapes, [], lines, []].map(undoList).join('/'), body}
  }
  if (label === firstLabel && passage().body === text.replace(/\r\n?/g, '\n')) return text
  return writeOldest(() => [passage()], 2).join('')
}

// The way back. Anything another app put above the passage stays above it.
export function importPassage(source: string) {
  const at = source.search(/^\[wordhoard-chapter(?:-\d+)?:text\]: #1(?: "[^"\n]*")?(?:\n\n|$)/m)
  if (at < 0) return source
  const file = source.slice(at), [passage] = markedChapters(file, 'story') ?? editedChapters(file, 'story') ?? []
  return source.slice(0, at) + (passage?.text ?? withoutMarkers(file))
}

// The file of a day opens with its title. A heading that was typed at the top
// of a day without one stands below a marker.
const titleLine = (title: string) => exportMarkdown('# ' + headingTitle(title))
export function exportDay({title, text}: Pick<Entry, 'title' | 'text'>) {
  const file = exportPassage(text)
  if (title) return titleLine(title) + '\n\n' + file
  return file === text && readDay(text.replace(/\r\n?/g, '\n')).title ? firstLabel + 'text]: #1\n\n' + text : file
}
export function readDay(source: string): Pick<Entry, 'title' | 'text'> {
  const [all, line] = /^(# [^\n]+)(?:\n\n|\n?$)/.exec(source) ?? [], name = line?.slice(2).trim()
  // Nobody names a day with a whole paragraph.
  if (!all || !name || name.length > 250) return {text:importPassage(source)}
  const typed = name.replace(/&lt;/g, '<').replace(/^\\(?=#+$)|(?<=[ \t])\\(?=#$)/, '')
  return {title:titleLine(typed) === line ? typed : name, text:importPassage(source.slice(all.length))}
}

// Reserve a label that occurs nowhere else, even in examples.
const firstLabel = '[wordhoard-chapter:'
function unusedLabel(texts: string[]) {
  const used = new Set<string>()
  for (const text of texts) for (const [label] of text.matchAll(/\[wordhoard-chapter(?:-\d+)?:/gi)) used.add(label.toLowerCase())
  let label = firstLabel
  for (let i = 2; used.has(label); i++) label = `[wordhoard-chapter-${i}:`
  return label
}

function chapterParts(project: Manuscript, mark = true, places = false): Marked[] {
  const chapters = project.chapters.map(c => {
    // Links to other manuscripts only lead anywhere inside the app.
    const own = places ? c.text : withoutPlaces(c.text)
    // On screen and in print an opening heading of any level is the title.
    const text = mark || c.title || project.kind === 'script' ? own :
      own.replace(anyTitle, (all, before: string, title: string) => isSceneBreak(all.trim()) ? all : before + '##' + title)
    const kind = c.title ? 'title' : openingTitle.test(text) ? 'scene' : 'auto'
    const heading: Correction[] = [], lines: Correction[] = [], labels: Correction[] = []
    let name = kind === 'scene' ? '' : chapterName(project, c)
    if (mark && c.title) {
      const flat = flatTitle(name, heading)
      name = headingTitle(flat)
      if (name !== flat) heading.push([name.lastIndexOf('\\'), 1, ''])
    }
    const body = mark ? softBreaks(own, lines) : text
    return {kind, text:name ? `## ${name}\n\n${body}` : body, heading, lines, labels}
  })
  if (!mark) return chapters.map(({kind, text}) => ({label:'', kind, undo:'', body:text}))

  const label = unusedLabel([project.title, ...chapters.map(c => c.text)])
  const sources = manuscriptChapters(['# ' + headingTitle(project.title), ...chapters.map(c => c.text)],
    [[], ...chapters.map(c => c.labels)])
  return chapters.map(({kind, labels, lines, heading}, i) => {
    const source = sources[i + 1] ?? ''
    const closed = i + 1 < chapters.length ? beforeAppend(source) : source
    if (closed !== source) labels.push([source.length, closed.length - source.length, ''])
    const escapes: Correction[] = []
    const body = exportMarkdown(closed, escapes)
    // Ordinary Markdown reference definitions stay invisible in other
    // readers. Their optional title records only changed syntax. Separate
    // the heading and body before restoring their original line endings.
    return {label, kind, undo:[escapes, labels, lines, heading].map(undoList).join('/'), body:hardBreaks(body)}
  })
}

function undoExport(text: string, changes?: string) {
  if (!changes) return text
  let restored = '', pos = 0
  for (const edit of changes.split(',')) {
    const match = /^(\d+):(\d+):([^:]*)$/.exec(edit)
    if (!match) return
    const at = Number(match[1]), end = at + Number(match[2])
    if (at < pos || end > text.length) return
    restored += text.slice(pos, at)
    try { restored += decodeURIComponent(match[3] ?? '') } catch { return }
    pos = end
  }
  if (!restored.includes('\0')) return restored + text.slice(pos)
}

// Check the complete set before interpreting a reference as a boundary.
// Keep the writer's scene heading, remove an added one and only store
// explicit titles so an untitled chapter keeps following its first heading.
export const markedChapters = (source: string, kind: Project['kind'] = 'book') => readMarked(source, kind)

// An edit made in another app voids the corrections. Then keep the chapters
// and the text just as they stand in the file.
export const editedChapters = (source: string, kind: Project['kind'] = 'book') => readMarked(source, kind, true)

function readMarked(source: string, kind: Project['kind'], edited = false): Passage[] | undefined {
  const cover = /^# ([^\n]*)\n\n/.exec(source), whole = source
  source = source.slice(cover?.[0].length ?? 0)
  const label = /^\[wordhoard-chapter(?:-\d+)?:/.exec(source)?.[0]
  if (!label) return
  const by = /^[^\n]*\/3\/2"(?:\n|$)/.test(source) ? 3 : /^[^\n]*\/2"(?:\n|$)/.test(source) ? 2 : 1, numbered = by > 1
  if (by !== rules) return formerly(() => readMarked(whole, kind, edited), by)
  const soft = (text: string) => numbered ? softBreaks(text) : text
  source = soft(source)
  const parts = source.slice(label.length).split('\n\n' + label)
  const chapters: Passage[] = [], automatic = new Map<Passage, string>()
  let corrected = false
  for (const part of parts) {
    const marker = /^(title|auto|scene|text)\]: #(\d+)(?: "([^"\n]+)")?\n\n/.exec(part)
    if (!marker || Number(marker[2]) !== parts.length || marker[1] === 'text' && parts.length > 1) return
    const [escapes, labels, lines, heading] = edited ? [] : marker[3]?.split('/') ?? []
    corrected ||= !edited && !!marker[3]
    const raw = undoExport(part.slice(marker[0].length), escapes)
    if (raw === undefined) return
    const body = undoExport(raw, labels)
    if (body === undefined) return
    const header = marker[1] === 'title' || marker[1] === 'auto' ? /^## ([^\n]+)\n\n/.exec(body) : null
    if (!header && marker[1] !== 'text' && (marker[1] !== 'scene' || !openingTitle.test(body))) return
    const text = undoExport(body.slice(header?.[0].length ?? 0), lines)
    const title = undoExport(header?.[1] ?? '', heading)
    if (text === undefined || title === undefined) return
    const chapter = {title:marker[1] === 'title' ? title : '', text}
    if (marker[1] === 'auto') automatic.set(chapter, title)
    chapters.push(chapter)
  }
  // Never let a stale or forged correction replace a writer's edits.
  // Accept it only if exporting the result reproduces the entire body.
  const book: Manuscript = {kind, title:cover?.[1] ?? '', chapters}
  const again = () => parts[0]?.startsWith('text]') ? exportPassage(chapters[0]?.text ?? '', true) : exportChapters(book, true, true).join('\n\n')
  if (corrected && soft(again()) !== source) return
  for (const [chapter, title] of automatic) if (title !== chapterName(book, chapter)) chapter.title = title
  // Leave behind the names that were looked up by other rules.
  return chapters.map(c => ({...c}))
}

// When a chapter was taken out as well, just leave out the lines that mark them.
export function withoutMarkers(source: string) {
  const label = /^(?:# [^\n]*\n\n)?\[(wordhoard-chapter(?:-\d+)?:)/.exec(source)?.[1]
  if (!label) return source
  return source.replace(/^# [^\n]*\n\n/, '')
    .replace(new RegExp('^\\[' + label + '(?:title|auto|scene|text)\\]: #\\d+(?: "[^"\\n]*")?(?:\\n\\n|$)', 'gm'), '')
}
