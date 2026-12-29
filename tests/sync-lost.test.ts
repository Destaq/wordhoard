// iCloud's copy is lost while something from another device waits here and
// isn't combined yet. The device that wrote it never comes back, so this one
// may be the only place where the text still is.
import assert from 'node:assert/strict'
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { MergeFailure } from '../src/combine.ts'
import { joinChapters } from '../src/journal.ts'
import { skip, world, type SyncDevice } from './sync-devices.ts'
import { bookID, pair, raise, settle, uuid, Writer } from './sync-writer.ts'

const day = '2027-01-10', tomorrow = '2027-01-11', now = '2027-01-10T10:00:00Z'
type World = ReturnType<typeof world>
interface Stored { account: string, seq: number, zone: unknown, loss?: string, records: Record<string, { envelope: string, seq: number }> }
const cloudOf = (place: World) => JSON.parse(readFileSync(join(place.cloud, 'cloud.json'), 'utf8')) as Stored
function change(place: World, action: (cloud: Stored) => void) {
  const cloud = cloudOf(place)
  action(cloud)
  writeFileSync(join(place.cloud, 'cloud.json'), JSON.stringify(cloud))
}
/** Apple asks to throw away what is in iCloud, or the writer deletes it in the iCloud settings. */
const losses = ['keychainReset', 'deletedByUser'] as const
const lose = (place: World, loss: typeof losses[number] = 'keychainReset') => { change(place, cloud => { cloud.zone = null; cloud.loss = loss; cloud.records = {}; cloud.seq++ }) }
interface Status { state: string, ready: number, held: Record<string, number>, stopped?: { name: string, why: string, kept?: boolean }[], question?: { kind: string, kept?: boolean, both?: number, cloud: { days: number, books: number }, here: { days: number }, together: { days: number } } }
const status = async (w: Writer) => (await w.device.send('GET', '/api/sync/status')).body as unknown as Status
const press = (w: Writer, choice = 'upload') => w.device.ask('again', { choice })
const answer = (w: Writer, answers: object) => w.device.send('PUT', '/api/sync/apply', { answers })
interface Copy { id: string, name: string, title: string, reason: string, start?: string }
const copies = async (w: Writer) => (await w.device.send('GET', '/api/sync/copies')).body.copies as Copy[]
/** What the copy says that was made last, before the press. */
function backup(device: SyncDevice) {
  // before-icloud-2027-01-10.json.gz, and then -2 and so on for others of that day.
  const files = globSync([join(device.home, 'backups', 'before-icloud-*.json.gz')]).map(file => ({ file, key: /(\d{4}-\d\d-\d\d)(?:-(\d+))?\.json\.gz$/.exec(file) }))
  const [last] = files.sort((a, b) => (b.key?.[1] ?? '').localeCompare(a.key?.[1] ?? '') || Number(b.key?.[2] ?? 1) - Number(a.key?.[2] ?? 1))
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(last?.file ?? '')))) as { version: number, waiting?: { name: string, body: { text?: string } }[] }
}
const waitsInBackup = (w: Writer, text: string) => backup(w.device).waiting?.some(row => row.body.text?.includes(text)) === true
const inTable = (w: Writer, table: string) => {
  const db = new DatabaseSync(join(w.device.home, 'journal.sqlite3'))
  try { return db.prepare(`SELECT name FROM ${table} ORDER BY name`).all().map(row => (row as { name: string }).name) } finally { db.close() }
}
const count = (text: string | undefined, word: string) => (text ?? '').split(word).length - 1

/** Comes back to each question until nothing is left to press. */
async function goOn(w: Writer) {
  for (let turn = 0; ; turn++) {
    assert.ok(turn < 9, 'it asks again and again')
    const state = (await w.device.run())?.state
    if (state === 'zoneLost') await press(w)
    else if (state === 'otherLibrary') await press(w, 'combine')
    else if (state === 'ask') await answer(w, { first: 'combine' })
    else return state
  }
}

