// Clocks that are wrong, journals copied to another computer, and an iCloud
// that changes behind the app's back. All of these once lost or hid writing.
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { recordEdit, recordManuscriptEdit, restoreChapters } from '../src/journal.ts'
import { copiedSource } from '../src/origins.ts'
import { copyHome, skip, world } from './sync-devices.ts'
import { bookID, pair, quiet, settle, uuid, Writer } from './sync-writer.ts'

const day = '2027-01-10', now = '2027-01-10T10:00:00Z', dayLength = 86_400_000
type World = ReturnType<typeof world>
interface Stored { account: string, seq: number, zone: unknown, loss?: string, records: Record<string, { envelope: string, seq: number }> }
function change(place: World, action: (cloud: Stored) => void) {
  const file = join(place.cloud, 'cloud.json'), cloud = JSON.parse(readFileSync(file, 'utf8')) as Stored
  action(cloud)
  writeFileSync(file, JSON.stringify(cloud))
}
const status = async (w: Writer) => (await w.device.send('GET', '/api/sync/status')).body as Record<string, unknown>

/** A new computer set up from a copy of the old one. It gets a name of its own. */
async function copyOf(place: World, old: Writer, name = 'copy') {
  await old.device.stop()
  const other = new Writer(place.device(name, 'mac', now))
  copyHome(old.device.home, other.device.home)
  other.device.move(old.device.now)
  return other
}

test('a clock that is set back doesn’t make a day unreadable', { skip }, async t => {
  for (const [first, second] of [['10:05:40', '10:05:37'], ['10:10:00', '10:02:00'], ['11:00:00', '10:00:00']] as const) await t.test(`${first} to ${second}`, async t => {
    const place = world(t), mac = new Writer(place.device('mac', 'mac', `${day}T${first}Z`)), phone = new Writer(place.device('phone', 'iphone', `${day}T09:00:00Z`))
    await mac.device.turnOn(); await mac.sync(); await phone.device.turnOn(); await phone.sync()
    await phone.page(day, () => 'Early on the phone.'); await phone.sync(); await mac.sync()
    await mac.page(day, text => text + '\nOne two three four five six seven eight.')
    mac.device.move(`${day}T${second}Z`)
    await mac.page(day, () => 'One two.')
    await settle(mac, phone)
    phone.device.move(`${day}T20:00:00Z`)
    await phone.page(day, text => text + '\nThe whole evening, written on the phone.')
    for (const date of ['2027-01-11', '2027-01-12']) {
      for (const w of [mac, phone]) w.device.move(date + 'T09:00:00Z')
      await mac.page(date, () => 'A new day.')
      await settle(phone, mac)
    }
    assert.match(await mac.text(day) ?? '', /whole evening/)
    assert.deepEqual((await status(mac)).unread ?? [], [])
    // The day is still counted by what was written, not by what the clock said.
    assert.equal(await mac.count(day), await phone.count(day))
  })
})

test('a copied journal doesn’t delete again what was put back since', { skip }, async t => {
  const full = 'One.\nTwo paid the rent.\nThree.', cut = 'One.\nThree.'
  for (const more of [false, true]) await t.test(more ? 'cut before the copy, and written in since' : 'cut before the copy', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => full) })
    await mac.page(day, () => cut)
    const copy = await copyOf(place, mac)
    if (more) await copy.page(day, text => text + '\nOn the copy.')
    await mac.sync()
    await mac.page(day, () => full)
    await mac.sync(); await phone.sync()
    await copy.device.turnOn()
    await settle(copy, mac, phone)
    assert.match(await phone.text(day) ?? '', /Two paid/)
    if (more) assert.match(await phone.text(day) ?? '', /On the copy/)
  })
  await t.test('the copy puts it back, and the old computer writes on', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => full) })
    await mac.page(day, () => cut)
    const copy = await copyOf(place, mac)
    await copy.device.turnOn(); await copy.sync()
    await copy.page(day, () => full)
    await copy.sync(); await phone.sync()
    await mac.page(day, text => text + '\nOn the old one.')
    await settle(mac, copy, phone)
    assert.match(await phone.text(day) ?? '', /Two paid/)
    assert.match(await phone.text(day) ?? '', /On the old one/)
  })
  await t.test('an upload without an answer, and many versions since', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => full) })
    await mac.page(day, () => cut)
    place.write('faults', [{ device: 'mac', call: 'save', kind: 'lost' }])
    await mac.sync('offline')
    place.write('faults', [])
    const copy = await copyOf(place, mac)
    await mac.page(day, () => full)
    await mac.sync()
    for (let i = 0; i < 68; i++) { await mac.page(day, text => text + '.'); await mac.sync() }
    await copy.device.turnOn()
    await settle(copy, mac, phone)
    assert.match(await phone.text(day) ?? '', /Two paid/)
  })
  await t.test('a copy of a copy, and a chapter', async t => {
    const { place, mac, phone } = await pair(t, async mac => {
      await mac.page(day, () => 'One.')
      await mac.addChapters(day, ['The bus was late.\nNobody came to the station.\nIt rained.', 'Rain.'])
    })
    await mac.chapter(day, uuid(1), text => text.replace('Nobody came to the station.\n', ''))
    const copy = await copyOf(place, mac)
    await copy.device.ask('enable', { library: await library(place), account: 'a1', writer: crypto.randomUUID() })
    const second = await copyOf(place, copy, 'second')
    await second.chapter(day, uuid(1), text => text + '\nOn the second copy.')
    await mac.sync()
    await mac.chapter(day, uuid(1), text => text.replace('It rained.', 'Nobody came to the station.\nIt rained.'))
    await mac.sync()
    await second.device.turnOn()
    await settle(second, mac, phone)
    // Without a version in common, the chapter is there twice.
    const text = (await phone.chapters()).map(c => c.text).join('\n\n')
    assert.match(text, /Nobody came to the station/)
    assert.match(text, /On the second copy/)
  })
  await t.test('copied before sync was ever on', async t => {
    const place = world(t), mac = new Writer(place.device('mac', 'mac', now))
    await mac.page(day, () => full)
    await mac.page(day, () => cut)
    const copy = await copyOf(place, mac)
    await copy.page(day, text => text + '\nOn the copy.')
    await mac.device.turnOn(); await mac.sync()
    await mac.page(day, () => full)
    await mac.sync()
    await copy.device.turnOn(); await copy.sync('ask')
    await copy.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
    await settle(copy, mac)
    assert.match(await mac.text(day) ?? '', /Two paid/)
    assert.match(await mac.text(day) ?? '', /On the copy/)
  })
  await t.test('with files', async t => {
    const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
    await mac.page(day, () => full)
    await phone.take(await mac.handoff('a'))
    await mac.page(day, () => cut)
    const copy = await copyOf(place, mac)
    await copy.page(day, text => text + '\nOn the copy.')
    await mac.handoff('b')
    await mac.page(day, () => full)
    await phone.take(await mac.handoff('c'))
    await copy.take(await phone.handoff('d'))
    assert.match(await copy.text(day) ?? '', /Two paid/)
    assert.match(await copy.text(day) ?? '', /On the copy/)
  })
  await t.test('with files, and written in between', async t => {
    const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
    await mac.page(day, () => full)
    await phone.take(await mac.handoff('a'))
    await mac.page(day, () => cut)
    const copy = await copyOf(place, mac)
    await mac.page(day, text => text + '\nMore.')
    await phone.take(await mac.handoff('b'))
    await mac.page(day, () => full + '\nMore.')
    await phone.take(await mac.handoff('c'))
    await copy.take(await phone.handoff('d'))
    assert.equal(await copy.text(day), full + '\nMore.')
  })
  // The other way round, a deletion that nobody took back still counts.
  await t.test('what was cut on the copy goes', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => full) })
    const copy = await copyOf(place, mac)
    await copy.device.turnOn(); await copy.sync()
    await copy.page(day, () => cut)
    await settle(copy, mac, phone)
    await mac.page(day, text => text + '\nOn the old one.')
    for (let i = 0; i < 2; i++) for (const w of [mac, copy, phone]) await w.sync()
    for (const w of [mac, copy, phone]) assert.deepEqual([await w.text(day), await w.count(day)], [cut + '\nOn the old one.', 6], w.device.name)
  })
})
async function library(place: World) {
  let id = ''
  change(place, cloud => { id = (JSON.parse(cloud.records.library?.envelope ?? '{}') as { library: string }).library })
  return id
}

