// What the writer is told about sync, from the real store: how much waits, and
// what the first question counts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { copyHome, skip, world } from './sync-devices.ts'
import { bookID, pair, settle, uuid, Writer } from './sync-writer.ts'

const day = '2027-01-10', now = '2027-01-10T10:00:00Z'
const status = async (w: Writer) => (await w.device.send('GET', '/api/sync/status')).body as { waiting: number, state: string, question?: Record<string, unknown> }

test('what waits is counted without iCloud too', { skip }, async t => {
  for (const [kind, call, state] of [['signedOut', 'account', 'signedOut'], ['offline', 'changes', 'offline']] as const) await t.test(state, async t => {
    const { place, mac } = await pair(t, async mac => { await mac.page(day, () => 'One.') })
    place.write('faults', Array.from({ length: 6 }, () => ({ device: 'mac', call, kind })))
    await mac.sync(state)
    assert.equal((await status(mac)).waiting, 0)
    await mac.page(day, text => text + '\nTwo.')
    await mac.sync(state)
    const one = (await status(mac)).waiting
    assert.ok(one > 0)
    await mac.addChapters(day, ['Rain.', 'Snow.'])
    await mac.sync(state)
    assert.ok((await status(mac)).waiting > one)
    place.write('faults', [])
    await mac.sync()
    assert.equal((await status(mac)).waiting, 0)
  })
})

test('the first question counts everything in iCloud, also what is the same here', { skip }, async t => {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  for (const date of ['2027-01-07', '2027-01-08', '2027-01-09']) await mac.page(date, () => 'Written on ' + date)
  await mac.addChapters(day, ['Rain.', 'Snow.'])
  await mac.device.stop()
  // The phone was set up from the same writing, and each has gone on since.
  copyHome(mac.device.home, phone.device.home)
  await mac.device.turnOn(); await mac.sync()
  await phone.page('2027-01-06', () => 'Only on the phone.')
  await phone.device.turnOn()
  await phone.sync('ask')
  // So few that Settings can name them.
  const { there, ...counted } = (await status(phone)).question ?? {}
  assert.deepEqual((there as { name: string }[]).map(doc => doc.name), ['book.' + bookID, 'day.2027-01-07', 'day.2027-01-08', 'day.2027-01-09', 'day.' + day])
  assert.deepEqual(counted, { kind: 'first', cloud: { days: 4, books: 1 }, here: { days: 5, books: 1 }, together: { days: 5, books: 1 }, both: 0 })
  // Asked again, nothing is counted twice.
  await phone.sync('ask')
  assert.deepEqual((await status(phone)).question?.cloud, { days: 4, books: 1 })
  await phone.chapter(day, uuid(1), text => text + ' And wind.')
  await mac.chapter(day, uuid(1), text => text + ' And hail.')
  await mac.sync(); await phone.sync('ask')
  assert.equal((await status(phone)).question?.both, 1)
  assert.equal((await phone.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })).status, 200)
  await settle(phone, mac)
})

test('a deleted chapter without a title can be told from the others', { skip }, async t => {
  const { mac, phone } = await pair(t, mac => mac.addChapters(day, ['Rain on the roof.', 'Snow.']))
  await mac.book(day, project => { project.chapters.splice(0, 1) })
  await mac.sync(); await phone.sync()
  const { copies } = (await phone.device.send('GET', '/api/sync/copies')).body as { copies: Record<string, unknown>[] }
  const copy = copies.find(c => c.name === 'chapter.' + uuid(1))
  assert.deepEqual([copy?.book, copy?.start], [bookID, 'Rain on the roof.'])
})

test('while the library record can’t be read, new words are counted, and nothing is said to have arrived', { skip }, async t => {
  const { place, mac, phone } = await pair(t, mac => mac.page(day, () => 'The ferry was late.')), data = { names: ['library'] }
  await phone.page(day, text => text + '\nFrom the phone.')
  await phone.sync()
  const always = [{ device: 'mac', call: 'changes', kind: 'failed', data, stays: true }, { device: 'mac', call: 'fetch', kind: 'failed', data, stays: true }]
  // iCloud asks to read everything again, and just this one record can't be read.
  place.write('faults', [{ device: 'mac', call: 'changes', kind: 'tokenExpired' }, ...always])
  let state = ''
  for (let i = 0; i < 4 && state !== 'waiting'; i++) state = (await mac.device.run())?.state ?? ''
  for (let i = 0; i < 2; i++) await mac.sync('waiting')
  const quiet = await status(mac) as { ready?: number, waiting: number, state: string }
  assert.deepEqual([quiet.state, quiet.waiting, quiet.ready], ['waiting', 0, 0])
  await mac.page(day, text => text + '\nWords that iCloud has never seen.')
  await mac.sync('waiting')
  const told = await status(mac) as { ready?: number, waiting: number, state: string }
  assert.ok(told.waiting > 0)
  assert.deepEqual([told.state, told.ready], ['waiting', 0])
  // It can be read again, and everything goes on by itself.
  place.write('faults', [])
  await settle(mac, phone)
  assert.equal(await phone.text(day), 'The ferry was late.\nFrom the phone.\nWords that iCloud has never seen.')
  assert.equal((await status(mac)).waiting, 0)
})

test('a page that can’t be read here is named, because nothing else says that it isn’t in iCloud', { skip }, async t => {
  const { place, mac } = await pair(t, mac => mac.page(day, () => 'The ferry was late.')), damaged = '2027-01-09'
  await mac.page(damaged, () => 'Never sent.')
  await mac.device.stop()
  const db = new DatabaseSync(join(mac.device.home, 'journal.sqlite3'))
  try { db.exec(`UPDATE entries SET body=json_set(body,'$.text',5) WHERE day='${damaged}'`) } finally { db.close() }
  await mac.sync()
  const told = await status(mac) as { waiting: number, state: string, stopped?: object[] }
  assert.deepEqual([told.state, told.waiting, told.stopped], ['idle', 0, [{ name: 'day.' + damaged, why: 'unread' }]])
  assert.doesNotMatch(readFileSync(join(place.cloud, 'cloud.json'), 'utf8'), /Never sent/)
})
