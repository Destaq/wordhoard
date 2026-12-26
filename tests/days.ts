// Whole days with the page and the app both real: src/app.ts in a window, and
// the runner, the loop and the store of the Mac app in tests --serve-app. They
// talk as in the app, by requests, messages and events. Only iCloud is a folder.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { dailyCount } from '../src/journal.ts'
import { LiveDevice, People } from './live-devices.ts'
import type { Setup } from './live-page.ts'
import { program, replace, world } from './sync-devices.ts'
import type { Reply } from './sync-page.ts'

type Message = Record<string, unknown>
const minute = 60_000, jitter = Number(env.DAYS_JITTER ?? 0)
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export class DayDevice extends LiveDevice {
  // The number a Mac has from the factory. Another one means another Mac.
  machine: string
  // Which iCloud account is signed in: a folder each.
  icloud = 'cloud'
  status: Message = {}
  readonly said: string[] = []
  private waiting = new Map<number, (reply: unknown) => void>()
  private serial = 0
  private crashed = ''
  merging = 0
  constructor(...args: ConstructorParameters<typeof LiveDevice>) {
    super(...args)
    this.machine = this.name
  }

  // ---- The app
  override start() {
    if (this.child) return
    const child = this.child = spawn(program, ['--serve-app', this.home, '--clock', this.clock, '--fake-cloud', join(this.folder, this.icloud), '--device', this.name, '--mac', this.machine, ...env.DAYS_PATIENCE ? ['--patience', env.DAYS_PATIENCE] : []],
      { env, stdio: ['pipe', 'pipe', 'inherit'] })
    child.stdin.on('error', () => {})
    this.over = once(child, 'close').then(([, signal]) => {
      // kill() ends it with SIGTERM. Any other signal means that it crashed.
      if (signal && signal !== 'SIGTERM') this.crashed = String(signal)
      if (this.child === child) this.child = undefined
      for (const answer of this.waiting.values()) answer(undefined)
      this.waiting.clear()
    })
    void this.listen(child.stdout as unknown as AsyncIterable<Uint8Array>)
  }
  private async listen(output: AsyncIterable<Uint8Array>) {
    const decoder = new TextDecoder()
    let rest = ''
    for await (const chunk of output) {
      const [first = '', ...more] = decoder.decode(chunk, { stream: true }).split('\n')
      rest += first
      for (const next of more) {
        // A busy computer: the app is already further than the page has heard.
        if (jitter && Math.random() < Number(env.DAYS_OFTEN ?? .1)) await pause(Math.random() * jitter)
        this.heard(JSON.parse(rest) as Message)
        rest = next
      }
    }
  }
  private heard(message: Message) {
    if (env.DAY_LOG === '3') console.error(this.name, JSON.stringify(message).slice(0, Number(env.DAY_WIDE) || 250))
    if (typeof message.id === 'number') {
      assert.ok(!message.refused, 'The app didn’t understand the page.')
      this.waiting.get(message.id)?.(message.reply)
      this.waiting.delete(message.id)
    } else if (message.event) {
      const event = message.event as Record<string, string>
      this.status = JSON.parse(event.status ?? '{}') as Message
      this.said.push(String(this.status.state))
      if (this.page && !this.page.dead) this.page.native(event)
    } else if (typeof message.ask === 'number') void this.combine(message.ask)
  }
  /** What WebHost.merge and NativeBridge.merge do. */
  private async combine(ask: number) {
    const { page } = this
    let answer: string | null = null
    this.merging++
    try { if (page && !page.dead) answer = await page.app<Promise<string>>('merge') ?? null } catch { /* As in the app, nil. */ } finally { this.merging-- }
    if (answer === 'applied') this.people.counts.applied++
    this.child?.stdin.write(JSON.stringify({ ask, answer }) + '\n')
  }
  private call(message: Message) {
    this.start()
    const id = ++this.serial
    if (env.DAY_LOG === '3') console.error(this.name, id, JSON.stringify(message).slice(0, Number(env.DAY_WIDE) || 200))
    return new Promise<unknown>(resolve => {
      this.waiting.set(id, resolve)
      this.child?.stdin.write(JSON.stringify({ id, ...message }) + '\n')
    })
  }
  override async exchange(http: unknown) {
    const reply = await this.call({ http }) as Reply | undefined
    if (env.DAY_LOG && reply?.status !== 200) console.error(this.name, JSON.stringify(http).slice(0, 300), JSON.stringify(reply).slice(0, 300))
    return reply
  }
  app(what: string) { return this.call({ app: what }) }
  protected override around(): Partial<Setup> {
    return {
      app: message => this.call({ message }).then(reply => { if (!reply) throw Error('gone'); return reply }),
      opened: () => { void this.app('opened') },
    }
  }
  get people_() { return this.people as Days }
  alive() { assert.ok(!this.crashed, `the app on ${this.name} crashed: ${this.crashed}`) }
  async quiet() { return !this.child || !this.waiting.size && !this.merging && await this.app('quiet') === true }

  /** To another app or another device. iOS lets the page save first. */
  async leave() {
    if (this.away) return
    this.live.leave()
    this.away = true
    if (this.kind !== 'mac') await this.people_.until(this.live.app<Promise<boolean>>('flush') ?? Promise.resolve(true))
    void this.app('left')
    await this.people_.settle()
  }
  async back() {
    if (!this.away) return
    this.away = false
    this.live.return()
    this.returned = this.now
    void this.app('returned')
    await this.people_.settle()
    this.mark()
  }
  async quit() {
    await this.people_.until(this.live.app<Promise<boolean>>('flush') ?? Promise.resolve(true))
    if (this.kind === 'mac') await this.people_.until(this.app('quit'))
    await this.kill()
  }
  // Without a connection, until it is back.
  async offline(on: boolean) {
    this.people_.fault(this, 'connection', on ? [{ call: '*', kind: 'offline' }] : [])
    void this.app(on ? 'offline' : 'online')
    await this.people_.settle()
  }
  signedOut(on: boolean) { this.people_.fault(this, 'account', on ? [{ call: 'account', kind: 'none' }] : []) }

  // ---- What the writer does in Settings
  get text() { return this.live.document.querySelector('#sync')?.textContent.replace(/\s+/g, ' ') ?? '' }
  async settings() {
    if (this.live.dialog) await this.press('#modal [data-action="close"]')
    await this.doing(() => this.live.act('', { go: 'settings' }))
  }
  private async toggle() {
    const box = this.live.document.querySelector<HTMLInputElement>('#sync-on')
    assert.ok(box, 'Settings show no sync')
    box.checked = !box.checked
    box.dispatchEvent(new this.live.window.Event('change', { bubbles: true }))
    await this.live.due()
  }
  /** Whatever changes on the screen now, the writer asked for it. */
  async doing(run: () => Promise<unknown> | void) {
    this.acting = true
    try {
      await run()
      await this.people_.settle()
    } finally { this.acting = false }
    this.mark()
  }
  press(selector: string) { return this.doing(() => this.live.click(selector)) }
  /** Turns sync on, and answers its first question if it asks one. */
  async on(answer: 'Combine' | 'Not now' = 'Combine') {
    await this.settings()
    await this.toggle()
    await this.press('#modal [data-action="sync-enable"]')
    const asks = this.live.dialog?.textContent.includes('Combine your writing?') ?? false
    if (asks) await this.press(answer === 'Combine' ? '#modal [data-key="first"]' : '#modal [data-first="yes"]')
    return asks
  }
  async off() {
    await this.settings()
    await this.toggle()
    await this.press('#modal [data-action="sync-disable"]')
  }
  async now_() { await this.settings(); await this.press('#sync [data-action="sync-now"]') }
  today() { return this.doing(() => this.live.act('', { go: 'today' })) }
  async chapter(book: number, chapter: number) {
    const project = [...this.store.projects.values()][book], id = project?.chapters[chapter]?.id
    assert.ok(project && id, 'no such chapter')
    await this.doing(() => this.live.act('open', { id: project.id, chapter: id }))
  }
  /** Goes to the end of the text, or of the paragraph that has these words. */
  to(words?: string, at: 'end' | 'start' = 'end') {
    const text = this.live.editor?.value ?? '', found = words === undefined ? text.length : text.indexOf(words)
    assert.ok(found >= 0, `${this.name} doesn’t have ${String(words)} in ${text}`)
    const end = words === undefined ? found : (text.indexOf('\n', found) + text.length + 1) % (text.length + 1)
    const place = at === 'end' ? end : text.lastIndexOf('\n', found - 1) + 1
    this.live.at(place)
    this.mark()
  }
  /** Exactly these keys, at the caret. */
  async types(text: string) {
    const { live } = this
    if (this.kind !== 'mac') live.native({ kind: 'keyboard', visible: 'yes' })
    for (const part of text.split(/(?<=\s)/)) {
      live.type(part)
      this.mark()
      await this.people_.pass(350)
    }
    this.people_.wrote(text)
  }
  /** Takes the fingers off the glass. */
  rests() {
    this.live.native({ kind: 'keyboard', visible: 'no' })
    this.live.editor?.blur()
    this.mark()
  }
}

