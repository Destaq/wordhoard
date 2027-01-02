import { plain, type Block, type Book, type Span } from './book-content.ts'
import { asterisks } from './markdown.ts'
import { namesFor, rightToLeft, type Load } from './language.ts'
import type { Draw } from './pdf.ts'
import { loadSetter, pageShape, Sheets, type Page, type PageLayout, type SizeName } from './pdf-pages.ts'
import type { Line, Look, Setter } from './typeset.ts'

export interface PdfOptions {
  size: SizeName
  author?: string
  large?: boolean
  layout?: PageLayout
  // Ordinary pages: no title page, contents, or chapters that open partway
  // down. A page on its own needs no number.
  plain?: boolean
  load: Load
  draw?: Draw
  progress?: (share: number) => void
}

// One step down the page. Heights count lines of text, so facing pages line
// up. A gap at the top of a page disappears.
interface Row {
  height: number
  lines: {line: Line, x: number, down: number}[]
  cost: number
  gap?: boolean
  hyphen?: boolean
  divider?: boolean
  rules?: {x: number, width: number, down: number, weight: number}[]
  box?: {x: number, down: number, checked: boolean}
  target?: string
}

const together = 1e5
const numbered = /^((?:chapter|part|book|kapitola|část|kapitel|teil|chapitre|partie|capítulo|parte|capitolo|hoofdstuk|deel|rozdział|część|глава|часть|розділ)\s+[\p{L}\p{N}-]+)\s*[:.—–]\s*(?=\S)/iu

// Choose every page break in a chapter at once. A page can end a line early,
// which is how printers keep one line of a paragraph from standing alone.
// Pages alternate sides, starting on the right.
export function breakPages(rows: readonly Row[], depth: number, right = true) {
  interface Stop { score: number, from: number, prior?: Stop, side: number, short: number }
  // Remember the best way to reach each line for either side and for full, one
  // line short and shorter pages, so the page beside it can be made to match.
  const best: Map<number, Stop>[] = [new Map([[0, {score:0, from:-1, side:right ? 0 : 1, short:0}]])]
  const keep = (at: number, stop: Stop) => {
    const found = best[at] ??= new Map<number, Stop>(), key = stop.side * 4 + Math.min(3, Math.round(stop.short))
    if (stop.score < (found.get(key)?.score ?? Infinity)) found.set(key, stop)
  }
  for (let start = 0; start < rows.length; start++) {
    let first = start
    while (first < rows.length && rows[first]!.gap) first++
    for (const before of best[start]?.values() ?? []) {
      const {side} = before
      if (first === rows.length) { keep(first, before); continue }
      let height = 0
      for (let end = first; end < rows.length; end++) {
        const row = rows[end]!
        height += row.height
        if (height > depth + .01 && end > first) break
        const last = end === rows.length - 1, short = Math.max(0, depth - height)
        let cost = last ? (height < 4 ? 400 : 0) : row.cost + (row.hyphen ? 25 : 0) + (short <= .01 ? 0 : short <= 1 ? 30 : short <= 2 ? 160 : 160 * short ** 2)
        // A left page and the right page beside it should end on the same line.
        if (!last && !side && start && Math.abs(short - before.short) > .1) cost += 500
        keep(end + 1, {score:before.score + cost, from:start, prior:before, side:1 - side, short})
      }
    }
  }
  const pages: [number, number][] = [], ends = Array.from(best[rows.length]?.values() ?? [])
  let end = rows.length, stop = ends.length ? ends.reduce((a, b) => b.score < a.score ? b : a) : undefined
  while (stop?.prior) {
    pages.unshift([stop.from, end])
    end = stop.from
    stop = stop.prior
  }
  return pages
}

class Flow {
  readonly rows: Row[] = []
  private readonly setter: Setter
  readonly size: number
  readonly measure: number
  readonly rtl: boolean
  constructor(setter: Setter, size: number, measure: number, rtl: boolean) {
    this.setter = setter
    this.size = size
    this.measure = measure
    this.rtl = rtl
  }

  gap(height: number, cost = 0) {
    const last = this.rows.at(-1)
    if (!last) return
    if (last.gap) { last.height = Math.max(last.height, height); last.cost = Math.max(last.cost, cost); return }
    this.rows.push({height, lines:[], cost, gap:true})
  }

