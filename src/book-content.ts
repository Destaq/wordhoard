import { isWhole } from './articles.ts'
import { bookLanguage, typeset } from './language.ts'
import { printedQuotes } from './own-quotes.ts'
import { chapterName, chapterTexts, type Manuscript } from './manuscript.ts'
import { breakMark, headingTitle, markdown, renderChapters } from './markdown.ts'
import { chapterMarkdown } from './references.ts'
import { inline as inScript } from './script.ts'

// The PDF and ePub exports share this view of a manuscript. It starts from
// the HTML that Reading view shows, so all three agree on the formatting.
export interface Format {
  bold?: boolean
  italic?: boolean
  strike?: boolean
  mark?: boolean
  code?: boolean
  note?: number
  href?: string
}
export interface Span extends Format { text: string }
export interface Item { marker: string, value?: number, blocks: Block[] }
export type Block =
  | {kind: 'text', spans: Span[]}
  | {kind: 'heading', level: number, spans: Span[]}
  // An empty mark leaves a blank space. Without one, draw three asterisks.
  | {kind: 'break', mark?: string}
  | {kind: 'quote', blocks: Block[]}
  | {kind: 'list', ordered: boolean, items: Item[]}
  | {kind: 'code', text: string}
  | {kind: 'table', rows: {header: boolean, cells: {spans: Span[], align: string}[]}[]}
export interface BookChapter { title: Span[], blocks: Block[], part?: number }
export interface Book {
  title: string
  cover: Span[]
  // The book an exported chapter comes from, or the date of a journal entry.
  source?: string
  kind: 'book' | 'story' | 'excerpt' | 'journal'
  language: string
  chapters: BookChapter[]
  notes: Span[][]
  // The mark between the scenes of a story.
  mark?: string
}

export const plain = (spans: readonly Span[]) =>
  spans.filter(s => s.note === undefined).map(s => s.text).join('').replace(/\s+/g, ' ').trim()

const styles: Record<string, Format> = {
  strong:{bold:true}, em:{italic:true}, del:{strike:true}, mark:{mark:true}, code:{code:true}, th:{bold:true},
}
const blockTags = new Set(['p','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','hr','pre','table','thead','tbody','tr'])

function readBlocks(container: Element, inner = false, format: Format = {}): Block[] {
  const out: Block[] = []
  let line: Span[] = []
  function flush() {
    const spans = tidy(line)
    line = []
    if (spans.length) out.push({kind:'text', spans})
  }
  function visit(parent: Element, format: Format) {
    for (const node of parent.childNodes) {
      if (node.nodeType === 3) { line.push({...format, text:(node.nodeValue ?? '').replace(/[ \t\r\n]+/g, ' ')}); continue }
      if (node.nodeType !== 1) continue
      const el = node as Element, name = el.localName
      if (name === 'br') {
        // A new line starts a new paragraph, except in a poem or a letter
        // that is set apart as a quotation.
        if (inner) line.push({text:'\n'})
        else flush()
      } else if (name === 'sup') line.push({text:el.textContent, note:Number(el.textContent) || 0})
      else if (name === 'input') line.push({text:el.hasAttribute('checked') ? '☑ ' : '☐ '})
      else if (name === 'span' && el.classList.contains('marker')) continue
      else if (name === 'a') visit(el, {...format, href:el.getAttribute('href') ?? undefined})
      else if (!blockTags.has(name)) visit(el, {...format, ...styles[name]})
      else {
        flush()
        block(el, name, format)
      }
    }
  }
  function block(el: Element, name: string, format: Format) {
    if (name === 'hr') out.push({kind:'break', mark:el.getAttribute('data-mark') ?? undefined})
    else if (name === 'pre') out.push({kind:'code', text:el.textContent.replace(/\n$/, '')})
    else if (name === 'blockquote') out.push({kind:'quote', blocks:readBlocks(el, true, format)})
    else if (/^h\d$/.test(name)) {
      const spans = readBlocks(el, true, format).flatMap(b => b.kind === 'text' ? b.spans : [])
      if (spans.length) out.push({kind:'heading', level:Number(name[1]), spans})
    } else if (name === 'ul' || name === 'ol') {
      const items: Item[] = []
      let next = 1
      for (const li of el.children) {
        const value = Number(li.getAttribute('value')) || next, label = li.querySelector(':scope > .marker')?.textContent
        next = value + 1
        const blocks = li.localName === 'li' ? readBlocks(li, true, format) : readWrapped(li, format)
        items.push({marker:name === 'ol' ? label ?? value + '.' : '•', value:name === 'ol' ? value : undefined, blocks})
      }
      if (items.length) out.push({kind:'list', ordered:name === 'ol', items})
    } else if (name === 'table') {
      const rows = [...el.querySelectorAll('tr')].map(tr => ({
        header:tr.querySelector('td') === null,
        cells:[...tr.children].map(cell => ({
          align:cell.getAttribute('align') ?? '',
          spans:readBlocks(cell, true, cell.localName === 'th' ? {bold:true} : {}).flatMap(b => b.kind === 'text' ? b.spans : []),
        })),
      })).filter(row => row.cells.length)
      if (rows.length) out.push({kind:'table', rows})
    } else {
      visit(el, format)
      flush()
    }
  }
  visit(container, format)
  flush()
  return out
}

