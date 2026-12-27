// Devices that write, sync and lose replies, all in memory. The editing,
// merging, base and counting code is the app's own. Only the store and
// iCloud are pretend, and as small as the rules allow.
import assert from 'node:assert/strict'
import {acceptedBase, ancestry, nextVersion, onlyAdded, standsFor, textBase} from '../src/ancestry.ts'
import {combine, type Arrival} from '../src/combine.ts'
import {hash} from '../src/hash.ts'
import {blankEntry, closeEntry, dailyCount, joinChapters, placeholder, recordEdit, recordManuscriptEdit, restoreChapters, splitChapter,
  syncEntry, syncProject, trackProjects} from '../src/journal.ts'
import {resolveOwners, restoreSecond} from '../src/merge.ts'
import {copiedSource} from '../src/origins.ts'
import {applyParts, closedWords, countSet, liveWords, mergeParts, openWords, ownPart, placedWords, showing, unionWords, type Places, type Shown} from '../src/parts.ts'
import {bodyHash, bookBody, canonical, chapterBody, dayBody, goneBody, isBook, isChapter, isDay, nameOf, readEnvelope, same, textHash,
  type BookBody, type ChapterBody, type DayBody, type DeviceKind, type Envelope, type Pair, type Part, type SyncBody} from '../src/records.ts'
import {isList, type Chapter, type Entry, type Project} from '../src/types.ts'

export type Fault = 'none' | 'lost' | 'never' | 'late' | 'ghost' | 'stale'
/** Each one takes a protection out. The random test has to notice. */
export interface Controls { forgetLost?: boolean, forgetChanged?: boolean, oldAnswers?: boolean, noGrowth?: boolean }

// Every word is written once, so it can be followed through all copies. A
// word has to be there at the end if the last thing anyone did was to put it
// there, having seen every earlier deletion of it.
interface Knowledge { dead: Set<string> }
export class Oracle {
  good = new Map<string, boolean>()
  deaths = new Map<string, Set<string>>()
  doubled = new Set<string>()
  uncounted = new Set<string>()
  serial = 0
  word() { return 'w' + ++this.serial }
  put(who: Knowledge, word: string) { this.good.set(word, [...this.deaths.get(word) ?? []].every(d => who.dead.has(d))) }
  remove(who: Knowledge, word: string) {
    const death = 'x' + ++this.serial
    this.good.set(word, false)
    who.dead.add(death)
    this.deaths.set(word, (this.deaths.get(word) ?? new Set()).add(death))
  }
}
// The page keeps writing to the object it has open, so new values go into it.
function into<T extends object>(old: T | undefined, next: T): T {
  if (!old || old === next) return next
  for (const key of Object.keys(old) as (keyof T)[]) if (!(key in next)) delete old[key]
  return Object.assign(old, next)
}
const wordsOf = (text: string): string[] => text.match(/w\d+/g) ?? []

interface Item { name: string, envelope: Envelope, tag?: number }
interface Save { items: Item[], dead: Set<string>, device: Device }
export class Cloud {
  records = new Map<string, {envelope: Envelope, tag: number}>()
  dead = new Set<string>()
  late: Save[] = []
  seq = 0
  save({items, dead}: Save) {
    if (items.some(({name, tag}) => this.records.get(name)?.tag !== tag)) return
    const tags = new Map<string, number>()
    for (const {name, envelope} of items) {
      // What arrives is JSON, never the object that was sent.
      const read = readEnvelope(name, JSON.parse(JSON.stringify(envelope)))
      assert.ok(typeof read === 'object', name + ' is ' + read)
      this.records.set(name, {envelope: read, tag: ++this.seq})
      tags.set(name, this.seq)
    }
    for (const d of dead) this.dead.add(d)
    return tags
  }
}

export class Device {
  entries = new Map<string, Entry>()
  projects = new Map<string, Project>()
  pairs = new Map<string, Pair[]>()
  base = new Map<string, {envelope: Envelope, tag: number}>()
  sent: {name: string, envelope: Envelope}[] = []
  parts = new Map<string, Part>()
  closing = new Map<string, Places>()
  shown = new Map<string, Shown>()
  minutes = new Map<string, {activeMs: number, breaks: number}>()
  dead = new Set<string>()
  // The records of deleted chapters, written down once.
  gone = new Map<string, ChapterBody>()
  clip: {text: string, source: ReturnType<typeof copiedSource>} | undefined
  stale: {tags: Map<string, number>, items: Item[]} | undefined
  notes = 0
  day = ''
  now = 0
  last = 0
  oracle: Oracle
  writer: string
  from: DeviceKind
  controls: Controls
  constructor(oracle: Oracle, from: DeviceKind, controls: Controls = {}) {
    this.oracle = oracle
    this.from = from
    this.controls = controls
    this.writer = crypto.randomUUID()
  }

