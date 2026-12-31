// What the open page does with writing from other devices, with a store in
// memory that this file controls. sync-dom.test.ts runs it, because Node needs a
// flag for pages in windows of their own.
import assert from 'node:assert/strict'
import { argv, exit } from 'node:process'
import { blankEntry, dailyCount, recordEdit, recordManuscriptEdit, restoreChapters, trackProjects } from '../src/journal.ts'
import { bookBody, chapterBody, dayBody, nameOf, type DeviceKind, type Envelope, type Pair, type SyncBody } from '../src/records.ts'
import { hash } from '../src/hash.ts'
import type { FailedWork, MergedWork, Work, WorkItem } from '../src/sync-work.ts'
import type { Entry, Project, ProjectUpdate } from '../src/types.ts'
import { LivePage, turn, type Answer, type Patch, type Request } from './live-page.ts'

const today = '2027-01-08', yesterday = '2027-01-07', book = '64f81d73-dff9-4442-8ab3-60913d25cb5d', second = 1000, minute = 60 * second
const id = (n: number) => `4a7b315f-70de-4b87-912d-${String(n).padStart(12, '0')}`
const copy = <T>(value: T) => structuredClone(value)

// The protection that is missing in this run.
let missing: Patch | undefined

export class Desk {
  time = Date.UTC(2027, 0, 8, 9)
  days = new Map<string, Entry>()
  books = new Map<string, Project>()
  goal = 750
  waiting: WorkItem[] = []
  pairs: Record<string, Pair[]> = {}
  // What the store holds back, because the page couldn't merge it.
  aside: string[] = []
  requests: Request[] = []
  // Changes one answer of the store, or fails it. Runs once.
  apply: ((body: MergedWork) => Promise<Answer | undefined> | Answer | undefined) | undefined
  closing: (() => object) | undefined
  // What sync says, and what the writer told it.
  status: Record<string, unknown> = { enabled: false, state: 'off' }
  notes: { at: number, note: Record<string, unknown> }[] = []
  copies: { id: string, name: string, title: string, at: number, reason: string, body: object }[] = []
  versions: Record<string, object> = {}
  // Holds back the next answer about what is waiting.
  work: Promise<void> | (() => Promise<void>) | undefined
  // Holds back a file of the page.
  load: ((name: string) => Promise<void> | undefined) | undefined
  answers: Record<string, string>[] = []
  orders: string[] = []
  // What the app says before sync is offered, and how often it was asked.
  signedIn: boolean | (() => Promise<boolean>) = false
  offers = 0
  // The app around the page. Returns the next status, or what went wrong.
  app: (order: string) => Promise<Record<string, unknown>> | Record<string, unknown> = () => ({})
  tell = async (message: Record<string, unknown>) => {
    const order = [message.do, message.choice].filter(Boolean).join(' ')
    if (order === 'status') return this.status.enabled ? { ...this.status, notes: this.notes.length } : { enabled: false, state: 'off' }
    if (order === 'offer') {
      this.offers++
      return { enabled: this.status.enabled, state: this.status.state, available: typeof this.signedIn === 'function' ? await this.signedIn() : this.signedIn }
    }
    this.orders.push(order)
    const { failed, ...status } = await this.app(order)
    this.status = { ...this.status, ...status }
    return { ...this.status, failed }
  }
  readonly kind: DeviceKind
  readonly page: LivePage
  constructor(kind: DeviceKind = 'mac', sync = true) {
    this.kind = kind
    this.page = new LivePage({ kind, now: () => this.time, ask: this.ask, sync, app: this.tell, load: name => this.load?.(name), ...(missing && { patch: missing }) })
  }
  ask = async (request: Request): Promise<Answer> => {
    const { method, path } = request, name = path.replace('/api/', '')
    this.requests.push(copy(request))
    await Promise.resolve()
    if (name === 'sync/status') return { status: 200, body: copy(this.status.enabled ? { ...this.status, notes: this.notes.length } : { enabled: false, state: 'off' }) }
    if (name === 'sync/notes') return { status: 200, body: { notes: copy(this.notes) } }
    if (name.startsWith('sync/notes/')) {
      this.notes = this.notes.filter(({ note }) => 'sync/notes/' + String(note.id) !== name)
      return { status: 200, body: {} }
    }
    if (name === 'sync/copies') return { status: 200, body: { copies: this.copies.map(({ body, ...rest }) => { const { book, text } = body as { book?: string, text?: string }; return { ...rest, book, start: text?.slice(0, 200) } }) } }
    if (name.startsWith('sync/copies/')) {
      const found = this.copies.find(c => 'sync/copies/' + c.id === name)
      return { status: found ? 200 : 404, body: copy(found ?? { error: 'missing' }) }
    }
    if (name.startsWith('sync/versions/')) return { status: 200, body: copy(this.versions[name.slice(14)] ?? {}) }
    if (name === 'backup') return { status: 200, body: copy({ version: 2, entries: [...this.days.values()], projects: [...this.books.values()], dayDrafts: [], revisions: [], projectRevisions: [] }) }
    if (name === 'sync/work') {
      const { work } = this
      this.work = undefined
      await (typeof work === 'function' ? work() : work)
      const items = this.waiting.map(item => ({ ...item, local: this.here(item.name) }))
      const reply: Work = { id: 'work', today, items: copy(items), more: false, pairs: copy(this.pairs), gone: [] }
      return { status: 200, body: reply }
    }
    if (name === 'sync/apply') {
      const body = copy(request.body) as MergedWork, change = this.apply
      if ('answers' in body && !('id' in body)) { this.answers.push((body as { answers: Record<string, string> }).answers); return { status: 200, body: {} } }
      this.apply = undefined
      const answer = await change?.(body)
      if (answer) return answer
      if (!('failed' in body)) return this.store(body)
      const { failed } = body as unknown as FailedWork
      this.aside.push(...failed)
      this.waiting = this.waiting.filter(item => !failed.includes(item.name))
      return { status: 422, body: { error: 'refused', reason: 'failed' } }
    }
    if (/^entries\/[\d-]+\/close$/.test(name)) return { status: 200, body: { survivors: {}, ...this.closing?.() } }
    if (method === 'PUT' && name.startsWith('projects/')) {
      const { activity, saveId: _, editedChapter: __, editedChapters: ___, projectSize: ____, keepPrevious: _____, joinedChapter: ______, ...sent } = copy(request.body) as ProjectUpdate & { saveId?: string, keepPrevious?: boolean }
      if (sent.revision !== (this.books.get(sent.id)?.revision ?? 0)) return { status: 409, body: { error: 'stale' } }
      for (const c of sent.chapters as { id: string, pairs?: Pair[] }[]) if (c.pairs) { this.pairs['chapter.' + c.id] = c.pairs; delete c.pairs }
      this.books.set(sent.id, { ...sent, revision: sent.revision + 1 })
      if (activity) this.days.set(activity.date, { ...activity, revision: (activity.revision ?? 0) + 1 })
      return { status: 200, body: copy({ ...this.books.get(sent.id), ...(activity && { activity: this.days.get(activity.date) }) }) }
    }
    if (method === 'PUT' && name.startsWith('entries/')) {
      const { saveId: _, pairs, keepPrevious: __, ...sent } = copy(request.body) as Entry & { saveId?: string, pairs?: Pair[], keepPrevious?: boolean }
      if (sent.revision !== (this.days.get(sent.date)?.revision ?? 0)) return { status: 409, body: { error: 'stale' } }
      if (pairs) this.pairs['day.' + sent.date] = pairs
      this.days.set(sent.date, { ...sent, revision: (sent.revision ?? 0) + 1 })
      return { status: 200, body: copy(this.days.get(sent.date)) }
    }
    if (method === 'PUT') return { status: 200, body: copy(request.body) }
    return { status: 200, body: copy({ entries: [...this.days.values()], projects: [...this.books.values()], dayDrafts: [], chapters: [], goal: this.goal, earned: {} }) }
  }
  private here(name: string): SyncBody | undefined {
    const [kind, key = ''] = name.split('.'), entry = this.days.get(key), project = this.books.get(book)
    if (kind === 'day') return entry && dayBody(entry, this.pairs[name])
    if (kind === 'book') return project && bookBody(project)
    const chapter = project?.chapters.find(c => c.id === key)
    return chapter && chapterBody(book, chapter, this.pairs[name])
  }
  store(body: MergedWork): Answer {
    if (body.entries.some(e => e.revision !== (this.days.get(e.date)?.revision ?? 0)) || body.projects.some(p => p.revision !== (this.books.get(p.id)?.revision ?? 0)))
      return { status: 409, body: { error: 'stale' } }
    const entries = body.entries.map(e => ({ ...e, revision: (e.revision ?? 0) + 1 })), projects = body.projects.map(p => ({ ...p, revision: p.revision + 1 }))
    for (const e of entries) this.days.set(e.date, e)
    for (const p of projects) this.books.set(p.id, p)
    this.waiting = this.waiting.filter(item => !body.names.includes(item.name))
    for (const [name, list] of Object.entries(body.pairs)) this.pairs[name] = list
    return { status: 200, body: copy({ names: body.names, entries, projects }) }
  }

