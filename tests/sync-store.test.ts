// Real stores, the page's own merging and a pretend iCloud. The app is killed
// at each step, and nothing may be missing afterwards.
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { MergeFailure } from '../src/combine.ts'
import { laterDrawings, sharedDrawings } from '../src/icon-names.ts'
import { closeEntry, joinChapters, recordEdit, recordManuscriptEdit, restoreChapters, splitChapter } from '../src/journal.ts'
import { copiedSource } from '../src/origins.ts'
import type { Chapter, Project } from '../src/types.ts'
import { skip } from './sync-devices.ts'
import { mergedWork, type Tamper } from './sync-page.ts'
import { bookID, pair, raise, settle, uuid, Writer } from './sync-writer.ts'

const nine = '2027-01-09', ten = '2027-01-10', eleven = '2027-01-11'

test('worked examples on one page', { skip }, async t => {
  const cases: [string, string, string, string, string, string[]][] = [
    ['A: the same day, both offline', '', 'Rain all morning.', 'Bus to Plovdiv, front seat.', 'Rain all morning.\nBus to Plovdiv, front seat.', []],
    ['B: the same paragraph', 'The train was late.', 'The night train was late.', 'The train never came.', 'The night train was late.\nThe train never came.', ['pair']],
    ['C: neighbouring paragraphs', 'She packed.\nHe slept.', 'She packed twice.\nHe slept.', 'She packed.\nHe slept late.', 'She packed twice.\nHe slept late.', []],
    ['D: added at the end', 'She waited at the station until dark.', 'Mara waited at the station until dark.', 'She waited at the station until dark. Nobody came.',
      'Mara waited at the station until dark. Nobody came.', []],
    ['E: deleted there, edited here', 'She packed.\nHe slept.', '', 'She packed twice.\nHe slept.', 'She packed twice.', ['pair']],
  ]
  for (const [name, base, cloud, here, result, notes] of cases) await t.test(name, async t => {
    const { mac, phone } = await pair(t, async mac => { if (base) await mac.page(ten, () => base) })
    await mac.page(ten, () => cloud)
    await phone.page(ten, () => here)
    await mac.sync()
    await phone.sync()
    const text = await phone.text(ten)
    if (name[0] === 'A') assert.deepEqual(text?.split('\n').filter(Boolean), result.split('\n'))
    else assert.equal(text, result)
    if (notes.length && name[0] !== 'E') assert.deepEqual(await phone.notes(), notes)
    await settle(mac, phone)
    if (name[0] === 'A') assert.equal(await mac.count(ten), 8)
  })
})

test('a paragraph that stands twice, and each device deletes another one of the two', { skip }, async t => {
  const knock = 'Come in.', lamp = 'The boat came in with the lamp still lit.'
  await t.test('it always stood twice', async t => {
    const { mac, phone } = await pair(t, mac => mac.page(ten, () => `He knocked.\n${knock}\nNobody moved.\n${knock}\nThe door opened.`))
    await mac.page(ten, text => text.replace(knock + '\n', ''))
    await phone.page(ten, text => text.replace(`Nobody moved.\n${knock}\n`, 'Nobody moved.\n'))
    await settle(mac, phone)
    assert.equal(await mac.text(ten), `He knocked.\nNobody moved.\n${knock}\nThe door opened.`)
  })
  // Sync makes two of it itself, when both move it to different places.
  for (const where of ['page', 'chapter'] as const) await t.test('moved on both, on a ' + where, async t => {
    const text = `${lamp}\nOne.\nTwo.\nThree.`
    const { mac, phone } = await pair(t, mac => where === 'page' ? mac.page(ten, () => text) : mac.addChapters(ten, [text]))
    const change = (w: Writer, next: (text: string) => string) => where === 'page' ? w.page(ten, next) : w.chapter(ten, uuid(1), next)
    const read = async (w: Writer) => (where === 'page' ? await w.text(ten) : (await w.chapters())[0]?.text) ?? ''
    await change(mac, () => `One.\n${lamp}\nTwo.\nThree.`)
    await change(phone, () => `One.\nTwo.\nThree.\n${lamp}`)
    await settle(mac, phone)
    assert.equal((await read(mac)).split(lamp).length, 3)
    await change(mac, text => text.replace(lamp + '\n', ''))
    await change(phone, text => text.slice(0, text.lastIndexOf('\n')))
    for (const w of [mac, phone]) assert.equal((await read(w)).split(lamp).length, 2)
    await settle(mac, phone)
    assert.equal(await read(mac), `One.\nTwo.\nThree.\n${lamp}`)
  })
})

test('examples G and O: lost replies, and a paragraph put back', { skip }, async t => {
  const start = 'First things first.\nThe bus was late.\nNobody minded.'
  for (const kind of ['lost', 'never', 'late', 'ghost', 'noReply']) await t.test(kind, async t => {
    const { place, mac, phone } = await pair(t, async mac => { await mac.page(ten, () => start) })
    // Cut on the phone, sent without a clear answer, and put back.
    await phone.page(ten, text => text.replace('The bus was late.\n', ''), 'deleteByCut')
    place.write('faults', [{ device: 'phone', call: 'save', kind }])
    await phone.device.run()
    // The Mac sees it if it arrived, and writes a line of its own.
    await mac.device.run()
    await mac.page(ten, text => text + '\nThen it rained.')
    await mac.sync()
    await phone.page(ten, () => start, 'insertFromPaste')
    await phone.sync()
    assert.deepEqual((await phone.text(ten))?.split('\n').filter(Boolean).sort(), [...start.split('\n'), 'Then it rained.'].sort())
    await settle(mac, phone)
  })
})

