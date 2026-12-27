import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'

test('Settings name the open journal and keep every other one within reach', async () => {
  document.body.innerHTML = '<dialog id="modal"></dialog><div id="toast"></div><main><section></section></main>'
  const old = {key: 'old', path: '~/Library/Application Support/Wordhoard', own: false, old: true}
  const own = {key: 'own', path: '~/Library/Containers/<b>x</b>', own: true, old: false}
  const prefs: Record<string, unknown> = {reminder: false, minutes: 1140, nudge: false, denied: false,
    lock: false, delay: 5, dictation: false}
  const messages: Record<string, unknown>[] = []
  window.webkit = {messageHandlers: {wordhoard: {
    async postMessage(message) {
      messages.push(message)
      return structuredClone(prefs)
    },
  }}}
  const {showNativeSettings} = await import('../src/native.ts')
  const {$} = await import('../src/ui.ts')
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  const show = async (journal?: object) => {
    $('main').innerHTML = '<section></section>'
    if (journal) prefs.journal = journal
    showNativeSettings($('main'))
    await settle()
  }
  const rows = () => [...document.querySelectorAll('#journals .pref span')].map(row => row.textContent)
  const press = (label: string) => {
    $<HTMLButtonElement>(`#journals [aria-label^="${label}"]`).click()
    return messages.at(-1)
  }

  // The downloaded app sends no journal and shows nothing new.
  await show()
  assert.equal(document.querySelector('#journals'), null)
  assert.equal(document.querySelectorAll('main section').length, 2)

  await show({...own, others: [old]})
  assert.deepEqual(rows(), ['Open now: This app’s own journal~/Library/Containers/<b>x</b>',
    'The downloaded app’s journal~/Library/Application Support/Wordhoard', 'A journal somewhere elseYou choose its folder.'])
  assert.doesNotMatch($('#journals').textContent, /Trash/)
  assert.deepEqual(press('Show in Finder'), {action: 'show-journal'})
  assert.deepEqual(press('Open: The downloaded'), {action: 'open-journal', journal: 'old'})
  assert.deepEqual(press('Find the folder'), {action: 'open-journal'})

  await show({...old, others: [own]})
  assert.match($('#journals').textContent, /drag only the app to the Trash/)
  assert.deepEqual(press('Open: This app’s own'), {action: 'open-journal', journal: 'own'})

  // A second answer replaces the list instead of adding one.
  window.dispatchEvent(new window.Event('focus'))
  await settle()
  assert.equal(document.querySelectorAll('#journals').length, 1)

  // A list the page can't read must not pass for settings.
  await show({...own, others: [{key: 1}]})
  assert.equal(document.querySelector('#journals'), null)
})
