import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import test from 'node:test'
import {combine, type Arrival} from '../src/combine.ts'
import {hash} from '../src/hash.ts'
import {blankEntry, dailyCount, recordEdit, syncEntry, syncProject, trackProjects} from '../src/journal.ts'
import {commonLines, contains, mergeBadges, mergeBook, mergeBookday, mergeChapter, mergeDay, mergeOrder, mergeText, resolveOwners, restoreSecond} from '../src/merge.ts'
import {projected, validIds, validOrigins} from '../src/origins.ts'
import {canonical, dayBody, isBook, isChapter, nameOf, type BookBody, type ChapterBody, type DayBody, type Doc, type SyncBody} from '../src/records.ts'
import {randomSource} from './credit-seeds.ts'
import {unaccounted, type MergedTexts} from './line-accounts.ts'

const today = '2027-01-05', bookId = 'b0000000-0000-4000-8000-000000000000'
const uuid = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
let made = 0
/** Text typed here, with an address of its own. */
const typed = (text: string, id = `a0000000-0000-4000-8000-${String(++made).padStart(12, '0')}`): Doc =>
  text ? {text, origins: [[0, text.length, 'typed', today]], ids: {0: [id, 0]}} : {text, origins: []}
const day = (doc: Doc | string, more: Partial<DayBody> = {}): DayBody => ({date: today, goal: 750, ...typeof doc === 'string' ? typed(doc) : doc, ...more})
const chapter = (n: number, doc: Doc | string, more: Partial<ChapterBody> = {}): ChapterBody =>
  ({id: uuid(n), book: bookId, title: '', ...typeof doc === 'string' ? typed(doc) : doc, gone: false, ...more})
const book = (order: number[], more: Partial<BookBody> = {}): BookBody =>
  ({id: bookId, title: 'Bus stops', kind: 'book', archived: false, order: order.map(uuid), frozen: 0, ...more})
const base = <T extends SyncBody>(body: T) => ({kind: 'base', body}) as const, none = {kind: 'none'} as const
function covered(doc: Doc) {
  assert.ok(validOrigins(doc.origins, doc.text))
  assert.ok(doc.ids === undefined || validIds(doc.ids, doc.origins))
  assert.equal(doc.origins?.at(-1)?.[1] ?? 0, doc.text.length)
}
const library = (...bodies: SyncBody[]) => new Map(bodies.map(body => [
  isBook(body) ? nameOf.book(body) : isChapter(body) ? nameOf.chapter(body) : nameOf.day(body as DayBody), body] as const))
const words = (doc: Doc) => Object.values(projected(doc, today).starts).flat().length