test('a record that can’t be read by name is not a deleted one', { skip }, async t => {
  const start = 'First things first.\nThe bus was late.\nNobody minded.'
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(ten, () => start) })
  await phone.page(ten, text => text.replace('The bus was late.\n', ''), 'deleteByCut')
  await phone.sync()
  // Put back, saved until the page's history has only that version left, and
  // then sending is refused for a record that can't be looked at.
  await phone.page(ten, () => start, 'insertFromPaste')
  for (let i = 0; i < 8; i++) {
    await phone.page(ten, text => text + ' Or did they?')
    await phone.page(ten, () => start, 'deleteContentBackward')
  }
  const names = ['day.' + ten]
  place.write('faults', [{ device: 'phone', call: 'save', kind: 'changed', data: { names } }, { device: 'phone', call: 'fetch', kind: 'failed', data: { names } }])
  await phone.device.run()
  await settle(mac, phone)
  assert.equal(await phone.text(ten), start)
})

test('an upload that arrived but was reported as refused is still known later', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(ten, () => 'She packed.\nHe slept.') })
  await phone.page(ten, text => text.replace('She', 'Mara'))
  place.write('faults', [{ device: 'phone', call: 'save', kind: 'ghost' }])
  // Stopped before it sees its own upload in iCloud, and then he writes on.
  await phone.device.ask('kill', { at: 'loop.page', n: 2 })
  assert.equal(await phone.device.run(), undefined)
  await phone.page(ten, text => text.replace('Mara', 'Nobody'))
  await phone.sync()
  await settle(mac, phone)
  assert.equal(await mac.text(ten), 'Nobody packed.\nHe slept.')
  assert.deepEqual(await phone.notes(), [])
})

test('examples H, I, J, K and N in a manuscript', { skip }, async t => {
  const texts = ['The bus was late.', 'Rain on the roof.\nSomeone knocked.', 'Morning.']
  const begin = (t: TestContext) => pair(t, mac => mac.addChapters(ten, texts))
  const remove = (writer: Writer, ...ids: number[]) => writer.book(ten, (project, entry) =>
    restoreChapters(entry, project, project.chapters.filter(c => !ids.some(n => c.id === uuid(n))), writer.device.now))
  const lines = async (writer: Writer) => (await writer.chapters()).map(c => c.text)

  await t.test('H: deleted there, edited here', async t => {
    const { mac, phone } = await begin(t)
    await mac.book(ten, () => {})
    await remove(mac, 2)
    await phone.chapter(ten, uuid(2), text => text + '\nNobody was there.')
    await mac.sync()
    await phone.sync()
    assert.deepEqual(await lines(phone), [texts[0], texts[1] + '\nNobody was there.', texts[2]])
    assert.ok((await phone.notes()).includes('returned'))
    await settle(mac, phone)
  })
  await t.test('a deletion nobody disagrees with', async t => {
    const { mac, phone } = await begin(t)
    await remove(mac, 2)
    await settle(mac, phone)
    assert.deepEqual(await lines(phone), [texts[0], texts[2]])
    for (let i = 0; i < 6; i++) await phone.chapter(ten, uuid(1), text => text + ' Again.')
    const copies = (await phone.device.send('GET', '/api/sync/copies')).body.copies as { id: string, name: string }[]
    assert.deepEqual(copies.map(c => c.name), ['chapter.' + uuid(2)])
    const copy = await phone.device.send('GET', '/api/sync/copies/' + copies[0]?.id)
    assert.equal((copy.body.body as Chapter).text, texts[1])
  })
  await t.test('I: joined and edited', async t => {
    const { mac, phone } = await begin(t)
    await phone.book(ten, project => {
      const [left, right] = project.chapters
      if (!left || !right) return
      joinChapters(left, right, ten, project.chapters, project)
      project.chapters.splice(1, 1)
    })
    await mac.chapter(ten, uuid(2), text => text.replace('Someone', 'A stranger'))
    await phone.sync()
    await mac.sync()
    const now = await mac.chapters()
    assert.ok(now.some(c => c.id === uuid(2) && c.text.includes('A stranger knocked.')) && now[0]?.text.includes('Rain on the roof.'))
    await settle(mac, phone)
  })
  await t.test('J: a paragraph moved, then its first chapter edited again', async t => {
    const { mac, phone } = await begin(t)
    await mac.book(ten, (project, entry) => {
      const [first, second] = project.chapters
      if (!first || !second) return
      const text = 'Someone knocked.', at = second.text.indexOf(text), source = { internal: true, ...copiedSource(second, at, at + text.length, text) }
      const cut = second.text.slice(0, at - 1), whole = first.text + '\n' + text
      recordManuscriptEdit(entry, project, second, cut, mac.device.now, 'deleteByCut', '', 0, { start: at - 1, end: second.text.length })
      recordManuscriptEdit(entry, project, first, first.text + '\n', mac.device.now, 'insertLineBreak', '\n', 0, { start: first.text.length, end: first.text.length })
      recordManuscriptEdit(entry, project, first, whole, mac.device.now, 'insertFromPaste', text, 0, { start: first.text.length, end: first.text.length, ...source })
    })
    await mac.sync()
    // The later version of one end arrives with a batch of its own.
    await mac.chapter(ten, uuid(2), text => text + ' All night.')
    await mac.sync()
    const before = await mac.count(ten)
    await phone.sync()
    assert.deepEqual(await lines(phone), [texts[0] + '\nSomeone knocked.', 'Rain on the roof. All night.', texts[2]])
    await settle(mac, phone)
    assert.equal(await phone.count(ten), before)
  })
  await t.test('K: two orders', async t => {
    const { mac, phone } = await begin(t)
    const order = (writer: Writer, ids: number[]) => writer.book(ten, (project, entry) =>
      restoreChapters(entry, project, ids.map(n => project.chapters.find(c => c.id === uuid(n)) ?? { id: uuid(n), title: 'New', text: '' }), writer.device.now))
    await order(mac, [1, 2, 3, 4])
    await order(phone, [3, 1, 2, 5])
    await mac.sync()
    await phone.sync()
    assert.deepEqual((await phone.chapters()).map(c => c.id), [3, 1, 2, 5, 4].map(uuid))
    await settle(mac, phone)
  })
  await t.test('N: the last two chapters', async t => {
    const { mac, phone } = await pair(t, mac => mac.addChapters(ten, texts.slice(0, 2)))
    await remove(mac, 1)
    await mac.sync()
    await remove(phone, 2)
    await phone.sync()
    assert.equal((await phone.chapters()).length, 1)
    assert.deepEqual(await phone.notes(), ['lastChapter'])
    await settle(mac, phone)
  })
  await t.test('split on one device, edited on the other', async t => {
    const { mac, phone } = await begin(t)
    await mac.book(ten, (project, entry) => {
      const chapter = project.chapters[1] ?? raise('chapter'), tail: Chapter = { id: uuid(9), title: '', text: '' }
      splitChapter(chapter, tail, chapter.text.indexOf('Someone'), project, entry)
      project.chapters.splice(2, 0, tail)
    })
    await phone.chapter(ten, uuid(2), text => text.replace('Rain', 'Hail'))
    await mac.sync()
    await phone.sync()
    const all = (await lines(phone)).join('\n')
    for (const line of ['Hail on the roof.', 'Someone knocked.', 'Morning.']) assert.ok(all.includes(line), line)
    await settle(mac, phone)
  })
})