/** The Mac's last words reach the phone, wait there for one reason, and then the Mac is gone. */
async function waiting(t: TestContext, why: 'ready' | 'refused' | 'later' | 'group') {
  const both = await pair(t, async mac => { await mac.page(day, () => 'First.\nSecond.'); await mac.addChapters(day, ['One.']) }), { mac, phone } = both
  if (why === 'later') { mac.device.move('2027-01-11T08:00:00Z'); await mac.page(tomorrow, () => 'Gemstone.') }
  else if (why === 'group') {
    // More than goes up at once, and the Mac stops after the first piece.
    await mac.addChapters(day, ['One.', ...Array.from({ length: 230 }, (_, i) => `Gemstone ${i}.`)])
    await mac.device.ask('kill', { at: 'loop.accepted', n: 1 })
  } else await mac.page(day, text => text.replace('Second.', 'Gemstone.'))
  await mac.device.run()
  if (why === 'refused') phone.device.tamper = () => { throw new MergeFailure(['day.' + day]) }
  // Fetched, and then the app is closed.
  if (why === 'ready') { await phone.device.ask('kill', { at: 'loop.fetched' }); assert.equal(await phone.device.run(), undefined) }
  else await phone.device.run()
  phone.device.tamper = undefined
  await mac.device.stop()
  const { held, ready } = await status(phone)
  assert.ok(why === 'ready' ? ready : held[why], JSON.stringify(held))
  return both
}

test('what waits here goes into the pages after “Upload it again”, whatever became of the other device', { skip }, async t => {
  for (const why of ['ready', 'refused', 'later', 'group'] as const) for (const loss of losses) await t.test(`${why}, ${loss}`, async t => {
    const { place, phone } = await waiting(t, why)
    lose(place, loss)
    assert.equal((await phone.device.run())?.state, 'zoneLost')
    await press(phone)
    assert.ok(waitsInBackup(phone, 'Gemstone'), 'the backup made before has it')
    await phone.sync()
    if (why === 'later') {
      assert.ok((await status(phone)).held.later)
      assert.doesNotMatch(await phone.text(tomorrow) ?? '', /Gemstone/)
      phone.device.move('2027-01-11T08:00:00Z')
      await phone.sync()
      assert.equal(await phone.text(tomorrow), 'Gemstone.')
    } else if (why === 'group') {
      const chapters = (await phone.chapters()).map(c => c.text), found = chapters.filter(text => text.startsWith('Gemstone'))
      assert.ok(found.length > 100 && new Set(found).size === found.length, String(found.length))
    // With the version both had, a paragraph that was changed isn't there twice.
    } else assert.equal(await phone.text(day), 'First.\nGemstone.')
    assert.deepEqual([inTable(phone, 'sync_inbox'), inTable(phone, 'sync_import')], [[], []])
    // A new device gets it all.
    const ipad = new Writer(place.device('ipad', 'ipad', new Date(phone.device.now).toISOString()))
    await ipad.device.turnOn()
    await settle(phone, ipad)
    assert.match(JSON.stringify(await ipad.everything()), /Gemstone/)
  })
})

test('a day’s copies of the chapters go in too, although one chapter was joined to another here', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.'); await mac.addChapters(day, ['One.', 'Two.']) })
  await mac.chapter(day, uuid(1), text => text + ' Gemstone.')
  await mac.sync()
  await mac.device.stop()
  // With one record that can't be read, nobody knows what was deleted, so everything stays.
  change(place, cloud => { const row = cloud.records['day.' + day]; assert.ok(row); row.envelope = 'nothing that can be read'; row.seq = ++cloud.seq })
  await phone.book(day, project => {
    const [left, right] = project.chapters
    joinChapters(left ?? raise('chapter'), right ?? raise('chapter'), day, project.chapters, project)
    project.chapters.splice(1, 1)
  })
  // Fetched, and then the app is closed.
  await phone.device.ask('kill', { at: 'loop.fetched' })
  assert.equal(await phone.device.run(), undefined)
  lose(place)
  assert.equal((await phone.device.run())?.state, 'zoneLost')
  await press(phone)
  await phone.sync()
  assert.deepEqual([(await status(phone)).held, inTable(phone, 'sync_import')], [{}, []])
  const text = (await phone.chapters()).map(c => c.text).join('\n')
  for (const word of ['One.', 'Two.', 'Gemstone.']) assert.equal(count(text, word), 1, text)
})