test('example A: two new pages of one day become one, the cloud’s first', () => {
  const {body, notes} = mergeDay(base(day('')), day('Rain all morning.'), day('Bus to Plovdiv, front seat.'))
  assert.equal(body.text, 'Rain all morning.\nBus to Plovdiv, front seat.')
  assert.deepEqual(notes, [])
  assert.equal(words(body), 8)
})
test('example B: two versions of one paragraph both stay, with a pair and a note', () => {
  const old = day('The train was late.'), cloud = day('The night train was late.'), here = day('The train never came.')
  const {body, notes} = mergeDay(base(old), cloud, here)
  assert.equal(body.text, 'The night train was late.\nThe train never came.')
  assert.deepEqual(body.pairs?.map(({a, b}) => [a, b]), [[hash(cloud.text), hash(here.text)]])
  assert.deepEqual(notes.map(({kind, cloud, here}) => [kind, cloud, here]), [['pair', cloud.text, here.text]])
  // The same merge again gives the same IDs.
  assert.equal(canonical(mergeDay(base(old), cloud, here).body), canonical(body))
})
test('example C: changes to neighboring paragraphs both apply', () => {
  const {body, notes} = mergeDay(base(day('P\nQ')), day('P2\nQ'), day('P\nQ2'))
  assert.equal(body.text, 'P2\nQ2')
  assert.deepEqual(notes, [])
  assert.equal(body.pairs, undefined)
})
test('example D: a sentence added at the end meets a changed beginning', () => {
  const old = 'She waited at the station until dark.', cloud = 'Mara waited at the station until dark.', here = old + ' Nobody came.'
  for (const [a, b] of [[cloud, here], [here, cloud]] as const) {
    const {body, notes} = mergeDay(base(day(old)), day(a), day(b))
    assert.equal(body.text, 'Mara waited at the station until dark. Nobody came.')
    assert.deepEqual(notes, [])
    covered(body)
  }
  // Both added to the end, and one goes further.
  assert.equal(mergeText(typed(old), typed(old + ' Nobody'), typed(here)).text, here)
  assert.equal(mergeText(typed('Rain'), typed('Rain. No'), typed('Rain. Nobody')).text, 'Rain. No\nRain. Nobody')
  // A short line proves nothing.
  assert.equal(mergeText(typed('Dark.'), typed('So dark.'), typed('Dark. Cold.')).text, 'So dark.\nDark. Cold.')
})
test('quotes changed on one device don’t keep a paragraph from being merged', () => {
  const straight = `"Go," he said, and Anna's boat left the quay.`, curly = '“Go,” he said, and Anna’s boat left the quay.', old = typed(straight)
  const on = (doc: Doc, text: string): Doc => {
    // The same letters, so the same addresses.
    const extra = text.length - doc.text.length
    return extra ? {text, origins:[[0, doc.text.length, 'typed', today], [doc.text.length, text.length, 'typed', today]], ids:{0:doc.ids![0]!, 1:[`a0000000-0000-4000-8000-${String(++made).padStart(12, '0')}`, 0]}} : {...doc, text}
  }
  const front = typed('Early on. ' + straight), end = on(old, curly + ' It rained.')
  for (const [cloud, here, text] of [
    [front, end, 'Early on. ' + curly + ' It rained.'], [end, front, 'Early on. ' + curly + ' It rained.'],
    [on(old, curly), on(old, straight + ' It rained.'), curly + ' It rained.'], [on(old, straight + ' It rained.'), on(old, curly), curly + ' It rained.'],
    [on(old, curly + ' It rained.'), on(old, straight + ' It rained.'), curly + ' It rained.'], [on(old, straight + ' It rained.'), on(old, curly + ' It rained.'), curly + ' It rained.'],
    [on(old, curly + ' It'), on(old, straight + ' It rained.'), curly + ' It rained.'],
  ] as const) {
    const doc = mergeText(old, cloud, here)
    assert.equal(doc.text, text)
    assert.deepEqual(doc.made, [])
    covered(doc)
  }
})
test('a line that took over a word from the line above keeps its count on both devices', () => {
  // "Mac 0." became "Mac 1.\nMac 0." by typing "1.\nMac " after the first word.
  const [a, b, c] = [uuid(901), uuid(902), uuid(903)], run = (from: number, to: number) => [from, to, 'typed', today] as [number, number, 'typed', string]
  const old: Doc = {text: 'Mac 0.', origins: [run(0, 6)], ids: {0: [a, 0]}}
  const mine: Doc = {text: 'Mac 1.\nMac 0.', origins: [run(0, 4), run(4, 11), run(11, 13)], ids: {0: [a, 0], 1: [b, 0], 2: [a, 4]}}
  const other: Doc = {text: 'Mac 0.\nPhone.', origins: [run(0, 6), run(6, 13)], ids: {0: [a, 0], 1: [c, 0]}}
  const there = mergeText(old, other, mine), here = mergeText(old, mine, other)
  for (const doc of [there, here]) {
    assert.equal(doc.text, 'Mac 1.\nMac 0.\nPhone.')
    assert.equal(words(doc), 5)
    covered(doc)
  }
  assert.deepEqual(there.ids, here.ids)
})
test('without a common version, a line keeps the address that no other line has', () => {
  // "Two." was deleted and typed again. Both begin with a T, so the two lines
  // share letters, and each side has "Three." under another address.
  const [a, b, c] = [uuid(901), uuid(902), uuid(903)], run = (from: number, to: number) => [from, to, 'typed', today] as [number, number, 'typed', string]
  const back: Doc = {text: 'One.\nTwo.\nThree.', origins: [run(0, 6), run(6, 11), run(11, 16)], ids: {0: [a, 0], 1: [b, 0], 2: [a, 11]}}
  const gone: Doc = {text: 'One.\nThree.\nFour.', origins: [run(0, 6), run(6, 11), run(11, 17)], ids: {0: [a, 0], 1: [a, 11], 2: [c, 0]}}
  for (const doc of [mergeText(undefined, gone, back), mergeText(undefined, back, gone)]) {
    assert.equal(doc.text, 'One.\nTwo.\nThree.\nFour.')
    assert.equal(words(doc), 4)
    covered(doc)
  }
})
test('example E: an edit survives a deletion of the whole page', () => {
  assert.equal(mergeDay(base(day('P\nQ')), day(''), day('P2\nQ')).body.text, 'P2')
  assert.equal(mergeDay(base(day('P\nQ')), day('P2\nQ'), day('')).body.text, 'P2')
})
test('example F: opposite choices between two versions keep both', () => {
  const first = day('The train was late.'), start = mergeDay(base(first), day('One.'), day('Two.')).body
  const {pairs: _, ...rest} = start
  const left = {...rest, ...typed('One.')}, right = {...rest, ...typed('Two.')}
  const {body, notes} = mergeDay(base(start), left, right)
  assert.equal(body.text, 'One.\nTwo.')
  assert.deepEqual(body.pairs, start.pairs)
  assert.deepEqual(notes.map(note => note.kind), ['pair'])
  // The same choice on both is a choice.
  assert.equal(mergeDay(base(start), left, {...left}).body.text, 'One.')
  assert.equal(mergeDay(base(start), left, start).body.pairs, undefined)
})
test('example H: a chapter deleted on one device and edited on another returns to its place', () => {
  const old = chapter(7, 'The end.'), cloud = {...old, gone: true, after: uuid(6)}, here = chapter(7, 'A new end.')
  const lib = library(book([6, 7, 8]), chapter(6, 'Six.'), here, chapter(8, 'Eight.'))
  const {docs, notes} = combine([{name: 'chapter.' + uuid(7), cloud, base: old, here}, {name: 'book.' + bookId, cloud: book([6, 8]), base: book([6, 7, 8]), here: book([6, 7, 8])}], lib, 'iphone')
  const back = docs.get('chapter.' + uuid(7)) as ChapterBody
  assert.equal(back.gone, false)
  assert.equal(back.text, 'A new end.')
  assert.equal(back.after, undefined)
  assert.deepEqual((docs.get('book.' + bookId) as BookBody).order, [6, 7, 8].map(uuid))
  assert.deepEqual(notes.map(note => note.kind), ['returned'])
  // An untouched chapter is deleted here too, and nobody is told twice.
  const plain = combine([{name: 'chapter.' + uuid(7), cloud, base: old, here: old}, {name: 'book.' + bookId, cloud: book([6, 8]), base: book([6, 7, 8]), here: book([6, 7, 8])}],
    library(book([6, 7, 8]), chapter(6, 'Six.'), old, chapter(8, 'Eight.')), 'iphone')
  assert.equal((plain.docs.get('chapter.' + uuid(7)) as ChapterBody).gone, true)
  assert.deepEqual((plain.docs.get('book.' + bookId) as BookBody).order, [6, 8].map(uuid))
  assert.deepEqual(plain.notes, [])
})
test('example I: a chapter joined into another and edited returns without counting twice', () => {
  const four = chapter(4, 'Four.', {frozen: 1}), five = chapter(5, 'Five.', {frozen: 1}), old = book([4, 5], {frozen: 2})
  const joined = chapter(4, {text: 'Four.\nFive.', origins: [[0, 11, 'legacy']]}, {joinedIds: [uuid(5)], frozen: 2}), edited = {...five, ...typed('Five, longer.')}
  const {docs, notes} = combine([{name: 'chapter.' + uuid(4), cloud: joined, base: four, here: four}, {name: 'chapter.' + uuid(5), cloud: {...five, gone: true, after: uuid(4)}, base: five, here: edited},
    {name: 'book.' + bookId, cloud: book([4], {frozen: 2}), base: old, here: old}], library(old, four, edited), 'mac')
  assert.equal((docs.get('chapter.' + uuid(4)) as ChapterBody).text, 'Four.\nFive.')
  const back = docs.get('chapter.' + uuid(5)) as ChapterBody
  assert.equal(back.text, 'Five, longer.')
  assert.equal(back.frozen, undefined)
  assert.deepEqual((docs.get('book.' + bookId) as BookBody).order, [4, 5].map(uuid))
  assert.deepEqual(notes.map(note => note.kind), ['returned'])
})
test('example J: an edit stays in the old chapter when its paragraph moved to another', () => {
  const one = chapter(1, 'Stay.\nMove me.'), two = chapter(2, 'Two.'), lib = book([1, 2]), edited = {...one, ...typed('Stay.\nMove me, please.')}
  const {docs, notes} = combine([{name: 'chapter.' + uuid(1), cloud: {...one, ...typed('Stay.')}, base: one, here: edited}, {name: 'chapter.' + uuid(2), cloud: {...two, ...typed('Two.\nMove me.')}, base: two, here: two}],
    library(lib, edited, two), 'mac')
  assert.equal((docs.get('chapter.' + uuid(1)) as ChapterBody).text, 'Stay.\nMove me, please.')
  assert.equal((docs.get('chapter.' + uuid(2)) as ChapterBody).text, 'Two.\nMove me.')
  assert.deepEqual(notes, [])
})
test('example K: chapters moved and added on both sides', () => {
  assert.deepEqual(mergeOrder(['1', '2', '3'], ['1', '2', '3', '4'], ['3', '1', '2', '5']), ['3', '1', '2', '5', '4'])
  assert.deepEqual(mergeOrder(['1', '2', '3'], ['2', '1', '3'], ['1', '3', '2']).length, 3)
  const all = [1, 2, 3].map(n => chapter(n, 'x'))
  // A list can't lose a chapter by leaving it out.
  assert.deepEqual(mergeBook(base(book([1, 2, 3])), book([1, 3]), book([1, 2, 3]), all).body.order, [1, 2, 3].map(uuid))
})
test('example N: when both of the last two chapters were deleted, one comes back', () => {
  const one = chapter(1, 'One.'), two = chapter(2, 'Two.'), old = book([1, 2])
  const lib = library(book([1]), one, {...two, gone: true, after: uuid(1)})
  const {docs, notes} = combine([{name: 'chapter.' + uuid(1), cloud: {...one, gone: true}, base: one, here: one}, {name: 'book.' + bookId, cloud: book([2]), base: old, here: book([1])}], lib, 'iphone')
  assert.equal((docs.get('chapter.' + uuid(1)) as ChapterBody).gone, false)
  assert.equal(docs.get('chapter.' + uuid(2)), undefined)
  assert.deepEqual((docs.get('book.' + bookId) as BookBody).order, [uuid(1)])
  assert.deepEqual(notes.map(note => note.kind), ['lastChapter'])
})

