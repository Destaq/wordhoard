import { shaded } from './read-docx.ts'
import { canLink, maxText, plain, richText, tableBlocks, type Block, type RichText, type Run } from './rich-text.ts'

// Rich text from TextEdit, Scrivener, Word and Google Docs.
interface State {
  bold?: boolean, italic?: boolean, strike?: boolean, underline?: boolean, highlight?: boolean, back?: boolean
  hidden?: boolean, deleted?: boolean, caps?: boolean, href?: string, unicode: number, font?: number, into: Into
}
type Into = 'text' | 'skip' | 'fonts' | 'styles' | 'colors' | 'code' | 'label'
interface Shape { style: number, level?: number, left: number, right: number, depth: number, list: boolean, table: boolean }
const blank = (): Shape => ({style:-1, left:0, right:0, depth:0, list:false, table:false})

const skipped = new Set(('info pict object header headerl headerr headerf footer footerl footerr footerf listtable listoverridetable ' +
  'revtbl rsidtbl generator xmlnstbl themedata colorschememapping datastore latentstyles nonshppict template operator private ' +
  'ftnsep ftnsepc ftncn aftnsep aftnsepc aftncn tc xe sp shpinst mmathPr filetbl txe rxe nonesttables').split(' '))
const symbols: Record<string, string> = {tab:'\t', line:'\n', lquote:'‘', rquote:'’', ldblquote:'“', rdblquote:'”', emdash:'—', endash:'–',
  bullet:'•', emspace:' ', enspace:' ', qmspace:' ', '~':'\u00a0', '_':'‑', '\n':'\n', '\r':'\n', page:'\n', column:'\n'}
const codePages: Record<string, string> = {'10000':'macintosh', '932':'shift_jis', '936':'gbk', '949':'euc-kr', '950':'big5', '65001':'utf-8', '874':'windows-874'}
// Each font can have letters of its own, whatever the rest of the file uses.
const charsets: Record<number, string> = {77:'macintosh', 128:'shift_jis', 129:'euc-kr', 134:'gbk', 136:'big5', 161:'windows-1253', 162:'windows-1254',
  163:'windows-1258', 177:'windows-1255', 178:'windows-1256', 186:'windows-1257', 204:'windows-1251', 222:'windows-874', 238:'windows-1250'}
const wide = /^(?:shift_jis|euc-kr|gbk|big5)$/

// Some versions of the standard decoder leave these as control characters.
const western = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ'
export const westernText = (text: string) => text.replace(/[\x80-\x9f]/g, c => western.charAt(c.charCodeAt(0) - 128))