export class Days extends People {
  declare readonly devices: DayDevice[]
  private faults = new Map<string, Message[]>()
  readonly written = new Set<string>()
  readonly removed = new Set<string>()
  constructor(place: ReturnType<typeof world>, count: number, seed = 1) {
    super(place, seed, count, undefined, DayDevice)
    // One clock on the wall, and a phone and a Mac that agree on it.
    for (const device of this.devices) device.skew = 0
    this.moveTo(this.time)
  }
  wrote(text: string) { for (const word of text.match(/w\d+/g) ?? []) { this.written.add(word); this.oracle.good.set(word, true) } }
  fault(device: DayDevice, what: string, list: Message[]) {
    this.faults.set(device.name + what, list.map(fault => ({ stays: true, ...fault, device: device.name })))
    this.place.write('faults', [...this.faults.values()].flat())
  }
  cloudFile(name = 'cloud') { return join(this.place.folder, name, 'cloud.json') }
  change(run: (cloud: Message) => void, name?: string) {
    const cloud = JSON.parse(readFileSync(this.cloudFile(name), 'utf8')) as Message
    run(cloud)
    replace(this.cloudFile(name), cloud)
  }
  names(name?: string) { return Object.keys((JSON.parse(readFileSync(this.cloudFile(name), 'utf8')) as { records: object }).records) }