  lines(lines: Line[], x: number, height = 1) {
    const first = this.rows.length
    for (const [i, line] of lines.entries()) {
      // One line of a paragraph never stands alone at either end of a page.
      const alone = lines.length > 1 && (i === 0 || i === lines.length - 2)
      this.rows.push({height, lines:[{line, x, down:0}], cost:alone ? 600 : 0, hyphen:line.hyphen})
    }
    return this.rows[first]
  }

  blocks(blocks: readonly Block[], left = 0, right = 0, options: {start?: boolean, opening?: boolean, item?: boolean} = {}) {
    const {setter, size, measure, rtl} = this, look: Look = {size}, width = measure - left - right
    let fresh = options.start ?? true
    for (const [index, block] of blocks.entries()) {
      switch (block.kind) {
        case 'text': {
          const indent = fresh || options.item ? 0 : size * 1.55
          const lines = setter.paragraph(block.spans, look, {width, indent, rtl, opening:options.opening && !index}), row = this.lines(lines, left)
          // Nor does one line stay behind with its heading.
          if (row && lines.length > 1 && blocks[index - 1]?.kind === 'heading') row.cost = together
          fresh = false
          break
        }
        case 'heading': {
          const day = block.level === 0, major = block.level > 0 && block.level <= 2
          // A break stays with the heading of the scene it introduces.
          const above = this.rows.slice(-2)
          if (above[0]?.divider && above[1]?.gap) for (const row of above) row.cost = together
          this.gap(day ? 1.5 : 1.2, -40)
          const style: Look = day || major ? {size:size * (day ? .95 : 1.05), caps:true, track:size * .06} : {size:size * 1.05, italic:true}
          const spans = block.spans.map(s => ({...s, bold:undefined}))
          const lines = setter.paragraph(spans, style, {width, align:major || day ? 'center' : rtl ? 'right' : 'left'})
          this.lines(lines, left)
          for (const row of this.rows.slice(-lines.length)) row.cost = together
          if (lines.length) this.gap(day ? .5 : .8, together)
          fresh = true
          break
        }
        case 'break': {
          if (!this.rows.length) break
          const {mark = asterisks} = block, text = mark === asterisks ? '*\xa0\xa0\xa0*\xa0\xa0\xa0*' : mark.replaceAll(' ', '\xa0')
          // Asterisks hang from the top of a line. Other marks sit on it.
          const lines = setter.paragraph([{text}], {size:size * 1.1, rise:/^[*\xa0]*$/.test(text) ? -size * .28 : 0}, {width, align:'center'})
          if (lines.length) this.gap(1, 150)
          for (const line of lines) this.rows.push({height:1, lines:[{line, x:left, down:0}], cost:300, divider:true})
          // Unlike a gap, a blank space also shows at the top of a page.
          if (!lines.length) this.rows.push({height:1, lines:[], cost:300, divider:true})
          this.gap(1, 300)
          fresh = true
          break
        }
        case 'quote': {
          // Quotes inside quotes still leave room for a few words.
          const inset = Math.max(0, Math.min(size * 1.6, width / 2 - size * 3))
          this.gap(.5)
          this.blocks(block.blocks, left + inset, right + inset)
          this.gap(.5)
          fresh = true
          break
        }
        case 'code':
          this.gap(.5)
          this.code(block.text, left + size, width - size)
          this.gap(.5)
          fresh = true
          break
        case 'list': this.list(block, left, right, options.item); fresh = true; break
        case 'table': this.table(block, left, width); fresh = true; break
      }
    }
  }

  private code(text: string, left: number, width: number) {
    const look: Look = {size:this.size * .8, code:true}, cell = this.setter.measure('0', look)
    for (const source of text.split('\n')) {
      const dent = Math.min(width / 2, (/^\s*/.exec(source)?.[0].replaceAll('\t', '    ').length ?? 0) * cell)
      const lines = this.setter.paragraph([{text:source.trim()}], look, {width:width - dent, align:'left'})
      if (lines.length) this.lines(lines, left + dent)
      else this.rows.push({height:1, lines:[], cost:0})
    }
  }

