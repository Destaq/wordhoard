// A device sends a change, and the save never arrives. The writer takes the
// change back there, so there is nothing left to send. Then another device makes
// the very same change by itself. Up to 1.2.0 an upload was known by its number
// and its content only, so the first device took the other one's change for its
// own lost upload, and undid it everywhere. Now it is known by its batch as well, or if
// nothing can get lost by it.
//
// Every test here says what should happen: the change that was made last, and
// arrived, stays. `wrong` says what happened instead. It still does while the
// device that lost its save has one of those versions, so with SYNC_OLD on the
// Mac these cases are marked as known.
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import test, { type TestContext } from 'node:test'
import { joinChapters, recordEdit, recordManuscriptEdit, restoreChapters, restoreEntry } from '../src/journal.ts'
import { copiedSource } from '../src/origins.ts'
import type { Chapter, Entry, Project } from '../src/types.ts'
import { copyHome, older, skip, world } from './sync-devices.ts'
import { readAll } from './sync-page.ts'
import { bookID, raise, settle, uuid, Writer } from './sync-writer.ts'

const day = '2027-01-10', now = day + 'T10:00:00Z', mistakes = !!older && (env.SYNC_OLD_ON ?? 'mac').split(',').includes('mac')
const known = (wrong?: string) => wrong && mistakes ? { todo: 'as before: ' + wrong } : {}
type Doc = Entry | Chapter
type Place = ReturnType<typeof world>
const pageText = 'The ferry was late.\nNobody came.\nRain on the roof.'
const one = 'She counted the lamps.\nThe harbour was dark.\nA dog barked.', two = 'Morning came.\nThe boats went out.'
const words = (n: number, name = 'word') => Array.from({ length: n }, (_, i) => name + i).join(' ') + '.'

// ---- What a writer does, with the app's own code

/** Everything as it is now, with the origin of each word. */
const kept = async (w: Writer) => structuredClone(await readAll(w.device.send))
const later = (w: Writer) => { w.device.move(w.device.now + 20_000); return w.device.now }
function edit(w: Writer, entry: Entry, project: Project | null, doc: Doc, start: number, end: number, insert: string, type: string, more: object = {}) {
  const text = doc.text.slice(0, start) + insert + doc.text.slice(end), at = later(w)
  if (project && !('date' in doc)) recordManuscriptEdit(entry, project, doc, text, at, type, insert, 0, { start, end, ...more })
  else recordEdit(entry, text, at, 0, type, insert, { start, end, ...more })
}
/** Changes the page (0) or the nth chapter, and saves it. */
async function write(w: Writer, n: number, start: (text: string) => number, length: number, insert: string, type: string, more: object = {}) {
  if (n) return await w.book(day, (project, entry) => { const doc = project.chapters[n - 1] ?? raise('chapter ' + n), at = start(doc.text); edit(w, entry, project, doc, at, at + length, insert, type, more) })
  const { entry } = await w.load(day), at = start(entry.text)
  edit(w, entry, null, entry, at, at + length, insert, type, more)
  const reply = await w.device.send('PUT', '/api/entries/' + day, entry)
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
}
const cut = (w: Writer, n: number, text: string, type = 'deleteContentBackward') => write(w, n, all => { assert.ok(all.includes(text), text + ' in ' + all); return all.indexOf(text) }, text.length, '', type)
const type = (w: Writer, n: number, text: string) => write(w, n, all => all.length, 0, text, 'insertText')
/** From another app. */
const paste = (w: Writer, n: number, text: string) => write(w, n, all => all.length, 0, text, 'insertFromPaste')
/** A paragraph and the break before it, to the end of the page or of another chapter. */
async function move(w: Writer, from: number, to: number, text: string, at = (all: string) => all.length) {
  const { entry, projects } = await w.load(day), doc: Doc = from ? projects[0]?.chapters[from - 1] ?? raise('chapter') : entry
  const start = doc.text.indexOf(text), source = copiedSource(doc, start, start + text.length, text)
  await cut(w, from, text, 'deleteByCut')
  await write(w, to, at, 0, text, 'insertFromPaste', { internal: true, ...source })
}
/** Undo, as the editor does it: the text as it was, with the same words from the same day. What was pasted goes first. */
async function undo(w: Writer, before: Awaited<ReturnType<typeof kept>>) {
  const { entry, projects } = await w.load(day), docs: Doc[] = [entry, ...projects[0]?.chapters ?? []]
  const old: Doc[] = [before.entries.find(e => e.date === day) ?? raise(day), ...before.projects[0]?.chapters ?? []]
  const changed = docs.flatMap((doc, n) => { const was = old[n]; return was && was.text !== doc.text ? [{ n, was, length: doc.text.length }] : [] })
  for (const { n, was, length } of changed.sort((a, b) => (a.was.text.length - a.length) - (b.was.text.length - b.length)))
    await write(w, n, () => 0, length, was.text, 'historyUndo', { restore: was })
}
/** The list of chapters: deleted, brought back, joined, in another order. */
const chapters = (w: Writer, change: (list: Chapter[]) => Chapter[]) =>
  w.book(day, (project, entry) => { restoreChapters(entry, project, change(project.chapters), later(w)) })
