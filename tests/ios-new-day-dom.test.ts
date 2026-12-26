import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost} from './ios-host.ts'
import {blankEntry, iso, shift} from '../src/journal.ts'
import type {Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

test('the first opening of a writing day shows Today', async t => {
  installHost('pad')
  const today = iso()
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:1, updatedAt:1,
    chapters:[{id:crypto.randomUUID(), title:'One', text:'Alpha.', written:0}]}
  window.localStorage.setItem('ink:opened', JSON.stringify(shift(today, -1)))
  window.localStorage.setItem('ink:last-page', JSON.stringify({where:'project', id:book.id}))
  await openApp(t, [{...blankEntry(today), text:'Rain.', revision:1}], [book])
  assert.equal(editor().value, 'Rain.')
  // An iPad has room for the row of days.
  assert.ok(get('.days').children.length)

  // Coming back later the same day leaves the writer where they were.
  const back = async () => {
    document.dispatchEvent(new window.Event('visibilitychange'))
    await tick(4)
  }
  await click('[data-go=library]')
  await back()
  assert.equal(!!document.querySelector('#editor'), false)
  assert.equal(JSON.parse(window.localStorage.getItem('ink:last-page') ?? '').where, 'library')
  // The next day it opens Today again.
  window.localStorage.setItem('ink:opened', JSON.stringify(shift(today, -1)))
  await back()
  assert.equal(editor().value, 'Rain.')
})
