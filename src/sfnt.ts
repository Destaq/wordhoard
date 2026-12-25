// Read just enough of an OpenType font to set type with it: characters,
// widths, kerning, ligatures and small capitals. Exports embed only the
// letters they use.
export async function squeeze(data: Uint8Array<ArrayBuffer>) {
  return pipe(data, new CompressionStream('deflate'))
}
async function pipe(data: Uint8Array<ArrayBuffer>, through: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(through)).arrayBuffer())
}

type Lookup = (glyph: number) => number | undefined
interface Ligature { rest: number[], glyph: number }

// Tables that a PDF reader needs to draw a TrueType font.
const drawn = ['cvt ', 'fpgm', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'prep']

class Data {
  readonly bytes: Uint8Array
  readonly view: DataView
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  u8(at: number) { return this.view.getUint8(at) }
  u16(at: number) { return this.view.getUint16(at) }
  i16(at: number) { return this.view.getInt16(at) }
  u32(at: number) { return this.view.getUint32(at) }
  from(at: number, length?: number) {
    return new Data(this.bytes.subarray(at, length === undefined ? undefined : at + length))
  }
  tag(at: number) { return String.fromCharCode(...this.bytes.subarray(at, at + 4)) }
}

async function unpack(file: Uint8Array<ArrayBuffer>) {
  const data = new Data(file), tables = new Map<string, Data>()
  const woff = data.tag(0) === 'wOFF', count = data.u16(woff ? 12 : 4)
  for (let i = 0; i < count; i++) {
    const at = woff ? 44 + i * 20 : 12 + i * 16
    const start = data.u32(at + (woff ? 4 : 8)), size = data.u32(at + (woff ? 8 : 12))
    let part = file.slice(start, start + size)
    if (woff && size < data.u32(at + 12)) part = await pipe(part, new DecompressionStream('deflate'))
    tables.set(data.tag(at), new Data(part))
  }
  return tables
}

function characters(cmap: Data) {
  const map = new Map<number, number>()
  let best = 0, rank = -1
  for (let i = 0; i < cmap.u16(2); i++) {
    const at = cmap.u32(8 + i * 8), format = cmap.u16(at)
    if ((format === 4 || format === 12) && format > rank) { rank = format; best = at }
  }
  const table = cmap.from(best)
  if (rank === 12) {
    for (let i = 0; i < table.u32(12); i++) {
      const at = 16 + i * 12, first = table.u32(at), last = table.u32(at + 4), glyph = table.u32(at + 8)
      for (let c = first; c <= last; c++) map.set(c, glyph + c - first)
    }
  } else if (rank === 4) {
    const segments = table.u16(6) / 2
    for (let i = 0; i < segments; i++) {
      const last = table.u16(14 + i * 2), first = table.u16(16 + (segments + i) * 2)
      const delta = table.u16(16 + (2 * segments + i) * 2), at = 16 + (3 * segments + i) * 2, range = table.u16(at)
      for (let c = first; c <= last && c < 0xffff; c++) {
        let glyph = range ? table.u16(at + range + (c - first) * 2) : c
        if (glyph || !range) glyph = (glyph + delta) & 0xffff
        if (glyph) map.set(c, glyph)
      }
    }
  }
  return map
}

function coverage(table: Data): Lookup {
  const map = new Map<number, number>(), count = table.u16(2)
  if (table.u16(0) === 1) for (let i = 0; i < count; i++) map.set(table.u16(4 + i * 2), i)
  else for (let i = 0; i < count; i++) {
    const at = 4 + i * 6, first = table.u16(at), last = table.u16(at + 2)
    for (let g = first; g <= last; g++) map.set(g, table.u16(at + 4) + g - first)
  }
  return glyph => map.get(glyph)
}

function classes(table: Data): (glyph: number) => number {
  const map = new Map<number, number>()
  if (table.u16(0) === 1) for (let i = 0; i < table.u16(4); i++) map.set(table.u16(2) + i, table.u16(6 + i * 2))
  else for (let i = 0; i < table.u16(2); i++) {
    const at = 4 + i * 6
    for (let g = table.u16(at); g <= table.u16(at + 2); g++) map.set(g, table.u16(at + 4))
  }
  return glyph => map.get(glyph) ?? 0
}