const join12 = (w: Writer) => w.book(day, project => {
  const [left, right] = project.chapters
  joinChapters(left ?? raise('chapter'), right ?? raise('chapter'), day, project.chapters, project)
  project.chapters.splice(1, 1)
})
/** Version history, Restore this version. */
async function restorePage(w: Writer, before: Awaited<ReturnType<typeof kept>>) {
  const { entry } = await w.load(day), old = before.entries.find(e => e.date === day) ?? raise(day)
  restoreEntry(entry, old.text, later(w), old.origins as never, old.ids)
  assert.equal((await w.device.send('PUT', '/api/entries/' + day, entry)).status, 200)
}
const setBook = (w: Writer, change: (project: Project) => void) => w.book(day, change)
const goal = async (w: Writer, value?: number) => {
  const date = day, revision = (await w.load(date)).entry.revision
  if (value) assert.equal((await w.device.send('PUT', '/api/settings', { goal: value, date, revision })).status, 200)
  return (await w.device.send('GET', '/api/settings')).body.goal
}

// ---- One lost save, and the same change on two devices

interface Case {
  name: string
  /** What happened up to 1.2.0, where that was wrong. */
  wrong?: string
  /** Before sync is turned on. */
  prepare?: (mac: Writer) => Promise<unknown>
  chapters?: string[]
  /** After the first sync, with both devices up to date. */
  before?: (mac: Writer, phone: Writer, sync: () => Promise<void>) => Promise<unknown>
  /** On the Mac. This is what never arrives. */
  first: (mac: Writer) => Promise<unknown>
  /** On the Mac, before it reaches iCloud again. Without it, undo. */
  back?: (mac: Writer) => Promise<unknown>
  /** Taking it back makes a new version of a text. */
  resent?: boolean
  /** On the phone, later. */
  same: (phone: Writer, mac: Writer) => Promise<unknown>
  /** Holds on both devices in the end. */
  check: (w: Writer, which: string) => Promise<void>
}
/** The version of each text, book and goal in iCloud. Times and counts change with every edit. */
const inCloud = (place: Place) => Object.fromEntries(Object.entries((JSON.parse(readFileSync(join(place.folder, 'cloud', 'cloud.json'), 'utf8')) as { records: Record<string, { envelope: string }> }).records)
  .filter(([name]) => !/^(part|bookday|group|copy)\b/.test(name)).map(([name, row]) => [name, (JSON.parse(row.envelope) as { n: number }).n]))

async function start(t: TestContext, prepare?: Case['prepare'], texts = [one, two]) {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now)), ipad = new Writer(place.device('ipad', 'ipad', now))
  await mac.page(day, () => pageText)
  await mac.addChapters(day, texts)
  await prepare?.(mac)
  for (const w of [mac, phone]) { await w.device.turnOn(); await w.sync() }
  await settle(mac, phone)
  return { place, mac, phone, ipad }
}
/** The Mac's last change doesn't arrive, and is taken back. The next sync works, and has no text to send. */
async function lose(place: Place, mac: Writer, first: Case['first'], back?: Case['back'], resent = false) {
  const before = await kept(mac), cloud = inCloud(place)
  await first(mac)
  place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
  await mac.sync('offline')
  await (back ? back(mac) : undo(mac, before))
  await mac.sync()
  if (!resent) assert.deepEqual(inCloud(place), cloud, 'the Mac has everything as iCloud has it')
}
async function run(t: TestContext, { prepare, chapters, before, first, back, resent, same, check }: Case) {
  const { place, mac, phone } = await start(t, prepare, chapters)
  await before?.(mac, phone, () => settle(mac, phone))
  await lose(place, mac, first, back, resent)
  phone.device.move(mac.device.now + 3_600_000)
  await same(phone, mac)
  await phone.sync()
  await check(phone, 'the phone, before the Mac looks')
  mac.device.move(phone.device.now + 60_000)
  await settle(mac, phone)
  for (const w of [mac, phone]) await check(w, w.device.name)
  return { mac, phone }
}
const copies = async (w: Writer) => ((await w.device.send('GET', '/api/sync/copies')).body.copies as { name: string }[]).map(copy => copy.name)

const texts = (w: Writer) => Promise.all([w.text(day), w.chapters().then(list => list.map(c => c.text))])
const is = (page: string, ...list: string[]) => async (w: Writer, which: string) => { assert.deepEqual(await texts(w), [page, list], which) }
const inBook = (what: (p: Project) => unknown, value: unknown) => async (w: Writer, which: string) => {
  const project = (await readAll(w.device.send)).projects.find(p => p.id === bookID)
  assert.deepEqual(what(project ?? raise('book')), value, which)
}
let old: Awaited<ReturnType<typeof kept>>
const quote = '\n' + words(130, 'quote'), passage = '\n' + words(250, 'passage'), big = words(1000, 'big'), large = words(1000, 'large'), lost = 'gone from every device'

