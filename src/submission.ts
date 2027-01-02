import { isWhole } from './articles.ts'
import { articleMenu, bookChoices, bookForm, entryMenu, journalMenu, manuscriptSource, scriptChoices, wordType, type JournalDay } from './book-export.ts'
import { entryDocx, prepareArticle, prepareScript, prepareSubmission, type Manuscript, type SubmissionDetails } from './docx.ts'
import { ChapterExportError } from './references.ts'
import { isRecord } from './types.ts'
import { host } from './host.ts'
import { $, btn, download, escape as esc, icon, modal, popup, read, remember, tell } from './ui.ts'

type Submission = Pick<ReturnType<typeof prepareSubmission>, 'title' | 'docx'>

// Use the same defaults for a new form and for missing or damaged local preferences.
function details(get: (key: keyof SubmissionDetails) => unknown): SubmissionDetails {
  function field(key: keyof SubmissionDetails) {
    const value = get(key)
    return typeof value === 'string' ? value.trim() : ''
  }
  return {
    legalName: field('legalName'), byline: field('byline'), address: field('address'),
    phone: field('phone'), email: field('email'), website: field('website'), membership: field('membership'),
    paper: get('paper') === 'A4' ? 'A4' : 'US Letter',
    font: get('font') === 'Courier New' ? 'Courier New' : 'Times New Roman',
  }
}

function savedDetails() {
  const saved = read('submission')
  return details(key => isRecord(saved) ? saved[key] : undefined)
}

function complete(d: SubmissionDetails) {
  return d.legalName && d.address && d.phone && d.email
}

function saveDocument(work: Submission, d: SubmissionDetails) {
  try {
    const file = new Blob([work.docx(d)], {type: wordType})
    download(work.title + '.docx', file)
    return true
  } catch (error) {
    $('.export-error', modal).textContent = error instanceof ChapterExportError ? error.message :
      'Couldn’t create the Word document. Try exporting Markdown.'
    return false
  }
}

export function submissionDetails(work?: Submission) {
  const d = savedDetails()
  popup('Submission details', `<form id="submission">
    <p class="hint">Wordhoard saves these details on this device. Your contact details go on the first page of Word exports. If you leave the byline blank, Wordhoard uses your legal name.</p>
    <div class="submission-fields">
      <label>Legal name<input name="legalName" autocomplete="name" value="${esc(d.legalName)}" required ${host.platform === 'ios' ? '' : 'autofocus'}></label>
      <label>Byline <small>(optional)</small><input name="byline" value="${esc(d.byline)}"></label>
      <label class="address">Mailing address<textarea name="address" autocomplete="street-address" rows="3" required>${esc(d.address)}</textarea></label>
      <label>Phone<input name="phone" autocomplete="tel" type="tel" value="${esc(d.phone)}" required></label>
      <label>Email<input name="email" autocomplete="email" type="email" value="${esc(d.email)}" required></label>
      <label>Website <small>(optional)</small><input name="website" autocomplete="url" value="${esc(d.website)}"></label>
      <label>Membership <small>(optional)</small><input name="membership" value="${esc(d.membership)}"></label>
      <label>Paper size<select name="paper"><option>US Letter</option><option ${d.paper === 'A4' ? 'selected' : ''}>A4</option></select></label>
      <label>Font<select name="font"><option value="Times New Roman">Times New Roman, 12 pt</option>
        <option value="Courier New" ${d.font === 'Courier New' ? 'selected' : ''}>Courier New, 12 pt</option></select></label>
    </div>
    <p class="export-error" role="alert"></p>
    <div class="actions"><button type="submit" class="btn primary">${work ? 'Save and export' : 'Save details'}</button>${btn('close', 'Cancel')}</div>
  </form>`, true)
  const form = $<HTMLFormElement>('#submission')
  form.onsubmit = event => {
    event.preventDefault()
    const data = new FormData(form)
    const next = details(key => data.get(key))
    const error = $('[role=alert]', form)
    if (!complete(next)) {
      error.textContent = 'Enter your legal name, mailing address, phone and email.'
      return
    }
    const saved = remember('submission', next)
    if (!work && !saved) {
      error.textContent = 'Couldn’t save your details. Check this device’s storage settings.'
      return
    }
    if (work && !saveDocument(work, next)) return
    modal.close()
    if (!saved) tell('Couldn’t save your details on this device.')
    else if (!work) tell('Submission details saved.')
  }
}

const byline = () => { const d = savedDetails(); return d.byline || d.legalName }

export function exportMenu(source: Manuscript & {id?: string}, only?: number) {
  if (isWhole(source)) {
    const work = prepareArticle(source)
    return articleMenu(manuscriptSource(source, work.title, byline(), []), () => download(work.title + '.md', work.markdown()), work.docx)
  }
  const book = (title: string) => {
    const d = savedDetails(), contact = complete(d) ? [d.legalName, ...d.address.split(/\r?\n/), d.phone, d.email, d.website].filter(Boolean) : []
    const work = manuscriptSource(source, title, byline(), contact, only)
    for (const format of ['pdf', 'epub'] as const) $('#export-' + format).onclick = () => void bookForm(format, work)
  }
  if (source.kind === 'script') {
    const work = prepareScript(source, only)
    menu(work, scriptChoices(), 'Screenplay (.docx)', 'Fountain (.fountain)', () => {
      const d = savedDetails()
      download(work.title + '.fountain', work.fountain(d.byline || d.legalName))
    }, 'Other screenwriting apps can open Fountain files. The title page of the Word and PDF files includes your contact details, which you can edit in Settings.')
    return book(work.title)
  }
  const work = prepareSubmission(source, only)
  menu(work, bookChoices(), 'Standard Word manuscript (.docx)', 'Markdown (.md)', () => download(work.markdownName + '.md', work.markdown),
    'The Word file includes your contact details. You can edit them in Settings.')
  book(work.title)
}

export function exportEntry(entry: JournalDay, day: string, saveMarkdown: () => void) {
  const {title = '', text} = entry
  entryMenu(entry, day, saveMarkdown, paper => entryDocx({title, date:day, text}, paper))
}

export function exportJournal(title: string, days: readonly JournalDay[], saveText: () => void,
    month: (date: string) => string, day: (date: string) => string) {
  journalMenu(title, days, byline(), saveText, month, day)
}

function menu(work: Submission, books: string, word: string, text: string, saveText: () => void, hint: string) {
  popup('Export', `<p class="export-title">${esc(work.title)}</p>
    <div class="menu-list">
      <button type="button" id="export-docx" class="menu-btn" autofocus>${icon('file-text')}${word}</button>
      ${books}
      <button type="button" id="export-md" class="menu-btn">${icon('download')}${text}</button>
    </div>
    <p class="hint">${hint}</p>
    <p class="export-error" role="alert"></p>`)
  $('#export-docx').onclick = () => {
    const d = savedDetails()
    if (!complete(d)) return submissionDetails(work)
    if (saveDocument(work, d)) modal.close()
  }
  $('#export-md').onclick = () => {
    try {
      saveText()
      modal.close()
    } catch (error) {
      $('.export-error', modal).textContent = error instanceof ChapterExportError ? error.message :
        'Couldn’t create the ' + text.replace(/ \(.*/, '') + ' file.'
    }
  }
}
