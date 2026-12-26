// Devices that only exchange files, with the page's own merging. A longer run:
//   SYNC_RUNS=200 SYNC_FROM=1 node --test tests/sync-files.test.ts
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { env } from 'node:process'
import test, { type TestContext } from 'node:test'
import { joinChapters, recordManuscriptEdit, restoreChapters, splitChapter } from '../src/journal.ts'
import { copiedSource } from '../src/origins.ts'
import { randomSource } from './credit-seeds.ts'
import { Oracle } from './merge-devices.ts'
import { skip, world } from './sync-devices.ts'
import { same, settle, uuid, Writer } from './sync-writer.ts'

const day = '2027-01-08', now = '2027-01-08T08:00:00Z'
const wordsIn = (text: string) => text.match(/w\d+/g) ?? []

function two(t: Pick<TestContext, 'after'>) {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  let n = 0
  /** One file from the first to the second. */
  const send = async (from: Writer, to: Writer) => {
    const file = await from.handoff(`file-${++n}`)
    assert.equal(await to.take(file), 0)
    return file
  }
  return { place, mac, phone, send }
}

test('a file brings the writing, and a second one brings only what is new', { skip }, async t => {
  const { mac, phone, send } = two(t)
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  await mac.addChapters(day, ['The bus was late.', 'Rain.'])
  await send(mac, phone)
  await same(mac, phone)
  assert.equal(phone.device.merges, 1)
  // There and back, edits and deletions alike. Nothing appears twice.
  await phone.page(day, () => 'One.\nTwo, changed.\nThree.\nFour.')
  await phone.chapter(day, uuid(1), () => 'The bus never came.')
  await send(phone, mac)
  assert.equal(await mac.text(day), 'One.\nTwo, changed.\nThree.\nFour.')
  await mac.page(day, () => 'One.\nThree.\nFour.')
  await mac.chapter(day, uuid(1), () => 'The bus never came.\nHe walked.')
  await send(mac, phone)
  await same(mac, phone)
  assert.equal(await phone.text(day), 'One.\nThree.\nFour.')
  // Nothing changed: the next file asks for nothing.
  const { merges } = phone.device
  await send(mac, phone)
  assert.equal(phone.device.merges, merges)
  assert.deepEqual([...await mac.notes(), ...await phone.notes()], [])
  // iCloud was never asked, and stays off.
  assert.deepEqual((await phone.device.send('GET', '/api/sync/status')).body, { enabled: false, state: 'off' })
})

test('both wrote before they opened each other’s file', { skip }, async t => {
  const { mac, phone, send } = two(t)
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  await mac.addChapters(day, ['The bus was late.'])
  await send(mac, phone)
  for (let round = 0; round < 3; round++) {
    await mac.page(day, text => `Mac ${round}.\n` + text)
    await phone.page(day, text => text + `\nPhone ${round}.`)
    const [a, b] = [await mac.handoff('a'), await phone.handoff('b')]
    assert.equal(await phone.take(a), 0)
    assert.equal(await mac.take(b), 0)
    await same(mac, phone)
    // Both changed the text the files made together, and one deletes from it.
    await mac.page(day, text => text.replace(`\nPhone ${round}.`, ''))
    await send(mac, phone)
    assert.ok(!(await phone.text(day))?.includes(`Phone ${round}`), await phone.text(day))
    await send(phone, mac)
    await same(mac, phone)
  }
  assert.equal(await mac.text(day), 'Mac 2.\nMac 1.\nMac 0.\nOne.\nTwo.\nThree.')
})

test('a paragraph that was put back stays, and an old file changes nothing', { skip }, async t => {
  const { mac, phone, send } = two(t)
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  await mac.addChapters(day, ['The bus was late.', 'Rain.'])
  const old = await send(mac, phone)
  await phone.page(day, () => 'One.\nThree.')
  await phone.book(day, (project, entry) => { restoreChapters(entry, project, project.chapters.slice(0, 1), phone.device.now) })
  const cut = await send(phone, mac)
  assert.equal(await mac.text(day), 'One.\nThree.')
  assert.equal((await mac.chapters()).length, 1)
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  const back = await send(mac, phone)
  assert.equal(await phone.text(day), 'One.\nTwo.\nThree.')
  // Both open every old file again, in any order.
  const before = [await mac.everything(), await phone.everything()], merges = mac.device.merges + phone.device.merges
  for (const file of [cut, old, back, cut]) for (const who of [mac, phone]) assert.equal(await who.take(file), 0)
  assert.deepEqual([await mac.everything(), await phone.everything()], before)
  assert.equal(mac.device.merges + phone.device.merges, merges)
  await send(phone, mac)
  await same(mac, phone)
})