const cases: Case[] = [
  // ---- Words that are missing everywhere
  { name: 'a paragraph moved from the page into a chapter, and the phone writes on in the page', wrong: 'the paragraph is ' + lost,
    first: mac => move(mac, 0, 2, '\nNobody came.'),
    same: async phone => { await move(phone, 0, 2, '\nNobody came.'); await type(phone, 0, '\nThen it stopped.') },
    check: is('The ferry was late.\nRain on the roof.\nThen it stopped.', one, two + '\nNobody came.') },
  { name: 'a paragraph moved to another chapter, and the phone writes on in the first one', wrong: 'the paragraph is ' + lost,
    first: mac => move(mac, 1, 2, '\nThe harbour was dark.'),
    same: async phone => { await move(phone, 1, 2, '\nThe harbour was dark.'); await type(phone, 1, ' Twice.') },
    check: is(pageText, 'She counted the lamps.\nA dog barked. Twice.', two + '\nThe harbour was dark.') },
  { name: 'a paragraph moved to another chapter, and undone first where it was cut', wrong: 'the paragraph is ' + lost, resent: true,
    before: async mac => { old = await kept(mac) },
    first: mac => move(mac, 1, 2, '\nThe harbour was dark.'),
    // While it is in both chapters, the app gives the words that came back addresses of their own.
    back: async mac => { for (const n of [1, 2]) {
      const was = old.projects[0]?.chapters[n - 1] ?? raise('chapter'), length = (await mac.chapters())[n - 1]?.text.length ?? 0
      await write(mac, n, () => 0, length, was.text, 'historyUndo', { restore: was })
    } },
    same: phone => move(phone, 1, 2, '\nThe harbour was dark.'),
    check: is(pageText, 'She counted the lamps.\nA dog barked.', two + '\nThe harbour was dark.') },
  { name: 'a paragraph of 250 words moved between two long chapters', wrong: 'the 250 words are ' + lost + ', without a question', chapters: [big + passage, large],
    first: mac => move(mac, 1, 2, passage), same: async phone => { await move(phone, 1, 2, passage); await type(phone, 1, ' Twice.') },
    check: is(pageText, big + ' Twice.', large + passage) },
  { name: 'two chapters joined, after the phone had given the second one a title', wrong: 'the whole second chapter is ' + lost,
    first: join12, back: mac => chapters(mac, () => structuredClone(old.projects[0]?.chapters ?? [])),
    before: async mac => { old = await kept(mac) },
    same: async phone => { await setBook(phone, p => { (p.chapters[1] ?? raise('chapter')).title = 'Morning' }); await phone.sync(); await join12(phone) },
    check: is(pageText, one + '\n\n' + two) },
  { name: 'a long passage pasted from another app', wrong: 'the passage is ' + lost,
    first: mac => paste(mac, 2, quote), same: phone => paste(phone, 2, quote), check: is(pageText, one, two + quote) },
  { name: 'a deleted paragraph brought back from the version history', wrong: 'the paragraph is ' + lost,
    before: async (mac, _, sync) => { old = await kept(mac); await cut(mac, 0, '\nNobody came.'); await sync() },
    first: mac => restorePage(mac, old), same: phone => restorePage(phone, old), check: is(pageText, one, two) },
  { name: 'a deleted chapter brought back from the version history', wrong: 'the chapter is ' + lost,
    before: async (mac, _, sync) => { old = await kept(mac); await chapters(mac, list => list.slice(0, 1)); await sync() },
    first: mac => chapters(mac, () => structuredClone(old.projects[0]?.chapters ?? [])), back: mac => chapters(mac, list => list.slice(0, 1)),
    same: phone => chapters(phone, () => structuredClone(old.projects[0]?.chapters ?? [])), check: is(pageText, one, two) },

  // ---- Words that come back
  { name: 'a paragraph deleted from the page', wrong: 'it comes back', first: mac => cut(mac, 0, '\nNobody came.'), same: phone => cut(phone, 0, '\nNobody came.'),
    check: is('The ferry was late.\nRain on the roof.', one, two) },
  { name: 'a paragraph deleted from a chapter', wrong: 'it comes back', first: mac => cut(mac, 1, '\nThe harbour was dark.'), same: phone => cut(phone, 1, '\nThe harbour was dark.'),
    check: is(pageText, 'She counted the lamps.\nA dog barked.', two) },
  { name: 'a paragraph deleted, and the phone writes on after the next sync', wrong: 'it comes back',
    first: mac => cut(mac, 1, '\nThe harbour was dark.'), same: async phone => { await cut(phone, 1, '\nThe harbour was dark.'); await phone.sync(); await type(phone, 1, ' Twice.') },
    check: is(pageText, 'She counted the lamps.\nA dog barked. Twice.', two) },
  { name: 'a word deleted from a sentence', wrong: 'it comes back', first: mac => cut(mac, 0, ' on the roof'), same: phone => cut(phone, 0, ' on the roof'),
    check: is('The ferry was late.\nNobody came.\nRain.', one, two) },
  { name: 'a paragraph cut and pasted back where it was', wrong: 'it comes back',
    first: mac => cut(mac, 0, '\nNobody came.', 'deleteByCut'),
    back: async mac => { const doc = old.entries.find(e => e.date === day) ?? raise(day), text = '\nNobody came.', at = doc.text.indexOf(text)
      await write(mac, 0, () => at, 0, text, 'insertFromPaste', { internal: true, ...copiedSource(doc, at, at + text.length, text) }) },
    before: async mac => { old = await kept(mac) }, same: phone => cut(phone, 0, '\nNobody came.'), check: is('The ferry was late.\nRain on the roof.', one, two) },
  { name: 'a chapter deleted', wrong: 'it comes back', before: async mac => { old = await kept(mac) },
    first: mac => chapters(mac, list => list.slice(0, 1)), back: mac => chapters(mac, () => structuredClone(old.projects[0]?.chapters ?? [])),
    same: phone => chapters(phone, list => list.slice(0, 1)), check: is(pageText, one) },
  { name: 'every chapter of a manuscript but one deleted', wrong: 'they come back', prepare: async mac => { await mac.addChapters(day, [one, two, 'Noon.', 'Night.']); old = await kept(mac) },
    first: mac => chapters(mac, list => list.slice(0, 1)), back: mac => chapters(mac, () => structuredClone(old.projects[0]?.chapters ?? [])),
    same: phone => chapters(phone, list => list.slice(0, 1)), check: is(pageText, one) },
  { name: 'a paragraph moved to another chapter, and the phone writes on in the second one', wrong: 'the paragraph is there twice',
    first: mac => move(mac, 1, 2, '\nThe harbour was dark.'),
    same: async phone => { await move(phone, 1, 2, '\nThe harbour was dark.'); await type(phone, 2, ' Twice.') },
    check: is(pageText, 'She counted the lamps.\nA dog barked.', two + '\nThe harbour was dark. Twice.') },

  // ---- The older version wins
  { name: 'a paragraph moved to another chapter', wrong: 'it moves back', first: mac => move(mac, 1, 2, '\nThe harbour was dark.'), same: phone => move(phone, 1, 2, '\nThe harbour was dark.'),
    check: is(pageText, 'She counted the lamps.\nA dog barked.', two + '\nThe harbour was dark.') },
  { name: 'two chapters joined', wrong: 'there are two again', before: async mac => { old = await kept(mac) },
    first: join12, back: mac => chapters(mac, () => structuredClone(old.projects[0]?.chapters ?? [])), same: join12, check: is(pageText, one + '\n\n' + two) },
  { name: 'the order of the chapters', wrong: 'the old order comes back', first: mac => chapters(mac, list => list.toReversed()), back: mac => chapters(mac, list => list.toReversed()),
    same: phone => chapters(phone, list => list.toReversed()), check: is(pageText, two, one) },
  ...([['the title of a manuscript', p => p.title, (p, on) => { p.title = on ? 'The Ferry' : 'Rain' }, 'The Ferry'],
    ['the title of a chapter', p => p.chapters[0]?.title, (p, on) => { (p.chapters[0] ?? raise('chapter')).title = on ? 'Lamps' : '' }, 'Lamps'],
    ['a manuscript put into the archive', p => p.archived, (p, on) => { p.archived = on }, true],
    ['the kind of a manuscript', p => p.kind, (p, on) => { p.kind = on ? 'story' : 'book' }, 'story'],
    ['the icon of a manuscript', p => p.icon, (p, on) => { if (on) p.icon = 'feather'; else delete p.icon }, 'feather'],
    ['the scene break of a manuscript', p => p.sceneBreak, (p, on) => { if (on) p.sceneBreak = '⁂'; else delete p.sceneBreak }, '⁂'],
  ] as [string, (p: Project) => unknown, (p: Project, on: boolean) => void, unknown][]).map(([name, what, set, value]): Case => ({ name, wrong: 'the old one comes back',
    first: mac => setBook(mac, p => { set(p, true) }), back: mac => setBook(mac, p => { set(p, false) }), same: phone => setBook(phone, p => { set(p, true) }), check: inBook(what, value) })),
  { name: 'the title of a page', wrong: 'the old one comes back', first: mac => titled(mac, 'Ferry'), back: mac => titled(mac, ''), same: phone => titled(phone, 'Ferry'),
    check: async (w, which) => { assert.equal((await kept(w)).entries.find(e => e.date === day)?.title, 'Ferry', which) } },
  { name: 'the daily goal', wrong: 'the old one comes back', prepare: mac => goal(mac, 750), first: mac => goal(mac, 1000), back: mac => goal(mac, 750), same: phone => goal(phone, 1000),
    check: async (w, which) => { assert.equal(await goal(w), 1000, which) } },

  // ---- Never mistaken
  { name: 'the same words typed on both', first: mac => type(mac, 0, '\nThen it stopped.'), same: phone => type(phone, 0, '\nThen it stopped.'), check: is(pageText + '\nThen it stopped.', one, two) },
  { name: 'a few words pasted from another app on both', first: mac => paste(mac, 2, '\nA line from a letter.'), same: phone => paste(phone, 2, '\nA line from a letter.'), check: is(pageText, one, two + '\nA line from a letter.') },
  { name: 'a paragraph deleted on both, after a word was written on the phone', first: mac => cut(mac, 0, '\nNobody came.'),
    same: async phone => { await type(phone, 0, ' Again.'); await cut(phone, 0, '\nNobody came.') }, check: is('The ferry was late.\nRain on the roof. Again.', one, two) },
]
async function titled(w: Writer, title: string) {
  const { entry } = await w.load(day)
  if (title) entry.title = title; else delete entry.title
  assert.equal((await w.device.send('PUT', '/api/entries/' + day, entry)).status, 200)
}

