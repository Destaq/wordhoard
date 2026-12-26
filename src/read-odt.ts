import { canLink, maxText, plain, richText, tableBlocks, type Block, type Format, type RichText, type Run } from './rich-text.ts'
import { readAuthor, shaded } from './read-docx.ts'
import { DocumentError, type Archive } from './unzip.ts'
import { readXml, type Attribute } from './xml.ts'

const namespace = (uri: string) => /^urn:oasis:names:tc:opendocument:xmlns:([a-z-]+):[\d.]+$/.exec(uri)?.[1]?.replace(/^(?:xsl-)?(\w+)-compatible$/, '$1') ??
  (uri === 'http://www.w3.org/1999/xlink' ? 'xlink' : uri === 'http://openoffice.org/2004/office' ? 'ooo' : undefined)

interface Look extends Format { hidden?: boolean, underline?: boolean, left?: number, right?: number, rule?: boolean, level?: number, list?: string }
interface Style { name: string, base?: string, look: Look }
type Styles = Map<string, Style>

// Lengths become twentieths of a point, as in Word.
function length(value = '') {
  const match = /^(-?[\d.]+)(in|cm|mm|pt|pc|px)$/.exec(value)
  const unit = {in:1440, cm:567, mm:56.7, pt:20, pc:240, px:15}[match?.[2] ?? ''] ?? 0
  return match ? Number(match[1]) * unit : undefined
}
const title = (name: string) => name.replace(/_([0-9a-f]{2})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).toLowerCase()