test('without a base, a page keeps every line once and a chapter goes beside the other', () => {
  assert.equal(mergeDay(none, day('One.\nTwo.'), day('One.\nThree.')).body.text, 'One.\nTwo.\nThree.')
  const cloud = chapter(4, 'Dawn.'), here = chapter(4, 'Night.'), {body, extra, notes} = mergeChapter(none, cloud, here, {from: 'iphone', shown: 'Chapter 4'})
  assert.equal(body.text, 'Dawn.')
  assert.equal(extra?.text, 'Night.')
  assert.equal(extra?.title, 'Chapter 4 (from iPhone)')
  assert.equal(extra?.after, cloud.id)
  assert.deepEqual(notes.map(note => note.kind), ['beside'])
  assert.deepEqual(['ipad', 'mac', 'web'].map(from => mergeChapter(none, cloud, here, {from: from as 'ipad'}).extra?.title),
    ['Chapter (from iPad)', 'Chapter (from Mac)', 'Chapter (from web)'])
  const {docs} = combine([{name: nameOf.chapter(cloud), cloud, here}], library(book([4, 5]), here, chapter(5, 'Five.')), 'web')
  assert.deepEqual((docs.get('book.' + bookId) as BookBody).order.length, 3)
  assert.equal((docs.get('chapter.' + (docs.get('book.' + bookId) as BookBody).order[1]) as ChapterBody).title, 'Chapter 1 (from web)')
})
test('a scene break moved there and added here is not taken for one', () => {
  const {text} = mergeText(typed('***\nOne.'), typed('One.\nTwo.\n***'), typed('***\nOne.\n***'))
  assert.equal(text.match(/\*\*\*/g)?.length, 2)
  // Added in the same place on both, it is one.
  assert.equal(mergeText(typed('***\nOne.'), typed('***\nOne.\n***'), typed('***\nOne.\n***\nTwo.')).text, '***\nOne.\n***\nTwo.')
})
test('equal chapters without a base stay one chapter', () => {
  const doc = typed('Gulls.\n\nRain.')
  for (const [cloud, here] of [[doc, doc], [doc, typed('Gulls.\n\nRain.')], [doc, typed('Rain.')], [typed('Gulls.'), doc]] as const) {
    const {body, extra, notes} = mergeChapter(none, chapter(1, cloud), chapter(1, here), {from: 'mac'})
    assert.equal(extra, undefined)
    assert.equal(body.text, doc.text)
    assert.deepEqual(notes, [])
  }
  assert.ok(contains('a\n\nb\nc', 'a\nc'))
  assert.ok(!contains('a\nb', 'b\na'))
  assert.ok(!contains('a', 'a\na'))
})