  // ---- Writing that is there already, and writing from elsewhere
  write(day: string, text: string) {
    const entry = this.days.get(day) ?? blankEntry(day)
    recordEdit(entry, text, this.time - minute, 0, 'insertText', text, { start: 0, end: 0 })
    this.days.set(day, { ...entry, revision: 1 })
  }
  writeBook(...texts: string[]) {
    const entry = this.days.get(today) ?? blankEntry(today), project: Project = { id: book, title: 'Rain', kind: 'book', archived: false, revision: 1, updatedAt: 1, chapters: [] }
    trackProjects(entry, [project])
    restoreChapters(entry, project, texts.map((_, i) => ({ id: id(i + 1), title: '', text: '' })), this.time - minute)
    for (const [i, text] of texts.entries()) {
      const chapter = project.chapters[i]
      if (chapter) recordManuscriptEdit(entry, project, chapter, text, this.time - minute, 'insertText', text, 0, { start: 0, end: 0 })
    }
    this.days.set(today, { ...entry, revision: 1 })
    this.books.set(book, project)
  }
  private arrive(name: string, body: SyncBody, base: SyncBody | undefined, from: DeviceKind) {
    const cloud: Envelope = { format: 1, library: 'l', line: 'x', n: 2, trail: [], batch: 'b', writer: 'w', from, at: this.time, body }
    this.waiting.push(copy({ name, cloud, ...(base && { base }), ancestry: base ? 'base' : 'none' }))
  }
  dayFrom(from: DeviceKind, day: string, change: (text: string) => string) {
    const here = this.days.get(day), entry = copy(here) ?? blankEntry(day), text = change(entry.text), base = here && dayBody(here)
    let start = 0, end = entry.text.length, last = text.length
    while (start < end && start < last && entry.text[start] === text[start]) start++
    while (end > start && last > start && entry.text[end - 1] === text[last - 1]) { end--; last-- }
    recordEdit(entry, text, this.time, 0, 'insertText', text.slice(start, last), { start, end })
    this.arrive(nameOf.day(entry), dayBody(entry), base, from)
  }
  bookFrom(from: DeviceKind, change: (project: Project, entry: Entry) => void) {
    const here = this.books.get(book)
    assert.ok(here)
    const project = copy(here), entry = copy(this.days.get(today)) ?? blankEntry(today)
    trackProjects(entry, [project])
    change(project, entry)
    const now = JSON.stringify(bookBody(project))
    if (now !== JSON.stringify(bookBody(here))) this.arrive('book.' + book, bookBody(project), bookBody(here), from)
    for (const c of here.chapters) {
      const next = project.chapters.find(n => n.id === c.id), before = chapterBody(book, c)
      const body = next ? chapterBody(book, next) : { ...before, gone: true }
      if (JSON.stringify(body) !== JSON.stringify(before)) this.arrive('chapter.' + c.id, body, before, from)
    }
    for (const c of project.chapters) if (!here.chapters.some(o => o.id === c.id)) this.arrive('chapter.' + c.id, chapterBody(book, c), undefined, from)
  }
  chapterFrom(from: DeviceKind, n: number, change: (text: string) => string) {
    this.bookFrom(from, (project, entry) => {
      const chapter = project.chapters.find(c => c.id === id(n))
      assert.ok(chapter)
      const text = change(chapter.text)
      recordManuscriptEdit(entry, project, chapter, text, this.time, 'insertText', text, 0, { start: 0, end: chapter.text.length })
    })
  }

