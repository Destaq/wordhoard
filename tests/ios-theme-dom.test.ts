import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost} from './ios-host.ts'
import {openApp} from './app-dom.ts'

test('someone who never chose a theme keeps the white page after an update', async t => {
  installHost()
  window.localStorage.setItem('ink:last-backup', '1')
  await openApp(t, [], [])
  assert.equal(document.documentElement.dataset.theme, 'day')
  assert.equal(window.localStorage.getItem('ink:theme'), null)
})
