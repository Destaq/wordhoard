import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readdir, readFile} from 'node:fs/promises'
import test from 'node:test'
import {derivedId, digest, hash, utf8} from '../src/hash.ts'
import {blankEntry, syncEntry, syncProject} from '../src/journal.ts'
import {bookBody, bookdayBodies, bookdayDrafts, canonical, canonicalJSON, chapterBody, dayBody, isBook, isChapter, isDay, nameOf, readEnvelope, textHash,
  type BookBody, type ChapterBody, type Envelope, type SyncBody} from '../src/records.ts'
import {uuid, type Chapter, type DayDraft, type Entry, type Project} from '../src/types.ts'
import {randomSource} from './credit-seeds.ts'

const bytes = (text: string) => new TextEncoder().encode(text)
const sha256 = (text: string) => createHash('sha256').update(bytes(text)).digest('hex')
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
interface Canonical { name?: string, value?: unknown, body?: SyncBody, canonical: string, hash?: string, textHash?: string }
async function fixtures() {
  const root = new URL('./fixtures/canonical/', import.meta.url)
  return Promise.all((await readdir(root)).filter(name => name.endsWith('.json'))
    .map(async file => [file, JSON.parse(await readFile(new URL(file, root), 'utf8')) as Canonical] as const))
}
const wrap = (body: SyncBody): Envelope => ({format: 1, library: id(1), line: id(2), n: 1, batch: id(3), writer: id(4), from: 'web', at: 1799136000000, body,
  trail: [[1, hash(canonical(body)), textHash(body), id(3), id(4).slice(0, 8), '2027-01-05']]})

test('SHA-256 gives the published results and needs no browser API', () => {
  const vectors: [string, string][] = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
  ]
  const subtle = Object.getOwnPropertyDescriptor(crypto, 'subtle')
  Object.defineProperty(crypto, 'subtle', {configurable: true, value: undefined})
  try {
    for (const [text, expected] of vectors) assert.equal(digest(utf8(text)), expected)
    for (let n = 0; n < 200; n++) {
      const text = 'é🌧'.repeat(n).slice(0, n % 3 ? undefined : n).replace(/[\ud800-\udbff]$/, '')
      assert.equal(hash(text), sha256(text).slice(0, 32))
    }
  } finally { if (subtle) Object.defineProperty(crypto, 'subtle', subtle); else Reflect.deleteProperty(crypto, 'subtle') }
  assert.ok(uuid.test(derivedId('a', 'b')))
  assert.equal(derivedId('a', 'b'), derivedId('a', 'b'))
  assert.notEqual(derivedId('ab', ''), derivedId('a', 'b'))
})

test('canonical fixtures match byte for byte', async () => {
  const all = await fixtures()
  assert.ok(all.length >= 14)
  for (const [file, item] of all) {
    const text = canonicalJSON(item.body ?? item.value)
    assert.equal(text, item.canonical, file)
    if (item.hash) assert.equal(hash(text), item.hash, file)
    if (!item.body || !item.name) continue
    if (item.textHash) assert.equal(textHash(item.body), item.textHash, file)
    const read = readEnvelope(item.name, JSON.parse(JSON.stringify(wrap(item.body))))
    assert.ok(typeof read === 'object', `${file}: ${typeof read === 'object' ? '' : read}`)
    assert.equal(canonical(read.body), item.canonical, file)
  }
})
test('a manuscript travels with a look that every store takes, and no other', async () => {
  const looks = JSON.parse(await readFile(new URL('looks.json', import.meta.url), 'utf8')) as Record<'sceneBreak' | 'icon', {good: string[], bad: unknown[]}>
  for (const key of ['sceneBreak', 'icon'] as const) {
    const plain = bookBody(fullProject()), name = nameOf.book(plain)
    delete plain[key]
    delete plain.legacyFloors
    for (const value of looks[key].good) {
      const read = readEnvelope(name, wrap({...plain, [key]: value}))
      assert.ok(typeof read === 'object' && (read.body as BookBody)[key] === value, value)
    }
    for (const value of looks[key].bad) {
      assert.equal(readEnvelope(name, {...wrap(plain), body: {...plain, [key]: value}}), 'damaged', JSON.stringify(value))
      // One that is in the page by mistake is left out, and holds nothing back.
      assert.ok(!(key in bookBody({...fullProject(), [key]: value} as Project)))
    }
  }
})
test('text that Swift can’t store is refused, and nothing is normalized', () => {
  assert.throws(() => canonicalJSON({text: 'half \ud83c'}))
  assert.throws(() => hash('\udf27'))
  assert.throws(() => canonicalJSON({n: 1.5}))
  assert.throws(() => canonicalJSON({n: NaN}))
  assert.equal(canonicalJSON({b: undefined, a: 1}), '{"a":1}')
  assert.notEqual(canonicalJSON('\u00e9'), canonicalJSON('e\u0301'))
})