test('what the page can’t combine stays, and is tried again each day', { skip }, async t => {
  for (const named of [true, false]) await t.test(named ? 'one page' : 'a whole manuscript, and nobody can say why', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.\nSecond.') })
    if (named) await mac.page(day, text => text.replace('Second.', 'Gemstone.'))
    else await mac.addChapters(day, ['Gemstone.', 'Granite.'])
    await mac.sync()
    await mac.device.stop()
    const refuse = () => { throw named ? new MergeFailure(['day.' + day]) : Error('unexpected') }
    phone.device.tamper = refuse
    await phone.device.run()
    lose(place)
    assert.equal((await phone.device.run())?.state, 'zoneLost')
    await press(phone)
    assert.ok(waitsInBackup(phone, 'Gemstone'))
    for (let again = 0; again < 3; again++) {
      assert.equal((await phone.device.run())?.state, 'refused')
      const { held, stopped = [] } = await status(phone), name = named ? 'day.' + day : 'chapter.' + uuid(1)
      assert.ok(held.refused, JSON.stringify(held))
      // The page says where both are: iCloud has only one of them now.
      assert.deepEqual(stopped.find(stop => stop.name === name), { name, why: 'refused', kept: true })
      const { cloud, kept } = (await phone.device.send('GET', '/api/sync/versions/' + name)).body as { cloud?: { text: string }, kept?: boolean }
      assert.match(cloud?.text ?? '', /Gemstone/)
      assert.equal(kept, true)
      assert.deepEqual(await copies(phone), [])
      // What he wrote himself doesn't wait for that. iCloud has it again.
      const sent = cloudOf(place).records['day.' + day]
      assert.match(sent?.envelope ?? '', /Second/)
      assert.doesNotMatch(JSON.stringify(cloudOf(place).records), /Gemstone/)
      phone.device.move(phone.device.now + 25 * 3600_000)
    }
    phone.device.tamper = undefined
    await phone.sync()
    assert.match(named ? await phone.text(day) ?? '' : (await phone.chapters())[0]?.text ?? '', /Gemstone/)
    assert.deepEqual([(await status(phone)).held, inTable(phone, 'sync_import')], [{}, []])
  })
})

test('what can never be combined is in “Text that sync replaced” and in the backup', { skip }, async t => {
  await t.test('a chapter without its manuscript', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.') })
    // Its manuscript was in the piece that never came.
    await mac.addChapters(day, ['Gemstone.'])
    await mac.sync()
    await mac.device.stop()
    change(place, cloud => { for (const name of Object.keys(cloud.records)) if (name.startsWith('book.')) delete cloud.records[name] })
    await phone.device.run()
    assert.equal((await status(phone)).held.damaged, 1)
    lose(place)
    await phone.device.run()
    await press(phone)
    await phone.sync()
    assert.deepEqual((await copies(phone)).map(copy => [copy.name, copy.reason, copy.start]), [['chapter.' + uuid(1), 'waiting', 'Gemstone.']])
    assert.ok(waitsInBackup(phone, 'Gemstone'))
  })
  await t.test('a manuscript without one of its chapters comes with the others', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.') })
    await mac.addChapters(day, ['Gemstone.', 'Never arrives.', 'Granite.'])
    await mac.sync()
    await mac.device.stop()
    change(place, cloud => { delete cloud.records['chapter.' + uuid(2)] })
    await phone.device.run()
    assert.deepEqual(await phone.chapters(), [])
    lose(place)
    await phone.device.run()
    await press(phone)
    await phone.sync()
    await phone.sync()
    assert.deepEqual((await phone.chapters()).map(c => c.text), ['Gemstone.', 'Granite.'])
    assert.deepEqual(await copies(phone), [])
  })
})

