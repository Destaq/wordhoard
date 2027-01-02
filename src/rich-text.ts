import { decodeProse, isSceneBreak, lexMarkdown, safeLink } from './markdown.ts'
import { isNumbered, isStageHeading, numberWords } from './script.ts'
import type { Token } from './vendor/marked.esm.ts'

// Writing from another app on its way to Markdown. The Word, OpenDocument,
// RTF and HTML readers all produce these blocks.
export interface Format { bold?: boolean, italic?: boolean, strike?: boolean, highlight?: boolean, href?: string }
export interface Run extends Format { text: string, note?: string }
export interface Block {
  kind: 'body' | 'title' | 'subtitle' | 'heading' | 'quote' | 'break' | 'blank' | 'table'
  runs: Run[]
  level?: number
  list?: {depth: number, ordered: boolean, number: number, done?: boolean}
  rows?: Run[][][]
  indent?: number
}
export interface LeftOut { comments: number, deletions: number, pictures: number }
// `author` is the name in the file's own details.
export interface RichText { blocks: Block[], notes: Map<string, Run[]>, left: LeftOut, author?: string }
export const richText = (): RichText => ({blocks:[], notes:new Map(), left:{comments:0, deletions:0, pictures:0}})
export const plain = (runs: Run[]) => runs.map(run => run.text).join('')

// Joined text must stay under the size of a manuscript, so stop reading a
// document that can never fit.
export const maxText = 16 * 1024 ** 2

const styles = [['href', '['], ['highlight', '=='], ['strike', '~~'], ['bold', '**'], ['italic', '*']] as const
type Style = typeof styles[number][0]
const same = (a: Format, b: Format, key: Style) => (a[key] || undefined) === (b[key] || undefined)
const alike = (a: Run, b: Run) => !a.note && !b.note && styles.every(([key]) => same(a, b, key))
const destination = (url: string) => '](' + url.replaceAll('(', '%28').replaceAll(')', '%29') + ')'
const isNote = (run: Run): run is Run & {note: string} => run.note !== undefined

export const canLink = (url: string) => safeLink(url)

// Join neighbours with the same formatting and move spaces outside it.
function tidy(runs: Run[]) {
  const result: Run[] = []
  const add = (run: Run) => {
    const last = result.at(-1)
    if (last && alike(last, run)) last.text += run.text
    else if (run.text || run.note) result.push({...run})
  }
  const joined: Run[] = []
  for (const run of runs) {
    const last = joined.at(-1)
    if (last && alike(last, run)) last.text += run.text
    else if (run.text || run.note) joined.push({...run})
  }
  for (const [i, run] of joined.entries()) {
    if (isNote(run)) { add({text:'', note:run.note}); continue }
    const core = run.text.trim()
    const before = joined[i - 1], after = joined[i + 1]
    // A space between two italic words stays italic even if Word says not.
    const around: Run = {text:''}
    if (!core && before && after) for (const [key] of styles) {
      if (before[key] && same(before, after, key)) Object.assign(around, {[key]:before[key]})
    }
    if (!core) { add({...around, text:run.text}); continue }
    const lead = run.text.length - run.text.trimStart().length
    const shared = (other?: Run) => {
      const kept: Run = {text:''}
      if (other) for (const [key] of styles) if (run[key] && same(run, other, key)) Object.assign(kept, {[key]:run[key]})
      return kept
    }
    if (lead) add({...shared(before), text:run.text.slice(0, lead)})
    add({...run, text:core})
    if (lead + core.length < run.text.length) add({...shared(after), text:run.text.slice(lead + core.length)})
  }
  return result
}