// The lookups behind one feature, for any script the font covers.
function feature(layout: Data | undefined, tag: string, extension: number) {
  if (!layout) return []
  const features = layout.from(layout.u16(6)), lookups = layout.from(layout.u16(8)), wanted = new Set<number>()
  for (let i = 0; i < features.u16(0); i++) {
    if (features.tag(2 + i * 6) !== tag) continue
    const at = features.u16(6 + i * 6)
    for (let n = 0; n < features.u16(at + 2); n++) wanted.add(features.u16(at + 4 + n * 2))
  }
  return [...wanted].sort((a, b) => a - b).map(index => {
    const lookup = lookups.from(lookups.u16(2 + index * 2))
    return Array.from({length:lookup.u16(4)}, (_, i) => {
      const table = lookup.from(lookup.u16(6 + i * 2))
      return lookup.u16(0) === extension ? {type:table.u16(2), table:table.from(table.u32(4))} : {type:lookup.u16(0), table}
    })
  })
}

function substitutes(layout: Data | undefined, tag: string) {
  const map = new Map<number, number>()
  for (const {type, table} of feature(layout, tag, 7).flat()) {
    if (type !== 1) continue
    const covered = table.from(table.u16(2))
    const add = (glyph: number, index: number) => {
      const next = table.u16(0) === 1 ? (glyph + table.i16(4)) & 0xffff : table.u16(6 + index * 2)
      if (!map.has(glyph)) map.set(glyph, next)
    }
    eachCovered(covered, add)
  }
  return map
}

function eachCovered(table: Data, visit: (glyph: number, index: number) => void) {
  const count = table.u16(2)
  if (table.u16(0) === 1) for (let i = 0; i < count; i++) visit(table.u16(4 + i * 2), i)
  else for (let i = 0; i < count; i++) {
    const at = 4 + i * 6, first = table.u16(at)
    for (let g = first; g <= table.u16(at + 2); g++) visit(g, table.u16(at + 4) + g - first)
  }
}

function ligatures(layout: Data | undefined) {
  const map = new Map<number, Ligature[]>()
  for (const {type, table} of feature(layout, 'liga', 7).flat()) {
    if (type !== 4) continue
    eachCovered(table.from(table.u16(2)), (first, index) => {
      const set = table.from(table.u16(6 + index * 2)), found = map.get(first) ?? []
      for (let i = 0; i < set.u16(0); i++) {
        const at = set.u16(2 + i * 2), count = set.u16(at + 2)
        found.push({glyph:set.u16(at), rest:Array.from({length:count - 1}, (_, n) => set.u16(at + 4 + n * 2))})
      }
      map.set(first, found.sort((a, b) => b.rest.length - a.rest.length))
    })
  }
  return map
}

// Kerning adds up across lookups. Within one, the first match decides.
function kerning(layout: Data | undefined) {
  const bits = (n: number) => { let count = 0; for (; n; n >>= 1) count += n & 1; return count }
  const lookups = feature(layout, 'kern', 9).map(tables => tables.flatMap(({type, table}) => {
    if (type !== 2) return []
    const covered = coverage(table.from(table.u16(2)))
    const one = table.u16(4), two = table.u16(6)
    if (!(one & 4)) return []
    const advance = bits(one & 3) * 2, size = (bits(one) + bits(two)) * 2
    if (table.u16(0) === 1) return [(a: number, b: number) => {
      const index = covered(a)
      if (index === undefined) return
      const set = table.from(table.u16(10 + index * 2))
      let low = 0, high = set.u16(0) - 1
      while (low <= high) {
        const mid = (low + high) >> 1, at = 2 + mid * (size + 2), glyph = set.u16(at)
        if (glyph === b) return set.i16(at + 2 + advance)
        if (glyph < b) low = mid + 1
        else high = mid - 1
      }
    }]
    const left = classes(table.from(table.u16(8))), right = classes(table.from(table.u16(10))), columns = table.u16(14)
    return [(a: number, b: number) => {
      if (covered(a) !== undefined) return table.i16(16 + (left(a) * columns + right(b)) * size + advance)
    }]
  }))
  const known = new Map<number, number>()
  return (a: number, b: number) => {
    const key = a * 65536 + b
    let value = known.get(key)
    if (value === undefined) {
      value = 0
      for (const lookup of lookups) {
        for (const find of lookup) {
          const found = find(a, b)
          if (found !== undefined) { value += found; break }
        }
      }
      known.set(key, value)
    }
    return value
  }
}

