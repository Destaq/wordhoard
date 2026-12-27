import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { load, readPdf, readZip } from './pdf-text.ts'
import type { Manuscript } from '../src/docx.ts'

for (const name of ['FormData', 'localStorage'] as const) Object.defineProperty(globalThis, name, {value:window[name], configurable:true})
document.body.innerHTML = '<dialog id="modal"></dialog><p id="toast"></p><p id="status"></p>'
const {$, modal} = await import('../src/ui.ts'), {exportEntry, exportJournal, exportMenu} = await import('../src/submission.ts')

test('the Export window saves typeset PDFs and e-books', async t => {
  const saved: {name: string, file: Blob}[] = [], fetched: string[] = []
  const real = globalThis.fetch, create = URL.createObjectURL, click = window.HTMLAnchorElement.prototype.click
  let blob = new Blob(), broken = false
  t.after(() => { globalThis.fetch = real; URL.createObjectURL = create; window.HTMLAnchorElement.prototype.click = click; localStorage.clear(); modal.close() })
  URL.createObjectURL = value => { blob = value as Blob; return 'blob:file' }
  window.HTMLAnchorElement.prototype.click = function(this: HTMLAnchorElement) { saved.push({name:this.download, file:blob}) }
  globalThis.fetch = (async (path: string) => {
    fetched.push(path)
    return broken ? new Response('', {status:500}) : new Response(await load(path.slice(1)))
  }) as typeof fetch
  const until = async (ready: () => unknown) => { for (let i = 0; i < 400 && !ready(); i++) await new Promise(done => setTimeout(done, 5)); assert.ok(ready()) }
  const choose = async (format: 'pdf' | 'epub') => { $('#export-' + format).click(); await until(() => document.querySelector('#book-export')) }
  const submit = () => $('#book-export').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
  const last = async () => new Uint8Array(await saved.at(-1)!.file.arrayBuffer())
  const book: Manuscript & {id: string} = {id:'0b7a2f1e-0a52-4c0f-9a0e-2f6f0c5f7d11', kind:'book', title:'The Glass Orchard', chapters:[{title:'Panes', text:'Forty-one.'}, {title:'Boiler', text:'It "ticked".'}]}

  broken = true
  // Nothing about a failed export is kept, so trying again works.
  exportMenu(book)
  await choose('pdf')
  submit()
  await until(() => $('.export-error').textContent)
  assert.match($('.export-error').textContent, /Couldn’t create the PDF/)
  await until(() => !$<HTMLButtonElement>('#book-export [type=submit]').disabled)
  assert.equal(modal.open, true)
  broken = false
  const size = $<HTMLSelectElement>('[name=size]')
  assert.ok(size.options.length >= 6)
  size.value = 'a5'
  $<HTMLInputElement>('[name=author]').value = 'Ada Nováková'
  submit()
  await until(() => saved.length === 1)
  assert.equal(saved[0]!.name, 'The Glass Orchard.pdf')
  assert.equal(saved[0]!.file.type, 'application/pdf')
  assert.equal(modal.open, false)
  assert.ok(fetched.every(path => /^\/(?:fonts\/book|hyphen)\//.test(path)), fetched.join())
  const {pages} = readPdf(await last())
  assert.equal(Math.round(pages[0]!.width), 420)
  assert.match(pages[0]!.text, /Ada Nováková/)

  // The choices are remembered, and an e-book asks only for the author.
  exportMenu(book, 1)
  await choose('epub')
  assert.ok(!document.querySelector('[name=size]'))
  assert.equal($<HTMLInputElement>('[name=author]').value, 'Ada Nováková')
  submit()
  await until(() => saved.length === 2)
  assert.match(saved[1]!.name, /^.*Boiler.*\.epub$/)
  const text = readZip(await last()).files.get('OEBPS/text001.xhtml')!
  assert.ok(text.includes('“ticked”') && !text.includes('Forty-one'))

  // A script offers only the two screenplay page sizes and keeps its own choice.
  exportMenu({kind:'script', title:'Late', chapters:[{title:'Act', text:'INT. HOUSE - DAY\n\nTea.'}]})
  await choose('pdf')
  assert.deepEqual(Array.from($<HTMLSelectElement>('[name=size]').options, o => o.value), ['letter', 'a4'])
  submit()
  await until(() => saved.length === 3)
  assert.match(readPdf(await last()).pages[1]!.text, /INT\. HOUSE - DAY/)

  exportMenu(book)
  await choose('pdf')
  assert.equal($<HTMLOptionElement>('[name=size] option[selected]').value, 'a5')

  // Closing the window before the file is ready cancels it.
  submit()
  modal.close()
  await new Promise(done => setTimeout(done, 300))
  assert.equal(saved.length, 3)

  exportJournal('Journal', [{date:'2026-12-01', title:'Rain', text:'Wet.'}], () => { saved.push({name:'journal.txt', file:new Blob()}) }, () => 'December 2026', () => 'Tuesday')
  $('#export-txt').click()
  assert.equal(saved.at(-1)!.name, 'journal.txt')
  exportJournal('Journal', [{date:'2026-12-01', title:'Rain', text:'Wet.'}], () => {}, () => 'December 2026', () => 'Tuesday')
  await choose('pdf')
  submit()
  await until(() => saved.length === 5)
  assert.match(readPdf(await last()).pages.at(-1)!.text, /December 2026[^]*Tuesday · Rain[^]*Wet\./)

  // PDF comes first in the journal's window too, and one click saves it.
  const month = () => exportJournal('Journal, December 2026', [{date:'2026-12-01', title:'Rain', text:'Wet.'}, {date:'2026-12-02', text:'Dry.'}],
    () => {}, () => 'December 2026', day => day.endsWith('1') ? 'Tuesday' : 'Wednesday')
  month()
  assert.deepEqual([...document.querySelectorAll('.menu-list button')].map(b => b.textContent), ['PDF (.pdf)', 'Text (.txt)', 'Typeset book (.pdf)', 'E-book (.epub)'])
  assert.equal(document.activeElement?.id, 'export-pages')
  assert.match($('.hint').textContent, /^Choose PDF to read, print or send these days\. To import them into Wordhoard again, choose Text\./)
  $('#export-pages').click()
  await until(() => saved.length === 6)
  assert.equal(saved[5]!.name, 'Journal, December 2026.pdf')
  const plain = readPdf(await last()).pages
  assert.deepEqual(plain.map(p => p.lines.map(l => l.text)), [['December 2026', 'Tuesday · Rain', 'Wet.', 'Wednesday', 'Dry.']])
  assert.deepEqual([plain[0]!.width, plain[0]!.height], [612, 792])

  // An entry is ready with one click as well, under its date.
  const entry = {date:'2026-12-26', title:'Low tide', text:'The boats *turned*.[^a]\n\n[^a]: Twice.'}
  let markdown = 0
  const open = () => exportEntry(entry, 'Saturday, December 26th, 2026', () => { markdown++ })
  open()
  assert.equal($('#modal-heading').textContent, 'Export entry')
  assert.deepEqual([...document.querySelectorAll('.menu-list button')].map(b => b.textContent), ['PDF (.pdf)', 'Word (.docx)', 'Markdown (.md)'])
  assert.equal(document.activeElement?.id, 'export-pages')
  assert.ok(!document.querySelector('#modal :is(input,select,form)'))
  assert.equal($('.hint').textContent, 'Choose PDF to read, print or send the entry, or Word to edit it in another app. To import it into Wordhoard again, choose Markdown.')
  $('#export-pages').click()
  // A second click while it works doesn't save a second file.
  $('#export-pages').click()
  await until(() => saved.length > 6)
  await new Promise(done => setTimeout(done, 100))
  assert.equal(saved.length, 7)
  assert.equal(saved[6]!.name, 'Journal 2026-12-26.pdf')
  assert.equal(modal.open, false)
  assert.deepEqual(readPdf(await last()).pages.map(p => p.lines.map(l => l.text)),
    [['Saturday, December 26th, 2026', 'Low tide', 'The boats turned.1', 'Notes', 'Twice.', '1.']])
  open()
  $('#export-docx').click()
  await until(() => saved.length === 8)
  assert.equal(saved[7]!.name, 'Journal 2026-12-26.docx')
  assert.ok(readZip(await last()).files.get('word/document.xml')!.includes('Low tide'))
  open()
  $('#export-md').click()
  assert.deepEqual([markdown, modal.open], [1, false])

  // Closing the window before the file is ready cancels it.
  open()
  $('#export-pages').click()
  modal.close()
  await new Promise(done => setTimeout(done, 300))
  assert.equal(saved.length, 8)
  exportEntry({date:'2026-12-25', text:' \n'}, 'Friday', () => {})
  assert.match(modal.textContent, /nothing written on this day yet/)
  assert.ok(!document.querySelector('#modal .menu-list'))
})