function readWrapped(el: Element, format: Format) {
  const box = document.createElement('div')
  box.append(el.cloneNode(true))
  return readBlocks(box, true, format)
}

// Trim the ends and merge repeated spaces across changes of style.
function tidy(line: Span[]) {
  const spans: Span[] = []
  let space = true
  for (const span of line) {
    if (span.note !== undefined) { spans.push(span); space = false; continue }
    let text = span.text
    if (text === '\n') {
      const last = spans.at(-1)
      if (last) last.text = last.text.replace(/ +$/, '')
      spans.push({text})
      space = true
      continue
    }
    if (space) text = text.replace(/^ +/, '')
    if (!text) continue
    space = text.endsWith(' ')
    spans.push({...span, text})
  }
  while (spans.length) {
    const last = spans[spans.length - 1]!
    last.text = last.note === undefined ? last.text.replace(/[ \n]+$/, '') : last.text
    if (last.text) break
    spans.pop()
  }
  while (spans[0]?.text === '\n') spans.shift()
  return spans.filter(s => s.text)
}

const element = (html: string) => {
  const box = document.createElement('div')
  box.innerHTML = html
  return box
}

function polish(blocks: Block[], language: string) {
  const spans = (list: Span[]) => {
    const prose = list.filter(s => !s.code && s.note === undefined)
    for (const [i, text] of typeset(prose.map(s => s.text), language).entries()) prose[i]!.text = text
  }
  for (const block of blocks) {
    if (block.kind === 'text' || block.kind === 'heading') spans(block.spans)
    else if (block.kind === 'quote') polish(block.blocks, language)
    else if (block.kind === 'list') for (const item of block.items) polish(item.blocks, language)
    else if (block.kind === 'table') for (const row of block.rows) for (const cell of row.cells) spans(cell.spans)
  }
  return blocks
}

const inline = (html: string) => readBlocks(element(html), true).flatMap(b => b.kind === 'text' ? b.spans : [])

export function readBook(manuscript: Manuscript, only?: number, locale?: string): Book {
  const project = printedQuotes(manuscript, 'curly')
  const bodies = project.chapters.map(c => c.text), language = bookLanguage(bodies, locale)
  const cover = '# ' + headingTitle(project.title), chapter = only === undefined ? undefined : project.chapters[only]
  if (only !== undefined && !chapter) throw Error('This chapter is missing.')
  const whole = isWhole(project), excerpt = !whole && !!chapter && (project.kind === 'book' || bodies.length > 1)
  const kind = excerpt ? 'excerpt' : project.kind === 'book' && !whole && !chapter ? 'book' : 'story'
  const texts = kind === 'story' ? bodies : chapterTexts(project, true)
  const rendered = renderChapters([cover, ...(only === undefined ? texts : [chapterMarkdown(texts, only, cover)])], project)
  const front = element(rendered.bodies[0] ?? '').querySelector('h1')
  const coverSpans = polish([{kind:'text', spans:front ? inline(front.innerHTML) : []}], language)[0]
  const chapters = rendered.bodies.slice(1).map((html, i): BookChapter => {
    const blocks = polish(readBlocks(element(html)), language), first = blocks[0]
    if (kind === 'story' || first?.kind !== 'heading') return {title:[], blocks}
    // A chapter without a name of its own can carry one in its first line.
    // Printing both would repeat it.
    const source = project.chapters[only ?? i], next = blocks[1]
    const named = !!source && chapterName(project, source) === source.title
    if (next?.kind === 'heading' && (!named || plain(next.spans) === plain(first.spans)))
      return {title:next.spans, blocks:blocks.slice(2)}
    return {title:first.spans, blocks:blocks.slice(1)}
  })
  const name = coverSpans?.kind === 'text' ? plain(coverSpans.spans) : ''
  const book = name || 'Untitled'
  return {
    title:excerpt ? book + ' - ' + plain(chapters[0]?.title ?? []) : book, source:excerpt ? book : undefined,
    cover:coverSpans?.kind === 'text' && coverSpans.spans.length ? coverSpans.spans : [{text:book}],
    kind, language, chapters, mark:breakMark('', project),
    notes:rendered.notes.map(html => { const spans = inline(html); polish([{kind:'text', spans}], language); return spans }),
  }
}