  private list(list: Extract<Block, {kind: 'list'}>, left: number, right: number, nested = false) {
    const {setter, size, rtl} = this, look: Look = {size}
    const widest = Math.max(...list.items.map(item => setter.measure(item.marker, look)))
    const hang = Math.max(size * 1.5, widest + size * .5)
    // A list inside another one follows on without a gap.
    if (!nested) this.gap(.5)
    for (const item of list.items) {
      const at = this.rows.length, first = item.blocks[0]
      const box = first?.kind === 'text' ? /^[☐☑] /.exec(first.spans[0]?.text ?? '')?.[0] : undefined
      const blocks = box && first?.kind === 'text' ? [{...first, spans:first.spans.map((s, i) => i ? s : {...s, text:s.text.slice(2)})}, ...item.blocks.slice(1)] : item.blocks
      this.blocks(blocks, rtl ? left : left + hang, rtl ? right + hang : right, {item:true})
      const row = this.rows.slice(at).find(r => r.lines.length)
      if (!row) { this.rows.push({height:1, lines:[], cost:0}) }
      const target = row ?? this.rows.at(-1)!, edge = rtl ? this.measure - right - hang + size * .5 : left
      if (box) target.box = {x:rtl ? edge : left + hang - size * 1.25, down:0, checked:box.startsWith('☑')}
      else {
        const [marker] = setter.paragraph([{text:item.marker}], look, {width:hang - size * .5, align:rtl ? 'left' : 'right'})
        if (marker) target.lines.push({line:marker, x:edge, down:0})
      }
    }
    if (!nested) this.gap(.5)
  }

  private table({rows}: Extract<Block, {kind: 'table'}>, left: number, width: number) {
    const {setter, size} = this, look: Look = {size:size * .92}
    const columns = Math.max(...rows.map(r => r.cells.length)), tight = size * 1.9 * columns > width
    const pad = tight ? width / columns / 4 : size * .9, room = width - pad * (columns - 1), narrowest = tight ? room / columns : size
    const need = Array<number>(columns).fill(narrowest), want = Array<number>(columns).fill(narrowest)
    for (const row of rows) for (const [i, cell] of row.cells.entries()) {
      const text = plain(cell.spans), bold = row.header ? {bold:true} : {}
      want[i] = Math.max(want[i]!, setter.measure(text, {...look, ...bold}) + 2)
      for (const word of text.split(' ')) need[i] = Math.max(need[i]!, Math.min(room / columns, setter.measure(word, {...look, ...bold}) + 2))
    }
    const wanted = want.reduce((a, b) => a + b), needed = need.reduce((a, b) => a + b)
    const share = wanted <= room ? 1 : Math.max(0, (room - needed) / Math.max(1, wanted - needed))
    const widths = want.map((w, i) => need[i]! + (w - need[i]!) * share), total = widths.reduce((a, b) => a + b) + pad * (columns - 1)
    const x = left + (width - total) / 2, rule = (weight: number, down: number) => ({x, width:total, weight, down})
    this.gap(.7)
    for (const [r, row] of rows.entries()) {
      let at = x
      const cells = widths.map((w, i) => {
        const cell = row.cells[i], align = cell?.align === 'right' || cell?.align === 'center' ? cell.align : 'left'
        const lines = cell ? setter.paragraph(cell.spans, look, {width:w, align}) : []
        const column = {x:at, lines}
        at += w + pad
        return column
      })
      const deep = Math.max(1, ...cells.map(c => c.lines.length)), last = r === rows.length - 1
      for (let i = 0; i < deep; i++) {
        const end = i === deep - 1
        this.rows.push({
          height:end ? 1.25 : 1, cost:end && !row.header && !last ? 40 : end && last ? 0 : 700,
          lines:cells.flatMap(c => c.lines[i] ? [{line:c.lines[i]!, x:c.x, down:0}] : []),
          rules:[...(!r && !i ? [rule(.7, -.85)] : []), ...(end ? [rule(last ? .7 : row.header ? .4 : 0, .42)] : [])].filter(r => r.weight),
        })
      }
    }
    this.gap(.7)
  }
}

