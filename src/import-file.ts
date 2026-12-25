import { readDocx } from './read-docx.ts'
import { hasText, readHtml } from './read-html.ts'
import { openDocument } from './read-odt.ts'
import { readRtf, westernText } from './read-rtf.ts'
import { toFountain, toMarkdown, type ImportedText, type LeftOut, type RichText } from './rich-text.ts'
import { readWritingFile } from './transfer.ts'
import { damaged, DocumentError, locked, partLimit, tooLarge, unzip } from './unzip.ts'
import { XmlError } from './xml.ts'

// The kinds of file a writer can pick. Old Word files, Pages documents and
// Google Docs shortcuts are here so that choosing one explains what to do.
export const draftFiles = '.docx,.odt,.rtf,.html,.htm,.zip,.txt,.md,.markdown,.fountain,.doc,.pages,.gdoc,.docm,.dotx'
export const isDocument = (name: string) => /\.(?:docx|docm|dotx|odt|rtf|html?|zip|doc|pages|gdoc)$/i.test(name)

export interface Draft {
  // A document gives different text for prose and for a script.
  read: (script: boolean) => ImportedText
  left?: LeftOut
}

// One character for each byte. The "latin1" decoder in browsers changes some.
function latin(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return text
}
function pageText(bytes: Uint8Array) {
  const start = latin(bytes.subarray(0, 4096)), wide = /^(?:\xff\xfe|\xfe\xff)/.exec(start)?.[0]
  const charset = wide ? wide === '\xff\xfe' ? 'utf-16le' : 'utf-16be' : /<meta[^>]{0,300}charset=["']?([\w-]+)/i.exec(start)?.[1] ?? 'utf-8'
  if (!/^(?:windows-1252|iso-8859-1|latin1|ascii|us-ascii)$/i.test(charset)) {
    try { return new TextDecoder(charset, {fatal:true}).decode(bytes) } catch {}
  }
  return westernText(latin(bytes))
}
const saveAs = (name: string, app: string) => new DocumentError(`Wordhoard can’t open “${name}”. ${app}`)

async function readDocument(file: File): Promise<RichText> {
  const {name} = file, head = new Uint8Array(await file.slice(0, 8).arrayBuffer()), magic = latin(head)
  const whole = async () => {
    if (file.size > partLimit) throw tooLarge(name)
    return new Uint8Array(await file.arrayBuffer())
  }
  if (/\.gdoc$/i.test(name)) throw saveAs(name, 'It’s only a link to a Google Doc. In Google Docs, choose File > Download > Microsoft Word.')
  if (magic.startsWith('\xd0\xcf\x11\xe0')) {
    // Word stores a document with a password inside this older format.
    const text = latin(new Uint8Array(await file.slice(0, 1024 ** 2).arrayBuffer())) + latin(new Uint8Array(await file.slice(-(1024 ** 2)).arrayBuffer()))
    if (text.includes('E\0n\0c\0r\0y\0p\0t\0e\0d\0P\0a\0c\0k\0a\0g\0e')) throw locked(name)
    throw saveAs(name, 'It’s in an older Word format. Save it as a .docx file and try again.')
  }
  if (magic.startsWith('{\\rtf')) {
    const document = readRtf(latin(await whole()))
    if (!document) throw damaged(name)
    return document
  }
  if (magic.startsWith('PK')) {
    const archive = await unzip(file, name)
    if (archive.names.includes('content.xml')) {
      const document = await openDocument(archive, name)
      if (document) return document
    }
    if (archive.names.includes('_rels/.rels') || archive.names.includes('word/document.xml')) {
      const document = await readDocx(archive)
      if (document) return document
    }
    if (archive.names.some(path => /\.iwa$|^Index\.zip$|^Index\//.test(path))) throw saveAs(name, 'In Pages, choose File > Export To > Word.')
    const page = archive.names.find(path => /^(?!__MACOSX)[^/]*(?:\/[^/]+)?\.html?$/i.test(path))
    const bytes = page && await archive.read(page)
    if (bytes) return readHtml(pageText(bytes))
    throw saveAs(name, 'Choose a Word document, or a Google Doc downloaded as Microsoft Word.')
  }
  if (/\.html?$/i.test(name)) return readHtml(pageText(await whole()))
  if (/\.pages$/i.test(name)) throw saveAs(name, 'In Pages, choose File > Export To > Word.')
  if (!file.size) throw new Error('This file is empty.')
  throw damaged(name)
}

export async function readDraft(file: File): Promise<Draft> {
  if (!isDocument(file.name)) {
    const text = (await readWritingFile(file)).replace(/\r\n?/g, '\n')
    if (text.includes('\0')) throw Error('Choose a text or Markdown document.')
    return {read:() => ({title:'', text})}
  }
  const {name} = file
  function check<T>(read: () => T) {
    try { return read() } catch (error) { throw explain(error) }
  }
  function explain(error: unknown) {
    if (error instanceof DocumentError) return error
    if (error instanceof XmlError) return damaged(name)
    if (error instanceof RangeError && error.message === 'Too much text') return tooLarge(name)
    // Anything else means the file isn't built the way it should be.
    if (error instanceof RangeError || error instanceof TypeError) return damaged(name)
    return error
  }
  let document: RichText
  try { document = await readDocument(file) } catch (error) { throw explain(error) }
  if (!hasText(document)) throw new DocumentError(`Wordhoard couldn’t find any writing in “${name}”.`)
  let prose: ImportedText | undefined
  return {left:document.left, read:script => check(() => script ? toFountain(document) : prose ??= toMarkdown(document))}
}

const list = (items: string[]) => items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items.at(-1)
// Say what stayed behind, so nobody has to find out later.
export function leftOut(left?: LeftOut) {
  if (!left) return ''
  const items = [left.comments && 'comments', left.deletions && 'deleted changes', left.pictures && 'pictures'].filter(item => typeof item === 'string')
  if (!items.length) return ''
  const text = list(items)
  return text.charAt(0).toUpperCase() + text.slice(1) + ' won’t be imported.'
}
