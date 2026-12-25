import { hyphenator, rightToLeft, type Load } from './language.ts'
import { DrawnFont, Pdf, pdfText, point, type Draw } from './pdf.ts'
import { readFont, type Font } from './sfnt.ts'
import { isRecord } from './types.ts'
import { Setter, type Line } from './typeset.ts'

// The page sizes, in points. Bound books mirror their margins, so the inner
// edge leaves room for the spine.
export const sizes = {
  paperback: {label:'Paperback, 5.5 × 8.5 in', width:396, height:612, measure:290, top:72, size:11, lead:14, bound:true, metric:false},
  trade: {label:'Large paperback, 6 × 9 in', width:432, height:648, measure:316, top:75, size:11.5, lead:14.8, bound:true, metric:false},
  a5: {label:'Paperback, A5', width:419.53, height:595.28, measure:304, top:70, size:11, lead:14, bound:true, metric:true},
  pocket: {label:'Small paperback, 129 × 198 mm', width:365.67, height:561.26, measure:270, top:67, size:10.5, lead:13.2, bound:true, metric:true},
  letter: {label:'US Letter', width:612, height:792, measure:372, top:98, size:12.5, lead:16.6, bound:false, metric:false},
  a4: {label:'A4', width:595.28, height:841.89, measure:368, top:104, size:12.5, lead:16.6, bound:false, metric:true},
}
export type SizeName = keyof typeof sizes

// Margins run from the edge of the page to the text, in points. The running
// title and the page number sit inside the top and bottom ones.
export interface Margins { top: number, bottom: number, inside: number, outside: number }
export type Side = keyof Margins

// What someone changed about the pages. Anything left out stays as the size
// has it.
export interface PageLayout {
  margins?: 'narrow' | 'wide' | Margins
  facing?: boolean
  spacing?: 1.5 | 2
  // Start each chapter on a right-hand page.
  chapters?: boolean
}

// A share of the usual margins, at the sides and at the top and bottom. Letter
// and A4 start out with more to give away.
const presets = {
  narrow:{bound:.75, loose:.6, down:.78},
  wide:{bound:1.3, loose:1.25, down:1.2},
}
// Printers leave the edge of the paper blank. Capitals rise about this far
// above their line, and the page number's digits hang this far below theirs.
const edge = 18, rise = .7, hang = .19
const least = {across:18, down:36}, room = {across:180, down:216}

// The sides that leave too little margin or too little text, with the nearest
// margin that would do.
export function marginProblems(name: SizeName, margins: Margins) {
  const {width, height} = sizes[name], problems: Partial<Record<Side, {least: number} | {most: number}>> = {}
  for (const [sides, min, free] of [[['top', 'bottom'], least.down, height - room.down], [['inside', 'outside'], least.across, width - room.across]] as const)
    for (const [i, side] of sides.entries()) {
      const value = margins[side], other = margins[sides[1 - i]!]
      if (!(value >= min)) { problems[side] = {least:min}; continue }
      const fair = other >= min && other <= free - min, most = free - (fair ? other : min)
      // When only the sum is too much, the larger of the two gives way.
      if (value > most && (!fair || value > other || value === other && !i)) problems[side] = {most}
    }
  return problems
}

// Read a remembered layout. Whatever is damaged is left out.
export function readLayout(kept: unknown, name: SizeName): PageLayout {
  const {margins, facing, spacing, chapters} = isRecord(kept) ? kept : {}, layout: PageLayout = {}
  if (margins === 'narrow' || margins === 'wide') layout.margins = margins
  else if (isRecord(margins)) {
    const side = (key: Side) => typeof margins[key] === 'number' ? margins[key] : NaN
    const own = {top:side('top'), bottom:side('bottom'), inside:side('inside'), outside:side('outside')}
    if (!Object.keys(marginProblems(name, own)).length) layout.margins = own
  }
  if (typeof facing === 'boolean') layout.facing = facing
  if (spacing === 1.5 || spacing === 2) layout.spacing = spacing
  if (chapters === true) layout.chapters = true
  return layout
}