test('the icon of a manuscript and the mark for its scene breaks', () => {
  const all = [chapter(1, 'x')], plain = book([1]), was = book([1], {icon: 'sheep', sceneBreak: '⁂'}), look = ({icon, sceneBreak}: BookBody) => [icon, sceneBreak]
  // One side changed it, or took it away.
  assert.deepEqual(look(mergeBook(base(was), {...was, icon: 'feather'}, {...was, sceneBreak: '~'}, all).body), ['feather', '~'])
  assert.deepEqual(look(mergeBook(base(was), plain, {...was, title: 'Trams'}, all).body), [undefined, undefined])
  assert.deepEqual(look(mergeBook(base(was), {...was, title: 'Trams'}, plain, all).body), [undefined, undefined])
  assert.deepEqual(look(mergeBook(base(plain), {...plain, title: 'Trams'}, was, all).body), ['sheep', '⁂'])
  // Both did. The cloud's stays, and every device sees the same.
  const both = mergeBook(base(was), {...was, icon: 'feather'}, {...was, icon: 'tree-pine'}, all)
  assert.deepEqual([both.body.icon, both.notes], ['feather', []])
  // Without a common version, a manuscript that has no look takes the one there is.
  assert.deepEqual(look(mergeBook(none, plain, was, all).body), ['sheep', '⁂'])
  assert.deepEqual(look(mergeBook(none, {...plain, icon: 'feather'}, was, all).body), ['feather', '⁂'])
  // It reaches the manuscript, and goes when it is taken away elsewhere.
  const made = syncProject(blankEntry(today), undefined, was, all)
  assert.deepEqual([made.icon, made.sceneBreak], ['sheep', '⁂'])
  const next = syncProject(blankEntry(today), made, plain, all)
  assert.ok(!('icon' in next) && !('sceneBreak' in next))
})
test('at the first joining, a title or target that only one side has stays, and nobody is told that it went', () => {
  const target = {words: 80_000, mode: 'atLeast'} as const, titled = {title: 'The night train'}
  for (const [cloud, here] of [[day('Mac.'), day('Phone.', titled)], [day('Mac.', titled), day('Phone.')]] as const) {
    const {body, notes} = mergeDay(none, cloud, here)
    assert.deepEqual([body.title, notes], [titled.title, []])
  }
  const all = [chapter(1, 'x')]
  for (const [cloud, here] of [[book([1], {title: ''}), book([1], {target})], [book([1], {target}), book([1])]] as const) {
    const {body, notes} = mergeBook(none, cloud, here, all)
    assert.deepEqual([body.title, body.target, notes], ['Bus stops', target, []])
  }
  // A chapter is one with the other only if its text is the same or goes on.
  for (const [cloud, here] of [[chapter(1, 'Rain.'), chapter(1, 'Rain.', titled)], [chapter(1, 'Rain.\nSnow.', titled), chapter(1, 'Rain.')]] as const) {
    const {body, notes, extra} = mergeChapter(none, cloud, here)
    assert.deepEqual([body.title, notes, extra], [titled.title, [], undefined])
  }
  // Both have one: iCloud's stays, and the other is in a note.
  const {body, notes} = mergeDay(none, day('Mac.', {title: 'Trams'}), day('Phone.', titled))
  assert.deepEqual([body.title, notes.map(({kind, here}) => [kind, here])], ['Trams', [['title', titled.title]]])
  // With a common version, a title that was taken away stays away.
  const old = day('Rain.', titled)
  assert.equal(mergeDay(base(old), day('Rain.'), old).body.title, undefined)
  assert.equal(mergeBook(base(book([1], {target})), book([1]), book([1], {target}), all).body.target, undefined)
})
test('titles, goals and the other fields', () => {
  const old = day('x', {title: 'Old'}), a = {...old, title: 'Cloud', goal: 500}, b = {...old, title: 'Here', goal: 600}
  const {body, notes} = mergeDay(base(old), a, b)
  assert.deepEqual([body.title, body.goal], ['Cloud', 500])
  assert.deepEqual(notes.map(({kind, here}) => [kind, here]), [['title', 'Here']])
  assert.deepEqual([mergeDay(base(old), old, b).body.title, mergeDay(base(old), old, b).body.goal], ['Here', 600])
  const cast = (...names: string[]) => names.map((name): [string, string] => [name, 'person'])
  const all = [chapter(1, 'x')], was = book([1], {cast: cast('Ana', 'Mara'), target: {words: 100, mode: 'atLeast'}})
  const merged = mergeBook(base(was), {...was, cast: cast('Ana', 'Mara', 'Ivo'), archived: true}, {...was, cast: cast('Mara', 'Petar'), target: {words: 200, mode: 'atLeast'}}, all).body
  assert.deepEqual(merged.cast?.map(([name]) => name).sort(), ['Ivo', 'Mara', 'Petar'])
  assert.equal(merged.archived, true)
  assert.equal(merged.target?.words, 200)
  const many = (letter: string) => cast(...Array.from({length: 150}, (_, i) => letter + i)), full = mergeBook(base(was), {...was, cast: many('a')}, {...was, cast: many('b')}, all)
  assert.equal(full.body.cast?.length, 200)
  assert.deepEqual(full.notes.map(note => note.kind), ['cast'])
  assert.deepEqual(mergeBadges({earned: {a: '2027-01-05', b: '2027-01-02'}}, {earned: {a: '2027-01-04', c: '2027-01-09'}}).earned,
    {a: '2027-01-04', b: '2027-01-02', c: '2027-01-09'})
  const row = (n: number, text: string, updatedAt: number) => ({chapterId: uuid(n), projectTitle: 'Bus stops', title: '', text, updatedAt})
  const drafts = (...rows: ReturnType<typeof row>[]) => ({date: today, book: bookId, rows})
  const rows = mergeBookday(base(drafts(row(1, 'a', 1), row(2, 'b', 1))), drafts(row(1, 'a2', 5), row(2, 'b', 1)), drafts(row(1, 'a3', 6), row(3, 'c', 1)))
  assert.deepEqual(rows.body.rows.map(r => r.text), ['a3', 'c'])
  assert.deepEqual(rows.notes.map(({cloud, here}) => [cloud, here]), [['a2', 'a3']])
  // What was deleted on one side stays when nothing may be.
  const kept = mergeBookday(base(drafts(row(1, 'a', 1), row(2, 'b', 1))), drafts(row(1, 'a', 1)), drafts(row(1, 'a3', 6), row(2, 'b', 1)), true)
  assert.deepEqual(kept.body.rows.map(r => r.text), ['a3', 'b'])
})

