import type { Book } from './book-content.ts'
import type { Manuscript } from './manuscript.ts'
import { isWhole } from './articles.ts'
import type { PageLayout, SizeName } from './pdf-pages.ts'
import { ChapterExportError } from './references.ts'
import { isRecord } from './types.ts'
import { host } from './host.ts'
import { $, btn, dialogId, download, escape as esc, icon, modal, popup, read, remember, tell, whenSaved } from './ui.ts'

// The PDF and ePub choices in the Export window. The typesetting code loads
// only when someone picks one.
export type Format = 'pdf' | 'epub'
interface Preferences { author: string, size?: string, paper?: string, large: boolean, layout?: unknown }
interface Source {
  title: string
  script: boolean
  id?: string
  // A suggested byline, and the contact lines for a script's title page.
  author: string
  contact?: string[]
  book(): Promise<Book>
  texts(): string[]
  manuscript?: {project: Manuscript, only?: number}
}

export const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const regions = () => typeof navigator === 'undefined' ? 'en-US' : navigator.language || 'en-US'

async function load(path: string) {
  const response = await fetch('/' + path)
  if (!response.ok) throw Error('Couldn’t load ' + path)
  return new Uint8Array(await response.arrayBuffer())
}

function saved(author: string): Preferences {
  const kept = read('book-export'), get = (key: string) => isRecord(kept) ? kept[key] : undefined
  const text = (key: string) => { const value = get(key); return typeof value === 'string' ? value : undefined }
  return {author:text('author') ?? author, size:text('size'), paper:text('paper'), large:get('large') === true, layout:get('layout')}
}

const bookChoice = () => `<button type="button" id="export-epub" class="menu-btn">${icon('book-open')}E-book (.epub)</button>`
export const bookChoices = () => `<button type="button" id="export-pdf" class="menu-btn">${icon('book')}Typeset book (.pdf)</button>
  ${bookChoice()}`
export const scriptChoices = () => `<button type="button" id="export-pdf" class="menu-btn">${icon('clapperboard')}Screenplay (.pdf)</button>
  ${bookChoice()}`

export function manuscriptSource(project: Manuscript & {id?: string}, title: string, author: string, contact: string[], only?: number): Source {
  // Snapshot the writing when the menu opens, as the Word export does.
  const copy: Manuscript = {title:project.title, kind:project.kind, icon:project.icon, sceneBreak:project.sceneBreak, chapters:project.chapters.map(({title, text}) => ({title, text}))}
  return {
    title, author, contact, script:project.kind === 'script', manuscript:{project:copy, only},
    id:project.id && (only === undefined ? project.id : project.id + '/' + only),
    async book() { return (await import('./book-content.ts')).readBook(copy, only, regions()) },
    texts:() => copy.chapters.map(c => c.text),
  }
}

