import assert from 'node:assert/strict'
import test from 'node:test'
import {acceptedBase, ancestry, holds, nextTrail, nextVersion, onlyAdded, reordered, shortWriter, standsFor, stillMade, textBase, type Mine} from '../src/ancestry.ts'
import {mergeDay} from '../src/merge.ts'
import {bodyHash, textHash, type ChapterBody, type DayBody, type Envelope, type TrailEntry} from '../src/records.ts'

const library = 'library', day = '2027-01-05', line = 'line'
const page = (text: string): DayBody => ({date: day, goal: 750, text, origins: text ? [[0, text.length, 'typed', day]] : []})
const phone = 'phone000-1', mac = 'mac00000-2', pad = 'pad00000-3'
let batch = 0
const next = (writer: string, text: string, base?: Envelope, sent: Envelope[] = [], on = day) =>
  nextVersion(page(text), base, sent, {library, writer, from: 'iphone', at: 1, day: on, batch: 'batch' + ++batch, newLine: () => line})
const mine = (base: Envelope | undefined, sent: Envelope[], unchanged = false, writer = phone): Mine => ({writer, library, base, sent, unchanged})
function versions(n: number, writer = mac, text = 'P') {
  let last: Envelope | undefined
  for (let i = 0; i < n; i++) last = next(writer, i % 2 ? text : text + ' ', last)
  assert.ok(last)
  return last
}