test('a chapter waits while its manuscript can still come', { skip }, async t => {
  await t.test('only a newer version of the app can read the manuscript', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.') })
    await mac.addChapters(day, ['Gemstone.'])
    await mac.sync()
    await mac.device.stop()
    change(place, cloud => { const row = cloud.records['book.' + bookID]; assert.ok(row); row.envelope = row.envelope.replace('"format":1', '"format":2') })
    await phone.device.run()
    lose(place)
    assert.equal(await goOn(phone), 'idle')
    phone.device.move(phone.device.now + 25 * 3600_000)
    await phone.sync()
    const { held } = await status(phone)
    assert.deepEqual([held.format, held.linked, await copies(phone)], [1, 1, []])
  })
  await t.test('another device is still sending', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.') })
    const ipad = new Writer(place.device('ipad', 'ipad', now)), many = Array.from({ length: 230 }, (_, i) => `Chapter ${i}.`)
    await mac.book(day, project => { project.chapters = many.map((text, i) => ({ id: uuid(i + 1), title: '', text })) })
    await mac.sync()
    await ipad.device.turnOn()
    await ipad.sync()
    await mac.addChapters(day, [...many, 'Gemstone.'])
    await mac.sync()
    await mac.device.stop()
    const last = 'chapter.' + uuid(231)
    change(place, cloud => { for (const name of Object.keys(cloud.records)) if (name.startsWith('book.')) delete cloud.records[name] })
    await phone.device.run()
    lose(place)
    // The iPad stops after the first piece. Its manuscript would come with the last.
    assert.equal((await ipad.device.run())?.state, 'zoneLost')
    await press(ipad)
    await ipad.device.ask('kill', { at: 'loop.accepted', n: 1 })
    assert.equal(await ipad.device.run(), undefined)
    assert.equal(await goOn(phone), 'idle')
    assert.ok(inTable(phone, 'sync_import').includes(last))
    assert.deepEqual(await copies(phone), [])
    assert.equal(await goOn(ipad), 'idle')
    await settle(phone, ipad)
    for (const w of [phone, ipad]) assert.equal((await w.chapters()).find(c => c.id === uuid(231))?.text, 'Gemstone.')
  })
})

test('what is deleted after two losses stays deleted', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.\nGemstone.') })
  // The phone never sees this version, only the one made after the first loss.
  await mac.page(day, text => text + '\nThird.')
  await mac.sync()
  lose(place)
  assert.equal(await goOn(mac), 'idle')
  assert.equal((await phone.device.run())?.state, 'otherLibrary')
  await press(phone, 'combine')
  await phone.device.ask('kill', { at: 'loop.fetched' })
  assert.equal(await phone.device.run(), undefined)
  lose(place)
  assert.equal(await goOn(phone), 'idle')
  assert.equal(await goOn(mac), 'idle')
  await settle(mac, phone)
  assert.equal(await phone.text(day), 'First.\nGemstone.\nThird.')
  await mac.page(day, text => text.replace('\nGemstone.', ''))
  await settle(mac, phone)
  for (const w of [mac, phone]) assert.equal(await w.text(day), 'First.\nThird.')
})

test('a page written every day with a newer Wordhoard waits once, not once for each version', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.') })
  for (let i = 0; i < 4; i++) {
    await mac.page(day, text => text + `\nLine ${i}.`)
    await mac.sync()
    change(place, cloud => { const row = cloud.records['day.' + day]; assert.ok(row); row.envelope = row.envelope.replace('"format":1', '"format":2') })
    await phone.sync('update')
  }
  assert.deepEqual([(await status(phone)).held.format, inTable(phone, 'sync_import')], [1, []])
})