  // ---- Writing
  open(day: string, now: number) {
    if (day !== this.day) this.last = 0
    this.day = day
    this.now = now
    this.closeDays()
    let entry = this.entries.get(day)
    if (!entry) this.entries.set(day, entry = blankEntry(day))
    trackProjects(entry, this.projects.values(), this.entries)
    return entry
  }
  // Counts what an edit adds to this device's own minutes.
  timed(run: (entry: Entry) => void) {
    const entry = this.entries.get(this.day)
    assert.ok(entry)
    const {activeMs, breaks} = entry
    run(entry)
    const own = this.minutes.get(this.day) ?? {activeMs: 0, breaks: 0}
    this.minutes.set(this.day, {activeMs: own.activeMs + entry.activeMs - activeMs, breaks: own.breaks + entry.breaks - breaks})
    this.last = this.now
  }
  docs() { return [...this.entries.values(), ...[...this.projects.values()].flatMap(p => p.chapters)] }
  nameOf(doc: Entry | Chapter) { return 'date' in doc ? nameOf.day(doc) : nameOf.chapter(doc) }
  bookOf(chapter: Chapter) {
    const book = [...this.projects.values()].find(p => p.chapters.includes(chapter))
    assert.ok(book)
    return book
  }
  edit(doc: Entry | Chapter, start: number, end: number, insert: string, type = 'insertText', source?: object) {
    const before = doc.text, text = before.slice(0, start) + insert + before.slice(end)
    if (text === before) return
    const selection = {start, end, ...(source && {internal: true, ...source})}
    const removed = wordsOf(before.slice(start, end)), added = wordsOf(insert)
    this.timed(entry => {
      if ('date' in doc) recordEdit(doc, text, this.now, this.last, type, insert, selection)
      else recordManuscriptEdit(entry, this.bookOf(doc), doc, text, this.now, type, insert, this.last, selection)
    })
    assert.equal(doc.text, text)
    for (const word of removed) if (!added.includes(word)) this.oracle.remove(this, word)
    for (const word of added) if (!removed.includes(word)) this.oracle.put(this, word)
    this.handOver(this.nameOf(doc))
  }
  addBook() {
    const project: Project = {id: crypto.randomUUID(), title: 'Book', kind: 'book', archived: false, revision: 1, updatedAt: 1,
      chapters: [{id: crypto.randomUUID(), title: '', text: ''}]}
    this.projects.set(project.id, project)
    return project
  }
  structure(book: Project, chapters: Chapter[]) {
    const names = new Set(chapters.map(c => c.id))
    for (const [i, c] of book.chapters.entries()) if (!names.has(c.id)) {
      this.bury(c, book.chapters[i - 1]?.id)
      for (const word of wordsOf(c.text)) this.oracle.remove(this, word)
    }
    this.timed(entry => restoreChapters(entry, book, chapters, this.now))
  }
  split(chapter: Chapter, at: number) {
    const book = this.bookOf(chapter), tail: Chapter = {id: crypto.randomUUID(), title: '', text: ''}
    this.timed(entry => splitChapter(chapter, tail, at, book, entry))
    book.chapters.splice(book.chapters.indexOf(chapter) + 1, 0, tail)
    this.handOver(nameOf.chapter(chapter))
  }
  join(book: Project, i: number) {
    const [left, right] = [book.chapters[i], book.chapters[i + 1]]
    if (!left || !right) return
    joinChapters(left, right, this.day, book.chapters, book)
    book.chapters.splice(i + 1, 1)
    for (const c of book.chapters) if (c.split?.from === right.id) delete c.split
    this.pairs.delete(nameOf.chapter(right))
    this.bury(right, left.id)
    this.handOver(nameOf.chapter(left))
  }
  // What the page does before a save: a second version left alone takes its credit back.
  handOver(name: string) {
    if (!this.pairs.has(name)) return
    const bodies = this.bodies(), body = bodies.get(name)
    if (!body || !isDay(body) && !isChapter(body)) return
    const next = restoreSecond<DayBody | ChapterBody>(body)
    if (next === body) return
    bodies.set(name, next)
    const names = [...bodies.keys()], list = [...bodies.values()], before = list.slice()
    resolveOwners(list, [next])
    this.rebuild(new Map(names.flatMap((key, i) => list[i] && (key === name || list[i] !== before[i]) ? [[key, list[i]]] : [])))
  }