test('example G: after a lost reply, a paragraph put back stays', () => {
  const seven = next(phone, 'O\nP', versions(6)), eight = next(phone, 'O', seven), nine = next(mac, 'O\nMac.', eight)
  const found = ancestry(nine, mine(seven, [eight]))
  assert.equal(found.verdict, 'base')
  assert.equal(found.base, eight)
  assert.deepEqual(found.sent, [])
  assert.equal(mergeDay({kind: 'base', body: eight.body as DayBody}, nine.body as DayBody, page('O\nP')).body.text, 'O\nMac.\nP')
  // Compared with version 7, it would have gone.
  assert.equal(mergeDay({kind: 'base', body: seven.body as DayBody}, nine.body as DayBody, page('O\nP')).body.text, 'O\nMac.')
})
test('example O: two uploads with one number, and the other one won', () => {
  const five = versions(5), ours = next(phone, 'P\nPhone.', five), six = next(pad, 'P\nPad.', five), seven = next(pad, 'P\nPad!', six)
  const found = ancestry(seven, mine(five, [ours]))
  assert.deepEqual([found.verdict, found.base, found.sent], ['base', five, []])
})
test('the same change with the same number, from another device or made again, isn’t our upload', () => {
  const five = versions(5, mac, 'O\nP'), lost = next(phone, 'O', five), theirs = next(pad, 'O', five)
  assert.equal(lost.n, theirs.n)
  // It never arrived, and P was put back here. The other device's deletion is the newer one.
  assert.deepEqual(ancestry(theirs, mine(five, [lost])), {verdict: 'base', base: five, sent: []})
  assert.deepEqual(ancestry(next(pad, 'O\nQ', theirs), mine(five, [lost])), {verdict: 'base', base: five, sent: []})
  // Our own upload, seen under another device's version.
  assert.equal(ancestry(next(pad, 'O\nQ', lost), mine(five, [lost])).base, lost)
  // Of two with one number and one text, the one that arrived.
  const again = next(phone, 'O', five)
  assert.equal(ancestry(again, mine(five, [lost, again])).base, again)
  // Made again by this journal, after the copy of it that is here now. This one
  // can't remember that, so nothing is the base: P may have been put back since.
  assert.equal(ancestry(again, mine(five, [lost])).verdict, 'none')
  assert.equal(ancestry(again, mine(five, [lost], true)).base, five)
  assert.equal(ancestry(again, mine(five, [lost], false, pad)).verdict, 'none')
})
test('the same content under another batch holds as the base only if that is safe', () => {
  const five = versions(5, mac, 'O\nP'), lost = next(phone, 'O', five), theirs = next(pad, 'O', five), back = next(pad, 'O\nP', theirs)
  const asked: Envelope[] = [], stands = (yes: boolean) => ({standsFor: (row: Envelope) => { asked.push(row); return yes }})
  assert.equal(ancestry(back, {...mine(five, [lost]), ...stands(true)}).base, lost)
  assert.equal(ancestry(back, {...mine(five, [lost]), ...stands(false)}).base, five)
  assert.deepEqual(asked.splice(0), [lost, lost])
  // Our own batch needs no question, and another number or content gets none.
  assert.equal(ancestry(next(pad, 'O\nQ', lost), {...mine(five, [lost]), ...stands(false)}).base, lost)
  assert.equal(ancestry(next(pad, 'O\nQ', five), {...mine(five, [lost]), ...stands(true)}).base, five)
  assert.deepEqual(asked, [])
  // Sent again by this journal, after the copy that is here.
  const again = next(phone, 'O', five)
  assert.equal(ancestry(again, {...mine(five, [lost]), ...stands(true)}).base, lost)
  assert.equal(ancestry(again, {...mine(five, [lost]), ...stands(false)}).verdict, 'none')
})
test('when the same content under another batch is safe', () => {
  const full = page('One two.\nThe three four.\nFive.'), cut = page('One two.\nFive.'), no = () => false, yes = () => true
  const safe = (sent: DayBody, base: DayBody, here: DayBody, cloud: DayBody, complete = no) => standsFor(sent, base, here, cloud, complete)
  // A paragraph was cut, and came back in iCloud.
  assert.equal(safe(cut, full, cut, full), true)
  assert.equal(safe(cut, full, page('One two.\nThe Six.\nFive.'), full), true)
  // Common words are in other sentences too. That doesn't put it back.
  assert.equal(safe(cut, full, page('One two.\nFive.\nFour and three, the end.'), full), true)
  // Something else was deleted there as well, that was in the base.
  assert.equal(safe(cut, full, page('One two.\nFive. Six.'), page('The three four.\nFive.')), true)
  // The rest of the chapter was deleted there, and that is for the whole of it.
  const chapter = (text: string, gone = false): ChapterBody => ({id: 'c', book: 'b', title: '', text, origins: [], gone})
  assert.equal(standsFor(chapter('A'), chapter('A\nB'), chapter('A'), chapter('A', true), no), false)
  assert.equal(standsFor(chapter('A'), chapter('A\nB'), chapter('A'), chapter('A', true), yes), true)
  assert.equal(standsFor(chapter('A', true), chapter('A'), chapter('A', true), chapter('A'), no), true)
  // It was put back here, and maybe something was written as well.
  assert.equal(safe(cut, full, full, cut, yes), false)
  assert.equal(safe(cut, full, page('One two.\nThe three four.\nFive. Six.'), cut, yes), false)
  // It was pasted. If it is gone from iCloud's version, it may be nowhere else.
  assert.equal(safe(full, cut, full, cut), false)
  assert.equal(safe(full, cut, full, cut, yes), true)
  assert.equal(safe(full, cut, page(full.text + ' Six.'), cut, yes), false)
  assert.equal(safe(full, cut, page(full.text + ' Six.'), page(full.text + ' Seven.')), true)
  // Pasted, and gone again here.
  assert.equal(safe(full, cut, cut, full, yes), false)
  // Gone there, and its words are in another sentence. Or gone here.
  assert.equal(safe(full, cut, page(full.text + ' Six.'), page(cut.text + ' Four and three, the end.')), false)
  assert.equal(safe(full, cut, page(cut.text + ' Four and three, the end.'), full, yes), false)
  // The end of a sentence was cut, and only the full stop is new.
  assert.equal(safe(page('Rain.'), page('Rain on the roof.'), page('Rain and wind.'), page('Rain.')), true)
  // Only the order or the title is different: then nothing else may have changed.
  assert.equal(safe(page('B\nA'), page('A\nB'), page('A\nB\nC'), page('B\nA'), yes), false)
  const titled = {...cut, title: 'Title'}
  assert.equal(safe(titled, cut, titled, titled), true)
  assert.equal(safe(titled, cut, cut, titled, yes), false)
  assert.equal(safe(titled, full, {...cut, title: 'Other'}, titled, yes), false)
  assert.equal(standsFor({goal: 5}, {goal: 4}, {goal: 5}, {goal: 6}, no), true)
  assert.equal(standsFor({goal: 5}, {goal: 4}, {goal: 4}, {goal: 5}, yes), false)
  assert.equal(stillMade(cut, full, undefined), false)
  assert.equal(holds(page('a b\n***'), page('a\nb')), true)
  assert.equal(holds(page('a\nb'), page('a b\n***')), false)
  assert.equal(holds(page('a b'), page('a a')), false)
  // Nothing was taken out, not even in an upload after which it was put back.
  const base = versions(5, mac, full.text), sent = [next(phone, cut.text, base)]
  assert.equal(onlyAdded(page(full.text + ' Six.'), [], full), true)
  assert.equal(onlyAdded(cut, [], full), false)
  assert.equal(onlyAdded(full, sent, full), false)
  assert.equal(onlyAdded(full, [next(phone, full.text + ' Six.', base)], full), true)
})
test('an upload that may still land is kept, one that never did is dropped', () => {
  const five = versions(5), six = next(phone, 'P\nOne.', five), late = {...six, n: 9}
  assert.deepEqual(ancestry(five, mine(five, [six])).sent, [six])
  assert.equal(ancestry(five, mine(five, [six])).base, five)
  // The trail has room for few writers, and ours isn't there.
  const eight = next(mac, 'z', next(mac, 'y', next(mac, 'x', five))), short = {...eight, trail: eight.trail.filter(step => step[0] !== 6)}
  assert.deepEqual([ancestry(short, mine(five, [six])).verdict, ancestry(short, mine(five, [six])).sent], ['base', []])
  assert.deepEqual(ancestry(eight, mine(five, [late])).sent, [late])
  // With 16 others in it, ours could have been pushed out. Nothing is certain.
  const crowd: TrailEntry[] = Array.from({length: 16}, (_, i) => [i + 7, 'x', 'x', 'x', 'w' + i, day])
  assert.equal(ancestry({...eight, n: 22, trail: crowd}, mine(five, [six])).verdict, 'none')
})
test('versions from elsewhere and older copies of this journal', () => {
  const five = versions(5), six = next(phone, 'P\nNew.', five), seven = next(mac, 'P', six)
  assert.equal(ancestry({...five, library: 'other'}, mine(five, [])).verdict, 'otherLibrary')
  assert.equal(ancestry(five, mine(six, [])).verdict, 'ignore')
  // Restored from a copy made at 5: it wrote 6 and has forgotten.
  assert.equal(ancestry(seven, mine(five, [])).verdict, 'none')
  assert.equal(ancestry(seven, mine(five, [], true)).base, five)
  // The same number with another body is another history.
  const other = next(mac, 'Q', versions(4))
  assert.equal(ancestry(next(mac, 'R', other), mine(five, [])).verdict, 'none')
  assert.equal(ancestry({...seven, line: 'new line'}, mine(five, [])).verdict, 'otherLine')
  // The first upload lost its reply. There is no base yet, only its row.
  const first = next(phone, 'P'), after = next(mac, 'P\nQ', first)
  assert.equal(ancestry(after, mine(undefined, [first])).base, first)
  assert.equal(ancestry(next(mac, 'Mac.'), mine(undefined, [first])).verdict, 'none')
  assert.equal(next(phone, 'P2', undefined, [{...first, line: 'kept line'}]).line, 'kept line')
})
test('another line of versions is compared by text, newest first and never by an empty one', () => {
  const cloud = next(mac, 'C', next(mac, 'B', next(mac, 'A', next(mac, ''))))
  const known = (...texts: string[]) => (hash: string) => texts.map(page).find(body => textHash(body) === hash)
  assert.equal(textBase(cloud, known('A', 'B', ''))?.text, 'B')
  assert.equal(textBase(cloud, known('')), undefined)
  assert.equal(textBase({trail: [], root: textHash(page('Root.'))}, known('Root.'))?.text, 'Root.')
})
test('a copy of this journal on another device has a new name, and remembers the old one', () => {
  const five = versions(5), cut = next(phone, 'cut', five), back = next(phone, 'P', cut)
  // The first device sent the cut and took it back. The copy only knows the cut.
  assert.equal(ancestry(back, mine(five, [], false, pad)).verdict, 'base')
  assert.equal(ancestry(back, {...mine(five, [], false, pad), was: [phone]}).verdict, 'none')
  assert.equal(ancestry(back, {...mine(five, [], true, pad), was: [phone]}).base, five)
  // An upload without an answer still has the old name on it.
  let last = back
  for (let i = 0; i < 70; i++) last = next(phone, 'P' + i, last)
  assert.ok(!last.trail.some(step => step[0] === cut.n))
  assert.equal(ancestry(last, mine(five, [cut], false, pad)).verdict, 'none')
})
test('texts that were here in another order are no base', () => {
  const places = (...texts: string[]) => (text: string) => texts.includes(text) ? texts.flatMap((t, i) => t === text ? [i] : []) : undefined
  // Here, the newest first: more, cut, full. There it was put back after the cut.
  const here = places('more', 'cut', 'full')
  assert.equal(reordered(['full', 'cut', 'full'], here), true)
  assert.equal(reordered(['other', 'cut', 'full'], here), false)
  assert.equal(reordered(['cut', 'full'], here), false)
  assert.equal(reordered(['full'], here), false)
  assert.equal(reordered(['full', 'unknown', 'full'], here), false)
  // It was here before and after: one of the two fits.
  assert.equal(reordered(['cut', 'full'], places('full', 'cut', 'full')), false)
  // Nobody knows when.
  assert.equal(reordered(['cut', 'full'], text => ({cut: [], full: [2]})[text]), true)
  assert.equal(reordered(['cut', 'full'], text => ({cut: [1], full: []})[text]), true)
})
test('a late answer never moves the base back', () => {
  const five = versions(5), six = next(phone, 'P\nSix.', five), seven = next(phone, 'P\nSeven.', six)
  assert.equal(acceptedBase(five, [six], six), six)
  assert.equal(acceptedBase(seven, [six], six), undefined)
  assert.equal(acceptedBase(five, [], six), undefined)
  assert.equal(acceptedBase(five, [{...six, batch: 'another'}], six), undefined)
  assert.equal(acceptedBase(undefined, [six], six), six)
})
test('a trail keeps its first step, 64 new ones, 16 writers and 40 days', () => {
  let trail: TrailEntry[] = [], days = 0
  const on = () => new Date(Date.UTC(2026, 0, 1 + days)).toISOString().slice(0, 10)
  for (let n = 1; n <= 2000; n++) {
    if (n % 20 === 0) days++
    trail = nextTrail(trail, [n, 'b' + n, 't' + n, 'x', n <= 20 ? 'w' + n : shortWriter(mac), on()])
    assert.ok(trail.length <= 1 + 64 + 16 + 40)
    assert.equal(trail.at(-1)?.[0], n)
  }
  assert.equal(trail[0]?.[0], 1)
  assert.deepEqual(trail.slice(-64).map(step => step[0]), Array.from({length: 64}, (_, i) => 1937 + i))
  assert.deepEqual(new Set(trail.map(step => step[4])).size, 17)
  assert.ok(new Set(trail.map(step => step[5])).size >= 41)
  const one = next(phone, 'P')
  assert.deepEqual(one.trail, [[1, bodyHash(one.body), textHash(one.body), one.batch, 'phone000', day]])
})