test('a computer set up from a full backup knows what it changed since', { skip }, async t => {
  const line = (part: number, i: number) => `Marta crossed the ${['yard', 'mill', 'bridge'][i % 3]} in part ${part}-${i}, and nobody asked her why.`
  const later = (days: number) => new Date(Date.parse(now) + days * dayLength).toISOString()
  for (const days of [3, 45]) for (const first of ['new', 'old']) await t.test(`the ${first} one starts, after ${days} days`, async t => {
    const place = world(t), old = new Writer(place.device('old', 'mac', now)), fresh = new Writer(place.device('fresh', 'mac', now))
    await old.addChapters(day, [1, 2, 3].map(part => Array.from({ length: 6 }, (_, i) => line(part, i)).join('\n')))
    const { body } = await old.device.send('GET', '/api/backup')
    assert.equal((await fresh.device.send('POST', '/api/import', body)).status, 200)
    for (let i = 0; i < days; i++) {
      fresh.device.move(later(i))
      await fresh.chapter(later(i).slice(0, 10), uuid(1), text => text + `\nOn day ${i} the ferry left late.`)
    }
    const today = later(days - 1).slice(0, 10)
    await fresh.chapter(today, uuid(1), text => text.replace(line(1, 4) + '\n', ''))
    await fresh.chapter(today, uuid(2), text => text.replace(line(2, 2), 'Marta turned back.'))
    const written = (await fresh.chapters()).map(c => c.text), order = first === 'new' ? [fresh, old] as const : [old, fresh] as const
    for (const w of order) w.device.move(later(days))
    await order[0].device.turnOn(); await order[0].sync()
    await order[1].device.turnOn(); await order[1].sync('ask')
    await order[1].device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
    await settle(order[1], order[0])
    for (const w of order) assert.deepEqual((await w.chapters()).map(c => c.text), written, w.device.name)
  })
})

test('a full backup on a new computer, and both went on in the same chapter', { skip }, async t => {
  const start = ['Marta crossed the yard.', 'Nobody asked her why.', 'The mill was dark.']
  for (const first of ['new', 'old']) await t.test(`the ${first} one starts`, async t => {
    const place = world(t), old = new Writer(place.device('old', 'mac', now)), fresh = new Writer(place.device('fresh', 'mac', now))
    await old.addChapters(day, [start.join('\n')])
    const { body } = await old.device.send('GET', '/api/backup')
    assert.equal((await fresh.device.send('POST', '/api/import', body)).status, 200)
    await fresh.chapter(day, uuid(1), text => 'On the new one she ran.\n' + text)
    await old.chapter(day, uuid(1), text => text + '\nOn the old one she slept.')
    const order = first === 'new' ? [fresh, old] as const : [old, fresh] as const
    await order[0].device.turnOn(); await order[0].sync()
    await order[1].device.turnOn(); await order[1].sync('ask')
    await order[1].device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
    await settle(order[1], order[0])
    const all = ['On the new one she ran.', ...start, 'On the old one she slept.']
    for (const w of order) {
      const chapters = (await w.chapters()).map(c => c.text)
      if (first === 'new') assert.deepEqual(chapters, [all.join('\n')], w.device.name)
      // The old one kept no original of what it exported, so the chapter can be there twice. Nothing is lost.
      else for (const line of all) assert.ok(chapters.some(text => text.includes(line)), w.device.name + ': ' + line)
    }
  })
})

test('a clock that was a year ahead for one minute hides nothing for a year', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'One.') })
  await mac.page(day, text => text + '\nMeanwhile.')
  await mac.sync()
  // Sent in pieces, and the last piece never came.
  change(place, cloud => {
    const row = cloud.records['day.' + day]
    assert.ok(row)
    row.envelope = JSON.stringify({ ...JSON.parse(row.envelope) as object, group: crypto.randomUUID() })
  })
  const start = phone.device.now
  phone.device.move(start + 365 * dayLength)
  await phone.device.run()
  phone.device.move(start)
  await phone.device.run()
  assert.doesNotMatch(await phone.text(day) ?? '', /Meanwhile/)
  phone.device.move(start + 0.9 * dayLength)
  await phone.device.run()
  assert.doesNotMatch(await phone.text(day) ?? '', /Meanwhile/, 'too early')
  phone.device.move(start + 1.1 * dayLength)
  await phone.device.run()
  assert.match(await phone.text(day) ?? '', /Meanwhile/)
})