test('a change that never arrived and was taken back, and then the same change on another device', { skip }, async t => {
  for (const it of cases) await t.test(it.name, known(it.wrong), async t => { await run(t, it) })
})

test('badges are never taken back', { skip }, async t => {
  const { place, mac, phone } = await start(t), earned = async (w: Writer) => (await w.device.send('GET', '/api/settings')).body.earned
  const earn = (w: Writer, badges: object) => w.device.send('PUT', '/api/badges', { earned: badges })
  await earn(mac, { streak: day })
  place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
  await mac.sync('offline')
  await earn(phone, { streak: day })
  await phone.sync()
  await settle(mac, phone)
  for (const w of [mac, phone]) assert.deepEqual(await earned(w), { streak: day })
})

// ---- The first two cases again, in other circumstances

const [fromPage, fromChapter] = cases as [Case, Case, ...Case[]]

test('what the writer sees of a paragraph that is gone, and where a copy is', { skip: skip || !mistakes }, async t => {
  // Whatever the check says: this is about where the paragraph can still be found.
  const { mac, phone } = await run(t, { ...fromPage, check: async () => {} })
  for (const w of [mac, phone]) assert.equal((await w.device.send('GET', '/api/sync/status')).body.question, undefined, 'no question on ' + w.device.name)
  t.diagnostic('Under “Changed on two devices”: ' + JSON.stringify({ mac: await mac.notes(), phone: await phone.notes() }))
  t.diagnostic('Under “Text that sync replaced”: ' + JSON.stringify({ mac: await copies(mac), phone: await copies(phone) }))
  assert.ok((await copies(mac)).includes('day.' + day), 'the Mac has the page as it was')
  assert.ok((await copies(phone)).includes('chapter.' + uuid(2)), 'and the phone has the chapter')
})