test('example F: opposite choices keep both paragraphs', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.page(ten, () => 'The train was late.') })
  await mac.page(ten, () => 'The night train was late.')
  await phone.page(ten, () => 'The train never came.')
  await mac.sync()
  await phone.sync()
  await settle(mac, phone)
  const both = await mac.text(ten)
  assert.equal(both, 'The night train was late.\nThe train never came.')
  // Each keeps another one while the other device is away.
  const choose = async (writer: Writer, keep: number) => {
    const { entry } = await writer.load(ten), text = both.split('\n')[keep] ?? '', start = keep ? 0 : text.length, end = keep ? both.length - text.length : both.length
    recordEdit(entry, text, writer.device.now, 0, 'deleteByCut', '', { start, end })
    assert.equal((await writer.device.send('PUT', '/api/entries/' + ten, { ...entry, pairs: [] })).status, 200)
  }
  await choose(mac, 0)
  await choose(phone, 1)
  await mac.sync()
  await phone.sync()
  assert.equal(await phone.text(ten), both)
  assert.deepEqual(await phone.notes(), ['pair'])
  await settle(mac, phone)
  // Agreed at last: one of them goes everywhere.
  await choose(phone, 1)
  await settle(phone, mac)
  assert.equal(await mac.text(ten), 'The train never came.')
})

test('killed at every step, nothing is lost and nothing is doubled', { skip }, async t => {
  const applying = ['apply.checked', 'close', 'apply.closed', 'apply.copied', 'apply.documents', 'apply.days', 'apply.settled', 'apply.others', 'apply.end']
  const passing = ['loop.page', 'receive.items', 'receive.token', 'sort', 'loop.fetched', 'loop.combined', 'outgoing', 'loop.written', 'loop.saved', 'accepted', 'loop.accepted']
  for (const point of [...applying, ...passing]) await t.test(point, async t => {
    const { mac, phone } = await pair(t, async mac => {
      await mac.page(nine, () => 'Yesterday was long.')
      await mac.page(ten, () => 'She packed.\nHe slept.')
      await mac.addChapters(ten, ['The bus was late.', 'Rain on the roof.'])
    })
    await settle(mac, phone)
    // Both write, and a day passes, so that a day closes in the middle of it.
    await mac.page(ten, text => text + '\nThen it rained.')
    await mac.chapter(ten, uuid(1), text => text + '\nNobody minded.')
    await phone.page(ten, text => text.replace('She', 'Mara'))
    await phone.chapter(ten, uuid(2), text => text + '\nSomeone knocked.')
    for (const writer of [mac, phone]) writer.device.move('2027-01-11T08:00:00Z')
    await mac.sync()
    const before = await phone.everything()
    await phone.device.ask('kill', { at: point })
    const status = await phone.device.run()
    if (status) throw Error(point + ' was never reached')
    // Started again, the journal is whole: as before, or as after.
    phone.device.start()
    const after = await phone.everything()
    if (applying.includes(point)) assert.deepEqual(after, before, 'half of a merge was stored')
    await phone.page(eleven, () => 'A new day.')
    await settle(phone, mac)
    const texts = [await mac.text(ten), await mac.text(eleven), ...(await mac.chapters()).map(c => c.text)]
    assert.deepEqual(texts.map(text => text?.split('\n').filter(Boolean)), [['Mara packed.', 'He slept.', 'Then it rained.'], ['A new day.'], ['The bus was late.', 'Nobody minded.'],
      ['Rain on the roof.', 'Someone knocked.']])
    // 2 + 2 + 3, 4 + 2 and 4 + 2 words, all written on the 10th, and "She": the
    // Mac had closed the day before it heard that the word was gone.
    assert.equal(await mac.count(ten), 20)
    const { entries } = await mac.everything()
    assert.ok(entries.find(e => e.date === ten)?.survivors)
  })
})

