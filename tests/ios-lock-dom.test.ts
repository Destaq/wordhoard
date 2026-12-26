import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost, native, prefs} from './ios-host.ts'

document.body.innerHTML = '<dialog id="modal"></dialog><main><section></section></main><p id="toast"></p>'
installHost('pad')
Object.assign(globalThis, {CustomEvent: window.CustomEvent})

test('Settings names what unlocks this device, and asks again when the app comes back', async () => {
  const {macHost, setupNative, showNativeSettings} = await import('../src/native.ts'), {$} = await import('../src/ui.ts')
  const answered = () => new Promise(done => setTimeout(done, 5))
  const label = () => $('#lock').closest('label')?.textContent.replace(/\s+/g, ' ').trim()
  prefs.lockName = 'Touch ID'
  setupNative(() => {}, () => undefined, () => {})
  showNativeSettings($('main'))
  // Before the app answers, name only what every device has.
  assert.equal(label(), 'Lock Wordhoard with your passcodeBackups stay unencrypted.')
  await answered()
  assert.equal(label(), 'Lock Wordhoard with Touch IDYou can also unlock with your passcode. Backups stay unencrypted.')
  assert.equal($('#permission').hidden, true)
  Object.assign(prefs, {lockName:'your passcode', reminder:true, denied:true})
  native({kind:'reminders'})
  await answered()
  assert.equal(label(), 'Lock Wordhoard with your passcodeBackups stay unencrypted.')
  assert.equal($('#permission').hidden, false)
  assert.ok(!document.querySelector('#updates'))
  // iOS checks the spelling itself. Only the Mac app is asked for it.
  assert.equal(macHost, undefined)
})