test('a large deletion made elsewhere is asked about, a move or a join is not', () => {
  const long = Array.from({length: 250}, (_, i) => 'word' + i).join(' '), one = chapter(1, long, {title: 'Seven'}), two = chapter(2, 'Two.'), old = book([1, 2])
  const ask = (...arrivals: Arrival[]) => combine(arrivals, library(old, one, two), 'mac').removals
  const gone = {name: nameOf.chapter(one), cloud: {...one, gone: true}, base: one, here: one}, order = {name: 'book.' + bookId, cloud: book([2]), base: old, here: old}
  assert.deepEqual(ask(gone, order), [{name: gone.name, title: 'Seven', words: 250, chapter: true}])
  assert.deepEqual(ask(gone, order, {name: nameOf.chapter(two), cloud: {...two, ...typed('Two.\n' + long), joinedIds: [one.id]}, base: two, here: two}), [])
  const cut = {name: gone.name, cloud: {...one, ...typed(long.split(' ').slice(0, 100).join(' '))}, base: one, here: one}
  assert.deepEqual(ask(cut), [{name: gone.name, title: 'Seven', words: 150, chapter: false}])
  assert.deepEqual(ask({...cut, cloud: {...one, ...typed(long.split(' ').slice(0, 200).join(' '))}}), [])
  assert.deepEqual(ask(cut, {name: nameOf.chapter(two), cloud: {...two, ...typed('Two.\n' + long.split(' ').slice(100).join(' '))}, base: two, here: two}), [])
  // Keep it: nothing here goes, and nothing doubles.
  const kept = combine([{...gone, keep: true}, order], library(old, one, two), 'mac').docs
  assert.equal((kept.get(gone.name) as ChapterBody).gone, false)
  assert.equal((kept.get(gone.name) as ChapterBody).text, long)
  assert.deepEqual((kept.get('book.' + bookId) as BookBody).order.length, 2)
  assert.equal(mergeText(typed('A.\nB.'), typed('A.'), typed('A.\nB.'), [], true).text, 'A.\nB.')
})
test('a list that names a chapter we never got waits', () => {
  const {docs, incomplete} = combine([{name: 'book.' + bookId, cloud: book([1, 9]), base: book([1]), here: book([1])}], library(book([1]), chapter(1, 'x')), 'mac')
  assert.deepEqual(incomplete, ['book.' + bookId])
  assert.equal(docs.has('book.' + bookId), false)
})

