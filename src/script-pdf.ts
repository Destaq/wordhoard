import { inlineText, plain, scriptText, type Span } from './book-content.ts'
import { bookLanguage, type Load } from './language.ts'
import { chapterName, type Manuscript } from './manuscript.ts'
import { headingTitle } from './markdown.ts'
import type { Draw } from './pdf.ts'
import { loadSetter, Sheets, sizes } from './pdf-pages.ts'
import { bare, isActHeading, printedRows, type PrintedRow } from './script.ts'
import { printedQuotes } from './own-quotes.ts'
import type { Line } from './typeset.ts'

export interface ScriptPart { kind: Exclude<PrintedRow['kind'], 'blank'> | 'act', spans: Span[], joined: boolean }

// A script's title, acts and lines, ready to lay out.
export function readScript(script: Manuscript, only?: number) {
  const project = printedQuotes(script)
  const chapters = project.chapters.map(c => ({title:project.chapters.length > 1 || c.title ? chapterName(project, c) : '', text:c.text}))
  const title = plain(inlineText(headingTitle(project.title))) || 'Untitled'
  const acts = (only === undefined ? chapters : chapters.slice(only, only + 1)).map(act => {
    const parts: ScriptPart[] = []
    if (act.title) parts.push({kind:'act', spans:inlineText(act.title), joined:false})
    let previous = ''
    for (const row of printedRows(act.text)) {
      if (row.kind !== 'blank') parts.push({kind:row.kind, spans:row.kind === 'page' ? [] : scriptText(bare(row)), joined:row.kind === 'action' && previous === 'action'})
      previous = row.kind
    }
    return {title:act.title, parts}
  })
  return {title:only !== undefined && acts[0]?.title && project.chapters.length > 1 ? title + ' - ' + acts[0].title : title, cover:title, acts,
    language:bookLanguage(chapters.map(c => c.text))}
}
export type Script = ReturnType<typeof readScript>

// Standard screenplay layout in inches: ten letters to the inch, six lines
// to the inch, about a minute of film to a page.
const inch = 72, left = 1.5 * inch, lead = 12
const columns = {
  act: [0, 6, 'center'], slug: [0, 6, 'left'], action: [0, 6, 'left'], cue: [2.2, 3.3, 'left'],
  paren: [1.6, 2.4, 'left'], speech: [1, 3.5, 'left'], shift: [0, 6, 'right'], center: [0, 6, 'center'], page: [0, 6, 'left'],
} as const
const upper = new Set(['slug', 'cue', 'act', 'shift'])