test('words deleted in the save that closes the day count on no device', { skip }, async t => {
  // The page turns after midnight, and one save brings both the deletion and the end of the day.
  const last = async (w: Writer, where: string, change: (text: string) => string) => {
    const { entry, projects } = await w.load(ten), book = projects[0], doc = where === 'page' ? entry : book?.chapters[0]
    if (!doc || !book) return raise('no text')
    const text = change(doc.text)
    w.type(doc, text, '', (now, start, end, insert) => where === 'page' ? recordEdit(entry, text, now, 0, 'deleteContentBackward', insert, { start, end }) :
      recordManuscriptEdit(entry, book, book.chapters[0] ?? raise('no chapter'), text, now, 'deleteContentBackward', insert, 0, { start, end }))
    closeEntry(entry, projects)
    const { status, body } = where === 'page' ? await w.device.send('PUT', '/api/entries/' + ten, entry) :
      await w.device.send('PUT', '/api/projects/' + bookID, { ...book, activity: entry, editedChapters: [uuid(1)] })
    assert.equal(status, 200, JSON.stringify(body))
  }
  for (const where of ['page', 'chapter']) for (const turned of ['', 'mac', 'phone']) await t.test(`${where}, ${turned || 'no'} page turned`, async t => {
    const { mac, phone } = await pair(t, async mac => { await mac.page(ten, () => 'She packed.'); await mac.addChapters(ten, ['The bus was late.']) })
    const more = (w: Writer, line: string) => where === 'page' ? w.page(ten, text => text + line) : w.chapter(ten, uuid(1), text => text + line)
    await more(mac, '\nThen it rained for an hour.')
    await settle(mac, phone)
    await more(phone, '\nNobody minded.')
    await settle(phone, mac)
    for (const w of [mac, phone]) w.device.move('2027-01-11T00:01:00Z')
    if (turned === 'phone') { await phone.page(eleven, () => 'A new day.'); await phone.sync() }
    await last(mac, where, text => text.replace(' for an hour', ''))
    if (turned === 'mac') await mac.page(eleven, () => 'A new day.')
    await settle(mac, phone)
    // 2 + 4 + 3 + 2 words. The three that were deleted count nowhere.
    for (const w of [mac, phone]) assert.equal(await w.count(ten), 11, w.device.name)
    for (const w of [mac, phone]) w.device.move('2027-01-12T08:00:00Z')
    await phone.page('2027-01-12', () => 'Another one.')
    await settle(phone, mac)
    for (const w of [mac, phone]) assert.equal(await w.count(ten), 11, w.device.name)
  })
})

test('typing goes on during a merge, and the merge is done again', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.page(ten, () => 'She packed.\nHe slept.') })
  await mac.page(ten, text => text + '\nThen it rained.')
  await mac.sync()
  // The save lands between the page's look and its answer.
  let once = true
  phone.device.tamper = () => {}
  const send = phone.device.send
  phone.device.send = async (method, path, body) => {
    if (once && path === '/api/sync/apply') {
      once = false
      await phone.page(ten, text => text.replace('She', 'Mara'))
    }
    return send(method, path, body)
  }
  await phone.device.run()
  assert.equal(once, false)
  await settle(phone, mac)
  assert.equal(await mac.text(ten), 'Mara packed.\nHe slept.\nThen it rained.')
})

test('a merge that drops a line is refused, and both versions stay', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.page(ten, () => 'She packed.\nHe slept.') })
  await mac.page(ten, text => text + '\nThen it rained.')
  await phone.page(ten, text => text.replace('She', 'Mara'))
  await mac.sync()
  phone.device.tamper = ({ entries }) => {
    const page = entries.find(e => e.date === ten)
    if (page) recordEdit(page, page.text.replace('\nThen it rained.', ''), phone.device.now, 0, 'deleteByCut', '', { start: page.text.indexOf('\nThen'), end: page.text.length })
  }
  await phone.sync('refused')
  assert.equal(await phone.text(ten), 'Mara packed.\nHe slept.')
  assert.equal(await mac.text(ten), 'She packed.\nHe slept.\nThen it rained.')
  // The rest goes on, and a later version gets another try.
  phone.device.tamper = undefined
  await phone.page(nine, () => 'Yesterday was long.')
  await phone.sync('refused')
  await phone.page(ten, text => text + ' Late.')
  await settle(phone, mac)
  assert.equal(await mac.text(ten), 'Mara packed.\nHe slept. Late.\nThen it rained.')
})

// ---- One that can't be combined

const dates = Array.from({ length: 9 }, (_, i) => '2027-01-0' + (i + 1))
/** Nine pages and a manuscript that the phone has too, all changed on the Mac and sent in one go. */
async function evening(t: TestContext) {
  const { place, mac, phone } = await pair(t, async mac => {
    await mac.addChapters(ten, ['The bus was late.', 'Rain.'])
    for (const day of dates) await mac.page(day, () => 'Page of ' + day)
  })
  for (const day of dates) await mac.page(day, text => text + '\nMore.')
  await mac.chapter(ten, uuid(1), text => text + ' Again.')
  await mac.chapter(ten, uuid(2), text => text + ' Again.')
  // The phone has something new to send, whatever happens.
  await phone.page(ten, () => 'Written on the phone.')
  await mac.sync()
  const arrived = async () => [...(await phone.everything()).entries.filter(e => e.text.endsWith('\nMore.')).map(e => e.date),
    ...(await phone.chapters()).filter(c => c.text.endsWith(' Again.')).map(c => c.id)]
  const stopped = async () => (await phone.device.send('GET', '/api/sync/status')).body.stopped as { name: string, why: string }[] | undefined
  return { place, mac, phone, arrived, stopped }
}
/** What a page does that can't cope with one of these documents. */
const chokes = (names: string[], named: boolean) => ({ entries, projects }: Tamper) => {
  const day = entries.find(e => names.includes(e.date) && e.text.endsWith('\nMore.')), chapter = projects.flatMap(p => p.chapters).find(c => names.includes(c.id) && c.text.endsWith(' Again.'))
  if (named && (day || chapter)) throw new MergeFailure([...day ? ['day.' + day.date] : [], ...chapter ? ['chapter.' + chapter.id] : []])
  if (day || chapter) throw Error('unexpected')
}

