// The Mac goes from 1.0.9, which has no sync, to this version, back to 1.0.9
// for a day, and forward again. Needs the released app:
//   OLD_WORDHOARD=<Wordhoard.app>/Contents/MacOS/Wordhoard node --test tests/sync-old-version.test.ts
// It opens only the test's own folder, and shows nothing.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { env } from 'node:process'
import { older, olderPage, skip, world } from './sync-devices.ts'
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

// From 1.1.0 on, both versions sync and share the journal's format:
//   SYNC_OLD=<checkout of 1.1.0, with its own desktop/build.sh --test> node --test tests/sync-old-version.test.ts
// An address in a line that only 1.1.0 reads as code would count there, so it has its own paragraph.
const lines = ['\t*"Come here,"* she said.', '"Why?" See [The Lighthouse](wordhoard:manuscript/' + uuid(9) + ').', '@December 31, 2026 was a Thursday.', '\t==Rain.==  ', '* * *', '    code  \t']
test('from 1.1.0 to this version, back and forward, with sync on all the time', { skip: skip || !older }, async t => {
  const place = world(t), mac = new Writer(place.device('mac', 'web', '2027-01-08T08:00:00Z')), phone = new Writer(place.device('phone', 'web', '2027-01-08T08:01:00Z'))
  const { program, combines } = mac.device, day = '2027-01-08', page = [...lines, 'The ferry was late.'].join('\n')
  const use = async (version: 'old' | 'new', writer = mac) => {
    await writer.device.stop()
    Object.assign(writer.device, version === 'old' ? { program: older + '/desktop/build/tests', combines: olderPage } : { program, combines })
  }
  await use('old')
  await use('old', phone)
  await mac.device.send('PUT', '/api/settings', { goal: 400 })
  await mac.page(day, () => page)
  await mac.addChapters(day, [page, 'Nobody came.'])
  await mac.look({ icon: 'quote', sceneBreak: '⁂' })
  await mac.device.turnOn()
  await mac.sync()
  await phone.device.turnOn()
  await phone.sync()
  const first = await mac.everything(), file = async (w: Writer) => (await w.device.send('GET', '/api/backup')).body
  const backup = await file(mac)

  // The same rows and the same backup after the update, and nothing to send.
  await use('new')
  assert.deepEqual(await mac.everything(), first)
  const { exportedAt: _, ...now } = await file(mac), { exportedAt: __, ...before } = backup
  assert.deepEqual(now, before)
  const cloud = () => readFileSync(join(place.cloud, 'cloud.json'), 'utf8'), untouched = cloud()
  await mac.sync()
  assert.equal(cloud(), untouched)

  // Each version writes for a while, the other one beside it.
  let n = 0
  for (const version of ['new', 'old', 'new', 'old', 'new'] as const) {
    await use(version)
    n++
    await mac.page(day, text => text.replace('was late.', 'was late. Mac ' + n + '.') + '\n\t*"Mac line ' + n + ',"* he said.')
    await phone.page(day, text => '\t*Phone line ' + n + '* (\n' + text)
    await mac.chapter(day, uuid(1), text => text + '\n\t**Mac chapter ' + n + '**')
    await phone.chapter(day, uuid(1), text => text.replace('* * *', '* * *\n\t‚Phone chapter ' + n + '‘'))
    await settle(phone, mac)
    for (const w of [mac, phone]) for (const text of [await w.text(day) ?? '', (await w.chapters())[0]?.text ?? '']) {
      for (const line of lines) assert.equal(text.split('\n').filter(l => l === line).length, 1, line + ' in\n' + text)
      for (let i = 1; i <= n; i++) for (const word of text.includes('chapter') ? ['Mac chapter ', 'Phone chapter '] : ['Mac ', 'Mac line ', 'Phone line ']) assert.equal(text.split(word + i).length, 2, word + i + ' in\n' + text)
    }
  }

  // A backup of either opens in the other as it was.
  for (const [from, to] of [['old', 'new'], ['new', 'old']] as const) {
    await use(from)
    const saved = await file(mac), other = new Writer(place.device('other-' + to, 'web', '2027-01-09T08:00:00Z'))
    await use(to, other)
    const { entries, projects, dayDrafts, revisions, projectRevisions } = saved
    const reply = await other.device.send('POST', '/api/import', { version: 2, entries, projects, dayDrafts, revisions, projectRevisions })
    assert.equal(reply.status, 200, JSON.stringify(reply.body))
    const [was, is] = [await mac.everything(), await other.everything()]
    const read = ({ entries, projects }: typeof is) => [entries.map(e => [e.date, e.text, e.title, e.count, e.activeMs, e.timeline]),
      projects.map(p => [p.id, p.title, p.icon, p.sceneBreak, p.chapters.map(c => [c.id, c.title, c.text])])]
    assert.deepEqual(read(is), read(was))
  }
})
