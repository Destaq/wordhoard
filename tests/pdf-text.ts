import { readFile } from 'node:fs/promises'
import { inflateRawSync, inflateSync } from 'node:zlib'

export const load = async (path: string) => new Uint8Array(await readFile(new URL('../public/' + path, import.meta.url)))

// Keep each byte as one character, which TextDecoder's latin1 doesn't.
export function binary(bytes: Uint8Array = new Uint8Array()) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return text
}

export interface PageLine { x: number, y: number, text: string }

// Read a PDF the way a viewer does, following its references, so these tests
// check the finished file and not the code that wrote it.
export function readPdf(file: Uint8Array) {
  const raw = binary(file), start = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(raw)?.[1])
  if (raw.slice(start, start + 4) !== 'xref') throw Error('Bad startxref')
  const offsets = Array.from(raw.slice(start).matchAll(/^(\d{10}) \d{5} n/gm), m => Number(m[1]))
  const objects = offsets.map((at, i) => {
    if (!raw.startsWith(`${i + 1} 0 obj`, at)) throw Error('Bad offset for object ' + (i + 1))
    const end = raw.indexOf('endobj', at), stream = raw.indexOf('stream\n', at), head = raw.slice(at, stream > 0 && stream < end ? stream : end)
    const length = Number(/\/Length (\d+)/.exec(head)?.[1])
    const bytes = stream > 0 && stream < end ? file.slice(stream + 7, stream + 7 + length) : undefined
    return {head, bytes:bytes && head.includes('/FlateDecode') ? new Uint8Array(inflateSync(bytes)) : bytes}
  })
  const at = (id: string | undefined) => objects[Number(id) - 1]!, text = (id?: string) => id ? binary(at(id).bytes) : ''
  const fonts = new Map<string, {name: string, embedded: boolean, map: Map<string, string>}>()
  const resources = objects.find(o => o.head.includes('/Font<<'))!.head
  for (const [, name, id] of (/\/Font<<(.*?)>>/s.exec(resources)?.[1] ?? '').matchAll(/\/(F\d+) (\d+) 0 R/g)) {
    const {head} = at(id), child = /\/DescendantFonts\[(\d+)/.exec(head)?.[1], info = child && /\/FontDescriptor (\d+)/.exec(at(child).head)?.[1]
    const map = new Map(Array.from(text(/\/ToUnicode (\d+)/.exec(head)?.[1]).matchAll(/^<([0-9A-F]+)> <([0-9A-F]+)>$/gm), m =>
      [m[1]!, String.fromCharCode(...m[2]!.match(/.{4}/g)!.map(c => parseInt(c, 16)))] as const))
    fonts.set(name!, {name:/\/BaseFont\/([\w+-]+)/.exec(head)?.[1] ?? '', embedded:!!info && /\/FontFile[23] /.test(at(info).head), map})
  }
  const pages = objects.filter(o => /\/Type\/Page\//.test(o.head)).map(o => {
    const box = /\/MediaBox\[0 0 ([\d.]+) ([\d.]+)\]/.exec(o.head)!, content = text(/\/Contents (\d+)/.exec(o.head)?.[1]), lines: PageLine[] = []
    for (const [, x, y, body] of content.matchAll(/BT 1 0 0 1 ([\d.-]+) ([\d.-]+) Tm(.*?)ET/gs)) {
      let font = '', line = ''
      for (const [, next, codes] of body!.matchAll(/\/(F\d+) |<([0-9A-F]+)>/g)) {
        if (next) font = next
        else if (codes && fonts.has(font)) for (const code of codes.match(font && fonts.get(font)!.embedded ? /.{4}/g : /../g) ?? []) line += fonts.get(font)!.map.get(code) ?? ''
      }
      lines.push({x:Number(x), y:Number(y), text:line})
    }
    return {width:Number(box[1]), height:Number(box[2]), lines, text:lines.map(l => l.text).join('\n')}
  })
  return {pages, fonts:Array.from(fonts.values()), raw, objects}
}

// Read a stored or deflated zip in the order its files were written.
export function readZip(file: Uint8Array) {
  const data = new DataView(file.buffer, file.byteOffset, file.length), files = new Map<string, string>(), stored: string[] = [], utf8 = new TextDecoder()
  let at = 0
  while (data.getUint32(at, true) === 0x04034b50) {
    const method = data.getUint16(at + 8, true), size = data.getUint32(at + 18, true), name = data.getUint16(at + 26, true), extra = data.getUint16(at + 28, true)
    const from = at + 30 + name + extra, key = utf8.decode(file.subarray(at + 30, at + 30 + name)), body = file.subarray(from, from + size)
    if (!method && !extra) stored.push(key)
    files.set(key, utf8.decode(method ? inflateRawSync(body) : body))
    at = from + size
  }
  return {files, stored}
}