const special = /[\\`*_~=\[\]<>&|]/g
function write(runs: Run[], escape: boolean) {
  let text = '', open: Style[] = [], url = ''
  const until = (from: number, key: Style) => {
    const first = runs[from]
    let i = from + 1
    while (first && i < runs.length && !!runs[i] && same(first, runs[i] ?? first, key)) i++
    return i
  }
  const shut = (count: number) => {
    for (const key of open.splice(count).reverse()) text += key === 'href' ? destination(url) : styles.find(s => s[0] === key)?.[1]
  }
  for (const [i, run] of runs.entries()) {
    if (isNote(run)) { shut(0); text += '[^' + run.note + ']'; continue }
    const keep = open.findIndex(key => !run[key] || key === 'href' && run.href !== url)
    if (keep >= 0) shut(keep)
    // The style that lasts longest goes on the outside.
    const fresh = styles.map(s => s[0]).filter(key => run[key] && !open.includes(key))
      .sort((a, b) => until(i, b) - until(i, a))
    for (const key of fresh) {
      if (key === 'href') url = run.href ?? ''
      text += styles.find(s => s[0] === key)?.[1]
      open.push(key)
    }
    text += escape ? run.text.replace(special, '\\$&') : run.text
  }
  shut(0)
  return text
}

// What the page will show for this Markdown, or nothing if part of it
// would turn into something else.
function shown(tokens: Token[], format: Format, out: Run[]): boolean {
  return tokens.every(token => {
    switch (token.type) {
      case 'br': out.push({text:'\n'}); return true
      case 'escape': out.push({...format, text:token.text}); return true
      case 'footnote': out.push({text:'', note:token.text}); return true
      case 'text': case 'strong': case 'em': case 'del': case 'highlight': case 'link': {
        const link = token.type === 'link' && token.raw.startsWith('[')
        const next = token.type === 'strong' ? {...format, bold:true} : token.type === 'em' ? {...format, italic:true} :
          token.type === 'del' ? {...format, strike:true} : token.type === 'highlight' ? {...format, highlight:true} :
          link ? {...format, href:decodeProse(token.href)} : format
        if ('tokens' in token && token.tokens) return shown(token.tokens, next, out)
        out.push({...next, text:token.type === 'text' ? decodeProse(token.text) : 'text' in token ? token.text : ''})
        return true
      }
      default: return false
    }
  })
}
// Compare letters with their formatting. A space has no visible slant.
function signature(runs: Run[], formatted: boolean) {
  const joined: string[] = []
  let last: Run | undefined
  for (const run of runs) {
    if (isNote(run)) { joined.push('\u0001' + run.note + '\u0001'); last = undefined; continue }
    for (const part of run.text.split(/(\s+)/)) {
      if (!part) continue
      if (!part.trim()) { joined.push(part.includes('\n') ? '\n' : ' '); continue }
      if (formatted && !(last && alike(last, run))) {
        joined.push('\u0002' + styles.map(([key]) => key === 'href' ? destination(run.href ?? '') : run[key] ? 1 : 0).join() + '\u0002')
      }
      last = run
      joined.push(part)
    }
  }
  return joined.join('')
}
// `mark` is '## ' for the name of a chapter, where fewer things need care.
function reads(text: string, runs: Run[], formatted = true, mark = '') {
  const [token, ...rest] = lexMarkdown(mark + text), found: Run[] = []
  return token?.type === (mark ? 'heading' : 'paragraph') && !rest.length && shown(token.tokens ?? [], {}, found) &&
    signature(found, formatted) === signature(runs, formatted)
}

// Punctuation just inside a closing mark can stop Markdown from seeing it,
// as in *"Hello,"*she. Leave that punctuation upright.
function trimEdges(runs: Run[]) {
  return runs.flatMap(run => {
    if (!styles.some(([key]) => run[key]) || isNote(run)) return [run]
    const match = /^([\p{P}\p{S}]*)(.*?)([\p{P}\p{S}]*)$/su.exec(run.text)
    if (!match?.[2]) return [run]
    return [{text:match[1] ?? ''}, {...run, text:match[2]}, {text:match[3] ?? ''}].filter(run => run.text)
  })
}
const bare = (runs: Run[]) => runs.map(({text, note}) => note === undefined ? {text} : {text, note})
const lineStart = (text: string) => text.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2').replace(/^([-+#>=:|~])/, '\\$1')
const lineEnd = (text: string) => text.replace(/(^|\s)(#+)$/, '$1\\$2')
// A name appears as it is in the outline and above the page, so it keeps
// only the backslashes it can't do without.
function unescaped(text: string, runs: Run[], mark: string) {
  for (let i = text.length - 2; i >= 0; i--) {
    const less = text.slice(0, i) + text.slice(i + 1)
    if (text[i] === '\\' && reads(less, runs, true, mark)) text = less
  }
  return text
}

function line(runs: Run[], mark = '') {
  runs = tidy(runs)
  const start = mark ? lineEnd : lineStart
  const text = plain(runs)
  // Most lines of prose have nothing Markdown would notice.
  if (runs.length === 1 && !runs.some(run => styles.some(([key]) => run[key]) || run.note) &&
      /^[\p{L}"'“‘„«—–…(¿¡]/u.test(text) && !/[\\`*_~=\[<&|]/.test(text)) return text
  const attempts: [Run[], boolean][] = [[runs, false], [runs, true]]
  for (const [parts, escape] of attempts) {
    const out = write(parts, escape)
    if (reads(out, runs, true, mark)) return mark ? unescaped(out, runs, mark) : out
    const marked = start(out)
    if (reads(marked, runs, true, mark)) return mark ? unescaped(marked, runs, mark) : marked
  }
  const upright = tidy(trimEdges(runs))
  const fallback = start(write(upright, true))
  if (reads(fallback, upright, true, mark)) return fallback
  // Keep every style that works on its own, then give up on the rest.
  let kept = bare(runs)
  if (runs.length <= 100) for (const [i, run] of runs.entries()) {
    const tried = kept.map((other, at) => at === i ? run : other)
    if (reads(start(write(tidy(tried), true)), tried, true, mark)) kept = tried
  }
  const safe = start(write(tidy(kept), true))
  return reads(safe, runs, false, mark) ? safe : write(bare(runs), true)
}