test('two journals that each wrote a file first become one', { skip }, async t => {
  const { mac, phone, send } = two(t)
  await mac.page(day, () => 'On the Mac.')
  await phone.page(day, () => 'On the phone.')
  const [a, b] = [await mac.handoff('a'), await phone.handoff('b')]
  assert.equal(await phone.take(a), 0)
  assert.equal(await mac.take(b), 0)
  for (const who of [mac, phone]) for (const line of ['On the Mac.', 'On the phone.']) assert.ok((await who.text(day))?.includes(line))
  await send(mac, phone)
  await send(phone, mac)
  await same(mac, phone)
})

test('a file that is not whole changes nothing', { skip }, async t => {
  const { mac, phone } = two(t)
  await mac.page(day, () => 'One.')
  await phone.page(day, () => 'Mine.')
  const file = await mac.handoff('a'), text = readFileSync(file, 'utf8')
  const [header = '', ...rows] = text.split('\n'), newer = JSON.stringify({ ...JSON.parse(header) as object, format: 2 })
  for (const [part, why] of [[text.slice(0, -20), 'damaged'], [text.slice(0, 40), 'damaged'], ['', 'damaged'], ['{"app":"wordhoard"}', 'damaged'],
    [text.replace('One.', 'Two.'), 'damaged'], [[header, ...rows.slice(1)].join('\n'), 'damaged'], [[newer, ...rows].join('\n'), 'newer']] as const) {
    writeFileSync(file, part)
    await assert.rejects(phone.take(file), new RegExp(why))
  }
  assert.equal(await phone.text(day), 'Mine.')
  assert.equal(phone.device.merges, 0)
})

test('files first, then iCloud, then both', { skip }, async t => {
  const { mac, phone, send } = two(t)
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  await mac.addChapters(day, ['The bus was late.'])
  await send(mac, phone)
  await phone.page(day, () => 'One.\nThree.')
  // The iPhone knows all of it from the file, so there is nothing to ask.
  for (const who of [mac, phone]) { await who.device.turnOn(); await who.sync() }
  await settle(phone, mac)
  // The version both know from the file shows that Two was deleted.
  assert.equal(await mac.text(day), 'One.\nThree.')
  assert.deepEqual([...await mac.notes(), ...await phone.notes()], [])
  for (let round = 0; round < 4; round++) {
    await mac.page(day, text => text + `\nMac ${round}.`)
    await phone.page(day, text => `Phone ${round}.\n` + text.replace(/\nMac \d\./, ''))
    if (round % 2) await send(mac, phone); else await send(phone, mac)
    await settle(...round < 2 ? [mac, phone] : [phone, mac])
  }
  assert.equal(await mac.text(day), 'Phone 3.\nPhone 2.\nPhone 1.\nPhone 0.\nOne.\nThree.\nMac 3.')
})

test('a chapter deleted there, edited here and then deleted here is gone in every file', { skip }, async t => {
  const { mac, phone, send } = two(t)
  await mac.page(day, () => 'One.')
  await mac.addChapters(day, ['The bus was late.', 'Rain.'])
  const old = await send(mac, phone)
  await phone.book(day, (project, entry) => { restoreChapters(entry, project, project.chapters.slice(0, 1), phone.device.now) })
  await mac.chapter(day, uuid(2), () => 'Rain.\nSnow.')
  await send(phone, mac)
  assert.equal((await mac.chapters()).length, 2)
  await mac.book(day, (project, entry) => { restoreChapters(entry, project, project.chapters.slice(0, 1), mac.device.now) })
  const file = await send(mac, phone)
  assert.ok(readFileSync(file, 'utf8').includes(`chapter.${uuid(2)} `))
  await same(mac, phone)
  assert.equal(await phone.take(old), 0)
  await send(phone, mac)
  await same(mac, phone)
  assert.equal((await mac.chapters()).length, 1)
})

