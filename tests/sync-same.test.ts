// The store in Swift and the page in TypeScript answer the same questions with
// the same bytes. One difference would send a document back and forth for ever.
import assert from 'node:assert/strict'
import test from 'node:test'
import { ancestry, holds, keepsAdded, nextVersion, reordered, standsFor, stillMade } from '../src/ancestry.ts'
import { applyParts, closedWords, mergeParts, missingWords, openWords, ownTimes, partBefore, showing, type Places } from '../src/parts.ts'
import { bookBody, bookdayBodies, canonicalJSON, chapterBody, dayBody, nameOf, readEnvelope, textHash, type Envelope, type Part, type SyncBody } from '../src/records.ts'
import { hash } from '../src/hash.ts'
import type { DayDraft, Entry, Project, WordSet } from '../src/types.ts'
import { randomSource } from './credit-seeds.ts'
import { unaccounted } from './line-accounts.ts'
import { Cloud, Device, Oracle } from './merge-devices.ts'
import { skip, world } from './sync-devices.ts'

const day = '2027-01-10', id = (n: number) => `4a7b315f-70de-4b87-912d-${String(n).padStart(12, '0')}`
function maker(seed: number) {
  const random = randomSource(seed), pick = <T>(list: readonly T[]) => list[random() % list.length] as T
  const words = (n = 12): WordSet => {
    const set: Record<string, number[]> = {}
    for (let i = random() % n; i > 0; i--) {
      const key = id(random() % 4), list = set[key] ??= [], at = random() % 9
      if (!list.includes(at)) list.push(at)
    }
    for (const list of Object.values(set)) list.sort((a, b) => a - b)
    return set
  }
  const places = (): Places => ({ page: words(), books: Object.fromEntries([10, 11].filter(() => random() % 2).map(n => [id(n), words()] as const).filter(([, set]) => Object.keys(set).length)) })
  const line = (from: number) => {
    let at = from + random() % 5 * 60000, n = 0
    return Array.from({ length: random() % 6 }, (): [number, number] => [at += 60000 * (random() % 7 ? 1 + random() % 3 : -4), n = Math.max(0, n + random() % 9 - 2)])
  }
  const maybe = <T>(value: T) => random() % 2 ? value : undefined
  const times = () => {
    const start = 1799136000000 + random() % 50 * 60000, timeline = line(start)
    const all = { startedAt: maybe(start), activeMs: random() % 9 * 1000, breaks: random() % 3, timeline, sessionTimeline: maybe(line(start)), badgeActiveMs: maybe(random() % 9000),
      badgePeak: maybe(random() % 90), badgeTimeline: maybe(line(start)), completedAt: maybe(start + 60000), breaksAtGoal: maybe(random() % 3), timeTo750Ms: maybe(random() % 9000) }
    return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined)) as Pick<Part, 'activeMs' | 'breaks' | 'timeline'>
  }
  const part = (writer: string, closed = random() % 2 === 0): Part => ({ date: day, writer, closed, ...places(), ...times(), peak: random() % 50, removedOld: random() % 3,
    ...(random() % 4 === 0 && { other: { words: words(), page: random() % 5, books: { [id(10)]: random() % 5 } } }),
    ...(random() % 6 === 0 && { legacy: { page: random() % 9, books: { [id(11)]: random() % 9 } } }) })
  // The page counts an open day's words in its text, and here it holds none.
  const entry = (closed = random() % 2 === 0): Entry => ({ date: day, text: 'x', goal: 750, revision: 1, updatedAt: 0, manuscripts: random() % 2 ? { [id(10)]: random() % 9 } : {}, projectWords: random() % 9, pageWords: closed ? random() % 9 : 0,
    peakWords: random() % 60, origins: [], tokens: '', ...times(), ...(closed && { survivors: words() }) }) as unknown as Entry
  return { random, pick, words, places, part, entry }
}

