import { squeeze, type Font } from './sfnt.ts'

// A small PDF writer. Text stays text: every font carries a table back to
// Unicode, so a reader can search it, select it and read it aloud.

export const point = (n: number) => String(Math.round(n * 1000) / 1000 || 0)
const hex = (n: number) => n.toString(16).padStart(4, '0').toUpperCase()
export function utf16(text: string) {
  let out = ''
  for (let i = 0; i < text.length; i++) out += hex(text.charCodeAt(i))
  return out
}
export const pdfText = (text: string) => '<FEFF' + utf16(text.toWellFormed()) + '>'
const latin = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0))

export class Pdf {
  private readonly objects: (Uint8Array[] | undefined)[] = [undefined]

  reserve() { return this.objects.push(undefined) - 1 }
  set(id: number, body: string) { this.objects[id] = [latin(body)] }
  add(body: string) {
    const id = this.reserve()
    this.set(id, body)
    return id
  }
  async stream(data: string | Uint8Array<ArrayBuffer>, dictionary = '') {
    const id = this.reserve()
    const packed = await squeeze(typeof data === 'string' ? latin(data) : data)
    this.objects[id] = [latin(`<<${dictionary}/Filter/FlateDecode/Length ${packed.length}>>\nstream\n`), packed, latin('\nendstream')]
    return id
  }

  finish(root: number, info: number) {
    const parts: Uint8Array<ArrayBufferLike>[] = [], offsets: number[] = []
    let size = 0
    const write = (part: Uint8Array) => { parts.push(part); size += part.length }
    write(latin('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'))
    for (const [id, body] of this.objects.entries()) {
      if (!id) continue
      offsets.push(size)
      write(latin(id + ' 0 obj\n'))
      for (const part of body ?? [latin('null')]) write(part)
      write(latin('\nendobj\n'))
    }
    const at = size
    write(latin('xref\n0 ' + this.objects.length + '\n0000000000 65535 f \n' +
      offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
      `trailer\n<</Size ${this.objects.length}/Root ${root} 0 R/Info ${info} 0 R>>\nstartxref\n${at}\n%%EOF\n`))
    const out = new Uint8Array(size)
    let position = 0
    for (const part of parts) { out.set(part, position); position += part.length }
    return out
  }
}

