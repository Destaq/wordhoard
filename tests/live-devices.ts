// People writing in the real page on two or three devices, each with its own
// real store, while sync runs under their hands. The driver knows nothing of
// how a store is made, only the requests and the points of a pass.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Editor } from '../src/editor.ts'
import { dailyCount } from '../src/journal.ts'
import { linesOf } from '../src/merge.ts'
import { nameOf, type DeviceKind, type Pair } from '../src/records.ts'
import type { Chapter, Entry, Project } from '../src/types.ts'
import { randomSource } from './credit-seeds.ts'
import { LivePage, type Answer, type Patch, type Request, type Setup } from './live-page.ts'
import { Oracle } from './merge-devices.ts'
import { SyncDevice, world } from './sync-devices.ts'
import type { Reply } from './sync-page.ts'

type Store = typeof import('../src/store.ts')
type Work = typeof import('../src/sync-work.ts')

export const actions = ['type', 'type', 'type', 'type', 'burst', 'burst', 'append', 'append', 'edit', 'edit', 'paragraph', 'paste', 'pasteLong', 'dictate',
  'erase', 'remove', 'cut', 'cut', 'back', 'back', 'undo', 'undo',
  'today', 'chapter', 'chapter', 'chapter', 'chapter', 'visit', 'split', 'join', 'move', 'add', 'delete', 'name', 'archive', 'goal', 'restore', 'clash', 'clash', 'choose', 'choose', 'choose',
  'rest', 'rest', 'wait', 'leave', 'keyboard', 'midnight', 'weeks', 'zone', 'late', 'kill', 'kill',
  'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync'] as const
export type Step = [who: number, action: typeof actions[number], a: number, b: number, c: number]
export function trace(seed: number, devices: number, length: number): Step[] {
  const random = randomSource(seed)
  let who = 0
  return Array.from({ length }, (): Step => {
    if (random() % 100 < 30) who = random() % devices
    return [who, actions[random() % actions.length] ?? 'sync', random() % 1000, random() % 1000, random() % 1000]
  })
}
/** Each one takes a protection out of the page. The random runs have to notice. */
export const protections: Record<string, { patch: Patch, message: RegExp }> = {
  'waiting while someone is writing': { message: /changed while someone was writing/,
    patch: { file: 'sync.ts', find: 'function atWork({ editor }: Writing) {', replace: 'function atWork({ editor }: Writing) { return false;' } },
  'the pause after the last key': { message: /changed within three seconds/,
    patch: { file: 'sync.ts', find: 'const pause = 3000', replace: 'const pause = 0' } },
  'keeping what is typed while a merge is stored': { message: /lost w/,
    patch: { file: 'store.ts', find: 'typed=!!pending && !pending.staged && was!==is', replace: 'typed=false' } },
  'reading the store again after a lost answer': { message: /differ|shows an old version|asks again/,
    patch: { file: 'store.ts', find: 'reply??await storedChanges(3)', replace: 'reply??{entries:[],projects:[],settings:undefined}' } },
  'the store’s own count of a closed day': { message: /pages of \w+ differ/,
    patch: { file: 'store.ts', find: 'if(!isEntry(data.entry) ||', replace: 'if(true ||' } },
}

const kinds = ['mac', 'iphone', 'ipad'] as const, minute = 60_000, day = 24 * 60 * minute
const faults = ['lost', 'never', 'late', 'ghost', 'noReply', 'offline', 'offline']
const kills = ['receive.items', 'receive.token', 'sort', 'apply.closed', 'apply.copied', 'apply.documents', 'apply.settled', 'apply.end', 'outgoing', 'loop.written', 'loop.saved', 'accepted', 'loop.accepted', 'close']
const stops = ['loop.page', 'loop.fetched', 'loop.combined', 'loop.written', 'loop.saved', 'loop.accepted']
const wordsIn = (text: string) => text.match(/w\d+/g) ?? []

/** One at a time, in the order they came. */
class Turnstile {
  private last: Promise<unknown> = Promise.resolve()
  enter() {
    let leave = () => {}
    const before = this.last
    this.last = new Promise<void>(resolve => { leave = resolve })
    return before.then(() => leave)
  }
}

