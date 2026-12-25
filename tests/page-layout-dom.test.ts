import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { load, readPdf } from './pdf-text.ts'
import { prose } from './pdf-samples.ts'
import type { Manuscript } from '../src/docx.ts'

for (const name of ['FormData', 'localStorage'] as const) Object.defineProperty(globalThis, name, {value:window[name], configurable:true})
Object.defineProperty(globalThis, 'navigator', {value:{language:'en-US'}, configurable:true})
document.body.innerHTML = '<dialog id="modal"></dialog><p id="toast"></p><p id="status"></p>'
const {$, modal, read, remember} = await import('../src/ui.ts'), {exportJournal, exportMenu} = await import('../src/submission.ts')

const book: Manuscript = {kind:'book', title:'The Glass Orchard', chapters:[{title:'Panes', text:prose(9)}, {title:'Boiler', text:prose(3)}]}
const field = (name: string) => $<HTMLInputElement>(`#book-export [name=${name}]`)
const until = async (ready: () => unknown) => { for (let i = 0; i < 400 && !ready(); i++) await new Promise(done => setTimeout(done, 5)); assert.ok(ready()) }
const pick = (name: string, value: string | boolean) => {
  const input = field(name)
  if (typeof value === 'boolean') input.checked = value
  else input.value = value
  input.dispatchEvent(new window.Event('input', {bubbles:true}) as never)
  input.dispatchEvent(new window.Event('change', {bubbles:true}) as never)
}
const choose = async (format: 'pdf' | 'epub') => { $('#export-' + format).click(); await until(() => document.querySelector('#book-export')) }
const open = async (kept?: unknown, project = book) => {
  modal.close()
  localStorage.clear()
  if (kept !== undefined) remember('book-export', kept)
  exportMenu(project)
  await choose('pdf')
  // Happy DOM reads the wrong option from a new list.
  field('size').value = $<HTMLOptionElement>('[name=size] option[selected]').value
}
const panel = () => $<HTMLDetailsElement>('.page-layout'), reset = () => $('.page-layout .text-btn')
const values = () => ['top', 'bottom', 'inside', 'outside'].map(name => field(name).value)
const labels = () => Array.from(document.querySelectorAll('.sides label span'), e => e.textContent)
const said = (name: string) => $('#margin-' + name).textContent
const submit = () => $('#book-export').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}) as never)
const kept = () => (read('book-export') as {layout?: unknown}).layout

// Each test file runs on its own, so these stay in place.
const saved: Blob[] = []
let blob = new Blob()
URL.createObjectURL = value => { blob = value as Blob; return 'blob:file' }
window.HTMLAnchorElement.prototype.click = () => { saved.push(blob) }
globalThis.fetch = (async (path: string) => new Response(await load(path.slice(1)))) as typeof fetch
const save = async () => {
  const before = saved.length
  submit()
  await until(() => saved.length > before)
  return readPdf(new Uint8Array(await saved.at(-1)!.arrayBuffer()))
}

test('the page layout starts closed and follows the page size', async () => {
  await open()
  assert.equal(panel().open, false)
  assert.equal(reset().hidden, true)
  assert.equal($('.sides').hidden, true)
  assert.equal($('.page-sketch').getAttribute('aria-hidden'), 'true')
  assert.equal(field('facing').checked, true)
  assert.match($('#page-sides').textContent, /spine/)
  pick('size', 'letter')
  assert.equal(field('facing').checked, false)
  assert.equal(field('chapters').parentElement!.hidden, true)
  assert.equal($('#page-sides').textContent, 'Every page has the same margins.')
  assert.equal(reset().hidden, true)
  // A choice someone made stays when the size changes.
  pick('facing', true)
  assert.equal(reset().hidden, false)
  pick('size', 'a4')
  assert.equal(field('facing').checked, true)
  await save()
  assert.deepEqual(kept(), {facing:true})
  // Going back to the default leaves nothing to remember.
  await open({size:'letter', layout:{facing:true}})
  assert.equal(panel().open, true)
  pick('facing', false)
  assert.equal(reset().hidden, true)
  await save()
  assert.deepEqual(kept(), {})
})

