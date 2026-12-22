import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'

test('Mac settings show reminder scheduling failures until the schedule recovers', async () => {
  document.body.innerHTML = '<dialog id="modal"></dialog><main><section></section></main>'
  const prefs = {reminder: true, minutes: 1140, nudge: true, denied: false, reminderError: true,
    lock: false, delay: 5, dictation: false}
  const messages: Record<string, unknown>[] = []
  let failing = true
  window.webkit = {messageHandlers: {wordhoard: {
    async postMessage(message) {
      messages.push(message)
      if (failing && message.action === 'reminders') throw Error('Timed out')
      return {...prefs}
    },
  }}}
  const {setupNative, showNativeSettings} = await import('../src/native.ts')
  const {$} = await import('../src/ui.ts')
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  setupNative(() => {}, () => undefined, () => {})
  showNativeSettings($('main'))
  await settle()
  const warning = $('#reminder-error')
  assert.equal(warning.hidden, false)
  assert.match(warning.textContent, /couldn’t schedule/i)
  assert.equal($('#permission').hidden, true)
  assert.equal($<HTMLInputElement>('#reminder').checked, true)
  window.dispatchEvent(new window.Event('focus'))
  await settle()
  assert.equal(warning.hidden, false)

  $('button', warning).click()
  await settle()
  assert.equal(warning.hidden, false)
  assert.equal($('#reminder-change-error').hidden, true)
  failing = false
  prefs.reminderError = false
  $('button', warning).click()
  await settle()
  assert.deepEqual(messages.at(-1), {action: 'reminders', reminder: true, minutes: 1140, nudge: true})
  assert.equal(warning.hidden, true)

  failing = true
  const nudge = $<HTMLInputElement>('#streak-reminder')
  nudge.click()
  await settle()
  assert.equal(nudge.checked, true)
  assert.equal($('#reminder-change-error').hidden, false)
  failing = false
  nudge.click()
  await settle()
  assert.equal($('#reminder-change-error').hidden, true)

  // A background scheduling failure also reaches an already open pane.
  Object.assign(globalThis, {CustomEvent: window.CustomEvent})
  prefs.reminderError = true
  window.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind: 'reminders'}}))
  await settle()
  assert.equal(warning.hidden, false)
})