export class LiveDevice extends SyncDevice {
  page: LivePage | undefined
  readonly people: People
  readonly storage = new Map<string, string>()
  readonly drafts = new Map<string, string>()
  readonly dead = new Set<string>()
  // Words typed since the page last had everything saved.
  readonly fresh = new Set<string>()
  readonly uuid: () => string
  clip: { data: DataTransfer, text: string } | undefined
  expected: { editor: Editor, value: string, start: number, end: number } | undefined
  fault: string | undefined
  skew = 0
  returned = 0
  away = false
  acting = false
  // The page has fitted something in by itself, so the app starts a pass.
  wants = false
  onRequest: ((request: Request, when: 'before' | 'after') => void) | undefined
  private turnstile = new Turnstile()
  constructor(people: People, folder: string, name: string, kind: DeviceKind, now: number, random: () => number) {
    super(folder, name, kind, new Date(now).toISOString(), 'UTC')
    this.people = people
    const hex = () => (random() >>> 0).toString(16).padStart(8, '0')
    this.uuid = () => {
      const s = hex() + hex() + hex() + hex()
      return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-a${s.slice(17, 20)}-${s.slice(20)}`
    }
  }

  // ---- The app around the page
  override start() {
    if (this.child) return
    super.start()
    this.fresher = true
  }
  private fresher = false
  private async answer() {
    const line = await this.lines?.next()
    if (line && !line.done) return JSON.parse(line.value) as Reply & { ask?: string }
    await this.over
    this.child = undefined
    return undefined
  }
  override async exchange(request: unknown): Promise<Reply | undefined> {
    const leave = await this.turnstile.enter()
    try { return await this.tell(request) } finally { leave() }
  }
  private async tell(request: unknown) {
    this.start()
    if (this.fresher) {
      this.fresher = false
      this.child?.stdin.write(JSON.stringify({ sync: 'kill', at: 'never', stops }) + '\n')
      await this.answer()
    }
    this.child?.stdin.write(JSON.stringify(request) + '\n')
    return this.answer()
  }
  protected asked = async (request: Request): Promise<Answer> => {
    this.onRequest?.(request, 'before')
    const page = this.page, reply = await this.exchange(request)
    if (!reply) { page?.kill(); throw Error('gone') }
    if (request.path === '/api/sync/apply' && reply.status === 200) { this.wants = true; if (!this.passing) this.people.counts.alone++ }
    this.onRequest?.(request, 'after')
    if (this.fault === 'answer' && request.path === '/api/sync/apply') { this.fault = undefined; throw TypeError('Failed to fetch') }
    return reply
  }
  /** Saves and loads go on whenever the pass waits for something. */
  async pass(at: (point: string) => Promise<void>, kill?: { at: string, n: number }) {
    let leave = await this.turnstile.enter()
    this.passing = true
    try {
      if (kill) await this.tell({ sync: 'kill', stops, ...kill })
      let reply = await this.tell({ sync: 'run', reason: 'timer' })
      while (reply?.ask) {
        leave()
        let answer = 'go on'
        if (reply.ask === 'merge') answer = await this.merge()
        else await at(reply.ask)
        await this.page?.due()
        leave = await this.turnstile.enter()
        if (!this.child) { reply = undefined; break }
        reply = await this.tell({ answer })
      }
      if (reply && reply.status !== 200) throw Error(JSON.stringify(reply.body))
      if (!reply) this.page?.kill()
      return reply?.body as { state: string, retry: number | null } | undefined
    } finally { this.passing = false; leave() }
  }
  private passing = false
  private async merge() {
    const { page } = this
    if (!page || page.dead) return 'noPage'
    const answer = page.app<Promise<string>>('merge')
    assert.ok(answer)
    return page.until(answer, to => this.people.moveTo(to - this.skew)).then(answer => {
      this.people.counts[answer === 'applied' ? 'applied' : 'busy']++
      return answer
    }).catch((error: unknown) => {
      if (page.dead) return 'noPage'
      throw error
    })
  }

  /** What else the app around the page answers. */
  protected around(): Partial<Setup> { return {} }
  async open() {
    const page = this.page = new LivePage({ kind: this.kind, now: () => this.now, ask: this.asked, storage: this.storage, drafts: this.drafts, uuid: this.uuid, look: () => this.look(), ...(this.people.patch && { patch: this.people.patch }), ...this.around() })
    this.away = false
    this.returned = this.now
    this.expected = undefined
    await page.open()
    await page.due()
    this.mark()
  }
  /** The app is gone, in the middle of whatever it was doing. */
  async kill() {
    this.page?.kill()
    this.page = undefined
    this.child?.kill()
    this.people.counts.kills++
    await this.over
    this.child = undefined
  }

  // ---- What is on it
  get store() { return this.live.part<Store>('store') }
  get live() {
    assert.ok(this.page, this.name + ' is closed')
    return this.page
  }
  docs() { return [...this.store.entries.values(), ...[...this.store.projects.values()].flatMap(p => p.chapters)] }
  pairs(doc: Entry | Chapter) { return this.store.pairsOf('date' in doc ? nameOf.day(doc) : nameOf.chapter(doc)) }
  words() { return new Set(this.docs().flatMap(doc => wordsIn(doc.text))) }
  place(): { doc: Entry | Chapter, entry: Entry, project: Project | null, chapter: Chapter | null } | undefined {
    const { store } = this, ed = this.live.editor
    if (!ed) return
    const id = ed.dataset.chapter
    const today = [...store.entries.values()].find(e => e.date === ed.dataset.date)
    for (const project of store.projects.values()) for (const chapter of project.chapters) if (chapter.id === id) return { doc: chapter, project, chapter, entry: store.entryFor() }
    return today && { doc: today, entry: today, project: null, chapter: null }
  }

  // ---- The rule: nobody's text changes under their hands.
  get lastInput() { return this.page?.lastInput ?? 0 }
  mark() {
    const ed = this.page?.editor
    this.expected = ed && { editor: ed, value: ed.value, start: ed.selectionStart, end: ed.selectionEnd }
  }
  look() {
    const { page, expected } = this, ed = page?.editor
    if (!page || page.dead || this.acting || !expected || !ed) return
    if (ed === expected.editor && ed.value === expected.value && ed.selectionStart === expected.start && ed.selectionEnd === expected.end) return
    const typing = page.document.activeElement === expected.editor && !this.away && !(this.returned > this.lastInput)
    const active = typing && (this.now - this.lastInput < minute || !!page.document.documentElement.dataset.keyboard)
    this.mark()
    if (this.flying) return
    assert.ok(!active, `the page of ${this.name} changed while someone was writing: ${JSON.stringify([expected.value, expected.start, ed.value, ed.selectionStart])}`)
    assert.ok(this.now - this.lastInput >= 3000 || this.away || this.returned > this.lastInput, `the page of ${this.name} changed within three seconds`)
    // The caret stays in its paragraph.
    if (ed !== expected.editor) return
    const old = linesOf({ text: expected.value }).lines, line = old.findLast(l => l.start <= expected.start)
    const now = linesOf({ text: ed.value }).lines.filter(l => l.text === line?.text)
    const [same] = now
    if (line && same && now.length === 1 && old.filter(l => l.text === line.text).length === 1 && expected.start <= line.end)
      assert.equal(ed.selectionStart - same.start, expected.start - line.start, `the caret of ${this.name} moved`)
  }
  // Something was typed while the merge was on its way to the store.
  flying = false
}

export class People {
  readonly oracle = new Oracle()
  readonly cloud = new Set<string>()
  readonly devices: LiveDevice[] = []
  readonly log: string[] = []
  answer: 'take' | 'keep' = 'take'
  // What the days counted once they were over everywhere.
  readonly closed = new Map<string, number>()
  readonly patch: Patch | undefined
  readonly place: ReturnType<typeof world>
  time = Date.UTC(2027, 0, 8, 8)
  // What the runs came across, so they can't pass by doing nothing.
  readonly counts = { applied: 0, busy: 0, meanwhile: 0, alone: 0, pairs: 0, kills: 0, copies: 0 }
  constructor(place: ReturnType<typeof world>, seed: number, count: number, patch?: Patch, Device: typeof LiveDevice = LiveDevice) {
    this.place = place
    this.patch = patch
    const random = randomSource(seed ^ 0x5bd1e995 || 1)
    for (const [i, kind] of kinds.slice(0, count).entries()) {
      const device = new Device(this, place.folder, kind, kind, this.time, random)
      device.skew = i * 40_000
      this.devices.push(device)
      place.keep(device)
    }
    this.moveTo(this.time)
  }
  moveTo(time: number) {
    this.time = Math.max(this.time, time)
    for (const device of this.devices) device.move(this.time + device.skew)
  }
  /** Lets the time pass everywhere, with everything that is planned in it. */
  async wait(ms: number) {
    const end = this.time + ms, slowly = Math.min(end, this.time + 8000)
    while (this.time < slowly) {
      const next = Math.min(slowly, ...this.devices.map(d => d.page && !d.page.dead ? Math.max(this.time + 1, d.page.next - d.skew) : Infinity))
      this.moveTo(next)
      for (const device of this.devices) await device.page?.due()
    }
    // Nothing new happens in a long rest. Once at the end is enough.
    if (this.time < end) {
      this.moveTo(end)
      for (const device of this.devices) await device.page?.due()
    }
    this.check()
  }
  check() {
    for (const device of this.devices) if (device.page && !device.page.dead) {
      if (!device.store.dirty()) device.fresh.clear()
    }
  }
  phrase(n: number) { return Array.from({ length: n }, () => this.oracle.word()).join(' ') }
  /** Whatever this person did, by what is there before and after. */
  async noted(who: LiveDevice, run: () => Promise<unknown> | void) {
    if (who.live.dead) return
    const before = who.words()
    who.acting = true
    try { await run() } finally { who.acting = false }
    who.mark()
    const after = who.words()
    for (const word of before) if (!after.has(word)) this.oracle.remove(who, word)
    // The app went down on the way. Whatever came of it, nothing was promised.
    if (!who.live.dead) for (const word of after) if (!before.has(word)) { this.oracle.put(who, word); who.fresh.add(word) }
  }
  /** New words never grow together with the ones around the caret. */
  apart(who: LiveDevice, words: string) {
    const ed = who.live.editor, text = ed?.value ?? ''
    return (ed?.selectionStart && /\S/.test(text[ed.selectionStart - 1] ?? '') ? ' ' : '') + words + (/\S/.test(text[ed?.selectionEnd ?? 0] ?? '') ? ' ' : '')
  }
  noteTyped(who: LiveDevice, text: string) {
    if (who.live.dead) return
    const ed = who.live.editor
    ed?.focus()
    // Not in the middle of a word, which would make two of it, or over one that is marked.
    if (ed) {
      const end = ed.selectionEnd, at = /\w/.test(ed.value[end - 1] ?? '') ? end + (/^\w*/.exec(ed.value.slice(end))?.[0].length ?? 0) : end
      if (at !== end || ed.selectionStart !== end) ed.setSelectionRange(at, at)
    }
    who.live.type(this.apart(who, text))
    for (const word of wordsIn(text)) { this.oracle.put(who, word); who.fresh.add(word) }
    who.mark()
  }

  async start() {
    const [first, ...others] = this.devices
    assert.ok(first)
    await first.turnOn()
    await first.open()
    await this.noted(first, () => { first.live.at(0); first.live.type(this.phrase(3)) })
    await this.wait(1000)
    await this.noted(first, async () => {
      await first.live.act('new')
      const book = first.live.document.querySelector<HTMLInputElement>('[name=kind][value=book]')
      assert.ok(book)
      book.click()
      await first.live.submit('#create', { '#title': 'Rain' })
    })
    await this.noted(first, () => { first.live.at(0); first.live.type(this.phrase(4) + '\n' + this.phrase(3)) })
    await this.wait(1000)
    await this.noted(first, () => first.live.act('add-chapter'))
    await this.noted(first, () => { first.live.at(0); first.live.type(this.phrase(4)) })
    await this.wait(5000)
    assert.equal((await this.sync(first))?.state, 'idle')
    for (const device of others) {
      await device.turnOn()
      await device.open()
      assert.equal((await this.sync(device))?.state, 'idle')
      await this.wait(1000)
      device.mark()
    }
  }

  async sync(who: LiveDevice, at: (point: string) => Promise<void> = () => Promise.resolve(), kill?: { at: string, n: number }) {
    who.wants = false
    let status = await who.pass(at, kill)
    for (let i = 0; status?.state === 'ask'; i++) {
      // A large deletion waits for an answer.
      assert.ok(i < 5, 'asks again and again')
      const { question } = ((await who.exchange({ method: 'GET', path: '/api/sync/status', body: null }))?.body ?? {}) as { question?: { kind: string, name: string } }
      assert.ok(question && ['deleted', 'shortened'].includes(question.kind), JSON.stringify(question))
      this.log.push(this.answer)
      await who.exchange({ method: 'PUT', path: '/api/sync/apply', body: { answers: { [question.name]: this.answer } } })
      status = await who.pass(at)
    }
    if (!status) return
    if (status.state === 'idle') {
      for (const d of who.dead) this.cloud.add(d)
      for (const d of this.cloud) who.dead.add(d)
    }
    if (who.page && !who.page.dead) {
      const { body } = await who.exchange({ method: 'GET', path: '/api/sync/status', body: null }) ?? {}
      who.live.native({ kind: 'sync', status: JSON.stringify(body) })
      await who.live.due()
    }
    return status
  }

  /** The app starts again after it was killed. Nothing typed may be missing. */
  async reopen(who: LiveDevice) {
    const fresh = new Set(who.fresh)
    await who.open()
    const drafts = who.store.drafts(), kept = new Set(drafts.flatMap(d => [d.entry?.text ?? '', ...d.project?.chapters.map(c => c.text) ?? []]).flatMap(wordsIn)), here = who.words()
    const missing = [...fresh].filter(word => !here.has(word) && this.oracle.good.get(word))
    for (const word of missing) assert.ok(kept.has(word), `${who.name} was killed and lost ${word}\n${JSON.stringify([[...who.storage].filter(([k]) => k.includes('draft')), [...who.drafts]]).slice(0, 2000)}\n${JSON.stringify(who.docs().map(d => d.text))}`)
    who.fresh.clear()
    const decline = async () => { for (const draft of who.store.drafts()) await who.store.discardDraft(draft.key) }
    // A cut that wasn't saved is offered as well.
    if (!missing.length) return decline()
    // They are offered, and put back by hand.
    if (!who.live.editor) await who.live.act('today')
    who.mark()
    this.noteTyped(who, '\n' + missing.join(' '))
    await this.wait(1000)
    await decline()
  }

  async play(steps: readonly Step[]) {
    try {
      for (const [who, action, a, b, c] of steps) {
        const device = this.devices[who % this.devices.length]
        assert.ok(device)
        this.log.push(`${device.name} ${action}`)
        if (!device.page || device.page.dead) await this.reopen(device)
        if (device.away && !['leave', 'wait', 'rest', 'sync', 'late', 'midnight', 'weeks', 'zone', 'kill'].includes(action)) this.back(device)
        await this.step(device, action, a, b, c)
        // Nobody types at the speed of a machine.
        await this.wait(200 + c * 2)
        if (device.wants && b % 3) await this.sync(device)
        if (device.page?.dead) await device.kill()
      }
      await this.end()
    } catch (error) {
      throw Error(`${error instanceof Error ? error.message : String(error)}\n${this.log.slice(-40).join(', ')}`, { cause: error })
    }
  }
  back(who: LiveDevice) {
    who.away = false
    who.live.return()
    who.returned = who.now
  }

  private async step(who: LiveDevice, action: Step[1], a: number, b: number, c: number): Promise<void> {
    const page = who.live, ed = page.editor, { store } = who
    const { lines } = linesOf({ text: ed?.value ?? '' }), written = lines.filter(l => wordsIn(l.text).length), line = written[a % Math.max(1, written.length)]
    const books = [...store.projects.values()], place = ed && who.place()
    const erase = (start: number, end: number) => { page.at(start, end); page.input('deleteContentBackward') }
    const typing = async (run: () => void) => {
      if (!ed || ed.readOnly) return
      if (who.kind === 'iphone') { ed.focus(); page.native({ kind: 'keyboard', visible: 'yes' }) }
      await this.noted(who, run)
    }
    switch (action) {
      case 'type': return typing(() => {
        // At the caret, in a paragraph or at its end, wherever it was left.
        page.type(this.apart(who, this.phrase(1 + b % 3)))
      })
      case 'burst': {
        // On and on, for longer than the page would ever wait.
        for (let i = 0; i < 3 + a % 4; i++) {
          await typing(() => { page.type(this.apart(who, this.phrase(1))) })
          await this.wait(300 + (b * 7 + i * 911) % 2600)
          if (i === 1 && c % 2) await this.sync(who)
        }
        return
      }
      case 'append': return typing(() => { page.at(line?.end ?? 0); page.type(this.apart(who, this.phrase(1 + b % 4))) })
      case 'paragraph': return typing(() => {
        const next = lines[a % (lines.length + 1)], text = this.phrase(1 + b % 5)
        page.at(next?.start ?? ed?.value.length ?? 0)
        page.type(next ? text + '\n' : (ed?.value ? '\n' : '') + text)
      })
      case 'edit': case 'erase': return typing(() => {
        const words = line && [...line.text.matchAll(/w\d+/g)], word = words?.[b % words.length]
        if (!line || !word) return
        const at = line.start + word.index
        page.at(at, at + word[0].length)
        if (action === 'edit') page.type(this.phrase(1))
        else page.input('deleteContentBackward')
      })
      case 'remove': return typing(() => { if (line) erase(line.start, line.next) })
      case 'paste': case 'pasteLong': return typing(() => {
        const data = new page.window.DataTransfer()
        data.setData('text/plain', this.phrase(action === 'paste' ? 5 + b % 15 : 120))
        page.at(line?.end ?? 0)
        if (line) page.type('\n')
        page.transfer('paste', data)
      })
      case 'dictate': return typing(() => { if (ed) ed.insertSpeech(this.phrase(2 + b % 3), line?.end ?? 0, line?.end ?? 0) })
      case 'cut': return typing(() => {
        if (!line) return
        page.at(line.start, line.end)
        const data = page.transfer('cut')
        who.clip = { data, text: line.text }
        if (b % 2) erase(line.start, Math.min(ed?.value.length ?? 0, line.start + 1))
      })
      case 'back': return typing(() => {
        if (!who.clip) return
        const next = lines[a % (lines.length + 1)]
        page.at(next?.start ?? ed?.value.length ?? 0)
        if (!next && ed?.value) page.type('\n')
        page.transfer('paste', who.clip.data)
        if (next) page.type('\n')
        who.clip = undefined
      })
      case 'undo': return typing(() => { for (let i = 0; i <= b % 3; i++) page.input('historyUndo') })
      case 'today': return this.noted(who, () => page.act('', { go: 'today' }))
      case 'chapter': {
        const project = books[b % Math.max(1, books.length)], chapter = project?.chapters[a % project.chapters.length]
        if (project && chapter) await this.noted(who, () => page.act('open', { id: project.id, chapter: chapter.id, ...(c % 3 === 0 && { pos: String(chapter.text.length) }) }))
        if (c % 2) page.editor?.focus()
        who.mark()
        return
      }
      case 'visit': return this.noted(who, () => page.act('', { go: (['library', 'stats', 'badges', 'settings', 'write'] as const)[a % 5] ?? 'write' }))
      case 'split': return this.noted(who, async () => {
        const next = lines.slice(1)[a % Math.max(1, lines.length - 1)]
        if (!place?.chapter || !next) return
        page.at(next.start)
        await page.act('chapters')
        if (page.find('#modal [data-action="split"]:enabled')) {
          await page.click('#modal [data-action="split"]')
          if (page.find('#naming')) await page.submit('#naming', {})
        }
        await this.shut(who)
      })
      case 'join': case 'add': return this.noted(who, async () => {
        const project = place?.project
        if (!place?.chapter || !project || action === 'join' && place.chapter === project.chapters.at(-1)) return
        await page.act('chapters')
        await page.click(`#modal [data-action="${action === 'join' ? 'join' : 'add-chapter'}"]`)
        await this.shut(who)
      })
      case 'move': return this.noted(who, async () => {
        if (!place?.project || place.project.chapters.length < 2) return
        await page.act('chapters')
        const rows = page.document.querySelectorAll<HTMLElement>('#modal [data-action="move-down"]:enabled'), row = rows[a % rows.length]
        if (row) await page.click(row)
        await this.shut(who)
      })
      case 'delete': return this.noted(who, async () => {
        if (!place?.project || place.project.chapters.length < 2) return
        await page.act('delete')
        if (page.find('[data-action="confirm-delete"]')) await page.click('[data-action="confirm-delete"]')
        await this.shut(who)
      })
      case 'name': return this.noted(who, async () => {
        const which = place?.project ? b % 2 ? 'name-chapter' : 'rename' : 'name-day'
        if (!ed || which === 'name-day' && !place?.entry.text) return
        await page.act(which)
        if (page.find('#naming')) await page.submit('#naming', { '#title': 'Name ' + a })
        await this.shut(who)
      })
      case 'archive': return this.noted(who, async () => {
        const project = books[a % Math.max(1, books.length)]
        if (!project) return
        await page.act('manage', { id: project.id })
        await page.click('#modal [data-action="archive"]')
        await this.shut(who)
      })
      case 'goal': return this.noted(who, async () => {
        await page.act('', { go: 'settings' })
        if (page.find('#goal-form')) await page.submit('#goal-form', { '#goal': String(5 + a) })
        await this.shut(who)
      })
      case 'restore': return this.noted(who, async () => {
        if (!ed) return
        await page.act('versions')
        const rows = page.document.querySelectorAll<HTMLElement>('#modal [data-action="version"]'), row = rows[a % Math.max(1, rows.length)]
        if (row) await page.click(row)
        if (page.find('#modal [data-action="restore"]')) await page.click('#modal [data-action="restore"]')
        await this.shut(who)
      })
      case 'clash': {
        // Everyone changes the same words, and nobody has seen the others do it.
        const chapter = books[0]?.chapters[a % (books[0]?.chapters.length || 1)]
        for (const other of this.devices) {
          if (!other.page || other.page.dead || other.away) continue
          const { live } = other
          if (c % 3 === 0 || !books[0] || !chapter) await this.noted(other, () => live.act('', { go: 'today' }))
          else await this.noted(other, () => live.act('open', { id: books[0]?.id ?? '', chapter: chapter.id }))
          const lines = linesOf({ text: live.editor?.value ?? '' }).lines.filter(l => wordsIn(l.text).length), line = lines[b % Math.max(1, lines.length)]
          const word = line && /w\d+/.exec(line.text)
          if (line && word && !live.editor?.readOnly) await this.noted(other, () => {
            live.at(line.start + word.index, line.start + word.index + word[0].length)
            live.type(this.phrase(1))
          })
        }
        return
      }
      case 'choose': {
        const open = (d: LiveDevice) => !!d.page && !d.page.dead && !d.away && d.docs().some(doc => d.pairs(doc).length)
        const other = open(who) ? undefined : this.devices.find(open)
        if (other) return this.step(other, action, a, b, c)
        const all = [...store.projects.values()].flatMap(p => p.chapters.map(c => ({ p, c }))), known = all.find(({ c }) => who.pairs(c).length)
        if (!(place && who.pairs(place.doc).length)) {
          if (!known && !who.pairs(store.entryFor()).length) return
          await this.noted(who, () => known ? page.act('open', { id: known.p.id, chapter: known.c.id }) : page.act('', { go: 'today' }))
          const now = who.live.editor && who.place()
          return now && who.pairs(now.doc).length ? this.step(who, action, a, b, c) : undefined
        }
        if (!place || !ed) return
        const { doc } = place, name = 'date' in doc ? nameOf.day(doc) : nameOf.chapter(doc), pairs = store.pairsOf(name), pair: Pair | undefined = pairs[a % Math.max(1, pairs.length)]
        if (!pair) return
        this.counts.pairs++
        return typing(() => {
          const before = ed.value, text = page.part<Work>('sync-work').chosenText(before, pair, (['first', 'second', 'both'] as const)[b % 3] ?? 'both')
          let start = 0, end = before.length
          while (start < text.length && before[start] === text[start]) start++
          while (end > start && before.length - end < text.length - start && before[end - 1] === text[text.length - before.length + end - 1]) end--
          if (text !== before) erase(start, end)
          else {
            store.choosePairs(name, pairs.filter(p => p !== pair))
            store.mark(place.project, place.entry, place.chapter?.id)
          }
        })
      }
      case 'rest': return this.wait(3000 + a * 5)
      case 'wait': return this.wait(minute + a * 300)
      case 'leave':
        if (who.away) return this.back(who)
        page.leave()
        who.away = true
        return
      case 'keyboard':
        page.native({ kind: 'keyboard', visible: 'no' })
        ed?.blur()
        who.mark()
        return
      case 'midnight': return this.wait(Math.max(minute, Math.ceil(this.time / day) * day + 7 * 60 * minute - this.time))
      case 'weeks':
        // The others go on without this one, which may have been shut down with a word half saved.
        if (a % 4) return
        if (b % 2) {
          if (ed && !ed.readOnly && !who.away) this.noteTyped(who, this.phrase(1))
          await who.kill()
        } else if (!who.away) {
          page.leave()
          who.away = true
        }
        for (let i = 0; i < 4; i++) {
          await this.wait(3.5 * day)
          for (const other of this.devices) {
            if (other === who) continue
            if (!other.page || other.page.dead) await this.reopen(other)
            if (other.away) this.back(other)
            await this.noted(other, () => other.live.act('', { go: 'today' }))
            this.noteTyped(other, this.phrase(1 + (b + i) % 3))
            await this.wait(5000)
            await this.sync(other)
          }
        }
        return
      case 'zone': {
        if (a % 3) return
        who.move(who.now, ['UTC', 'Europe/Prague', 'America/New_York'][b % 3])
        return
      }
      case 'late': await who.ask('late'); return
      case 'kill': {
        // In the middle of a word, before anything was saved.
        if (ed && !ed.readOnly && b % 2) this.noteTyped(who, this.phrase(1))
        await who.kill()
        return
      }
      case 'sync': {
        if (a % 3 === 0) await this.wait(3000 + a)
        this.answer = a % 2 ? 'take' : 'keep'
        const fault = b % 3 === 0 ? faults[c % faults.length] : undefined
        if (fault) { this.log.push(fault); this.place.write('faults', [{ device: who.name, call: fault === 'offline' ? '*' : 'save', kind: fault }]) }
        if (b % 11 === 0) who.fault = 'answer'
        const kill = b % 13 === 0 ? { at: kills[c % kills.length] ?? 'sort', n: 1 + a % 2 } : undefined
        if (kill) this.log.push(kill.at)
        const point = stops[a % stops.length], during = c % 4
        let typed = 0
        const type = () => {
          const ed = who.page?.dead ? undefined : who.page?.editor
          if (!ed || ed.readOnly || typed++ > 1 || page.dialog) return
          this.noteTyped(who, this.phrase(1))
        }
        // A word while the merge is on its way to the store, or on its way back.
        who.onRequest = during === 1 ? undefined : (request, when) => {
          if (who.away || !request.path.startsWith('/api/sync/') || (request.path.endsWith('work') ? 0 : when === 'before' ? 2 : 3) !== during) return
          who.flying = request.path.endsWith('apply')
          this.counts.meanwhile++
          type()
        }
        const status = await this.sync(who, async at => {
          if (at !== point || c % 3) return
          type()
          await this.wait(500)
        }, kill)
        who.onRequest = undefined
        who.flying = false
        who.mark()
        this.place.write('faults', [])
        this.log.push(String(status?.state))
        if (status) assert.ok(['idle', 'offline', 'waiting'].includes(status.state), JSON.stringify(status))
        else await who.kill()
      }
    }
  }
  private async shut(who: LiveDevice) {
    const page = who.live
    // A dialog that is still there says that nothing happened.
    if (page.dialog) await page.click('#modal [data-action="close"]')
  }

  async end() {
    this.place.write('late', [])
    this.place.write('faults', [])
    for (const last of [false, true]) {
      if (last) {
        await this.wait(day)
        for (const who of this.devices) {
          await this.noted(who, () => who.live.act('', { go: 'today' }))
          await this.noted(who, () => { who.live.at(who.live.editor?.value.length ?? 0); who.live.type('\n' + this.phrase(2)) })
        }
      }
      const file = join(this.place.cloud, 'cloud.json')
      for (let round = 0; ; round++) {
        assert.ok(round < 12, 'still sending')
        const before = readFileSync(file, 'utf8')
        let quiet = true
        for (const who of this.devices) {
          if (!who.page || who.page.dead) await this.reopen(who)
          if (who.away) this.back(who)
          who.live.native({ kind: 'keyboard', visible: 'no' })
          who.live.editor?.blur()
          who.mark()
          await this.wait(5000)
          const status = await this.sync(who)
          if (status?.state !== 'idle') quiet = false
        }
        if (quiet && readFileSync(file, 'utf8') === before) break
      }
      this.compare(last ? 'a day later' : 'at the end')
    }
    for (const who of this.devices) {
      const backup = await who.exchange({ method: 'GET', path: '/api/backup', body: null })
      assert.equal(backup?.status, 200, JSON.stringify(backup?.body).slice(0, 300))
      const problem = who.live.document.querySelector('#modal [role=alert]')?.textContent
      assert.ok(!problem, problem ?? '')
      // Every text that was replaced can still be read.
      const { copies } = (await who.exchange({ method: 'GET', path: '/api/sync/copies', body: null }))?.body as { copies: { id: string }[] }
      this.counts.copies += copies.length
      for (const { id } of copies) assert.equal((await who.exchange({ method: 'GET', path: '/api/sync/copies/' + id, body: null }))?.status, 200, 'a copy can’t be opened')
      // The next launch shows the same, with nothing to recover.
      await who.kill()
      await who.open()
      assert.equal(who.store.drafts().length, 0, who.name + ' offers drafts of writing that was saved: ' + JSON.stringify(who.store.drafts()).slice(0, 1500))
    }
    this.compare('opened again')
  }
  compare(when: string) {
    const [first, ...others] = this.devices
    assert.ok(first)
    // Every page has its own Array.
    const plain = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T
    const pages = (who: LiveDevice) => plain([...who.store.entries.values()].filter(e => e.text || e.title || dailyCount(e)).sort((a, b) => a.date < b.date ? -1 : 1)
      .map(e => [e.date, e.text, e.title ?? '', dailyCount(e), e.activeMs, e.breaks]))
    const books = (who: LiveDevice) => plain([...who.store.projects.values()].sort((a, b) => a.id < b.id ? -1 : 1).map(p => [p.id, p.title, p.kind, p.archived, p.chapters.map(c => [c.id, c.title, c.text])]))
    for (const who of others) {
      assert.deepEqual(books(who), books(first), `${when}: the manuscripts of ${who.name} differ`)
      assert.deepEqual(pages(who), pages(first), `${when}: the pages of ${who.name} differ`)
      assert.equal(who.store.goal, first.store.goal, when + ': the goals differ')
      assert.deepEqual(Object.keys(who.store.earned).sort(), Object.keys(first.store.earned).sort(), when + ': the badges differ')
    }
    for (const who of this.devices) {
      const place = who.live.editor && who.place()
      if (place) assert.equal(who.live.editor?.value, place.doc.text.replace(/\r\n?/g, '\n'), `${when}: ${who.name} shows an old version`)
      assert.ok(!who.store.dirty(), when + ': unsaved')
    }
    for (const e of first.store.entries.values()) if (e.survivors) {
      const count = dailyCount(e), before = this.closed.get(e.date) ?? 0
      assert.ok(count >= before, `${when}: ${e.date} fell from ${before} to ${count}`)
      if (when === 'a day later') this.closed.set(e.date, count)
    }
    const there = first.words()
    for (const [word, good] of this.oracle.good) if (good) assert.ok(there.has(word), `${when}: lost ${word}`)
    const seen = new Set<string>()
    for (const e of first.store.entries.values()) for (const [id, offsets] of Object.entries(e.survivors ?? {})) for (const at of offsets) {
      assert.ok(!seen.has(`${id}:${at}`), e.date + ' counts a word of another day')
      seen.add(`${id}:${at}`)
    }
  }
}
