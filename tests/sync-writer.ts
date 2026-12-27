// Someone writing on a device: loads, edits with the app's own code, and saves.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { blankEntry, dailyCount, recordEdit, recordManuscriptEdit, restoreChapters, trackProjects } from '../src/journal.ts'
import type { Entry, Project } from '../src/types.ts'
import { older, world, type SyncDevice } from './sync-devices.ts'
import { readAll } from './sync-page.ts'

export const bookID = '64f81d73-dff9-4442-8ab3-60913d25cb5d'
export const uuid = (n: number) => `4a7b315f-70de-4b87-912d-${String(n).padStart(12, '0')}`


export class Writer {
  device: SyncDevice
  constructor(device: SyncDevice) { this.device = device }
  async load(day: string) {
    const { entries, projects } = await readAll(this.device.send), days = new Map(entries.map(e => [e.date, e]))
    const entry = days.get(day) ?? blankEntry(day)
    days.set(day, entry)
    trackProjects(entry, projects, days)
    return { entry, projects, days }
  }
  async page(day: string, change: (text: string) => string, type = 'insertText') {
    const { entry } = await this.load(day), before = entry.text, text = change(before)
    this.type(entry, text, type, (now, start, end, insert) => recordEdit(entry, text, now, 0, type, insert, { start, end }))
    const reply = await this.device.send('PUT', '/api/entries/' + day, entry)
    assert.equal(reply.status, 200, JSON.stringify(reply.body))
  }
  type(doc: { text: string }, text: string, _: string, run: (now: number, start: number, end: number, insert: string) => void) {
    const before = doc.text
    if (before === text) return
    let start = 0, end = before.length, last = text.length
    while (start < end && start < last && before[start] === text[start]) start++
    while (end > start && last > start && before[end - 1] === text[last - 1]) { end--; last-- }
    this.device.move(this.device.now + 20_000)
    run(this.device.now, start, end, text.slice(start, last))
  }
  async book(day: string, change: (project: Project, entry: Entry) => void, id = bookID) {
    const { entry, projects } = await this.load(day)
    let project = projects.find(p => p.id === id)
    if (!project) {
      project = { id, title: 'Rain', kind: 'book', archived: false, revision: 0, updatedAt: 0, chapters: [{ id: uuid(1), title: '', text: '' }] }
      trackProjects(entry, [project])
    }
    const before = new Map(project.chapters.map(c => [c.id, c.text]))
    change(project, entry)
    const editedChapters = project.chapters.filter(c => before.get(c.id) !== c.text).map(c => c.id)
    const reply = await this.device.send('PUT', '/api/projects/' + id, { ...project, activity: entry, ...(editedChapters.length && { editedChapters }) })
    assert.equal(reply.status, 200, JSON.stringify(reply.body))
  }
  /** The icon or the scene break, saved as the page does it: with no writing. */
  async look(look: Pick<Project, 'icon' | 'sceneBreak'>, id = bookID) {
    const project = (await readAll(this.device.send)).projects.find(p => p.id === id) ?? raise(id)
    const reply = await this.device.send('PUT', '/api/projects/' + id, { ...project, ...look })
    assert.equal(reply.status, 200, JSON.stringify(reply.body))
  }
  /** The manuscripts as the Library lists them, the last one written in first. */
  async library() {
    const { projects } = await readAll(this.device.send)
    return projects.sort((a, b) => b.updatedAt - a.updatedAt).map(p => ({ id: p.id, icon: p.icon, updatedAt: p.updatedAt,
      writing: JSON.stringify([p.title, p.kind, p.archived, p.target, p.cast, p.chapters.map(c => [c.id, c.title, c.text])]) }))
  }
  async chapter(day: string, id: string, change: (text: string) => string, type = 'insertText') {
    await this.book(day, (project, entry) => {
      const chapter = project.chapters.find(c => c.id === id) ?? raise(id), text = change(chapter.text)
      this.type(chapter, text, type, (now, start, end, insert) => recordManuscriptEdit(entry, project, chapter, text, now, type, insert, 0, { start, end }))
    })
  }
  async addChapters(day: string, texts: string[]) {
    await this.book(day, (project, entry) => {
      if (texts.length > project.chapters.length)
        restoreChapters(entry, project, texts.map((_, i) => project.chapters[i] ?? { id: uuid(i + 1), title: '', text: '' }), this.device.now)
    })
    for (const [i, text] of texts.entries()) await this.chapter(day, uuid(i + 1), () => text)
  }
  async text(day: string) { return (await readAll(this.device.send)).entries.find(e => e.date === day)?.text }
  async chapters(id = bookID) { return (await readAll(this.device.send)).projects.find(p => p.id === id)?.chapters ?? [] }
  async count(day: string) { return dailyCount((await readAll(this.device.send)).entries.find(e => e.date === day)) }
  async notes() { return ((await this.device.send('GET', '/api/sync/notes')).body.notes as { note: { kind: string, of: string } }[]).map(row => row.note.kind).sort() }
  async sync(state = 'idle') {
    const status = await this.device.run()
    assert.equal(status?.state, state, `${this.device.name}: ${JSON.stringify(status)} ${JSON.stringify((await this.device.send('GET', '/api/sync/status')).body)}`)
  }
  /** Writes a file for another device. */
  async handoff(name: string) {
    const file = join(this.device.folder, name)
    assert.deepEqual(await this.device.ask('handoff', { writer: this.device.writer, file }), [])
    return file
  }
  /** Opens one, and answers how much of it still waits. */
  async take(file: string) { return await this.device.ask('take', { writer: this.device.writer, file }) }
  async everything() {
    const { entries, projects } = await readAll(this.device.send)
    return {
      entries: entries.map(({ revision: _, updatedAt: __, ...e }) => ({ ...e, count: dailyCount(e) })).sort((a, b) => a.date < b.date ? -1 : 1),
      projects: projects.map(({ revision: _, updatedAt: __, ...p }) => p).sort((a, b) => a.id < b.id ? -1 : 1),
    }
  }
}
export function raise(what: string): never { throw Error('no ' + what) }

