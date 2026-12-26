import { canLink, isChapterLine, maxText, plain, richText, tableBlocks, type Block, type RichText, type Run } from './rich-text.ts'
import type { Archive } from './unzip.ts'
import { readXml, type Attribute } from './xml.ts'

const office = 'schemas.openxmlformats.org/', strict = 'purl.oclc.org/ooxml/'
function namespace(uri: string) {
  const path = uri.replace(/^https?:\/\//, '').replace(office, '').replace(strict, '')
  if (/^wordprocessingml\/(2006\/)?main$/.test(path)) return 'w'
  if (/^officeDocument\/(2006\/)?relationships$/.test(path)) return 'r'
  if (/^officeDocument\/(2006\/)?math$/.test(path)) return 'm'
  if (/^drawingml\/(2006\/)?main$/.test(path)) return 'a'
  if (uri === 'http://schemas.openxmlformats.org/markup-compatibility/2006') return 'mc'
  if (uri === 'urn:schemas-microsoft-com:vml') return 'v'
  if (uri === 'urn:schemas-microsoft-com:office:office') return 'o'
  if (uri === 'http://schemas.microsoft.com/office/word/2010/wordml') return 'w14'
  if (/^package\/2006\/(relationships|content-types)$/.test(path)) return ''
}

// undefined means the style says nothing, so a parent style can decide.
interface Look { bold?: boolean, italic?: boolean, strike?: boolean, highlight?: boolean, underline?: boolean, hidden?: boolean, caps?: boolean }
const looks = ['bold', 'italic', 'strike', 'highlight', 'underline', 'hidden', 'caps'] as const
interface Layout { style?: string, outline?: number, list?: string, depth?: number, left?: number, right?: number, rule?: boolean, box?: boolean }
interface Style { name: string, base?: string, look: Look, layout: Layout }
interface Level { format: string, text: string, start: number, style?: string }

const drawn = (value?: string) => !!value && value !== 'none' && value !== 'nil'
const on = (value?: string) => !(value === '0' || value === 'false' || value === 'off' || value === 'none')
// Google Docs saves a highlight as shading. White or gray paper is not one.
export function shaded(fill?: string) {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(fill ?? '')
  if (!match) return false
  const [r = 0, g = 0, b = 0] = match.slice(1).map(s => parseInt(s, 16))
  return Math.max(r, g, b) - Math.min(r, g, b) > 24
}

function readLook(name: string, attribute: Attribute, look: Look) {
  const value = attribute('w:val')
  switch (name) {
    case 'w:b': look.bold = on(value); break
    case 'w:i': look.italic = on(value); break
    case 'w:strike': case 'w:dstrike': look.strike = look.strike || on(value); break
    case 'w:highlight': look.highlight = on(value) && value !== 'white'; break
    case 'w:shd': look.highlight ||= shaded(attribute('w:fill')); break
    case 'w:u': look.underline = drawn(value); break
    case 'w:vanish': look.hidden = on(value); break
    case 'w:caps': look.caps = on(value); break
  }
}
const integer = (value?: string) => {
  const n = value === undefined ? NaN : Math.trunc(Number(value))
  return Number.isSafeInteger(n) ? n : undefined
}
function readLayout(name: string, attribute: Attribute, layout: Layout) {
  switch (name) {
    case 'w:pStyle': layout.style = attribute('w:val'); break
    case 'w:outlineLvl': layout.outline = integer(attribute('w:val')); break
    case 'w:numId': layout.list = attribute('w:val'); break
    case 'w:ilvl': layout.depth = Math.max(0, Math.min(8, integer(attribute('w:val')) ?? 0)); break
    case 'w:ind':
      layout.left = integer(attribute('w:left') ?? attribute('w:start')) ?? layout.left
      layout.right = integer(attribute('w:right') ?? attribute('w:end')) ?? layout.right
      break
    case 'w:bottom': layout.rule = drawn(attribute('w:val')); break
    case 'w:top': case 'w:left': case 'w:right': if (drawn(attribute('w:val'))) layout.box = true; break
  }
}
// Old values inside a tracked formatting change use the same tags.
const change = (name: string) => /^w:(?:rPr|pPr|numbering|sectPr|tblPr|tcPr|trPr|tblGrid|tblPrEx)Change$/.test(name)

function readStyles(xml: string) {
  const styles = new Map<string, Style>(), base: Look = {}
  let style: Style | undefined, normal = ''
  readXml(xml, namespace, {
    open(name, attribute, parents) {
      if (change(name) || name === 'w:tblStylePr') return true
      const parent = parents.at(-1)
      if (name === 'w:style') {
        style = {name:'', look:{}, layout:{}}
        const id = attribute('w:styleId') ?? ''
        styles.set(id, style)
        if (attribute('w:type') === 'paragraph' && attribute('w:default') && on(attribute('w:default'))) normal = id
      } else if (parent === 'w:rPr') readLook(name, attribute, style ? style.look : parents.includes('w:docDefaults') ? base : {})
      else if (style) {
        if (name === 'w:name') style.name = (attribute('w:val') ?? '').toLowerCase()
        else if (name === 'w:basedOn') style.base = attribute('w:val')
        else if (parent === 'w:pPr' || parent === 'w:numPr') readLayout(name, attribute, style.layout)
      }
    },
    close(name) { if (name === 'w:style') style = undefined },
  })
  // Follow each style to its base once, whatever the file claims.
  function chain(id?: string) {
    const list: Style[] = [], seen = new Set<string>()
    while (id !== undefined && !seen.has(id)) {
      seen.add(id)
      const style = styles.get(id)
      if (!style) break
      list.push(style)
      id = style.base
    }
    return list
  }
  const cache = new Map<string, ReturnType<typeof resolve>>()
  function resolve(id: string) {
    const list = chain(id), look: Look = {}, layout: Layout = {}
    let listStyle: string | undefined
    for (const style of list) {
      for (const key of looks) look[key] ??= style.look[key]
      if (layout.list === undefined && style.layout.list !== undefined) listStyle = [...styles].find(([, other]) => other === style)?.[0]
      layout.outline ??= style.layout.outline
      layout.list ??= style.layout.list
      layout.depth ??= style.layout.depth
      layout.left ??= style.layout.left
      layout.right ??= style.layout.right
    }
    return {names:list.map(style => style.name), look, layout, listStyle}
  }
  return {base, normal, get(id = '') {
    let known = cache.get(id)
    if (!known) cache.set(id, known = resolve(id))
    return known
  }}
}

function readNumbering(xml: string) {
  const abstracts = new Map<string, Map<number, Level>>(), lists = new Map<string, {abstract: string, starts: Map<number, number>}>()
  let levels: Map<number, Level> | undefined, level: Level | undefined, depth = 0, list: {abstract: string, starts: Map<number, number>} | undefined
  readXml(xml, namespace, {
    open(name, attribute, parents) {
      const value = attribute('w:val')
      if (name === 'mc:Fallback' || name === 'w:numPicBullet') return true
      if (name === 'w:abstractNum') abstracts.set(attribute('w:abstractNumId') ?? '', levels = new Map())
      else if (name === 'w:num') lists.set(attribute('w:numId') ?? '', list = {abstract:'', starts:new Map()})
      else if (name === 'w:abstractNumId' && list) list.abstract = value ?? ''
      else if (name === 'w:lvlOverride') depth = integer(attribute('w:ilvl')) ?? 0
      else if (name === 'w:startOverride' && list) list.starts.set(depth, integer(value) ?? 1)
      else if (name === 'w:lvl' && levels && !parents.includes('w:num')) {
        levels.set(integer(attribute('w:ilvl')) ?? 0, level = {format:'decimal', text:'', start:1})
      } else if (level && parents.at(-1) === 'w:lvl') {
        if (name === 'w:start') level.start = integer(value) ?? 1
        else if (name === 'w:numFmt') level.format = value ?? 'decimal'
        else if (name === 'w:lvlText') level.text = value ?? ''
        else if (name === 'w:pStyle') level.style = value
      }
    },
    close(name) {
      if (name === 'w:abstractNum') levels = undefined
      if (name === 'w:num') list = undefined
      if (name === 'w:lvl') level = undefined
    },
  })
  return {abstracts, lists}
}

const small = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
function numeral(n: number, format: string) {
  if (/Roman$/.test(format) && n > 0 && n < 4000) {
    let left = n, text = ''
    for (const [value, mark] of [[1000,'m'],[900,'cm'],[500,'d'],[400,'cd'],[100,'c'],[90,'xc'],[50,'l'],[40,'xl'],[10,'x'],[9,'ix'],[5,'v'],[4,'iv'],[1,'i']] as const) {
      while (left >= value) { text += mark; left -= value }
    }
    return format === 'upperRoman' ? text.toUpperCase() : text
  }
  if (/Letter$/.test(format) && n > 0 && n < 700) {
    const text = String.fromCharCode(97 + (n - 1) % 26).repeat(Math.ceil(n / 26))
    return format === 'upperLetter' ? text.toUpperCase() : text
  }
  if (format === 'cardinalText' && n > 0 && n < 100) {
    const text = n < 20 ? small[n] ?? '' : (tens[Math.floor(n / 10)] ?? '') + (n % 10 ? '-' + small[n % 10] : '')
    return text.charAt(0).toUpperCase() + text.slice(1)
  }
  return format === 'decimalZero' && n < 10 ? '0' + n : String(n)
}

type Links = Map<string, {target: string, type: string, outside: boolean}>
export function readRelations(xml = '') {
  const links: Links = new Map()
  if (xml) readXml(xml, namespace, {open(name, attribute) {
    if (name === 'Relationship') links.set(attribute('Id') ?? '', {target:attribute('Target') ?? '',
      type:attribute('Type') ?? '', outside:attribute('TargetMode') === 'External'})
  }})
  return links
}

interface Piece {
  runs: Run[]
  layout: Layout
  after: Block[]
  look?: Look
  charStyle?: string
  merge?: boolean
  contents?: boolean
}
interface Grid { rows: Block[][][], removed?: boolean }

interface Shared { styles: ReturnType<typeof readStyles>, numbering: ReturnType<typeof readNumbering>, links: Links, notes?: string, result: RichText }
// The body and each file of notes have the same structure. A field that never
// ends would hide the rest of the text, so read again without the ones in `broken`.
function readBody(xml: string, shared: Shared, broken?: Set<number>): Block[] {
  const {styles, numbering, links, notes:noteTag, result} = shared, left = {...result.left}
  const blocks: Block[] = [], outputs: Block[][] = [blocks], pieces: Piece[] = [], grids: Grid[] = []
  const counters = new Map<string, number[]>(), started = new Set<string>()
  const fields: {code: string, result: boolean, id?: number}[] = [], hrefs: (string | undefined)[] = []
  let piece: Piece | undefined, held: Run[] = [], size = 0, contents = 0, wanted = '', begun = 0
  const put = (block: Block) => { outputs.at(-1)?.push(block) }

  function add(text: string, note?: string) {
    if (!piece) return
    const field = fields.findLast(f => /^\s*(?:HYPERLINK|TOC)\b/.test(f.code))
    if (fields.some(f => !f.result) || contents || fields.some(f => /^\s*TOC\b/.test(f.code))) { piece.contents = true; return }
    const own = piece.look ?? {}, base = styles.get(piece.layout.style ?? styles.normal), char = piece.charStyle ? styles.get(piece.charStyle).look : {}
    const heading = kind(piece) !== 'body'
    // Two styles that are both italic cancel out, as they do in Word.
    const look = (key: typeof looks[number]) => own[key] ?? (heading ? !!char[key] : !!styles.base[key] || !!base.look[key] !== !!char[key])
    if (look('hidden')) return
    if (look('caps') && !heading) text = text.toUpperCase()
    size += text.length
    if (size > maxText) throw new RangeError('Too much text')
    const run: Run = note === undefined ? {text} : {text:'', note}
    if (note === undefined) {
      const code = field && /^\s*HYPERLINK\s+(?:\\[a-z]\s+)*"([^"]*)"/i.exec(field.code)?.[1]
      const href = hrefs.findLast(Boolean) ?? code
      if (href && canLink(href)) run.href = href
      if (look('bold')) run.bold = true
      // Manuscripts underline what a printed page sets in italics.
      if (look('italic') || look('underline') && !field && !hrefs.length && !heading) run.italic = true
      if (look('strike')) run.strike = true
      if (look('highlight')) run.highlight = true
    }
    piece.runs.push(run)
  }
  function kind({layout}: Piece): Block['kind'] {
    const {names, layout:base} = styles.get(layout.style ?? styles.normal)
    // A subtitle's style can be based on the one of the title.
    const cover = names.find(name => /^(?:title|subtitle|author|byline)$/.test(name))
    if (cover === 'title' && !names[0]?.startsWith('heading')) return 'title'
    if (cover && cover !== 'title') return 'subtitle'
    if (names.some(name => /^heading [1-9]$/.test(name))) return 'heading'
    const outline = layout.outline ?? base.outline
    if (outline !== undefined && outline >= 0 && outline < 9) return 'heading'
    if (names.some(name => /^(?:intense quote|quote|block text|block quote|quotations)$/.test(name))) return 'quote'
    return 'body'
  }
  function finish(piece: Piece) {
    const {layout} = piece, base = styles.get(layout.style ?? styles.normal), type = kind(piece)
    if (piece.contents && !plain(piece.runs).trim() || base.names.some(name => /^(?:toc \d|toc heading|table of figures)$/.test(name))) return
    const left = layout.left ?? base.layout.left ?? 0, right = layout.right ?? base.layout.right ?? 0
    const block: Block = {kind:type, runs:piece.runs, ...(left > 0 && {indent:left})}
    if (type === 'heading') {
      const named = base.names.map(name => /^heading ([1-9])$/.exec(name)?.[1]).find(Boolean)
      block.level = layout.outline !== undefined && layout.outline < 9 ? layout.outline + 1 : named ? Number(named) : (base.layout.outline ?? 0) + 1
    }
    const list = layout.list ?? base.layout.list
    if (list && list !== '0' && type !== 'title') number(block, list, layout.depth ?? (layout.list ? base.layout.depth : undefined), base.listStyle)
    else if (type === 'body' && left >= 360 && right >= 360) block.kind = 'quote'
    const rule = layout.rule && !layout.box && block.kind === 'body' && !block.list
    if (!(rule && !plain(block.runs).trim())) put(block)
    if (rule) put({kind:'break', runs:[]})
  }
  function number(block: Block, id: string, given: number | undefined, style?: string) {
    const list = numbering.lists.get(id), levels = numbering.abstracts.get(list?.abstract ?? '')
    if (!list || !levels) return
    const depth = given ?? [...levels].find(([, level]) => level.style !== undefined && level.style === style)?.[0] ?? 0
    const level = levels.get(depth) ?? {format:'decimal', text:'%1.', start:1}
    let counts = counters.get(list.abstract)
    if (!counts) counters.set(list.abstract, counts = [])
    if (!started.has(id)) {
      started.add(id)
      for (const [at, start] of list.starts) counts[at] = start - 1
    }
    counts[depth] = (counts[depth] ?? level.start - 1) + 1
    counts.length = depth + 1
    if (level.format === 'none') return
    if (level.format === 'bullet') {
      const box = /^[☐☑☒□]$/u.exec(level.text)?.[0]
      if (block.kind !== 'heading') block.list = {depth, ordered:false, number:0, ...(box && {done:box === '☑' || box === '☒'})}
      return
    }
    const label = level.text.replace(/%([1-9])/g, (_, n: string) => {
      const at = Number(n) - 1, other = levels.get(at)
      return numeral(counts[at] ?? other?.start ?? 1, other?.format ?? 'decimal')
    }).trim()
    // "Chapter 3" can be a number that Word adds to an empty line.
    const text = plain(block.runs).trim(), chapter = isChapterLine(label)
    if (block.kind === 'heading' || /\p{L}{2}/u.test(level.text)) {
      if (label) block.runs.unshift({text:label + (text ? chapter && !/[:.–—-]$/.test(label) ? ': ' : ' ' : '')})
      if (chapter && block.kind === 'body') { block.kind = 'heading'; block.level ??= 1 }
    } else block.list = {depth, ordered:true, number:Math.max(0, counts[depth] ?? 1)}
  }

  const inNote = () => !noteTag || wanted
  readXml(xml, namespace, {
    open(name, attribute, parents) {
      const parent = parents.at(-1)
      if (change(name)) return true
      if (name === noteTag) {
        // Separator lines are stored as notes as well.
        const type = attribute('w:type')
        if (type && type !== 'normal') return true
        wanted = noteTag + attribute('w:id')
        return
      }
      if (parent === 'w:rPr') {
        const owner = parents.at(-2)
        if (owner === 'w:pPr' && piece && (name === 'w:del' || name === 'w:moveFrom')) piece.merge = true
        if (owner === 'w:r' && piece) {
          if (name === 'w:rStyle') piece.charStyle = attribute('w:val')
          else readLook(name, attribute, piece.look ??= {})
        }
        return
      }
      if (parent === 'w:pPr' || parent === 'w:numPr' || parent === 'w:pBdr') {
        if (piece && !(parent === 'w:pPr' && (name === 'w:left' || name === 'w:right'))) readLayout(name, attribute, piece.layout)
        return
      }
      switch (name) {
        case 'w:del': case 'w:moveFrom':
          if (parent === 'w:trPr') { const grid = grids.at(-1); if (grid) grid.removed = true; return true }
          result.left.deletions++
          return true
        case 'mc:Fallback': case 'w:rt': case 'w:sdtEndPr': case 'w:comment': case 'w:sectPr': return true
        case 'w:p':
          piece = {runs:held, layout:{}, after:[]}
          held = []
          pieces.push(piece)
          outputs.push(piece.after)
          break
        case 'w:r': if (piece) piece.look = piece.charStyle = undefined; break
        case 'w:tab': case 'w:ptab': if (parent === 'w:r') add('\t'); break
        case 'w:br':
          // Text can go on after a page break in the same paragraph.
          add('\n')
          break
        case 'w:cr': add('\n'); break
        case 'w:noBreakHyphen': add('‑'); break
        case 'w:sym': {
          const code = parseInt(attribute('w:char') ?? '', 16)
          // Symbol fonts keep their pictures in a private range.
          add(code >= 32 && code < 0xd800 ? String.fromCharCode(code) : '•')
          break
        }
        case 'w:hyperlink': {
          const link = links.get(attribute('r:id') ?? '')
          hrefs.push(link?.outside ? link.target : undefined)
          break
        }
        case 'w:fldSimple': fields.push({code:attribute('w:instr') ?? '', result:true}); break
        case 'w:fldChar': {
          const type = attribute('w:fldCharType'), field = fields.at(-1)
          if (type === 'begin') { begun++; if (!broken?.has(begun)) fields.push({code:'', result:false, id:begun}) }
          else if (type === 'separate' && field) field.result = true
          else if (type === 'end') fields.pop()
          break
        }
        case 'w:docPartGallery': if (/table of contents/i.test(attribute('w:val') ?? '')) contents = parents.filter(p => p === 'w:sdt').length; break
        case 'w:footnoteReference': case 'w:endnoteReference':
          add('', name.replace('Reference', '') + attribute('w:id'))
          break
        case 'w:commentReference': result.left.comments++; break
        case 'a:blip': case 'v:imagedata': result.left.pictures++; break
        case 'v:rect': if (/^(?:t|true|1)$/.test(attribute('o:hr') ?? '')) piece?.after.push({kind:'break', runs:[]}); break
        case 'w:tbl': grids.push({rows:[]}); break
        case 'w:tr': { const grid = grids.at(-1); if (grid) { grid.rows.push([]); grid.removed = false } break }
        case 'w:tc': {
          const cell: Block[] = []
          grids.at(-1)?.rows.at(-1)?.push(cell)
          outputs.push(cell)
          break
        }
        case 'w:gridSpan': {
          const row = grids.at(-1)?.rows.at(-1), span = Math.min(20, integer(attribute('w:val')) ?? 1)
          for (let i = 1; i < span; i++) row?.push([])
        }
      }
    },
    text(text, parents) {
      const parent = parents.at(-1)
      if (parent === 'w:t' || parent === 'm:t') { if (inNote()) add(text.replace(/[\r\n]+/g, ' ')) }
      else if (parent === 'w:instrText') { const field = fields.at(-1); if (field && field.code.length < 5000) field.code += text }
    },
    close(name, parents) {
      switch (name) {
        case noteTag: {
          const id = wanted, body = blocks.splice(0)
          wanted = ''
          result.notes.set(id.replace(/^w:(foot|end)note/, 'w:$1note'), body.flatMap((block, i) => [...(i ? [{text:' '}] : []), ...block.runs]))
          break
        }
        case 'w:p': {
          const done = pieces.pop()
          outputs.pop()
          piece = pieces.at(-1)
          if (!done) break
          // Deleting the end of a paragraph joins it to the next one.
          if (done.merge) held = done.runs
          else finish(done)
          for (const block of done.after) put(block)
          break
        }
        case 'w:hyperlink': hrefs.pop(); break
        case 'w:fldSimple': fields.pop(); break
        case 'w:sdt': if (contents && parents.filter(p => p === 'w:sdt').length < contents) contents = 0; break
        case 'w:tc': outputs.pop(); break
        case 'w:tr': { const grid = grids.at(-1); if (grid?.removed) { grid.rows.pop(); grid.removed = false; result.left.deletions++ } break }
        case 'w:tbl': for (const block of tableBlocks(grids.pop()?.rows ?? [])) put(block)
      }
    },
  })
  if (fields.length && !broken) {
    Object.assign(result.left, left)
    return readBody(xml, shared, new Set(fields.flatMap(field => field.id ?? [])))
  }
  if (held.length) blocks.push({kind:'body', runs:held})
  return blocks
}