function join(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

const be16 = (...n: number[]) => Uint8Array.from(n.flatMap(v => [v >> 8 & 255, v & 255]))
const be32 = (...n: number[]) => Uint8Array.from(n.flatMap(v => [v >>> 24, v >> 16 & 255, v >> 8 & 255, v & 255]))

// Compact Font Format, the outlines inside an OpenType .otf file.
function cffIndex(cff: Data, at: number) {
  const count = cff.u16(at), items: Uint8Array[] = []
  if (!count) return {items, end:at + 2}
  const size = cff.u8(at + 2), base = at + 2 + (count + 1) * size
  const offset = (i: number) => {
    let n = 0
    for (let k = 0; k < size; k++) n = n * 256 + cff.u8(at + 3 + i * size + k)
    return base + n
  }
  for (let i = 0; i < count; i++) items.push(cff.bytes.subarray(offset(i), offset(i + 1)))
  return {items, end:offset(count)}
}

function writeIndex(items: Uint8Array[]) {
  if (!items.length) return be16(0)
  let at = 1
  const offsets = [1, ...items.map(item => at += item.length)]
  return join([be16(items.length), Uint8Array.of(4), be32(...offsets), ...items])
}

function cffDict(bytes: Uint8Array) {
  const entries: {op: number, values: number[], raw: Uint8Array}[] = []
  let values: number[] = [], start = 0
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i] ?? 0, next = bytes[i + 1] ?? 0
    if (b <= 21) {
      const op = b === 12 ? 1200 + next : b
      entries.push({op, values, raw:bytes.subarray(start, i)})
      i += b === 12 ? 2 : 1
      start = i
      values = []
    } else if (b === 30) {
      for (i++; i < bytes.length; i++) if (((bytes[i] ?? 0) & 15) === 15) break
      i++
      values.push(NaN)
    } else if (b === 28) { values.push((next << 8 | (bytes[i + 2] ?? 0)) << 16 >> 16); i += 3 }
    else if (b === 29) {
      values.push(next << 24 | (bytes[i + 2] ?? 0) << 16 | (bytes[i + 3] ?? 0) << 8 | (bytes[i + 4] ?? 0))
      i += 5
    } else if (b <= 246) { values.push(b - 139); i++ }
    else if (b <= 250) { values.push((b - 247) * 256 + next + 108); i += 2 }
    else { values.push(-(b - 251) * 256 - next - 108); i += 2 }
  }
  return entries
}

const number = (n: number) => Uint8Array.of(29, ...be32(n))
const operator = (op: number) => op >= 1200 ? Uint8Array.of(12, op - 1200) : Uint8Array.of(op)
const entry = (op: number, ...values: number[]) => join([...values.map(number), operator(op)])

// Follow the calls in the letters being kept, so the shared pieces of all
// the other letters can go.
function usedPieces(letters: Uint8Array[], shared: Uint8Array[], own: Uint8Array[]) {
  const bias = (n: number) => n < 1240 ? 107 : n < 33900 ? 1131 : 32768
  const used = [new Set<number>(), new Set<number>()] as const
  let stack: number[] = [], hints = 0
  function run(code: Uint8Array, depth: number): boolean {
    if (depth > 12) return true
    for (let i = 0; i < code.length;) {
      const b = code[i] ?? 0
      if (b >= 32 || b === 28) {
        if (b === 28) { stack.push(((code[i + 1] ?? 0) << 8 | (code[i + 2] ?? 0)) << 16 >> 16); i += 3 }
        else if (b <= 246) { stack.push(b - 139); i++ }
        else if (b <= 250) { stack.push((b - 247) * 256 + (code[i + 1] ?? 0) + 108); i += 2 }
        else if (b < 255) { stack.push(-(b - 251) * 256 - (code[i + 1] ?? 0) - 108); i += 2 }
        else { stack.push(0); i += 5 }
        continue
      }
      i++
      if (b === 10 || b === 29) {
        const list = b === 10 ? own : shared, index = (stack.pop() ?? 0) + bias(list.length), piece = list[index]
        if (!piece) continue
        used[b === 10 ? 0 : 1].add(index)
        if (run(piece, depth + 1)) return true
      } else if (b === 11) return false
      else if (b === 14) return true
      else {
        if (b === 1 || b === 3 || b === 18 || b === 23 || b === 19 || b === 20) hints += stack.length >> 1
        if (b === 19 || b === 20) i += (hints + 7) >> 3
        if (b === 12) i++
        stack = []
      }
    }
    return false
  }
  for (const letter of letters) {
    stack = []
    hints = 0
    run(letter, 0)
  }
  return used
}