test('another account, then the first one again: turning sync on is enough', { skip }, async t => {
  const { place, mac } = await pair(t, async mac => { await mac.page(day, () => 'One.') })
  change(place, cloud => { cloud.account = 'b2' })
  await mac.sync('otherAccount')
  await mac.device.ask('disable')
  change(place, cloud => { cloud.account = 'a1' })
  await mac.device.turnOn()
  await mac.sync()
})

test('a record that went while the app wasn’t told is sent again', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'One.'); await mac.addChapters(day, ['Rain.', 'Snow.']) })
  change(place, cloud => { for (const name of ['day.' + day, 'chapter.' + uuid(2)]) delete cloud.records[name]; cloud.seq++ })
  place.write('faults', [{ device: 'mac', call: 'changes', kind: 'tokenExpired' }])
  await mac.sync()
  place.write('faults', [])
  await mac.sync()
  const third = new Writer(place.device('ipad', 'ipad', now))
  await third.device.turnOn()
  await settle(third, mac, phone)
  assert.equal(await third.text(day), 'One.')
  assert.deepEqual((await third.chapters(bookID)).map(c => c.text), ['Rain.', 'Snow.'])
})

test('a computer set back to an older copy gets its words of that day back in the count too', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'One two.') })
  await mac.device.stop()
  const copy = join(place.folder, 'older'); copyHome(mac.device.home, copy)
  await mac.page(day, text => text + '\nThree four five six.')
  mac.device.move('2027-01-11T09:00:00Z'); phone.device.move('2027-01-11T09:00:00Z')
  await mac.page('2027-01-11', () => 'A new day.')
  assert.equal(await phone.take(await mac.handoff('file')), 0)
  await mac.device.stop()
  rmSync(mac.device.home, { recursive: true, force: true }); copyHome(copy, mac.device.home)
  await mac.sync()
  await settle(phone, mac)
  assert.equal(await mac.text(day), 'One two.\nThree four five six.')
  assert.deepEqual([await mac.count(day), await phone.count(day)], [6, 6])
})

const inDatabase = (w: Writer, sql: string, ...values: string[]) => {
  const db = new DatabaseSync(join(w.device.home, 'journal.sqlite3'))
  try { return db.prepare(sql).all(...values) as Record<string, unknown>[] } finally { db.close() }
}
const held = async (w: Writer) => (await status(w)).held as Record<string, number>
/** Makes the program look a day later, with the other devices still away. */
const later = (w: Writer, days: number) => { w.device.move(w.device.now + days * dayLength) }

test('when half of a change never comes, nothing is deleted because of the half that did', { skip }, async t => {
  const line = 'Nobody came to the station.', full = `One.\n${line}\nThree.`
  await t.test('its last piece was never sent', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => full) })
    await mac.page(day, () => 'One.\nThree.\nMeanwhile.')
    await mac.sync()
    change(place, cloud => {
      const row = cloud.records['day.' + day]
      assert.ok(row)
      row.envelope = JSON.stringify({ ...JSON.parse(row.envelope) as object, group: crypto.randomUUID() })
    })
    await phone.device.run()
    assert.equal(await phone.text(day), full)
    // Settings can say how long it waits at most.
    const { held, until, file } = await status(phone)
    assert.deepEqual([held, until, file], [{ group: 1, linked: 1 }, phone.device.now + dayLength, undefined])
    later(phone, 1.1)
    await phone.device.run()
    for (const words of ['Meanwhile', line]) assert.ok((await phone.text(day))?.includes(words), words)
  })
  await t.test('the chapter it went to can’t be read', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => full); await mac.addChapters(day, ['Rain.', 'Snow.']) })
    // The paragraph moves from the page to a chapter, and something new is on the page.
    await mac.page(day, () => 'One.\nThree.\nMeanwhile.')
    await mac.chapter(day, uuid(2), text => `${text}\n${line}`)
    await mac.sync()
    change(place, cloud => { const row = cloud.records['chapter.' + uuid(2)]; assert.ok(row); row.envelope = 'nothing that can be read' })
    await phone.device.run()
    assert.equal(await phone.text(day), full)
    later(phone, 1.1)
    await phone.device.run()
    for (const words of ['Meanwhile', line]) assert.ok((await phone.text(day))?.includes(words), words)
  })
})

test('while one record can’t be read, what is written every day still arrives after a day', { skip }, async t => {
  const line = 'Nobody came to the station.'
  const { place, mac, phone } = await pair(t, async mac => { await mac.addChapters(day, [`One.\n${line}`, 'Rain.', 'Snow.']) })
  const write = (id: string, change: (text: string) => string) => mac.chapter(new Date(mac.device.now).toISOString().slice(0, 10), id, change)
  await write(uuid(3), text => text + '\nMore snow.')
  await mac.sync()
  change(place, cloud => { const row = cloud.records['chapter.' + uuid(3)]; assert.ok(row); row.envelope = 'nothing that can be read' })
  // A paragraph goes, and from then on something new is written every six hours.
  await write(uuid(1), () => 'One.')
  const written: { word: string, at: number }[] = []
  for (let turn = 0; turn < 14; turn++) {
    const word = `Turn${turn}.`
    await write(uuid(1), text => `${text}\n${word}`)
    written.push({ word, at: mac.device.now })
    await mac.sync()
    await phone.device.run()
    const text = (await phone.chapters()).find(c => c.id === uuid(1))?.text ?? ''
    for (const { word, at } of written) if (phone.device.now - at > dayLength) assert.ok(text.includes(word), `${word} isn’t here after ${(phone.device.now - at) / 3_600_000} hours`)
    // Until then it says that something waits.
    const { held } = await status(phone) as { held: Record<string, number> }
    if (!text.includes(word)) assert.ok(held.linked, JSON.stringify(held))
    for (const who of [mac, phone]) later(who, 1 / 4)
  }
})

// A new chapter, made as the app makes it.
const newChapter = (w: Writer, id: string, text: string) => w.book(new Date(w.device.now).toISOString().slice(0, 10), (project, entry) => {
  restoreChapters(entry, project, [...project.chapters, { id, title: '', text }], w.device.now)
})