/** A new iPhone fetched everything and asked "Combine your writing?". Nobody has answered. */
async function unanswered(t: TestContext) {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  for (const date of ['2027-01-08', '2027-01-09']) await mac.page(date, () => 'Gemstone ' + date)
  await mac.addChapters(day, ['Gemstone chapter.'])
  await mac.device.turnOn()
  await mac.sync()
  await mac.device.stop()
  await phone.page(day, () => 'On the phone.')
  await phone.device.turnOn()
  await phone.sync('ask')
  return { place, mac, phone }
}
test('a new device that hasn’t answered its first question keeps what it had fetched, and asks again', { skip }, async t => {
  for (const loss of losses) for (const choice of ['Combine', 'Not now'] as const) await t.test(`${loss}, ${choice}`, async t => {
    const { place, phone } = await unanswered(t)
    lose(place, loss)
    await phone.sync('zoneLost')
    // There is nothing in iCloud to combine with any more, so nobody asks.
    assert.equal((await status(phone)).question, undefined)
    await press(phone)
    assert.ok(waitsInBackup(phone, 'Gemstone 2027-01-08') && waitsInBackup(phone, 'Gemstone chapter'))
    await phone.sync('ask')
    const { question } = await status(phone)
    assert.deepEqual([question?.kind, question?.kept, question?.cloud, question?.here.days, question?.together.days], ['first', true, { days: 3, books: 1 }, 1, 3])
    assert.equal(await phone.text('2027-01-08'), undefined)
    assert.deepEqual(Object.keys(cloudOf(place).records), [], 'nothing goes up before he has said so')
    if (choice === 'Not now') {
      await phone.device.ask('disable')
      await phone.device.run()
      assert.equal(await phone.text('2027-01-08'), undefined)
      await phone.device.turnOn()
      await phone.sync('ask')
    }
    await answer(phone, { first: 'combine' })
    await phone.sync()
    assert.equal(await phone.text('2027-01-08'), 'Gemstone 2027-01-08')
    assert.equal(await phone.text(day), 'On the phone.')
    assert.equal((await phone.chapters())[0]?.text, 'Gemstone chapter.')
    await phone.sync()
    assert.match(JSON.stringify(cloudOf(place).records), /Gemstone 2027-01-08/)
  })
  await t.test('he says Not now, and opens a file with the same writing', async t => {
    const { place, mac, phone } = await unanswered(t)
    lose(place)
    await phone.sync('zoneLost')
    await press(phone)
    await phone.sync('ask')
    await phone.device.ask('disable')
    assert.deepEqual(await phone.take(await mac.handoff('file')), 0)
    assert.equal(await phone.text('2027-01-08'), 'Gemstone 2027-01-08')
    assert.equal(await phone.text(day), 'On the phone.')
    assert.deepEqual(inTable(phone, 'sync_import'), [])
  })
  await t.test('it says so if two of the others changed the same page', async t => {
    const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), ipad = new Writer(place.device('ipad', 'ipad', now)), phone = new Writer(place.device('phone', 'iphone', now))
    const before = '2027-01-09'
    await mac.page(before, () => 'First.\nSecond.')
    for (const w of [mac, ipad]) { await w.device.turnOn(); await w.sync() }
    await mac.page(before, text => text.replace('Second.', 'Gemstone.'))
    await mac.sync()
    await mac.device.stop()
    await phone.page(day, () => 'On the phone.')
    await phone.device.turnOn()
    await phone.sync('ask')
    lose(place)
    await ipad.page(before, text => text.replace('Second.', 'On the iPad.'))
    assert.equal(await goOn(ipad), 'idle')
    await phone.sync('otherLibrary')
    await press(phone, 'combine')
    await phone.sync('ask')
    assert.equal((await status(phone)).question?.both, 1)
    assert.equal(await goOn(phone), 'idle')
    assert.match(await phone.text(before) ?? '', /Gemstone/)
    assert.match(await phone.text(before) ?? '', /On the iPad/)
  })
  await t.test('a second reset before he answers', async t => {
    const { place, phone } = await unanswered(t)
    for (let i = 0; i < 2; i++) {
      lose(place)
      if (i) await phone.device.ask('pause', { reason: 'zoneLost' })
      else await phone.sync('zoneLost')
      await press(phone)
      await phone.sync('ask')
    }
    await answer(phone, { first: 'combine' })
    await phone.sync()
    assert.equal(await phone.text('2027-01-09'), 'Gemstone 2027-01-09')
  })
})

