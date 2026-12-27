// Everything that can go wrong at once: files between devices, older copies put
// back, a computer set up from another one, records deleted in iCloud, iCloud
// emptied, records nobody can read for a while, sync off and on, and lost, late
// and refused answers. A longer run:
//   SYNC_RUNS=200 SYNC_FROM=1 SYNC_DEVICES=3 node --test tests/sync-evil.test.ts
// SYNC_ONLY names what may happen, as in SYNC_ONLY=files,restore. Four devices
// run only with SYNC_DEVICES=4.
import assert from 'node:assert/strict'
import { env } from 'node:process'
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { joinChapters, recordManuscriptEdit, restoreChapters, splitChapter } from '../src/journal.ts'
import { copiedSource } from '../src/origins.ts'
import { randomSource } from './credit-seeds.ts'
import { Oracle } from './merge-devices.ts'
import { copyHome, skip, world } from './sync-devices.ts'
import { same, Writer } from './sync-writer.ts'

const from = Number(env.SYNC_FROM ?? 1), runs = Number(env.SYNC_RUNS ?? 4), only = Number(env.SYNC_DEVICES ?? 0)
const on = new Set((env.SYNC_ONLY ?? 'files,restore,zone,offon,copy,deleted,faults,unreadable').split(','))
const points = ['receive.items', 'receive.token', 'sort', 'apply.closed', 'apply.copied', 'apply.documents', 'apply.settled', 'apply.end', 'outgoing', 'loop.written', 'loop.saved', 'accepted', 'loop.accepted', 'close', 'handoff.written', 'handoff.taken']
const wordsIn = (text: string): string[] => text.match(/w\d+/g) ?? []
class Person extends Writer {
  dead = new Set<string>(); day = 0; clean = false; rolled = false; off = false
  copy: { dead: Set<string>, day: number, at: string } | undefined
}
type Cloud = { seq: number, zone: object | null, records: Record<string, { deleted?: boolean, envelope?: string }> }

