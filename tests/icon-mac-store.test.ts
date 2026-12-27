import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import './dom.mjs'

// The very text that the Mac app in the App Store gives its page.
const source = readFileSync(new URL('../desktop/Store/PageStart.swift', import.meta.url), 'utf8').split('"""')[1]?.replace('\\(syncs)', 'true') ?? ''
new Function('window', source)(window)
const {host} = await import('../src/host.ts')
const {choices, notForStore} = await import('../src/icon-search.ts')

test('the Mac app in the App Store offers no weapon, drink or drug either', () => {
  assert.deepEqual(host, {platform:'mac', idiom:'desktop', store:true, can:{sync:true, dictation:true, print:true, sounds:true, settings:true}})
  assert.ok(choices.length > 300)
  assert.deepEqual(choices.filter(choice => notForStore.has(choice.name)), [])
})