/** All three have the same, and the Mac's change didn't arrive. */
async function three(t: TestContext, first: Case['first']) {
  const { place, mac, phone, ipad } = await start(t)
  await ipad.device.turnOn()
  await ipad.sync()
  await settle(mac, phone, ipad)
  await lose(place, mac, first)
  for (const w of [phone, ipad]) w.device.move(mac.device.now + 3_600_000)
  return { mac, phone, ipad }
}
test('three devices', { skip }, async t => {
  const moved = async (w: Writer) => { await is(pageText, 'She counted the lamps.\nA dog barked. Twice.', two + '\nThe harbour was dark.')(w, w.device.name) }
  await t.test('the iPad writes in the first chapter, and then the phone moves the paragraph out of it', known('the paragraph is ' + lost), async t => {
    const { mac, phone, ipad } = await three(t, fromChapter.first)
    await type(ipad, 1, ' Twice.')
    await ipad.sync()
    await phone.sync()
    await move(phone, 1, 2, '\nThe harbour was dark.')
    await phone.sync()
    await settle(mac, phone, ipad)
    for (const w of [mac, phone, ipad]) await moved(w)
  })
  await t.test('the phone moves the paragraph, and then the iPad writes on in the first chapter', known('it moves back'), async t => {
    const { mac, phone, ipad } = await three(t, fromChapter.first)
    await move(phone, 1, 2, '\nThe harbour was dark.')
    await phone.sync()
    await ipad.sync()
    await type(ipad, 1, ' Twice.')
    await ipad.sync()
    await settle(mac, phone, ipad)
    for (const w of [mac, phone, ipad]) await moved(w)
  })
  await t.test('another version from the iPad in between settles it', async t => {
    const { mac, phone, ipad } = await three(t, fromPage.first)
    await type(ipad, 0, ' Again.')
    await type(ipad, 2, ' Again.')
    await ipad.sync()
    await phone.sync()
    await move(phone, 0, 2, '\nNobody came.')
    await phone.sync()
    await settle(mac, phone, ipad)
    for (const w of [mac, phone, ipad]) await is('The ferry was late.\nRain on the roof. Again.', one, two + ' Again.\nNobody came.')(w, w.device.name)
  })
})

// ---- A journal that remembers the lost save, and not that the same change was made again

for (const how of ['put back from an older copy', 'copied to another computer'] as const) test(`after a lost save, the journal is ${how}`, { skip }, async t => {
  /** The Mac's change is lost and taken back, and more is written. Then the journal is copied, and the change made again. */
  const play = async (t: TestContext, change: (mac: Writer) => Promise<unknown>) => {
    const { place, mac, phone } = await start(t), before = await kept(mac), copy = new Writer(place.device('copy', 'mac', now))
    await lose(place, mac, change)
    await type(mac, 0, '\nMore.')
    await mac.device.stop()
    copyHome(mac.device.home, copy.device.home)
    await undo(mac, before)
    await change(mac)
    await mac.sync()
    await phone.sync()
    if (how === 'copied to another computer') await copy.device.turnOn()
    else {
      await mac.device.stop()
      rmSync(mac.device.home, { recursive: true, force: true })
      copyHome(copy.device.home, mac.device.home)
    }
    const all = how === 'copied to another computer' ? [copy, mac, phone] : [mac, phone]
    for (const w of all) w.device.move(phone.device.now + 3_600_000)
    await settle(...all)
    return all
  }
  // It made that version and can't remember it. Nobody knows what else was
  // decided since, so everything stays: the same as after any other change.
  await t.test('a paragraph that is still in the copy stays', async t => {
    for (const w of await play(t, mac => cut(mac, 0, '\nNobody came.'))) await is(pageText + '\nMore.', one, two)(w, w.device.name)
  })
  await t.test('a passage that isn’t in the copy stays', known('the passage is ' + lost), async t => {
    for (const w of await play(t, mac => paste(mac, 0, quote))) await is(pageText + quote + '\nMore.', one, two)(w, w.device.name)
  })
})