export async function pair(t: TestContext, prepare: (mac: Writer) => Promise<void>, now = '2027-01-10T10:00:00Z') {
  const place = world(t), mac = new Writer(place.device('mac', 'mac', now)), phone = new Writer(place.device('phone', 'iphone', now))
  await prepare(mac)
  await mac.device.turnOn()
  await mac.sync()
  await phone.device.turnOn()
  await phone.sync()
  return { place, mac, phone }
}
/** Both until nothing moves. Then both have the same writing and the same counts. */
export async function settle(...writers: Writer[]) {
  await quiet(...writers)
  await same(...writers)
}
export async function quiet(...writers: Writer[]) {
  for (let round = 0; ; round++) {
    assert.ok(round < 8, 'still sending')
    const before = writers.map(w => readFileSync(join(w.device.folder, 'cloud', 'cloud.json'), 'utf8'))[0]
    for (const writer of writers) await writer.sync()
    if (readFileSync(join(writers[0]?.device.folder ?? '', 'cloud', 'cloud.json'), 'utf8') === before) break
  }
}
export async function same(...writers: Writer[]) {
  const [first, ...others] = await Promise.all(writers.map(w => w.everything()))
  assert.ok(first)
  // A page that was only opened stays on its own device. With two clocks that
  // disagree, minutes of an open day are put in order at the next merge.
  const closed = (date: string) => [first, ...others].every(w => w.entries.find(e => e.date === date)?.survivors)
  // While a day is open here, its words are counted in the text. Where it was
  // closed before a deletion arrived, those words still count, and so they do
  // here once it is closed.
  const half = (date: string) => !closed(date) && [first, ...others].some(w => w.entries.find(e => e.date === date)?.survivors)
  // The count of an open day is never sent. An earlier version counts the address
  // or the note in a line that only it reads as code, until the day closes.
  const differs = (date: string) => half(date) || !!older && !closed(date)
  const pages = (entries: typeof first.entries) => entries.filter(e => e.text || e.title || e.count || e.activeMs).map(e => [e.date, e.text, e.title, differs(e.date) ? 0 : e.count, e.activeMs, e.breaks, closed(e.date) ? e.timeline : older ? 0 : e.timeline.at(-1)?.[1]])
  for (const other of others) {
    assert.deepEqual(other.projects.map(p => [p.title, p.chapters.map(c => [c.id, c.title, c.text])]), first.projects.map(p => [p.title, p.chapters.map(c => [c.id, c.title, c.text])]))
    assert.deepEqual(other.projects.map(p => [p.icon, p.sceneBreak]), first.projects.map(p => [p.icon, p.sceneBreak]))
    try { assert.deepEqual(pages(other.entries), pages(first.entries)) } catch (error) {
      // When each began the day and what the word curve says, which the long texts would hide.
      const curves = [first, other].map(w => w.entries.map(e => [e.date, e.startedAt, e.count, e.timeline.at(-1)]))
      throw Error(`${JSON.stringify(curves)}\n${String(error)}`)
    }
  }
}
