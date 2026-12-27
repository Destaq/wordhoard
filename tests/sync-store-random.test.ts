// Random writing in two or three real stores, with lost, late and refused
// saves, and the app killed anywhere. In some, iCloud's security is reset, and
// "Upload it again" goes wrong in every way as well, also while the last words
// of a device that never comes back wait on another one. A longer run:
//   SYNC_RUNS=200 SYNC_FROM=1 node --test tests/sync-store-random.test.ts
// SYNC_DEVICES=4 runs it with four devices, instead of with two and three.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import test, { type TestContext } from 'node:test'
import { MergeFailure } from '../src/combine.ts'
import { hash } from '../src/hash.ts'
import { laterDrawings, sharedDrawings } from '../src/icon-names.ts'
import { joinChapters, recordManuscriptEdit, restoreChapters, splitChapter } from '../src/journal.ts'
import { copiedSource } from '../src/origins.ts'
import { randomSource } from './credit-seeds.ts'
import { Oracle } from './merge-devices.ts'
import { looks as lines, unlessRefused } from './merge-replay.ts'
import { older, skip, world } from './sync-devices.ts'
import { quiet, settle, Writer } from './sync-writer.ts'

const from = Number(env.SYNC_FROM ?? 1), runs = Number(env.SYNC_RUNS ?? 6)
const points = ['receive.items', 'receive.token', 'sort', 'apply.closed', 'apply.copied', 'apply.documents', 'apply.settled', 'apply.end', 'outgoing', 'loop.written', 'loop.saved', 'accepted', 'loop.accepted', 'close']
// Two of the first icons, two that came later, and names that this version doesn't know.
const looks = ['sheep', 'feather', 'lighthouse', 'zap', 'a-newer-icon', '9'.repeat(40), undefined]
// An earlier version may count the address in a line that only it reads as code.
const ways = lines.filter(line => !older || !line('').includes(']('))
const wordsIn = (text: string) => text.match(/w\d+/g) ?? []

class Person extends Writer {
  dead = new Set<string>()
  day = 0
}

type Mode = 'plain' | 'chokes' | 'resets'
// How often each thing happened, to see that a run really tries it.
const happened: Record<string, number> = {}
const note = (what: string) => { happened[what] = (happened[what] ?? 0) + 1 }