// One line of text with its emphasis, but never a list or a heading.
export function inlineText(text: string): Span[] {
  return /^[\p{L}\p{N}“"‘'(*_~=[`\\]/u.test(text) ? formatted(text) : [{text}]
}
export const scriptText = (text: string) => formatted(text, inScript(text))

function formatted(text: string, source = text): Span[] {
  if (/[*_~=[`\\&]/.test(text)) {
    const blocks = readBlocks(element(markdown(source)), true), first = blocks[0]
    if (blocks.length === 1 && first?.kind === 'text') return first.spans
  }
  return [{text}]
}

// A journal has a chapter for each month and a heading for each day.
export function readJournal(title: string, pages: readonly {month: string, heading: string, text: string}[], locale?: string): Book {
  const printed = printedQuotes({title, kind:'story', chapters:pages.map(({heading, text}) => ({title:heading, text}))}, 'curly').chapters
  const days = pages.map((day, i) => ({...day, heading:printed[i]?.title ?? day.heading, text:printed[i]?.text ?? day.text}))
  const language = bookLanguage(days.map(d => d.text), locale), chapters: BookChapter[] = [], notes: Span[][] = []
  for (const day of days) {
    let month = chapters.at(-1)
    if (!month || plain(month.title) !== day.month) chapters.push(month = {title:[{text:day.month}], blocks:[]})
    month.blocks.push({kind:'heading', level:0, spans:[{text:typeset([day.heading], language)[0]!}]})
    // Each day has notes of its own, so read the days one at a time.
    const {bodies, notes:own} = renderChapters([day.text]), before = notes.length
    for (const block of polish(readBlocks(element(bodies[0] ?? '')), language)) {
      renumber([block], before)
      month.blocks.push(block)
    }
    for (const html of own) {
      const spans = inline(html)
      polish([{kind:'text', spans}], language)
      notes.push(spans)
    }
  }
  return {title, cover:[{text:title}], kind:'journal', language, chapters, notes}
}

// One day on its own, with the date above its title.
export function readEntry(date: string, title: string, text: string, locale?: string): Book {
  const {language, chapters, notes} = readJournal(date, [{month:date, heading:title, text}], locale), [heading, ...blocks] = chapters[0]!.blocks
  const name = heading?.kind === 'heading' ? plain(heading.spans) : ''
  return {title:date + (name ? ' · ' + name : ''), cover:[], source:date, kind:'journal', language, chapters:[{title:[{text:name || date}], blocks}], notes}
}

function renumber(blocks: Block[], by: number) {
  const spans = (list: Span[]) => {
    for (const s of list) if (s.note) { s.note += by; s.text = String(s.note) }
  }
  if (by) for (const block of blocks) {
    if (block.kind === 'text' || block.kind === 'heading') spans(block.spans)
    else if (block.kind === 'quote') renumber(block.blocks, by)
    else if (block.kind === 'list') for (const item of block.items) renumber(item.blocks, by)
    else if (block.kind === 'table') for (const row of block.rows) for (const cell of row.cells) spans(cell.spans)
  }
}