test('another account: what he agreed to combine comes along, what he didn’t stays in the earlier one', { skip }, async t => {
  await t.test('agreed', async t => {
    const { place, phone } = await waiting(t, 'refused')
    change(place, cloud => { cloud.account = 'b2'; cloud.zone = null; cloud.records = {} })
    await phone.sync('otherAccount')
    await press(phone, 'account')
    assert.ok(waitsInBackup(phone, 'Gemstone'))
    await phone.sync()
    assert.equal(await phone.text(day), 'First.\nGemstone.')
  })
  await t.test('never asked for', async t => {
    const { place, phone } = await unanswered(t), before = cloudOf(place)
    change(place, cloud => { cloud.account = 'b2'; cloud.zone = null; cloud.records = {} })
    await phone.sync('otherAccount')
    assert.equal((await status(phone)).question, undefined)
    await press(phone, 'account')
    assert.ok(waitsInBackup(phone, 'Gemstone chapter'))
    await phone.sync()
    // Nobody signed in here has seen the other person's pages.
    assert.equal(await phone.text('2027-01-08'), undefined)
    assert.doesNotMatch(JSON.stringify(cloudOf(place).records), /Gemstone/)
    assert.match(JSON.stringify(before.records), /Gemstone chapter/)
  })
})

test('what nobody agreed to combine, and iCloud has lost, can still be read under another account', { skip }, async t => {
  for (const pressed of [true, false]) await t.test(pressed ? 'after “Upload it again”' : 'before', async t => {
    const { place, phone } = await unanswered(t)
    lose(place)
    await phone.sync('zoneLost')
    if (pressed) { await press(phone); await phone.sync('ask') }
    change(place, cloud => { cloud.account = 'b2'; cloud.zone = null; delete cloud.loss; cloud.records = {} })
    // The question about the other account comes first, whatever he presses.
    await press(phone)
    assert.equal((await status(phone)).state, 'otherAccount')
    await press(phone, 'account')
    await phone.sync()
    await phone.sync()
    assert.equal(await phone.text('2027-01-08'), undefined)
    assert.doesNotMatch(JSON.stringify(cloudOf(place).records), /Gemstone/)
    assert.deepEqual((await copies(phone)).filter(copy => copy.start?.includes('Gemstone')).map(copy => [copy.name, copy.reason]).sort(),
      [['chapter.' + uuid(1), 'waiting'], ['day.2027-01-08', 'waiting'], ['day.2027-01-09', 'waiting']])
  })
})

