// A Mac with both apps on one journal: the download syncs, the one from the App
// Store waits and only writes. Whatever either saves has to reach the iPhone, once. The store
// app has no program for tests, so the same journal code stands in for it here
// and is never asked to sync. desktop/build.sh --test makes that program.
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { skip, world } from './sync-devices.ts'
import { quiet, same, uuid, Writer } from './sync-writer.ts'

const day = '2027-01-10', now = day + 'T10:00:00Z', once = (text: string, part: string) => assert.equal(text.split(part).length, 2, `${part} in ${text}`)

async function three(t: TestContext) {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  const store = new Writer(place.device('store', 'mac', now))
  Object.assign(store.device, { home: mac.device.home })
  await store.page(day, () => 'The ferry was late.\nRain on the roof.')
  await store.addChapters(day, ['The bus was late.\n\nIt snowed.', 'Nobody came.'])
  await mac.device.turnOn()
  await mac.sync()
  await phone.device.turnOn()
  await phone.sync()
  await same(mac, phone)
  // All three look at the same clock, as devices that are set right do.
  const later = (minutes = 1) => {
    const time = Math.max(...[mac, phone, store].map(w => w.device.now)) + minutes * 60_000
    for (const w of [mac, phone, store]) w.device.move(time)
  }
  return { mac, phone, store, later }
}

test('what the other app on this Mac saves is synced too, both ways', { skip }, async t => {
  const { mac, phone, store, later } = await three(t)
  await store.page(day, text => text + '\nFrom the store.')
  await store.chapter(day, uuid(2), text => text + ' From the store.')
  await phone.page(day, text => 'From the phone.\n' + text)
  await phone.chapter(day, uuid(1), text => text + ' From the phone.')
  later()
  await quiet(mac, phone)
  await same(mac, phone)
  // The store app reads the same journal, so it has the iPhone's words as well.
  const text = await store.text(day) ?? ''
  for (const part of ['The ferry was late.', 'Rain on the roof.', 'From the store.', 'From the phone.']) once(text, part)
  assert.deepEqual((await phone.chapters()).map(c => c.text), ['The bus was late.\n\nIt snowed. From the phone.', 'Nobody came. From the store.'])
  // A chapter that it deletes goes from the iPhone.
  await store.book(day, project => { project.chapters = project.chapters.filter(c => c.id !== uuid(2)) })
  later()
  await quiet(mac, phone)
  assert.deepEqual((await phone.chapters()).map(c => c.id), [uuid(1)])
  // The iPhone's words came under this page. Saving over them is refused.
  const open = (await store.load(day)).entry
  await phone.page(day, value => value + '\nOne more.')
  later()
  await quiet(mac, phone)
  assert.equal((await store.device.send('PUT', '/api/entries/' + day, { ...open, text: open.text + '\nOld page.' })).status, 409)
})

test('the other app saves while the download combines', { skip }, async t => {
  const { mac, phone, store, later } = await three(t)
  await phone.page(day, text => text + '\nFrom the phone.')
  await phone.chapter(day, uuid(1), text => text + '\nFrom the phone.')
  await phone.sync()
  later()
  let saves = 0
  mac.device.onMerge = async () => {
    if (saves++) return
    await store.page(day, text => 'In between.\n' + text)
    await store.chapter(day, uuid(1), text => 'In between.\n' + text)
  }
  await mac.device.run()
  mac.device.onMerge = undefined
  assert.ok(saves > 0)
  later()
  await quiet(mac, phone)
  await same(mac, phone)
  for (const part of ['In between.', 'From the phone.', 'The ferry was late.']) once(await phone.text(day) ?? '', part)
  for (const part of ['In between.', 'From the phone.', 'The bus was late.']) once((await phone.chapters())[0]?.text ?? '', part)
})

test('all three write in turns, and each word arrives once', { skip }, async t => {
  const { mac, phone, store, later } = await three(t), words: string[] = []
  let seed = 20_270_110
  const pick = (n: number) => (seed = seed * 48_271 % 2_147_483_647) % n
  for (let i = 0; i < 60; i++) {
    const writer = [mac, store, store, phone][pick(4)] ?? store, word = `word${i}x`, place = pick(3)
    words.push(`${place} ${word}`)
    const add = (text: string) => {
      const lines = text.split('\n')
      lines.splice(pick(lines.length + 1), 0, word)
      return lines.join('\n')
    }
    if (place === 0) await writer.page(day, add)
    else await writer.chapter(day, uuid(place), add)
    if (pick(3) === 0) { later(); await phone.device.run() }
    if (pick(3) === 0) { later(); await mac.device.run() }
  }
  later()
  await quiet(mac, phone)
  await same(mac, phone)
  for (const writer of [store, phone]) {
    const texts = [await writer.text(day) ?? '', ...(await writer.chapters()).map(c => c.text)]
    for (const line of words) {
      const [place = '', word = ''] = line.split(' ')
      assert.deepEqual(texts.map(text => text.split(word).length - 1), texts.map((_, i) => i === Number(place) ? 1 : 0), word)
    }
  }
})