  // ---- The store
  bodies() {
    const result = new Map<string, SyncBody>()
    for (const entry of this.entries.values()) if (!placeholder(entry) || this.base.has(nameOf.day(entry)))
      result.set(nameOf.day(entry), dayBody(entry, this.pairs.get(nameOf.day(entry))))
    for (const project of this.projects.values()) {
      result.set(nameOf.book(project), bookBody(project))
      for (const c of project.chapters) result.set(nameOf.chapter(c), chapterBody(project.id, c, this.pairs.get(nameOf.chapter(c))))
    }
    for (const [name, body] of this.gone) result.set(name, body)
    return result
  }
  // Only a chapter that iCloud may have needs a record of its deletion.
  bury(chapter: Chapter, after?: string) {
    const name = nameOf.chapter(chapter), last = (this.sent.findLast(row => row.name === name)?.envelope ?? this.base.get(name)?.envelope)?.body
    if (last && isChapter(last)) this.gone.set(name, goneBody(last, after))
  }
  rebuild(docs: ReadonlyMap<string, SyncBody>) {
    const books = new Set<string>()
    for (const [name, body] of docs) {
      if (isDay(body)) {
        const before = this.entries.get(body.date)
        this.entries.set(body.date, into(before, syncEntry(body, before)))
      } else if (isBook(body)) books.add(body.id)
      else if (isChapter(body)) {
        books.add(body.book)
        if (body.gone) this.gone.set(name, body)
        else this.gone.delete(name)
      }
      if ('pairs' in body && body.pairs) this.pairs.set(name, body.pairs)
      else if (isDay(body) || isChapter(body)) this.pairs.delete(name)
    }
    let today = this.entries.get(this.day)
    if (!today) this.entries.set(this.day, today = blankEntry(this.day))
    trackProjects(today, this.projects.values(), this.entries)
    for (const id of books) {
      const before = this.projects.get(id), name = 'book.' + id
      const book = (docs.get(name) ?? (before && bookBody(before))) as BookBody | undefined
      assert.ok(book, name)
      const chapters = new Map(before?.chapters.map(c => [nameOf.chapter(c), chapterBody(id, c, this.pairs.get(nameOf.chapter(c)))]))
      for (const [key, body] of docs) if (isChapter(body) && body.book === id) chapters.set(key, body)
      const open = new Map(before?.chapters.map(c => [c.id, c])), next = syncProject(today, before, book, [...chapters.values()])
      this.projects.set(id, into(before, {...next, chapters: next.chapters.map(c => into(open.get(c.id), c))}))
    }
  }
  partKey(date: string, writer = this.writer) { return 'part.' + date + '.' + writer }
  others(date: string) { return [...this.parts.values()].filter(p => p.date === date && p.writer !== this.writer) }
  countParts() {
    for (const entry of this.entries.values()) {
      const {date} = entry, key = this.partKey(date), mine = this.parts.get(key), others = this.others(date)
      if (date === this.day && !entry.survivors) {
        const words = openWords(liveWords(entry, this.projects.values()), mine, others)
        const part = ownPart(entry, this.writer, words, false, this.shown.get(date))
        if (mine || part.timeline.length || countSet(unionWords(part.page, ...Object.values(part.books)))) this.parts.set(key, part)
      } else {
        const closing = this.closing.get(date)
        if (!closing || this.controls.noGrowth) continue
        const empty = {...ownPart(blankEntry(date), this.writer, {page: {}, books: {}}, true)}
        const grown = {...mine ?? empty, ...closedWords(mine ?? empty, closing, placedWords(date, this.entries.values(), this.projects.values()), others)}
        if (mine || !same(grown, empty)) this.parts.set(key, grown)
      }
    }
  }
  closeDays() {
    for (const [date, entry] of this.entries) if (date < this.day && !entry.survivors) {
      if (placeholder(entry)) { this.entries.delete(date); continue }
      const live = liveWords(entry, this.projects.values()), key = this.partKey(date), mine = this.parts.get(key)
      const part = ownPart(entry, this.writer, openWords(live, mine, this.others(date)), true, this.shown.get(date))
      if (mine || part.timeline.length || countSet(unionWords(part.page, ...Object.values(part.books)))) this.parts.set(key, part)
      this.closing.set(date, live)
      closeEntry(entry, this.projects.values())
      this.showParts([date])
    }
  }
  showParts(dates: Iterable<string>) {
    for (const date of dates) {
      const entry = this.entries.get(date), mine = this.parts.get(this.partKey(date))
      const parts = [...this.parts.values()].filter(p => p.date === date).sort((a, b) => a.writer < b.writer ? -1 : 1)
      if (!entry || !parts.length) continue
      const next = applyParts(entry, parts, placedWords(date, this.entries.values(), this.projects.values()))
      into(entry, next)
      this.shown.set(date, showing(entry, mine ?? ownPart(blankEntry(date), this.writer, {page: {}, books: {}}, false)))
    }
  }