test('a chapter deleted there and changed back here ends the same everywhere', { skip }, async t => {
  const { place, mac, phone, send } = two(t), pad = new Writer(place.device('pad', 'ipad', now))
  await mac.page(day, () => 'One.')
  await mac.addChapters(day, ['The bus was late.', 'Rain.'])
  const first = await send(mac, phone)
  assert.equal(await pad.take(first), 0)
  await pad.book(day, (project, entry) => { restoreChapters(entry, project, project.chapters.slice(0, 1), pad.device.now) })
  const without = await pad.handoff('without')
  // The iPhone writes a line, tells the Mac, and takes the line out again.
  await phone.chapter(day, uuid(2), () => 'Rain.\nSnow.')
  assert.equal(await mac.take(without), 0)
  await send(phone, mac)
  await phone.chapter(day, uuid(2), () => 'Rain.')
  await phone.handoff('back')
  assert.equal(await phone.take(without), 0)
  for (let round = 0; round < 2; round++) for (const [from, to] of [[phone, mac], [mac, phone], [mac, pad], [pad, phone]] as const) await send(from, to)
  await same(mac, phone, pad)
})

test('what one device put back stays, though another never saw it go', { skip }, async t => {
  const { place, mac, phone, send } = two(t), pad = new Writer(place.device('pad', 'ipad', now))
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  const first = await send(mac, phone)
  assert.equal(await pad.take(first), 0)
  // The iPad hears that Two is gone. The iPhone only hears that it is back.
  await mac.page(day, () => 'One.\nThree.')
  await send(mac, pad)
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  await send(mac, phone)
  await pad.page(day, text => text + '\nFour.')
  await pad.device.turnOn()
  await pad.sync()
  await phone.device.turnOn()
  // iCloud holds something the iPhone hasn't seen, so it asks before combining.
  await phone.sync('ask')
  assert.equal((await phone.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })).status, 200)
  await phone.sync()
  for (const line of ['One.', 'Two.', 'Three.', 'Four.']) assert.ok((await phone.text(day))?.includes(line), line)
  await send(pad, phone)
  // Only the Mac itself sends its own minutes to iCloud.
  await mac.device.turnOn()
  if ((await mac.device.run())?.state === 'ask') await mac.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
  await settle(pad, phone, mac)
  for (const line of ['One.', 'Two.', 'Three.', 'Four.']) assert.ok((await pad.text(day))?.includes(line), line)
  assert.equal(await pad.count(day), 4)
})

test('a file overtakes iCloud, and what was put back in it stays', { skip }, async t => {
  const { mac, phone, send } = two(t)
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  await mac.device.turnOn()
  await mac.sync()
  await phone.device.turnOn()
  await phone.sync()
  // iCloud gets a page without Two. The file has it again, and is opened first.
  await mac.page(day, () => 'One.\nThree.')
  await mac.sync()
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  await send(mac, phone)
  assert.equal(await phone.text(day), 'One.\nTwo.\nThree.')
  await phone.sync()
  assert.equal(await phone.text(day), 'One.\nTwo.\nThree.')
  await settle(mac, phone)
  assert.equal(await mac.text(day), 'One.\nTwo.\nThree.')
})

test('what waits beside a file says so, and goes in after a day', { skip }, async t => {
  const { mac, phone } = two(t)
  await mac.page(day, () => 'One.\nTwo.\nThree.')
  await mac.device.turnOn()
  await mac.sync()
  await phone.device.turnOn()
  await phone.sync()
  // The file has a version that iCloud never had. The next one, without Two, is
  // already here from iCloud when the file is opened.
  await mac.page(day, text => text + '\nFour.')
  const file = await mac.handoff('file')
  await mac.page(day, () => 'One.\nThree.\nFour.')
  await mac.sync()
  // The app ends once it has fetched it, before the page could take it.
  await phone.device.ask('kill', { at: 'loop.fetched' })
  assert.equal(await phone.device.run(), undefined)
  assert.ok(await phone.take(file))
  const status = async () => (await phone.device.send('GET', '/api/sync/status')).body as { held: Record<string, number>, until?: number, file?: boolean }
  const { held, until, file: beside } = await status(), start = phone.device.now
  assert.ok(held.linked)
  assert.deepEqual([Object.keys(held), until, beside], [['linked'], start + 86_400_000, true])
  // The time doesn't move on with each look.
  phone.device.move(start + 3_600_000)
  await phone.sync()
  assert.equal((await status()).until, start + 86_400_000)
  phone.device.move(start + 86_400_000)
  await phone.sync()
  await phone.sync()
  const after = await status()
  assert.deepEqual([after.held, after.until, after.file], [{}, undefined, undefined])
  for (const words of ['One.', 'Two.', 'Three.', 'Four.']) assert.ok((await phone.text(day))?.includes(words), words)
})