async function play(t: Pick<TestContext, 'after'>, seed: number, count: number, length: number, mode: Mode) {
  const chokes = mode === 'chokes', resets = mode === 'resets'
  const random = randomSource(seed), pick = <T>(list: readonly T[]) => list[random() % list.length] as T, oracle = new Oracle(), cloud = new Set<string>()
  const place = world(t), kinds = ['mac', 'iphone', 'ipad', 'web'] as const, log: string[] = []
  const people = kinds.slice(0, count).map(kind => new Person(place.device(kind, kind, '2027-01-08T08:00:00Z'))), everyone = [...people]
  const dayAt = (n: number) => new Date(Date.UTC(2027, 0, 8 + n)).toISOString().slice(0, 10)
  const phrase = () => {
    const words = Array.from({ length: 1 + random() % 4 }, () => oracle.word()).join(' ')
    return seed % 4 ? (ways[oracle.serial % ways.length] ?? String)(words) : words
  }
  const noted = (who: Person, before: string, after: string) => {
    const old = new Set(wordsIn(before)), now = new Set(wordsIn(after))
    const count = (text: string, word: string) => wordsIn(text).filter(w => w === word).length
    // One of two copies is deleted. Somebody else may delete the other.
    for (const word of old) if (count(after, word) < count(before, word)) oracle.remove(who, word)
    for (const word of now) if (!old.has(word)) oracle.put(who, word)
  }
  const change = (text: string) => {
    const lines = text.split('\n'), at = random() % (lines.length + 1), i = random() % lines.length
    switch (random() % 6) {
      case 0: case 1: return lines.toSpliced(at, 0, phrase()).join('\n')
      case 2: return lines.with(i, `${lines[i] ?? ''} ${phrase()}`.trim()).join('\n')
      case 3: return lines.length > 1 ? lines.toSpliced(i, 1).join('\n') : text
      case 4: return text.replace(/w\d+/, () => oracle.word())
      default: return [text, phrase()].filter(Boolean).join('\n')
    }
  }
  const [first] = people
  assert.ok(first)
  let who = first
  // Icons change often, and from a random source of their own, so that all else
  // happens as before. One arriving must leave the manuscript its place.
  const chance = randomSource(seed + 1_000_003), chosen = new Set<string | undefined>([undefined])
  let chosenLast: string | undefined
  const chooseIcon = async (person: Person, icon: string | undefined) => {
    if (!(await person.library()).length) return
    chosen.add(chosenLast = icon)
    note(icon === undefined ? 'no icon' : laterDrawings.has(icon) || sharedDrawings.has(icon) ? 'icon' : 'unknown icon')
    log.push(`${person.device.name} icon ${icon}`)
    await person.look({ icon })
  }
  // Only writing that arrives gives the manuscript a new date.
  const keepsItsDate = (before: Awaited<ReturnType<Person['library']>>, after: typeof before) => {
    const [old, now] = [before[0], after[0]]
    if (!old || !now || old.writing !== now.writing) return
    if (old.icon !== now.icon) note('another icon arrived')
    assert.equal(now.updatedAt, old.updatedAt, `a new date, with ${old.icon} before and ${now.icon} now`)
  }
  // iCloud's copy, and whether it is still the same one. What a new one says of
  // deletions is only what has been sent to it.
  const file = join(place.cloud, 'cloud.json'), stored = () => JSON.parse(readFileSync(file, 'utf8')) as { zone: { made: string } | null, loss?: string, records: object, seq: number }
  let made: string | undefined
  const look = () => { const now = stored().zone?.made; if (now !== made) { made = now; cloud.clear() } }
  const left = () => (JSON.parse(readFileSync(join(place.cloud, 'faults.json'), 'utf8')) as unknown[]).length
  let today = 0
  // Two real devices never begin a day in the same millisecond. If they do, the
  // two count as one session that a restore has copied.
  const at = (person: Person, hour: number) => Date.UTC(2027, 0, 8 + today, hour, 0, 0, everyone.indexOf(person))
  // Nobody's date is wrong by days here. That has a test of its own.
  const catchUp = (person: Person) => {
    if (person.day >= today - 1) return
    person.day = today
    person.device.move(Math.max(person.device.now, at(person, 8)))
  }
  const finish = async (person: Person, after = 0) => {
    catchUp(person)
    // What the writer does with each question, until nothing is asked any more.
    const seen: string[] = []
    for (let i = 0; i < 9; i++) {
      const state = (await person.device.run())?.state
      seen.push(String(state))
      if (state === 'ask') { note('asked'); await person.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } }) }
      else if (state === 'zoneLost' || state === 'otherLibrary') { note(state); await person.device.ask('again', { choice: state === 'zoneLost' ? 'upload' : 'combine' }) }
      else return state
      look()
      if (after && i === after) return state
    }
    throw Error(person.device.name + ' is asked again and again: ' + seen.join(', '))
  }
  const emptied = () => {
    log.push('reset')
    note('reset')
    const now = stored()
    writeFileSync(file, JSON.stringify({ ...now, zone: null, loss: random() % 5 ? 'keychainReset' : 'deletedByUser', records: {}, seq: now.seq + 1 }))
    look()
  }
  // One device writes and is never seen again. What it wrote has reached another
  // one and waits there, and then iCloud's copy goes.
  const vanish = async () => {
    const gone = pick(people), keeper = pick(people.filter(p => p !== gone)), name = gone.device.name
    place.write('faults', [])
    if (await finish(gone) !== 'idle' || await finish(keeper) !== 'idle' || await finish(gone) !== 'idle') return
    await gone.page(dayAt(gone.day), text => { const next = change(text); noted(gone, text, next); return next })
    const chapter = pick(await gone.chapters())
    if (chapter && random() % 3) await gone.chapter(dayAt(gone.day), chapter.id, text => { const next = change(text); noted(gone, text, next); return next })
    if (await finish(gone) !== 'idle') return
    catchUp(keeper)
    const refuses = random() % 2
    if (refuses) keeper.device.tamper = () => { throw Error('not now') }
    else await keeper.device.ask('kill', { at: pick(['loop.fetched', 'receive.token', 'apply.checked']) })
    const state = (await keeper.device.run())?.state
    keeper.device.tamper = undefined
    if (state) await keeper.device.ask('kill', { at: '' })
    const { ready, held } = (await keeper.device.send('GET', '/api/sync/status')).body as { ready: number, held: object }
    if (ready || Object.keys(held).length) note(refuses ? 'refused text waits' : 'text waits')
    log.push(`${name} VANISHES, ${keeper.device.name} holds ${ready} ${JSON.stringify(held)}`)
    await gone.device.stop()
    people.splice(people.indexOf(gone), 1)
    // What it couldn't send, or nobody fetched, went with it.
    const safe = new Set(people.flatMap(p => wordsIn(p.device.holds())))
    for (const [word, good] of oracle.good) if (good && !safe.has(word)) oracle.good.set(word, false)
    emptied()
    if (who === gone) who = keeper
    if (count > 2) return
    // Somebody buys a new one, and it may be the first in the new zone.
    const next = new Person(place.device('new', 'ipad', new Date(gone.device.now).toISOString()))
    everyone.push(next)
    next.day = gone.day
    if (random() % 2) await finish(keeper)
    people.push(next)
    await next.device.turnOn()
    await finish(next)
  }
  // "Upload it again" on one device, with something going wrong on the way.
  const press = async (person: Person) => {
    const others = people.filter(p => p !== person), what = random() % 8, name = person.device.name
    const fault = (call: string, kind: string, data = {}) => { place.write('faults', [{ device: name, call, kind, data }]) }
    const again = () => person.device.ask('again', { choice: 'upload' }).catch((error: Error) => {
      if (!/offline|noReply|retry/.test(error.message)) throw error
      log.push('no answer')
    })
    if (what === 0) fault(pick(['check', 'delete', 'prepare']), 'offline')
    else if (what < 4) { const kind = pick(['lost', 'late', 'never']); note('delete ' + kind); fault('delete', kind) }
    else if (what === 4) { const at = pick(['again.removed', 'again.prepared', 'again.restarted']); note(at); log.push(at); await person.device.ask('kill', { at }) }
    else if (what === 5 && stored().loss === 'keychainReset') {
      // Two at the same moment: this one asks first and deletes last.
      const go = 'go' + log.length, other = pick(others)
      fault('between', 'held', { until: go })
      let over = false
      const slow = again().finally(() => { over = true })
      while (!over && left()) await new Promise(done => setTimeout(done, 2))
      note('both at once')
      log.push('both at once with ' + other.device.name)
      await finish(other, random() % 3)
      if (random() % 2) await other.page(dayAt(other.day), text => { const next = change(text); noted(other, text, next); return next })
      writeFileSync(join(place.cloud, go), '')
      await slow
      look()
      return
    }
    await again()
    // A point that it didn't come past.
    if (what === 4) await person.device.ask('kill', { at: '' })
    place.write('faults', [])
    look()
  }
  // A page that can't combine every sixth version of a document, and names it or not.
  if (chokes) for (const { device } of people) device.tamper = ({ entries, projects }) => {
    const docs = [...entries.map(e => ['day.' + e.date, e.text] as const), ...projects.flatMap(p => p.chapters.map(c => ['chapter.' + c.id, c.text] as const))]
    const bad = docs.filter(([name, text]) => parseInt(hash(name + text).slice(0, 6), 16) % 6 === 0).map(([name]) => name)
    if (bad.length) throw seed % 2 ? new MergeFailure(bad) : Error('unexpected')
  }
  // The first one starts, the others join.
  await first.page(dayAt(0), text => { const next = phrase(); noted(first, text, next); return next })
  await first.addChapters(dayAt(0), [phrase(), phrase()].map(text => { noted(first, '', text); return text }))
  for (const person of people) { await person.device.turnOn(); if (chokes) await person.device.run(); else await person.sync() }

  who = first
  const end = resets && seed % 3 ? random() % length : -1
  try {
    for (let step = 0; step < length; step++) {
      if (step === end) await vanish()
      if (random() % 5 === 0) who = pick(people)
      const action = random() % 20, day = dayAt(who.day)
      const chapters = await who.chapters(), book = (await who.everything()).projects[0]?.id, chapter = pick(chapters)
      log.push(`${who.device.name} ${action}`)
      if (chance() % 4 === 0) await chooseIcon(people[chance() % people.length] ?? who, looks[chance() % looks.length])
      if (action < 5) await who.page(day, text => { const next = change(text); noted(who, text, next); return next })
      else if (action < 9 && book && chapter) await who.chapter(day, chapter.id, text => { const next = change(text); noted(who, text, next); return next })
      else if (action === 9 && book) await who.book(day, (project, entry) => {
        // One paragraph to another chapter.
        const [a, b] = [pick(project.chapters), pick(project.chapters)], lines = a.text.split('\n'), text = lines[0]
        if (a === b || !text || lines.length < 2) return
        const source = { internal: true, ...copiedSource(a, 0, text.length, text) }, start = b.text.length
        recordManuscriptEdit(entry, project, a, a.text.slice(text.length + 1), who.device.now, 'deleteByCut', '', 0, { start: 0, end: text.length + 1 })
        if (start) recordManuscriptEdit(entry, project, b, b.text + '\n', who.device.now, 'insertLineBreak', '\n', 0, { start, end: start })
        const at = b.text.length
        recordManuscriptEdit(entry, project, b, b.text + text, who.device.now, 'insertFromPaste', text, 0, { start: at, end: at, ...source })
        for (const word of wordsIn(text)) { oracle.remove(who, word); oracle.put(who, word) }
      })
      else if (action === 10 && book) await who.book(day, (project, entry) => {
        const chapter = pick(project.chapters), at = chapter.text.indexOf('\n') + 1
        if (!at) return
        const tail = { id: crypto.randomUUID(), title: '', text: '' }
        unlessRefused(() => {
          splitChapter(chapter, tail, at, project, entry)
          project.chapters.splice(project.chapters.indexOf(chapter) + 1, 0, tail)
        })
      })
      else if (action === 11 && book) await who.book(day, project => {
        const [left, right] = project.chapters
        if (!left || !right) return
        unlessRefused(() => {
          joinChapters(left, right, day, project.chapters, project)
          project.chapters.splice(1, 1)
          for (const c of project.chapters) if (c.split?.from === right.id) delete c.split
        })
      })
      else if (action === 12 && book) await who.book(day, (project, entry) => {
        if (project.chapters.length < 2) return
        const gone = pick(project.chapters)
        for (const word of wordsIn(gone.text)) oracle.remove(who, word)
        restoreChapters(entry, project, project.chapters.filter(c => c !== gone), who.device.now)
      })
      else if (action === 13) {
        if (random() % 3 === 0) today = Math.min(today + 1, 4)
        if (who.day < today) {
          who.day = today
          who.device.move(Math.max(who.device.now, at(who, 8)))
        }
      } else if (action === 14 && book && random() % 2) await who.book(day, project => {
        // The look of the manuscript, chosen or taken away.
        const icon = pick([undefined, 'sheep', 'feather', 'a-newer-icon']), mark = pick([undefined, '⁂', '🐑', 'blank'])
        chosen.add(icon)
        delete project.icon
        delete project.sceneBreak
        Object.assign(project, { ...(icon && { icon }), ...(mark && { sceneBreak: mark }) })
      })
      else if (action === 14) { await who.device.ask('late'); look() }
      else {
        if (resets && random() % 7 === 0) emptied()
        const fault = random() % 9
        catchUp(who)
        const before = await who.library()
        if (fault < 5) place.write('faults', [{ device: who.device.name, call: 'save', kind: pick(['lost', 'never', 'late', 'ghost', 'noReply']) }])
        else if (fault === 5) { const at = pick(points); log.push(at); await who.device.ask('kill', { at, n: 1 + random() % 2 }) }
        const status = await who.device.run()
        log.push(String(status?.state))
        place.write('faults', [])
        look()
        if (resets && fault === 5) await who.device.ask('kill', { at: '' })
        keepsItsDate(before, await who.library())
        if (resets && ['zoneLost', 'otherLibrary', 'ask'].includes(String(status?.state))) {
          // Sometimes he looks at it later, and writes on.
          if (status?.state === 'zoneLost' ? random() % 3 : random() % 4) {
            if (status?.state === 'zoneLost') await press(who)
            if (random() % 2) log.push('then ' + await finish(who, random() % 4))
          }
          if (random() % 3 === 0) await who.device.stop()
          continue
        }
        if (status) assert.ok(['idle', 'offline', ...chokes ? ['refused'] : []].includes(status.state), JSON.stringify(status))
        if (status?.state === 'idle') { for (const d of who.dead) cloud.add(d); for (const d of cloud) who.dead.add(d) }
        if (status?.state !== 'idle' || fault === 5) await who.device.stop()
      }
    }
    // Everyone comes back, and nothing is left in the air.
    place.write('late', [])
    for (let round = 0; resets && round < 2; round++) for (const person of people) await finish(person)
    if (chokes) {
      // An update can combine them all.
      for (const { device } of people) device.tamper = undefined
      today += 2
    }
    for (const last of [false, true]) {
      if (last) today++
      for (const person of people) {
        await person.device.stop()
        person.device.move(at(person, 20))
        if (last) await person.page(dayAt(today), text => { const next = [text, phrase()].filter(Boolean).join('\n'); noted(person, text, next); return next })
      }
      // Who deletes words of a device that is gone, and gets nothing from others
      // after that, sees another curve of the open day than they do until it closes.
      if (last || people.length === everyone.length) await settle(...people); else await quiet(...people)
      // Every earlier day is closed by now, so same() has compared its count.
      if (last) for (const person of people) for (const e of (await person.everything()).entries) assert.ok(e.date >= dayAt(today) || e.survivors || !e.count, `${e.date} is still open`)
      const { entries, projects } = await (people[0] ?? first).everything(), texts = [...entries.map(e => e.text), ...projects.flatMap(p => p.chapters.map(c => c.text))]
      const there = new Set(texts.flatMap(wordsIn))
      for (const [word, good] of oracle.good) if (good) assert.ok(there.has(word), 'lost ' + word)
      // No word counts twice in a day.
      const seen = new Set<string>()
      for (const e of entries) for (const [id, offsets] of Object.entries(e.survivors ?? {})) for (const at of offsets) {
        assert.ok(!seen.has(`${id}:${at}`), e.date + ' counts a word of another day')
        seen.add(`${id}:${at}`)
      }
      for (const person of people) assert.equal((await person.device.send('GET', '/api/backup')).status, 200)
      // One of the icons that somebody chose, and then the last one, on every device.
      const [icon] = projects.map(p => p.icon)
      assert.ok(chosen.has(icon), `nobody chose ${icon}`)
      const before = await Promise.all(people.map(p => p.library()))
      await chooseIcon(people[chance() % people.length] ?? first, looks.filter(name => name !== icon)[chance() % (looks.length - 1)])
      const next = chosenLast
      if (last || people.length === everyone.length) await settle(...people); else await quiet(...people)
      for (const [i, person] of people.entries()) {
        const now = await person.library()
        assert.deepEqual(now.map(p => p.icon), projects.map(() => next))
        keepsItsDate(before[i] ?? [], now)
      }
    }
  } catch (error) {
    throw Error(`seed ${seed}, ${count} devices: ${(error as Error).message}\n${log.slice(-80).join(', ')}`, { cause: error })
  }
}

const also = { plain: '', chokes: ', though some can’t combine everything', resets: ', though iCloud’s security is reset' }
const only = env.SYNC_MODE, devices = Number(env.SYNC_DEVICES ?? 0)
for (const mode of ['plain', 'chokes', 'resets'] as const) if (!only || only === mode) for (const [count, length] of [[2, 40], [3, 50], [4, 60]] as const) if (devices ? count === devices : count < 4)
  test(`${count} real stores end equal and lose nothing${also[mode]}`, { skip }, async t => {
    for (let seed = from; seed < from + runs; seed++) {
      // Each run stops its own devices. Kept until the end, those of a long run fill the memory.
      const done: (() => unknown)[] = []
      try { await play({ after: end => { done.push(end as () => unknown) } }, seed, count, length, mode) } finally { for (const end of done) await end() }
    }
    t.diagnostic(JSON.stringify(happened))
  })