test('a new chapter that can’t be read holds back only itself and the list of chapters', { skip }, async t => {
  const line = 'Nobody came to the station.'
  for (const moved of [false, true]) await t.test(moved ? 'with a paragraph of another chapter' : 'with new text', async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.addChapters(day, [`One.\n${line}`, 'Rain.']) })
    if (moved) await mac.chapter(day, uuid(1), () => 'One.')
    await newChapter(mac, uuid(3), moved ? line : 'Snow.')
    await mac.sync()
    let good = ''
    change(place, cloud => { const row = cloud.records['chapter.' + uuid(3)]; assert.ok(row); good = row.envelope; row.envelope = 'nothing that can be read' })
    for (let turn = 0; turn < 6; turn++) {
      const today = new Date(mac.device.now).toISOString().slice(0, 10)
      await mac.page(today, text => `${text}Page${turn}.`)
      await mac.chapter(today, uuid(2), text => `${text}\nTurn${turn}.`)
      await mac.sync()
      await phone.device.run()
      const chapters = await phone.chapters(), { held, stopped } = await status(phone) as { held: Record<string, number>, stopped: { name: string }[] }
      // Whatever lost nothing goes in at once. What was sent with a paragraph
      // that is gone waits for a day, and the paragraph stays.
      if (!moved || turn > 1) {
        assert.match(await phone.text(today) ?? '', new RegExp(`Page${turn}`))
        assert.match(chapters[1]?.text ?? '', new RegExp(`Turn${turn}`))
        assert.deepEqual(held, { damaged: 2 })
      } else assert.ok(held.linked)
      assert.ok(chapters[0]?.text.includes(line))
      assert.deepEqual(stopped.map(s => s.name).sort(), ['book.' + bookID, 'chapter.' + uuid(3)])
      // And the other way.
      await phone.chapter(today, uuid(2), text => `${text}\nPhone${turn}.`)
      await phone.device.run()
      await mac.sync()
      if (!moved || turn > 1) assert.match((await mac.chapters())[1]?.text ?? '', new RegExp(`Phone${turn}`))
      for (const who of [mac, phone]) later(who, 1 / 2)
    }
    change(place, cloud => { const row = cloud.records['chapter.' + uuid(3)]; assert.ok(row); row.envelope = good })
    await settle(phone, mac)
    const texts = (await phone.chapters()).map(c => c.text)
    assert.equal(texts.length, 3)
    assert.ok(texts[2]?.includes(moved ? line : 'Snow.'))
    for (let turn = 0; turn < 6; turn++) for (const word of [`Turn${turn}.`, `Phone${turn}.`]) assert.ok(texts[1]?.includes(word), word)
    assert.deepEqual((await status(phone)).held, {})
  })
})

test('two devices don’t correct today’s copy of a chapter without end', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.addChapters(day, ['One two three.', 'Four.']) })
  const cloud = () => (JSON.parse(readFileSync(join(place.cloud, 'cloud.json'), 'utf8')) as Stored).seq
  await phone.chapter(day, uuid(2), text => text + ' Five.')
  // iCloud doesn't take this chapter, so for the rest of the day the two differ.
  place.write('faults', [{ device: 'mac', call: 'save', kind: 'rejected', data: { names: ['chapter.' + uuid(1)] } }])
  await mac.chapter(day, uuid(1), text => text + ' Written on the Mac.')
  await quiet(mac, phone)
  assert.deepEqual((await phone.chapters()).map(c => c.text), ['One two three.', 'Four. Five.'])
  assert.deepEqual((await mac.chapters()).map(c => c.text), ['One two three. Written on the Mac.', 'Four. Five.'])
  // Both keep the copy that the Mac made of it today, which has its new words.
  const rows = (w: Writer, sql: string) => {
    const db = new DatabaseSync(join(w.device.home, 'journal.sqlite3'))
    try { return (db.prepare(sql).all() as { body: string }[]).map(row => (JSON.parse(row.body) as { text: string }).text) } finally { db.close() }
  }
  for (const w of [mac, phone]) assert.deepEqual(rows(w, 'SELECT body FROM day_drafts ORDER BY chapterId'), ['One two three. Written on the Mac.', 'Four. Five.'], w.device.name)
  // While nobody writes, nothing is sent, and nothing more is kept as replaced.
  const replaced = 'SELECT body FROM sync_copy', before = [cloud(), rows(mac, replaced).length, rows(phone, replaced).length]
  for (let i = 0; i < 3; i++) for (const w of [mac, phone]) await w.sync()
  assert.deepEqual([cloud(), rows(mac, replaced).length, rows(phone, replaced).length], before)
  // The next day iCloud takes it, and both have everything.
  for (const w of [mac, phone]) w.device.move('2027-01-11T09:00:00Z')
  for (const w of [mac, phone]) await w.page('2027-01-11', () => 'A new day.')
  await mac.chapter('2027-01-11', uuid(1), text => text + ' And more.')
  await settle(mac, phone)
  assert.equal((await phone.chapters())[0]?.text, 'One two three. Written on the Mac. And more.')
})

test('a manuscript waits with a chapter that came back and can’t be sent yet', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => {
    await mac.page(day, () => 'The ferry was late.\nNobody came.')
    await mac.addChapters(day, ['One.', 'Two.'])
  })
  // On the iPhone a line goes from the page into the first chapter. The Mac deletes that chapter.
  await phone.book(day, (project, entry) => {
    const [chapter] = project.chapters, line = 'Nobody came.', start = entry.text.indexOf(line)
    assert.ok(chapter)
    const source = copiedSource(entry, start, start + line.length, line), at = chapter.text.length
    recordEdit(entry, entry.text.slice(0, start - 1), phone.device.now, 0, 'deleteByCut', '', { start: start - 1, end: start + line.length })
    recordManuscriptEdit(entry, project, chapter, chapter.text + '\n', phone.device.now, 'insertLineBreak', '\n', 0, { start: at, end: at })
    recordManuscriptEdit(entry, project, chapter, chapter.text + line, phone.device.now, 'insertFromPaste', line, 0, { start: at + 1, end: at + 1, internal: true, ...source })
  })
  await mac.book(day, (project, entry) => { restoreChapters(entry, project, project.chapters.slice(1), mac.device.now) })
  await mac.sync()
  place.write('faults', [{ device: 'phone', call: 'save', kind: 'never' }])
  await phone.sync('offline')
  assert.deepEqual((await phone.chapters()).map(c => c.text), ['One.\nNobody came.', 'Two.'])
  // Before the iPhone can send it, nobody can read the page for a while. The
  // chapter waits for it, and so does the list that names the chapter. Alone, the
  // Mac would take the chapter off again, and the iPhone would put it back, all day.
  await mac.page(day, text => text + '\nRain.')
  await mac.sync()
  let good = ''
  change(place, cloud => { const row = cloud.records['day.' + day]; assert.ok(row); good = row.envelope; row.envelope = 'nothing that can be read'; row.seq = ++cloud.seq })
  await quiet(phone, mac)
  assert.deepEqual([(await mac.chapters()).map(c => c.text), (await phone.chapters()).map(c => c.text)], [['Two.'], ['One.\nNobody came.', 'Two.']])
  change(place, cloud => { const row = cloud.records['day.' + day]; assert.ok(row); row.envelope = good; row.seq = ++cloud.seq })
  await settle(phone, mac)
  assert.deepEqual((await mac.chapters()).map(c => c.text), ['One.\nNobody came.', 'Two.'])
  assert.equal(await mac.text(day), 'The ferry was late.\nRain.')
})