// The same text is sent again together with something else, so under another batch,
// and the copy of the journal doesn't know that. It still knows the text by its
// number and content, and has nothing else to defend. So what was done to it since
// counts, also if that was a deletion.
for (const how of ['put back from an older copy', 'copied to another computer'] as const) test(`after a lost save that was sent again with more, the journal is ${how}`, { skip }, async t => {
  const play = async (t: TestContext, change: Case['first'], later: Case['same']) => {
    const { place, mac, phone } = await start(t), copy = new Writer(place.device('copy', 'mac', now))
    await change(mac)
    place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
    await mac.sync('offline')
    await mac.device.stop()
    copyHome(mac.device.home, copy.device.home)
    await setBook(mac, p => { p.sceneBreak = '⁂' })
    await mac.sync()
    await phone.sync()
    phone.device.move(mac.device.now + 3_600_000)
    await later(phone, mac)
    await phone.sync()
    if (how === 'copied to another computer') await copy.device.turnOn()
    else {
      await mac.device.stop()
      rmSync(mac.device.home, { recursive: true, force: true })
      copyHome(copy.device.home, mac.device.home)
    }
    const all = how === 'copied to another computer' ? [copy, mac, phone] : [mac, phone]
    for (const w of all) w.device.move(phone.device.now + 3_600_000)
    await settle(...all)
    return all
  }
  await t.test('a line deleted since from the same page', async t => {
    for (const w of await play(t, mac => type(mac, 0, '\nThen it stopped.'), phone => cut(phone, 0, '\nNobody came.')))
      await is('The ferry was late.\nRain on the roof.\nThen it stopped.', one, two)(w, w.device.name)
  })
  await t.test('a chapter deleted since', async t => {
    for (const w of await play(t, mac => type(mac, 1, '\nThen it stopped.'), phone => chapters(phone, list => list.slice(1))))
      await is(pageText, two)(w, w.device.name)
  })
  await t.test('nothing is lost either way', async t => {
    for (const w of await play(t, mac => type(mac, 1, '\nThen it stopped.'), phone => move(phone, 1, 2, '\nThe harbour was dark.'))) {
      const [page, list] = await texts(w), all = [page, ...list].join('\n')
      for (const line of [pageText, one, two, 'Then it stopped.'].join('\n').split('\n')) assert.ok(all.includes(line), `${line} on ${w.device.name}`)
    }
  })
})

// The price: if the Mac takes out again what its change had added, the phone's
// version is one more change to these words, and no longer the Mac's own. That is what happens to two devices of which one was only offline.
test('a change that never arrived counts like one that was never sent', { skip }, async t => {
  for (const [name, change, more] of [
    ['a paragraph moved, and then deleted', w => move(w, 1, 2, '\nThe harbour was dark.'), w => cut(w, 2, '\nThe harbour was dark.')],
    ['two chapters joined, and a paragraph deleted', join12, w => cut(w, 1, '\nThe boats went out.')],
  ] as [string, Case['first'], Case['first']][]) await t.test(name, known('the Mac takes the phone’s change for its own'), async t => {
    const found = []
    for (const tried of [true, false]) {
      const { place, mac, phone } = await start(t)
      await change(mac)
      if (tried) {
        place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
        await mac.sync('offline')
      }
      await more(mac)
      phone.device.move(mac.device.now + 3_600_000)
      await change(phone)
      await phone.sync()
      mac.device.move(phone.device.now + 60_000)
      await settle(mac, phone)
      found.push(await texts(mac))
    }
    assert.deepEqual(found[0], found[1])
  })
  // If nothing can get lost by it, it is still taken for the Mac's own.
  await t.test('but a sentence shortened, and written on in, is there once', async t => {
    const { place, mac, phone } = await start(t), change: Case['first'] = w => cut(w, 0, ' on the roof')
    await change(mac)
    place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
    await mac.sync('offline')
    await write(mac, 0, all => all.indexOf('Rain') + 4, 0, ' and wind', 'insertText')
    phone.device.move(mac.device.now + 3_600_000)
    await change(phone)
    await phone.sync()
    mac.device.move(phone.device.now + 60_000)
    await settle(mac, phone)
    for (const w of [mac, phone]) await is('The ferry was late.\nNobody came.\nRain and wind.', one, two)(w, w.device.name)
  })
})