class Person extends Writer { dead = new Set<string>() }
interface Sent { file: string, dead: Set<string> }
const learn = (from: Set<string>, to: Set<string>) => { for (const death of from) to.add(death) }

async function play(t: Pick<TestContext, 'after'>, seed: number, count: number, length: number, icloud: boolean) {
  const random = randomSource(seed), pick = <T>(list: readonly T[]) => list[random() % list.length] as T, oracle = new Oracle()
  const place = world(t), log: string[] = [], files: Sent[] = [], cloud = new Set<string>()
  const people = (['mac', 'iphone', 'ipad'] as const).slice(0, count).map(kind => new Person(place.device(kind, kind, now)))
  const [first] = people
  assert.ok(first)
  const dates = new Map(people.map(who => [who, 0])), dayAt = (n: number) => new Date(Date.UTC(2027, 0, 8 + n)).toISOString().slice(0, 10)
  const phrase = () => Array.from({ length: 1 + random() % 4 }, () => oracle.word()).join(' ')
  const noted = (who: Person, before: string, after: string) => {
    const old = new Set(wordsIn(before)), next = new Set(wordsIn(after))
    for (const word of old) if (!next.has(word)) oracle.remove(who, word)
    for (const word of next) if (!old.has(word)) oracle.put(who, word)
  }
  const cut = new Map<Person, string>()
  const change = (who: Person, text: string) => {
    const lines = text.split('\n'), at = random() % (lines.length + 1), i = random() % lines.length
    switch (random() % 7) {
      case 0: case 1: return lines.toSpliced(at, 0, phrase()).join('\n')
      case 2: return lines.with(i, `${lines[i] ?? ''} ${phrase()}`.trim()).join('\n')
      case 3:
        if (lines.length < 2) return text
        cut.set(who, lines[i] ?? '')
        return lines.toSpliced(i, 1).join('\n')
      case 4: return text.replace(/w\d+/, () => oracle.word())
      case 5: {
        // Something this device deleted comes back.
        const line = cut.get(who)
        cut.delete(who)
        return line ? lines.toSpliced(at, 0, line).join('\n') : text
      }
      default: return [text, phrase()].filter(Boolean).join('\n')
    }
  }
  const edit = (who: Person) => (text: string) => { const next = change(who, text); noted(who, text, next); return next }
  let today = 0, who = first, made = 0
  const write = async (from: Person) => { const sent = { file: await from.handoff(`file-${++made}`), dead: new Set(from.dead) }; files.push(sent); return sent }
  const sync = async (person: Person) => { await person.sync(); learn(person.dead, cloud); learn(cloud, person.dead) }
  const take = async (to: Person, { file, dead }: Sent) => { assert.equal(await to.take(file), 0); learn(dead, to.dead); log.push(`${to.device.name} took ${file.split('-').at(-1)}`) }
  const over = (device: Person) => {
    if ((dates.get(device) ?? 0) >= today) return
    dates.set(device, today)
    // Never in the same millisecond: that would be one session, copied by a restore.
    device.device.move(Math.max(device.device.now, Date.UTC(2027, 0, 8 + today, 8, 0, 0, people.indexOf(device))))
  }
  try {
    await first.page(dayAt(0), () => { const text = [phrase(), phrase()].join('\n'); noted(first, '', text); return text })
    await first.addChapters(dayAt(0), [phrase(), phrase()].map(text => { noted(first, '', text); return text }))
    const start = await write(first)
    for (const person of people) if (person !== first) await take(person, start)
    if (icloud) for (const person of people) {
      await person.device.turnOn()
      await sync(person)
    }
    for (let step = 0; step < length; step++) {
      if (random() % 5 === 0) who = pick(people)
      const action = random() % 18, date = dayAt(dates.get(who) ?? 0), book = (await who.everything()).projects[0]?.id
      log.push(`${who.device.name} ${action}`)
      if (action < 5) await who.page(date, edit(who))
      else if (action < 9 && book) await who.chapter(date, pick(await who.chapters()).id, edit(who))
      else if (action === 9 && book) await who.book(date, (project, entry) => {
        const [a, b] = [pick(project.chapters), pick(project.chapters)], lines = a.text.split('\n'), text = lines[0]
        if (a === b || !text || lines.length < 2) return
        const source = { internal: true, ...copiedSource(a, 0, text.length, text) }, length = b.text.length
        recordManuscriptEdit(entry, project, a, a.text.slice(text.length + 1), who.device.now, 'deleteByCut', '', 0, { start: 0, end: text.length + 1 })
        if (length) recordManuscriptEdit(entry, project, b, b.text + '\n', who.device.now, 'insertLineBreak', '\n', 0, { start: length, end: length })
        const at = b.text.length
        recordManuscriptEdit(entry, project, b, b.text + text, who.device.now, 'insertFromPaste', text, 0, { start: at, end: at, ...source })
        for (const word of wordsIn(text)) { oracle.remove(who, word); oracle.put(who, word) }
      })
      else if (action === 10 && book) await who.book(date, (project, entry) => {
        const chapter = pick(project.chapters), at = chapter.text.indexOf('\n') + 1
        if (!at) return
        const tail = { id: crypto.randomUUID(), title: '', text: '' }
        splitChapter(chapter, tail, at, project, entry)
        project.chapters.splice(project.chapters.indexOf(chapter) + 1, 0, tail)
      })
      else if (action === 11 && book) await who.book(date, project => {
        const [left, right] = project.chapters
        if (!left || !right) return
        joinChapters(left, right, date, project.chapters, project)
        project.chapters.splice(1, 1)
        for (const c of project.chapters) if (c.split?.from === right.id) delete c.split
      })
      else if (action === 12 && book) await who.book(date, (project, entry) => {
        if (project.chapters.length < 2) return
        const gone = pick(project.chapters)
        for (const word of wordsIn(gone.text)) oracle.remove(who, word)
        restoreChapters(entry, project, project.chapters.filter(c => c !== gone), who.device.now)
      })
      else if (action === 13) { if (random() % 3 === 0) today = Math.min(today + 1, 4); over(who) }
      else if (action === 14 && icloud) { over(who); await sync(who) }
      else {
        // A page of tomorrow waits, so the other one's date comes first.
        if (random() % 3) await write(who)
        const file = random() % 4 ? files.at(-1) : pick(files), other = pick(people)
        over(other)
        if (file) await take(other, file)
      }
    }
    for (const person of people) over(person)
    // Files around, until nobody has anything new.
    let quiet = 0
    for (let round = 0; quiet < people.length; round++) {
      assert.ok(round < 30, 'still sending')
      const from = people[round % people.length] as Person, merges = people.map(p => p.device.merges).join(), file = await write(from)
      for (const person of people) if (person !== from) await take(person, file)
      quiet = people.map(p => p.device.merges).join() === merges ? quiet + 1 : 0
    }
    if (icloud) await settle(...people); else await same(...people)
    const { entries, projects } = await first.everything(), texts = [...entries.map(e => e.text), ...projects.flatMap(p => p.chapters.map(c => c.text))]
    const there = new Set(texts.flatMap(wordsIn)), seen = new Set<string>()
    for (const [word, good] of oracle.good) if (good) assert.ok(there.has(word), 'lost ' + word)
    for (const e of entries) for (const [id, offsets] of Object.entries(e.survivors ?? {})) for (const at of offsets) {
      assert.ok(!seen.has(`${id}:${at}`), e.date + ' counts a word of another day')
      seen.add(`${id}:${at}`)
    }
    for (const person of people) assert.equal((await person.device.send('GET', '/api/backup')).status, 200)
    return texts.flatMap(wordsIn).length - there.size
  } catch (error) {
    throw Error(`seed ${seed}, ${count} devices: ${(error as Error).message}\n${log.slice(-60).join(', ')}`, { cause: error })
  }
}

const from = Number(env.SYNC_FROM ?? 1), runs = Number(env.SYNC_RUNS ?? 6)
for (const icloud of [false, true]) for (const [count, length] of [[2, 40], [3, 50]] as const)
  test(`${count} devices with files${icloud ? ' and iCloud' : ' alone'} end equal and lose nothing`, { skip }, async t => {
    let twice = 0
    for (let seed = from; seed < from + runs; seed++) twice += await play(t, seed, count, length, icloud)
    t.diagnostic(`${twice} words are there twice`)
  })