// `source` holds one character for each byte in the file.
export function readRtf(source: string): RichText | undefined {
  if (!source.startsWith('{\\rtf')) return
  const result = richText(), stack: State[] = [], styles = new Map<number, {name: string, level?: number}>(), colors: string[] = []
  let state: State = {unicode:1, into:'text'}, shape = blank(), runs: Run[] = [], blocks = result.blocks
  let page = 'windows-1252', bytes: number[] = [], font = 0, first = 0
  let label = '', code = '', skip = 0, high = 0, size = 0, notes = 0, star = false
  let color = [0, 0, 0], sheet = {id:0, name:'', level:undefined as number | undefined}
  let rows: Block[][][] = [], cells: Block[][] = [], cell: Block[] = []
  const fonts = new Map<number, string | undefined>(), decoders = new Map<string, TextDecoder>()
  const counts: number[] = [], waiting: {depth: number, id: string, runs: Run[], blocks: Block[], shape: Shape}[] = []
  const fields: {depth: number, href?: string}[] = []

  function add(text: string) {
    text = text.replaceAll('\0', '')
    if (state.into === 'label') { label += text; return }
    if (state.into === 'code') { if (code.length < 5000) code += text; return }
    if (state.into === 'styles') { sheet.name += text; return }
    if (state.into === 'colors') {
      if (text.includes(';')) { colors.push(color.map(n => n.toString(16).padStart(2, '0')).join('')); color = [0, 0, 0] }
      return
    }
    if (state.into !== 'text' || state.hidden || state.deleted || !text) return
    size += text.length
    if (size > maxText) throw new RangeError('Too much text')
    const href = fields.at(-1)?.href, run: Run = {text:state.caps ? text.toUpperCase() : text}
    if (state.bold) run.bold = true
    if (state.italic || state.underline && !href) run.italic = true
    if (state.strike) run.strike = true
    if (state.highlight || state.back) run.highlight = true
    if (href && canLink(href)) run.href = href
    const last = runs.at(-1)
    if (last && last.note === undefined && last.bold === run.bold && last.italic === run.italic && last.strike === run.strike &&
        last.highlight === run.highlight && last.href === run.href) last.text += run.text
    else runs.push(run)
  }
  const letters = () => fonts.get(state.font ?? first) ?? page
  function decode(bytes: number[]) {
    const name = letters()
    if (name === 'windows-1252') return westernText(String.fromCharCode(...bytes))
    let decoder = decoders.get(name)
    if (!decoder) decoders.set(name, decoder = new TextDecoder(name))
    return decoder.decode(new Uint8Array(bytes))
  }
  function settle() {
    if (!bytes.length) return
    const text = decode(bytes)
    bytes = []
    add(text)
  }
  function finish(end = false) {
    const style = styles.get(shape.style), text = plain(runs).trim()
    if (end && !text) return
    const level = shape.level ?? (Number(/^heading ([1-9])$/.exec(style?.name ?? '')?.[1]) || style?.level)
    const block: Block = {kind:'body', runs, ...(shape.left > 0 && {indent:shape.left})}
    runs = []
    if (level !== undefined && level > 0) {
      Object.assign(block, {kind:'heading', level})
      block.runs = block.runs.map(({italic: _, ...run}) => run)
    } else if (style?.name === 'title' || style?.name === 'subtitle') block.kind = style.name
    else if (label.trim() || shape.list && text) {
      const ordered = /^\W?(?:\d+\W?$|(?:\d+|[a-z]{1,4})[.)])/i.test(label.trim()), depth = Math.min(8, shape.depth)
      counts[depth] = /^\W?\d/.test(label.trim()) ? parseInt(label.replace(/\D+/, ''), 10) : (counts[depth] ?? 0) + 1
      counts.length = depth + 1
      block.list = {depth, ordered, number:counts[depth] ?? 1}
    } else {
      counts.length = 0
      if (style && /^(?:intense quote|quote|block text)$/.test(style.name) || shape.left >= 360 && shape.right >= 360) block.kind = 'quote'
    }
    label = ''
    if (waiting.length) blocks.push(block)
    else if (shape.table) cell.push(block)
    else {
      endTable()
      blocks.push(block)
    }
  }
  // A damaged file can leave its last cell or row open.
  function endRow() {
    if (cell.length) cells.push(cell)
    if (cells.length) rows.push(cells)
    cells = []
    cell = []
  }
  function endTable() {
    endRow()
    for (const block of tableBlocks(rows)) result.blocks.push(block)
    rows = []
  }
  function word(name: string, value: number | undefined) {
    const on = value !== 0
    if (skipped.has(name) || star && !/^(?:fldinst|shppict|footnote|annotation|cs|pntext)$/.test(name) && state.into === 'text') {
      if (name === 'pict' && state.into !== 'skip') result.left.pictures++
      if (name === 'annotation') result.left.comments++
      star = false
      state.into = 'skip'
      return
    }
    star = false
    if (state.into === 'skip') return
    if (state.into === 'fonts') {
      if (name === 'f') font = value ?? 0
      else if (name === 'fcharset') fonts.set(font, charsets[value ?? 0])
      return
    }
    if (state.into === 'styles') {
      if (name === 's') sheet.id = value ?? 0
      else if (name === 'outlinelevel') sheet.level = (value ?? 0) + 1
      return
    }
    if (state.into === 'colors') {
      if (name === 'red') color[0] = value ?? 0
      if (name === 'green') color[1] = value ?? 0
      if (name === 'blue') color[2] = value ?? 0
      return
    }
    const symbol = symbols[name]
    if (symbol !== undefined) { add(symbol); return }
    switch (name) {
      case 'ansicpg': page = codePages[String(value)] ?? (value && value >= 1250 && value <= 1258 ? 'windows-' + value : 'windows-1252'); break
      case 'mac': page = 'macintosh'; break
      case 'fonttbl': state.into = 'fonts'; break
      case 'deff': first = value ?? 0; break
      case 'f': state.font = value ?? 0; break
      case 'stylesheet': state.into = 'styles'; break
      case 'colortbl': state.into = 'colors'; break
      case 'listtext': case 'pntext': state.into = 'label'; label = ''; break
      case 'fldinst': state.into = 'code'; code = ''; break
      case 'field': fields.push({depth:stack.length}); break
      case 'fldrslt': {
        const field = fields.at(-1)
        if (field) field.href = /^\s*HYPERLINK\s+(?:\\[a-z]\s+)*"([^"]*)"/i.exec(code)?.[1]
        if (/^\s*TOC\b/.test(code)) state.into = 'skip'
        code = ''
        break
      }
      case 'annotation': result.left.comments++; state.into = 'skip'; break
      case 'footnote': {
        const id = 'note' + ++notes
        runs.push({text:'', note:id})
        waiting.push({depth:stack.length, id, runs, blocks, shape})
        runs = []; blocks = []; shape = blank()
        state = {unicode:state.unicode, into:'text'}
        break
      }
      case 'pard': shape = blank(); break
      case 'plain': state = {unicode:state.unicode, into:state.into}; break
      case 'b': state.bold = on; break
      case 'i': state.italic = on; break
      case 'ul': case 'uld': case 'uldb': case 'ulw': state.underline = on; break
      case 'ulnone': state.underline = false; break
      case 'strike': case 'striked': state.strike = on; break
      case 'highlight': state.highlight = !!value && value !== 8; break
      case 'cb': case 'chcbpat': state.back = shaded(colors[value ?? 0]); break
      case 'v': state.hidden = on; break
      case 'caps': state.caps = on; break
      case 'deleted': if (on && !state.deleted) result.left.deletions++; state.deleted = on; break
      case 's': shape.style = value ?? 0; break
      case 'outlinelevel': shape.level = (value ?? 9) < 9 ? (value ?? 0) + 1 : 0; break
      case 'li': shape.left = value ?? 0; break
      case 'ri': shape.right = value ?? 0; break
      case 'ls': shape.list = !!value; break
      case 'ilvl': shape.depth = Math.max(0, value ?? 0); break
      case 'intbl': shape.table = true; break
      case 'par': case 'sect': finish(); break
      case 'cell': shape.table = true; finish(true); cells.push(cell); cell = []; break
      // A table inside a cell is read as paragraphs of that cell.
      case 'nestcell': shape.table = true; finish(true); break
      case 'row': shape.table = true; finish(true); endRow(); break
      case 'uc': state.unicode = Math.max(0, Math.min(8, value ?? 1)); break
      case 'u': {
        let n = value ?? 0
        if (n < 0) n += 65536
        // An emoji arrives as two halves with a fallback after each.
        if (n >= 0xd800 && n < 0xdc00) high = n
        else {
          add(n >= 0xdc00 && n < 0xe000 ? high ? String.fromCharCode(high, n) : '�' : String.fromCodePoint(Math.min(n, 0x10ffff)))
          high = 0
        }
        skip = state.unicode
      }
    }
  }

  const token = /\\([a-z]{1,40})(-?\d{1,10})? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|([^\\{}\r\n]{1,4096})|[\r\n]+|\\/gi
  for (let match = token.exec(source); match; match = token.exec(source)) {
    const [, name, number, hex, escaped, brace] = match
    let text = match[6]
    if (hex) {
      if (skip) skip--
      else if (state.into !== 'skip') bytes.push(parseInt(hex, 16))
      if (bytes.length > 4095) settle()
      continue
    }
    // The second half of a Japanese or Chinese letter can be a plain one.
    if (text && bytes.length && wide.test(letters()) && decode(bytes).endsWith('\ufffd')) {
      bytes.push(text.charCodeAt(0))
      text = text.slice(1)
    }
    settle()
    if (name) {
      if (name === 'bin') { token.lastIndex += Math.max(0, Number(number) || 0); continue }
      if (skip && name !== 'u' && symbols[name] !== undefined) { skip--; continue }
      skip = 0
      word(name, number === undefined ? undefined : Number(number))
    } else if (escaped) {
      if (skip && /[\\{}]/.test(escaped)) skip--
      else if (escaped === '*') star = true
      else if (/[\\{}]/.test(escaped)) add(escaped)
      else if (escaped === '\n' || escaped === '\r') { if (state.into === 'text') finish() }
      else if (symbols[escaped]) add(symbols[escaped] ?? '')
    } else if (brace === '{') {
      skip = 0
      if (stack.length > 4000) throw new Error('Too deep')
      stack.push(state)
      state = {...state}
      if (state.into === 'styles') sheet = {id:0, name:'', level:undefined}
    } else if (brace) {
      skip = 0
      star = false
      if (state.into === 'styles' && sheet.name) {
        styles.set(sheet.id, {name:sheet.name.replace(/;.*$/s, '').trim().toLowerCase(), level:sheet.level})
        sheet = {id:0, name:'', level:undefined}
      }
      const note = waiting.at(-1)
      if (note && note.depth === stack.length) {
        waiting.pop()
        finish(true)
        result.notes.set(note.id, blocks.flatMap((block, i) => [...(i ? [{text:' '}] : []), ...block.runs]))
        ;({runs, blocks, shape} = note)
      }
      if (fields.at(-1)?.depth === stack.length) fields.pop()
      const outer = stack.pop()
      if (!outer) return
      state = outer
      if (!stack.length) break
    } else if (text) {
      let rest = text
      if (skip) { const dropped = Math.min(skip, rest.length); rest = rest.slice(dropped); skip -= dropped }
      if (rest && state.into !== 'skip') add(/[\x80-\xff]/.test(rest) ? decode(Array.from(rest, c => c.charCodeAt(0))) : rest)
    }
  }
  if (stack.length) return
  settle()
  finish(true)
  endTable()
  return result
}
