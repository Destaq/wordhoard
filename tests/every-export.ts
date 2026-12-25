import { bookPdf } from '../src/book-pdf.ts'
import { readBook } from '../src/book-content.ts'
import { prepareScript, prepareSubmission, type Manuscript, type SubmissionDetails } from '../src/docx.ts'
import { bookEpub, scriptEpub } from '../src/epub.ts'
import { countWords } from '../src/journal.ts'
import { chapterTexts } from '../src/manuscript.ts'
import { readingPage } from '../src/markdown.ts'
import { scriptHtml } from '../src/script.ts'
import { readScript, scriptPdf } from '../src/script-pdf.ts'
import { load, readPdf, readZip } from './pdf-text.ts'

export const writer: SubmissionDetails = {legalName:'Ada Reed', byline:'', address:'', phone:'', email:'', website:'',
  membership:'', paper:'A4', font:'Times New Roman'}
export const story = (...texts: string[]): Manuscript => ({kind:'story', title:'Tides', chapters:texts.map(text => ({title:'', text}))})
export const script = (text: string): Manuscript => ({kind:'script', title:'Tides', chapters:[{title:'', text}]})

export const wordXml = (file: Uint8Array) => readZip(file).files.get('word/document.xml') ?? ''
const text = (html: string) => {
  const page = document.createElement('div')
  page.innerHTML = html.replaceAll('<br>', '\n')
  return (page.textContent ?? '').replaceAll('\xa0', ' ').trim()
}
const epubXml = (file: Uint8Array) => [...readZip(file).files].filter(([name]) => /text\d|notes/.test(name))
  .map(([, xml]) => /<body[^>]*>([^]*)<\/body>/.exec(xml)?.[1] ?? '').join('\n')
const pdfText = (file: Uint8Array) => readPdf(file).pages.map(page => page.lines.map(l => l.text).join('\n')).join('\n').replaceAll('\xa0', ' ')

// One manuscript as it comes out of every export, with each writer's own code.
export async function everyExport(book: Manuscript) {
  if (book.kind === 'script') {
    const pages = readScript(book), word = wordXml(prepareScript(book).docx(writer))
    const html = book.chapters.map(c => scriptHtml(c.text)).join('\n'), epub = epubXml(await scriptEpub(pages, {id:'tides'}))
    const {file} = await scriptPdf(pages, {size:'a4', load})
    return {xml:{word, epub, html}, text:{word:text(breaks(word)), epub:text(epub), html:text(html), pdf:pdfText(file)}, pages:readPdf(file).pages.map(page => page.lines.map(l => l.text).join('\n'))}
  }
  const {markdown, docx} = prepareSubmission(book), word = wordXml(docx(writer))
  const html = readingPage(book.title, chapterTexts(book), undefined, undefined, book).body, pages = readBook(book, undefined, 'en-US')
  const epub = epubXml(await bookEpub(pages, {id:'tides'})), {file} = await bookPdf(pages, {size:'paperback', load})
  return {markdown, words:book.chapters.reduce((n, c) => n + countWords(c.text), 0), xml:{word, epub, html},
    text:{word:text(breaks(word)), epub:text(epub), html:text(html), pdf:pdfText(file)}}
}
const breaks = (xml: string) => xml.replace(/<w:instrText[^]*?<\/w:instrText>/g, '').replace(/<w:(?:br|tab)\/>/g, '\n').replace(/<\/w:p>/g, '\n')