  // ---- Sync
  settleSent(name: string, keep: readonly Envelope[]) {
    this.sent = this.sent.filter(row => row.name !== name || keep.includes(row.envelope))
  }
  // Nothing was taken out of a text here that iCloud doesn't know of, or put back again.
  onlyBehind(cloud: Cloud, bodies: ReadonlyMap<string, SyncBody>, sent: readonly {name: string, envelope: Envelope}[]) {
    return [...this.base].every(([name, {envelope: base}]) => {
      if (!('text' in base.body) || 'gone' in base.body && base.body.gone) return true
      const here = bodies.get(name), trail = cloud.records.get(name)?.envelope.trail ?? []
      if (!here) return false
      const hash = bodyHash(here), rows = sent.filter(row => row.name === name).map(row => row.envelope)
      return onlyAdded(here, rows, base.body) || hash !== bodyHash(base.body) && rows.some(row => row.line === base.line && bodyHash(row.body) === hash &&
        trail.some(step => step[0] === row.n && step[1] === hash))
    })
  }
  fetch(cloud: Cloud, keep = false) {
    this.countParts()
    const before = this.bodies(), sent = this.sent
    let onlyBehind: boolean | undefined
    const local = this.bodies(), arrivals: Arrival[] = [], bases = new Map<string, {envelope: Envelope, tag: number}>(), days = new Set<string>()
    for (const [name, {envelope, tag}] of cloud.records) {
      const base = this.base.get(name), rows = this.sent.filter(row => row.name === name).map(row => row.envelope)
      if (base?.tag === tag && !rows.length) continue
      let here = local.get(name) ?? this.parts.get(name)
      const found = ancestry(envelope, {writer: this.writer, library: 'library', base: base?.envelope, sent: rows, unchanged: !!base && same(here, base.envelope.body),
        standsFor: row => standsFor(row.body, base?.envelope.body, here, envelope.body, () => onlyBehind ??= this.onlyBehind(cloud, before, sent))})
      assert.notEqual(found.verdict, 'otherLibrary')
      if (found.verdict === 'ignore') continue
      this.settleSent(name, found.sent)
      bases.set(name, {envelope, tag})
      if (name.startsWith('part.')) {
        const part = envelope.body as Part
        days.add(part.date)
        if (part.writer !== this.writer || !here) this.parts.set(name, part)
        else if (found.verdict !== 'base') this.parts.set(name, mergeParts(part, here as Part))
        continue
      }
      const known = () => [here, base?.envelope.body, ...rows.map(row => row.body)].filter(body => body !== undefined)
      const old = found.verdict === 'base' ? found.base?.body :
        found.verdict === 'otherLine' ? textBase(envelope, key => known().find(body => textHash(body) === key)) : undefined
      // What was deleted is always the version it is compared with, never another one.
      if (here && isChapter(here) && here.gone && old && isChapter(old)) local.set(name, here = goneBody(old, here.after))
      arrivals.push({name, cloud: envelope.body, base: old, here, keep})
    }
    const {docs, notes, incomplete} = combine(arrivals, local, this.from)
    assert.deepEqual(incomplete, [])
    this.notes += notes.length
    for (const body of docs.values()) if ('text' in body) {
      const seen = new Set<string>()
      for (const word of wordsOf(body.text)) if (seen.has(word)) this.oracle.doubled.add(word)
      else seen.add(word)
    }
    if (docs.size) this.rebuild(docs)
    for (const [name, at] of bases) this.base.set(name, at)
    const now = this.bodies()
    // What is stored reads back as exactly what was merged.
    for (const [name, body] of docs) assert.equal(canonical(now.get(name) ?? body), canonical(body), name)
    for (const d of cloud.dead) this.dead.add(d)
    this.countDoubles()
    this.closeReceived()
    this.countParts()
    this.showParts([...new Set([...days, ...this.entries.keys()])])
  }
  // A closed day this device never opened: only its parts say what counts.
  closeReceived() {
    for (const [date, entry] of this.entries) if (date < this.day && !entry.survivors) entry.survivors = {}
  }
  countDoubles() {
    const seen = new Set<string>()
    for (const doc of this.docs()) for (const word of wordsOf(doc.text)) if (seen.has(word)) this.oracle.doubled.add(word)
    else seen.add(word)
  }
  /** Returns false when there was nothing to send. */
  send(cloud: Cloud, fault: Fault = 'none') {
    this.countParts()
    const batch = crypto.randomUUID(), items: Item[] = []
    for (const [name, body] of [...this.bodies(), ...[...this.parts].filter(([, part]) => part.writer === this.writer)]) {
      const base = this.base.get(name)
      if (base && bodyHash(base.envelope.body) === bodyHash(body)) continue
      const rows = this.sent.filter(row => row.name === name).map(row => row.envelope)
      const envelope = nextVersion(structuredClone(body), base?.envelope, rows, {library: 'library', writer: this.writer, from: this.from,
        at: this.now, day: this.day, batch, newLine: () => crypto.randomUUID()})
      items.push({name, envelope, tag: base?.tag})
    }
    if (!items.length) return false
    const save: Save = {items, dead: new Set(this.dead), device: this}, before = this.sent
    this.sent = [...this.sent, ...items.map(({name, envelope}) => ({name, envelope}))]
    const forget = () => { this.sent = before }
    if (fault === 'late') cloud.late.push(save)
    if (fault === 'late' || fault === 'never') { if (this.controls.forgetLost) forget(); return true }
    const tags = cloud.save(save)
    // Refused, or taken and then reported as refused by a second try.
    if (!tags || fault === 'ghost') { if (this.controls.forgetChanged) forget(); return true }
    if (fault === 'lost') { if (this.controls.forgetLost) forget(); return true }
    if (fault === 'stale') { this.stale = {tags, items}; return true }
    this.accept(tags, items)
    return true
  }
  accept(tags: ReadonlyMap<string, number>, items: readonly Item[]) {
    for (const {name, envelope} of items) {
      const base = this.base.get(name)?.envelope, rows = this.sent.filter(row => row.name === name).map(row => row.envelope)
      const row = this.controls.oldAnswers ? envelope : acceptedBase(base, rows, envelope)
      if (row) this.base.set(name, {envelope: row, tag: tags.get(name) ?? 0})
      this.settleSent(name, rows.filter(other => other !== envelope))
    }
  }
  wake() {
    const {stale} = this
    this.stale = undefined
    if (stale) this.accept(stale.tags, stale.items)
  }