// Every field is sent, worked out here, or kept to this device. A new one
// has to be put in one of these lists, or this file doesn't compile.
type Fate = 'sent' | 'old' | 'part' | 'computed' | 'here'
const entry = {date: 'sent', title: 'sent', text: 'sent', goal: 'sent', origins: 'sent', ids: 'sent', floor: 'old', manuscripts: 'old',
  typed: 'old', importRanges: 'old', legacyCredit: 'old', pageWords: 'old', projectWords: 'old', projectDeficit: 'old', journalBulk: 'old', entered: 'old',
  projectEntered: 'old', projectGrowth: 'old', projectEdits: 'old', journalEdits: 'old', nonWriting: 'old', projectNonWriting: 'old', peakWords: 'old',
  startedAt: 'part', activeMs: 'part', breaks: 'part', timeline: 'part', sessionTimeline: 'part', badgeActiveMs: 'part', badgePeak: 'part', badgeTimeline: 'part',
  completedAt: 'part', breaksAtGoal: 'part', timeTo750Ms: 'part', survivors: 'computed', live: 'computed', tokens: 'computed',
  revision: 'here', updatedAt: 'here'} satisfies Record<keyof Entry, Fate>
const chapterFields = {id: 'sent', title: 'sent', text: 'sent', origins: 'sent', ids: 'sent', split: 'sent', joinedIds: 'sent', frozen: 'sent', firstPaste: 'sent',
  startedHere: 'sent', typed: 'old', writing: 'old', importRanges: 'old', written: 'old', credit: 'old', tokens: 'computed', sources: 'sent'} satisfies Record<keyof Chapter, Fate>
const project = {id: 'sent', title: 'sent', kind: 'sent', archived: 'sent', chapters: 'sent', target: 'sent', cast: 'sent', sceneBreak: 'sent', icon: 'sent', frozen: 'sent', legacyFloors: 'sent',
  written: 'old', credit: 'old', removedChapters: 'old', bank: 'computed', revision: 'here', updatedAt: 'here'} satisfies Record<keyof Project, Fate>
const draft = {date: 'sent', projectId: 'sent', chapterId: 'sent', ids: 'sent', origins: 'sent', activity: 'sent', chapterWords: 'sent', projectWords: 'sent', split: 'sent',
  splitIds: 'sent', joinedIds: 'sent', projectTitle: 'sent', title: 'sent', text: 'sent', typed: 'sent', updatedAt: 'sent'} satisfies Partial<Record<keyof DayDraft, Fate>>
const fields = (fates: Record<string, Fate>, fate: Fate) => Object.keys(fates).filter(key => fates[key] === fate)

const text = 'Rain all morning.', address = {origins: [[0, 17, 'typed', '2027-01-05']] as NonNullable<Entry['origins']>, ids: {0: [id(50), 0]} as NonNullable<Entry['ids']>}
const fullEntry = (): Required<Entry> => ({...blankEntry('2027-01-05'), title: 'Rain', text, goal: 500, ...address, floor: 4, manuscripts: {legacy: 3}, typed: [0, 4],
  importRanges: [], legacyCredit: 1, pageWords: 3, projectWords: 2, projectDeficit: 1, journalBulk: 1, entered: 0, projectEntered: 1, projectGrowth: 1, projectEdits: 1, journalEdits: 1,
  nonWriting: 1, projectNonWriting: 1, peakWords: 9, survivors: {}, live: {}, tokens: 'x', sessionTimeline: [], badgeActiveMs: 0, badgePeak: 0, badgeTimeline: [], breaksAtGoal: 0})
const fullChapter = (): Required<Chapter> => ({id: id(1), title: 'One', text, ...address, sources: {0: id(7)}, split: {from: id(2), date: '2027-01-05', at: 0, before: 0, words: 0}, joinedIds: [id(3)], frozen: 2,
  firstPaste: {date: '2027-01-05', words: 3}, startedHere: true, typed: [], writing: [], importRanges: [], written: 1, credit: {date: '2027-01-05', words: 1}, tokens: 'x'} as unknown as Required<Chapter>)
const fullProject = (): Required<Project> => ({id: id(9), title: 'Bus stops', kind: 'book', archived: true, chapters: [fullChapter()], target: {words: 9, mode: 'atLeast'}, cast: [['Mara', 'person']], sceneBreak: '🐑 ⁂', icon: 'sheep',
  frozen: 2, legacyFloors: {'2027-01-05': {date: '2027-01-05', words: 1}}, written: 2, credit: {date: '2027-01-05', words: 1}, removedChapters: [], bank: {}, revision: 3, updatedAt: 4})