  /** A closed app's manuscript is damaged. The app opens, and leaves it alone. */
  damage(device: DayDevice, id: string) {
    const db = new DatabaseSync(join(device.home, 'journal.sqlite3'))
    db.exec(`UPDATE projects SET body=json_set(body,'$.id','damaged') WHERE id='${id}'`)
    db.close()
  }

  /** Goes on until pages and apps have nothing more to do at this time of day. */
  async settle() {
    // On a busy computer an answer can take thousands of turns.
    const start = performance.now()
    for (let calm = 0, i = 0; calm < 2; i++) {
      assert.ok(i < 5000 || performance.now() - start < 120_000, 'never at rest: ' + this.devices.map(d => `${d.name} ${d.said.slice(-5).join()}`).join('; '))
      let busy = false, merging = Infinity
      for (const device of this.devices) {
        device.alive()
        if (!device.page || device.page.dead) continue
        await device.page.due()
        if (await device.quiet()) continue
        busy = true
        if (device.merging) merging = Math.min(merging, device.page.next)
      }
      if (!busy) { calm++; continue }
      calm = 0
      // The page can wait for a timer of its own in the middle of a merge.
      if (i % 4 === 3 && merging < Infinity) this.moveTo(Math.max(this.time, Math.min(merging, this.time + 250)))
      await pause(1)
    }
    this.check()
  }
  async until<Result>(work: Promise<Result>) {
    let over = false
    const end = work.finally(() => { over = true })
    end.catch(() => {})
    while (!over) {
      await this.settle()
      if (over) break
      this.moveTo(this.time + 50)
      await pause(1)
    }
    return end
  }
  /** Time goes by, with every timer of the pages and every planned pass in it. */
  async pass(ms: number) {
    const end = this.time + ms
    for (;;) {
      await this.settle()
      const times = [end]
      for (const device of this.devices) {
        if (!device.page || device.page.dead) continue
        times.push(Math.max(this.time + 1, device.page.next))
        const next = await device.app('next')
        if (typeof next === 'number') {
          if (next <= this.time) await this.until(device.app('due'))
          else times.push(next)
        }
      }
      if (this.time >= end) return
      this.moveTo(Math.min(...times))
    }
  }
  /** Hours in which nobody touches anything. */
  async later(ms: number) {
    await this.pass(5000)
    this.moveTo(this.time + ms)
    await this.pass(5000)
  }
  /** Every device gets everything. */
  async quietEverywhere(...devices: DayDevice[]) {
    const all = devices.length ? devices : this.devices
    for (let round = 0; ; round++) {
      assert.ok(round < 10, 'still sending: ' + all.map(d => JSON.stringify(d.status)).join(' '))
      const before = readFileSync(this.cloudFile(all[0]?.icloud), 'utf8')
      for (const device of all) {
        if (device.away) await device.back()
        device.rests()
        await this.pass(4000)
        await device.app('returned')
        await this.settle()
        await this.pass(3000)
      }
      if (before === readFileSync(this.cloudFile(all[0]?.icloud), 'utf8') && all.every(d => d.status.state === 'idle')) return
    }
  }
  async open(device: DayDevice) {
    await device.open()
    await this.settle()
    device.mark()
  }

