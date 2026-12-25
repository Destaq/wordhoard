import { crc32 } from './zip.ts'

// A document from another app. The message is shown as it is, so it says
// what the writer can do next.
export class DocumentError extends Error {}
export const damaged = (name: string) =>
  new DocumentError(`“${name}” is damaged or incomplete. Open it in the app that made it, save a new copy and try again.`)
export const locked = (name: string) =>
  new DocumentError(`“${name}” has a password. Save a copy without one and try again.`)
export const tooLarge = (name: string) =>
  new DocumentError(`“${name}” has too much text to import. Split it into smaller documents and try again.`)

// Text in a 16 MiB manuscript can take several times that in XML. Pictures
// are never read, so only the parts with writing count toward the limit.
export const partLimit = 128 * 1024 ** 2

interface Entry { method: number, flags: number, crc: number, packed: number, size: number, at: number }
export interface Archive {
  names: string[]
  read: (path: string) => Promise<Uint8Array<ArrayBuffer> | undefined>
  text: (path: string) => Promise<string | undefined>
}

// Read the list of files at the end, then only the parts that are asked for.
export async function unzip(file: Blob, name: string, limit = partLimit): Promise<Archive> {
  const view = async (from: number, to: number) => new DataView(await file.slice(from, to).arrayBuffer())
  const tailAt = Math.max(0, file.size - 65557), tail = await view(tailAt, file.size)
  let end = tail.byteLength - 22
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0) throw damaged(name)
  const count = tail.getUint16(end + 10, true), length = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true)
  if (length > 32 * 1024 ** 2 || start + length > file.size) throw damaged(name)
  const directory = await view(start, start + length), entries = new Map<string, Entry>()
  const decoder = new TextDecoder()
  for (let i = 0, pos = 0; i < count; i++) {
    if (pos + 46 > length || directory.getUint32(pos, true) !== 0x02014b50) throw damaged(name)
    const size = directory.getUint16(pos + 28, true)
    if (pos + 46 + size > length) throw damaged(name)
    // Some Windows tools write backslashes in the paths.
    const path = decoder.decode(new Uint8Array(directory.buffer, pos + 46, size)).replaceAll('\\', '/')
    entries.set(path, {flags:directory.getUint16(pos + 8, true), method:directory.getUint16(pos + 10, true),
      crc:directory.getUint32(pos + 16, true), packed:directory.getUint32(pos + 20, true),
      size:directory.getUint32(pos + 24, true), at:directory.getUint32(pos + 42, true)})
    pos += 46 + size + directory.getUint16(pos + 30, true) + directory.getUint16(pos + 32, true)
  }

  // The sizes in the file can be wrong or a trick. Count what comes out and
  // stop there, however little went in.
  let left = limit
  async function read(path: string) {
    const entry = entries.get(path)
    if (!entry) return
    if (entry.flags & 1) throw locked(name)
    if (entry.size > left) throw tooLarge(name)
    const header = await view(entry.at, entry.at + 30)
    if (header.byteLength < 30 || header.getUint32(0, true) !== 0x04034b50) throw damaged(name)
    const from = entry.at + 30 + header.getUint16(26, true) + header.getUint16(28, true)
    if (from + entry.packed > file.size || entry.method !== 0 && entry.method !== 8) throw damaged(name)
    const body = file.slice(from, from + entry.packed), parts: Uint8Array[] = []
    let size = 0
    const reader = (entry.method ? body.stream().pipeThrough(new DecompressionStream('deflate-raw')) : body.stream()).getReader()
    for (;;) {
      let part
      try { part = await reader.read() } catch { throw damaged(name) }
      if (part.done) break
      size += part.value.length
      if (size > left) {
        reader.cancel().catch(() => {})
        throw tooLarge(name)
      }
      parts.push(part.value)
    }
    left -= size
    const bytes = new Uint8Array(size)
    let pos = 0
    for (const part of parts) { bytes.set(part, pos); pos += part.length }
    if (crc32(bytes) !== entry.crc) throw damaged(name)
    return bytes
  }
  return {names:[...entries.keys()], read, async text(path) {
    const bytes = await read(path)
    if (!bytes) return
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
    return new TextDecoder(encoding).decode(bytes)
  }}
}
