import assert from 'node:assert/strict'
import {bookBody, type Pair} from '../src/records.ts'
import {hash} from '../src/hash.ts'
import {migrateCredit} from '../src/journal.ts'
import {copiedSource} from '../src/origins.ts'
import {placedWords, type Places} from '../src/parts.ts'
import {randomSource} from './credit-seeds.ts'
import {Cloud, Device, Oracle, type Controls, type Fault} from './merge-devices.ts'
import type {Chapter, Entry} from '../src/types.ts'
import {env} from 'node:process'

// The code of an earlier version, from a checkout of it with node_modules. Then
// every second device hasn't been updated yet:
//   MERGE_OLD=/full/path/to/it MERGE_RUNS=10000 node --test tests/merge-random.test.ts
const {Device: Old} = (env.MERGE_OLD ? await import('file://' + env.MERGE_OLD + '/tests/merge-devices.ts') : {Device}) as {Device: typeof Device}
const isOld = (seed: number, i: number) => (seed >> 2) % 2 === i % 2

const actions = ['type', 'type', 'type', 'append', 'append', 'edit', 'edit', 'insert', 'cut', 'cut', 'paste', 'paste', 'paste', 'remove', 'erase', 'move',
  'split', 'join', 'addChapter', 'deleteChapter', 'reorder', 'rename', 'addBook', 'choose', 'choose', 'midnight', 'late', 'late', 'wake', 'wake', 'closedPage', 'back', 'back', 'back', 'back',
  'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync'] as const
export type Step = [device: number, action: typeof actions[number], a: number, b: number, c: number]
const faults: Fault[] = ['lost', 'lost', 'never', 'late', 'ghost', 'stale']
const kinds = ['iphone', 'mac', 'web', 'ipad'] as const

export function trace(seed: number, devices: number, length: number): Step[] {
  const random = randomSource(seed)
  let who = 0
  return Array.from({length}, (): Step => {
    // People write a few things in one place before they pick up another device.
    if (random() % 100 < 40) who = random() % devices
    return [who, actions[random() % actions.length] ?? 'sync', random() % 1000, random() % 1000, random() % 1000]
  })
}
// Lines that Markdown reads in different ways, some of them only since 1.2.
export const looks: ((words: string) => string)[] = [String, s => `\t*"${s},"* she said`, s => `\t**${s}**`, s => `\t*${s}* (`, s => `\t==${s}==`, s => `\t‚${s}‘`, s => `\t(${s})`,
  s => `[${s}](wordhoard:manuscript/0b5f7a3e-1111-4222-8333-abcdefabcdef)`, s => `@December 31, 2026 ${s}`, s => `\t~~${s}~~`, s => `# ${s}`, s => `\t"${s}`, s => `***\n${s}`,
  s => `\t– ${s}`, s => `| ${s} |`, s => `- ${s}`, s => `[^${s}]: note`, s => `    ${s}`, s => `${s}  `, s => `\t…${s}\t`]
// Where Markdown would change the text, the app says so and does nothing.
export function unlessRefused(change: () => void) {
  try { change() } catch (error) {
    if (!/^(Move the cursor to the start of another paragraph|Couldn’t join safely)/.test((error as Error).message)) throw error
  }
}
const dayAt = (i: number) => new Date(Date.UTC(2026, 11, 25 + i)).toISOString().slice(0, 10)
interface Line { start: number, end: number, next: number, text: string }
function linesIn(text: string): Line[] {
  let start = 0
  return text.split('\n').map(line => {
    const at = start
    start += line.length + 1
    return {start: at, end: at + line.length, next: Math.min(start, text.length), text: line}
  }).filter(line => line.text.trim())
}

const sets = ({page, books}: Places) =>
  new Set([page, ...Object.values(books)].flatMap(set => Object.entries(set).flatMap(([id, offsets]) => offsets.map(at => id + ':' + at))))

