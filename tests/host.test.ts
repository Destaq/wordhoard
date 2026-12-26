import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import test, {type TestContext} from 'node:test'
import type {Host} from '../src/host.ts'

const phone: Host = {platform:'ios', idiom:'phone', can:{sync:false, dictation:false, print:false, sounds:false, settings:false}}

async function load(t: TestContext, given: unknown, url: string, userAgent = 'Mozilla/5.0') {
  const overrides = {window: given === undefined ? {} : {wordhoardHost: given}, location: new URL(url), navigator: {userAgent}}
  for (const [name, value] of Object.entries(overrides)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {value, configurable:true})
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  return import('../src/host.ts?load=' + crypto.randomUUID()) as Promise<typeof import('../src/host.ts')>
}

test('the iPhone and iPad app describes itself', async t => {
  const onPhone = await load(t, phone, 'wordhoard://app/')
  assert.deepEqual(onPhone.host, phone)
  assert.deepEqual([onPhone.device(), onPhone.journalDevice(), onPhone.lockName()], ['this iPhone', 'this iPhone', 'your passcode'])
  assert.equal(onPhone.lockHelp(), 'Backups stay unencrypted.')
  assert.equal(onPhone.lockHelp('Face ID'), 'You can also unlock with your passcode. Backups stay unencrypted.')
  const onPad = await load(t, {...phone, idiom:'pad'}, 'wordhoard://app/')
  assert.deepEqual([onPad.device(), onPad.journalDevice(), onPad.lockName('Touch ID')], ['this iPad', 'this iPad', 'Touch ID'])
})

test('without a host value the Mac app and the browser are told apart as before', async t => {
  for (const [url, agent, platform, device] of [
    ['wordhoard://app/', 'Mozilla/5.0', 'mac', 'this Mac'],
    ['http://127.0.0.1:7517/', 'Mozilla/5.0 Wordhoard', 'mac', 'this Mac'],
    ['http://127.0.0.1:7590/', 'Mozilla/5.0', 'web', 'this browser'],
  ] as const) {
    const page = await load(t, undefined, url, agent)
    assert.deepEqual(page.host, {platform, idiom:'desktop', can:{sync:false, dictation:true, print:true, sounds:true, settings:true}})
    assert.equal(page.device(), device)
    // The browser reads a journal that server.py keeps on the Mac.
    assert.equal(page.journalDevice(), 'this Mac')
    assert.equal(page.lockName(), 'Touch ID')
    assert.match(page.lockHelp(), /^You can also unlock with your Mac password\. Files and backups/)
    assert.equal(page.wording.spelling, 'Underline misspelled words')
  }
})

test('a host value from the Mac or browser is used, and a damaged one cannot stop the page', async t => {
  const can = {sync:true, dictation:true, print:true, sounds:true, settings:true}
  assert.deepEqual((await load(t, {platform:'mac', idiom:'desktop', can}, 'wordhoard://app/')).host, {platform:'mac', idiom:'desktop', can})
  assert.equal((await load(t, {platform:'web', idiom:'desktop', can}, 'wordhoard://app/')).host.platform, 'web')
  assert.deepEqual((await load(t, {platform:'ios'}, 'wordhoard://app/')).host, phone)
  for (const given of [null, 'ios', {}, {platform:'watch', can}])
    assert.equal((await load(t, given, 'wordhoard://app/')).host.platform, 'mac')
})

test('only host.ts names the Mac or Touch ID', async () => {
  const folder = new URL('../src/', import.meta.url)
  for (const file of await readdir(folder)) {
    if (!file.endsWith('.ts') || file === 'host.ts' || file === 'shortcuts.ts') continue
    const source = (await readFile(new URL(file, folder), 'utf8')).replace(/(^|\s)\/\/.*$/gm, '')
    assert.doesNotMatch(source, /\bMacs?\b|macOS|Touch ID|System Settings/, file)
  }
  assert.doesNotMatch(await readFile(new URL('../public/index.html', import.meta.url), 'utf8'), /\bMac\b|Touch ID/)
})