test('a first upload that is still going on isn’t called unreadable', { skip }, async t => {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  await mac.book(day, project => { project.chapters = Array.from({ length: 260 }, (_, i) => ({ id: uuid(i + 1), title: '', text: `Rain ${i}.` })) })
  await mac.device.turnOn()
  // It stops after the first piece. The manuscript itself comes after its chapters.
  await mac.device.ask('kill', { at: 'loop.accepted' })
  assert.equal(await mac.device.run(), undefined)
  await phone.device.turnOn()
  for (const days of [0, 1.1]) {
    later(phone, days)
    await phone.device.run()
    const { held, stopped, until } = await status(phone) as { held: Record<string, number>, stopped?: object[], until?: number }
    assert.ok((held.group ?? 0) > 150, JSON.stringify(held))
    // Without the manuscript they can't go in, so no time is promised.
    assert.deepEqual([Object.keys(held), stopped, until], [['group'], undefined, undefined])
  }
  assert.equal((await phone.chapters()).length, 0)
  later(mac, 1.1)
  await settle(mac, phone)
  assert.equal((await phone.chapters()).length, 260)
  assert.deepEqual((await status(phone)).held, {})
})

test('a wait that is long over doesn’t let in half of the next large upload', { skip }, async t => {
  const line = 'Nobody came to the station.', name = 'day.' + day
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => `One.\n${line}`) })
  const upload = (group?: string) => { change(place, cloud => {
    const row = cloud.records[name]
    assert.ok(row)
    const { group: _, ...rest } = JSON.parse(row.envelope) as { group?: string }
    row.envelope = JSON.stringify({ ...rest, group })
    row.seq = ++cloud.seq
  }) }
  await mac.page(day, text => text + '\nTwo.')
  await mac.sync()
  upload(crypto.randomUUID())
  await phone.device.run()
  assert.deepEqual((await held(phone)).group, 1)
  // The phone is away for two days. Then another upload has just begun, and the
  // paragraph is on its way to a chapter that isn't there yet.
  upload()
  for (const who of [mac, phone]) later(who, 2)
  await mac.page(day, () => 'One.\nTwo.')
  await mac.sync()
  upload(crypto.randomUUID())
  await phone.device.run()
  assert.deepEqual((await held(phone)).group, 1)
  // It ends, and nothing is there twice.
  upload()
  await phone.device.run()
  assert.equal(await phone.text(day), 'One.\nTwo.')
})

test('a manuscript that can’t be read here isn’t replaced by the one in iCloud', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.addChapters(day, ['Rain.', 'Snow.']) })
  await phone.chapter(day, uuid(1), text => text + '\nOnly on the phone.')
  await phone.device.stop()
  const row = () => String(inDatabase(phone, 'SELECT body FROM projects WHERE id=?', bookID)[0]?.body), whole = row()
  const set = (body: string) => { inDatabase(phone, 'UPDATE projects SET body=? WHERE id=? RETURNING id', body, bookID) }
  set(whole.replace('"title"', '"titel"'))
  const damaged = row()
  await mac.chapter(day, uuid(1), text => 'On the Mac.\n' + text)
  await mac.sync()
  await phone.device.run()
  assert.equal(row(), damaged)
  assert.ok((await held(phone)).damaged)
  await phone.device.stop()
  set(whole)
  await settle(phone, mac)
  for (const w of [mac, phone]) assert.equal((await w.chapters())[0]?.text, 'On the Mac.\nRain.\nOnly on the phone.')
})

test('a page that can’t be read here isn’t replaced by the one in iCloud', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'Start.') })
  await phone.page(day, text => text + '\nOnly on the phone.')
  await phone.device.stop()
  const row = () => String(inDatabase(phone, 'SELECT body FROM entries WHERE day=?', day)[0]?.body), whole = row()
  const set = (body: string) => { inDatabase(phone, 'UPDATE entries SET body=? WHERE day=? RETURNING day', body, day) }
  set(whole.replace('"text"', '"txet"'))
  const damaged = row(), { merges } = phone.device
  await mac.page(day, text => 'On the Mac.\n' + text)
  await mac.sync()
  await phone.device.run()
  assert.equal(row(), damaged)
  assert.deepEqual([(await held(phone)).damaged, phone.device.merges], [1, merges])
  await phone.device.stop()
  set(whole)
  await settle(phone, mac)
  for (const w of [mac, phone]) assert.equal(await w.text(day), 'On the Mac.\nStart.\nOnly on the phone.')
})

test('a library that another device made first: what was sent under the old one is forgotten', { skip }, async t => {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  await mac.page(day, () => 'On the Mac.'); await phone.page(day, () => 'On the phone.')
  await phone.device.turnOn()
  place.write('faults', [{ device: 'phone', call: 'save', kind: 'never' }])
  await phone.device.run()
  assert.ok(inDatabase(phone, 'SELECT name FROM sync_sent').length)
  await mac.device.turnOn(); await mac.sync()
  await phone.sync('ask')
  assert.deepEqual(inDatabase(phone, 'SELECT name FROM sync_sent'), [])
  await phone.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
  await settle(phone, mac)
  for (const words of ['On the Mac.', 'On the phone.']) assert.ok((await mac.text(day))?.includes(words))
})