// The mirror image: here the phone takes the change back, and that is the last
// thing anyone did. The Mac may take the phone's deletion for its own lost one
// here, and has to, or it doesn't see that the text came back after it.
test('deleted on the Mac in a save that never arrived, and on the phone, and then put back on the phone', { skip }, async t => {
  for (const [name, gone, change, back] of [
    ['a paragraph', '\nNobody came.', w => cut(w, 0, '\nNobody came.'), undo],
    ['a chapter', two, w => chapters(w, list => list.slice(0, 1)), (w, old) => chapters(w, () => structuredClone(old.projects[0]?.chapters ?? []))],
  ] as [string, string, Case['first'], (w: Writer, old: Awaited<ReturnType<typeof kept>>) => Promise<unknown>][])
    await t.test(name, async t => {
      const { place, mac, phone } = await start(t), before = await kept(phone)
      await change(mac)
      place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
      await mac.sync('offline')
      phone.device.move(mac.device.now + 3_600_000)
      await change(phone)
      await phone.sync()
      await back(phone, before)
      await phone.sync()
      mac.device.move(phone.device.now + 3_600_000)
      await settle(mac, phone)
      const found = await Promise.all([mac, phone].map(async w => ({ on: w.device.name, there: (await texts(w)).flat().join('\n').includes(gone), notes: await w.notes(), copies: await copies(w) })))
      t.diagnostic(JSON.stringify(found))
      assert.deepEqual(found.map(row => row.there), [true, true])
    })
})

// The phone deletes another line as well, so its version doesn't have everything
// that the Mac sent. That line was there before, and may go.
test('deleted on both, and put back on the phone, which deletes something else', { skip }, async t => {
  for (const [name, more, page, end] of [
    ['and the Mac does nothing more', async () => {}, pageText, ''],
    ['and the Mac writes on there', w => type(w, 1, ' Twice.'), pageText, ' Twice.'],
    ['and the Mac writes a sentence with the same common words', w => type(w, 1, ' The night was dark.'), pageText, ' The night was dark.'],
    ['and the Mac deletes a line somewhere else', w => cut(w, 0, '\nNobody came.'), 'The ferry was late.\nRain on the roof.', ''],
  ] as [string, Case['first'], string, string][]) await t.test(name, async t => {
    const { place, mac, phone } = await start(t), before = await kept(phone), dark = '\nThe harbour was dark.'
    await cut(mac, 1, dark)
    place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
    await mac.sync('offline')
    await more(mac)
    phone.device.move(mac.device.now + 3_600_000)
    await cut(phone, 1, dark)
    await phone.sync()
    await undo(phone, before)
    await cut(phone, 1, 'She counted the lamps.\n')
    await phone.sync()
    mac.device.move(phone.device.now + 3_600_000)
    await settle(mac, phone)
    for (const w of [mac, phone]) await is(page, 'The harbour was dark.\nA dog barked.' + end, two)(w, w.device.name)
  })
})

// A paragraph that moved is in two documents, and the Mac has written on in one of
// them. Only the other one is still exactly what it sent. If that alone counted,
// the paragraph would go where it was pasted, and nobody would put it back where it
// was cut. Twice is right as well, and nothing may be missing.
test('moved on the Mac in a save that never arrived, and on the phone, which takes it back', { skip }, async t => {
  const dark = '\nThe harbour was dark.', came = '\nNobody came.', nothing = async () => {}, twice = (n: number) => (w: Writer) => type(w, n, ' Twice.')
  for (const [name, line, from, more, then] of [
    ['and nothing else', dark, 1, nothing, nothing],
    ['the Mac writes on where it was cut', dark, 1, twice(1), nothing],
    ['the Mac writes on where it was cut, on the page', came, 0, twice(0), nothing],
    ['the Mac writes on where it was pasted', dark, 1, twice(2), nothing],
    ['the Mac writes on in both', dark, 1, async w => { await twice(1)(w); await twice(2)(w) }, nothing],
    ['the Mac deletes something else', dark, 1, w => cut(w, 0, came), nothing],
    ['both write on where it was cut', dark, 1, twice(1), w => type(w, 1, ' Again.')],
    ['the Mac writes on where it was cut, and the phone where it was pasted', dark, 1, twice(1), w => type(w, 2, ' Again.')],
  ] as [string, string, number, Case['first'], Case['first']][]) await t.test(name, async t => {
    const { place, mac, phone } = await start(t), before = await kept(phone)
    await move(mac, from, 2, line)
    place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
    await mac.sync('offline')
    await more(mac)
    phone.device.move(mac.device.now + 3_600_000)
    await move(phone, from, 2, line)
    await phone.sync()
    await undo(phone, before)
    await then(phone)
    await phone.sync()
    mac.device.move(phone.device.now + 3_600_000)
    await settle(mac, phone)
    for (const w of [mac, phone]) {
      const [page, list] = await texts(w)
      assert.ok([page, list[0]][from]?.includes(line.trim()), `back where it was on ${w.device.name}: ${JSON.stringify([page, list])}`)
      if (name === 'and nothing else') await is(pageText, one, two)(w, w.device.name)
    }
  })
})