  // ---- What the tests look at
  state() {
    const docs = [...this.bodies()].filter(([, body]) => !(isDay(body) && !body.text && !body.title)).sort(([a], [b]) => a < b ? -1 : 1)
    const days = [...this.entries.values()].filter(e => !placeholder(e)).sort((a, b) => a.date < b.date ? -1 : 1)
      .map(e => [e.date, dailyCount(e), e.activeMs, e.breaks, e.timeline.length, countSet(e.survivors ?? {})])
    return {docs: docs.map(([name, body]) => [name, hash(canonical(body))]), days}
  }
  text() { return this.docs().map(doc => doc.text).join('\n') }
  addressed() {
    const words = new Map<string, number>(), claims = new Map<string, number>()
    for (const doc of this.docs()) for (const match of doc.text.matchAll(/w\d+/g)) {
      const at = isList(doc.origins) ? doc.origins.findIndex(run => (run as number[])[1] as number > match.index) : -1
      const run = Array.isArray(doc.origins) ? doc.origins[at] : undefined, pair = doc.ids?.[at]
      if (!run?.[3] || !pair || run[1] < match.index + match[0].length) continue
      const key = pair[0] + ':' + (pair[1] + match.index - run[0])
      claims.set(key, (claims.get(key) ?? 0) + 1)
      words.set(match[0], (words.get(match[0]) ?? 0) + 1)
    }
    return {words, claims}
  }
}
