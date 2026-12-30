// A journal that was copied to another Mac, by hand or with a backup, before
// sync was on. Both went on writing. Then sync is turned on on one after the other.
import assert from 'node:assert/strict'
import { join as path } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { copyHome, skip, world } from './sync-devices.ts'
import { settle, uuid, Writer } from './sync-writer.ts'

// In the past: the time of a save comes from this Mac's own clock.
const start = '2026-06-10T10:00:00Z', dayLength = 86_400_000
const line = (name: string) => `${name} walked along the old canal until the lamps went out.`
const lines = ['Ada', 'Bruno', 'Clara', 'Dora', 'Emil'].map(line), back = line('Fanny')

/** Goes on to this day of the story, one minute after whatever came before, and says its date. */
function on(w: Writer, day: number) {
  w.device.move(Math.max(w.device.now + 60_000, Date.parse(start) + day * dayLength))
  return new Date(w.device.now).toISOString().slice(0, 10)
}
type How = 'by hand' | 'with a backup'
async function copyOf(place: ReturnType<typeof world>, old: Writer, name: string, how: How) {
  const other = new Writer(place.device(name, 'mac', start))
  if (how === 'by hand') {
    await old.device.stop()
    copyHome(old.device.home, other.device.home)
  } else {
    const { body } = await old.device.send('GET', '/api/backup')
    assert.equal((await other.device.send('POST', '/api/import', body)).status, 200)
  }
  other.device.move(old.device.now)
  return other
}
async function begin(t: TestContext, how: How, before: (old: Writer) => Promise<void> = async () => {}) {
  const place = world(t), old = new Writer(place.device('old', 'mac', start))
  await old.addChapters(on(old, 0), [lines.join('\n'), 'Another chapter.'])
  await old.chapter(on(old, 1), uuid(1), text => text + '\nThe last common line.')
  await before(old)
  return { place, old, copy: await copyOf(place, old, 'copy', how) }
}
/** The first one uploads everything, and what happens then happens before the second one is asked. */
async function join(first: Writer, second: Writer, day: number, between: () => Promise<void> = async () => {}) {
  for (const w of [first, second]) on(w, day)
  await first.device.turnOn(); await first.sync()
  await between()
  await second.device.turnOn(); await second.sync('ask')
  await second.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
  await settle(second, first)
}
const texts = async (w: Writer) => (await w.chapters()).map(c => c.text)
/** Long afterwards, only the newest versions are left. */
async function forget(w: Writer) {
  await w.device.stop()
  const db = new DatabaseSync(path(w.device.home, 'journal.sqlite3'))
  db.exec('DELETE FROM project_revisions WHERE revision<(SELECT max(revision) FROM project_revisions)')
  db.close()
}
const cut = async (old: Writer) => {
  await old.chapter(on(old, 1), uuid(1), text => text + '\n' + back)
  await old.chapter(on(old, 2), uuid(1), text => text.replace('\n' + back, ''))
}

test('a paragraph that was put back after the copy stays, whoever starts', { skip }, async t => {
  for (const how of ['by hand', 'with a backup'] as const) for (const first of ['old', 'copy'] as const) for (const days of [4, 2])
    await t.test(`${how}, the ${first} one put it back ${days === 2 ? 'on the day of the copy' : 'later'} and starts`, async t => {
      const { old, copy } = await begin(t, how, cut), [a, b] = first === 'old' ? [old, copy] : [copy, old]
      await a.chapter(on(a, days), uuid(1), text => text + '\n' + back)
      await b.chapter(on(b, 5), uuid(1), text => 'Written on the other one.\n' + text)
      await join(a, b, 7)
      const all = (await texts(a)).join('\n')
      for (const text of [...lines, 'The last common line.', back, 'Written on the other one.']) assert.ok(all.includes(text), text)
    })
})

test('a paragraph that was put back stays when the first one writes on before the other joins', { skip }, async t => {
  const { old, copy } = await begin(t, 'by hand', cut)
  await copy.chapter(on(copy, 5), uuid(1), text => 'Written on the other one.\n' + text)
  // Both write on that day, and its copy no longer says that the paragraph came back.
  await copy.chapter(on(copy, 7), uuid(1), text => text + '\nThe same day on the other one.')
  await old.chapter(on(old, 7), uuid(1), text => text + '\n' + back)
  await join(old, copy, 7, async () => {
    await old.chapter(on(old, 7), uuid(1), text => text + '\nAnd one more line.')
    await old.sync()
  })
  const all = (await texts(old)).join('\n')
  for (const text of [...lines, back, 'And one more line.', 'Written on the other one.', 'The same day on the other one.']) assert.ok(all.includes(text), text)
})