export async function readOdt(archive: Archive): Promise<RichText | undefined> {
  const content = await archive.text('content.xml'), shared = await archive.text('styles.xml')
  if (content === undefined) return
  const styles: Styles = new Map(), lists = new Map<string, boolean[]>()
  let style: Style | undefined, list: boolean[] | undefined
  function styleOpen(name: string, attribute: Attribute) {
    if (name === 'style:style') {
      const id = attribute('style:name') ?? '', level = Number(attribute('style:default-outline-level'))
      styles.set(attribute('style:family') + ':' + id, style = {name:(attribute('style:display-name') ?? title(id)).toLowerCase(),
        base:attribute('style:parent-style-name'), look:{list:attribute('style:list-style-name'), ...(level > 0 && {level})}})
    } else if (name === 'text:list-style') lists.set(attribute('style:name') ?? '', list = [])
    else if (list && name.startsWith('text:list-level-style-')) list[Number(attribute('text:level')) - 1] = name.endsWith('number') && !!attribute('style:num-format')
    else if (style && name === 'style:text-properties') {
      const {look} = style, weight = attribute('fo:font-weight'), slant = attribute('fo:font-style')
      const strike = attribute('style:text-line-through-style') ?? attribute('style:text-line-through-type')
      const under = attribute('style:text-underline-style'), back = attribute('fo:background-color')
      if (weight) look.bold = weight === 'bold' || Number(weight) >= 600
      if (slant) look.italic = slant !== 'normal'
      if (strike) look.strike = strike !== 'none'
      if (under) look.underline = under !== 'none'
      if (back) look.highlight = shaded(back)
      if (attribute('text:display') === 'none') look.hidden = true
    } else if (style && name === 'style:paragraph-properties') {
      style.look.left = length(attribute('fo:margin-left'))
      style.look.right = length(attribute('fo:margin-right'))
      const border = attribute('fo:border-bottom')
      if (border) style.look.rule = border !== 'none'
      if (attribute('fo:border-top') && attribute('fo:border-top') !== 'none') style.look.rule = false
    }
  }
  function styleClose(name: string) {
    if (name === 'style:style') style = undefined
    if (name === 'text:list-style') list = undefined
  }
  const cache = new Map<string, {names: string[], look: Look}>()
  function find(family: string, id = '') {
    const key = family + ':' + id, known = cache.get(key)
    if (known) return known
    const found = {names:[] as string[], look:{} as Look}, seen = new Set<string>()
    let next: string | undefined = id
    while (next && !seen.has(next)) {
      seen.add(next)
      const style = styles.get(family + ':' + next)
      if (!style) { found.names.push(title(next)); break }
      found.names.push(style.name)
      found.look = {...style.look, ...Object.fromEntries(Object.entries(found.look).filter(([, value]) => value !== undefined))}
      next = style.base
    }
    cache.set(key, found)
    return found
  }
  if (shared) readXml(shared, namespace, {open:(name, attribute) => { styleOpen(name, attribute) }, close:styleClose})

  const result = richText(), outputs: Block[][] = [result.blocks]
  interface Piece { block: Block, look: Look, spans: Look[], links: (string | undefined)[], after: Block[], marked: boolean }
  const pieces: Piece[] = [], grids: Block[][][][] = []
  const depths: {style: string, number: number, fresh: boolean}[] = [], outer: typeof depths[] = []
  let current: Piece | undefined, items = depths, notes = 0, size = 0
  const noted: {id: string, blocks: Block[]}[] = []
  const put = (block: Block) => { outputs.at(-1)?.push(block) }
  function add(text: string) {
    if (!current) return
    const look = Object.assign({}, current.marked ? {} : current.look, ...current.spans) as Look
    if (look.hidden) return
    size += text.length
    if (size > maxText) throw new RangeError('Too much text')
    const run: Run = {text}, href = current.links.findLast(Boolean)
    if (look.bold) run.bold = true
    if (look.italic || look.underline && !href && !current.marked) run.italic = true
    if (look.strike) run.strike = true
    if (look.highlight) run.highlight = true
    if (href && canLink(href)) run.href = href
    current.block.runs.push(run)
  }
  readXml(content, namespace, {
    open(name, attribute, parents) {
      styleOpen(name, attribute)
      switch (name) {
        case 'office:annotation': result.left.comments++; return true
        case 'text:tracked-changes': return true
        case 'text:change': result.left.deletions++; break
        case 'text:note-citation': case 'text:table-of-content': case 'text:sequence-decls': case 'office:annotation-end':
        case 'svg:title': case 'svg:desc': case 'text:ruby-text': case 'office:forms': return true
        case 'text:h': case 'text:p': {
          const {names, look} = find('paragraph', attribute('text:style-name')), block: Block = {kind:'body', runs:[]}
          const style = names.find(name => /^(?:title|subtitle|author|byline|heading [1-9]|quotations|quote|horizontal line)$/.test(name))
          if (name === 'text:h' || style?.startsWith('heading')) {
            block.kind = 'heading'
            block.level = Number(attribute('text:outline-level') ?? style?.slice(8)) || 1
          } else if (style === 'title' || style === 'subtitle') block.kind = style
          else if (style === 'author' || style === 'byline') block.kind = 'subtitle'
          else if (style === 'horizontal line') block.kind = 'break'
          else if (style || (look.left ?? 0) >= 360 && (look.right ?? 0) >= 360 && !items.length) block.kind = 'quote'
          if ((look.left ?? 0) > 0) block.indent = look.left
          const item = items.at(-1)
          if (item && block.kind === 'body' && item.fresh) {
            item.fresh = false
            const levels = lists.get(item.style), ordered = levels?.[items.length - 1] ?? levels?.[0] ?? false
            block.list = {depth:items.length - 1, ordered, number:item.number}
          }
          // The style of a heading or quote already shows. Only its spans count.
          current = {block, look, spans:[], links:[], after:[], marked:block.kind !== 'body'}
          pieces.push(current)
          outputs.push(current.after)
          break
        }
        case 'text:list': {
          const style = attribute('text:style-name') ?? items.at(-1)?.style ?? ''
          items.push({style, number:0, fresh:false})
          break
        }
        case 'text:list-item': {
          const item = items.at(-1), start = Number(attribute('text:start-value'))
          if (item) { item.number = start > 0 ? start : item.number + 1; item.fresh = true }
          break
        }
        case 'text:span': current?.spans.push(find('text', attribute('text:style-name')).look); break
        case 'text:a': current?.links.push(attribute('xlink:href')); break
        case 'text:s': add(' '.repeat(Math.min(1000, Number(attribute('text:c') ?? 1) || 1))); break
        case 'text:tab': add('\t'); break
        case 'text:line-break': add('\n'); break
        case 'text:note': {
          const id = 'note' + ++notes, blocks: Block[] = []
          current?.block.runs.push({text:'', note:id})
          noted.push({id, blocks})
          outputs.push(blocks)
          outer.push(items)
          items = []
          break
        }
        case 'draw:image': result.left.pictures++; return true
        case 'table:table': grids.push([]); outer.push(items); items = []; break
        case 'table:table-row': grids.at(-1)?.push([]); break
        case 'table:table-cell': case 'table:covered-table-cell': {
          const cell: Block[] = []
          grids.at(-1)?.at(-1)?.push(cell)
          outputs.push(cell)
          if (parents.length > 3000) return true
        }
      }
    },
    text(text, parents) {
      const parent = parents.at(-1) ?? ''
      if (!/^text:(?!note$|list)/.test(parent)) return
      // Line breaks in the file are only spaces, and several count as one.
      const last = current?.block.runs.at(-1)?.text
      text = text.replace(/[ \t\r\n]+/g, ' ')
      if (last === undefined || last.endsWith(' ')) text = text.trimStart()
      if (text) add(text)
    },
    close(name) {
      styleClose(name)
      switch (name) {
        case 'text:h': case 'text:p': {
          const done = pieces.pop()
          outputs.pop()
          current = pieces.at(-1)
          if (!done) break
          const text = plain(done.block.runs).trim()
          if (done.block.kind === 'break' || !(done.look.rule && !text)) put(done.block)
          if (done.look.rule && done.block.kind === 'body') put({kind:'break', runs:[]})
          for (const block of done.after) put(block)
          break
        }
        case 'text:list': items.pop(); break
        case 'text:span': current?.spans.pop(); break
        case 'text:a': current?.links.pop(); break
        case 'text:note': {
          const note = noted.pop()
          outputs.pop()
          items = outer.pop() ?? []
          if (note) result.notes.set(note.id, note.blocks.flatMap((block, i) => [...(i ? [{text:' '}] : []), ...block.runs]))
          break
        }
        case 'table:table-cell': case 'table:covered-table-cell': outputs.pop(); break
        case 'table:table': items = outer.pop() ?? []; for (const block of tableBlocks(grids.pop() ?? [])) put(block)
      }
    },
  })
  result.author = await readAuthor(archive, 'meta.xml')
  return result
}

export async function openDocument(archive: Archive, name: string) {
  const manifest = await archive.text('META-INF/manifest.xml')
  if (manifest?.includes('encryption-data')) throw new DocumentError(`“${name}” has a password. Save a copy without one and try again.`)
  return readOdt(archive)
}