export async function bookForm(format: Format, source: Source) {
  const owner = dialogId, [{sizes, paperFor, paperbackFor}, {layoutFields, watchLayout}, {bookLanguage, rightToLeft}] =
    await Promise.all([import('./pdf-pages.ts'), import('./page-layout.ts'), import('./language.ts')])
  if (owner !== dialogId) return
  const choice = saved(source.author), region = regions()
  const wanted = source.script ? choice.paper ?? paperFor(region) : choice.size ?? paperbackFor(region)
  // On a phone, focus would raise the keyboard over a form that is ready.
  const ios = host.platform === 'ios', focus = ios ? '' : ' autofocus'
  const names = (Object.keys(sizes) as SizeName[]).filter(name => !source.script || name === 'letter' || name === 'a4')
  const size = names.find(name => name === wanted) ?? names[0]!
  const work = source.manuscript, pages = format === 'pdf' && !source.script ? {
    kept:choice.layout, size, region, chapters:!work || work.project.kind === 'book' && work.only === undefined,
    opens:rightToLeft(bookLanguage(source.texts(), region)) ? 'left' as const : 'right' as const,
  } : undefined
  popup(format === 'pdf' ? 'Save as PDF' : 'Save as e-book', `<form id="book-export">
    <p class="export-title">${esc(source.title)}</p>
    <div class="submission-fields">
      ${format === 'pdf' ? `<label class="address">Page size<select name="size"${focus}>${names.map(name =>
        `<option value="${name}"${name === size ? ' selected' : ''}>${sizes[name].label}</option>`).join('')}</select></label>` : ''}
      ${format === 'pdf' && !source.script ? `<label>Text size<select name="large"><option value="">Regular</option>
        <option value="1"${choice.large ? ' selected' : ''}>Large</option></select></label>` : ''}
      <label${format === 'epub' || source.script ? ' class="address"' : ''}>Author <small>(optional)</small><input name="author" autocomplete="name" value="${esc(choice.author)}"${format === 'epub' ? focus : ''}></label>
    </div>
    ${pages ? layoutFields(pages) : `<p class="hint">${format === 'epub' ? 'An e-reader sets the typeface, text size and margins.' :
      'Set in 12 pt Courier Prime with standard screenplay margins.'}</p>`}
    <p class="export-error" role="alert"></p>
    <div class="actions"><button type="submit" class="btn primary">${format === 'pdf' ? 'Save PDF' : 'Save e-book'}</button>${btn('close', 'Cancel')}</div>
  </form>`)
  const form = $<HTMLFormElement>('#book-export'), current = dialogId, readPages = pages && watchLayout(form, pages)
  form.onsubmit = async event => {
    event.preventDefault()
    const button = $<HTMLButtonElement>('[type=submit]', form), error = $('[role=alert]', form)
    if (button.disabled) return
    const layout = readPages?.()
    if (readPages && !layout) return
    const data = new FormData(form), text = (key: string) => String(data.get(key) ?? '').trim()
    const author = text('author'), picked = names.find(name => name === text('size')), large = !!text('large')
    const keep = () => { remember('book-export', {...choice, author, ...(picked && (source.script ? {paper:picked} : {size:picked, large, layout}))}) }
    if (!ios) keep()
    const label = button.textContent
    button.disabled = true
    button.textContent = 'Working…'
    error.textContent = ''
    try {
      const done = await make(format, source, {author, size:picked ?? size, large, layout}, share => {
        button.textContent = 'Working… ' + Math.round(share * 100) + '%'
      })
      // Closing the window cancels the export.
      if (current !== dialogId || !modal.open) return
      download(source.title + '.' + format, new Blob([done.file], {type:format === 'pdf' ? 'application/pdf' : 'application/epub+zip'}))
      if (ios) whenSaved(keep)
      modal.close()
      if (done.missing) tell('Some characters aren’t in the book’s typeface and couldn’t be drawn.', 6000)
    } catch (reason) {
      if (current !== dialogId) return
      error.textContent = reason instanceof ChapterExportError ? reason.message : format === 'pdf' ?
        'Couldn’t create the PDF. Try exporting a Word document.' : 'Couldn’t create the e-book. Try exporting Markdown.'
    } finally {
      button.disabled = false
      button.textContent = label
    }
  }
}

async function make(format: Format, source: Source, {author, size, large, layout}: {author: string, size: SizeName, large: boolean, layout?: PageLayout},
    progress: (share: number) => void): Promise<{file: Uint8Array<ArrayBuffer>, missing?: number}> {
  if (source.script && source.manuscript) {
    const {readScript, scriptPdf} = await import('./script-pdf.ts'), {project, only} = source.manuscript, script = readScript(project, only)
    if (format === 'epub') return {file:await (await import('./epub.ts')).scriptEpub(script, {author, id:source.id})}
    const {canvasDraw} = await import('./pdf.ts')
    return scriptPdf(script, {author, contact:source.contact, size:size === 'a4' ? 'a4' : 'letter', load, draw:canvasDraw()})
  }
  const book = await source.book()
  if (format === 'epub') return {file:await (await import('./epub.ts')).bookEpub(book, {author, id:source.id, article:!!source.manuscript && isWhole(source.manuscript.project)})}
  const [{bookPdf}, {canvasDraw}] = await Promise.all([import('./book-pdf.ts'), import('./pdf.ts')])
  return bookPdf(book, {author, size, large, layout, load, draw:canvasDraw(), progress})
}

export interface JournalDay { date: string, title?: string, text: string }

const pdfChoice = `<button type="button" id="export-pages" class="menu-btn" autofocus>${icon('notebook-text')}PDF (.pdf)</button>`

// An inch and a quarter at the sides, and a little less above and below.
export const paperMargins = {top:80, bottom:80, inside:90, outside:90}