// Work out where everything on a page goes.
export function pageShape(name: SizeName, large = false, layout: PageLayout = {}) {
  const page = sizes[name], {width, height} = page, facing = layout.facing ?? page.bound, spacing = layout.spacing ?? 1
  const size = page.size * (large ? 1.2 : 1), grid = page.lead * (large ? 1.17 : 1), below = 2.3 * grid
  const {margins} = layout, own = typeof margins === 'object' && !Object.keys(marginProblems(name, margins)).length ? margins : undefined
  const preset = typeof margins === 'string' ? presets[margins] : undefined
  const across = preset ? preset[page.bound ? 'bound' : 'loose'] : 1, down = preset?.down ?? 1
  const measure = own ? width - own.inside - own.outside : page.measure - (width - page.measure) * (across - 1)
  const slack = width - measure, inner = own ? own.inside : facing ? slack * .54 : slack / 2
  const top = own ? own.top + size * rise : page.top * down
  // A margin rounded for the window shouldn't cost the page a line.
  const bottom = own ? own.bottom - .75 : (below + height * .066) * down
  const lines = Math.floor((height - top - bottom) / grid) + 1, last = height - top - (lines - 1) * grid
  return {
    width, height, size, grid, measure, inner, facing,
    // The first line of text and the page number, up from the bottom edge.
    // Text spaced out over several lines leaves them where they were.
    first:height - top, lines, lead:grid * spacing, depth:Math.floor((lines - 1) / spacing) + 1,
    // How far the running title and the page number are from the text.
    head:Math.min(grid * 2, top - edge - size * .56), foot:Math.max(size * 1.1, Math.min(below, last - edge - size * hang)),
    margins:{top:top - size * rise, bottom:last, inside:inner, outside:slack - inner} satisfies Margins,
  }
}

const inches = /-(?:US|CA|MX|PH|CO|CL|CR|GT|PA|PR|VE|DO|SV|NI|HN|BZ)\b/i
// A language with no region says nothing about the paper. Only plain
// American English is safe to read as US Letter.
export const usesInches = (locale: string) => inches.test(locale) || /^en$/i.test(locale)
export const paperbackFor = (locale: string): SizeName => usesInches(locale) ? 'paperback' : 'a5'
export const paperFor = (locale: string): SizeName => usesInches(locale) ? 'letter' : 'a4'

const garamond = ['Regular', 'Italic', 'Bold', 'BoldItalic'] as const
const typewriter = [['400-normal', ''], ['400-italic', '-Italic'], ['700-normal', '-Bold'], ['700-italic', '-BoldItalic']] as const
let fonts: Promise<{text: [Font, Font, Font, Font], code: Font[][]}> | undefined

export async function loadSetter(load: Load, language: string, draw?: Draw) {
  if (!fonts) {
    fonts = (async () => {
      const text = await Promise.all(garamond.map(async style => readFont('EBGaramond-' + style, await load(`fonts/book/EBGaramond-${style}.otf`))))
      const code = await Promise.all(typewriter.map(([file, style]) => Promise.all(['latin', 'latin-ext'].map(async (range, i) =>
        readFont('CourierPrime' + style + (i ? '-Ext' : ''), await load(`fonts/book/courier-prime-${range}-${file}.woff`))))))
      return {text:text as [Font, Font, Font, Font], code}
    })()
    fonts.catch(() => { fonts = undefined })
  }
  return new Setter(await fonts, await hyphenator(language, load), draw)
}

export interface Target { page: number, y: number }
export interface Page {
  content: string
  links: {box: number[], href?: string, target?: string}[]
}

export class Sheets {
  readonly pages: Page[] = []
  readonly targets = new Map<string, Target>()

  add() {
    const page: Page = {content:'', links:[]}
    this.pages.push(page)
    return page
  }

  line(page: Page, line: Line, x: number, y: number) {
    x += line.x
    const rule = (at: number, width: number, y: number, height: number) => `${point(x + at)} ${point(y)} ${point(width)} ${point(height)} re f `
    let under = '', over = ''
    for (const m of line.marks) {
      if (m.kind === 'mark') under += rule(m.x - 1, m.width + 2, y - m.size * .25, m.size * .95)
      if (m.kind === 'strike') over += rule(m.x, m.width, y + m.size * .22, m.size * .05)
      if (m.kind === 'link' || m.kind === 'note') page.links.push({
        box:[x + m.x, y - m.size * .25, x + m.x + m.width, y + m.size * (m.kind === 'note' ? 1.3 : .8)],
        ...(m.kind === 'link' ? {href:m.href} : {target:'note' + m.note}),
      })
    }
    page.content += (under ? 'q 1 .94 .66 rg ' + under + 'Q ' : '') +
      `BT 1 0 0 1 ${point(x)} ${point(y)} Tm ${line.content}ET\n` + over
  }