test('several devices after the same loss', { skip }, async t => {
  // The iPad and the phone both hold the Mac's last words. Each may be first.
  async function three(t: TestContext) {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.\nSecond.'); await mac.addChapters(day, ['One.']) })
    const ipad = new Writer(place.device('ipad', 'ipad', now))
    await ipad.device.turnOn()
    await ipad.sync()
    await mac.page(day, text => text.replace('Second.', 'Gemstone.'))
    await mac.sync()
    await mac.device.stop()
    return { place, mac, phone, ipad }
  }
  const stopAfterFetching = async (w: Writer) => { await w.device.ask('kill', { at: 'loop.fetched' }); assert.equal(await w.device.run(), undefined) }
  await t.test('both had fetched it, both press', async t => {
    const { place, phone, ipad } = await three(t)
    for (const w of [phone, ipad]) await stopAfterFetching(w)
    lose(place)
    for (const w of [phone, ipad]) assert.equal((await w.device.run())?.state, 'zoneLost')
    for (const w of [phone, ipad]) await press(w)
    for (const w of [phone, ipad, phone]) assert.equal(await goOn(w), 'idle')
    await settle(phone, ipad)
    for (const w of [phone, ipad]) assert.equal(count(await w.text(day), 'Gemstone.'), 1, await w.text(day))
  })
  await t.test('only one had it, and the other was first', async t => {
    const { place, phone, ipad } = await three(t)
    await stopAfterFetching(phone)
    lose(place)
    await ipad.page(day, text => text + '\nOn the iPad.')
    assert.equal(await goOn(ipad), 'idle')
    // The phone meets the iPad's new library before it knows that the old one is gone.
    assert.equal((await phone.device.run())?.state, 'otherLibrary')
    assert.match((await status(phone)).state, /otherLibrary/)
    await press(phone, 'combine')
    assert.equal(await goOn(phone), 'idle')
    await settle(phone, ipad)
    for (const w of [phone, ipad]) for (const words of ['First.', 'Gemstone.', 'On the iPad.']) assert.equal(count(await w.text(day), words), 1, await w.text(day))
  })
  await t.test('the last account of a day comes along as well', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.\nSecond.') })
    const ipad = new Writer(place.device('ipad', 'ipad', now)), later = '2027-01-11', tomorrow = Date.parse(now) + 24 * 3600_000
    await ipad.device.turnOn()
    await ipad.sync()
    // Counted on the day, and taken out after it.
    await mac.page(day, text => text + '\nThree more words.')
    mac.device.move(tomorrow)
    await mac.page(later, () => 'Monday.')
    await mac.page(day, text => text.replace('\nThree more words.', ''))
    await mac.sync()
    await mac.device.stop()
    for (const w of [phone, ipad]) w.device.move(tomorrow + 1)
    await stopAfterFetching(phone)
    lose(place)
    assert.equal(await goOn(ipad), 'idle')
    assert.equal(await goOn(phone), 'idle')
    await settle(phone, ipad)
    // Nothing of this is in the text any more, so only the Mac can have said it.
    for (const w of [phone, ipad]) assert.equal((await w.everything()).entries.find(e => e.date === day)?.count, 5)
  })
  await t.test('the record alone is made anew by another device', async t => {
    const { place, phone, ipad } = await three(t)
    await stopAfterFetching(phone)
    // iCloud loses this one record, and the iPad sends its own again.
    change(place, cloud => { cloud.records['day.' + day] = { deleted: true, seq: ++cloud.seq } as never })
    await ipad.sync()
    await ipad.page(day, text => text + '\nOn the iPad.')
    await ipad.sync()
    assert.ok(cloudOf(place).records['day.' + day]?.envelope)
    await phone.sync()
    await settle(phone, ipad)
    for (const w of [phone, ipad]) assert.match(await w.text(day) ?? '', /Gemstone[^]*On the iPad|On the iPad[^]*Gemstone/)
  })
  await t.test('what couldn’t be combined once is tried again beside the new library', async t => {
    const { place, phone, ipad } = await three(t)
    phone.device.tamper = () => { throw new MergeFailure(['day.' + day]) }
    await phone.device.run()
    phone.device.tamper = undefined
    assert.equal((await status(phone)).held.refused, 1)
    lose(place)
    await ipad.page(day, text => text + '\nOn the iPad.')
    assert.equal(await goOn(ipad), 'idle')
    assert.equal((await phone.device.run())?.state, 'otherLibrary')
    assert.equal(await goOn(phone), 'idle')
    await settle(phone, ipad)
    for (const w of [phone, ipad]) assert.equal(count(await w.text(day), 'Gemstone.'), 1, await w.text(day))
  })
  await t.test('a later version that nobody can read takes nothing away', async t => {
    const { place, phone } = await three(t)
    await stopAfterFetching(phone)
    change(place, cloud => { const row = cloud.records['day.' + day]; assert.ok(row); row.envelope = '{"broken":'; row.seq = ++cloud.seq })
    await phone.device.run()
    lose(place)
    assert.equal((await phone.device.run())?.state, 'zoneLost')
    await press(phone)
    await phone.sync()
    assert.match(await phone.text(day) ?? '', /Gemstone/)
  })
})

