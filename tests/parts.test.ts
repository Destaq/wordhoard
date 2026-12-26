import assert from 'node:assert/strict'
import test from 'node:test'
import {blankEntry, dailyCount} from '../src/journal.ts'
import {allTimes, applyParts, closedWords, countSet, dayTotals, mergeParts, missingWords, openWords, ownPart, ownTimes, partBefore, placedWords, showing, type Places, type Shown} from '../src/parts.ts'
import type {Part} from '../src/records.ts'
import type {Entry, TimelinePoint, WordSet} from '../src/types.ts'

const date = '2027-01-05', minute = 60_000, morning = Date.UTC(2027, 0, 5, 8), book = 'b0000000-0000-4000-8000-000000000000', second = 'b0000000-0000-4000-8000-000000000001'
const set = (id: string, from: number, to: number): WordSet => to > from ? {[id]: Array.from({length: to - from}, (_, i) => (from + i) * 5)} : {}
const page = (words: WordSet, books: Record<string, WordSet> = {}): Places => ({page: words, books})
const part = (writer: string, words: Places, closed = false, more: Partial<Part> = {}): Part =>
  ({date, writer, closed, ...words, activeMs: 0, breaks: 0, timeline: [], peak: 0, removedOld: 0, ...more})
const total = (parts: Part[], now: Places) => { const day = dayTotals(parts, now); return day.pageWords + day.projectWords }
/** A page with this many words, each with its address, and the minutes of a part. */
const closedDay = (more: Partial<Entry> = {}): Entry => ({...blankEntry(date), text: 'x', origins: [[0, 1, 'typed', date]], survivors: {}, ...more})

test('part example 1: 400 words here and 350 there meet the goal', () => {
  const phone = part('phone', page(set('a', 0, 400)), true), mac = part('mac', page(set('b', 0, 350)), true), now = page({...set('a', 0, 400), ...set('b', 0, 350)})
  const day = applyParts(closedDay(), [phone, mac], now)
  assert.equal(dailyCount(day), 750)
  assert.equal(day.date, date)
  assert.equal(dailyCount(day) >= day.goal, true)
})
test('part example 2: a later cut takes the words away everywhere', () => {
  const written = page(set('a', 0, 1000)), phone = part('phone', openWords(written, undefined, []))
  // The Mac holds the text too, but the iPhone reported the words first.
  const mac = part('mac', openWords(written, undefined, [phone]))
  assert.equal(countSet(mac.page), 0)
  const left = page(set('a', 0, 600)), closed = part('phone', openWords(left, phone, [mac]), true)
  assert.equal(countSet(closed.page), 600)
  assert.equal(total([closed, mac], left), 600)
  assert.equal(total([mac, closed], written), 600)
})
test('part example 3: late words raise a closed day', () => {
  const phone = part('phone', page(set('a', 0, 500)), true), late = part('mac', page(set('b', 0, 300)))
  assert.equal(total([phone], page(set('a', 0, 500))), 500)
  assert.equal(total([phone, late], page({...set('a', 0, 500), ...set('b', 0, 300)})), 800)
})
test('a closed part takes in a word that nobody reports any more, and nothing else', () => {
  const closing = page(set('a', 0, 10)), mac = part('mac', page({}), true), phone = part('phone', page(set('a', 0, 4)), true)
  const now = page({...set('a', 0, 8), ...set('later', 0, 5)}), grown = part('mac', closedWords(mac, closing, now, [phone]), true)
  assert.deepEqual(grown.page, set('a', 4, 8))
  assert.equal(total([grown, phone], now), 8)
  assert.deepEqual(closedWords(grown, closing, page({}), [phone]).page, grown.page, 'it never falls')
})
test('a word counts once, where it is now', () => {
  const a = part('a', page(set('x', 0, 10), {[book]: set('y', 0, 5)}), true), b = part('b', page(set('x', 5, 15), {[second]: set('y', 0, 5)}), true)
  const day = dayTotals([a, b], page(set('x', 0, 12), {[second]: {...set('y', 0, 5), ...set('x', 12, 13)}}))
  assert.equal(day.pageWords, 14)
  assert.deepEqual(day.manuscripts, {[second]: 6})
  assert.equal(countSet(day.survivors), 20)
  // Gone from the text: the page, then the lower book ID.
  assert.deepEqual(dayTotals([b, a], page({})).manuscripts, {[book]: 5})
  assert.deepEqual(dayTotals([a, b], page({})), dayTotals([b, a], page({})))
})
test('numbers from two devices are never added for the same words', () => {
  const old = closedDay({survivors: set('x', 0, 100), pageWords: 60, manuscripts: {[book]: 40}, projectWords: 40})
  const one = partBefore(old, page(set('x', 0, 20))), two = {...partBefore(old, page(set('x', 0, 50))), writer: 'mac'}
  assert.deepEqual([one.writer, one.closed, countSet(one.page), one.other?.page, one.other?.books], ['before', true, 20, 40, {[book]: 40}])
  for (const parts of [[one, two], [two, one], [one, one]]) {
    const day = dayTotals(parts, page(set('x', 0, 20)))
    assert.equal(day.pageWords + day.projectWords, 100)
    assert.equal(countSet(day.survivors), 100)
  }
  assert.equal(missingWords(two, [one]), undefined)
  const more = missingWords(part('mac', page({...set('x', 0, 20), ...set('z', 0, 7)}), true, {activeMs: 9 * minute}), [one])
  assert.deepEqual([more?.page, more?.activeMs], [set('z', 0, 7), 0])
  const numbers = partBefore({...blankEntry(date), text: 'x', origins: [[0, 1, 'legacy']], pageWords: 12, manuscripts: {[book]: 3, legacy: 2}}, page({}))
  assert.deepEqual(numbers.legacy, {page: 12, books: {[book]: 3}})
  assert.equal(total([numbers], page({})), 15)
  assert.deepEqual(mergeParts(numbers, {...numbers, legacy: {page: 9, books: {[book]: 5}}}).legacy, {page: 12, books: {[book]: 5}})
})
test('two versions of one part keep the words of both and the longer time', () => {
  const a = part('mac', page(set('x', 0, 5)), false, {activeMs: 5, breaks: 2, timeline: [[morning, 3]]}), b = part('mac', page(set('x', 3, 9)), true, {activeMs: 8, breaks: 1, timeline: [[morning, 3], [morning + minute, 9]]})
  const both = mergeParts(a, b)
  assert.deepEqual([both.page, both.closed, both.activeMs, both.breaks, both.timeline.length], [set('x', 0, 9), true, 8, 2, 2])
  assert.deepEqual(mergeParts(b, a), both)
})

