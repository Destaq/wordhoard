// Two Mac apps on one journal, and both can sync: the download and the one from
// the App Store. They are one device, so both have the same name. The store app
// waits while the download is open (desktop/Store/DownloadedApp.swift). It can
// still be in the middle of a request when the download starts, and either can
// be killed with an upload under way. Here nothing keeps them apart, so all of
// that happens, and at each point. desktop/build.sh --test makes the program.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { skip, world, type SyncDevice } from './sync-devices.ts'
import { mergePage, type Reply } from './sync-page.ts'
import { quiet, same, uuid, Writer } from './sync-writer.ts'

const day = '2027-01-10', now = day + 'T10:00:00Z'
const points = ['loop.page', 'loop.fetched', 'loop.combined', 'loop.written', 'loop.saved', 'loop.accepted']

async function two(t: TestContext) {
  const place = world(t), download = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  const store = new Writer(place.device('store', 'mac', now)), words: string[] = []
  // One journal, and one name, which both find in the same Keychain group.
  Object.assign(store.device, { home: download.device.home, writer: download.device.writer })
  await store.addChapters(day, ['The bus was late.', 'Nobody came.'])
  /** A word of its own on the page or in a chapter. */
  const write = async (who: Writer, where = words.length % 3) => {
    const word = `word${words.length}x`
    words.push(word)
    const add = (text: string) => who === phone ? `${word}\n${text}` : `${text}\n${word}`
    if (where === 0) await who.page(day, add)
    else await who.chapter(day, uuid(where), add)
  }
  const later = (minutes = 1) => {
    const time = Math.max(...[download, phone, store].map(w => w.device.now)) + minutes * 60_000
    for (const w of [download, phone, store]) w.device.move(time)
  }
  const check = async () => {
    later()
    await quiet(download, phone)
    await quiet(store, phone)
    await same(download, phone)
    const all = [await phone.text(day) ?? '', ...(await phone.chapters()).map(c => c.text)].join('\n')
    for (const word of words) assert.equal(all.split(word + '\n').length + all.split(new RegExp(word + '$')).length - 2, 1, `${word} in\n${all}`)
    // Two devices that write in one chapter on one day have two drafts of that
    // day, and say so. With one Mac app it's the same. Nothing else was settled.
    assert.deepEqual([...await phone.notes(), ...await store.notes()].filter(kind => kind !== 'row'), [])
    // iCloud knows of two devices, not three.
    const cloud = JSON.parse(readFileSync(join(place.cloud, 'cloud.json'), 'utf8')) as { records: Record<string, unknown> }
    const parts = Object.keys(cloud.records).filter(name => name.startsWith('part.')), names = new Set(parts.map(name => name.split('.').at(-1)))
    assert.deepEqual([...names].sort(), [download.device.writer, phone.device.writer].sort())
  }
  return { place, download, store, phone, write, later, check }
}

/** One pass that says where it is, and can end the program there. undefined if it did. */
async function pass(device: SyncDevice, at: { point?: string, n?: number, during?: (point: string) => Promise<void> }) {
  await device.ask('kill', { at: at.point ?? 'never', n: at.n ?? 1, stops: at.during ? points : [] })
  const child = device.child
  child?.stdin?.write(JSON.stringify({ sync: 'run', reason: 'timer' }) + '\n')
  for (;;) {
    const line = await device.lines?.next()
    if (!line || line.done) {
      await device.over
      device.child = undefined
      return
    }
    const reply = JSON.parse(line.value) as Reply & { ask?: string }
    if (!reply.ask) {
      await device.ask('kill', { at: 'never' })
      return (reply.body as { state: string }).state
    }
    let answer = ''
    if (reply.ask === 'merge') {
      try { ({ answer } = await mergePage(device.send, device.kind, undefined)) } catch (error) {
        // Killed while it stored what the page had merged.
        if (!device.child) return
        throw error
      }
    }
    else await at.during?.(reply.ask)
    child?.stdin?.write(JSON.stringify({ answer }) + '\n')
  }
}