export async function scriptPdf(script: Script, options: {
  size: 'letter' | 'a4', author?: string, contact?: string[], load: Load, draw?: Draw,
}) {
  const {width, height} = sizes[options.size], setter = await loadSetter(options.load, '', options.draw), sheets = new Sheets()
  const look = {size:12, code:true}, top = height - inch - 9, depth = Math.floor((height - 2 * inch) / lead)
  const set = (spans: Span[], kind: keyof typeof columns) => {
    const [, wide, align] = columns[kind]
    return setter.paragraph(upper.has(kind) ? spans.map(s => ({...s, text:s.text.toUpperCase()})) : spans, look, {width:wide * inch, align})
  }
  const center = (text: string, y: number) => {
    for (const line of setter.paragraph([{text}], look, {width:5 * inch, align:'center'})) { sheets.line(cover, line, (width - 5 * inch) / 2, y); y -= lead * 1.5 }
    return y
  }
  const cover = sheets.add()
  let y = center(script.cover.toUpperCase(), height * .67)
  if (options.author) {
    y = center('Written by', y - lead * 2)
    center(options.author, y - lead * .5)
  }
  for (const [i, text] of (options.contact ?? []).entries())
    for (const line of setter.paragraph([{text}], look, {width:5 * inch, align:'left'})) sheets.line(cover, line, left, inch + ((options.contact?.length ?? 0) - 1 - i) * lead)

  let page = sheets.add(), row = 0
  const outline: {title: string, target: string}[] = []
  function turn() {
    page = sheets.add()
    row = 0
    const [number] = setter.paragraph([{text:sheets.pages.length - 1 + '.'}], look, {width:inch, align:'right'})
    if (number) sheets.line(page, number, width - 2 * inch, height - inch / 2 - 9)
  }
  const put = (lines: Line[], kind: keyof typeof columns) => {
    for (const line of lines) sheets.line(page, line, left + columns[kind][0] * inch, top - row++ * lead)
  }

  for (const [a, act] of script.acts.entries()) {
    if (a && row) turn()
    const blocks = act.parts.map(part => ({...part, lines:set(part.spans, part.kind)})).filter(b => b.lines.length || b.kind === 'page')
    for (let i = 0; i < blocks.length;) {
      const block = blocks[i]!
      const space = !row || block.joined ? 0 : 1, room = () => depth - row
      if (block.kind === 'page') {
        if (row && i + 1 < blocks.length) turn()
        i++
      } else if (block.kind === 'act') {
        const target = 'act' + a
        sheets.targets.set(target, {page:sheets.pages.length - 1, y:top + lead})
        outline.push({title:plain(block.spans), target})
        put(block.lines, 'act')
        row++
        i++
      } else if (block.kind === 'cue') {
        // A speech can carry on overleaf, with the name repeated.
        let end = i + 1
        while (blocks[end]?.kind === 'paren' || blocks[end]?.kind === 'speech') end++
        const said = blocks.slice(i + 1, end).flatMap(b => b.lines.map(line => ({line, kind:b.kind})))
        let at = 0, name = block.lines
        const long = name.length + said.length
        if (space + long > room() && (long > depth || room() < space + name.length + 3 || said.length < 4)) {
          if (row && (long <= depth || room() < space + name.length + 3)) turn()
        }
        while (true) {
          if (row) row++
          put(name, 'cue')
          const left = said.length - at
          if (left <= room()) { for (const {line, kind} of said.slice(at)) put([line], kind); break }
          let count = Math.min(room() - 1, left - 2)
          while (count > 1 && said[at + count - 1]?.kind === 'paren') count--
          for (const {line, kind} of said.slice(at, at + Math.max(1, count))) put([line], kind)
          at += Math.max(1, count)
          put(set([{text:'(MORE)'}], 'cue'), 'cue')
          turn()
          const who = plain(block.spans)
          name = set([{text:/\(CONT[’']D\)/i.test(who) ? who : who + " (CONT'D)"}], 'cue')
        }
        i = end
      } else {
        const {lines, kind} = block, below = blocks[i + 1]
        // ACT ONE goes to the next page together with the SCENE 1 below it.
        const scene = kind === 'slug' && below?.kind === 'slug' && isActHeading(plain(block.spans)) ? below : undefined
        const following = scene ? blocks[i + 2] : below
        // A scene heading needs some of its scene below it.
        const needed = kind === 'slug' ? lines.length + (scene ? 1 + scene.lines.length : 0) + (following ? 1 + Math.min(2, following.lines.length) + (following.kind === 'cue' ? 1 : 0) : 0) :
          lines.length <= 3 ? lines.length : 2
        if (row && space + needed > room()) turn()
        if (row && !block.joined) row++
        let at = 0
        while (lines.length - at > room()) {
          const count = Math.max(1, Math.min(room(), lines.length - at - 2))
          put(lines.slice(at, at + count), kind)
          at += count
          turn()
        }
        put(lines.slice(at), kind)
        i++
      }
    }
  }
  return {
    pages:sheets.pages.length, missing:setter.missing,
    file:await sheets.finish(setter, {title:script.title, author:options.author ?? '', language:script.language, width, height, spreads:false, front:1, outline}),
  }
}