// A PDF on ordinary paper, with nothing to fill in. `kept` names the choice
// that has whatever can't be drawn.
function pagesPdf(name: string, read: () => Promise<Book>, kept: string) {
  const button = $<HTMLButtonElement>('#export-pages'), error = $('.export-error', modal), owner = dialogId
  let working = false
  const label = (text: string) => { button.lastChild!.textContent = text }
  button.onclick = async () => {
    if (working) return
    working = true
    error.textContent = ''
    label('Working…')
    try {
      const [{bookPdf}, {canvasDraw}, {paperFor}] = await Promise.all([import('./book-pdf.ts'), import('./pdf.ts'), import('./pdf-pages.ts')])
      const {file, missing} = await bookPdf(await read(), {plain:true, size:paperFor(regions()), layout:{margins:paperMargins}, load, draw:canvasDraw(),
        progress:share => label('Working… ' + Math.round(share * 100) + '%')})
      // Closing the window cancels the export.
      if (owner !== dialogId || !modal.open) return
      download(name + '.pdf', new Blob([file], {type:'application/pdf'}))
      modal.close()
      if (missing) tell(`Some characters couldn’t be shown in the PDF. Choose ${kept} to keep them all.`, 6000)
    } catch {
      if (owner === dialogId) error.textContent = `Couldn’t create the PDF. Try ${kept} instead.`
    } finally {
      working = false
      label('PDF (.pdf)')
    }
  }
}

// Exports the entry as it is when the window opens.
export function entryMenu({date, title = '', text}: JournalDay, day: string, saveMarkdown: () => void,
    word: (paper: 'US Letter' | 'A4') => Uint8Array<ArrayBuffer>) {
  if (!text.trim() && !title) return popup('Export entry', '<p>There’s nothing written on this day yet.</p>')
  popup('Export entry', `<p class="export-title">${esc(title || day)}</p>
    <div class="menu-list">
      ${pdfChoice}
      <button type="button" id="export-docx" class="menu-btn">${icon('file-text')}Word (.docx)</button>
      <button type="button" id="export-md" class="menu-btn">${icon('download')}Markdown (.md)</button>
    </div>
    <p class="hint">Choose PDF to read, print or send the entry, or Word to edit it in another app. To import it into Wordhoard again, choose Markdown.</p>
    <p class="export-error" role="alert"></p>`)
  const name = 'Journal ' + date
  pagesPdf(name, async () => (await import('./book-content.ts')).readEntry(day, title, text, regions()), 'Markdown')
  pagesDocx(name, word)
  $('#export-md').onclick = () => { saveMarkdown(); modal.close() }
}

function pagesDocx(name: string, word: (paper: 'US Letter' | 'A4') => Uint8Array<ArrayBuffer>) {
  const owner = dialogId
  $('#export-docx').onclick = async () => {
    try {
      const {paperFor} = await import('./pdf-pages.ts')
      if (owner !== dialogId || !modal.open) return
      download(name + '.docx', new Blob([word(paperFor(regions()) === 'a4' ? 'A4' : 'US Letter')], {type:wordType}))
      modal.close()
    } catch {
      if (owner === dialogId) $('.export-error', modal).textContent = 'Couldn’t create the Word document. Try Markdown instead.'
    }
  }
}

// An article goes on ordinary pages, like an entry.
export function articleMenu(source: Source, saveMarkdown: () => void, word: (paper: 'US Letter' | 'A4') => Uint8Array<ArrayBuffer>) {
  popup('Export', `<p class="export-title">${esc(source.title)}</p>
    <div class="menu-list">
      ${pdfChoice}
      <button type="button" id="export-docx" class="menu-btn">${icon('file-text')}Word (.docx)</button>
      ${bookChoice()}
      <button type="button" id="export-md" class="menu-btn">${icon('download')}Markdown (.md)</button>
    </div>
    <p class="export-error" role="alert"></p>`)
  pagesPdf(source.title, source.book, 'Markdown')
  pagesDocx(source.title, word)
  $('#export-epub').onclick = () => void bookForm('epub', source)
  $('#export-md').onclick = () => { saveMarkdown(); modal.close() }
}

export function journalMenu(title: string, days: readonly JournalDay[], author: string, saveText: () => void,
    month: (date: string) => string, day: (date: string) => string) {
  popup('Export journal', `<p class="export-title">${esc(title)}</p>
    <div class="menu-list">
      ${pdfChoice}
      <button type="button" id="export-txt" class="menu-btn">${icon('file-down')}Text (.txt)</button>
      ${bookChoices()}
    </div>
    <p class="hint">Choose PDF to read, print or send these days. To import them into Wordhoard again, choose Text. The typeset book and e-book have a chapter for each month.</p>
    <p class="export-error" role="alert"></p>`)
  $('#export-txt').onclick = () => { saveText(); modal.close() }
  const source: Source = {title, author, script:false, id:'journal/' + title, async book() {
    return (await import('./book-content.ts')).readJournal(title, days.map(d => ({
      month:month(d.date), heading:day(d.date) + (d.title ? ' · ' + d.title : ''), text:d.text,
    })), regions())
  }, texts:() => days.map(d => d.text)}
  pagesPdf(title, source.book, 'Text')
  for (const format of ['pdf', 'epub'] as const) $('#export-' + format).onclick = () => void bookForm(format, source)
}
