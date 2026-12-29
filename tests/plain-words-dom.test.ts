// The rows and windows of Writing options that say what they do: changing the
// quotes, and exporting the open entry.
import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { load, readPdf } from './pdf-text.ts'
import { blankEntry, fullDate, iso, shift } from '../src/journal.ts'
import { useQuotes } from '../src/quotes.ts'
import { parseFile } from '../src/transfer.ts'
import type { Project } from '../src/types.ts'
import { click, editor, get, openApp, tick } from './app-dom.ts'

const straight = `"It's fine," she said. 'Go.' 6'2"`, curly = '“It’s fine,” she said. ‘Go.’ 6\'2"'

test('Writing options names what its quotes and export rows do', async t => {
  const today = iso(), before = shift(today, -1)
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:1, updatedAt:1,
    chapters:[{id:crypto.randomUUID(), title:'One', text:'"Stay," he said.', written:0}, {id:crypto.randomUUID(), title:'Two', text:'„Nein“', written:0}]}
  const {days} = await openApp(t, [{...blankEntry(today), text:straight, revision:1}, {...blankEntry(before), title:'Low tide', text:'Rain on the *boats*.', revision:1}], [book])
  t.after(() => useQuotes(undefined))
  // Every row of the menu, with what the app calls it.
  const row = (action: string) => { const el = get(`#modal .menu-list [data-action=${action}]`); return [el.textContent, el.querySelector('use')?.getAttribute('href')] }
  const words = () => get('#modal .modal-body').textContent.replace(/\s+/g, ' ')

  await click('[data-action=more]')
  assert.deepEqual(row('quotes'), ['Change straight quotes to curly…', '/icons.svg#quote'])
  assert.deepEqual(row('export-one'), ['Export this entry…', '/icons.svg#download'])
  assert.doesNotMatch(get('#modal').textContent, /Markdown|consistent/)
  await click('[data-action=quotes]')
  assert.equal(get('#modal-heading').textContent, 'Change straight quotes to curly')
  assert.match(words(), /^ ?Straight quotes and apostrophes will become curly\."It's late" → “It’s late” 5 quotes and apostrophes will change\. You can undo this\./)
  assert.equal(document.querySelectorAll('#changes-list li').length, 5)
  await click('#changes-apply')
  await tick(6)
  assert.equal(editor().value, curly)
  assert.equal(get<HTMLDialogElement>('#modal').open, false)
  editor().undo()
  assert.equal(editor().value, straight)
  editor().redo()
  assert.equal(editor().value, curly)
  // With nothing left to do, the window says so and has no example.
  await click('[data-action=more]')
  await click('[data-action=quotes]')
  assert.equal(words().trim(), 'There are no straight quotes or apostrophes to change in this entry.')
  await click('[data-action=close]')

  // Someone who types straight quotes gets the other direction.
  useQuotes({on:false})
  await click('[data-action=more]')
  assert.deepEqual(row('quotes'), ['Change curly quotes to straight…', '/icons.svg#quote'])
  await click('[data-action=quotes]')
  assert.equal(get('#modal-heading').textContent, 'Change curly quotes to straight')
  assert.match(words(), /^ ?Curly quotes and apostrophes will become straight\.“It’s late” → "It's late" 5 quotes/)
  await click('[data-action=close]')
  editor().undo()
  await click('[data-action=more]')
  await click('[data-action=quotes]')
  assert.equal(words().trim(), 'There are no curly quotes or apostrophes to change in this entry.')
  await click('[data-action=close]')
  useQuotes({on:true})

  // Export entry saves a PDF of the day on the page, whatever day that is.
  const saved: {name: string, file: Blob}[] = [], create = URL.createObjectURL, press = window.HTMLAnchorElement.prototype.click, reply = globalThis.fetch
  let file = new Blob()
  t.after(() => { URL.createObjectURL = create; window.HTMLAnchorElement.prototype.click = press; globalThis.fetch = reply })
  URL.createObjectURL = value => { file = value as Blob; return 'blob:file' }
  window.HTMLAnchorElement.prototype.click = function(this: HTMLAnchorElement) { saved.push({name:this.download, file}) }
  globalThis.fetch = async (url, init) => /^\/(?:fonts|hyphen)\//.test(String(url)) ? new Response(await load(String(url).slice(1))) : reply(url, init)
  const until = async (ready: () => boolean) => { for (let i = 0; i < 5000 && !ready(); i++) await tick(1); assert.ok(ready()) }
  const pdf = async () => {
    const count = saved.length
    await click('#export-pages')
    await until(() => saved.length > count)
    return readPdf(new Uint8Array(await saved.at(-1)!.file.arrayBuffer())).pages.map(p => p.lines.map(l => l.text))
  }
  await click('.month-title')
  await click(`.month-list [data-day="${before}"]`)
  await tick(6)
  await click('[data-action=more]')
  assert.ok(!document.querySelector('#modal [data-action=quotes]'))
  // Another window has saved a longer version. That one is exported.
  days.set(before, {...days.get(before)!, text:'Rain on the *boats* all day.', revision:2})
  await click('[data-action=export-one]')
  await tick()
  assert.equal(get('#modal-heading').textContent, 'Export entry')
  assert.equal(document.activeElement?.id, 'export-pages')
  assert.deepEqual(await pdf(), [[fullDate(before), 'Low tide', 'Rain on the boats all day.']])
  assert.equal(saved[0]!.name, 'Journal ' + before + '.pdf')
  assert.equal(get<HTMLDialogElement>('#modal').open, false)
  await click('[data-action=more]')
  await click('[data-action=export-one]')
  await tick()
  await click('#export-md')
  assert.deepEqual([saved[1]!.name, await saved[1]!.file.text()], [before + '.md', '# Low tide\n\nRain on the *boats* all day.'])
  // Its title comes back as the title.
  const [day] = parseFile(saved[1]!.name, await saved[1]!.file.text())
  assert.deepEqual([day!.date, day!.title, day!.text], [before, 'Low tide', 'Rain on the *boats* all day.'])

  // While a change can't be saved, nothing opens an export.
  const working = globalThis.fetch
  await click('[data-action=more]')
  const button = get('[data-action=export-one]').cloneNode(true) as HTMLElement
  await click('[data-action=close]')
  document.body.append(button)
  await click('[data-go=today]')
  await tick(6)
  await click('[data-action=name-day]')
  get<HTMLInputElement>('#title').value = 'High tide'
  globalThis.fetch = async (url, init) => { if (init?.method === 'PUT') throw TypeError('Offline'); return working(url, init) }
  get('#modal form').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
  await tick(6)
  assert.ok(get('#modal [data-action=retry]'))
  button.click()
  await tick(6)
  assert.ok(!document.querySelector('#export-pages'))
  assert.equal(saved.length, 2)
  button.remove()
})
