import assert from 'node:assert/strict'
import test from 'node:test'
import {gzipSync} from 'node:zlib'
import './dom.mjs'
import {readFile} from 'node:fs/promises'
import {blankEntry, iso, shift} from '../src/journal.ts'
import type {Project} from '../src/types.ts'
import {click, get, openApp, tick} from './app-dom.ts'

test('help, acknowledgments and import on a Mac', async t => {
  const today = iso(), old = shift(today, -20)
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'Salt & Tar', archived:false, revision:3, updatedAt:1,
    chapters:[{id:crypto.randomUUID(), title:'One', text:'Alpha.', written:0}]}
  const page = {...blankEntry(old), title:'Fog', text:'An older page.', revision:1}
  await openApp(t, [page], [book])

  await t.test('no backup notice outside the iPhone and iPad app', () => assert.equal(!!document.querySelector('#backup-notice'), false))
  await t.test('the help links open on the web, or say where the page is', async () => {
    await click('[data-go=settings]')
    const links = [...document.querySelectorAll<HTMLAnchorElement>('#main a')]
    assert.equal(!!document.querySelector('#version'), false) // The Mac app has its About window.
    assert.deepEqual(links.map(a => a.getAttribute('href')), ['guide', 'support', 'privacy'].map(name => 'https://wordhoard.simonilincev.com/' + name))
    const online = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    t.after(() => { if (online) Object.defineProperty(navigator, 'onLine', online); else Reflect.deleteProperty(navigator, 'onLine') })
    for (const connected of [true, false]) {
      Object.defineProperty(navigator, 'onLine', {value:connected, configurable:true})
      // Call the handler alone, since Happy DOM would try to open the page.
      let stopped = false
      links[2]?.onclick?.call(links[2], {preventDefault() { stopped = true }} as PointerEvent)
      assert.equal(stopped, !connected)
      assert.equal(get('#toast').textContent, connected ? '' : 'You’re offline. This page is at wordhoard.simonilincev.com/privacy.')
    }
  })
  await t.test('a license opens inside the app, and can be tried again', async () => {
    await click('[data-action=acknowledgments]')
    assert.match(get('#modal').textContent ?? '', /OpenAI’s image model.*ElevenLabs/s)
    const box = get<HTMLDetailsElement>('.license[data-file*=lora]'), request = globalThis.fetch, asked: string[] = []
    // Read before it's asked for, or a busy disk answers after the check.
    const license = await readFile(new URL('../public/' + box.dataset.file, import.meta.url))
    const open = async () => { box.open = true; box.dispatchEvent(new Event('toggle')); await tick() }
    globalThis.fetch = async () => { throw Error('gone') }
    await open()
    assert.match(box.textContent ?? '', /Couldn’t open this license/)
    globalThis.fetch = async url => {
      asked.push(String(url))
      return new Response(license)
    }
    await open()
    await open()
    globalThis.fetch = request
    assert.deepEqual(asked, ['/fonts/lora-LICENSE.txt'])
    assert.match(box.textContent ?? '', /Wordhoard uses a changed version of Lora.*SIL OPEN FONT LICENSE Version 1\.1/s)
    await click('[data-action=close]')
  })

  const preview = async (entries: unknown[], projects: unknown[]) => {
    await click('[data-action=import]')
    const file = get<HTMLInputElement>('#file')
    Object.defineProperty(file, 'files', {value:[new File([JSON.stringify({entries, projects})], 'backup.json')], configurable:true})
    file.dispatchEvent(new Event('change', {bubbles:true}))
    await tick(6)
    const result = get('#import-result'), rows = [...result.querySelectorAll('li')].map(li => li.textContent), list = result.querySelector('details')
    const said = result.querySelector('p + p')?.textContent
    await click('[data-action=close]')
    return {said, rows, open:list?.open}
  }
  const day = (date: string) => ({...blankEntry(date), text:'New.', revision:1})
  await t.test('the preview names what is skipped', async () => {
    const {said, rows, open} = await preview([page, day(shift(today, -5))], [{...book, chapters:[{...book.chapters[0], text:'Beta.'}]}])
    assert.equal(said, '1 manuscript and 1 journal day are already on this Mac, so they’ll be skipped. The versions here stay as they are.')
    assert.equal(rows[0], 'Salt & Tar different title or text in this file')
    assert.match(rows[1] ?? '', /^\w+, .*\d{4} · Fog$/)
    assert.equal(open, true)
  })
  await t.test('an automatic backup can be chosen as it is, and a damaged one says so', async () => {
    const packed = gzipSync(JSON.stringify({snapshotSequence:3, version:2, entries:[day(shift(today, -7))], projects:[]}))
    const choose = async (bytes: Uint8Array<ArrayBuffer>) => {
      await click('[data-action=import]')
      const file = get<HTMLInputElement>('#file'), result = get('#import-result')
      assert.ok(file.accept.split(',').includes('.gz'))
      Object.defineProperty(file, 'files', {value:[new File([bytes], '2026-12-20.json.gz')], configurable:true})
      file.dispatchEvent(new Event('change', {bubbles:true}))
      for (let i = 0; i < 100 && result.textContent === 'Checking file…'; i++) await tick(1)
      const said = result.textContent
      await click('[data-action=close]')
      return said
    }
    assert.match(await choose(packed) ?? '', /^1 journal day .*Restore backup$/)
    assert.equal(await choose(packed.slice(0, -20)), '“2026-12-20.json.gz” is damaged or incomplete. Choose another backup.')
  })
  await t.test('nothing is said when nothing is skipped', async () => {
    assert.deepEqual(await preview([day(shift(today, -6))], []), {said:undefined, rows:[], open:undefined})
  })
})