// Undo belongs to one document, so the paragraph is in both chapters on the Mac
// for now. The phone has it once, and deletes it there. If its deletion counted in
// both chapters, the paragraph would be gone, though it was put back.
test('moved on the Mac in a save that never arrived, and put back only where it was cut, and moved and deleted on the phone', { skip }, async t => {
  const dark = '\nThe harbour was dark.'
  for (const [name, more] of [
    ['and nothing else', async () => {}],
    ['and the Mac writes on where it put it back', w => type(w, 1, ' Twice.')],
    ['and the Mac writes on the page', w => type(w, 0, ' Twice.')],
  ] as [string, Case['first']][]) await t.test(name, async t => {
    const { place, mac, phone } = await start(t), before = (await kept(mac)).projects[0]?.chapters[0] ?? raise('chapter')
    await move(mac, 1, 2, dark)
    place.write('faults', [{ device: 'mac', call: 'save', kind: 'never' }])
    await mac.sync('offline')
    await write(mac, 1, () => 0, before.text.length - dark.length, before.text, 'historyUndo', { restore: before })
    await more(mac)
    phone.device.move(mac.device.now + 3_600_000)
    await move(phone, 1, 2, dark)
    await phone.sync()
    await cut(phone, 2, dark)
    await phone.sync()
    mac.device.move(phone.device.now + 3_600_000)
    await settle(mac, phone)
    for (const w of [mac, phone]) { const [, list] = await texts(w); assert.ok(list.join('\n').includes(dark.trim()), `still there on ${w.device.name}: ${JSON.stringify(list)}`) }
  })
})

// The opposite: a save that did arrive, and only the Mac doesn't hear of it. It
// has to know its own version again, or what it took out since comes back.
test('a save that arrived without its answer is still known', { skip }, async t => {
  const fails = (place: Place, kind: string) => { place.write('faults', [{ device: 'mac', call: 'save', kind }]) }
  const killed = (at: string) => async (_: Place, mac: Writer) => { await mac.device.ask('kill', { at, n: 1 }); assert.equal(await mac.device.run(), undefined) }
  const twice = (second: string) => async (place: Place, mac: Writer) => {
    fails(place, 'late')
    await mac.sync('offline')
    // Something else goes along, so this is another batch with the same text in it.
    await type(mac, 0, '\nMore.')
    fails(place, second)
    await mac.sync('offline')
    await mac.device.ask('late')
  }
  const ways: [string, boolean, (place: Place, mac: Writer) => Promise<unknown>][] = [
    ['the answer is lost', false, async (place, mac) => { fails(place, 'lost'); await mac.sync('offline') }],
    ['it is called refused', false, async (place, mac) => { fails(place, 'ghost'); await mac.sync() }],
    ['it arrives late', false, async (place, mac) => { fails(place, 'late'); await mac.sync('offline'); await mac.device.ask('late') }],
    ['the app is killed before it is noted', false, killed('loop.saved')],
    ['the app is killed while it is noted', false, killed('accepted')],
    ['the first of two arrives late, and the second never', true, twice('never')],
    ['the second of two arrives, and the first comes too late', true, twice('lost')],
  ]
  for (const [name, more, lose] of ways) await t.test(name, async t => {
    // The clock of the Mac is wrong as well, and is wrong by more afterwards.
    const { place, mac, phone } = await start(t), behind = () => { mac.device.move(mac.device.now - 4 * 3_600_000) }
    behind()
    await move(mac, 1, 2, '\nThe harbour was dark.')
    await type(mac, 1, '\nThen it stoped.')
    await lose(place, mac)
    await mac.device.stop()
    await cut(mac, 2, '\nThe harbour was dark.')
    await cut(mac, 1, 'stoped.')
    await type(mac, 1, 'stopped.')
    await phone.sync()
    await type(phone, 2, ' Again.')
    await phone.sync()
    behind()
    await settle(mac, phone)
    for (const w of [mac, phone]) {
      const [page, list] = await texts(w), all = list.join('\n')
      assert.equal(page, pageText + (more ? '\nMore.' : ''), w.device.name)
      assert.equal(list[0], 'She counted the lamps.\nA dog barked.\nThen it stopped.', w.device.name)
      assert.ok(all.includes('Again.') && all.includes('The boats went out.') && !all.includes('stoped'), all)
    }
  })
})

test('a save that was only refused is sent again at once, so nothing is mistaken', { skip }, async t => {
  const { place, mac, phone } = await start(t), before = await kept(mac)
  await cut(mac, 0, '\nNobody came.')
  place.write('faults', [{ device: 'mac', call: 'save', kind: 'changed' }])
  await mac.sync()
  assert.equal(inCloud(place)['day.' + day], 2)
  await undo(mac, before)
  await mac.sync()
  await phone.sync()
  await cut(phone, 0, '\nNobody came.')
  await phone.sync()
  await settle(mac, phone)
  for (const w of [mac, phone]) await is('The ferry was late.\nRain on the roof.', one, two)(w, w.device.name)
})

for (const { name, first, same, check } of [fromPage, fromChapter])
  test('without a fault nothing is mistaken: ' + name, { skip }, async t => {
    const { mac, phone } = await start(t), before = await kept(mac)
    await first(mac)
    await undo(mac, before)
    await mac.sync()
    phone.device.move(mac.device.now + 3_600_000)
    await same(phone, mac)
    await phone.sync()
    await settle(mac, phone)
    for (const w of [mac, phone]) await check(w, w.device.name)
    t.diagnostic('Notes: ' + JSON.stringify({ mac: await mac.notes(), phone: await phone.notes() }))
  })
