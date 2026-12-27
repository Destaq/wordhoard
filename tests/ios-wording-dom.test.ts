import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {blankEntry, iso} from '../src/journal.ts'
import type {Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

test('no page of the iPhone app mentions a Mac, Touch ID or another tab', async t => {
  const messages: Record<string, unknown>[] = []
  const prefs = {reminder:true, minutes:1140, nudge:false, denied:true, lock:true, lockName:'Face ID', delay:5, dictation:true}
  let broken = false
  Object.assign(window, {
    wordhoardHost: {platform:'ios', idiom:'phone', version:'1.2', can:{sync:false, dictation:false, print:false, sounds:false, settings:true}},
    webkit: {messageHandlers: {wordhoard: {async postMessage(message: Record<string, unknown>) {
      messages.push(message)
      if (broken) throw 'closed'
      return {...prefs}
    }}}},
  })
  // The warm-up shows a random prompt, and a few of them say “quit” or “windows”.
  const random = Math.random
  Math.random = () => 0
  t.after(() => { Math.random = random })
  const today = iso()
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:1, updatedAt:1,
    chapters:[{id:crypto.randomUUID(), title:'One', text:'Opening words.', written:0}]}
  const {days} = await openApp(t, [{...blankEntry(today), text:'Rain.', revision:1}], [book])
  function clean(place: string) {
    const attributes = [...document.querySelectorAll('*')].flatMap(el => [el.getAttribute('title'), el.getAttribute('aria-label')])
    const text = [document.body.textContent, ...attributes].join('\n')
    assert.doesNotMatch(text, /\bMacs?\b|macOS|Touch ID|System Settings|\bbrowser\b|\btab\b|\bquit\b|F11|Windows|Linux|⌘|\bCtrl\b|Keyboard shortcuts|\bdownload|\d px\b/i, place)
  }

  clean('Today')
  assert.ok(!document.querySelector('[data-action="tool-sounds"]'))
  assert.ok(!document.querySelector('#dictate'))
  assert.equal(get('[data-action=focus]').title, 'Focus mode')
  assert.deepEqual(messages.map(m => m.action).sort(), ['drafts', 'progress', 'settings'])

  await click('[data-action=save]')
  assert.equal(get('#toast').textContent, 'Saved on this iPhone.')
  await click('[data-action=tool-warmup]')
  assert.match(get('#tool-prompt-help').textContent ?? '', /stays on this iPhone\./)
  clean('Warm-up')
  await click('[data-action=close]')
  await click('[data-action=tool-timer]')
  clean('Sprint')
  await click('[data-action=close]')
  await click('[data-action=more]')
  assert.ok(get('[data-action=formatting]'))
  clean('Options')
  await click('[data-action=export-one]')
  await tick()
  assert.match(get('#modal').textContent ?? '', /Export entry.*PDF.*Word.*Markdown/s)
  clean('Export entry')
  await click('[data-action=close]')
  await click('[data-action=more]')
  await click('[data-action=formatting]')
  assert.match(get('#modal').textContent ?? '', /Bold.*==revise==.*New scene.*Table.*Tap a checkbox/s)
  assert.ok(!document.querySelector('#modal kbd'))
  assert.match(get('#modal').textContent ?? '', /How to format text/)
  clean('How to format text')
  await click('[data-action=close]')
  document.body.dispatchEvent(new KeyboardEvent('keydown', {key:'?', bubbles:true, cancelable:true}))
  assert.match(get('#modal').textContent ?? '', /How to format text/)
  clean('Formatting from the keyboard')
  await click('[data-action=close]')
  await click('[data-action=more]')
  await click('[data-action=preview]')
  assert.ok(!document.querySelector('[data-action=print]'))
  assert.ok(get('[data-action=html]').onclick)
  clean('Read without editing')
  await click('[data-action=close]')

  // iOS must not capitalize or correct a search, or what Replace all writes.
  const asTyped = (selector: string) => {
    assert.equal(get(selector).getAttribute('autocorrect'), 'off', selector)
    assert.equal(get(selector).getAttribute('autocapitalize'), 'none', selector)
  }
  await click('[data-action=more]')
  await click('[data-action=find]')
  asTyped('#find-query')
  asTyped('#find-with')
  // One row above the keyboard, until the writer asks for the rest.
  const more = get('#find-toggle')
  assert.equal(more.getAttribute('aria-expanded'), 'false')
  assert.ok(get('.find-options').hidden && get('#find-replace').hidden)
  more.click()
  assert.ok(!get('.find-options').hidden && !get('#find-replace').hidden)
  clean('Find')
  await click('#find-all')
  asTyped('#all-query')
  assert.match(get('#modal').textContent ?? '', /Search journal/)
  clean('Search journal')
  await click('[data-action=close]')
  await click('[data-action=switch]')
  asTyped('#switch-query')
  await click('[data-action=close]')

  for (const place of ['library', 'stats', 'badges', 'settings']) {
    await click(`[data-go=${place}]`)
    await tick(4)
    if (place === 'library') asTyped('#find')
    clean(place)
  }
  const settings = get('#main').textContent ?? ''
  assert.match(settings, /On this iPhone/)
  assert.match(settings, /Wordhoard saves your writing on this iPhone\./)
  assert.match(settings, /Lock Wordhoard with Face ID/)
  assert.match(settings, /unlock with your passcode/)
  assert.match(settings, /Allow notifications in Settings → Notifications → Wordhoard\./)
  assert.match(settings, /No backup exported yet\. If you lose this iPhone, you could lose your writing too\. Export a backup each week\./)
  assert.match(settings, /Autocorrect and suggestions/)
  assert.match(settings, /Help.*Acknowledgments\s*Version 1\.2\s*$/s)
  assert.doesNotMatch(settings, /Keyboard shortcuts|dictation \(|Start or stop dictation/)
  await click('[data-action=import]')
  clean('Import')
  const file = get<HTMLInputElement>('#modal input[type=file]')
  const backup = {version:2, entries:[{...blankEntry('2025-03-01'), text:'Fog.', revision:1}, days.get(today)], projects:[], revisions:[], projectRevisions:[]}
  Object.defineProperty(file, 'files', {value:[new File([JSON.stringify(backup)], 'backup.json')], configurable:true})
  file.dispatchEvent(new Event('change', {bubbles:true}))
  await tick(6)
  assert.match(get('#modal').textContent ?? '', /2 journal days \(.*March.*2025 – .*\) and 0 projects\.1 journal day is already on this iPhone, so it’ll be skipped\. The version here stays as it is\./)
  clean('Import summary')
  await click('[data-action=close]')
  broken = true
  get<HTMLInputElement>('#lock').click()
  await tick()
  assert.equal(get('#toast').textContent, 'Couldn’t save your settings.')

  // Only a dialog about naming something opens the keyboard.
  await click('[data-action=submission-details]')
  assert.ok(!document.querySelector('#modal [autofocus]'))
  await click('[data-action=close]')
  await click('[data-go=library]')
  await click('[data-action=new]')
  assert.ok(!document.querySelector('#modal [autofocus]'))
  clean('New project')
  await click('[data-action=close]')
  await click(`[data-action=open][data-id="${book.id}"]`)
  assert.equal(get('[data-action=outline]').title, 'Outline')
  clean('Manuscript')
  await click('[data-action=project-menu]')
  await click('[data-action=book-export]')
  clean('Export')
  await click('#export-pdf')
  await tick(40)
  assert.ok(get('#book-export'))
  assert.ok(!document.querySelector('#modal [autofocus]'))
  clean('Save as PDF')
  await click('[data-action=close]')

  // A conflict and a failed save have their own screens.
  await click('[data-go=today]')
  const saved = days.get(today)
  assert.ok(saved)
  const request = globalThis.fetch
  for (const [status, reply] of [[500, {error:'The disk is full.'}], [409, {entry:{...saved, revision:9, text:'Another draft.'}}]] as const) {
    globalThis.fetch = async (url, init) => init?.method === 'PUT' && String(url).includes('/entries/') ?
      Response.json(reply, {status}) : request(url, init)
    editor().focus()
    editor().insertText('More. ')
    await click('[data-action=save]')
    // After a failed save this only shows what went wrong.
    if (status === 409) await click('#change-status .btn.primary')
    await tick(4)
    assert.ok(get('#modal .recovery'))
    clean('Save failed with ' + status)
    assert.match(get('#change-status').textContent ?? '', status === 409 ? /version was saved on this iPhone/ : /changes to this iPhone.*Keep Wordhoard open/s)
    await click('[data-action=close]')
  }
  globalThis.fetch = request
})