  // ---- The person here
  async open(chapter?: number) {
    await this.page.open()
    if (chapter) await this.page.act('open', { id: book, chapter: id(chapter) })
    else await this.page.act('', { go: 'today' })
    await this.wait(5 * minute)
    return this
  }
  get editor() {
    assert.ok(this.page.editor)
    return this.page.editor
  }
  async wait(ms: number) {
    for (const end = this.time + ms; this.time < end;) {
      this.time = Math.min(end, Math.max(this.time + 1, this.page.next))
      await this.page.due()
    }
  }
  async merge() {
    const answer = this.page.app<Promise<string>>('merge')
    assert.ok(answer)
    return this.page.until(answer, to => { this.time = Math.max(this.time, to) })
  }
  async type(text: string, at?: number) {
    if (at !== undefined) this.page.at(at)
    this.page.type(text)
    await this.wait(400)
  }
  /** Everything reached the store, and the page shows the same. */
  async saved() {
    await this.wait(10 * second)
    const store = this.page.part<typeof import('../src/store.ts')>('store')
    assert.ok(!store.dirty() && !store.problem(), store.problem()?.message)
    for (const [day, e] of this.days) {
      assert.equal(store.entries.get(day)?.text, e.text)
      assert.equal(dailyCount(store.entries.get(day)), dailyCount(e))
    }
    for (const [key, p] of this.books) assert.deepEqual(copyOf(store.projects.get(key)?.chapters.map(c => [c.id, c.text])), p.chapters.map(c => [c.id, c.text]))
  }
  chapters() { return this.books.get(book)?.chapters.map(c => c.text) }
}
// Every page has its own Array.
const copyOf = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

