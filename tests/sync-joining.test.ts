// An iPhone that already had sync on in the version for tries, and a Mac whose
// journal is years old. SPEC 11: each build knows one place in iCloud, "Trial"
// before and "Writing" now.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { skip, world } from './sync-devices.ts'
import { quiet, same, settle, uuid, Writer } from './sync-writer.ts'

const days = Array.from({ length: 12 }, (_, i) => `2026-12-${String(i + 10).padStart(2, '0')}`), now = '2027-01-10T10:00:00Z', ten = '2027-01-10', trial = 'Only trying this out.'
interface Status { state: string, alone?: boolean, question?: { kind: string, cloud: object, here: object, both?: number, there?: { name: string, title: string, start: string }[] } }

/** `tried` writes in the version for tries, which has its own place in iCloud. */
async function devices(t: TestContext, tried?: (phone: Writer) => Promise<void>) {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', days[0] + 'T10:00:00Z')), phone = new Writer(place.device('phone', 'iphone', now))
  const cloud = (account: string) => { place.write('cloud', { format: 1, seq: 0, account, zone: null, records: {} }) }
  cloud('trial.simon')
  if (tried) await tried(phone)
  await phone.device.turnOn()
  await phone.sync()
  const before = records()
  function records(): string[] { return Object.keys((JSON.parse(readFileSync(join(place.cloud, 'cloud.json'), 'utf8')) as { records: object }).records) }
  for (const day of days) {
    mac.device.move(day + 'T10:00:00Z')
    await mac.page(day, () => `The ferry of ${day} was late.`)
  }
  mac.device.move(now)
  await mac.addChapters(ten, ['The bus was late.', 'Rain on the roof.'])
  const status = async (w: Writer) => (await w.device.send('GET', '/api/sync/status')).body as unknown as Status
  const combine = async (w: Writer) => { assert.equal((await w.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })).status, 200) }
  // The next version is installed over it.
  await phone.device.stop()
  cloud('writing.simon')
  return { mac, phone, records, before, status, combine }
}
const holds = (w: Writer, text: string) => w.device.holds().includes(text)

test('with a few pages from trying it: nothing goes anywhere before two answers', { skip }, async t => {
  const { mac, phone, records, before, status, combine } = await devices(t, phone => phone.page(ten, () => trial))
  assert.ok(before.includes('day.' + ten))
  await mac.device.turnOn()
  await mac.sync()
  assert.equal((await status(mac)).alone, true)
  const all = records()
  // Whatever starts a pass, it only asks.
  for (const reason of ['opened', 'timer', 'manual']) assert.equal((await phone.device.run(reason))?.state, 'otherPlace')
  await phone.device.turnOn()
  assert.equal((await phone.device.run())?.state, 'otherPlace')
  assert.deepEqual(records(), all)
  // "Connect". It reads, and asks again, because there is writing on both sides.
  await phone.device.ask('again', { choice: 'place' })
  await phone.sync('ask')
  const { question } = await status(phone)
  assert.deepEqual([question?.kind, question?.cloud, question?.here], ['first', { days: 13, books: 1 }, { days: 1, books: 0 }], 'the day of a manuscript alone counts too')
  assert.equal(question?.there, undefined, 'a list of all twelve')
  assert.deepEqual(records(), all)
  assert.equal(await phone.text(ten), trial)
  // "Not now". The Mac never hears of it.
  await phone.device.ask('disable')
  assert.equal((await phone.device.run())?.state, 'off')
  await mac.sync()
  assert.deepEqual(records(), all)
  assert.ok(!holds(mac, trial))
  // Later he does combine them, and everything is on both.
  await phone.device.turnOn()
  await phone.sync('ask')
  await combine(phone)
  await settle(phone, mac)
  assert.ok(holds(mac, trial) && await phone.text('2026-12-10'))
  assert.equal((await status(mac)).alone, undefined)
})

