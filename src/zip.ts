// Stored ZIP entries for the UTF-8 parts of an OOXML document.
const crcTable = Array.from({length: 256}, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})

export function crc32(data: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of data) crc = (crc >>> 8) ^ (crcTable[(crc ^ byte) & 255] ?? 0)
  return ~crc >>> 0
}

export function zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder()
  let localSize = 0, directorySize = 0
  const entries = Object.entries(files).map(([path, text]) => {
    const name = encoder.encode(path), data = encoder.encode(text), offset = localSize
    if (!name.length || name.length > 65535 || path.includes('\0')) throw Error('Invalid ZIP file name.')
    localSize += 30 + name.length + data.length
    directorySize += 46 + name.length
    return {name, data, offset, crc: crc32(data)}
  })
  const size = localSize + directorySize + 22
  if (entries.length >= 65535 || size >= 0xffffffff) throw Error('Document too large for ZIP.')

  const bytes = new Uint8Array(size), view = new DataView(bytes.buffer)
  let pos = 0
  function u16(n: number) { view.setUint16(pos, n, true); pos += 2 }
  function u32(n: number) { view.setUint32(pos, n, true); pos += 4 }
  function write(data: Uint8Array) { bytes.set(data, pos); pos += data.length }

  function header(entry: typeof entries[number], central: boolean) {
    u32(central ? 0x02014b50 : 0x04034b50)
    if (central) u16(20) // made by ZIP 2.0
    u16(20) // version needed
    u16(0x800) // UTF-8
    u16(0) // stored
    u16(0); u16(0x21) // midnight, 1 January 1980
    u32(entry.crc)
    u32(entry.data.length); u32(entry.data.length)
    u16(entry.name.length); u16(0) // no extra fields
    if (central) {
      u16(0); u16(0) // no comment, disk zero
      u16(0); u32(0) // internal and external attributes
      u32(entry.offset)
    }
    write(entry.name)
  }
  for (const entry of entries) {
    header(entry, false)
    write(entry.data)
  }
  for (const entry of entries) header(entry, true)
  u32(0x06054b50) // end of central directory
  u16(0); u16(0)
  u16(entries.length); u16(entries.length)
  u32(directorySize); u32(localSize)
  u16(0)
  return bytes
}
