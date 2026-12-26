import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost, messages} from './ios-host.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

test('without reminders and a lock, the iPhone app neither shows nor asks for them', async t => {
  installHost('phone', false)
  await openApp(t, [], [])
  editor().focus()
  editor().insertText('Rain on the pier.')
  await tick()
  await click('[data-go=settings]')
  assert.ok(!document.querySelector('#reminder, #lock, #reminder-time'))
  assert.doesNotMatch(get('#main').textContent ?? '', /[Rr]eminder|Lock Wordhoard|Face ID|On this iPhone/)
  // Asking would show an error in place of the settings.
  assert.deepEqual([...new Set(messages.map(m => m.action))].sort(), ['draft', 'drafts'])
  assert.equal(get('#toast').textContent, '')
  // The website shows its home page in place of the ones it doesn't have yet.
  assert.deepEqual([...document.querySelectorAll('#main a')].map(a => a.getAttribute('href')), ['https://wordhoard.simonilincev.com/guide'])
  assert.match(get('#main').textContent ?? '', /The guide is on the web, so you need a connection to read it\./)
})