test('every field of a page, chapter, manuscript and draft is accounted for', () => {
  assert.deepEqual(Object.keys(fullEntry()).sort(), Object.keys(entry).sort())
  assert.deepEqual(Object.keys(fullChapter()).sort(), Object.keys(chapterFields).sort())
  assert.deepEqual(Object.keys(fullProject()).sort(), Object.keys(project).sort())
  const never = ['revision', 'updatedAt', 'tokens', 'live', 'survivors', 'bank']
  const now = dayBody(fullEntry()), {origins: _, ids: __, ...before} = fullEntry(), old = dayBody(before)
  for (const key of fields(entry, 'sent')) assert.ok(key in now, key)
  for (const key of fields(entry, 'old').filter(key => key !== 'floor')) assert.ok(key in (old.legacy ?? {}), key)
  assert.deepEqual(now.legacy, {floor: 4, manuscripts: {legacy: 3}})
  const chapter = chapterBody(id(9), fullChapter()), oldChapter = chapterBody(id(9), {...fullChapter(), origins: 'old form' as never})
  for (const key of fields(chapterFields, 'sent')) assert.ok(key in chapter, key)
  assert.equal(chapter.legacy, undefined)
  for (const key of [...fields(chapterFields, 'old'), 'origins']) assert.ok(key in (oldChapter.legacy ?? {}), key)
  const {frozen: ___, ...unfrozen} = fullProject(), book = bookBody(fullProject()), oldBook = bookBody(unfrozen)
  for (const key of fields(project, 'sent')) assert.ok((key === 'chapters' ? 'order' : key) in book, key)
  for (const key of fields(project, 'old')) assert.ok(key in (oldBook.legacy ?? {}), key)
  const rows: DayDraft[] = [{date: '2027-01-05', projectId: id(9), chapterId: id(1), ...address, activity: 1, chapterWords: 2, projectWords: 2, splitIds: [id(4)], joinedIds: [id(3)],
    projectTitle: 'Bus stops', title: 'One', text, typed: [1], updatedAt: 5}, {date: '2027-01-05', projectId: id(9), chapterId: id(2), projectTitle: 'Bus stops', title: '', text: 'x', updatedAt: 5}]
  const [bookday] = bookdayBodies(rows)
  assert.ok(bookday)
  assert.deepEqual(bookdayDrafts(bookday), rows)
  assert.ok(Object.keys(rows[0] ?? {}).every(key => key in draft))
  for (const body of [now, old, chapter, oldChapter, book, oldBook]) for (const key of never) assert.ok(!(key in body), key)
  // And back, without a letter or a key lost.
  assert.equal(canonical(dayBody(syncEntry(now))), canonical(now))
  assert.equal(canonical(dayBody(syncEntry(old))), canonical(old))
  const other: ChapterBody = {id: id(2), book: id(9), title: '', text: '', origins: [], gone: false}
  const order: BookBody = {...book, order: [id(1), id(2)]}, made = syncProject(blankEntry('2027-01-06'), undefined, order, [chapter, other])
  assert.equal(canonical(bookBody(made)), canonical(order))
  assert.equal(canonical(chapterBody(id(9), made.chapters[0] as Chapter)), canonical(chapter))
})

test('an unknown field or format is held, and damage is told apart', () => {
  const body = dayBody({...blankEntry('2027-01-05'), text, ...address}), name = 'day.2027-01-05', good = wrap(body)
  assert.equal(typeof readEnvelope(name, good), 'object')
  assert.equal(readEnvelope(name, {...good, format: 2}), 'format')
  assert.equal(readEnvelope(name, {...good, body: {...body, mood: 'wet'}}), 'format')
  assert.equal(readEnvelope(name, {...good, body: {...body, text: 'Rain all evening.'}}), 'damaged')
  assert.equal(readEnvelope('day.2027-01-06', good), 'damaged')
  assert.equal(readEnvelope(name, {...good, trail: []}), 'damaged')
  assert.equal(readEnvelope(name, null), 'damaged')
  const chapter = chapterBody(id(9), fullChapter())
  assert.equal(readEnvelope('chapter.' + id(1), {...wrap(chapter), body: {...chapter, toString: 1}}), 'format')
  assert.ok(isDay(body) && isChapter(chapter) && isBook(bookBody(fullProject())))
  assert.deepEqual([nameOf.day(body), nameOf.chapter(chapter)], [name, 'chapter.' + id(1)])
})
test('key order follows UTF-8 for any letters', () => {
  const random = randomSource(7), letters = ['a', 'B', 'é', 'ｚ', '\ue000', '🌧', '𐀀', '漢', 'z']
  for (let i = 0; i < 500; i++) {
    const keys = [...new Set(Array.from({length: 6}, () => Array.from({length: 1 + random() % 3}, () => letters[random() % letters.length]).join('')))]
    const sorted = keys.toSorted((a, b) => { const hex = (s: string) => Array.from(bytes(s), n => n.toString(16).padStart(2, '0')).join(''); return hex(a) < hex(b) ? -1 : 1 })
    assert.equal(canonicalJSON(Object.fromEntries(keys.map(key => [key, 1]))), '{' + sorted.map(key => JSON.stringify(key) + ':1').join(',') + '}')
  }
})