test('Swift and TypeScript give the same answers', { skip }, async t => {
  const device = world(t).device('mac', 'mac', '2027-01-10T10:00:00Z')
  const ask = (call: string, more: object) => device.ask('answer', { call, ...more })
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown
  const equal = (a: unknown, b: unknown, what: string) => assert.deepEqual(plain(a), plain(b), what)

  await t.test('parts of a day', async () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { part, places, entry } = maker(seed), [a, b, c] = [part(id(21)), part(id(22)), part(id(23))], now = places(), live = places(), page = entry(), what = 'seed ' + seed
      equal(await ask('open', { live, mine: a, others: [b, c] }), openWords(live, a, [b, c]), what + ' open')
      const closed = { ...a, ...closedWords(a, live, now, [b, c]) }
      equal(await ask('closed', { mine: a, closing: live, now, others: [b, c] }), { page: closed.page, books: closed.books }, what + ' closed')
      const again = part(id(21))
      equal(await ask('merge', { a, b: again }), mergeParts(a, again), what + ' merge')
      const sorted = seed % 5 ? [a, b, c] : [a, { ...b, writer: 'before' }]
      const shown = applyParts(page, sorted, now)
      equal(await ask('show', { parts: sorted, entry: page, now }), shown, what + ' show')
      const later = { ...shown, activeMs: shown.activeMs + 2000, timeline: [...shown.timeline, [1799999940000, 60]] } as Entry
      equal(await ask('own', { entry: later, writer: id(21), shown: showing(shown, a) }), ownTimes(later, id(21), showing(shown, a)), what + ' own')
      equal(await ask('own', { entry: page, writer: id(21) }), ownTimes(page, id(21)), what + ' own, alone')
      equal(await ask('before', { entry: page, now }), partBefore(page, now), what + ' before')
      equal(await ask('missing', { mine: a, others: [b] }), missingWords(a, [b]) ?? null, what + ' missing')
    }
  })

  await t.test('versions, bases and records', async () => {
    for (let seed = 1; seed <= 300; seed++) {
      // Now and then so many versions, by so many devices, that a trail leaves some out.
      const { random, pick } = maker(seed), long = seed % 20 === 0, lines = long ? [id(41)] : [id(41), id(42)]
      const writers = Array.from({ length: long ? 12 + random() % 12 : 3 }, (_, i) => `${31 + i}7b315f-70de-4b87-912d-000000000031`)
      const body = (): SyncBody => ({ goal: 1 + random() % 4 })
      const sender = (batch: number, writer = pick(long && batch > 130 ? writers.slice(2) : writers)) => ({ library: random() % 40 ? id(50) : id(51), writer, from: 'mac' as const, at: seed, day: random() % 3 ? day : '2027-01-09', batch: id(batch) })
      let cloud: Envelope | undefined
      const known: Envelope[] = []
      for (let i = 0; i < (long ? 110 : 3 + random() % 12); i++) {
        const from = random() % (long ? 300 : 4) ? cloud : pick(known), line = pick(lines), who = { ...sender(100 + i), newLine: () => line }, next = body(), sent = random() % 3 ? [] : known.slice(-1)
        const made = nextVersion(next, from, from ? [] : sent, who)
        equal(JSON.parse(await ask('next', { body: next, base: from, sent: from ? [] : sent, sender: { ...who, newLine: undefined }, line }) as string), made, `seed ${seed} version ${i}`)
        known.push(made)
        if (long || random() % 3) cloud = made
      }
      if (!cloud) continue
      const old = long ? known.slice(0, 40) : known, base = random() % 5 ? pick(old) : undefined, sent = old.filter(() => random() % 3 === 0), writer = pick(long ? writers.slice(0, 2) : writers), unchanged = random() % 2 === 0, was = random() % 3 ? [] : [pick(writers)]
      const answer = ancestry(cloud, { writer, was, library: id(50), base, sent, unchanged })
      const got = await ask('compare', { cloud, writer, was, library: id(50), base, sent, unchanged }) as { verdict: string, base: string, sent: string[] }
      assert.deepEqual([got.verdict, got.base, got.sent], [answer.verdict, answer.base ? canonicalJSON(answer.base) : '', answer.sent.map(canonicalJSON)], 'seed ' + seed)
      // The same record, with something wrong in it.
      const broken = structuredClone(cloud) as unknown as Record<string, unknown>
      const damage: (() => void)[] = [() => {}, () => { broken.format = 2 }, () => { broken.extra = 1 }, () => { delete broken.batch }, () => { broken.n = 1.5 }, () => { broken.n = true },
        () => { broken.body = { goal: 0 } }, () => { broken.body = { goal: 3, more: 1 } }, () => { broken.trail = [] }, () => { broken.at = '1' }, () => { broken.from = 'watch' }, () => { broken.library = 'x' }]
      pick(damage)()
      const read = readEnvelope('goal', broken)
      equal(await ask('read', { name: 'goal', json: JSON.stringify(broken) }), typeof read === 'object' ? 'known' : read, `seed ${seed}: ${JSON.stringify(broken)}`)
    }
  })

  // An upload nobody answered, and so many devices since that iCloud's list has
  // no room for this one. Whether it arrived can't be known, so nothing is the base.
  await t.test('an upload that nobody can say anything about', async () => {
    const mine = id(31), sender = (i: number, writer: string) => ({ library: id(50), writer, from: 'mac' as const, at: i, day, batch: id(100 + i), newLine: () => id(41) })
    const base = nextVersion({ goal: 1 }, undefined, [], sender(0, `${id(0).replace('4a7b315f', '00000001')}`)), sent = [nextVersion({ goal: 2 }, base, [], sender(1, mine))]
    // The one who wrote the base is in the list as well.
    for (const devices of [14, 15]) {
      let cloud = nextVersion({ goal: 3 }, base, [], sender(2, mine))
      for (let i = 0; i < 80; i++) cloud = nextVersion({ goal: 4 + i }, cloud, [], sender(3 + i, `${10000000 + i % devices}-0000-4000-8000-000000000000`))
      cloud = { ...cloud, trail: cloud.trail.filter(step => step[0] !== 2 && step[4] !== mine.slice(0, 8)) }
      const answer = ancestry(cloud, { writer: mine, library: id(50), base, sent, unchanged: false })
      assert.equal(answer.verdict, devices === 15 ? 'none' : 'base')
      assert.equal((await ask('compare', { cloud, writer: mine, library: id(50), base, sent, unchanged: false }) as { verdict: string }).verdict, answer.verdict)
    }
  })

  // The same number and the same content as a lost upload, but not that upload.
  await t.test('the same change on another device, or made again', async () => {
    const [mine, other] = [id(31), '327b315f-70de-4b87-912d-000000000031']
    const sender = (batch: number, writer: string) => ({ library: id(50), writer, from: 'mac' as const, at: 1, day, batch: id(batch), newLine: () => id(41) })
    const base = nextVersion({ goal: 1 }, undefined, [], sender(100, other)), sent = [nextVersion({ goal: 2 }, base, [], sender(101, mine))]
    const theirs = nextVersion({ goal: 2 }, base, [], sender(102, other)), again = nextVersion({ goal: 2 }, base, [], sender(103, mine))
    for (const [cloud, unchanged, verdict, found] of [[theirs, false, 'base', base], [theirs, true, 'base', base], [nextVersion({ goal: 3 }, theirs, [], sender(104, other)), false, 'base', base],
      [sent[0], false, 'base', sent[0]], [again, false, 'none', undefined], [again, true, 'base', base]] as [Envelope, boolean, string, Envelope | undefined][]) {
      const answer = ancestry(cloud, { writer: mine, library: id(50), base, sent, unchanged })
      assert.deepEqual(answer, { verdict, ...(found && { base: found }), sent: [] })
      assert.deepEqual(await ask('compare', { cloud, writer: mine, library: id(50), base, sent, unchanged }), { verdict, base: found ? canonicalJSON(found) : '', sent: [] })
    }
  })

  // Which of them may be taken for the lost upload all the same.
  await t.test('the same content under another batch', async () => {
    const [mine, other] = [id(31), '327b315f-70de-4b87-912d-000000000031'], tally = [0, 0, 0, 0, 0]
    const sender = (batch: number, writer: string) => ({ library: id(50), writer, from: 'mac' as const, at: 1, day, batch: id(batch), newLine: () => id(41) })
    for (let seed = 1; seed <= 1500; seed++) {
      const { random, pick } = maker(seed), goal = seed % 10 === 0, lines = ['One.', 'two, three', 'A\u0301 "a" \u00c1', '***', 'a-b two', '\u00a0x', 'One', '\u{1f411}\tthree\r']
      const change = (text: string) => {
        const list = text ? text.split('\n') : [], at = random() % (list.length + 1)
        if (random() % 2) list.splice(at, 1); else list.splice(at, 0, pick(lines))
        return list.join('\n')
      }
      const first = Array.from({ length: 1 + random() % 4 }, () => pick(lines)).join('\n'), chapter = random() % 2 === 0
      const body = (text: string): SyncBody => goal ? { goal: 1 + text.length % 3 } : chapter
        ? { id: id(2), book: id(1), title: random() % 8 ? '' : 'Title', text, origins: [], gone: random() % 6 === 0 } : { date: day, text, goal: random() % 8 ? 750 : 500, origins: [], ...(random() % 8 === 0 && { title: 'Title' }) }
      const sentText = change(first), base = random() % 10 ? body(first) : undefined, sent = body(sentText)
      const from = (n: number) => n % 3 === 0 ? structuredClone(sent) : n % 3 === 1 ? body(change(sentText)) : body(change(first))
      const here = random() % 20 ? from(random()) : undefined, cloud = from(random()), complete = random() % 2 === 0
      const answer = [standsFor(sent, base, here, cloud, () => complete), stillMade(sent, base, here), holds(cloud, sent), keepsAdded(cloud, sent, base)]
      assert.deepEqual(await ask('stands', { sent, base, here, cloud, complete }), answer, `seed ${seed}: ${JSON.stringify({ sent, base, here, cloud, complete })}`)
      for (const [i, yes] of answer.entries()) if (yes) tally[i]!++
      // And in the whole comparison.
      if (!base) continue
      const five = nextVersion(base, undefined, [], sender(100, other)), lost = nextVersion(sent, five, [], sender(101, mine)), twin = nextVersion(sent, five, [], sender(102, random() % 2 ? other : mine))
      const now = nextVersion(cloud, twin, [], sender(103, other)), stands = answer[0] ? [lost.batch] : []
      const found = ancestry(now, { writer: mine, library: id(50), base: five, sent: [lost], unchanged: false, standsFor: row => stands.includes(row.batch) })
      assert.deepEqual(await ask('compare', { cloud: now, writer: mine, library: id(50), base: five, sent: [lost], unchanged: false, stands }), { verdict: found.verdict, base: found.base ? canonicalJSON(found.base) : '', sent: [] }, 'seed ' + seed)
      if (stands.length) { assert.equal(found.base, lost); tally[4]!++ }
    }
    assert.ok(tally.every(n => n > 100 && n < 1400), String(tally))
  })

  await t.test('texts that were here in another order', async () => {
    let yes = 0
    for (let seed = 1; seed <= 500; seed++) {
      const { random } = maker(seed), texts = Array.from({ length: 1 + random() % 5 }, () => 't' + random() % 5)
      const places = Object.fromEntries(['t0', 't1', 't2', 't3', 't4'].filter(() => random() % 3).map(text => [text, Array.from({ length: random() % 3 }, () => random() % 9)]))
      const answer = reordered(texts, text => places[text])
      if (answer) yes++
      assert.equal(await ask('reordered', { texts, places }), answer, `seed ${seed}`)
    }
    assert.ok(yes > 100 && yes < 400, String(yes))
  })

  await t.test('documents as records', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { entries, projects, drafts } = written(seed)
      const bodies: Record<string, SyncBody> = {}
      for (const e of entries) bodies[nameOf.day(e)] = dayBody(e)
      for (const p of projects) {
        bodies[nameOf.book(p)] = bookBody(p)
        for (const c of p.chapters) bodies[nameOf.chapter(c)] = chapterBody(p.id, c)
      }
      for (const body of bookdayBodies(drafts)) bodies[nameOf.bookday(body)] = body
      const got = await ask('bodies', { entries, projects, drafts }) as Record<string, string>
      assert.deepEqual(Object.keys(got).sort(), Object.keys(bodies).sort())
      for (const [name, body] of Object.entries(bodies)) assert.equal(got[name], canonicalJSON(body), `seed ${seed} ${name}`)
    }
    const texts = ['', 'é', 'e\u0301', '\u2028\u2029', '\u0000\u001f\u007f', '"\\/', '😀', 'line\r\nline\r\n', '\ufeffx', 'नदी'], body = { date: day, text: texts.join('|'), goal: 1, origins: [] } as SyncBody
    assert.deepEqual(await ask('write', { body }), { json: canonicalJSON(body), hash: hash(canonicalJSON(body)), text: textHash(body) })
  })

  await t.test('lines that are missing', async () => {
    const list = ['She waited.', 'Nobody came.', 'Rain.', 'Rain again.', 'The  bus was late.', 'She waited. Then she left.', '', ' ', 'Mara waited.', 'e\u0301', 'é', 'Late.\r']
    for (let seed = 1; seed <= 1500; seed++) {
      const { random, pick } = maker(seed), text = () => Array.from({ length: random() % 6 }, () => pick(list)).join('\n')
      const base = random() % 4 ? text() : undefined, cloud = text(), local = text(), result = random() % 2 ? [cloud, local].join('\n') : text(), extra = random() % 3 ? undefined : text()
      const got = await ask('lines', { base, cloud, local, results: extra === undefined ? [result] : [result, extra] }) as string[]
      assert.equal(got.length > 0, unaccounted({ base, cloud, local, result, extra }).length > 0, `seed ${seed}: ${JSON.stringify({ base, cloud, local, result, extra, got })}`)
    }
  })
})