test('custom margins start from the preset before them, in the page’s own units', async () => {
  await open()
  const sketch = $('.page-sketch').innerHTML
  pick('margins', 'custom')
  assert.equal($('.sides').hidden, false)
  assert.deepEqual(values(), ['0.89', '1.08', '0.8', '0.68'])
  assert.deepEqual(labels(), ['Top', 'Bottom', 'Inside', 'Outside'])
  assert.match($('#margin-unit').textContent, /^In inches/)
  pick('facing', false)
  assert.deepEqual(labels(), ['Top', 'Bottom', 'Left', 'Right'])
  pick('facing', true)
  pick('margins', 'narrow')
  assert.notEqual($('.page-sketch').innerHTML, sketch)
  pick('margins', 'custom')
  const narrow = values()
  assert.ok(narrow.every((value, i) => Number(value) < [.89, 1.08, .8, .68][i]!), narrow.join())
  // The numbers change with the unit. The margins stay.
  pick('inside', '1')
  pick('size', 'a5')
  assert.match($('#margin-unit').textContent, /^In millimeters/)
  assert.equal(field('inside').value, '25.4')
  pick('size', 'paperback')
  assert.equal(field('inside').value, '1')
  // A decimal comma works too.
  pick('outside', '0,5')
  const {pages} = await save(), {margins} = kept() as {margins: {inside: number, outside: number}}
  assert.deepEqual([margins.inside, margins.outside], [72, 36])
  const left = Math.min(...pages[4]!.lines.filter(l => l.text.length > 40).map(l => l.x))
  assert.ok(Math.abs(left - 72) < 6, String(left))
})

test('margins someone typed come back after a look at a preset', async () => {
  await open()
  pick('margins', 'custom')
  pick('inside', '1.1')
  pick('margins', 'wide')
  pick('margins', 'custom')
  assert.deepEqual(values(), ['0.89', '1.08', '1.1', '0.68'])
  reset().click()
  pick('margins', 'custom')
  assert.equal(field('inside').value, '0.8')
  // The same goes for margins from an earlier export.
  await open({size:'paperback', layout:{margins:{top:72, bottom:72, inside:90, outside:54}}})
  pick('margins', 'narrow')
  pick('margins', 'custom')
  assert.deepEqual(values(), ['1', '1', '1.25', '0.75'])
})

test('a choice survives an export in a size where it makes no difference', async () => {
  await open({size:'trade', layout:{facing:false}})
  pick('size', 'letter')
  assert.equal(reset().hidden, true)
  await save()
  await open(read('book-export'))
  assert.equal(panel().open, false)
  pick('size', 'trade')
  assert.equal(field('facing').checked, false)
  assert.equal(reset().hidden, false)
  await open({size:'trade', layout:{chapters:true}})
  pick('size', 'letter')
  await save()
  await open(read('book-export'))
  pick('size', 'trade')
  assert.equal(field('chapters').checked, true)
})