test('stopped anywhere after “Upload it again” was pressed, what waited is still there', { skip }, async t => {
  for (const at of ['again.removed', 'again.prepared', 'again.restarted', 'loop.fetched', 'sort', 'apply.documents', 'apply.end', 'outgoing', 'loop.saved', 'accepted'] as const) await t.test(at, async t => {
    const { place, phone } = await waiting(t, 'refused')
    lose(place)
    assert.equal((await phone.device.run())?.state, 'zoneLost')
    await phone.device.ask('kill', { at })
    if (at.startsWith('again.')) assert.equal(await press(phone), undefined)
    else { await press(phone); assert.equal(await phone.device.run(), undefined) }
    assert.equal(await goOn(phone), 'idle')
    await phone.sync()
    assert.equal(await phone.text(day), 'First.\nGemstone.')
    assert.match(JSON.stringify(cloudOf(place).records), /Gemstone/)
  })
})

test('sync turned off and on, and “Combine again”, lose nothing that waits', { skip }, async t => {
  for (const loss of losses) await t.test(loss, async t => {
    const { place, phone } = await waiting(t, 'refused')
    phone.device.tamper = () => { throw new MergeFailure(['day.' + day]) }
    await phone.device.ask('disable')
    lose(place, loss)
    await phone.device.turnOn()
    assert.equal((await phone.device.run())?.state, 'zoneLost')
    // Both can still be read, and the page doesn't say that iCloud has it.
    const versions = (await phone.device.send('GET', '/api/sync/versions/day.' + day)).body as { cloud?: { text: string }, kept?: boolean }
    assert.deepEqual([versions.cloud?.text, versions.kept], ['First.\nGemstone.', true])
    await phone.device.ask('disable')
    await phone.device.turnOn()
    assert.equal((await phone.device.run())?.state, 'zoneLost')
    phone.device.tamper = undefined
    await press(phone, 'combine')
    assert.equal(await goOn(phone), 'idle')
    assert.equal(await phone.text(day), 'First.\nGemstone.')
  })
})

test('a file that waits beside something from iCloud: both stay, in any order', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'First.\nSecond.') })
  phone.device.tamper = () => { throw new MergeFailure(['day.' + day]) }
  await mac.page(day, text => text + '\nIn the file.')
  await phone.take(await mac.handoff('file'))
  await mac.page(day, text => text + '\nGemstone.')
  await mac.sync()
  await mac.device.stop()
  await phone.device.run()
  assert.ok(inTable(phone, 'sync_inbox').includes('day.' + day))
  lose(place)
  assert.equal((await phone.device.run())?.state, 'zoneLost')
  phone.device.tamper = undefined
  await press(phone)
  assert.ok(waitsInBackup(phone, 'Gemstone') && waitsInBackup(phone, 'In the file.'))
  await phone.sync()
  await phone.sync()
  assert.equal(await phone.text(day), 'First.\nSecond.\nIn the file.\nGemstone.')
})

test('a paragraph that was changed before “Upload it again” isn’t there twice', { skip }, async t => {
  const text = 'The rain began at noon and lasted.\nNobody had an umbrella.\nWe ran to the station.'
  const longer = (x: string) => x.replace('lasted', 'lasted for hours'), slower = (x: string) => x.replace('ran', 'walked slowly'), cut = (x: string) => x.replace('\nNobody had an umbrella.', '')
  const cases: [string, string, ((x: string) => string)?, ((x: string) => string)?][] = [['nobody wrote', text], ['on the Mac', longer(text), longer], ['on the phone', longer(text), , longer],
    ['on both, in other paragraphs', slower(longer(text)), longer, slower], ['cut on the Mac', cut(text), cut], ['cut on the phone', cut(text), , cut]]
  for (const [name, result, onMac, onPhone] of cases) await t.test(name, async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => text); await mac.addChapters(day, [text]) })
    lose(place)
    if (onMac) { await mac.page(day, onMac); await mac.chapter(day, uuid(1), onMac) }
    if (onPhone) { await phone.page(day, onPhone); await phone.chapter(day, uuid(1), onPhone) }
    for (const w of [mac, phone, mac]) assert.equal(await goOn(w), 'idle')
    await settle(mac, phone)
    assert.deepEqual([await mac.text(day), (await mac.chapters())[0]?.text], [result, result])
  })
})
