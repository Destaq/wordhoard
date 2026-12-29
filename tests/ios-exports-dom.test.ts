// Exports and the search of a whole manuscript, as the iPhone app shows them.
import {installHost, native} from './ios-host.ts'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {isRecord, type Project} from '../src/types.ts'
import {load} from './pdf-text.ts'

for (const name of ['FormData', 'localStorage', 'CustomEvent'] as const) Object.defineProperty(globalThis, name, {value:window[name], configurable:true})
document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><p id="toast"></p><p id="status"></p>'
installHost()
const {$, modal, read} = await import('../src/ui.ts'), {exportEntry, exportMenu} = await import('../src/submission.ts')

test('an export is remembered only once the file has gone somewhere', async t => {
  const saved: string[] = [], create = URL.createObjectURL, click = window.HTMLAnchorElement.prototype.click
  t.after(() => { URL.createObjectURL = create; window.HTMLAnchorElement.prototype.click = click; localStorage.clear(); modal.close() })
  URL.createObjectURL = () => 'blob:file'
  window.HTMLAnchorElement.prototype.click = function(this: HTMLAnchorElement) { saved.push(this.download) }
  const until = async (ready: () => unknown) => { for (let i = 0; i < 400 && !ready(); i++) await new Promise(done => setTimeout(done, 5)); assert.ok(ready()) }
  const book = {id:'0b7a2f1e-0a52-4c0f-9a0e-2f6f0c5f7d11', kind:'book' as const, title:'Low water', chapters:[{title:'One', text:'Fog.'}]}
  for (const [done, author] of [['no', undefined], ['yes', 'M. Vane']] as const) {
    exportMenu(book)
    $('#export-epub').click()
    await until(() => document.querySelector('#book-export'))
    assert.ok(!document.querySelector('#book-export [autofocus]'))
    $<HTMLInputElement>('[name=author]').value = 'M. Vane'
    const count = saved.length
    $('#book-export').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    await until(() => saved.length > count)
    assert.equal(read('book-export'), undefined)
    native({kind:'shared', done})
    const kept = read('book-export')
    assert.equal(isRecord(kept) ? kept.author : undefined, author)
  }
  assert.deepEqual(saved, ['Low water.epub', 'Low water.epub'])

  // A day goes straight to the share sheet, with nothing to fill in.
  const fetched = globalThis.fetch
  t.after(() => { globalThis.fetch = fetched })
  globalThis.fetch = (async (path: string) => new Response(await load(path.slice(1)))) as typeof fetch
  exportEntry({date:'2026-12-26', text:'Fog.'}, 'Saturday', () => {})
  assert.ok(!document.querySelector('#modal :is(input,select,form)'))
  $('#export-pages').click()
  await until(() => saved.length === 3)
  assert.equal(saved[2], 'Journal 2026-12-26.pdf')
})

// The share sheet offers Save Image for it. Without this text, iOS stops an app that adds to Photos.
test('iOS can say why the picture of a profile goes to Photos', async () => {
  const info = await readFile(new URL('../ios/Info.plist', import.meta.url), 'utf8')
  assert.match(info, /<key>NSPhotoLibraryAddUsageDescription<\/key>\s*<string>Wordhoard [^<]*Photos[^<]*\.<\/string>/)
  // It only ever adds, and never looks at what is there.
  assert.doesNotMatch(info, /NSPhotoLibraryUsageDescription/)
})

test('advice about other apps names the menus on this device', async () => {
  const {readDraft} = await import('../src/import-file.ts')
  await assert.rejects(readDraft(new File(['{}'], 'Novel.gdoc')), /only a link.*In Google Docs, choose Share & export → Send a copy → Word\.$/)
  await assert.rejects(readDraft(new File(['x'], 'Novel.pages')), /In Pages, choose Export → Word\.$/)
})

test('a tap beside a dialog keeps what was typed in it', async () => {
  const {submissionDetails} = await import('../src/submission.ts')
  const beside = () => modal.dispatchEvent(new window.MouseEvent('click', {clientX:-5, clientY:-5, bubbles:true}))
  submissionDetails()
  beside()
  assert.equal(modal.open, false)
  submissionDetails()
  $<HTMLInputElement>('[name=legalName]').value = 'Mara Vane'
  beside()
  assert.equal(modal.open, true)
  assert.equal($<HTMLInputElement>('[name=legalName]').value, 'Mara Vane')
  modal.close()
})

test('nothing corrects a search or a replacement', async () => {
  const {openSearch} = await import('../src/search-all.ts')
  const story: Project = {id:'story', kind:'story', title:'Low water', revision:1, updatedAt:1, archived:false, chapters:[{id:'a', title:'', text:'Fog on the quay.'}]}
  openSearch({entries:new Map(), project:() => story, open() {}, replace() {}})
  for (const field of ['#all-query', '#all-with'])
    assert.deepEqual([$(field).getAttribute('autocorrect'), $(field).getAttribute('autocapitalize')], ['off', 'none'])
  modal.close()
})