const line = (start: number, ...counts: number[]): TimelinePoint[] => counts.map((n, i) => [start + i * minute, n])
const wrote = (start: number, ms: number, breaks: number, ...counts: number[]): Entry =>
  ({...blankEntry(date), startedAt: start, activeMs: ms, breaks, timeline: line(start, ...counts), sessionTimeline: line(start, ...counts), peakWords: Math.max(...counts)})
test('exchanging a day ten times without typing moves no minutes, breaks or points', () => {
  const none = page({}), days = new Map([['phone', wrote(morning, 20 * minute, 1, 5, 9, 14)], ['mac', wrote(morning + 1.5 * minute, 7 * minute, 2, 3, 6)]])
  const parts = new Map<string, Part>(), shown = new Map<string, Shown>()
  let after: Entry | undefined
  for (let round = 0; round < 10; round++) for (const [writer, entry] of days) {
    parts.set(writer, ownPart(entry, writer, none, false, shown.get(writer)))
    if (parts.size < 2) continue
    for (const [name, page] of days) {
      const own = parts.get(name)
      assert.ok(own)
      const next = applyParts(page, [...parts.values()], none)
      days.set(name, next)
      shown.set(name, showing(next, own))
    }
    const now = days.get('mac') as Entry
    assert.deepEqual([now.activeMs, now.breaks, now.timeline.at(-1)?.[1], now.startedAt], [27 * minute, 3, 20, morning])
    after ??= now
    assert.deepEqual(now, after)
    assert.deepEqual(days.get('phone'), after)
  }
  // And typing afterwards adds only what is new.
  const entry = structuredClone(days.get('phone') as Entry), before = parts.get('phone') as Part
  entry.activeMs += minute
  entry.timeline.push([morning + 9 * minute, 25])
  const more = ownTimes(entry, 'phone', shown.get('phone'))
  assert.equal(more.activeMs, 21 * minute)
  assert.deepEqual(more.timeline, [...before.timeline, [morning + 9 * minute, 19]])
  assert.equal(more.startedAt, morning)
})
test('one session copied by a restore counts once, two in the same minute count twice', () => {
  const session = part('phone', page({}), true, {startedAt: morning, activeMs: 9 * minute, breaks: 1, timeline: line(morning, 4, 8)})
  assert.equal(allTimes([session, {...session, writer: 'phone again', activeMs: 11 * minute}]).activeMs, 11 * minute)
  // The Mac first saw the day with the iPhone's minutes in it.
  const seen = applyParts(blankEntry(date), [session], page({})), nothing = part('mac', page({})), shown = showing(seen, nothing)
  const starts = ['mac', 'pad'].map(writer => {
    const entry = structuredClone(seen)
    entry.activeMs += minute
    entry.timeline.push([morning + 5 * minute, 9])
    return part(writer, page({}), true, ownTimes(entry, writer, shown))
  })
  assert.notEqual(starts[0]?.startedAt, starts[1]?.startedAt)
  assert.equal(allTimes([session, ...starts]).activeMs, 11 * minute)
})
test('an imported month keeps its badge minutes at 0, and long days stay within the limit', () => {
  const imported = part('mac', page({}), true, {activeMs: 90 * minute, badgeActiveMs: 0}), now = applyParts(closedDay(), [imported], page({}))
  assert.equal(now.badgeActiveMs, 0)
  assert.equal(applyParts(closedDay(), [{...imported, badgeActiveMs: undefined}], page({})).badgeActiveMs, undefined)
  assert.equal(allTimes([imported, part('pad', page({}), true, {activeMs: minute, startedAt: 5})]).badgeActiveMs, minute)
  const long = (start: number) => line(start, ...Array.from({length: 4000}, (_, i) => i))
  const both = allTimes([part('a', page({}), true, {startedAt: 1, timeline: long(morning)}), part('b', page({}), true, {startedAt: 2, timeline: long(morning + 1)})]).timeline
  assert.ok(both.length <= 5000)
  assert.equal(both.at(-1)?.[1], 7998)
  const first = {completedAt: morning, timeTo750Ms: 5, breaksAtGoal: 1}, later = {completedAt: morning + minute, timeTo750Ms: 9, breaksAtGoal: 3}
  const goal = allTimes([part('a', page({}), true, {startedAt: 1, ...later}), part('b', page({}), true, {startedAt: 2, ...first})])
  assert.deepEqual([goal.completedAt, goal.timeTo750Ms, goal.breaksAtGoal], [morning, 5, 1])
})
test('words are found on the page and in the book that hold them now', () => {
  const text = 'One two.', doc = {text, origins: [[0, text.length, 'typed', date]] as Entry['origins'], ids: {0: ['a0000000-0000-4000-8000-000000000001', 0]} as Entry['ids']}
  const other = {...doc, ids: {0: ['a0000000-0000-4000-8000-000000000002', 0]} as Entry['ids']}
  const now = placedWords(date, [{...blankEntry('2027-01-09'), ...doc}], [{id: book, title: '', kind: 'book', archived: false, revision: 1, updatedAt: 1, chapters: [{id: second, title: '', ...other}]}])
  assert.equal(countSet(now.page), 2)
  assert.deepEqual(Object.keys(now.books), [book])
})
test('a clock set back never makes a minute with fewer than no words', () => {
  // Eight words at 10:10. Then the clock went to 10:02, and six were cut.
  const a = part('a', page({}), true, {startedAt: 1, timeline: [[morning, 1], [morning + 10 * minute, 9], [morning + 2 * minute, 2]]})
  const b = part('b', page({}), true, {startedAt: 2, timeline: [[morning + minute, 3]]})
  const both = allTimes([a, b]).timeline
  assert.deepEqual(both, [[morning, 1], [morning + minute, 4], [morning + 2 * minute, 0], [morning + 10 * minute, 5]])
  assert.equal(both.at(-1)?.[1], 2 + 3)
})