test('one document that can’t be combined holds back no other', { skip }, async t => {
  const all = [...dates, uuid(1), uuid(2)], bad = '2027-01-05'
  const cases: Record<string, [string[], (body: Tamper) => void]> = {
    'the page names it': [[bad], chokes([bad], true)],
    'the page only fails': [[bad], chokes([bad], false)],
    'three of them': [['2027-01-02', '2027-01-03', uuid(2)], chokes(['2027-01-02', '2027-01-03', uuid(2)], false)],
    'a chapter': [[uuid(1)], chokes([uuid(1)], true)],
    'the store finds a page invalid': [[bad], ({ entries }) => { const page = entries.find(e => e.date === bad); if (page?.text.endsWith('More.')) page.text += ' and more than its runs' }],
    'the store finds a page too large': [[bad], ({ entries }) => { const page = entries.find(e => e.date === bad); if (page?.text.endsWith('More.')) page.text = 'x'.repeat(3_000_000) }],
    'the store finds a chapter invalid': [[uuid(2)], ({ projects }) => { for (const c of projects.flatMap(p => p.chapters)) if (c.id === uuid(2) && c.text.endsWith('Again.')) c.text += ' and more' }],
    // Nothing says which one it is.
    'a list that is none': [[bad], body => { if (body.entries.some(e => e.date === bad && e.text.endsWith('More.'))) Object.assign(body, { notes: 5 }) }],
  }
  for (const [name, [held, tamper]] of Object.entries(cases)) await t.test(name, async t => {
    const { mac, phone, arrived, stopped } = await evening(t)
    phone.device.tamper = tamper
    phone.device.merges = 0
    await phone.sync(name.includes('large') ? 'idle' : 'refused')
    assert.ok(phone.device.merges < 30, `${phone.device.merges} merges`)
    assert.deepEqual(await arrived(), all.filter(key => !held.includes(key)), 'arrived')
    assert.deepEqual((await stopped())?.map(row => row.name), held.map(key => key.length === 10 ? 'day.' + key : 'chapter.' + key).sort())
    // Its own version is as it was, and what was written here is not kept back.
    for (const key of held.filter(key => key.length === 10)) assert.equal(await phone.text(key), 'Page of ' + key)
    await mac.sync()
    assert.equal(await mac.text(ten), 'Written on the phone.')
    // Asked again, nothing more is tried.
    phone.device.merges = 0
    await phone.device.run()
    assert.equal(phone.device.merges, 0)
    // A day later it is, and an app that can do it brings it in.
    phone.device.tamper = undefined
    phone.device.move(phone.device.now + 25 * 3_600_000)
    mac.device.move(phone.device.now)
    await settle(phone, mac)
    assert.deepEqual(await arrived(), all)
    assert.equal(await stopped(), undefined)
    assert.deepEqual(await phone.notes(), [])
  })
})

test('a paragraph that went to a document put aside stays until it can come too', { skip }, async t => {
  const line = 'The bus was late.'
  for (const typed of [true, false]) await t.test(typed ? 'with word addresses' : 'without', async t => {
    const { mac, phone } = await pair(t, async mac => {
      await mac.page('2027-01-07', () => 'Nothing.')
      await mac.page(nine, () => `First.\n${line}\nLast.`, typed ? 'insertText' : 'insertFromPaste')
      await mac.page(ten, () => 'Today.')
    })
    const { entry: from, days } = await mac.load(nine), to = days.get(ten) ?? raise(ten)
    const start = from.text.indexOf(line), end = start + line.length + 1, source = { internal: true, ...copiedSource(from, start, end - 1, line) }
    recordEdit(from, from.text.slice(0, start) + from.text.slice(end), mac.device.now, 0, 'deleteByCut', '', { start, end })
    recordEdit(to, to.text + '\n', mac.device.now, 0, 'insertLineBreak', '\n', { start: to.text.length, end: to.text.length })
    recordEdit(to, to.text + line, mac.device.now, 0, 'insertFromPaste', line, { start: to.text.length, end: to.text.length, ...(typed && source) })
    for (const page of [from, to]) assert.equal((await mac.device.send('PUT', '/api/entries/' + page.date, page)).status, 200)
    await mac.page('2027-01-07', text => text + '\nMore.')
    await mac.sync()
    phone.device.tamper = ({ entries }) => { if (entries.some(e => e.date === ten && e.text.includes(line))) throw new MergeFailure(['day.' + ten]) }
    await phone.sync('refused')
    assert.equal(await phone.text('2027-01-07'), 'Nothing.\nMore.')
    assert.equal(await phone.text(nine), `First.\n${line}\nLast.`)
    phone.device.tamper = undefined
    await phone.page(ten, text => 'Early.\n' + text)
    await settle(phone, mac)
    assert.equal(await phone.text(nine), 'First.\nLast.')
    assert.equal(await phone.text(ten), 'Early.\nToday.\n' + line)
  })
})

test('a full disk puts nothing aside', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.page(nine, () => 'Rain.') })
  await mac.page(nine, text => text + ' Fog.')
  await mac.sync()
  phone.device.onMerge = () => { chmodSync(join(phone.device.home, 'journal.sqlite3'), 0o400) }
  const status = await phone.device.run()
  phone.device.onMerge = undefined
  chmodSync(join(phone.device.home, 'journal.sqlite3'), 0o600)
  assert.equal(status?.state, 'waiting')
  await settle(phone, mac)
  assert.equal(await phone.text(nine), 'Rain. Fog.')
})

