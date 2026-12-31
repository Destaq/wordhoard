import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { blankEntry, iso, shift } from '../src/journal.ts'
import type { Project } from '../src/types.ts'
import { click, get, openApp, tick } from './app-dom.ts'

test('what Writing options leaves out is on the page or in the header', async t => {
  const today = iso(), before = shift(today, -1)
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:1, updatedAt:1,
    chapters:[{id:crypto.randomUUID(), title:'One', text:'She waited.', written:0}]}
  await openApp(t, [{...blankEntry(today), text:'Rain.', revision:1}, {...blankEntry(before), text:'Fog.', revision:1}], [book])
  const options = () => [...document.querySelectorAll('#modal .menu-list button')].map(el => el.textContent)
  const shown = () => get('#main h1').textContent

  // Another day or chapter, and Settings, from the header.
  await click('#mast [data-action=switch]')
  await click('#switch-results [data-action=open]')
  await tick(6)
  await click('[data-action=more]')
  assert.deepEqual(options(), ['Find and replace', 'Search manuscript', 'Read without editing', 'Version history', 'Export this chapter…'])
  await click('[data-action=close]')
  await click('#mast [data-go=settings]')
  assert.equal(shown(), 'Settings')
  await click('#main [data-action=formatting]')
  assert.equal(get('#modal-heading').textContent, 'How to format text')
  await click('[data-action=close]')

  // Every entry, from the name of the month.
  await click('[data-go=today]')
  await tick(6)
  await click('.month-title')
  await click('#modal [data-action=journal]')
  await tick(6)
  assert.equal(shown(), 'Library')

  // The day's stats, from the word count. Without that, the menu has them.
  const stats = async (from: string) => {
    await click(from)
    await tick(6)
    assert.equal(shown(), 'Stats')
  }
  await click('[data-go=today]')
  await tick(6)
  await stats('#wordcount')
  await click('[data-go=settings]')
  get('[data-opt=count]').click()
  await click('[data-go=today]')
  await tick(6)
  assert.ok(get('#wordcount').hidden)
  await click('[data-action=more]')
  assert.equal(options().at(-1), 'Stats for this day')
  await stats('#modal [data-action=daily]')
})