test('margins that can’t work are explained beside the field and never saved', async () => {
  await open()
  pick('margins', 'custom')
  // Nothing is said in the middle of typing a number.
  field('inside').value = '9'
  field('inside').dispatchEvent(new window.Event('input', {bubbles:true}) as never)
  assert.equal(said('inside'), '')
  pick('inside', '9')
  assert.equal(said('inside'), 'Use 2.32 in or less.')
  assert.equal(field('inside').getAttribute('aria-invalid'), 'true')
  assert.equal(field('inside').getAttribute('aria-describedby'), 'margin-inside')
  pick('top', '0.1')
  assert.equal(said('top'), 'Use 0.5 in or more.')
  pick('bottom', 'wide')
  assert.equal(said('bottom'), 'Enter a number.')
  panel().open = false
  const count = saved.length
  submit()
  await new Promise(done => setTimeout(done, 50))
  assert.equal(saved.length, count)
  assert.equal(read('book-export'), undefined)
  assert.equal(panel().open, true)
  assert.ok(document.activeElement === field('top'))
  for (const [name, value] of [['top', '0.5'], ['bottom', '0.5'], ['inside', '2.32']] as const) {
    field(name).value = value
    field(name).dispatchEvent(new window.Event('input', {bubbles:true}) as never)
    assert.equal(said(name), '', 'a message goes as soon as the number works')
    assert.equal(field(name).hasAttribute('aria-invalid'), false)
  }
  // A smaller page can make a margin too wide.
  pick('size', 'letter')
  pick('inside', '4')
  assert.equal(said('inside'), '')
  pick('size', 'pocket')
  assert.match(said('inside'), /^Use [\d.]+ mm or less\.$/)
  reset().click()
  assert.equal(said('inside'), '')
  assert.ok((await save()).pages.length > 4)
})

test('one button goes back to the defaults', async () => {
  await open({size:'a5', layout:{margins:{top:80, bottom:80, inside:80, outside:50}, facing:false, spacing:2}})
  assert.equal(panel().open, true)
  assert.deepEqual([field('margins').value, field('spacing').value, field('facing').checked], ['custom', '2', false])
  assert.equal(field('inside').value, '28.2')
  reset().click()
  assert.ok(document.activeElement === field('margins'))
  assert.deepEqual([field('margins').value, field('spacing').value, field('facing').checked, field('chapters').checked], ['', '', true, false])
  assert.equal(reset().hidden, true)
  assert.equal(field('size').value, 'a5', 'the page size isn’t part of it')
  await save()
  assert.deepEqual(kept(), {})
})

test('damaged choices never break the window', async () => {
  for (const layout of [7, 'x', [], null, {margins:{top:'a'}, spacing:'<b>', facing:0}, {margins:{top:1e9, bottom:-1, inside:null, outside:4}}]) {
    await open({size:'a5', layout})
    assert.equal(panel().open, false, JSON.stringify(layout))
    assert.equal(field('margins').value, '')
    assert.equal(field('spacing').value, '')
    pick('margins', 'custom')
    assert.deepEqual(values().map(Number).filter(n => n > 5 && n < 60).length, 4)
  }
  await open('nonsense')
  assert.ok((await save()).pages.length > 4)
})

test('stories, scripts, e-books and the journal show only what applies', async () => {
  await open({size:'a5', layout:{chapters:true}}, {kind:'story', title:'Slow Sheep', chapters:[{title:'', text:'One.'}]})
  assert.equal(document.querySelector('[name=chapters]'), null)
  assert.equal(panel().open, false)
  await save()
  assert.deepEqual(kept(), {chapters:true}, 'a choice for books is kept')
  // The others leave it alone as well.
  exportMenu(book)
  await choose('epub')
  assert.equal(document.querySelector('.page-layout'), null)
  submit()
  await until(() => !modal.open)
  assert.deepEqual(kept(), {chapters:true})
  exportMenu({kind:'script', title:'Late', chapters:[{title:'Act', text:'INT. HOUSE - DAY\n\nTea.'}]})
  await choose('pdf')
  assert.equal(document.querySelector('.page-layout'), null)
  await save()
  assert.deepEqual(kept(), {chapters:true})
  exportJournal('Journal', [{date:'2026-12-01', title:'Rain', text:'Wet.'}], () => {}, () => 'December 2026', () => 'Tuesday')
  await choose('pdf')
  assert.equal(field('chapters').checked, true)
  assert.equal(panel().open, true)
  // The text decides which side page 1 is on, as it does in the PDF.
  await open(undefined, {kind:'book', title:'Pardes', chapters:[{title:'', text:'חורף'}]})
  assert.match($('#page-sides').textContent, /left-hand page/)
  await open(undefined, {kind:'book', title:'פרדס', chapters:[{title:'', text:'Winter.'}]})
  assert.match($('#page-sides').textContent, /right-hand page/)
})