test('one passage in two documents counts in the first, on every device', () => {
  const doc = typed('The same words.'), page = day(doc), late = {...page, date: '2027-01-06'}, one = chapter(1, doc)
  for (const docs of [[one, late, page], [page, one, late]]) {
    resolveOwners(docs)
    const owner = docs.find(body => 'date' in body && body.date === today) as DayBody
    assert.deepEqual(owner.ids, doc.ids)
    for (const body of docs) if (body !== owner) assert.equal((body as DayBody).ids, undefined)
    docs.forEach(body => covered(body as Doc))
  }
  assert.deepEqual(one.ids, doc.ids, 'the originals are untouched')
})
test('the second of two versions takes its credit back when the first goes', () => {
  const old = typed('The train was late again today.'), here = {...typed('x'), text: 'The train never came again today.', origins: [[0, 33, 'typed', today]] as Doc['origins'], ids: old.ids}
  const start = mergeDay(base(day(old)), day({...old, text: 'The night train was late again.', origins: [[0, 31, 'typed', today]]}), day(here)).body
  resolveOwners([start])
  const second = start.text.split('\n')[1] ?? '', left = {...start, ...typed(second)}
  const back = restoreSecond({...left, origins: [[0, second.length, 'pasted']] as Doc['origins'], ids: undefined})
  assert.equal(back.pairs, undefined)
  assert.equal(words(back), 6)
  covered(back)
  assert.equal(restoreSecond(start), start)
})