// Documents made by the app's own editing code.
function written(seed: number) {
  const device = new Device(new Oracle(), 'mac'), random = randomSource(seed), cloud = new Cloud()
  for (let i = 0; i < 25; i++) {
    const entry = device.open(i < 12 ? '2027-01-09' : day, 1799136000000 + i * 40000)
    if (!device.projects.size) device.addBook()
    const [book] = device.projects.values(), docs = [entry, ...book?.chapters ?? []], doc = docs[random() % docs.length]
    if (!doc || !book) continue
    const at = random() % 3 ? doc.text.length : 0
    device.edit(doc, at, at, (at && random() % 2 ? '\n' : ' ') + 'rain on Tuesday '.repeat(1 + random() % 3), random() % 4 ? 'insertText' : 'insertFromPaste')
    if (random() % 6 === 0) device.split(book.chapters[0] ?? raise(), Math.floor((book.chapters[0]?.text.length ?? 0) / 2))
    if (random() % 9 === 0) device.join(book, 0)
    if (random() % 5 === 0) book.title = 'Book ' + i
  }
  device.send(cloud)
  const projects: Project[] = [...device.projects.values()], drafts: DayDraft[] = projects.flatMap(p => p.chapters.map((c, i) => ({
    date: day, projectId: p.id, chapterId: c.id, title: c.title, text: c.text, projectTitle: p.title, updatedAt: i + 1, ...(i === 0 && { chapterOrder: p.chapters.map(c => c.id) }),
  }) as unknown as DayDraft))
  return { entries: [...device.entries.values()], projects, drafts }
}
function raise(): never { throw Error('missing') }