test('a journal put back from an older copy gets its writing back', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => { await mac.page(ten, () => 'She packed.') })
  const { copyFile, rm } = await import('node:fs/promises')
  const file = join(phone.device.home, 'journal.sqlite3'), copy = join(place.folder, 'copy.sqlite3')
  await phone.page(ten, text => text + '\nHe slept.')
  await phone.sync()
  await phone.device.stop()
  await copyFile(file, copy)
  await phone.page(ten, text => text.replace('\nHe slept.', ''), 'deleteByCut')
  await phone.sync()
  await phone.page(ten, text => text + '\nHe slept.')
  await phone.page(ten, text => text + '\nThen it rained.')
  await settle(phone, mac)
  await phone.device.stop()
  await rm(file, { force: true, recursive: true })
  await copyFile(copy, file)
  await phone.sync()
  await settle(phone, mac)
  assert.deepEqual((await phone.text(ten))?.split('\n'), ['She packed.', 'He slept.', 'Then it rained.'])
  assert.equal(await phone.count(ten), 7)
})

test('the icon and the mark for scene breaks travel with a manuscript', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => {
    await mac.addChapters(ten, ['The bus was late.'])
    await mac.book(ten, project => { Object.assign(project, { icon: 'sheep', sceneBreak: '👨‍👩‍👧‍👦' }) })
  })
  const look = async (writer: Writer) => (await writer.everything()).projects.map(p => [p.icon, p.sceneBreak])
  assert.deepEqual(await look(phone), [['sheep', '👨‍👩‍👧‍👦']])
  // One changed on each device, while a chapter is written in.
  await mac.book(ten, project => { project.icon = 'a-newer-icon' })
  await phone.book(ten, project => { project.sceneBreak = 'blank' })
  await phone.chapter(ten, uuid(1), text => text + ' Again.')
  await settle(mac, phone)
  assert.deepEqual(await look(mac), [['a-newer-icon', 'blank']])
  assert.equal((await mac.chapters())[0]?.text, 'The bus was late. Again.')
  // Taken away on one, it goes from both.
  await mac.book(ten, project => { delete project.icon; delete project.sceneBreak })
  await settle(mac, phone)
  assert.deepEqual(await look(phone), [[undefined, undefined]])
  assert.deepEqual(await phone.notes(), [])
})

test('an icon from another device leaves the Library in its order', { skip }, async t => {
  const other = uuid(90)
  const { mac, phone } = await pair(t, async mac => {
    await mac.addChapters(ten, ['The bus was late.'])
    await mac.book(ten, project => { project.title = 'Snow'; project.chapters = [{ id: uuid(91), title: '', text: '' }] }, other)
  })
  // On the phone the older manuscript comes first, as it was written in last.
  await phone.chapter(ten, uuid(1), text => text + ' Again.')
  await settle(mac, phone)
  const [macs, phones] = [await mac.library(), await phone.library()]
  assert.deepEqual([macs, phones].map(list => list.map(p => p.id)), [[bookID, other], [bookID, other]])
  for (const look of [{ icon: 'lighthouse' }, { icon: 'a-newer-icon' }, { sceneBreak: '🐑' }, { icon: undefined, sceneBreak: undefined }]) {
    await mac.look(look, other)
    await settle(mac, phone)
    assert.deepEqual(await mac.library(), macs.with(1, { ...macs[1] ?? raise('Snow'), icon: look.icon ?? (look.sceneBreak && 'a-newer-icon') }))
    assert.deepEqual(await phone.library(), phones.with(1, { ...phones[1] ?? raise('Snow'), icon: look.icon ?? (look.sceneBreak && 'a-newer-icon') }))
  }
  // The same icon chosen on both is no news either.
  for (const writer of [mac, phone]) await writer.look({ icon: 'ghost' }, other)
  await settle(mac, phone)
  assert.deepEqual((await phone.library()).map(p => p.updatedAt), phones.map(p => p.updatedAt))
  // A new title is, also together with an icon.
  await mac.book(ten, project => { Object.assign(project, { icon: 'cat', title: 'Snow in May' }) }, other)
  await settle(mac, phone)
  assert.deepEqual((await phone.library()).map(p => [p.id, p.icon]), [[other, 'cat'], [bookID, undefined]])
})

test('two icons chosen at the same time become one, whichever device goes first', { skip }, async t => {
  for (const [macs, phones] of [['sheep', 'lighthouse'], ['a-newer-icon', 'zap'], ['zap', 'x'.repeat(40)], [undefined, 'a-newer-icon'], ['a-newer-icon', undefined]] as const) {
    const { mac, phone } = await pair(t, async mac => {
      await mac.addChapters(ten, ['The bus was late.'])
      await mac.look({ icon: 'feather' })
    })
    await mac.look({ icon: macs })
    await phone.look({ icon: phones })
    await phone.sync()
    await settle(mac, phone)
    const [chosen] = (await mac.library()).map(p => p.icon)
    assert.deepEqual([chosen, ...(await phone.library()).map(p => p.icon)], [phones, phones])
    assert.deepEqual([await mac.notes(), await phone.notes()], [[], []])
    // The other one is still in the versions, and can be chosen again.
    await mac.look({ icon: macs })
    await settle(mac, phone)
    assert.deepEqual((await phone.library()).map(p => p.icon), [macs])
  }
})