function splitLines(runs: Run[]) {
  const lines: Run[][] = [[]]
  for (const run of runs) {
    for (const [i, text] of run.text.split(/[\n\u2028\u2029]/).entries()) {
      if (i) lines.push([])
      lines.at(-1)?.push({...run, text})
    }
  }
  // Spaces and tabs at the start are an indent, which would become code.
  return lines.map(runs => {
    runs = runs.filter(run => run.text || run.note)
    while (runs[0] && !runs[0].note && !runs[0].text.trim()) runs.shift()
    const first = runs[0], last = runs.at(-1)
    if (first && !first.note) runs[0] = {...first, text:first.text.trimStart()}
    if (last && !last.note) runs[runs.length - 1] = {...runs[runs.length - 1], text:(runs.at(-1)?.text ?? '').trimEnd()}
    return runs
  })
}
function paragraph(runs: Run[]) {
  const lines = splitLines(runs).map(runs => runs.length ? line(runs) : '').filter(Boolean)
  const text = lines.join('\n')
  // A line of dashes can turn the one above it into a heading.
  return lines.length < 2 || reads(text, runs, false) ? text : lines.join('\n\n')
}
const flat = (runs: Run[]) => runs.map(run => ({...run, text:run.text.replace(/\s+/g, ' ')}))
const inline = (runs: Run[], mark = '') => line(splitLines(flat(runs))[0] ?? [], mark)

// The names writers give their chapters when they don't use heading styles.
const number = '(?:\\d{1,3}|[ivxlc]{1,7}|' + numberWords + ')'
const chapterLine = new RegExp('^(?:(?:chapter|part) ' + number + '(?:\\s*[:.–—-]\\s*[^\\n]{1,80}|[.:]?)|prologue|epilogue|interlude)$', 'i')
export const isChapterLine = (text: string) => chapterLine.test(text.trim().replace(/\s+/g, ' '))