test('an iPhone with nothing on it ends up with everything from the Mac, whoever is first', { skip }, async t => {
  for (const first of ['mac', 'phone']) await t.test(first, async t => {
    const { mac, phone, records, status } = await devices(t)
    if (first === 'mac') { await mac.device.turnOn(); await mac.sync() }
    // Nothing to combine, and still he is asked before it joins another place.
    assert.equal((await phone.device.run('opened'))?.state, 'otherPlace')
    await phone.device.ask('again', { choice: 'place' })
    await phone.sync()
    if (first === 'phone') {
      // What he saw: it's on, and nothing is there. Now it can say why.
      const now = await status(phone)
      assert.deepEqual([now.state, now.alone, now.question], ['idle', true, undefined])
      assert.ok(!records().some(name => /^(day|book|chapter)\./.test(name)))
      await mac.device.turnOn()
      await mac.sync()
      assert.equal((await status(mac)).question, undefined, 'there is nothing to combine')
    }
    await settle(mac, phone)
    assert.equal((await status(phone)).alone, undefined)
    for (const day of days) assert.equal(await phone.text(day), `The ferry of ${day} was late.`)
    assert.deepEqual((await phone.chapters()).map(c => c.text), ['The bus was late.', 'Rain on the roof.'])
  })
})

test('the iPhone connects first, with its tries: the Mac names them and sends nothing before the answer', { skip }, async t => {
  const { mac, phone, records, status, combine } = await devices(t, async phone => {
    await phone.page(ten, () => trial)
    await phone.addChapters(ten, ['A try as well.'])
  })
  // The same manuscript on both would be one. This one is another.
  assert.equal((await phone.device.run())?.state, 'otherPlace')
  await phone.device.ask('again', { choice: 'place' })
  await phone.sync()
  assert.ok((await status(phone)).alone)
  const before = records()
  await mac.device.turnOn()
  await mac.sync('ask')
  const { question } = await status(mac)
  assert.deepEqual(question?.there?.map(({ name, start }) => [name.split('.')[0], start]), [['book', ''], ['day', trial]])
  assert.deepEqual(records(), before)
  assert.ok(!phone.device.holds().includes('ferry'))
  assert.ok(!await mac.text(ten))
  await combine(mac)
  await quiet(mac, phone)
  await same(mac, phone)
  assert.ok(holds(phone, 'ferry') && holds(mac, trial) && holds(mac, 'A try as well.') && (await mac.chapters()).some(c => c.id === uuid(1)))
})

test('the app deleted and installed again: an empty journal, no question about old pages', { skip }, async t => {
  const { mac, phone, status } = await devices(t, phone => phone.page(ten, () => trial))
  await mac.device.turnOn()
  await mac.sync()
  const fresh = new Writer(new (phone.device.constructor as typeof import('./sync-devices.ts').SyncDevice)(phone.device.folder, 'phone2', 'iphone', now, 'UTC'))
  t.after(() => fresh.device.stop())
  assert.equal((await fresh.device.run())?.state, 'off')
  await fresh.device.turnOn()
  await fresh.sync()
  assert.equal((await status(fresh)).question, undefined)
  await settle(mac, fresh)
  assert.ok(!holds(mac, trial) && !holds(fresh, trial) && holds(fresh, 'ferry'))
})

test('two devices with writing of their own join: a title or target that only one of them has stays on both', { skip }, async t => {
  // The same words in both are the closest to a common version that two devices can have.
  for (const words of ['The ferry was late.', '']) for (const titled of ['mac', 'phone']) await t.test(`only on the ${titled}, ${words ? 'the same' : 'other'} words`, async t => {
    const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now)), target = { words: 80_000, mode: 'atLeast' } as const
    for (const w of [mac, phone]) {
      await w.page(ten, () => words || `Written on the ${w.device.name}.`)
      await w.addChapters(ten, ['Rain on the roof.'])
      if (w.device.name !== titled) continue
      const { entry } = await w.load(ten)
      assert.equal((await w.device.send('PUT', '/api/entries/' + ten, { ...entry, title: 'The night train' })).status, 200)
      await w.book(ten, project => { project.target = target; for (const c of project.chapters) c.title = 'Seven' })
    }
    await mac.device.turnOn(); await mac.sync()
    await phone.device.turnOn(); await phone.sync('ask')
    assert.equal((await phone.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })).status, 200)
    await settle(phone, mac)
    for (const w of [mac, phone]) {
      const { entry, projects } = await w.load(ten)
      assert.deepEqual([entry.title, projects[0]?.target, projects[0]?.chapters.map(c => c.title)], ['The night train', target, ['Seven']], w.device.name)
      assert.deepEqual(await w.notes(), [])
    }
  })
})