test('sync is turned on and off in either app, in every order', { skip }, async t => {
  const { download, store, phone, write, later, check } = await two(t)
  // The writer never turns it on twice, but both apps may be asked to.
  await store.device.turnOn()
  await store.sync()
  await phone.device.turnOn()
  await phone.sync()
  for (const [off, on] of [[store, download], [download, store], [store, store], [download, download]] as const) {
    await write(download)
    await write(phone)
    await off.device.ask('disable')
    // Off for both of them.
    for (const app of [download, store]) assert.equal((await app.device.run())?.state, 'off')
    await write(store)
    await write(phone)
    later()
    await phone.sync()
    await on.device.turnOn()
    await on.sync()
    // And on again.
    for (const app of [download, store]) assert.equal((await app.device.run())?.state, 'idle')
  }
  await download.device.turnOn()
  await store.device.turnOn()
  await check()
})

for (const [first, second] of [['store', 'download'], ['download', 'store']] as const)
  test(`the ${first} app is killed at each point, and the other goes on`, { skip }, async t => {
    const all = await two(t), { phone, write, later, check } = all
    await all[first].device.turnOn()
    await all[first].sync()
    await phone.device.turnOn()
    await phone.sync()
    for (const point of [...points, 'outgoing', 'receive.items', 'receive.token', 'apply.documents', 'apply.end', 'accepted']) {
      await write(all[first])
      await write(phone)
      await write(all[second])
      later()
      await phone.sync()
      assert.equal(await pass(all[first].device, { point }), undefined, point)
      // It takes over at once, and sends what was written since then too.
      await write(all[second])
      await all[second].sync()
      later()
      await phone.sync()
    }
    await check()
  })

for (const [first, second] of [['store', 'download'], ['download', 'store']] as const)
  test(`the ${first} app is in the middle of a pass when the other one syncs`, { skip }, async t => {
    const all = await two(t), { phone, write, later, check } = all
    await all[first].device.turnOn()
    await all[first].sync()
    await phone.device.turnOn()
    await phone.sync()
    for (const at of points) for (const busy of [false, true]) {
      await write(all[first])
      await write(phone)
      later()
      await phone.sync()
      let met = 0
      await pass(all[first].device, { async during(point) {
        if (point !== at || met++) return
        if (busy) {
          await write(all[second])
          await write(phone)
          await phone.device.run()
        }
        await all[second].device.run()
        if (busy) await write(all[second])
      } })
      assert.ok(met > 0, at)
    }
    await check()
  })

// The store app counts what waits while the download syncs, so that neither says
// it's up to date with iCloud before it is.
test('the store app counts at each point of a pass of the download', { skip }, async t => {
  const { download, store, phone, write, later, check } = await two(t)
  const waiting = async (who: Writer) => ((await who.device.send('GET', '/api/sync/status')).body as { waiting: number }).waiting
  await download.device.turnOn()
  await download.sync()
  await phone.device.turnOn()
  await phone.sync()
  for (const at of points) {
    await write(store)
    assert.equal(await waiting(download), 0)
    await store.device.ask('count')
    assert.ok(await waiting(download) > 0, at)
    await write(phone)
    later()
    await phone.sync()
    let met = 0
    await pass(download.device, { async during(point) {
      if (point !== at || met++) return
      await write(store)
      await store.device.ask('count')
    } })
    assert.ok(met > 0, at)
    later()
    await download.sync()
    assert.equal(await waiting(store), 0, at)
  }
  await check()
})

test('both sync at the same time, over and over', { skip }, async t => {
  const { download, store, phone, write, later, check } = await two(t)
  await download.device.turnOn()
  await download.sync()
  await phone.device.turnOn()
  await phone.sync()
  let seed = 20_270_110
  const pick = (n: number) => (seed = seed * 48_271 % 2_147_483_647) % n
  for (let i = 0; i < 40; i++) {
    await write([download, store, store, phone][pick(4)] ?? store)
    if (pick(3)) continue
    later()
    await Promise.all([download, store, ...pick(2) ? [phone] : []].map(w => w.device.run()))
  }
  await check()
})