test('random texts: nothing new is lost, blank lines never double, and twice is once', () => {
  const lines = ['Rain.', 'Café.', 'Cafe\u0301.', '🌧️ Rain.', 'Two words.', 'Two words. More.', 'A long line that ends in the same twenty letters.', '', '', '  ', 'No.', 'No.']
  let kept = 0
  for (let seed = 1; seed <= 3000; seed++) {
    const random = randomSource(seed), mark = seed % 5 ? '\n' : '\r\n', some = () => Array.from({length: random() % 7}, () => lines[random() % lines.length] ?? '')
    const change = (from: string[]) => {
      const next = from.map(line => line.trim() && random() % 5 === 0 ? line + ' ' + random() % 100 : line)
      for (let n = random() % 4; n--;) next.splice(random() % (next.length + 1), random() % 3, ...some().slice(0, random() % 3).map(line => random() % 2 && line.trim() ? line + ' ' + random() % 100 : line))
      return next
    }
    const was = some(), texts: MergedTexts = {base: was.join(mark), cloud: change(was).join(mark), local: change(was).join(mark), result: ''}
    if (seed % 4 === 0) delete texts.base
    const cloud = day(texts.cloud), here = day(texts.local), old = texts.base === undefined ? undefined : day(texts.base)
    const name = 'day.' + today, body = combine([{name, cloud, base: old, here}], library(here), 'mac').docs.get(name) as DayBody
    texts.result = body.text
    assert.deepEqual(unaccounted(texts), [], JSON.stringify(texts))
    covered(body)
    const blank = (text: string) => Math.max(0, ...text.split(/\S.*/).map(gap => gap.split('\n').length))
    // Two breaks can meet where a line went, but blank lines never add up.
    assert.ok(blank(body.text) <= Math.max(blank(texts.cloud), blank(texts.local), blank(texts.base ?? '')) + 1, JSON.stringify(texts))
    for (const {a, b} of body.pairs ?? []) { kept++; assert.notEqual(a, hash('')); assert.notEqual(b, hash('')) }
    // The same cloud version arriving again changes nothing, not even an address.
    const again = combine([{name, cloud, base: cloud, here: body}], library(body), 'mac')
    assert.equal(canonical(again.docs.get(name) ?? body), canonical(body))
    assert.deepEqual(again.notes, [])
    assert.equal(mergeDay(base(cloud), cloud, body).body.text, body.text)
    assert.equal(canonical(mergeDay(base(body), body, body).body), canonical(body))
  }
  assert.ok(kept > 200, String(kept))
})
test('long texts with repeated lines are compared quickly', () => {
  const a = Array.from({length: 6000}, (_, i) => i % 3 ? 'Line ' + i : '***'), b = a.flatMap((line, i) => i % 7 ? i % 11 ? [line] : [line, 'New ' + i] : [])
  const start = Date.now(), pairs = commonLines(a, b)
  assert.ok(Date.now() - start < 2000)
  assert.ok(pairs.length > 5000)
  pairs.forEach(([i, j], at) => {
    assert.equal(a[i], b[j])
    const [x, y] = pairs[at - 1] ?? [-1, -1]
    assert.ok(i > x && j > y)
  })
})

test('the shared merges: every good one is what comes out, every broken one is refused', async () => {
  const root = new URL('./fixtures/merges/', import.meta.url)
  let good = 0, broken = 0
  for (const name of (await readdir(root)).filter(name => name.endsWith('.json'))) {
    const {ok, ...texts} = JSON.parse(await readFile(new URL(name, root), 'utf8')) as MergedTexts & {ok: boolean}
    assert.equal(unaccounted(texts).length === 0, ok, name)
    const chapters = name.includes('chapter'), from = texts.base === undefined ? none : texts.base
    const {body, extra} = chapters ? mergeChapter(from === none ? none : base(chapter(1, texts.base ?? '')), chapter(1, texts.cloud), chapter(1, texts.local)) :
      {...mergeDay(from === none ? none : base(day(texts.base ?? '')), day(texts.cloud), day(texts.local)), extra: undefined}
    if (ok) { good++; assert.deepEqual([body.text, extra?.text], [texts.result, texts.extra], name) }
    else { broken++; assert.notEqual(body.text + extra?.text, texts.result + texts.extra, name) }
  }
  assert.ok(good >= 10 && broken >= 10)
})