// IDs decide the order of books and of owners, so they follow the seed too.
function seededIds<Result>(seed: number, run: () => Result): Result {
  const random = randomSource(seed ^ 0x5bd1e995), before = crypto.randomUUID
  const hex = () => (random() >>> 0).toString(16).padStart(8, '0')
  Object.defineProperty(crypto, 'randomUUID', {configurable: true, writable: true, value: () => {
    const s = hex() + hex() + hex() + hex()
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-a${s.slice(17, 20)}-${s.slice(20)}`
  }})
  try { return run() } finally { Object.defineProperty(crypto, 'randomUUID', {configurable: true, writable: true, value: before}) }
}

export function replay(seed: number, count: number, steps: readonly Step[], controls: Controls = {}) {
  return seededIds(seed || 1, () => {
    const oracle = new Oracle(), cloud = new Cloud(), devices = kinds.slice(0, count).map((kind, i) => new (isOld(seed, i) ? Old : Device)(oracle, kind, controls))
    let day = 0, now = Date.UTC(2026, 11, 25, 8), closedTotals = new Map<string, number>()
    const phrase = (n: number) => {
      const words = Array.from({length: n}, () => oracle.word()).join(' ')
      return seed % 4 ? (looks[oracle.serial % looks.length] ?? String)(words) : words
    }
    for (const [who, action, a, b, c] of steps) {
      const device = devices[who % count]
      assert.ok(device)
      now += 1000 + c * 400
      if (action === 'midnight') { day = Math.min(day + 1, 6); continue }
      if (action === 'late') {
        const [save] = cloud.late.splice(a % Math.max(1, cloud.late.length), 1)
        if (save) cloud.save(save)
        continue
      }
      const today = device.open(dayAt(day), now)
      const books = [...device.projects.values()], chapters = books.flatMap(book => book.chapters)
      const doc: Entry | Chapter = [today, ...chapters][a % (chapters.length + 1)] ?? today
      const chapter = chapters.length ? chapters[a % chapters.length] : undefined
      const lines = linesIn(doc.text), line = lines[b % Math.max(1, lines.length)]
      const book = chapter && device.bookOf(chapter)
      const newLine = (text: string, type?: string, source?: object) => {
        // Between two paragraphs, at the start or at the end.
        const lines = linesIn(doc.text), next = lines[b % (lines.length + 1)]
        if (next) device.edit(doc, next.start, next.start, '\n', 'insertLineBreak')
        else if (doc.text && !doc.text.endsWith('\n')) device.edit(doc, doc.text.length, doc.text.length, '\n', 'insertLineBreak')
        const at = next?.start ?? doc.text.length
        device.edit(doc, at, at, text, type, source)
      }
      switch (action) {
        case 'type': newLine(phrase(1 + c % 8)); break
        case 'append': if (line) device.edit(doc, line.end, line.end, ' ' + phrase(1 + c % 4)); break
        case 'insert': if (line) device.edit(doc, line.start, line.start, phrase(1 + c % 2) + ' '); break
        case 'edit': case 'erase': {
          const words = line && [...line.text.matchAll(/w\d+/g)], word = words?.[c % words.length]
          if (!line || !word) break
          const at = line.start + word.index
          if (action === 'edit') device.edit(doc, at, at + word[0].length, oracle.word())
          else device.edit(doc, at, Math.min(line.end, at + word[0].length + 1), '', 'deleteContentBackward')
          break
        }
        case 'cut': case 'move': {
          if (!line) break
          const text = line.text
          device.clip = {text, source: copiedSource(doc, line.start, line.end, text)}
          device.edit(doc, line.start, line.next, '', 'deleteByCut')
          if (action === 'cut') break
          const target: Entry | Chapter = [today, ...chapters][c % (chapters.length + 1)] ?? today, at = target.text && !target.text.endsWith('\n') ? '\n' : ''
          if (at) device.edit(target, target.text.length, target.text.length, at, 'insertLineBreak')
          device.edit(target, target.text.length, target.text.length, text, 'insertFromPaste', device.clip.source)
          device.clip = undefined
          break
        }
        case 'paste':
          if (!device.clip) break
          newLine(device.clip.text, 'insertFromPaste', device.clip.source)
          device.clip = undefined
          break
        case 'back': {
          // Cut, sent without a clear answer, and put back before the next look.
          if (!line) break
          const text = line.text, source = copiedSource(doc, line.start, line.end, text)
          device.edit(doc, line.start, line.next, '', 'deleteByCut')
          device.send(cloud, a % 4 ? faults[c % faults.length] : 'none')
          if (b % 3 === 0) device.wake()
          newLine(text, 'insertFromPaste', source)
          if (b % 2) device.fetch(cloud)
          break
        }
        case 'remove': if (line) device.edit(doc, line.start, line.next, '', 'deleteByCut'); break
        case 'split': {
          const at = linesIn(chapter?.text ?? '').slice(1)[b % 3]?.start
          if (chapter && at !== undefined) unlessRefused(() => device.split(chapter, at))
          break
        }
        case 'join': if (book) unlessRefused(() => device.join(book, b % book.chapters.length)); break
        case 'addBook': if (books.length < 3) device.edit(device.addBook().chapters[0] ?? today, 0, 0, phrase(3)); break
        case 'addChapter':
          if (!book) break
          device.structure(book, [...book.chapters.toSpliced(b % (book.chapters.length + 1), 0, {id: crypto.randomUUID(), title: '', text: ''})])
          break
        case 'deleteChapter': if (book && book.chapters.length > 1) device.structure(book, book.chapters.filter(c => c !== chapter)); break
        case 'reorder':
          if (!book || !chapter) break
          device.structure(book, book.chapters.filter(c => c !== chapter).toSpliced(b % book.chapters.length, 0, chapter))
          break
        case 'rename': if (b % 3 === 0) { migrateCredit(today, []); today.title = 'Day ' + c } // As the app does before it shows a page.
        else if (b % 3 === 1 && chapter) chapter.title = 'Part ' + c
        else if (book) book.title = 'Book ' + c; break
        case 'choose': {
          const [name, pairs] = [...device.pairs][a % Math.max(1, device.pairs.size)] ?? [], pair: Pair | undefined = pairs?.[b % pairs.length]
          const target = device.docs().find(doc => device.nameOf(doc) === name)
          if (!name || !pairs || !pair || !target) break
          const other = linesIn(target.text).find(line => hash(line.text) === (c % 3 ? pair.a : pair.b))
          if (c % 3 && other) device.edit(target, other.start, other.next, '', 'deleteByCut')
          else if (c % 2 && other) {
            device.pairs.set(name, pairs.filter(p => p !== pair))
            device.edit(target, other.start, other.next, '', 'deleteByCut')
          } else device.pairs.set(name, pairs.filter(p => p !== pair))
          if (!device.pairs.get(name)?.length) device.pairs.delete(name)
          break
        }
        case 'closedPage': {
          // Correcting an earlier page earns nothing on its day.
          const page = [...device.entries.values()].filter(e => e.date < device.day && e.text)[a % 3], old = linesIn(page?.text ?? '')[b % 3]
          if (!page || !old) break
          const word = oracle.word()
          oracle.uncounted.add(word)
          device.edit(page, old.end, old.end, ' ' + word)
          break
        }
        case 'wake': device.wake(); break
        case 'sync':
          if (a % 5) device.fetch(cloud)
          if (b % 5) device.send(cloud, c % 2 ? faults[c % faults.length] : 'none')
          break
      }
    }

    // Everyone comes back online, more than once, with nothing left in the air.
    cloud.late = []
    const settleAll = () => {
      let rounds = 0
      for (let quiet = false; !quiet; rounds++) {
        assert.ok(rounds < 12, 'still sending after 12 rounds')
        quiet = true
        for (const device of devices) {
          device.open(dayAt(day), now)
          device.fetch(cloud)
          if (device.send(cloud)) quiet = false
        }
      }
    }
    const check = (when: string) => {
      const [first] = devices
      assert.ok(first)
      // The count of an open day is never sent. Until it closes, an earlier version
      // may count the address in a line that only it reads as code.
      const state = (device: Device) => {
        const {docs, days} = device.state()
        return {docs, days: env.MERGE_OLD ? days.map(day => day[5] ? day : day.with(1, 0)) : days}
      }
      const text = first.text(), {words, claims} = first.addressed()
      for (const device of devices.slice(1)) assert.deepEqual(state(device), state(first), when + ': devices differ')
      const written = new Set(text.match(/w\d+/g))
      for (const [word, good] of oracle.good) if (good) assert.ok(written.has(word), `${when}: lost ${word}`)
      for (const [claim, n] of claims) assert.equal(n, 1, `${when}: ${claim} counted twice`)
      for (const [word, good] of oracle.good) if (good && !oracle.doubled.has(word)) assert.equal(words.get(word), 1, `${when}: ${word} earns nothing`)
      for (const device of devices) for (const [date, own] of device.minutes) {
        const all = devices.reduce((sum, d) => sum + (d.minutes.get(date)?.activeMs ?? 0), 0), page = device.entries.get(date)
        if (own.activeMs) assert.equal(page?.activeMs, all, `${when}: minutes of ${date}`)
      }
      // A word that a device still had when the day ended there keeps counting
      // for as long as it is in the text.
      for (const device of devices) for (const [date, closing] of device.closing) {
        const now = placedWords(date, first.entries.values(), first.projects.values())
        const still = sets(now), was = sets(closing), counted = sets({page: first.entries.get(date)?.survivors ?? {}, books: {}})
        for (const at of was) if (still.has(at)) assert.ok(counted.has(at), `${when}: ${date} lost a word it had counted`)
      }
      for (const project of first.projects.values()) {
        assert.ok(project.chapters.length, when + ': a manuscript without chapters')
        assert.equal(new Set(bookBody(project).order).size, project.chapters.length)
      }
    }
    settleAll()
    check('after syncing')
    // Then the day ends everywhere. A day that is closed on all of them never falls.
    day++
    settleAll()
    check('the day after')
    const [first] = devices
    for (const [date, entry] of first?.entries ?? []) if (entry.survivors) {
      const total = Object.values(entry.survivors).flat().length
      assert.ok(total >= (closedTotals.get(date) ?? 0), date + ' fell')
      closedTotals.set(date, total)
    }
    return {merges: devices.reduce((sum, d) => sum + d.notes, 0), words: oracle.serial}
  })
}