const tally: Record<string, number> = {}
async function play(t: Pick<TestContext, 'after'>, seed: number, count: number, length: number) {
  const random = randomSource(seed), pick = <T>(list: readonly T[]) => list[random() % list.length] as T, oracle = new Oracle()
  let cloud = new Set<string>(), made = 0
  const place = world(t), kinds = ['mac', 'iphone', 'ipad', 'web'] as const, log: string[] = [], files: { file: string, dead: Set<string> }[] = []
  const people = kinds.slice(0, count).map(kind => new Person(place.device(kind, kind, '2027-01-08T08:00:00Z'))), everyone = [...people]
  const dayAt = (n: number) => new Date(Date.UTC(2027, 0, 8 + n)).toISOString().slice(0, 10)
  const phrase = () => Array.from({ length: 1 + random() % 4 }, () => oracle.word()).join(' ')
  const cloudFile = join(place.cloud, 'cloud.json'), readCloud = () => JSON.parse(readFileSync(cloudFile, 'utf8')) as Cloud
  const noted = (who: Person, before: string, after: string) => {
    const old = new Set(wordsIn(before)), now = new Set(wordsIn(after))
    const count = (text: string, word: string) => wordsIn(text).filter(w => w === word).length
    // One of two copies is deleted. Somebody else may delete the other.
    for (const word of old) if (count(after, word) < count(before, word)) oracle.remove(who, word)
    for (const word of now) if (!old.has(word)) oracle.put(who, word)
  }
  const cut = new Map<Person, string>()
  const change = (who: Person, text: string) => {
    const lines = text.split('\n'), at = random() % (lines.length + 1), i = random() % lines.length
    switch (random() % 7) {
      case 0: case 1: return lines.toSpliced(at, 0, phrase()).join('\n')
      case 2: return lines.with(i, `${lines[i] ?? ''} ${phrase()}`.trim()).join('\n')
      case 3: if (lines.length < 2) return text; cut.set(who, lines[i] ?? ''); return lines.toSpliced(i, 1).join('\n')
      case 4: return text.replace(/w\d+/, () => oracle.word())
      case 5: { const line = cut.get(who); cut.delete(who); return line && !wordsIn(line).some(w => wordsIn(text).includes(w)) ? lines.toSpliced(at, 0, line).join('\n') : text }
      default: return [text, phrase()].filter(Boolean).join('\n')
    }
  }
  const edit = (who: Person) => (text: string) => { const next = change(who, text); noted(who, text, next); return next }
  const learn = (a: Set<string>, b: Set<string>) => { for (const x of a) b.add(x) }
  const over = (who: Person) => { if (who.day < today) { who.day = today; who.device.move(Math.max(who.device.now, Date.UTC(2027, 0, 8 + today, 8, 0, 0, everyone.indexOf(who)))) } }
  /** A pass, and whatever the writer has to answer. Returns the state. */
  const pass = async (who: Person) => {
    let state: string | undefined
    for (let i = 0; i < 12; i++) {
      state = (await who.device.run())?.state
      if (state === 'ask') assert.equal((await who.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })).status, 200)
      else if (state === 'zoneLost' || state === 'otherLibrary') {
        log.push(state)
        await who.device.ask('again', { choice: state === 'zoneLost' ? 'upload' : 'combine' })
      } else break
    }
    const at = state === 'idle' ? (await who.device.send('GET', '/api/sync/status')).body as { waiting: number, held: object } : undefined
    who.clean = !!at && !at.waiting && !Object.keys(at.held).length
    if (at && Object.keys(at.held).length) { log.push('held ' + JSON.stringify(at.held)); for (const why of Object.keys(at.held)) tally[why] = (tally[why] ?? 0) + 1 }
    if (who.clean) { learn(who.dead, cloud); learn(cloud, who.dead); who.rolled = false }
    return state
  }
  const broken = new Map<string, string>()
  const mend = () => {
    if (!broken.size) return
    const now = readCloud()
    for (const [name, envelope] of broken) { const row = now.records[name]; if (row?.envelope === 'nothing that can be read') { row.envelope = envelope; (row as { seq?: number }).seq = ++now.seq } }
    writeFileSync(cloudFile, JSON.stringify(now))
    broken.clear(); log.push('readable again')
  }
  const [first] = people
  assert.ok(first)
  let today = 0, who = first
  try {
    await first.page(dayAt(0), text => { const next = [phrase(), phrase()].join('\n'); noted(first, text, next); return next })
    await first.addChapters(dayAt(0), [phrase(), phrase()].map(text => { noted(first, '', text); return text }))
    for (const person of people) { await person.device.turnOn(); assert.equal(await pass(person), 'idle') }
    for (let step = 0; step < length; step++) {
      if (random() % 5 === 0) who = pick(people)
      const action = random() % 22, day = dayAt(who.day), name = who.device.name
      const chapters = await who.chapters(), book = (await who.everything()).projects[0]?.id, chapter = pick(chapters)
      log.push(`${name} ${action}`)
      if (action < 4) await who.page(day, edit(who))
      else if (action < 8 && book && chapter) await who.chapter(day, chapter.id, edit(who))
      else if (action === 9 && book) await who.book(day, (project, entry) => {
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
        splitChapter(chapter, tail, at, project, entry)
        project.chapters.splice(project.chapters.indexOf(chapter) + 1, 0, tail)
      })
      else if (action === 11 && book) await who.book(day, project => {
        const [left, right] = project.chapters
        if (!left || !right) return
        joinChapters(left, right, day, project.chapters, project)
        project.chapters.splice(1, 1)
        for (const c of project.chapters) if (c.split?.from === right.id) delete c.split
      })
      else if (action === 12 && book) await who.book(day, (project, entry) => {
        if (project.chapters.length < 2) return
        const gone = pick(project.chapters)
        for (const word of wordsIn(gone.text)) oracle.remove(who, word)
        restoreChapters(entry, project, project.chapters.filter(c => c !== gone), who.device.now)
      })
      else if (action === 13) { if (random() % 3 === 0) today = Math.min(today + 1, 4); over(who) }
      else if (action === 14) { if (on.has('faults')) await who.device.ask('late') }
      else if ((action === 15 || action === 8) && on.has('files')) {
        const other = pick(people)
        if (random() % 3) files.push({ file: await who.handoff(`file-${++made}`), dead: new Set(who.dead) })
        const sent = random() % 4 ? files.at(-1) : pick(files)
        over(other)
        if (sent) { log.push(`${other.device.name} took ${sent.file.split('-').at(-1)}`); const left = await other.take(sent.file).catch((e: Error) => { if (!e.message.includes('otherLibrary')) throw e; return 'other library' }); if (left === 0) learn(sent.dead, other.dead); else log.push('left ' + String(left)) }
      }
      else if (action === 16 && on.has('zone') && random() % 4 === 0 && people.every(p => !p.rolled)) {
        // Sometimes one device has just written its last words. They wait on another one, and it never comes back.
        const from = who, to = pick(people.filter(p => p !== from))
        if (random() % 2 && !broken.size && to && !from.off && !to.off && from.day >= today - 1 && to.day >= today - 1 && people.length > 1) {
          await pass(to)
          await pass(from)
          await from.page(dayAt(from.day), edit(from))
          if (await pass(from) === 'idle' && from.clean) {
            to.device.tamper = () => { throw Error('not now') }
            await to.device.run()
            to.device.tamper = undefined
            await from.device.stop()
            people.splice(people.indexOf(from), 1)
            const safe = new Set(people.flatMap(p => wordsIn(p.device.holds())))
            for (const [word, good] of oracle.good) if (good && !safe.has(word)) oracle.good.set(word, false)
            who = to; tally['last words'] = (tally['last words'] ?? 0) + 1; log.push(`${name} VANISHES`)
          }
        }
        const now = readCloud(); now.zone = null; now.records = {}; now.seq++
        writeFileSync(cloudFile, JSON.stringify(now)); place.write('late', []); cloud = new Set(); log.push('ZONE GONE')
        for (const p of people) p.clean = false
      }
      else if (action === 17 && on.has('offon')) {
        if (!who.off) await who.device.ask('disable'); else await who.device.turnOn()
        who.off = !who.off; log.push('off ' + String(who.off))
      }
      else if (action === 18 && on.has('copy') && who.clean) {
        // This computer is set up from a copy of another one, at any moment.
        const other = pick(people)
        if (other === who || other.rolled || who.off || other.off) continue
        if (await pass(who) !== 'idle' || !who.clean) continue
        await who.device.stop(); await other.device.stop()
        rmSync(who.device.home, { recursive: true, force: true })
        copyHome(other.device.home, who.device.home)
        who.device.move(Math.max(who.device.now, other.device.now)); who.day = other.day
        who.dead = new Set(other.dead); who.clean = false; who.rolled = true; who.copy = undefined
        await who.device.turnOn(); log.push(`${name} IS A COPY of ${other.device.name}`)
      }
      else {
        const fault = random() % 9, faults: object[] = []
        if (who.off) { await who.device.turnOn(); who.off = false }
        if (who.day < today - 1) over(who)
        if (on.has('faults')) {
          if (random() % 3 === 0) faults.push({ device: name, call: 'save', kind: pick(['lost', 'never', 'late', 'ghost', 'noReply', 'tooLarge', 'signedOut', 'retry']) })
          const names = Object.keys(readCloud().records)
          for (let i = random() % 4; i > 1 && names.length; i--) faults.push(pick([
            { device: name, call: 'changes', kind: 'slow', data: { size: 1 + random() % 4 } }, { device: name, call: 'changes', kind: 'offline' },
            { device: name, call: 'changes', kind: 'tokenExpired' }, { device: name, call: 'account', kind: 'signedOut' },
            { device: name, call: 'changes', kind: 'failed', data: { names: [pick(names), pick(names)] } }]))
          place.write('faults', faults)
          if (fault === 5) { const at = pick(points); log.push(at); await who.device.ask('kill', { at, n: 1 + random() % 2 }) }
        }
        if (on.has('deleted') && random() % 25 === 0 && people.every(p => !p.rolled)) { // else iCloud can hold the only copy
          const now = readCloud(), names = Object.keys(now.records).filter(n => n !== 'library' && !now.records[n]?.deleted)
          if (names.length) { const gone = pick(names); now.records[gone] = { deleted: true, seq: ++now.seq } as never; writeFileSync(cloudFile, JSON.stringify(now)); log.push('deleted ' + gone) }
        }
        // A record nobody can read for a while, in the version that is there now.
        if (on.has('unreadable') && random() % 6 === 0) {
          const now = readCloud(), names = Object.keys(now.records).filter(n => n !== 'library' && !now.records[n]?.deleted && !broken.has(n)), name = pick(names)
          const row = now.records[name]
          if (row?.envelope) { broken.set(name, row.envelope); row.envelope = 'nothing that can be read'; (row as { seq?: number }).seq = ++now.seq; writeFileSync(cloudFile, JSON.stringify(now)); log.push('unreadable ' + name) }
        }
        if (broken.size && random() % 8 === 0) mend()
        const state = await pass(who)
        log.push(faults.map(f => Object.values(f).slice(1, 3).join(':')).join('+') + ' ' + String(state))
        place.write('faults', [])
        if (state !== 'idle' || fault === 5) await who.device.stop()
        if (on.has('restore') && random() % 4 === 0) {
          const again = who.clean ? await pass(who) : undefined
          if (!who.copy || random() % 2) {
            await who.device.stop()
            const at = join(place.folder, name + '-copy')
            rmSync(at, { recursive: true, force: true }); copyHome(who.device.home, at)
            who.copy = { dead: new Set(who.dead), day: who.day, at }; log.push('copied')
          } else if (again === 'idle' && who.clean) {
            await who.device.stop()
            rmSync(who.device.home, { recursive: true, force: true }); copyHome(who.copy.at, who.device.home)
            who.dead = new Set(who.copy.dead); who.rolled = true; who.clean = false; log.push('put back')
          }
        }
      }
    }
    mend()
    place.write('late', []); place.write('faults', [])
    for (const last of [false, true]) {
      if (last) today++
      for (const person of people) {
        await person.device.stop()
        if (person.off) { await person.device.turnOn(); person.off = false }
        person.device.move(Math.max(person.device.now, Date.UTC(2027, 0, 8 + today, 20, 0, 0, everyone.indexOf(person))))
        if (last) await person.page(dayAt(today), text => { const next = [text, phrase()].filter(Boolean).join('\n'); noted(person, text, next); return next })
      }
      let before = '', waited = 0
      for (let round = 0; ; round++) {
        assert.ok(round < 12, 'still sending')
        for (const person of people) { const state = await pass(person); assert.equal(state, 'idle', person.device.name + ' ' + JSON.stringify((await person.device.send('GET', '/api/sync/status')).body)) }
        const now = readFileSync(cloudFile, 'utf8')
        if (now === before) {
          if (!on.has('files')) for (const person of people) {
            const { held } = (await person.device.send('GET', '/api/sync/status')).body as { held: object }
            assert.deepEqual(held, {}, person.device.name + ' still waits for something that isn’t from a file')
          }
          // What waits for something that never comes waits for a day at most.
          // Then everything is combined, and what is in doubt stays. The last words
          // of a lost device can stand behind files, and then wait after them.
          const waits: Person[] = []
          for (const person of people) if ('linked' in ((await person.device.send('GET', '/api/sync/status')).body as { held: object }).held) waits.push(person)
          if (!waits.length || waited >= (people.length < everyone.length ? 3 : 1)) break
          waited++
          for (const person of waits) person.device.move(person.device.now + 25 * 3_600_000)
          log.push('waits a day')
        }
        before = now
      }
      const { entries, projects } = await (people[0] ?? first).everything(), texts = [...entries.map(e => e.text), ...projects.flatMap(p => p.chapters.map(c => c.text))]
      const there = new Set(texts.flatMap(wordsIn))
      for (const [word, good] of oracle.good) if (good) assert.ok(there.has(word), 'lost ' + word)
      if (last) await same(...people) // a past day stays open until its page moves on
      const seen = new Set<string>()
      for (const e of entries) for (const [id, offsets] of Object.entries(e.survivors ?? {})) for (const at of offsets) {
        assert.ok(!seen.has(`${id}:${at}`), e.date + ' counts a word of another day'); seen.add(`${id}:${at}`)
      }
      for (const person of people) assert.equal((await person.device.send('GET', '/api/backup')).status, 200)
      if (last) return texts.flatMap(wordsIn).length - there.size
    }
    return 0
  } catch (error) {
    throw Error(`seed ${seed}: ${(error as Error).message.slice(0, 400)}\n${log.slice(-70).join(', ')}`, { cause: undefined })
  } finally { for (const p of people) await p.device.stop().catch(() => {}) }
}

for (const [count, length] of [[2, 45], [3, 45], [4, 45]] as const) if (only ? only === count : count < 4)
  test(`${count} real stores lose nothing when everything goes wrong at once`, { skip }, async t => {
    let twice = 0
    const wrong: string[] = []
    for (let seed = from; seed < from + runs; seed++) {
      // Each run stops its own devices. Kept until the end, those of a long run fill the memory.
      const done: (() => unknown)[] = []
      try { twice += await play({ after: end => { done.push(end as () => unknown) } }, seed, count, length) } catch (error) { wrong.push((error as Error).message) } finally { for (const end of done) await end() }
    }
    t.diagnostic(`${twice} words are there twice`)
    t.diagnostic('passes with something held back: ' + JSON.stringify(tally))
    assert.equal(wrong.length, 0, wrong.join('\n\n'))
  })