test('an icon from a later version of the app is kept through every step and sent back', { skip }, async t => {
  const later = 'moon-over-9-hills'
  const { place, mac, phone } = await pair(t, async mac => {
    await mac.addChapters(ten, ['The bus was late.'])
    await mac.look({ icon: later })
  })
  const icons = async (...writers: Writer[]) => (await Promise.all(writers.map(w => w.library()))).flat().map(p => p.icon)
  assert.ok(!laterDrawings.has(later) && !sharedDrawings.has(later))
  // Saved here with new words, and merged with a scene break and words from there.
  await phone.chapter(ten, uuid(1), text => text + ' Again.')
  await mac.look({ sceneBreak: '⁂' })
  await mac.addChapters(ten, ['The bus was late.', 'Rain.'])
  await settle(mac, phone)
  assert.deepEqual(await icons(mac, phone), [later, later])
  // Out of a backup, and out of a file, into journals that never had it.
  const backup = (await phone.device.send('GET', '/api/backup')).body, fresh = new Writer(place.device('fresh', 'ipad', '2027-01-10T10:00:00Z'))
  assert.equal((await fresh.device.send('POST', '/api/import', backup)).status, 200)
  const file = await phone.handoff('all.wordhoard'), ipad = new Writer(place.device('ipad', 'ipad', '2027-01-10T10:00:00Z'))
  await ipad.take(file)
  assert.deepEqual(await icons(fresh, ipad), [later, later])
  // An earlier version is put back, as the page does it.
  await phone.look({ icon: 'cat' })
  await settle(phone, mac)
  const { body } = await mac.device.send('GET', `/api/projects/${bookID}/revisions`), old = (body.projects as Project[]).find(p => p.icon === later) ?? raise(later)
  await mac.look({ icon: old.icon })
  await settle(mac, phone)
  assert.deepEqual(await icons(mac, phone), [later, later])
  assert.ok(readFileSync(join(place.cloud, 'cloud.json'), 'utf8').includes(later))
})

test('an older copy is put back, and chapters were deleted or came back since', { skip }, async t => {
  const texts = ['The bus was late.', 'Rain on the roof.', 'Morning.']
  const remove = (writer: Writer) => writer.book(ten, (project, entry) =>
    restoreChapters(entry, project, project.chapters.filter(c => c.id !== uuid(2)), writer.device.now))
  const again = async (writer: Writer, folder: string, change: () => Promise<void>) => {
    const file = join(writer.device.home, 'journal.sqlite3'), copy = join(folder, 'copy.sqlite3')
    await writer.device.stop()
    copyFileSync(file, copy)
    await change()
    await writer.device.stop()
    copyFileSync(copy, file)
  }
  await t.test('deleted since, and written in here', async t => {
    const { place, mac, phone } = await pair(t, mac => mac.addChapters(ten, texts))
    await again(phone, place.folder, async () => {
      await phone.chapter(ten, uuid(2), text => text + '\nSomeone knocked.')
      await phone.sync()
      await mac.sync()
      await remove(mac)
      await mac.sync()
    })
    await phone.chapter(ten, uuid(2), text => text + '\nNobody was there.')
    await phone.sync()
    await settle(mac, phone)
    assert.deepEqual((await mac.chapters()).map(c => c.text).sort(), [texts[2], texts[1] + '\nNobody was there.', texts[0]].sort())
  })
  await t.test('deleted here, and back since', async t => {
    const { place, mac, phone } = await pair(t, mac => mac.addChapters(ten, texts))
    await remove(phone)
    await again(phone, place.folder, async () => {
      await phone.sync()
      await mac.chapter(ten, uuid(2), () => 'Hail on the roof.')
      await mac.sync()
      await phone.sync()
      await phone.chapter(ten, uuid(2), text => text + '\nSomeone knocked.')
      await phone.sync()
    })
    await phone.sync()
    await settle(mac, phone)
    assert.ok((await phone.chapters()).some(c => c.text === 'Hail on the roof.\nSomeone knocked.'))
  })
  await t.test('twice, and the chapter kept beside the other was written in since', async t => {
    const { place, mac, phone } = await pair(t, mac => mac.addChapters(ten, texts))
    await again(phone, place.folder, async () => {
      await phone.chapter(ten, uuid(2), text => text + '\nSomeone knocked.')
      await phone.sync()
    })
    await phone.chapter(ten, uuid(2), text => text + '\nNobody was there.')
    await again(phone, place.folder, async () => {
      await phone.sync()
      await mac.sync()
      const beside = (await mac.chapters()).find(c => c.text.endsWith('Nobody was there.')) ?? raise('chapter')
      assert.notEqual(beside.id, uuid(2))
      await mac.chapter(ten, beside.id, text => text + ' Only fog.')
      await mac.sync()
    })
    await phone.sync()
    await settle(mac, phone)
    const all = (await phone.chapters()).map(c => c.text).join('\n')
    for (const line of ['Someone knocked.', 'Nobody was there. Only fog.']) assert.ok(all.includes(line), all)
  })
})

test('writing that is held back counts as waiting', { skip }, async t => {
  const { mac, phone } = await pair(t, mac => mac.addChapters(ten, ['The bus was late.', 'Rain on the roof.']))
  // It is the 11th for the Mac already. The phone takes that in tomorrow.
  mac.device.move('2027-01-11T00:10:00Z')
  await mac.chapter(eleven, uuid(1), text => text + '\nNobody minded.')
  await mac.sync()
  await phone.sync()
  await phone.chapter(ten, uuid(1), text => text + '\nSomeone knocked.')
  await phone.sync()
  const status = async () => (await phone.device.send('GET', '/api/sync/status')).body as { waiting: number }
  assert.ok((await status()).waiting > 0)
  phone.device.move('2027-01-11T08:00:00Z')
  await settle(phone, mac)
  assert.equal((await status()).waiting, 0)
  assert.deepEqual((await mac.chapters())[0]?.text.split('\n').sort(), ['Nobody minded.', 'Someone knocked.', 'The bus was late.'])
})