const roman = (n: number) => {
  let out = ''
  for (const [value, letters] of [[100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const)
    while (n >= value) { out += letters; n -= value }
  return out
}

export async function bookPdf(book: Book, options: PdfOptions) {
  const author = options.author?.trim() ?? ''
  const {width, height, size, measure, inner, facing, first, lines, grid, depth, lead, head, foot} = pageShape(options.size, options.large, options.layout)
  const setter = await loadSetter(options.load, book.language, options.draw), sheets = new Sheets(), rtl = rightToLeft(book.language)
  const outer = width - measure - inner, folio = first - (lines - 1) * grid - foot
  const names = namesFor(book.language)
  const caps = (scale: number): Look => ({size:size * scale, caps:true, track:size * scale * .08})
  let front = 0
  // Page 1 sits on the right, or on the left where text runs that way.
  const edge = (index: number) => !facing || ((index - front) % 2 === 0) !== rtl ? inner : outer

  function center(page: Page, spans: Span[] | string, look: Look, y: number, step = 1.25, within = measure) {
    const lines = setter.paragraph(typeof spans === 'string' ? [{text:spans}] : spans, look, {width:within, align:'center', rtl})
    const x = edge(sheets.pages.indexOf(page)) + (measure - within) / 2
    for (const line of lines) { sheets.line(page, line, x, y); y -= look.size * step }
    return y
  }

  // Make a title smaller when its longest word is wider than the page.
  function fit(spans: Span[], look: Look, within: number): Look {
    const widest = Math.max(0, ...plain(spans).split(/[\s-]+/).filter(w => !/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(w)).map(w => setter.measure(w, look)))
    return widest > within ? {...look, size:look.size * Math.max(.62, within / widest * .99)} : look
  }

  // Shorten a long title to fit in the running head.
  function headline(text: string) {
    const look = caps(.8)
    if (setter.measure(text, look) <= measure * .85) return text
    const words = text.split(' ')
    while (words.length > 1 && setter.measure(words.join(' ') + '…', look) > measure * .85) words.pop()
    let short = words.join(' ')
    while (short.length > 1 && setter.measure(short + '…', look) > measure) short = short.slice(0, -1)
    return short.replace(/[\s,;:.–—-]+$/, '') + '…'
  }

  function place(flow: Flow, opened: boolean, heads: [string, string], number: (index: number) => string) {
    // A story or a single chapter has nothing to start on a certain side.
    if (options.layout?.chapters && front && facing && (sheets.pages.length - front) % 2) sheets.add()
    const pages = breakPages(flow.rows, depth, (sheets.pages.length - front) % 2 === 0), alone = options.plain && pages.length === 1 && book.chapters.length === 1
    for (const [n, [from, end]] of pages.entries()) {
      const page = sheets.add(), index = sheets.pages.length - 1, x = edge(index)
      let down = 0, top = true
      for (const row of flow.rows.slice(from, end)) {
        if (top && row.gap) continue
        top = false
        const y = first - down * lead
        if (row.target) sheets.targets.set(row.target, {page:index, y:y + lead * 2})
        for (const {line, x:dx, down:extra} of row.lines) sheets.line(page, line, x + dx, y - extra * lead)
        for (const rule of row.rules ?? []) page.content += `${rule.weight} w ${x + rule.x} ${y - rule.down * grid} m ${x + rule.x + rule.width} ${y - rule.down * grid} l S\n`
        if (row.box) {
          const at = x + row.box.x, side = size * .62, base = y - size * .04
          page.content += `/Span<</ActualText<FEFF${row.box.checked ? '2611' : '2610'}>>>BDC .5 w ${at} ${base} ${side} ${side} re S ` + (row.box.checked ?
            `.9 w ${at + side * .22} ${base + side * .5} m ${at + side * .43} ${base + side * .25} l ${at + side * .8} ${base + side * .8} l S ` : '') + 'EMC\n'
        }
        down += row.height
      }
      const label = number(index), shown = opened && !n ? '' : (index - front) % 2 ? heads[0] : heads[1]
      if (shown) center(page, headline(shown), caps(.8), first + head)
      if (!alone) center(page, label, {size:size * .95}, folio)
    }
  }

  // A chapter opens partway down its first page.
  function open(flow: Flow, title: Span[], target: string, above: string, below: string, sink: number) {
    const row: Row = {height:0, lines:[], cost:together, target}
    let down = Math.round(depth * sink)
    const put = (spans: Span[], look: Look, step: number) => {
      const lines = setter.paragraph(spans, look, {width:measure * .88, align:'center', rtl})
      for (const line of lines) { row.lines.push({line, x:measure * .06, down}); down += look.size * step / lead }
    }
    if (above) { put([{text:above}], caps(.95), 1.3); down += .7 }
    if (title.length) {
      const name = title.map(s => ({...s, bold:undefined}))
      put(name, fit(name, {size:size * 1.65}, measure * .88), 1.25)
    }
    if (below) { down += .35; put([{text:below}], caps(.95), 1.3) }
    // Keep the text on the same lines as the page beside it.
    row.height = Math.ceil(down - .3) + 2
    flow.rows.push(row)
    if (row.height <= depth) return
    // A title too long for one page is set like the text.
    row.lines = []
    row.height = 0
    for (const spans of [[{text:above}], title, [{text:below}]]) flow.lines(setter.paragraph(spans, {size}, {width:measure, align:'center', rtl}), 0)
    flow.gap(2)
  }

  function addNotes(flow: Flow) {
    const hang = size * 1.9
    for (const [i, spans] of book.notes.entries()) {
      const at = flow.rows.length
      flow.blocks([{kind:'text', spans:spans.length ? spans : [{text:'\u200b'}]}], rtl ? 0 : hang, rtl ? hang : 0, {item:true})
      const [marker] = setter.paragraph([{text:i + 1 + '.'}], {size:size * .92}, {width:hang - size * .5, align:rtl ? 'left' : 'right'})
      let row = flow.rows[at]
      if (!row) flow.rows.push(row = {height:1, lines:[], cost:0})
      if (marker) row.lines.push({line:marker, x:rtl ? measure - hang + size * .5 : 0, down:0})
      row.target = 'note' + (i + 1)
    }
  }

  // The notes of an article, a single entry or a month follow it on the same page.
  function notesBelow(flow: Flow) {
    if (!book.notes.length) return
    const notes = new Flow(setter, size * .92, measure, rtl)
    addNotes(notes)
    flow.blocks([{kind:'heading', level:2, spans:[{text:names.notes}]}])
    for (const row of notes.rows) flow.rows.push(row)
  }

  const outline: {title: string, target: string}[] = []
  const named = book.chapters.filter(c => plain(c.title))
  const listed = (book.kind === 'book' || book.kind === 'journal') && named.length > 1 &&
    named.some(c => !/^\p{L}+ [\p{N}\p{Lu}]+$/u.test(plain(c.title)) || book.kind === 'journal')
  const contents: {title: Span[], target: string}[] = [], per = Math.floor((lines - 6) / 1.35)
  for (const [i, chapter] of book.chapters.entries()) {
    const title = chapter.title.filter(s => s.note === undefined)
    if (title.length) contents.push({title, target:'chapter' + i})
  }
  if (book.notes.length) contents.push({title:[{text:names.notes}], target:'notes'})

  if ((book.kind === 'book' || book.kind === 'journal') && !options.plain) {
    // Room for the contents has to be known before the text is numbered.
    const rows = listed ? contents.length : 0
    front = 1 + (facing && rows ? 1 : 0) + Math.ceil(rows / per)
    if (facing && front % 2) front++
  }

  const total = book.chapters.length + 1
  const story = book.kind === 'story' || book.kind === 'excerpt'
  // Front pages come first in the file, so add them blank and fill them in
  // once the page numbers are known.
  for (let i = 0; i < front; i++) sheets.add()
  const number = (index: number) => String(index - front + 1)
  if (book.kind === 'story') {
    const flow = new Flow(setter, size, measure, rtl)
    open(flow, book.cover, 'chapter0', '', author, options.plain ? 0 : .16)
    let begun = false, separated = false
    for (const chapter of book.chapters) {
      if (!chapter.blocks.length) continue
      // Each scene is a part of the story, so a break separates them.
      if (begun && chapter.blocks[0]?.kind !== 'break' && !separated) flow.blocks([{kind:'break', mark:book.mark}])
      flow.blocks(chapter.blocks, 0, 0, {start:true, opening:!begun && !rtl})
      begun = true
      separated = chapter.blocks.at(-1)?.kind === 'break'
      options.progress?.(.5)
      await pause()
    }
    trim(flow)
    if (options.plain) notesBelow(flow)
    place(flow, true, [author || book.title, book.title], number)
    outline.push({title:book.title, target:'chapter0'})
  } else for (const [i, chapter] of book.chapters.entries()) {
    const flow = new Flow(setter, size, measure, rtl), name = plain(chapter.title), target = 'chapter' + i
    const lead = chapter.title[0], match = lead && lead.note === undefined && !options.plain ? numbered.exec(lead.text) : null
    const title = match && lead ? [{...lead, text:lead.text.slice(match[0].length)}, ...chapter.title.slice(1)] : chapter.title
    const above = book.source && book.source !== name ? book.source : ''
    open(flow, title, target, match ? match[1]! : above, story ? author : '', options.plain ? 0 : story ? .16 : .2)
    flow.blocks(chapter.blocks, 0, 0, {opening:book.kind !== 'journal' && !rtl})
    trim(flow)
    if (options.plain && book.chapters.length === 1) notesBelow(flow)
    place(flow, true, options.plain ? Array(2).fill(book.source ? book.title : name) as [string, string] : book.kind === 'excerpt' ? [author || book.source || name, name] : [book.title, name || book.title], number)
    outline.push({title:name || book.title, target})
    options.progress?.((i + 1) / total)
    await pause()
  }
  if (book.notes.length && !(options.plain && book.chapters.length === 1)) {
    const flow = new Flow(setter, size * .92, measure, rtl)
    open(flow, [{text:names.notes}], 'notes', '', '', options.plain ? 0 : .1)
    addNotes(flow)
    place(flow, true, [book.title, names.notes], number)
    outline.push({title:names.notes, target:'notes'})
  }

  if (front) {
    const page = sheets.pages[0]!
    const long = plain(book.cover).length > 60
    // About two thirds up the page, as long as that's in the upper part of the
    // text area.
    const top = Math.min(first, Math.max(height * .66, first - (lines - 1) * grid / 3))
    let look = fit(book.cover, {size:size * (long ? 2 : 2.7)}, measure * .94)
    while (look.size > size && setter.paragraph(book.cover, look, {width:measure * .94, align:'center', rtl}).length * look.size * 1.2 > top - folio - grid * 4)
      look = {...look, size:look.size * .9}
    const y = center(page, book.cover, look, top, 1.2, measure * .94)
    if (author) center(page, author, caps(1.15), y - grid * 1.6, 1.4)
    if (listed) {
      const start = facing ? 2 : 1, look: Look = {size}
      for (const [i, {title, target}] of contents.entries()) {
        const index = start + Math.floor(i / per), page = sheets.pages[index]!, x = edge(index), row = i % per
        if (!row) {
          if (!i) center(page, names.contents, {size:size * 1.45}, first - grid * 1.5)
          center(page, roman(index + 1), {size:size * .95}, folio)
        }
        const y = first - (row * 1.35 + 5) * grid, place = sheets.targets.get(target)
        const digits = place ? number(place.page) : '', side = setter.measure(digits, look)
        const text = setter.paragraph(shorten(title, measure - side - size * 2, setter, look), look, {width:measure - side - size, align:rtl ? 'right' : 'left', rtl})[0]
        const mark = setter.paragraph([{text:digits}], look, {width:measure, align:rtl ? 'left' : 'right'})[0]
        if (text) sheets.line(page, text, x + (rtl ? side + size : 0), y)
        if (mark) sheets.line(page, mark, x, y)
        page.links.push({box:[x, y - grid * .3, x + measure, y + grid * .7], target})
      }
    }
  }
  options.progress?.(1)
  return {
    pages:sheets.pages.length, missing:setter.missing,
    file:await sheets.finish(setter, {title:book.title, author, language:book.language, width, height, spreads:facing, front, outline}),
  }
}

function shorten(title: Span[], room: number, setter: Setter, look: Look): Span[] {
  const text = plain(title)
  if (setter.measure(text, look) <= room) return title.map(s => ({...s, bold:undefined}))
  const words = text.split(' ')
  while (words.length > 1 && setter.measure(words.join(' ') + '…', look) > room) words.pop()
  let short = words.join(' ')
  while (short.length > 1 && setter.measure(short + '…', look) > room) short = short.slice(0, -1)
  return [{text:short + '…'}]
}

// A break or a gap at the very end of a chapter separates nothing.
function trim(flow: Flow) {
  while (flow.rows.at(-1)?.gap) flow.rows.pop()
}

// Let the window redraw. A message isn't slowed down like a timer when the
// window is hidden.
let rested = 0
async function pause() {
  if (performance.now() - rested < 40) return
  await new Promise<void>(resolve => {
    const {port1, port2} = new MessageChannel()
    port1.onmessage = () => { port1.close(); resolve() }
    port2.postMessage(0)
  })
  rested = performance.now()
}