test('a page and a book from before word addresses keep their totals when both sides changed them', () => {
  const name = 'day.' + today, page: DayBody = {date: today, goal: 750, text: 'One two three.', legacy: {typed: [0, 14], pageWords: 3, peakWords: 3}}
  const cloud = {...page, text: 'One two three.\nFrom an old app.', legacy: {typed: [0, 31], pageWords: 7, peakWords: 7}}
  const here: DayBody = {date: today, goal: 750, text: 'One two three.\nHere.', origins: [[0, 15, 'legacy'], [15, 20, 'typed', today]], ids: {1: [uuid(70), 0]}, legacy: {floor: 3}}
  const {docs, notes} = combine([{name, cloud, base: page, here}], library(here), 'mac'), day = docs.get(name) as DayBody
  assert.equal(day.text, 'One two three.\nFrom an old app.\nHere.')
  assert.deepEqual(notes, [])
  covered(day)
  assert.equal(dailyCount(syncEntry(day)), 8)

  const old = (n: number, text: string, written: number): ChapterBody => ({id: uuid(n), book: bookId, title: '', text, gone: false, legacy: {written}})
  const {frozen: _, ...plain} = book([1, 2]), before: BookBody = {...plain, legacy: {written: 40}}
  const one = old(1, 'First chapter here.', 30), two = old(2, 'Second one.', 10), theirs = old(1, 'First chapter here.\nMore.', 31)
  const ours = {...one, text: 'First chapter, here.'}, merged = combine([{name: nameOf.chapter(one), cloud: theirs, base: one, here: ours}], library(before, ours, two), 'ipad').docs
  const now = merged.get('book.' + bookId) as BookBody, first = merged.get(nameOf.chapter(one)) as ChapterBody, other = merged.get(nameOf.chapter(two)) as ChapterBody
  assert.equal(first.text, 'First chapter, here.\nMore.')
  assert.equal(now.legacy, undefined)
  assert.equal(now.frozen, 40)
  assert.ok((first.frozen ?? 0) + (other.frozen ?? 0) <= 40)
  assert.ok((first.frozen ?? 0) >= 30)
  assert.equal(now.order.length, 2)
  // A record nobody else changed is taken as it is, old or not.
  assert.equal(combine([{name, cloud, base: page, here: page}], library(page), 'mac').docs.get(name), cloud)
})
test('documents built from bodies keep this journal’s minutes and give the same body back', () => {
  const entry = blankEntry(today)
  recordEdit(entry, 'Rain all morning.', 1e12, 0, 'insertText', 'Rain all morning.', {start: 0, end: 0})
  recordEdit(entry, 'Rain all morning. Bus.', 1e12 + 60000, 1e12, 'insertText', ' Bus.', {start: 17, end: 17})
  const sent = dayBody(entry), {body} = mergeDay(base(day('')), day('Tea.'), sent), next = syncEntry(body, entry)
  assert.equal(canonical(dayBody(next)), canonical(body))
  assert.deepEqual([next.activeMs, next.breaks, next.timeline, next.startedAt], [entry.activeMs, entry.breaks, entry.timeline, entry.startedAt])
  assert.equal(dailyCount(next), 5)
  const bodies = [chapter(1, 'One word.', {frozen: 3}), chapter(2, 'Two more words.', {split: {from: uuid(9), date: today, at: 0, before: 0, words: 0}, frozen: 9})]
  const project = syncProject(next, undefined, book([2, 1], {frozen: 5}), bodies)
  trackProjects(next, [project], new Map([[today, next]]))
  assert.deepEqual(project.chapters.map(c => c.id), [uuid(2), uuid(1)])
  assert.equal(project.chapters[0]?.split, undefined)
  assert.equal(project.chapters.reduce((sum, c) => sum + (c.frozen ?? 0), 0), 5)
  assert.equal(dailyCount(next), 10)
  const fewer = syncProject(next, project, book([1], {frozen: 5}), bodies.slice(0, 1))
  assert.deepEqual(fewer.removedChapters?.map(c => c.id), [uuid(2)])
  assert.equal(dailyCount(next), 7)
})