test('a day is counted once, wherever it is written and closed', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.page(ten, () => 'one two three four five') })
  await phone.page(ten, text => text + '\nsix seven eight')
  await phone.addChapters(ten, ['nine ten'])
  await settle(phone, mac)
  assert.equal(await mac.count(ten), 10)
  // Example 2: a later cut takes the words away everywhere.
  await mac.page(ten, text => text.replace('two ', ''), 'deleteByCut')
  await settle(mac, phone)
  assert.equal(await phone.count(ten), 9)
  // Example 3: written on the phone at night, seen after the Mac has closed the day.
  await phone.page(ten, text => text + '\neleven twelve')
  for (const writer of [mac, phone]) writer.device.move('2027-01-11T08:00:00Z')
  await mac.page(eleven, () => 'A new day.')
  assert.equal(await mac.count(ten), 9)
  await settle(phone, mac)
  assert.equal(await mac.count(ten), 11)
  const minutes = (await mac.everything()).entries.find(e => e.date === ten)?.activeMs
  for (let i = 0; i < 10; i++) { await mac.sync(); await phone.sync() }
  assert.equal((await phone.everything()).entries.find(e => e.date === ten)?.activeMs, minutes)
})

// Every address of the store, with one real answer for each. The website's
// store is held to the same files. UPDATE_FIXTURES=1 writes them again.
test('the page’s addresses answer as in the fixtures', { skip }, async t => {
  // The page's own identifiers count up here. Those of the store are numbered below.
  const random = crypto.randomUUID
  let made = 0
  crypto.randomUUID = () => `c0000000-0000-4000-8000-${String(++made).padStart(12, '0')}`
  t.after(() => { crypto.randomUUID = random })
  const { place, mac, phone } = await pair(t, async mac => {
    await mac.page(ten, () => 'The train was late.')
    await mac.addChapters(ten, ['The bus was late.'])
  })
  const seen: Record<string, unknown> = {}
  const call = async (name: string, method: string, path: string, body?: unknown) => {
    const reply = await phone.device.send(method, path, body)
    seen[name] = structuredClone({ request: { method, path, ...(body !== undefined && { body }) }, reply })
    return reply
  }
  await mac.page(ten, () => 'The night train was late.')
  await phone.page(ten, () => 'The train never came.')
  await mac.sync()
  await call('status-idle', 'GET', '/api/sync/status')
  // Fetched, and not merged yet.
  const { records } = JSON.parse(readFileSync(join(place.cloud, 'cloud.json'), 'utf8')) as { records: Record<string, object> }
  await phone.device.ask('receive', { token: 'later', items: Object.entries(records).map(([name, record]) => ({ name, ...record })) })
  await call('status-ready', 'GET', '/api/sync/status')
  await call('work', 'GET', '/api/sync/work')
  const body = await mergedWork(phone.device.send, 'iphone'), broken = structuredClone(body)
  for (const page of broken.entries) Object.assign(page, { text: 'The night train was late.', origins: [[0, 25, 'pasted']], ids: undefined, tokens: '' })
  await call('apply-stale', 'PUT', '/api/sync/apply', { ...body, id: '0'.repeat(32) })
  await call('apply-refused', 'PUT', '/api/sync/apply', broken)
  await phone.device.ask('sort')
  await call('status-stopped', 'GET', '/api/sync/status')
  await call('apply-invalid', 'PUT', '/api/sync/apply', { id: 5 })
  await call('apply-failed', 'PUT', '/api/sync/apply', { id: '0'.repeat(32), names: ['day.' + ten], failed: ['day.' + ten] })
  // Refused once, these two versions wait until one of them changes.
  await phone.page(ten, text => text + ' Not once.')
  await phone.device.ask('sort')
  const reply = await call('apply', 'PUT', '/api/sync/apply', await mergedWork(phone.device.send, 'iphone'))
  assert.equal(reply.status, 200)
  const notes = (await call('notes', 'GET', '/api/sync/notes')).body.notes as { note: { id: string } }[]
  const copies = (await call('copies', 'GET', '/api/sync/copies')).body.copies as { id: string }[]
  await call('copy', 'GET', '/api/sync/copies/' + copies[0]?.id)
  await call('copy-missing', 'GET', '/api/sync/copies/' + uuid(99))
  await call('note-closed', 'PUT', '/api/sync/notes/' + notes[0]?.note.id, { closed: true })
  await call('apply-answers', 'PUT', '/api/sync/apply', { answers: { wait: '2028-01-10' } })

  // Identifiers differ in each run. The same one keeps the same number.
  const ids = new Map<string, string>([bookID, uuid(1), uuid(99)].map(id => [id, id]))
  const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ?
    Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, sorted(item)])) : value
  const plain = (value: unknown) => JSON.parse(JSON.stringify(sorted(value)).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{64}\b|\b[0-9a-f]{32}\b|(?<=")[0-9a-f]{8}(?=")/g, id => {
    let name = id.startsWith('c0000000-') ? id : ids.get(id)
    if (!name) {
      name = id.length === 36 ? `${String(ids.size).padStart(8, '0')}-0000-4000-8000-000000000000` : `${id.length === 8 ? 'writer' : 'hash'}-${ids.size}`
      ids.set(id, name)
    }
    return name
  }).replace(/"updatedAt":\d+/g, '"updatedAt":0').replace(/"copy":"[^"]*\/(?=backups\/)/g, '"copy":"'))
  const folder = fileURLToPath(new URL('./fixtures/sync-routes/', import.meta.url))
  for (const [name, exchange] of Object.entries(seen)) {
    const file = join(folder, name + '.json'), now = plain(exchange)
    if (env.UPDATE_FIXTURES) writeFileSync(file, JSON.stringify(now, null, 2) + '\n')
    else assert.deepEqual(now, JSON.parse(readFileSync(file, 'utf8')), name)
  }
})