test('words typed after the last file still reach the other device', { skip }, async t => {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  await mac.page(day, () => 'Start.')
  await phone.take(await mac.handoff('start'))
  await mac.page(day, text => text + '\nOn the Mac.'); await phone.page(day, text => 'On the phone.\n' + text)
  const [a, b] = [await mac.handoff('a'), await phone.handoff('b')]
  // Both open the other's file, but the phone was written in once more.
  await phone.page(day, text => 'Later on the phone.\n' + text)
  await phone.take(a); await mac.take(b)
  await mac.take(await phone.handoff('c'))
  assert.equal(await mac.text(day), 'Later on the phone.\nOn the phone.\nStart.\nOn the Mac.')
})

test('a file from somebody else’s iCloud changes nothing', { skip }, async t => {
  const place = world(t), other = world(t), mac = new Writer(place.device('mac', 'mac', now)), theirs = new Writer(other.device('theirs', 'mac', now))
  await mac.page(day, () => 'Mine.'); await theirs.page(day, () => 'Theirs.')
  for (const w of [mac, theirs]) { await w.device.turnOn(); await w.sync() }
  const file = await theirs.handoff('file')
  await assert.rejects(mac.take(file), /otherLibrary/)
  assert.equal(await mac.text(day), 'Mine.')
  assert.deepEqual(inDatabase(mac, 'SELECT name FROM sync_import'), [])
})

test('an old file that was still waiting doesn’t bring back what was deleted since', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'One.\nThree.') })
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  const file = await mac.handoff('file')
  // The app is closed before the page could combine it.
  await phone.device.ask('kill', { at: 'sort' })
  await phone.take(file)
  assert.ok(inDatabase(phone, 'SELECT name FROM sync_import WHERE name=?', 'day.' + day).length)
  await mac.sync()
  await mac.page(day, () => 'One.\nThree.')
  await mac.sync()
  await settle(phone, mac)
  assert.equal(await mac.text(day), 'One.\nThree.')
  assert.deepEqual(inDatabase(phone, 'SELECT name FROM sync_import'), [])
})

/** A pass that starts again if iCloud's copy is gone or another one. */
async function again(w: Writer) {
  for (let i = 0; i < 6; i++) {
    const state = (await w.device.run())?.state
    if (state === 'ask') await w.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
    else if (state === 'zoneLost' || state === 'otherLibrary') await w.device.ask('again', { choice: state === 'zoneLost' ? 'upload' : 'combine' })
    else return state
  }
}
test('iCloud’s copy is deleted and made again: what was put back before stays', { skip }, async t => {
  const full = 'One.\nTwo paid the rent.\nThree.', cut = 'One.\nThree.'
  for (const gone of ['everything', 'only this page']) await t.test(gone, async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'One.\nThree.\nTwo') })
    const ipad = new Writer(place.device('ipad', 'ipad', now))
    await ipad.device.turnOn(); await ipad.sync()
    await mac.device.stop()
    const older = join(place.folder, 'older'); copyHome(mac.device.home, older)
    // The other two learn from files that the paragraph was there, and the iPad also that it went.
    await mac.page(day, () => full)
    const there = await mac.handoff('there')
    await phone.take(there); await ipad.take(there)
    await mac.page(day, () => cut)
    await ipad.take(await mac.handoff('cut'))
    await mac.sync()
    // The Mac is set back and knows nothing of the files. Then he puts the paragraph back.
    await mac.device.stop()
    rmSync(mac.device.home, { recursive: true, force: true }); copyHome(older, mac.device.home)
    await mac.sync()
    assert.equal(await mac.text(day), cut)
    await mac.page(day, () => full)
    change(place, cloud => {
      if (gone === 'everything') { cloud.zone = null; cloud.records = {} }
      else cloud.records['day.' + day] = { deleted: true, seq: cloud.seq + 1 } as never
      cloud.seq++
    })
    for (const w of [mac, phone, ipad, mac, phone]) assert.equal(await again(w), 'idle', w.device.name)
    for (const w of [mac, phone, ipad]) assert.match(await w.text(day) ?? '', /Two paid the rent/, w.device.name)
  })
})

/** iCloud's security is reset: nobody can read what is there, and nothing new goes in. */
const reset = (place: World) => { change(place, cloud => { cloud.zone = null; cloud.loss = 'keychainReset'; cloud.records = {}; cloud.seq++ }) }
const press = (w: Writer) => w.device.ask('again', { choice: 'upload' })
const fault = (place: World, w: Writer, call: string, kind: string, data = {}) => { place.write('faults', [{ device: w.device.name, call, kind, data }]) }
const faultsLeft = (place: World) => (JSON.parse(readFileSync(join(place.cloud, 'faults.json'), 'utf8')) as unknown[]).length
const cloudOf = (place: World) => JSON.parse(readFileSync(join(place.cloud, 'cloud.json'), 'utf8')) as Stored
/** Two devices with different news, neither of them sent before the reset. */
async function afterReset(t: TestContext) {
  const both = await pair(t, async mac => { await mac.page(day, () => 'Start.'); await mac.addChapters(day, ['The bus was late.']) })
  await both.mac.page(day, text => text + '\nOn the Mac.')
  await both.phone.chapter(day, uuid(1), text => text + '\nOn the phone.')
  reset(both.place)
  for (const w of [both.mac, both.phone]) assert.equal((await w.device.run())?.state, 'zoneLost')
  return both
}
async function whole(...writers: Writer[]) {
  for (let i = 0; i < 3; i++) for (const w of writers) assert.equal(await again(w), 'idle', w.device.name)
  await settle(...writers)
  for (const w of writers) {
    assert.equal(await w.text(day), 'Start.\nOn the Mac.')
    assert.equal((await w.chapters())[0]?.text, 'The bus was late.\nOn the phone.')
  }
}