function subsetCff(cff: Data, glyphs: readonly number[]) {
  const names = cffIndex(cff, cff.u8(2)), tops = cffIndex(cff, names.end)
  const strings = cffIndex(cff, tops.end), shared = cffIndex(cff, strings.end)
  const top = cffDict(tops.items[0] ?? new Uint8Array())
  const value = (op: number, i = 0) => top.find(e => e.op === op)?.values[i]
  if (value(1230) !== undefined) throw Error('This font can’t be embedded.')
  const letters = cffIndex(cff, value(17) ?? 0).items
  const size = value(18) ?? 0, at = value(18, 1) ?? 0
  const priv = cffDict(cff.bytes.subarray(at, at + size)), subrs = priv.find(e => e.op === 19)?.values[0]
  const own = subrs === undefined ? [] : cffIndex(cff, at + subrs).items
  const kept = glyphs.map(g => letters[g] ?? Uint8Array.of(14))
  const [ownUsed, sharedUsed] = usedPieces(kept, shared.items, own)
  const blank = Uint8Array.of(11)
  const trim = (items: Uint8Array[], used: Set<number>) => items.map((item, i) => used.has(i) ? item : blank)

  const privateDict = priv.filter(e => e.op !== 19).map(e => join([e.raw, operator(e.op)]))
  const length = privateDict.reduce((n, p) => n + p.length, 0) + 6
  const privateBytes = join([...privateDict, ...(own.length ? [entry(19, length)] : []), writeIndex(trim(own, ownUsed))])
  const privateSize = own.length ? length : length - 6
  const box = top.find(e => e.op === 5)
  const lead = join([Uint8Array.of(1, 0, 4, 4), writeIndex(names.items)])
  const words = writeIndex(['Adobe', 'Identity'].map(s => new TextEncoder().encode(s)))
  const global = writeIndex(trim(shared.items, sharedUsed))
  const charset = join([Uint8Array.of(2), be16(1, Math.max(0, glyphs.length - 2))])
  const select = join([Uint8Array.of(3), be16(1, 0), Uint8Array.of(0), be16(glyphs.length)])
  const outlines = writeIndex(kept)
  // Every offset is written at full length, so its size is known up front.
  const dict = (a: number, b: number, c: number, d: number) => writeIndex([join([entry(1230, 391, 392, 0),
    ...(box ? [box.raw, operator(5)] : []), entry(1234, glyphs.length), entry(15, a), entry(17, c), entry(1237, b), entry(1236, d)])])
  const start = lead.length + dict(0, 0, 0, 0).length + words.length + global.length
  const charsetAt = start, selectAt = charsetAt + charset.length, outlinesAt = selectAt + select.length
  const fontsAt = outlinesAt + outlines.length
  const fonts = (offset: number) => writeIndex([entry(18, privateSize, offset)])
  const privateAt = fontsAt + fonts(0).length
  return join([lead, dict(charsetAt, selectAt, outlinesAt, fontsAt), words, global, charset, select, outlines, fonts(privateAt), privateBytes])
}