const folder = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
function resolve(base: string, target: string) {
  if (target.startsWith('/')) return target.slice(1)
  const parts = folder(base).split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

// The author in the details of a file, which it can do without.
export async function readAuthor(archive: Archive, path: string) {
  const elements = 'http://purl.org/dc/elements/1.1/', meta = 'urn:oasis:names:tc:opendocument:xmlns:meta:1.0'
  let name = ''
  try {
    readXml(await archive.text(path) ?? '<none/>', uri => uri === elements ? 'dc' : uri === meta ? 'meta' : undefined, {
      open(tag) { if (name && /^(?:dc:|meta:initial-)creator$/.test(tag)) name += ';' },
      text(text, parents) { if (/^(?:dc:|meta:initial-)creator$/.test(parents.at(-1) ?? '')) name += text },
    })
  } catch {}
  return name
}

export async function readDocx(archive: Archive): Promise<RichText | undefined> {
  const root = readRelations(await archive.text('_rels/.rels'))
  const main = [...root.values()].find(link => link.type.endsWith('/officeDocument'))
  const path = main ? resolve('', main.target) : 'word/document.xml', source = await archive.text(path)
  if (source === undefined) return
  const links = await archive.text(folder(path) + '_rels/' + path.slice(path.lastIndexOf('/') + 1) + '.rels').then(readRelations)
  const part = async (type: string) => {
    const link = [...links.values()].find(link => link.type.endsWith('/' + type) && !link.outside)
    if (!link) return
    const at = resolve(path, link.target), xml = await archive.text(at)
    return xml === undefined ? undefined : {xml, at}
  }
  const result = richText()
  const shared = {styles:readStyles((await part('styles'))?.xml ?? '<none/>'), numbering:readNumbering((await part('numbering'))?.xml ?? '<none/>'), result}
  for (const type of ['footnote', 'endnote']) {
    const notes = await part(type + 's')
    if (!notes) continue
    const own = readRelations(await archive.text(folder(notes.at) + '_rels/' + notes.at.slice(notes.at.lastIndexOf('/') + 1) + '.rels'))
    readBody(notes.xml, {...shared, links:own, notes:'w:' + type})
  }
  result.blocks = readBody(source, {...shared, links})
  const details = [...root.values()].find(link => link.type.endsWith('/core-properties'))
  if (details) result.author = await readAuthor(archive, resolve('', details.target))
  return result
}