test('after a reset of iCloud’s security, only “Upload it again” deletes the old copy', { skip }, async t => {
  const { place, mac, phone } = await afterReset(t)
  // Nothing else does: another pass, combining, or sync turned off and on.
  await mac.device.ask('again', { choice: 'combine' })
  assert.equal((await mac.device.run())?.state, 'zoneLost')
  await mac.device.ask('disable')
  await mac.device.turnOn()
  assert.equal((await mac.device.run())?.state, 'zoneLost')
  assert.equal(cloudOf(place).loss, 'keychainReset')
  // Signed in to another account, his press changes neither. He is asked first.
  fault(place, mac, 'account', 'other', { account: 'a2' })
  await press(mac)
  assert.equal((await status(mac)).state, 'otherAccount')
  assert.equal(cloudOf(place).loss, 'keychainReset')
  place.write('faults', [])
  await mac.device.ask('resume')
  assert.equal((await mac.device.run())?.state, 'zoneLost')
  await press(mac)
  assert.equal(cloudOf(place).loss, undefined)
  await whole(mac, phone)
})

test('a reset while another device’s copy waits for “Combine again” is noticed', { skip }, async t => {
  const { place, mac, phone } = await afterReset(t)
  await press(mac)
  await mac.sync()
  assert.equal((await phone.device.run())?.state, 'zoneLost')
  await phone.device.ask('pause', { reason: 'otherLibrary' })
  reset(place)
  // "Combine again" can't combine with it, and says so by offering the other button.
  await phone.device.ask('again', { choice: 'combine' })
  assert.equal((await phone.device.run())?.state, 'zoneLost')
  assert.equal(cloudOf(place).loss, 'keychainReset')
  await whole(phone, mac)
})

test('both press “Upload it again” at once, and one deletes what the other has just uploaded', { skip }, async t => {
  for (const [name, writes] of [['before it wrote on', false], ['after it wrote on', true]] as const) await t.test(name, async t => {
    const { place, mac, phone } = await afterReset(t)
    // The phone has heard that nobody can read the copy, and is slow to delete it.
    fault(place, phone, 'between', 'held', { until: 'go' })
    const slow = press(phone)
    while (faultsLeft(place)) await new Promise(done => setTimeout(done, 5))
    await press(mac)
    await mac.sync()
    assert.ok(cloudOf(place).records['day.' + day])
    if (writes) { await mac.addChapters(day, ['The bus was late.', 'New since the reset.']); await mac.sync() }
    writeFileSync(join(place.cloud, 'go'), '')
    await slow
    assert.deepEqual(cloudOf(place).records, {})
    // Both notice, are asked, and have everything.
    await whole(mac, phone)
    if (writes) for (const w of [mac, phone]) assert.equal((await w.chapters())[1]?.text, 'New since the reset.')
  })
})

test('a deletion that arrives late empties iCloud once more, and nothing is lost', { skip }, async t => {
  const { place, mac, phone } = await afterReset(t)
  fault(place, phone, 'delete', 'late')
  await assert.rejects(press(phone), /noReply/)
  await press(mac)
  await mac.sync()
  // Now it arrives, while the Mac holds a save that got no answer.
  await mac.page(day, text => text + '\nLater.')
  fault(place, mac, 'save', 'late')
  assert.equal((await mac.device.run())?.state, 'offline')
  const [first, second] = JSON.parse(readFileSync(join(place.cloud, 'late.json'), 'utf8')) as unknown[]
  place.write('late', [first])
  await mac.device.ask('late')
  assert.deepEqual(cloudOf(place).records, {})
  assert.equal((await mac.device.run())?.state, 'zoneLost')
  await press(phone)
  // The save lands in the new zone, which knows none of its versions.
  place.write('late', [second])
  await mac.device.ask('late')
  await mac.page(day, text => text.replace('\nLater.', ''))
  await whole(phone, mac)
})

test('a piece of an upload that lands in the next zone doesn’t stop sync', { skip }, async t => {
  const { place, mac, phone } = await afterReset(t)
  await press(mac)
  await mac.sync()
  // A new chapter goes out, alone. Meanwhile the phone's deletion arrives and it starts anew.
  await mac.addChapters(day, ['The bus was late.', 'New since the reset.'])
  fault(place, mac, 'save', 'late')
  assert.equal((await mac.device.run())?.state, 'offline')
  const [save] = JSON.parse(readFileSync(join(place.cloud, 'late.json'), 'utf8')) as { items: { tag?: string }[] }[]
  assert.ok(save)
  // Of records that are new, as in the pieces of a large upload.
  save.items = save.items.filter(item => !item.tag)
  assert.ok(save.items.length)
  reset(place)
  await press(phone)
  place.write('late', [save])
  await mac.device.ask('late')
  assert.ok(Object.keys(cloudOf(place).records).length)
  await whole(phone, mac)
  for (const w of [mac, phone]) assert.equal((await w.chapters())[1]?.text, 'New since the reset.')
})

test('“Upload it again” stopped anywhere can be pressed again', { skip }, async t => {
  for (const at of ['again.removed', 'again.prepared', 'again.restarted', 'loop.written', 'loop.saved', 'accepted'] as const) await t.test(at, async t => {
    const { place, mac, phone } = await afterReset(t)
    await mac.device.ask('kill', { at })
    if (at.startsWith('again.')) assert.equal(await press(mac), undefined)
    else { await press(mac); assert.equal(await mac.device.run(), undefined) }
    // Nobody has to say it twice once the journal knows.
    const state = (await mac.device.run())?.state
    assert.equal(state, ['again.removed', 'again.prepared'].includes(at) ? 'zoneLost' : 'idle')
    await whole(at === 'again.prepared' ? phone : mac, mac, phone)
    assert.notEqual(cloudOf(place).zone, null)
  })
  for (const [call, kind] of [['check', 'offline'], ['check', 'noReply'], ['delete', 'never'], ['delete', 'lost'], ['prepare', 'offline'], ['prepare', 'noReply']] as const) await t.test(call + ' ' + kind, async t => {
    const { place, mac, phone } = await afterReset(t)
    fault(place, mac, call, kind)
    await assert.rejects(press(mac), /offline|noReply/)
    assert.equal((await mac.device.run())?.state, 'zoneLost')
    await whole(mac, phone)
  })
})

