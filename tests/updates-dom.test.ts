import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'

test('Mac settings show the version, follow a download and offer the restart', async () => {
  document.body.innerHTML = '<dialog id="modal"></dialog><main><section></section></main>'
  const update: Record<string, unknown> = {version: '1.0.3', automatic: true, status: 'idle'}
  const prefs: Record<string, unknown> = {reminder: false, minutes: 1140, nudge: false, denied: false,
    lock: false, delay: 5, dictation: false, update}
  const messages: Record<string, unknown>[] = []
  window.webkit = {messageHandlers: {wordhoard: {
    async postMessage(message) {
      messages.push(message)
      if (message.action === 'updates') update.automatic = message.automatic
      return structuredClone(prefs)
    },
  }}}
  Object.defineProperty(globalThis, 'CustomEvent', {value: window.CustomEvent, configurable: true})
  const {setupNative, showNativeSettings} = await import('../src/native.ts')
  const {$} = await import('../src/ui.ts')
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  setupNative(() => {}, () => undefined, () => {})
  showNativeSettings($('main'))
  await settle()
  const button = $<HTMLButtonElement>('#update-button'), status = $('#update-status')
  const report = async (changes: object) => {
    Object.assign(update, changes)
    window.dispatchEvent(new window.CustomEvent('wordhoard-native', {detail: {kind: 'updates'}}))
    await settle()
  }
  assert.equal($('#updates').hidden, false)
  assert.equal($('#app-version').textContent, 'Wordhoard 1.0.3')
  assert.equal(status.textContent, '')

  button.click()
  assert.deepEqual(messages.at(-1), {action: 'check-updates'})
  await report({status: 'downloading', next: '1.0.4'})
  assert.equal(status.textContent, 'Downloading 1.0.4…')
  assert.equal(button.disabled, true)
  await report({status: 'ready'})
  assert.equal(button.textContent, 'Restart to update')
  assert.equal(button.disabled, false)
  button.click()
  assert.deepEqual(messages.at(-1), {action: 'install-update'})

  const automatic = $<HTMLInputElement>('#automatic-updates')
  automatic.checked = false
  automatic.dispatchEvent(new window.Event('change', {bubbles: true}))
  await settle()
  assert.deepEqual(messages.at(-1), {action: 'updates', automatic: false})
  assert.equal(automatic.checked, false)

  // Copies that can't update themselves, such as local builds, leave it out.
  delete prefs.update
  await report({})
  assert.equal($('#updates').hidden, true)
})