function toUnicode(texts: readonly string[], digits: number) {
  const code = (n: number) => n.toString(16).padStart(digits, '0').toUpperCase()
  let body = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CIDSystemInfo <</Registry (Adobe)/Ordering (UCS)/Supplement 0>> def
/CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <${code(0)}> <${code(16 ** digits - 1)}> endcodespacerange\n`
  const known = texts.flatMap((text, i) => text ? [`<${code(i)}> <${utf16(text.toWellFormed())}>`] : [])
  for (let i = 0; i < known.length; i += 100) {
    const rows = known.slice(i, i + 100)
    body += `${rows.length} beginbfchar\n${rows.join('\n')}\nendbfchar\n`
  }
  return body + 'endcmap CMapName currentdict /CMap defineresource pop end end'
}

// One font as this document uses it. Letters get their number on first use.
export class EmbeddedFont {
  readonly font: Font
  readonly name: string
  private readonly glyphs = [0]
  private readonly texts = ['']
  private readonly codes = new Map<string, number>()
  constructor(font: Font, name: string) {
    this.font = font
    this.name = name
  }
  get used() { return this.glyphs.length > 1 }
  code(glyph: number, text: string) {
    // The same drawing can stand for two characters, as in small capitals.
    const key = glyph + ' ' + text
    let code = this.codes.get(key)
    if (code === undefined) {
      code = this.glyphs.push(glyph) - 1
      this.texts.push(text)
      this.codes.set(key, code)
    }
    return hex(code)
  }
  async write(pdf: Pdf, id: number) {
    const {font} = this, scale = 1000 / font.units, em = (n: number) => Math.round(n * scale)
    // PDF readers cache fonts by name. A tag keeps two exports apart.
    let hash = 7
    for (const key of this.codes.keys()) for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
    let tag = ''
    for (let i = 0; i < 6; i++) { tag += String.fromCharCode(65 + hash % 26); hash = Math.floor(hash / 26) + 7919 * (i + 1) }
    const name = tag + '+' + font.name
    const data = font.subset(this.glyphs)
    const file = await pdf.stream(data, font.kind === 'cff' ? '/Subtype/CIDFontType0C' : '/Length1 ' + data.length)
    const flags = 4 | (font.italicAngle ? 64 : 0) | (font.name.startsWith('Courier') ? 1 : 2)
    const descriptor = pdf.add(`<</Type/FontDescriptor/FontName/${name}/Flags ${flags}/FontBBox[${font.box.map(em).join(' ')}]` +
      `/ItalicAngle ${font.italicAngle}/Ascent ${em(font.ascent)}/Descent ${em(font.descent)}/CapHeight ${em(font.capHeight)}` +
      `/StemV ${/Bold/.test(font.name) ? 140 : 80}/FontFile${font.kind === 'cff' ? 3 : 2} ${file} 0 R>>`)
    const widths = this.glyphs.map(g => em(font.width(g))).join(' ')
    const descendant = pdf.add(`<</Type/Font/Subtype/CIDFontType${font.kind === 'cff' ? 0 : 2}/BaseFont/${name}` +
      `/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/FontDescriptor ${descriptor} 0 R` +
      `/DW 1000/W[0[${widths}]]${font.kind === 'cff' ? '' : '/CIDToGIDMap/Identity'}>>`)
    const unicode = await pdf.stream(toUnicode(this.texts, 4))
    pdf.set(id, `<</Type/Font/Subtype/Type0/BaseFont/${name}/Encoding/Identity-H/DescendantFonts[${descendant} 0 R]/ToUnicode ${unicode} 0 R>>`)
  }
}

// A character the book fonts lack, drawn by the system. Sizes are in pixels
// with drawnEm pixels to the em. Rows start at the top.
export interface Drawing {
  width: number
  left: number
  bottom: number
  columns: number
  rows: number
  ink: Uint8Array<ArrayBuffer>
  color?: Uint8Array<ArrayBuffer>
}
export type Draw = (text: string, style: {italic?: boolean, bold?: boolean, code?: boolean}) => Drawing | undefined
export const drawnEm = 240

// Drawn characters make up fonts of their own, 255 to a font.
export class DrawnFont {
  readonly name: string
  private readonly drawings: Drawing[] = []
  private readonly texts: string[] = []
  constructor(name: string) { this.name = name }
  get full() { return this.drawings.length === 255 }
  code(drawing: Drawing, text: string) {
    this.texts.push(text)
    return (this.drawings.push(drawing) - 1).toString(16).padStart(2, '0').toUpperCase()
  }
  async write(pdf: Pdf, id: number) {
    const images: string[] = [], shapes: string[] = [], widths: string[] = []
    let floor = 0, top = 0, wide = 0
    for (const [i, d] of this.drawings.entries()) {
      floor = Math.min(floor, d.bottom); top = Math.max(top, d.bottom + d.rows); wide = Math.max(wide, d.left + d.columns)
      let content = d.color ? `${point(d.width)} 0 d0` : `${point(d.width)} 0 ${d.left} ${d.bottom} ${d.left + d.columns} ${d.bottom + d.rows} d1`
      if (d.columns && d.rows) {
        let image: number
        const size = `/Type/XObject/Subtype/Image/Width ${d.columns}/Height ${d.rows}`
        if (d.color) {
          const mask = await pdf.stream(d.ink, size + '/ColorSpace/DeviceGray/BitsPerComponent 8')
          image = await pdf.stream(d.color, size + `/ColorSpace/DeviceRGB/BitsPerComponent 8/SMask ${mask} 0 R`)
        } else image = await pdf.stream(d.ink, size + '/ImageMask true/BitsPerComponent 1/Decode[1 0]')
        images.push(`/I${i} ${image} 0 R`)
        content += ` q ${d.columns} 0 0 ${d.rows} ${d.left} ${d.bottom} cm /I${i} Do Q`
      }
      shapes.push(`/g${i} ${await pdf.stream(content)} 0 R`)
      widths.push(point(d.width))
    }
    const last = this.drawings.length - 1, scale = 1 / drawnEm
    const unicode = await pdf.stream(toUnicode(this.texts, 2))
    pdf.set(id, `<</Type/Font/Subtype/Type3/FontBBox[0 ${Math.floor(floor)} ${Math.ceil(wide)} ${Math.ceil(top)}]/FontMatrix[${scale} 0 0 ${scale} 0 0]` +
      `/CharProcs<<${shapes.join('')}>>/Encoding<</Type/Encoding/Differences[0${shapes.map((_, i) => '/g' + i).join('')}]>>` +
      `/FirstChar 0/LastChar ${last}/Widths[${widths.join(' ')}]/Resources<</XObject<<${images.join('')}>>>>/ToUnicode ${unicode} 0 R>>`)
  }
}

const families = {
  text: '"Songti SC","Hiragino Mincho ProN","AppleMyungjo","Times New Roman","Thonburi",Georgia,"Noto Serif CJK SC",serif',
  code: '"Courier New",Menlo,monospace',
}

// Characters shown as emoji, including flags and keycaps. Text fonts have
// plain drawings for some of these, such as letters in a box for a flag.
export const emoji = /^(?:\p{Emoji_Presentation}|\p{Emoji}(?:\ufe0f|\p{Emoji_Modifier}))/u
const emojiFont = '"Apple Color Emoji","Noto Color Emoji",'

export function canvasDraw(): Draw | undefined {
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d', {willReadFrequently:true})
  if (!context) return
  return (text, {italic, bold, code}) => {
    const picture = emoji.test(text), family = code ? families.code : families.text
    const font = picture ? `${drawnEm}px ${emojiFont}${family}` : `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${drawnEm}px ${family}`
    // Full stops belong at the left of an Arabic or Hebrew word.
    const direction = /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text) ? 'rtl' : 'ltr'
    context.textAlign = 'left'
    context.direction = direction
    context.font = font
    const size = context.measureText(text)
    const left = Math.floor(-size.actualBoundingBoxLeft) - 2, right = Math.ceil(size.actualBoundingBoxRight) + 2
    const above = Math.ceil(size.actualBoundingBoxAscent) + 2, below = Math.ceil(size.actualBoundingBoxDescent) + 2
    const columns = Math.max(1, right - left), rows = Math.max(1, above + below)
    if (columns > 16000 || rows > 4000) return
    canvas.width = columns
    canvas.height = rows
    context.font = font
    context.textAlign = 'left'
    context.direction = direction
    context.fillText(text, -left, above)
    const {data} = context.getImageData(0, 0, columns, rows), row = (columns + 7) >> 3
    const drawing = {width:size.width, left, bottom:-below, columns, rows}
    let colored = false
    for (let i = 0; i < data.length && !colored; i += 4) colored = data[i + 3] === 255 && Math.max(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0) > 40
    if (colored) {
      const ink = new Uint8Array(columns * rows), color = new Uint8Array(columns * rows * 3)
      for (let i = 0; i < ink.length; i++) {
        ink[i] = data[i * 4 + 3] ?? 0
        for (let k = 0; k < 3; k++) color[i * 3 + k] = data[i * 4 + k] ?? 0
      }
      return {...drawing, ink, color}
    }
    const ink = new Uint8Array(row * rows)
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++)
      if ((data[(y * columns + x) * 4 + 3] ?? 0) > 127) ink[y * row + (x >> 3)]! |= 128 >> (x & 7)
    return {...drawing, ink}
  }
}