test('no other reason ever deletes iCloud’s copy', { skip }, async t => {
  const { place, mac } = await pair(t, async mac => { await mac.page(day, () => 'Start.') })
  // The device thinks it is lost, and every answer iCloud can give now is another one.
  const lose = () => mac.device.exchange({ sync: 'pause', reason: 'zoneLost' })
  for (const [kind, data] of [['offline', {}], ['noReply', {}], ['retry', {}], ['signedOut', {}], ['unsupported', {}], ['zoneMissing', { loss: 'notFound' }], ['zoneMissing', { loss: 'deletedByUser' }]] as const) {
    await lose()
    const before = JSON.stringify(cloudOf(place).records)
    fault(place, mac, 'check', kind, data)
    await press(mac).catch(() => {})
    assert.equal(JSON.stringify(cloudOf(place).records), before, kind)
  }
  place.write('faults', [])
  await lose()
  const before = JSON.stringify(cloudOf(place).records)
  await press(mac)
  assert.equal(JSON.stringify(cloudOf(place).records), before)
  await mac.sync()
  for (const loss of ['notFound', 'deletedByUser']) {
    change(place, cloud => { cloud.zone = null; cloud.loss = loss; cloud.records = {} })
    assert.equal((await mac.device.run())?.state, 'zoneLost')
    fault(place, mac, 'delete', 'never')
    await press(mac)
    assert.equal(faultsLeft(place), 1, 'a deletion was sent')
    place.write('faults', [])
    await mac.sync()
  }
})

// History marks a version that was replaced, so it stays for 30 days. The marks
// are rows in the journal file and mean nothing in another one. Wordhoard 1.0.7
// doesn't know them. It could only meet them in a journal file that somebody has
// copied by hand: nothing here carries them from one device to another.
test('a replaced version stays in history through sync, a file and a backup', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(day, () => 'Start.'); await mac.addChapters(day, ['The first draft.']) })
  const marks = (w: Writer) => inDatabase(w, "SELECT name, value FROM settings WHERE name GLOB 'kept:*' ORDER BY name")
  const versions = async (w: Writer, path: string) => {
    const { versions } = (await w.device.send('GET', path + '/revisions/list')).body as { versions: { revision: number }[] }
    return Promise.all(versions.map(async v => JSON.stringify((await w.device.send('GET', `${path}/revisions/${v.revision}`)).body)))
  }
  const page = '/api/entries/' + day, book = '/api/projects/' + bookID
  // As the page sends it for Replace all and for a version he puts back.
  const { entry, projects } = await mac.load(day), [project] = projects
  assert.equal((await mac.device.send('PUT', page, { ...entry, text: 'Other.', keepPrevious: true })).status, 200)
  assert.ok(project)
  assert.equal((await mac.device.send('PUT', book, { ...project, title: 'Snow', activity: { ...(await mac.load(day)).entry }, keepPrevious: true })).status, 200)
  const kept = marks(mac)
  assert.ok(kept.some(row => String(row.name).startsWith('kept:revisions:')) && kept.some(row => String(row.name).startsWith('kept:project_revisions:')), JSON.stringify(kept))
  const check = async (what: string) => {
    const now = marks(mac)
    assert.deepEqual(kept.filter(row => !now.some(other => other.name === row.name && other.value === row.value)), [], what)
    assert.ok((await versions(mac, page)).some(text => text.includes('"Start."')), what)
    assert.ok((await versions(mac, book)).some(text => text.includes('"Rain"')), what)
  }
  // Enough saves to push out a version without a mark.
  for (let i = 0; i < 8; i++) {
    await phone.page(day, text => text + ' More.')
    await phone.chapter(day, uuid(1), text => text + ' And on.')
    await settle(phone, mac)
  }
  await check('sync')
  const files = [await mac.handoff('there'), await phone.handoff('back')]
  await phone.take(files[0]!)
  await mac.take(files[1]!)
  await check('a file')
  const backup = (await phone.device.send('GET', '/api/backup')).body
  for (const w of [mac, phone]) assert.equal((await w.device.send('POST', '/api/import', backup)).status, 200, JSON.stringify(backup).slice(0, 200))
  await settle(phone, mac)
  await check('a backup')
  await mac.device.ask('disable')
  await mac.device.turnOn()
  await settle(phone, mac)
  await check('sync turned off and on')
  // Starting again from nothing, which forgets everything that was agreed.
  change(place, cloud => { cloud.zone = null; cloud.records = {}; cloud.seq++ })
  assert.equal((await mac.device.run())?.state, 'zoneLost')
  await press(mac)
  for (let i = 0; i < 3; i++) for (const w of [mac, phone]) assert.equal(await again(w), 'idle', w.device.name)
  await check('iCloud made again')
  for (const text of [readFileSync(join(place.cloud, 'cloud.json'), 'utf8'), ...files.map(file => readFileSync(file, 'utf8')), JSON.stringify(backup)]) assert.doesNotMatch(text, /kept:/)
})

test('an upload that arrives after iCloud said it was full is still known as our own', { skip }, async t => {
  const added = '\nThe new paragraph.', edits: Record<string, (text: string) => string> = {
    'typed on': text => text + '\nAnd one more.', changed: text => text.replace('new paragraph', 'new, longer paragraph'),
    deleted: text => text.replace(added, ''), replaced: text => text.replace('The new paragraph.', 'Something quite different now.') }
  for (const [how, edit] of Object.entries(edits)) await t.test(how, async t => {
    const { place, mac, phone } = await pair(t, mac => mac.page(day, () => 'One.\nTwo.\nThree.')), fault = (...kinds: string[]) => { place.write('faults', kinds.map(kind => ({ device: 'mac', call: 'save', kind }))) }
    await mac.page(day, text => text + added)
    fault('late', 'late')
    await mac.sync('offline')
    fault('full')
    await mac.sync('full')
    await mac.device.ask('late')
    await mac.page(day, edit)
    const text = await mac.text(day)
    assert.equal((await mac.device.run('manual'))?.state, 'idle')
    await settle(phone, mac)
    assert.deepEqual([await mac.text(day), await phone.text(day)], [text, text])
  })
  await t.test('and one that never went anywhere is forgotten', async t => {
    const { place, mac, phone } = await pair(t, mac => mac.page(day, () => 'One.'))
    for (const word of [' Two.', ' Three.', ' Four.']) {
      await mac.page(day, text => text + word)
      place.write('faults', [{ device: 'mac', call: 'save', kind: 'full' }])
      assert.equal((await mac.device.run('manual'))?.state, 'full')
      assert.deepEqual(inDatabase(mac, 'SELECT name FROM sync_sent'), [])
    }
    assert.equal((await mac.device.run('manual'))?.state, 'idle')
    await settle(phone, mac)
    assert.equal(await phone.text(day), 'One. Two. Three. Four.')
  })
})