  // ---- What must be true
  /** Every word that was written and not removed is on this device, in the pages or in what is kept. */
  words(device: DayDevice, twice: string[] = []) {
    const text = device.docs().map(doc => doc.text).join('\n'), count = new Map<string, number>()
    for (const word of text.match(/w\d+/g) ?? []) count.set(word, (count.get(word) ?? 0) + 1)
    const lost = [...this.written].filter(word => !this.removed.has(word) && !count.has(word))
    assert.deepEqual(lost, [], `${device.name} lost ${lost.join()} in\n${text}`)
    const doubled = [...count].filter(([word, n]) => n > 1 && !twice.includes(word)).map(([word]) => word)
    assert.deepEqual(doubled, [], `${device.name} has twice ${doubled.join()} in\n${text}`)
    for (const word of this.removed) assert.ok(!count.has(word), `${word} came back on ${device.name}`)
  }
  /** Words that stand there more than once, because both versions were kept. */
  doubled(device: DayDevice) {
    const seen = new Set<string>(), twice = new Set<string>()
    for (const doc of device.docs()) for (const word of doc.text.match(/w\d+/g) ?? []) if (seen.has(word)) twice.add(word); else seen.add(word)
    return twice.size
  }
  same(devices = this.devices) {
    const plain = (device: DayDevice) => JSON.parse(JSON.stringify({
      days: [...device.store.entries.values()].filter(e => e.text || dailyCount(e)).sort((a, b) => a.date < b.date ? -1 : 1).map(e => [e.date, e.text, e.title ?? '', dailyCount(e), e.activeMs, e.breaks]),
      books: [...device.store.projects.values()].sort((a, b) => a.id < b.id ? -1 : 1).map(p => [p.id, p.title, p.kind, p.archived, p.chapters.map(c => [c.id, c.title, c.text])]),
      goal: device.store.goal, badges: Object.keys(device.store.earned).sort(),
    })) as unknown
    const [first, ...others] = devices
    for (const device of devices) {
      const place = device.live.editor && device.place()
      if (place) assert.equal(device.live.editor?.value, place.doc.text.replace(/\r\n?/g, '\n'), device.name + ' shows an old version')
      assert.ok(!device.store.dirty(), device.name + ' has unsaved writing')
    }
    for (const other of others) assert.deepEqual(plain(other), plain(first!), `${other.name} and ${first!.name} differ`)
  }
  /** Starts every app again. The same words are there, and nothing is offered as lost. */
  async tomorrowMorning(devices = this.devices, twice: string[] = []) {
    for (const device of devices) {
      await device.quit()
      await this.open(device)
      assert.equal(device.store.drafts().length, 0, device.name + ' offers writing that was saved')
      const problem = device.live.document.querySelector('#modal [role=alert]')?.textContent
      assert.ok(!problem, problem ?? '')
    }
    this.same(devices)
    for (const device of devices) {
      this.words(device, twice)
      const backup = await device.exchange({ method: 'GET', path: '/api/backup', body: null })
      assert.equal(backup?.status, 200)
    }
  }
  /** A copy of the journal's file, as a backup of the whole computer has it. The app is closed. */
  keep(device: DayDevice, name: string) {
    for (const end of ['', '-wal']) if (existsSync(join(device.home, 'journal.sqlite3' + end))) copyFileSync(join(device.home, 'journal.sqlite3' + end), join(this.place.folder, name + end))
  }
  putBack(device: DayDevice, name: string) {
    for (const end of ['', '-wal', '-shm']) rmSync(join(device.home, 'journal.sqlite3' + end), { recursive: true, force: true })
    for (const end of ['', '-wal']) if (existsSync(join(this.place.folder, name + end))) copyFileSync(join(this.place.folder, name + end), join(device.home, 'journal.sqlite3' + end))
    device.storage.clear()
    device.drafts.clear()
  }
}
export { minute, world }