test('a journal that came from a backup itself, and was copied by hand later', { skip }, async t => {
  for (const day of [2, 3]) for (const first of ['old', 'copy'] as const) await t.test(`put back on day ${day}, the ${first} one starts`, async t => {
    const place = world(t), before = new Writer(place.device('before', 'mac', start))
    await before.addChapters(on(before, 0), [[...lines, back].join('\n'), 'Another chapter.'])
    on(before, 1)
    const old = await copyOf(place, before, 'old', 'with a backup')
    await old.chapter(on(old, 2), uuid(1), text => text.replace('\n' + back, ''))
    const copy = await copyOf(place, old, 'copy', 'by hand')
    await old.chapter(on(old, day), uuid(1), text => text + '\n' + back)
    await copy.chapter(on(copy, 4), uuid(1), text => 'Written on the copy.\n' + text)
    await (first === 'old' ? join(old, copy, 6) : join(copy, old, 6))
    const all = (await texts(old)).join('\n')
    for (const text of [...lines, back, 'Written on the copy.']) assert.ok(all.includes(text), text)
  })
})

test('a chapter that only one of them wrote in is there once', { skip }, async t => {
  for (const how of ['by hand', 'with a backup'] as const) for (const writes of ['old', 'copy'] as const) for (const first of ['old', 'copy'] as const)
    await t.test(`${how}, the ${writes} one wrote, the ${first} one starts`, async t => {
      const { old, copy } = await begin(t, how, cut), w = writes === 'old' ? old : copy
      await w.chapter(on(w, 3), uuid(1), text => text.replace(lines[1] + '\n', '') + '\nMore.')
      const written = await texts(w)
      await (first === 'old' ? join(old, copy, 6) : join(copy, old, 6))
      for (const each of [old, copy]) assert.deepEqual(await texts(each), written, each.device.name)
    })
})

test('a chapter that both wrote in on different days is there once', { skip }, async t => {
  for (const how of ['by hand', 'with a backup'] as const) for (const first of ['old', 'copy'] as const) for (const later of [false, true])
    await t.test(`${how}, the ${first} one starts${later ? ' long afterwards' : ''}`, async t => {
      const { old, copy } = await begin(t, how, cut)
      await old.chapter(on(old, 3), uuid(1), text => text.replace(lines[1] + '\n', '') + '\nThe end on the old one.')
      await copy.chapter(on(copy, 4), uuid(1), text => 'The start on the copy.\n' + text.replace(lines[3] + '\n', ''))
      const both = [old, copy]
      if (later) for (const day of [20, 22, 24]) for (const [i, w] of both.entries()) await w.chapter(on(w, day + i), uuid(2), text => text + `\nDay ${day + i}.`)
      if (later) for (const w of both) await forget(w)
      await (first === 'old' ? join(old, copy, 30) : join(copy, old, 30))
      const [one, two = '', ...more] = await texts(old)
      assert.deepEqual([one, more], [['The start on the copy.', lines[0], lines[2], lines[4], 'The last common line.', 'The end on the old one.'].join('\n'), []])
      assert.deepEqual(two.split('\n').sort(), ['Another chapter.', ...later ? [20, 21, 22, 23, 24, 25].map(day => `Day ${day}.`) : []])
    })
})

test('sync on, off and on again changes nothing about that', { skip }, async t => {
  const { old, copy } = await begin(t, 'by hand', cut)
  await old.chapter(on(old, 3), uuid(1), text => text + '\nThe end on the old one.')
  await copy.chapter(on(copy, 4), uuid(1), text => 'The start on the copy.\n' + text)
  on(old, 6); on(copy, 6)
  await old.device.turnOn(); await old.sync()
  // It agrees, and is turned off before anything has been combined.
  await copy.device.turnOn(); await copy.sync('ask')
  await copy.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
  await copy.device.ask('disable')
  await copy.chapter(on(copy, 7), uuid(1), text => text + '\nMeanwhile on the copy.')
  on(old, 7)
  await copy.device.turnOn()
  await settle(copy, old)
  assert.deepEqual((await texts(old)).length, 2)
  for (const text of ['The start on the copy.', ...lines, 'The last common line.', 'The end on the old one.', 'Meanwhile on the copy.']) assert.equal((await texts(old))[0]?.split(text).length, 2, text)
})

test('where the two can’t be told apart, both versions stay', { skip }, async t => {
  // Written in on both on the day of the copy, and on the same day later.
  for (const day of [2, 5]) for (const first of ['old', 'copy'] as const) await t.test(`day ${day}, the ${first} one starts`, async t => {
    const { old, copy } = await begin(t, 'by hand', cut)
    await old.chapter(on(old, day), uuid(1), text => text.replace(lines[1] + '\n', '') + '\nThe end on the old one.')
    await copy.chapter(on(copy, day), uuid(1), text => 'The start on the copy.\n' + text + '\n' + back)
    await (first === 'old' ? join(old, copy, 6) : join(copy, old, 6))
    const all = (await texts(old)).join('\n')
    for (const text of [...lines, back, 'The start on the copy.', 'The end on the old one.']) assert.ok(all.includes(text), text)
  })
})