  async finish(setter: Setter, info: {
    title: string, author: string, language: string, width: number, height: number, spreads: boolean,
    // The first page of the text. Pages before it have roman numbers.
    front: number, plain?: boolean, outline: {title: string, target: string}[]
  }) {
    const pdf = new Pdf(), root = pdf.reserve(), tree = pdf.reserve(), resources = pdf.reserve()
    const ids = this.pages.map(() => pdf.reserve())
    const destination = (name: string) => {
      const target = this.targets.get(name)
      return target ? `[${ids[target.page]} 0 R/XYZ 0 ${point(Math.min(info.height, target.y))} null]` : undefined
    }
    for (const [i, page] of this.pages.entries()) {
      const content = await pdf.stream(page.content)
      const links = page.links.flatMap(link => {
        const place = link.target ? destination(link.target) : undefined
        const action = place ? '/Dest' + place : link.href ? `/A<</S/URI/URI(${uri(link.href)})>>` : ''
        return action ? [pdf.add(`<</Type/Annot/Subtype/Link/Border[0 0 0]/F 4/Rect[${link.box.map(point).join(' ')}]${action}>>`) + ' 0 R'] : []
      })
      pdf.set(ids[i]!, `<</Type/Page/Parent ${tree} 0 R/MediaBox[0 0 ${point(info.width)} ${point(info.height)}]` +
        `/Resources ${resources} 0 R/Contents ${content} 0 R${links.length ? '/Annots[' + links.join(' ') + ']' : ''}>>`)
    }
    pdf.set(tree, `<</Type/Pages/Kids[${ids.map(id => id + ' 0 R').join(' ')}]/Count ${ids.length}>>`)
    const used: string[] = []
    for (const font of setter.fonts) {
      if (!(font instanceof DrawnFont) && !font.used) continue
      const id = pdf.reserve()
      await font.write(pdf, id)
      used.push(`/${font.name} ${id} 0 R`)
    }
    pdf.set(resources, `<</ProcSet[/PDF/Text/ImageB/ImageC]/Font<<${used.join('')}>>>>`)
    const outline = info.outline.flatMap(({title, target}) => {
      const place = destination(target)
      return place ? [{title, place, id:pdf.reserve()}] : []
    })
    let bookmarks = ''
    if (outline.length) {
      const top = pdf.reserve()
      for (const [i, {title, place, id}] of outline.entries()) {
        const before = outline[i - 1], after = outline[i + 1]
        pdf.set(id, `<</Title ${pdfText(title)}/Parent ${top} 0 R/Dest${place}${before ? `/Prev ${before.id} 0 R` : ''}${after ? `/Next ${after.id} 0 R` : ''}>>`)
      }
      pdf.set(top, `<</Type/Outlines/First ${outline[0]!.id} 0 R/Last ${outline.at(-1)!.id} 0 R/Count ${outline.length}>>`)
      bookmarks = `/Outlines ${top} 0 R/PageMode/${outline.length > 1 ? 'UseOutlines' : 'UseNone'}`
    }
    const labels = info.front ? `0<</S/r>>${info.front < ids.length ? info.front + '<</S/D>>' : ''}` : '0<</S/D>>'
    pdf.set(root, `<</Type/Catalog/Pages ${tree} 0 R/Lang(${info.language})/PageLayout/${info.spreads ? 'TwoPageRight' : 'OneColumn'}` +
      `/ViewerPreferences<</DisplayDocTitle true${rightToLeft(info.language) ? '/Direction/R2L' : ''}>>/PageLabels<</Nums[${labels}]>>${bookmarks}>>`)
    const now = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const about = pdf.add(`<</Title ${pdfText(info.title)}${info.author ? '/Author ' + pdfText(info.author) : ''}` +
      `/Creator(Wordhoard)/Producer(Wordhoard)/CreationDate(D:${now}Z)/ModDate(D:${now}Z)>>`)
    return pdf.finish(root, about)
  }
}

const uri = (href: string) => {
  const url = new URL(href).href
  return url.replace(/[()\\]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}