function subsetGlyf(tables: ReadonlyMap<string, Data>, wanted: readonly number[]) {
  const head = tables.get('head'), loca = tables.get('loca'), glyf = tables.get('glyf')
  const hhea = tables.get('hhea'), hmtx = tables.get('hmtx'), maxp = tables.get('maxp')
  if (!head || !loca || !glyf || !hhea || !hmtx || !maxp) throw Error('This font can’t be embedded.')
  const long = head.u16(50), offset = (g: number) => long ? loca.u32(g * 4) : loca.u16(g * 2) * 2
  const glyphs = [...wanted], index = new Map(glyphs.map((g, i) => [g, i]))
  const outlines: Uint8Array[] = []
  // An accented letter can point to its parts. Bring those along.
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i] ?? 0, copy = glyf.bytes.slice(offset(g), offset(g + 1)), data = new Data(copy)
    if (copy.length && data.i16(0) < 0) {
      for (let at = 10, flags = 32; flags & 32;) {
        flags = data.u16(at)
        const part = data.u16(at + 2)
        let next = index.get(part)
        if (next === undefined) { next = glyphs.length; glyphs.push(part); index.set(part, next) }
        data.view.setUint16(at + 2, next)
        at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 64 ? 4 : flags & 128 ? 8 : 0)
      }
    }
    outlines.push(copy.length % 4 ? join([copy, new Uint8Array(4 - copy.length % 4)]) : copy)
  }
  const metrics = hhea.u16(34)
  const widths = glyphs.map(g => be16(hmtx.u16(Math.min(g, metrics - 1) * 4),
    g < metrics ? hmtx.u16(g * 4 + 2) : hmtx.u16(metrics * 4 + (g - metrics) * 2)))
  const patch = (table: Data, at: number, value: number) => {
    const copy = new Data(table.bytes.slice())
    copy.view.setUint16(at, value)
    return copy.bytes
  }
  let at = 0
  const parts = new Map<string, Uint8Array>([
    ['glyf', join(outlines)], ['loca', be32(0, ...outlines.map(o => at += o.length))], ['hmtx', join(widths)],
    ['head', patch(head, 50, 1)], ['hhea', patch(hhea, 34, glyphs.length)], ['maxp', patch(maxp, 4, glyphs.length)],
  ])
  for (const tag of ['cvt ', 'fpgm', 'prep']) {
    const table = tables.get(tag)
    if (table) parts.set(tag, table.bytes)
  }
  const tags = drawn.filter(tag => parts.has(tag)), power = Math.floor(Math.log2(tags.length))
  let position = 12 + tags.length * 16
  const directory: Uint8Array[] = [], bodies: Uint8Array[] = []
  for (const tag of tags) {
    const body = parts.get(tag) ?? new Uint8Array(), padded = join([body, new Uint8Array(-body.length & 3)])
    const words = new Data(padded)
    let sum = 0
    for (let i = 0; i < padded.length; i += 4) sum = (sum + words.u32(i)) >>> 0
    directory.push(new TextEncoder().encode(tag), be32(sum, position, body.length))
    bodies.push(padded)
    position += padded.length
  }
  return join([be32(0x10000), be16(tags.length, 16 << power, power, tags.length * 16 - (16 << power)), ...directory, ...bodies])
}

export interface Font {
  name: string
  kind: 'cff' | 'glyf'
  units: number
  ascent: number
  descent: number
  capHeight: number
  italicAngle: number
  box: number[]
  glyph(character: number): number | undefined
  width(glyph: number): number
  kern(left: number, right: number): number
  ligatures: ReadonlyMap<number, Ligature[]>
  smallCaps: ReadonlyMap<number, number>
  oldFigures: ReadonlyMap<number, number>
  subset(glyphs: readonly number[]): Uint8Array<ArrayBuffer>
}

export async function readFont(name: string, file: Uint8Array<ArrayBuffer>): Promise<Font> {
  const tables = await unpack(file)
  const table = (tag: string) => {
    const found = tables.get(tag)
    if (!found) throw Error('Missing font table ' + tag)
    return found
  }
  const head = table('head'), hhea = table('hhea'), hmtx = table('hmtx'), os2 = table('OS/2')
  const metrics = hhea.u16(34), gsub = tables.get('GSUB'), cff = tables.get('CFF '), map = characters(table('cmap'))
  return {
    name, kind:cff ? 'cff' : 'glyf', units:head.u16(18), ascent:hhea.i16(4), descent:hhea.i16(6),
    capHeight:os2.u16(0) > 1 ? os2.i16(88) : hhea.i16(4) * .7, italicAngle:table('post').i16(4),
    box:[36, 38, 40, 42].map(at => head.i16(at)),
    glyph:character => map.get(character),
    width:glyph => hmtx.u16(Math.min(glyph, metrics - 1) * 4),
    kern:kerning(tables.get('GPOS')),
    ligatures:ligatures(gsub), smallCaps:substitutes(gsub, 'smcp'), oldFigures:substitutes(gsub, 'onum'),
    subset:glyphs => cff ? subsetCff(cff, glyphs) : subsetGlyf(tables, glyphs),
  }
}
