// The Mac goes from 1.0.9, which has no sync, to this version, back to 1.0.9
// for a day, and forward again. Needs the released app:
//   OLD_WORDHOARD=<Wordhoard.app>/Contents/MacOS/Wordhoard node --test tests/sync-old-version.test.ts
// It opens only the test's own folder, and shows nothing.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { env } from 'node:process'
import { skip, world } from './sync-devices.ts'
import { quiet, raise, same, settle, uuid, Writer } from './sync-writer.ts'

const old = env.OLD_WORDHOARD ?? '', iso = (time: number) => new Date(time).toLocaleDateString('en-CA')

test('to this version, back to 1.0.9 and forward again', { skip: skip || !old }, async t => {
  assert.ok(existsSync(old), old)
  // 1.0.9 knows only the Mac's own clock.
  const start = Date.now() - 3_600_000, today = iso(start), yesterday = iso(start - 86_400_000), zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const place = world(t), mac = new Writer(place.device('mac', 'mac', new Date(start).toISOString(), zone))
  const phone = new Writer(place.device('phone', 'iphone', new Date(start).toISOString(), zone)), { program, args } = mac.device
  const use = async (version: 'old' | 'new') => {
    await mac.device.stop()
    Object.assign(mac.device, version === 'old' ? { program: old, args: [] } : { program, args })
  }
  const saves = async (path: string, body: object) => { const r = await mac.device.send('PUT', path, body); assert.equal(r.status, 200, JSON.stringify(r.body)) }

  // Written in 1.0.9.
  await use('old')
  await saves('/api/settings', { goal: 400 })
  await saves('/api/badges', { earned: { streak: yesterday } })
  await mac.page(today, () => 'The ferry was late.\nRain on the roof.')
  await mac.addChapters(today, ['The bus was late.', 'Nobody came.', 'A letter.'])
  await mac.look({ icon: 'anchor' })
  const first = await mac.everything()

  // The update. The same writing, then sync and the iPhone.
  await use('new')
  assert.deepEqual(await mac.everything(), first)
  await mac.device.turnOn()
  await mac.sync()
  await phone.device.turnOn()
  await phone.sync()
  await phone.page(today, text => text + '\nFrom the phone.')
  await phone.chapter(today, uuid(2), text => text + ' Then she did.')
  await settle(phone, mac)
  const synced = await mac.everything()

  // Back to 1.0.9. Everything is there, and it can be written in.
  await use('old')
  const back = await mac.everything()
  assert.deepEqual(back.projects, synced.projects)
  assert.deepEqual(back.entries.map(e => [e.date, e.text, e.count]), synced.entries.map(e => [e.date, e.text, e.count]))
  await mac.page(today, text => text.replace('Rain on the roof.', 'Rain on the old roof.') + '\nWritten in 1.0.9.')
  await mac.chapter(today, uuid(1), text => text + ' And cold.')
  await mac.addChapters(today, ['The bus was late. And cold.', 'Nobody came. Then she did.', 'A letter.', 'A chapter from 1.0.9.'])
  await mac.book(today, project => { project.chapters = project.chapters.filter(c => c.id !== uuid(3)) })
  // Meanwhile on the iPhone, the same line among others.
  phone.device.move(mac.device.now + 60_000)
  await phone.page(today, text => text.replace('Rain on the roof.', 'Rain on the new roof.') + '\nMeanwhile on the phone.')
  await phone.chapter(today, uuid(2), text => text + ' Meanwhile.')
  await phone.sync()

  // Forward again. Sync is still on, and nothing is lost on either side.
  mac.device.move(phone.device.now + 60_000)
  await use('new')
  const status = (await mac.device.send('GET', '/api/sync/status')).body
  assert.equal(status.enabled, true)
  await quiet(mac, phone)
  await same(mac, phone)
  for (const w of [mac, phone]) {
    const text = await w.text(today) ?? raise(today)
    for (const line of ['The ferry was late.', 'Rain on the old roof.', 'Rain on the new roof.', 'From the phone.', 'Written in 1.0.9.', 'Meanwhile on the phone.']) assert.equal(text.split(line).length, 2, line + '\n' + text)
    assert.deepEqual((await w.chapters()).map(c => c.text), ['The bus was late. And cold.', 'Nobody came. Then she did. Meanwhile.', 'A chapter from 1.0.9.'])
  }
  const settings = (await phone.device.send('GET', '/api/settings')).body
  assert.deepEqual([settings.goal, settings.earned], [400, { streak: yesterday }])
})