const ornaments = /^(?:[*#•·~–—_=◆◇■□●○❦♦§+-]\s*){2,}$/u
export function isDivider(text: string) {
  text = text.trim()
  return !!text && (isSceneBreak(text) || ornaments.test(text) || /^o\s?0\s?o$/i.test(text))
}

function cut(runs: Run[], length: number) {
  return runs.flatMap(run => {
    const text = run.text.slice(length)
    length = Math.max(0, length - run.text.length)
    return text || run.note !== undefined ? [{...run, text}] : []
  })
}

// Settle what each heading is. Chapters become ## as in Wordhoard's own
// Markdown, whichever heading style the document used for them.
function arrange(source: Block[], paste: boolean) {
  let blocks = source.flatMap<Block>(block => {
    const text = plain(block.runs).trim(), note = block.runs.some(run => run.note)
    if (block.kind === 'break' || block.kind === 'table') return [block]
    if (!text && !note) return block.kind === 'blank' || block.kind === 'body' ? [{kind:'blank', runs:[]}] : []
    if (!block.list && isDivider(text)) return [{kind:'break', runs:isSceneBreak(text) ? [{text}] : []}]
    if (block.kind === 'heading' && text.length > 250) return [{...block, kind:'body'}]
    return [block]
  })
  // Some apps write the bullet or number of a list as text and a tab.
  const indents: number[] = []
  blocks = blocks.map(block => {
    if (block.kind !== 'body' || block.list) { indents.length = 0; return block }
    const [raw, bullet, count] = /^\s*(?:([•●◦▪‣⁃·-])|(\d{1,3})[.)]?)[ ]*\t\s*/u.exec(plain(block.runs)) ?? []
    if (!raw) { indents.length = 0; return block }
    const indent = block.indent ?? 0
    while (indents.length && (indents.at(-1) ?? 0) >= indent) indents.pop()
    indents.push(indent)
    return {...block, runs:cut(block.runs, raw.length), list:{depth:indents.length - 1, ordered:!bullet, number:Number(count ?? 0)}}
  })
  if (paste) return blocks.map<Block>(block => block.kind === 'title' ? {...block, kind:'heading', level:1} :
    block.kind === 'heading' ? {...block, level:Math.min(6, Math.max(1, block.level ?? 1))} : block)
  // The contents page itself is left out, so its heading has nothing below.
  blocks = blocks.filter((block, i) => !(block.kind === 'heading' && /^(?:table of )?contents$/i.test(plain(block.runs).trim()) &&
    /^(?:heading|title)$/.test(blocks.slice(i + 1, i + 20).find(next => next.kind !== 'blank')?.kind ?? 'heading')))
  const titles = blocks.filter(block => block.kind === 'title')
  const first = blocks.find(block => block.kind !== 'blank')
  // Contact details can come before the title. Titles apart from each
  // other, or deep in the text, are chapters in the wrong style.
  const written = blocks.filter(block => block.kind !== 'blank'), at = written.findIndex(block => block.kind === 'title')
  if (titles.length && (at > 9 || titles.some((title, i) => written[at + i] !== title) || written.slice(0, at).some(b => b.kind === 'heading'))) {
    blocks = blocks.map(block => block.kind === 'title' ? {...block, kind:'heading', level:0} : block)
  }
  if (!blocks.some(block => block.kind === 'heading')) {
    blocks = blocks.map(block => block.kind === 'body' && !block.list && isChapterLine(plain(block.runs)) ? {...block, kind:'heading', level:1} : block)
  }
  const headings = blocks.filter(block => block.kind === 'heading')
  const top = headings.reduce((least, h) => Math.min(least, h.level ?? 1), 9), tops = headings.filter(h => (h.level ?? 1) === top)
  const lead = tops[0]
  if (lead && tops.length === 1 && lead === first && !isChapterLine(plain(lead.runs))) {
    blocks = blocks.map(block => block === lead ? {...block, kind:'title'} : block)
    headings.shift()
  }
  const levels = [...new Set(headings.map(h => h.level ?? 1))].sort((a, b) => a - b)
  // A part that goes straight into its first chapter only holds a name.
  const [outer, inner] = levels
  let depth = (level: number) => Math.min(6, levels.indexOf(level) + 2)
  if (outer !== undefined && inner !== undefined) {
    const prose = blocks.filter(block => block.kind !== 'blank'), parts = prose.flatMap((b, i) => b.kind === 'heading' && b.level === outer ? [i] : [])
    const empty = parts.filter(i => prose[i + 1]?.kind === 'heading' && prose[i + 1]?.level === inner).length
    if (parts.length > 1 && empty * 2 > parts.length) depth = level => Math.min(6, Math.max(2, levels.indexOf(level) + 1))
  }
  return blocks.map(block => block.kind === 'heading' ? {...block, level:depth(block.level ?? 1)} : block)
}

// `front` is a line or two on the title page, such as “A novel” and “by …”.
export interface ImportedText { title: string, text: string, front?: string }

// A subtitle and byline between the title and the first chapter. Anything
// else there, such as an epigraph, is part of the writing. A name on its own
// counts below “by”, or if the file's details give it as the author.
// A sentence never counts, even if it starts with “By”.
const sentence = /(?<![\s.]\p{Lu}\p{L}{0,2})[.!?…]["”’]?$/u
const bookLine = /^(?:an? (?:[\p{L}-]+ ){0,2}(?:novel|novella|memoir|story|romance|mystery|thriller)\b)? ?((?:written )?by\b ?(.*))?$/iu
function titlePage(blocks: Block[], author = '') {
  const written = blocks.filter(block => block.kind !== 'blank'), start = written.findIndex(block => block.kind !== 'title')
  const end = written.findIndex(block => block.kind === 'heading'), lines = written.slice(start, end)
  const spaces = (text: string) => text.replace(/\s+/g, ' ').trim(), names = author.toLowerCase().split(';').map(spaces)
  let by = false
  function belongs(line: string) {
    line = spaces(line)
    const below = by, [, credit, name] = bookLine.exec(line) ?? []
    by = !!credit && !name
    return names.includes(line.toLowerCase()) || (name || below ? /^\p{Lu}/u.test(name || line) && !sentence.test(line) : bookLine.test(line))
  }
  return start > 0 && end > start && lines.length <= 4 && lines.every(({kind, list, runs}) => {
    const text = plain(runs).trim(), known = text.split('\n').filter(line => line.trim()).map(belongs)
    return !list && text.length <= 100 && !runs.some(run => run.note) && (kind === 'subtitle' || kind === 'body' && known.every(Boolean))
  }) ? lines : []
}

// The title comes back on its own so the project can use it as its name.
// A paste joins writing that has a title already, so its headings stay as
// they are and its notes count on from the ones in use.
export function toMarkdown(document: RichText, {paste = false, notes:used = 0} = {}): ImportedText {
  const arranged = arrange(document.blocks, paste), front = paste ? [] : titlePage(arranged, document.author)
  const blocks = arranged.filter(block => !front.includes(block))
  const notes = new Map<string, string>()
  let pending: string[] = [], out = '', title: Run[] = [], previous: Block | undefined, blanks = 0
  const widths: {depth: number, width: number}[] = []
  const rename = (runs: Run[]) => runs.flatMap(run => {
    if (run.note === undefined) return [run]
    if (!document.notes.has(run.note)) return []
    let id = notes.get(run.note)
    if (!id) {
      notes.set(run.note, id = String(used + notes.size + 1))
      pending.push(run.note)
    }
    return [{...run, note:id}]
  })
  function add(text: string, gap = '\n\n') {
    if (!text) return
    out += (out ? gap : '') + text
    if (out.length > maxText) throw new RangeError('Too much text')
  }
  // Each note goes at the end of the chapter that mentions it.
  function flushNotes() {
    // A note can mention another note.
    while (pending.length) {
      const ids = pending
      pending = []
      for (const [i, id] of ids.entries()) {
        const body = inline(rename(document.notes.get(id) ?? []).filter(run => run.text || run.note !== notes.get(id)))
        add('[^' + notes.get(id) + ']: ' + body, i ? '\n' : '\n\n')
      }
    }
  }
  // Writers who press Return twice after every paragraph don't mean a scene
  // break each time. Elsewhere an empty line is a deliberate gap. Only
  // paragraphs next to each other can tell, not the lines around a heading.
  const body = (block?: Block) => block?.kind === 'body' && !block.list
  const written = blocks.filter(block => block.kind !== 'blank')
  const prose = written.filter((block, i) => body(block) && (body(written[i - 1]) || body(written[i + 1]))).length
  const single = blocks.filter((block, i) => block.kind !== 'blank' || blocks[i - 1]?.kind !== 'blank')
  const gaps = single.filter((block, i) => block.kind === 'blank' && body(single[i - 1]) && body(single[i + 1])).length
  const spaced = gaps * 3 > prose

  for (const block of blocks) {
    if (block.kind === 'blank') { blanks++; continue }
    const wide = !spaced && blanks && previous?.kind === 'body' && block.kind === 'body' && !previous.list && !block.list
    const runs = rename(block.runs)
    if (!block.list) widths.length = 0
    if (block.kind === 'title') { title.push(...(title.length ? [{text:' '}] : []), ...block.runs.filter(run => !run.note)); continue }
    if (block.kind === 'heading') {
      // The title page doesn't count as a chapter with notes of its own.
      const level = block.level ?? 2
      const lines = splitLines(runs.map(({bold: _, ...run}) => run)).filter(runs => runs.length)
      const parts = lines.map(runs => inline(runs, '## '))
      const text = parts.reduce((all, part, i) => all + (i === 1 && isChapterLine(plain(lines[0] ?? [])) && !/[:.–—-]$/.test(all) ? ': ' : i ? ' ' : '') + part, '')
      // Take the notes of the last chapter before this one adds its own.
      const own = pending.splice(pending.length - block.runs.filter(run => run.note !== undefined && pending.includes(run.note)).length)
      if (level <= 2) flushNotes()
      pending.push(...own)
      add('#'.repeat(level) + ' ' + lineEnd(text))
    } else if (block.kind === 'break') add(plain(runs) || '***')
    else if (block.kind === 'table') {
      const rows = (block.rows ?? []).map(row => row.map(cell => inline(rename(cell)).replace(/(?<!\\)\|/g, '\\|')))
      const width = rows.reduce((most, row) => Math.max(most, row.length), 0)
      const print = (row: string[]) => '| ' + Array.from({length:width}, (_, i) => row[i] ?? '').join(' | ') + ' |'
      const [head = [], ...rest] = rows
      add([print(head), '|' + ' --- |'.repeat(width), ...rest.map(print)].join('\n'))
    } else {
      const text = paragraph(runs)
      if (!text) continue
      if (block.kind === 'quote') {
        const quoted = text.split('\n').map(line => ('> ' + line).trimEnd()).join('\n')
        add(quoted, previous?.kind === 'quote' && !blanks ? '\n>\n' : '\n\n')
      } else if (block.list) {
        const {depth, ordered, number, done} = block.list
        while ((widths.at(-1)?.depth ?? -1) >= depth) widths.pop()
        const indent = widths.reduce((sum, item) => sum + item.width, 0)
        const marker = (ordered && number < 1000 ? number + '.' : '-') + ' '
        widths.push({depth, width:marker.length})
        const lines = text.split('\n').map((line, i) => line && ' '.repeat(indent + (i ? marker.length : 0)) + (i ? '' : marker + (done === undefined ? '' : done ? '[x] ' : '[ ] ')) + line)
        add(lines.join('\n'), previous?.list ? '\n' : '\n\n')
      } else add(text, wide ? '\n\n\n' : '\n\n')
    }
    previous = block
    blanks = 0
  }
  flushNotes()
  const name = plain(title).replace(/\s+/g, ' ').trim()
  return {title:name, text:out ? out + '\n' : '', ...(front.length && {front:front.map(block => inline(block.runs)).join('\n\n')})}
}

// Fountain is plain text, so a script only needs its lines in the right
// places. A name and its dialogue have no blank line between them. Footnotes
// become notes in the script, which never print.
export function toFountain(document: RichText): ImportedText {
  const noted = (runs: Run[], inside: string[] = []): Run[] => runs.map(run => {
    if (run.note === undefined) return run
    const words = inside.includes(run.note) ? '' : write(tidy(noted(document.notes.get(run.note) ?? [], [...inside, run.note])), false)
    const text = words.replace(/\s+/g, ' ').replace(/\[(?=\[)|\](?=\])/g, '$& ').trim()
    return {text:text && !inside.length ? '[[' + text + ']]' : text}
  })
  const blocks = document.blocks.filter(block => block.kind !== 'table' || block.rows)
  const blank = (block: Block) => block.kind !== 'break' && block.kind !== 'table' && !plain(noted(block.runs)).trim()
  const gaps = blocks.filter(blank).length
  // Some scripts are typed with empty lines, others rely on their styles.
  const typed = gaps * 5 > blocks.length
  let out = '', previous: Block | undefined, empty = true, staged = false
  const title: string[] = []
  for (const block of blocks) {
    if (blank(block)) { empty = true; continue }
    const whole = block.kind === 'table' ? '' : plain(noted(block.runs)).trim(), known = isStageHeading(whole)
    const headed = block.kind === 'heading' && (known || isNumbered(whole))
    if (block.kind === 'title' && !out && !(known && title.length)) { title.push(plain(block.runs).trim()); continue }
    const speech = (block.indent ?? 0) >= 700 && (previous?.indent ?? 0) >= 700
    const cue = !!previous && /^[^\p{Ll}]{1,40}(?:\(.*\))?$/u.test(plain(previous.runs).trim())
    const newCue = speech && (block.indent ?? 0) > (previous?.indent ?? 0) && /^[^\p{Ll}(]{1,40}(?:\(.*\))?$/u.test(plain(block.runs).trim())
    const joined = !headed && (typed ? !empty : speech && !newCue && (cue || (previous?.indent ?? 0) >= 700))
    // Plays often have their headings in bold or underlined. Inside a speech
    // such a line is just one of the lines.
    const stage: boolean = headed || known && (!joined || staged)
    const text = stage ? (known ? '' : '.') + whole : block.kind === 'break' ? '***' : block.kind === 'table'
      ? (block.rows ?? []).map(row => row.map(cell => plain(noted(cell)).trim()).join(' ')).join('\n')
      : splitLines(noted(block.runs)).map(runs => write(tidy(runs), false)).filter(Boolean).join('\n')
    const heading = block.kind === 'heading' && !stage && !/^(?:INT|EXT|EST|I\/E)\b/i.test(text)
    out += (out ? joined ? '\n' : '\n\n' : '') + (heading ? '# ' : '') + text
    if (out.length > maxText) throw new RangeError('Too much text')
    previous = block
    empty = false
    staged = stage && known
  }
  return {title:title.join(' ').replace(/\s+/g, ' ').trim(), text:out ? out + '\n' : ''}
}

// A small table keeps its shape. One used for layout, or with several
// paragraphs in a cell, becomes ordinary paragraphs in reading order.
export function tableBlocks(rows: Block[][][]): Block[] {
  const filled = rows.map(row => row.map(cell => cell.filter(block => block.kind !== 'blank' && (block.kind === 'break' || block.kind === 'table' || plain(block.runs).trim()))))
    .filter(row => row.some(cell => cell.length))
  const simple = filled.length > 1 && filled.every(row => row.length <= 20 && row.every(cell => !cell[1] &&
    (!cell[0] || cell[0].kind === 'body' && !cell[0].list || cell[0].kind === 'heading')))
  if (!simple || !filled.some(row => row.length > 1)) return filled.flat(2)
  return [{kind:'table', runs:[], rows:filled.map((row, i) => row.map(cell => (cell[0]?.runs ?? []).map(({bold, ...run}) => i && bold ? {...run, bold} : run)))}]
}