export const checks: Record<string, () => Promise<void>> = {
  async 'nothing changes in a sentence someone is writing'() {
    const desk = new Desk()
    desk.write(today, 'Rain all morning.\nThe bus was late.')
    await desk.open()
    await desk.type(' Nobody minded.', desk.editor.value.length)
    const text = desk.editor.value
    desk.dayFrom('iphone', today, before => 'Up at six.\n' + before)
    // Between two keys, and in the pause after them.
    assert.equal(await desk.merge(), 'busy')
    await desk.wait(20 * second)
    assert.equal(await desk.merge(), 'busy')
    assert.deepEqual([desk.editor.value, desk.editor.selectionStart], [text, text.length])
    await desk.type(' It rained.')
    await desk.wait(50 * second)
    assert.equal(desk.editor.value, text + ' It rained.')
    // A minute after the last key nobody is in the middle of anything.
    await desk.wait(12 * second)
    assert.equal(desk.editor.value, 'Up at six.\n' + text + ' It rained.')
    assert.equal(desk.editor.selectionStart, desk.editor.value.length)
    assert.ok(desk.page.document.activeElement === desk.editor)
    assert.equal(desk.page.toast, 'This page has new writing from your iPhone.')
    // Undo would bring back a page from before.
    desk.page.input('historyUndo')
    assert.ok(desk.editor.value.startsWith('Up at six.\n'))
    await desk.saved()
  },
  async 'another chapter changes while this one is written'() {
    const desk = new Desk()
    desk.writeBook('The night train.', 'Morning in Sofia.', 'Nobody came.')
    await desk.open(2)
    await desk.type(' Snow.', desk.editor.value.length)
    const { editor } = desk, text = editor.value
    desk.chapterFrom('ipad', 1, () => 'The night train was late.\nMara slept.')
    assert.equal(await desk.merge(), 'busy')
    await desk.wait(4 * second)
    assert.ok(desk.page.editor === editor)
    assert.ok(desk.page.document.activeElement === editor)
    assert.deepEqual([editor.value, editor.selectionStart], [text, text.length])
    // Not a word about it: nothing on his page has changed.
    assert.equal(desk.page.toast, '')
    assert.match(desk.page.document.querySelector('main')?.textContent ?? '', /Mara slept\./)
    // What he typed himself can still be taken back.
    editor.focus()
    desk.page.input('historyUndo')
    assert.notEqual(desk.editor.value, text)
    await desk.saved()
    assert.equal(desk.chapters()?.[0], 'The night train was late.\nMara slept.')
  },
  async 'chapters change places around the one being written'() {
    const desk = new Desk()
    desk.writeBook('One.', 'Two.', 'Three.')
    await desk.open(2)
    await desk.type(' Here.', 4)
    const { editor } = desk
    let gone = false
    editor.addEventListener('blur', () => { gone = true })
    desk.bookFrom('iphone', project => { project.chapters.reverse() })
    await desk.merge()
    await desk.wait(5 * second)
    assert.deepEqual(desk.chapters(), ['Three.', 'Two. Here.', 'One.'])
    assert.ok(desk.page.document.activeElement === editor)
    assert.ok(!gone, 'the caret left the editor')
    assert.deepEqual([...desk.page.document.querySelectorAll('main section')].map(s => /(One|Two|Three)\./.exec(s.textContent)?.[1]), ['Three', 'Two', 'One'])
  },
  async 'the keyboard is up on an iPhone'() {
    const desk = new Desk('iphone')
    desk.write(today, 'Rain.')
    await desk.open()
    desk.editor.focus()
    desk.page.native({ kind: 'keyboard', visible: 'yes' })
    desk.dayFrom('mac', today, text => text + '\nSun.')
    assert.equal(await desk.merge(), 'busy')
    await desk.wait(10 * minute)
    assert.equal(desk.editor.value, 'Rain.')
    desk.page.native({ kind: 'keyboard', visible: 'no' })
    desk.editor.blur()
    await desk.wait(5 * second)
    assert.equal(desk.editor.value, 'Rain.\nSun.')
  },
  async 'coming back to the app is a moment for it'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    await desk.open()
    await desk.type(' Fog.', 5)
    desk.dayFrom('iphone', today, text => 'Up at six.\n' + text)
    await desk.wait(10 * second)
    assert.equal(await desk.merge(), 'busy')
    desk.page.leave()
    desk.page.return()
    await desk.wait(5 * second)
    assert.equal(desk.editor.value, 'Up at six.\nRain. Fog.')
  },
  async 'a dialog, a sprint, a selection and an unfinished word come first'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.write(yesterday, 'Fog.')
    await desk.open()
    desk.dayFrom('iphone', yesterday, text => text + '\nSun.')
    const { page } = desk, still = async (what: string) => {
      await desk.wait(5 * second)
      assert.equal(await desk.merge(), 'busy', what)
      assert.equal(desk.waiting.length, 1, what)
    }
    await page.act('name-day')
    assert.ok(page.dialog)
    await still('dialog')
    await page.click('#modal [data-action="close"]')
    desk.editor.dispatchEvent(new page.window.CompositionEvent('compositionstart', { bubbles: true }))
    if (desk.editor.composition) {
      await still('composition')
      desk.editor.dispatchEvent(new page.window.CompositionEvent('compositionend', { bubbles: true, data: '' }))
      await desk.wait(100)
    }
    desk.editor.dispatchEvent(new page.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 0, buttons: 1 }))
    await still('drag')
    desk.editor.dispatchEvent(new page.window.PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', button: 0 }))
    await desk.wait(5 * second)
    assert.equal(desk.waiting.length, 0)
    assert.equal(desk.days.get(yesterday)?.text, 'Fog.\nSun.')
  },
  async 'words typed while the merge is being stored stay'() {
    const desk = new Desk()
    desk.write(today, 'Rain.\nThe bus was late.')
    await desk.open()
    desk.page.at(5)
    await desk.wait(2 * minute)
    desk.dayFrom('iphone', today, text => 'Up at six.\n' + text + '\nHome by ten.')
    desk.apply = () => { desk.page.type(' And wind.'); return undefined }
    assert.equal(await desk.merge(), 'applied')
    const text = 'Up at six.\nRain. And wind.\nThe bus was late.\nHome by ten.'
    assert.equal(desk.editor.value, text)
    assert.equal(desk.editor.selectionStart, text.indexOf(' And wind.') + 10)
    // And on, before anything was saved.
    desk.page.type(' And hail.')
    await desk.saved()
    assert.equal(desk.days.get(today)?.text, text.replace('wind.', 'wind. And hail.'))
    assert.equal(dailyCount(desk.days.get(today)), 15)
  },
  async 'the same paragraph is changed there while it is typed in here'() {
    const desk = new Desk()
    desk.write(today, 'The train to Sofia was very late.\nNobody minded.')
    await desk.open()
    desk.page.at('The train to Sofia was very late.'.length)
    await desk.wait(2 * minute)
    desk.dayFrom('iphone', today, text => text.replace('train', 'night train'))
    desk.apply = () => { desk.page.type(' It rained.'); return undefined }
    await desk.merge()
    await desk.saved()
    assert.equal(desk.days.get(today)?.text, 'The night train to Sofia was very late. It rained.\nNobody minded.')
    assert.equal(desk.editor.selectionStart, 'The night train to Sofia was very late. It rained.'.length)
  },
  async 'the answer gets lost, with and without typing'() {
    for (const typed of ['', ' Fog.']) {
      const desk = new Desk()
      desk.write(today, 'Rain.')
      await desk.open()
      desk.page.at(5)
      await desk.wait(2 * minute)
      desk.dayFrom('iphone', today, text => 'Up at six.\n' + text)
      desk.apply = body => {
        if (typed) desk.page.type(typed)
        desk.store(body)
        throw TypeError('Failed to fetch')
      }
      await desk.merge()
      assert.equal(desk.editor.value, 'Up at six.\nRain.' + typed)
      await desk.saved()
      assert.equal(desk.days.get(today)?.text, 'Up at six.\nRain.' + typed)
      assert.equal(desk.waiting.length, 0)
    }
  },
  async 'counts and the goal that changed with a lost answer are read again'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.write(yesterday, 'Fog all day.')
    await desk.open()
    desk.dayFrom('iphone', today, text => 'Up at six.\n' + text)
    desk.apply = body => {
      desk.store(body)
      const day = desk.days.get(yesterday)
      // Without a new revision, like every count.
      if (day) desk.days.set(yesterday, { ...day, activeMs: 90_000 })
      desk.goal = 300
      throw TypeError('Failed to fetch')
    }
    await desk.merge()
    const store = desk.page.part<typeof import('../src/store.ts')>('store')
    assert.equal(store.entries.get(yesterday)?.activeMs, 90_000)
    assert.equal(store.goal, 300)
  },
  async 'he goes on to another page while a merge is stored'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    await desk.open()
    await desk.page.act('', { go: 'library' })
    await desk.wait(2 * minute)
    desk.dayFrom('iphone', today, text => text + '\nSun.')
    desk.apply = async () => {
      void desk.page.act('', { go: 'today' })
      for (let i = 0; i < 20; i++) await turn()
      return undefined
    }
    assert.equal(await desk.merge(), 'applied')
    await desk.type(' Fog.', desk.editor.value.length)
    await desk.saved()
    assert.equal(desk.days.get(today)?.text, 'Rain.\nSun. Fog.')
  },
  async 'a word the keyboard is composing while the merge is stored'() {
    const desk = new Desk('iphone')
    desk.write(today, 'Rain.')
    await desk.open()
    desk.page.at(5)
    await desk.wait(2 * minute)
    desk.dayFrom('mac', today, text => 'Up at six.\n' + text)
    const { editor, page } = desk
    let composing = false
    desk.apply = () => {
      editor.dispatchEvent(new page.window.CompositionEvent('compositionstart', { bubbles: true }))
      composing = !!editor.composition
      // The browser writes into the line by itself.
      const selection = page.document.getSelection(), node = selection?.focusNode as Text
      node.appendData('夜')
      selection?.collapse(node, node.length)
      editor.dispatchEvent(new page.window.InputEvent('input', { inputType: 'insertCompositionText', data: '夜', bubbles: true, isComposing: true }))
      setTimeout(() => editor.dispatchEvent(new page.window.CompositionEvent('compositionend', { bubbles: true, data: '夜' })), 50)
      return undefined
    }
    await desk.merge()
    assert.ok(composing)
    await desk.saved()
    assert.equal(desk.days.get(today)?.text, 'Up at six.\nRain.夜')
  },
  async 'a merge that came too late is made again from the newer text'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    await desk.open()
    desk.dayFrom('iphone', today, text => 'Up at six.\n' + text)
    desk.apply = () => ({ status: 409, body: { error: 'stale' } })
    assert.equal(await desk.merge(), 'busy')
    assert.equal(desk.editor.value, 'Rain.')
    assert.equal(desk.page.toast, '')
    await desk.wait(5 * second)
    assert.equal(desk.editor.value, 'Up at six.\nRain.')
  },
  async 'a merge the store refuses changes nothing'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    await desk.open()
    desk.dayFrom('iphone', today, text => 'Up at six.\n' + text)
    desk.apply = () => ({ status: 422, body: { reason: 'lines' } })
    assert.equal(await desk.merge(), 'lines')
    assert.equal(desk.editor.value, 'Rain.')
    await desk.type(' Fog.', 5)
    await desk.saved()
    assert.equal(desk.days.get(today)?.text, 'Rain. Fog.')
  },
  async 'a chapter deleted elsewhere'() {
    for (const typed of ['', ' Still here.']) {
      const desk = new Desk()
      desk.writeBook('One.', 'Two.', 'Three.')
      await desk.open(2)
      desk.page.at(4)
      await desk.wait(2 * minute)
      desk.bookFrom('ipad', (project, entry) => { restoreChapters(entry, project, project.chapters.filter(c => c.id !== id(2)), desk.time) })
      desk.apply = () => { if (typed) desk.page.type(typed); return undefined }
      await desk.merge()
      await desk.wait(second)
      if (typed) assert.equal(desk.editor.value, 'Two.' + typed)
      else {
        assert.equal(desk.editor.value, 'One.')
        assert.match(desk.page.document.querySelector('#sync-line')?.textContent ?? '', /^“Chapter 2” was deleted on your iPad\. You can still read it here for 30 days\./)
      }
      await desk.saved()
      assert.deepEqual(desk.chapters(), typed ? ['One.', 'Two.' + typed, 'Three.'] : ['One.', 'Three.'])
    }
  },
  async 'one of two kept versions is deleted'() {
    const desk = new Desk(), first = 'The night train was late.', other = 'The train never came.'
    desk.write(today, first)
    // The second one counts its own words only once the first is gone.
    const entry = desk.days.get(today)
    assert.ok(entry)
    recordEdit(entry, first + '\n' + other, desk.time - minute, 0, 'insertFromPaste', '\n' + other, { start: first.length, end: first.length })
    entry.ids = Object.fromEntries(Object.entries(entry.ids ?? {}).slice(0, 1))
    desk.pairs['day.' + today] = [{ id: 'p', a: hash(first), b: hash(other), second: { origins: [[0, other.length, 'typed', today]], ids: { 0: [id(8), 0] } } }]
    await desk.open()
    const store = desk.page.part<typeof import('../src/store.ts')>('store')
    assert.equal(store.pairsOf('day.' + today).length, 1)
    desk.page.at(0, first.length + 1)
    desk.page.input('deleteContentBackward')
    await desk.saved()
    assert.equal(desk.days.get(today)?.text, other)
    assert.deepEqual(desk.pairs['day.' + today], [])
    assert.deepEqual(copyOf(desk.days.get(today)?.origins), [[0, other.length, 'typed', today]])
    assert.equal(store.pairsOf('day.' + today).length, 0)
    // Told once is enough.
    await desk.type(' Never.', other.length)
    await desk.saved()
    assert.ok(!('pairs' in (desk.requests.findLast(r => r.path === '/api/entries/' + today)?.body as object)))
  },
  async 'a day is closed with what the store counts'() {
    const desk = new Desk()
    desk.write(today, 'Rain and fog.')
    await desk.open()
    desk.closing = () => {
      const day = desk.days.get(today)
      return day ? { survivors: { [id(9)]: [0, 5, 9, 12] }, entry: { ...day, pageWords: 4, survivors: { [id(9)]: [0, 5, 9, 12] } } } : {}
    }
    await desk.wait(16 * 60 * minute)
    const store = desk.page.part<typeof import('../src/store.ts')>('store')
    assert.equal(dailyCount(store.entries.get(today)), 4)
  },
  async 'one document that can’t be merged doesn’t stop the others'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.write(yesterday, 'Fog.')
    await desk.open()
    desk.dayFrom('iphone', yesterday, text => text + '\nSun.')
    desk.dayFrom('iphone', today, text => text + '\nWind.')
    // Both sides changed it, and it holds something this version never expected.
    const [bad] = desk.waiting
    assert.ok(bad)
    Object.assign(bad.cloud.body, { text: 5 })
    Object.assign(bad, { base: undefined, ancestry: 'none' })
    assert.equal(await desk.merge(), 'failed')
    assert.deepEqual(desk.aside, ['day.' + yesterday])
    // The rest comes by itself.
    await desk.wait(5 * second)
    assert.equal(desk.editor.value, 'Rain.\nWind.')
    assert.equal(desk.days.get(yesterday)?.text, 'Fog.')
    await desk.type(' Snow.', desk.editor.value.length)
    await desk.saved()
  },
  async 'a store that fails is asked less and less often'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.write(yesterday, 'Fog.')
    await desk.open()
    desk.dayFrom('iphone', yesterday, text => text + '\nSun.')
    const fail = () => { desk.apply = fail; return { status: 500, body: { error: 'disk' } } }
    desk.apply = fail
    assert.equal(await desk.merge(), 'busy')
    await desk.wait(30 * minute)
    const tries = desk.requests.filter(r => r.path === '/api/sync/apply').length
    assert.ok(tries > 5 && tries < 20, String(tries))
    assert.deepEqual([desk.aside, desk.days.get(yesterday)?.text], [[], 'Fog.'])
    // Coming back to the app is a reason to try at once.
    desk.apply = undefined
    desk.page.leave()
    desk.page.return()
    await desk.wait(5 * second)
    assert.equal(desk.days.get(yesterday)?.text, 'Fog.\nSun.')
    await desk.saved()
  },
  async 'without sync the page asks for nothing'() {
    const desk = new Desk('mac', false)
    desk.write(today, 'Rain.')
    await desk.open()
    desk.dayFrom('iphone', today, text => 'Up at six.\n' + text)
    desk.page.native({ kind: 'sync', status: '{"ready":1}' })
    await desk.wait(5 * minute)
    assert.equal(desk.page.app('merge'), undefined)
    assert.ok(!desk.requests.some(r => r.path.includes('sync')))
    assert.equal(desk.editor.value, 'Rain.')
  },
  // ---- One check for each protection that could be taken out unnoticed. See `without` below.
  async 'a choice made while a merge is stored isn’t asked again'() {
    for (const lost of [false, true]) {
      const { desk, name } = await twoVersions(), store = desk.page.part<typeof import('../src/store.ts')>('store')
      // The answer to this one speaks of the pair as it was.
      desk.dayFrom('iphone', today, text => text + '\nSun.')
      desk.apply = body => {
        store.choosePairs(name, [])
        store.mark(null, store.entryFor())
        const answer = desk.store(body)
        if (lost) throw TypeError('Failed to fetch')
        return answer
      }
      await desk.merge()
      assert.equal(store.pairsOf(name).length, 0)
      await desk.saved()
      assert.deepEqual(desk.pairs[name], [])
    }
  },
  async 'a dialog waits until the merge that is being stored is on the page'() {
    const desk = new Desk()
    desk.writeBook('One.', 'Two.')
    await desk.open(1)
    await desk.wait(2 * minute)
    desk.bookFrom('iphone', project => { project.chapters.push({ id: id(3), title: 'Three, from the iPhone', text: 'Three.' }) })
    let early = false
    desk.apply = async () => {
      void desk.page.act('chapters')
      for (let i = 0; i < 20; i++) await turn()
      early = !!desk.page.dialog
      return undefined
    }
    assert.equal(await desk.merge(), 'applied')
    await desk.wait(second)
    assert.ok(!early, 'the list opened before the chapters were there')
    assert.match(desk.page.dialog?.textContent ?? '', /Three, from the iPhone/)
  },
  async 'a new chapter waits for the merge that is being stored'() {
    // The merge may begin in the very moment between the command and its change,
    // and the shortcut can come while one is already being stored.
    for (const shortcut of [false, true]) for (let moment = 0; moment < 30; moment++) {
      const desk = new Desk()
      desk.writeBook('One.', 'Two.')
      await desk.open(1)
      await desk.wait(2 * minute)
      desk.chapterFrom('iphone', 2, text => text + ' And more.')
      let answered = () => {}
      desk.work = new Promise<void>(resolve => { answered = resolve })
      const merge = desk.merge()
      await turn()
      answered()
      for (let i = 0; i < moment; i++) await Promise.resolve()
      // VoiceOver presses a button without any pointer the page could notice.
      const button = desk.page.find('main [data-action=append-chapter]')
      assert.ok(button)
      if (shortcut) for (const mod of ['metaKey', 'ctrlKey']) desk.page.key('Enter', { [mod]: true })
      else button.click()
      await merge
      await desk.wait(6 * second)
      assert.ok(!desk.page.dialog, `at ${moment}: ${desk.page.dialog?.textContent.slice(0, 200) ?? ''}`)
      const chapters = desk.chapters() ?? []
      assert.deepEqual([chapters.length, chapters.includes('One.'), chapters.includes('Two. And more.')], [3, true, true], `at ${moment}: ${JSON.stringify(chapters)}`)
    }
  },
  async 'a key after midnight waits for the merge that is being stored'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    await desk.open()
    desk.page.at(5)
    await desk.wait(2 * minute)
    desk.time = new Date(2027, 0, 8, 23, 59, 58).getTime()
    desk.dayFrom('iphone', today, text => 'Up at six.\n' + text)
    desk.apply = () => {
      desk.time += 3 * second
      desk.page.type(' Fog.')
      return undefined
    }
    await desk.merge()
    await desk.wait(20 * second)
    // The word belongs to the page it was typed on.
    assert.equal(desk.days.get(today)?.text, 'Up at six.\nRain. Fog.')
    assert.ok(!desk.days.get('2027-01-09')?.text)
    assert.equal(desk.editor.dataset.date, '2027-01-09')
    await desk.type('Snow.', 0)
    await desk.saved()
    assert.equal(desk.days.get('2027-01-09')?.text, 'Snow.')
  },
  async 'undo doesn’t reach back behind a merge in another chapter'() {
    const desk = new Desk()
    desk.writeBook('One.', 'Two.')
    await desk.open(1)
    await desk.type(' Here.', 4)
    await desk.saved()
    await desk.page.act('open', { id: book, chapter: id(2) })
    await desk.wait(2 * minute)
    // Changed there, and changed back. The letters are the same, their history isn’t.
    desk.chapterFrom('ipad', 1, text => text + ' Then.')
    await desk.merge()
    await desk.wait(5 * second)
    desk.chapterFrom('ipad', 1, text => text.replace(' Then.', ''))
    await desk.merge()
    await desk.wait(5 * second)
    assert.equal(desk.chapters()?.[0], 'One. Here.')
    await desk.page.act('open', { id: book, chapter: id(1) })
    desk.editor.focus()
    desk.page.input('historyUndo')
    assert.equal(desk.editor.value, 'One. Here.')
  },
  async 'something opened while the page saved puts the merge off'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    await desk.open()
    await desk.wait(2 * minute)
    desk.dayFrom('iphone', yesterday, text => text + 'Sun.')
    const asked = () => desk.requests.filter(r => r.path === '/api/sync/work').length, before = asked()
    // The first thing a merge does is to save. In the meantime a dialog opens.
    const merge = desk.page.app<Promise<string>>('merge')
    desk.page.find('#dock [data-action=more]')?.click()
    await desk.wait(second)
    assert.ok(desk.page.dialog)
    assert.equal(await merge, 'busy')
    assert.equal(asked(), before)
  },
  async 'something opened while the page read puts the merge off'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    await desk.open()
    await desk.wait(2 * minute)
    desk.dayFrom('iphone', yesterday, text => text + 'Sun.')
    desk.work = (async () => {
      desk.page.find('#dock [data-action=more]')?.click()
      for (let i = 0; i < 20; i++) await turn()
    })
    assert.equal(await desk.merge(), 'busy')
    assert.ok(desk.page.dialog)
    assert.ok(!desk.requests.some(r => r.path === '/api/sync/apply'))
    await desk.page.click('#modal [data-action=close]')
    await desk.wait(8 * second)
    assert.equal(desk.days.get(yesterday)?.text, 'Sun.')
  },
  async 'an icon and a scene break chosen elsewhere reach the open page'() {
    const desk = new Desk('iphone')
    desk.writeBook('One.', 'Two.')
    await desk.open(2)
    await desk.type(' Here.', 4)
    await desk.saved()
    const { editor } = desk
    desk.bookFrom('mac', project => { Object.assign(project, { icon: 'lighthouse', sceneBreak: '🐑' }); project.chapters.reverse() })
    await desk.merge()
    await desk.wait(5 * second)
    // The chapter stays as it was, with the caret and what can be undone.
    assert.ok(desk.page.editor === editor && desk.page.document.activeElement === editor)
    assert.deepEqual([editor.value, editor.selectionStart], ['Two. Here.', 10])
    desk.page.input('historyUndo')
    assert.equal(editor.value, 'Two.')
    desk.page.input('historyRedo')
    await desk.saved()
    const { icon, sceneBreak } = desk.books.get(book) ?? {}
    assert.deepEqual([icon, sceneBreak, desk.chapters()], ['lighthouse', '🐑', ['Two. Here.', 'One.']])
    // And so does the Library, while it is open.
    await desk.page.act('', { go: 'library' })
    const drawing = () => desk.page.find('.book-icon use')?.getAttribute('href')
    assert.equal(drawing(), '/manuscript-icons.svg#lighthouse')
    await desk.wait(5 * second)
    desk.bookFrom('mac', project => { project.icon = 'ghost' })
    assert.equal(await desk.merge(), 'applied')
    assert.equal(drawing(), '/icons.svg#ghost')
  },
  async 'choosing an icon keeps what arrives meanwhile'() {
    const desk = new Desk('iphone')
    desk.writeBook('One.', 'Two.')
    await desk.open()
    // The Library asks for the icon window before anyone clicks. The file takes
    // long this time, and a merge comes first.
    let go = () => {}, asked = 0
    const held = new Promise<void>(resolve => { go = resolve })
    desk.load = name => name.includes('icon-picker') ? (asked++, held) : undefined
    await desk.page.act('', { go: 'library' })
    await desk.wait(5 * second)
    assert.equal(asked, 1)
    await desk.page.click('.book-icon')
    await desk.wait(5 * second)
    desk.bookFrom('mac', project => { project.title = 'Rain in May'; project.sceneBreak = '⁂' })
    desk.chapterFrom('mac', 1, text => text + ' Then.')
    assert.equal(await desk.merge(), 'applied')
    go()
    await desk.wait(100)
    assert.ok(desk.page.find('#icon-list'))
    // From here on the window comes first.
    desk.chapterFrom('mac', 2, text => text + ' Snow.')
    await desk.wait(5 * second)
    assert.equal(await desk.merge(), 'busy')
    await desk.page.click('#icon-list [data-icon=lighthouse]')
    await desk.wait(second)
    assert.ok(!desk.page.dialog, desk.page.dialog?.textContent.slice(0, 300))
    await desk.wait(10 * second)
    const { icon, title, sceneBreak } = desk.books.get(book) ?? {}
    assert.deepEqual([icon, title, sceneBreak, desk.chapters()], ['lighthouse', 'Rain in May', '⁂', ['One. Then.', 'Two. Snow.']])
    assert.equal(desk.page.find('.book-icon use')?.getAttribute('href'), '/manuscript-icons.svg#lighthouse')
    await desk.saved()
  },
  async 'a merge lands far away in a long chapter'() {
    const desk = new Desk(), line = (n: number) => n % 9 ? `“Line ${n}, she said.”` : `*Line ${n}* was **quiet**.`
    const chapter = Array.from({ length: 800 }, (_, i) => line(i)).join('\n\n')
    desk.writeBook('One.', chapter)
    await desk.open(2)
    const at = chapter.indexOf('Line 401, ') + 10
    await desk.type('later, ', at)
    await desk.saved()
    await desk.wait(2 * minute)
    // One paragraph new near the top, one gone, and one more at the end.
    const there = (text: string) => text.replace(line(3), line(3) + '\n\nFrom the Mac.').replace(line(7) + '\n\n', '') + '\n\nThe end.'
    const text = there(desk.editor.value)
    desk.chapterFrom('mac', 2, there)
    assert.equal(await desk.merge(), 'applied')
    const { editor } = desk, caret = text.indexOf('later, ') + 7
    assert.equal(editor.value, text)
    assert.ok(desk.page.document.activeElement === editor)
    assert.deepEqual([editor.selectionStart, editor.selectionEnd], [caret, caret])
    assert.equal(editor.children.length, text.split('\n').length)
    // Return, Delete and Undo go on from what is there now.
    const split = text.slice(0, caret) + '\n' + text.slice(caret)
    for (const [key, value, place] of [['insertParagraph', split, caret + 1], ['historyUndo', text, caret], ['historyUndo', text, caret],
      ['historyRedo', split, caret + 1], ['deleteContentBackward', text, caret]] as const) {
      desk.page.input(key)
      assert.ok(editor.value === value, key)
      assert.deepEqual([key, editor.selectionStart, editor.selectionEnd], [key, place, place])
    }
    await desk.saved()
    assert.equal(desk.chapters()?.[1], text)
  },
}
/** The line of the app that each check watches over. Without it, the check has to fail. */
export const without: Record<string, Patch[]> = {
  'a choice made while a merge is stored isn’t asked again': [
    { file: 'store.ts', find: 'if(!owed.has(name))setPairs(name,work.pairs[name]??[]);', replace: 'setPairs(name,work.pairs[name]??[]);' },
    { file: 'store.ts', find: '[...Object.entries(work.pairs),...owed]', replace: 'Object.entries(work.pairs)' }],
  'a dialog waits until the merge that is being stored is on the page': [{ file: 'app.ts', find: 'if(mergeUnderWay())await afterMerge(()=>{});', replace: '' }],
  'a new chapter waits for the merge that is being stored': [{ file: 'app.ts', find: 'moving>0 || holding>0 || !held.empty', replace: 'holding>0 || !held.empty' }],
  'a key after midnight waits for the merge that is being stored': [{ file: 'app.ts', find: '|| locked() || mergeUnderWay())return;', replace: '|| locked())return;' }],
  'undo doesn’t reach back behind a merge in another chapter': [{ file: 'app.ts', find: 'for(const id of [...changes.chapters.keys(),...changes.gone])histories.delete(id);', replace: '' }],
  'choosing an icon keeps what arrives meanwhile': [{ file: 'app.ts', find: 'managed=projects.get(asked.id);', replace: 'managed=asked;' }],
  'something opened while the page saved puts the merge off': [{ file: 'sync.ts', find: 'await page.settle()\n  if (!ready()) return later()', replace: 'await page.settle()' }],
  'something opened while the page read puts the merge off': [{ file: 'sync.ts', find: 'work.first) return \'busy\'\n  if (!ready()) return later()', replace: 'work.first) return \'busy\'' }],
}
/** Today's page with one paragraph in two versions. */
async function twoVersions() {
  const desk = new Desk(), first = 'The night train was late.', other = 'The train never came.', name = 'day.' + today
  desk.write(today, first + '\n' + other)
  desk.pairs[name] = [{ id: id(90), a: hash(first), b: hash(other), second: { origins: [[0, other.length, 'typed', today]] } }]
  await desk.open()
  return { desk, name }
}


if (argv[1]?.endsWith('live-checks.ts')) {
  const only = argv[2] ?? '', run = (check?: () => Promise<void>) => (check ?? (() => Promise.reject(Error('unknown check'))))()
    .then(() => undefined, (error: unknown) => error instanceof Error ? error.stack ?? error.message : String(error))
  if (only === '--without') {
    for (const [name, patches] of Object.entries(without)) for (const patch of patches) {
      missing = patch
      const noticed = await run(checks[name])
      console.log(JSON.stringify({ name: 'without: ' + name, ...(!noticed && { error: 'Nobody noticed that this is gone: ' + patch.find }), noticed }))
    }
  } else for (const [name, check] of Object.entries(checks)) if (name.includes(only)) console.log(JSON.stringify({ name, error: await run(check) }))
  exit(0)
}
