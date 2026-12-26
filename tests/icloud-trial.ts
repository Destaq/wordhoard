// Sync against Apple's real iCloud: Development environment, zones called
// Trial, invented writing. Run it with desktop/Trial/trial.sh, which builds the
// program. Not part of `npm test`: it needs this Mac's iCloud account.
// `trial.sh --proof` runs the scenarios in `proven` in Production.
import assert from 'node:assert/strict'
import { appendFileSync, globSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { argv, env, exit } from 'node:process'
import { recordManuscriptEdit, restoreChapters, splitChapter } from '../src/journal.ts'
import { copiedSource } from '../src/origins.ts'
import { MergeFailure } from '../src/combine.ts'
import type { DeviceKind } from '../src/records.ts'
import { SyncDevice } from './sync-devices.ts'
import { raise, same, uuid, Writer } from './sync-writer.ts'

const program = env.TRIAL_PROGRAM ?? raise('TRIAL_PROGRAM')
// In Production, in this order. None of them comes near a limit of Apple's.
const proof = !!env.TRIAL_PROOF, proven = ['account', 'first', 'conflicts', 'together', 'answers', 'large', 'lost', 'cut']
const run = Date.now().toString(36), root = env.TRIAL_FOLDER ?? join(tmpdir(), 'wordhoard-trial')
const home = join(root, run), report = join(root, run + '.jsonl')
mkdirSync(join(home, 'public'), { recursive: true })
const base = realpathSync(home)
const nine = '2027-01-09', ten = '2027-01-10'

type Json = Record<string, unknown>
interface Call extends Json { call: string, ms: number, records?: number, inline?: number, fileBytes?: number, files?: number, failed?: Json, each?: Json }
type Status = Awaited<ReturnType<SyncDevice['run']>>

function say(what: string, facts: unknown = {}) {
  appendFileSync(report, JSON.stringify({ at: new Date().toISOString(), what, facts }) + '\n')
  console.log(what, typeof facts === 'string' ? facts : JSON.stringify(facts))
}
const short = (calls: Call[]) => calls.filter(c => c.call !== 'status' && c.call !== 'user').map(c =>
  `${c.call} ${c.ms} ms` + (c.records ? ` ${c.records} records ${c.inline} B` + (c.files ? ` + ${c.files} files ${c.fileBytes} B` : '') : '') +
  (c.failed ? ' FAILED ' + JSON.stringify(c.failed.name) : ''))

// One device in one zone.
class TrialWriter extends Writer {
  times: number[] = []
  // How long the store took for each kind of request, ms.
  spent: Record<string, number> = {}
  readonly zone: string
  constructor(zone: string, name: string, kind: DeviceKind, now: string | null) {
    const folder = join(base, zone)
    mkdirSync(join(folder, 'public'), { recursive: true })
    const device = new SyncDevice(folder, name, kind, now ?? new Date().toISOString(), 'UTC')
    device.program = program
    device.args = ['--icloud', zone, '--log', join(folder, name + '.log'), ...(now ? ['--clock', device.clock] : [])]
    super(device)
    const send = device.send
    device.send = async (method, path, body) => {
      const start = performance.now()
      try { return await send(method, path, body) } finally {
        const key = method + ' ' + path.replace(/[0-9-]{8,}.*/, '…')
        this.spent[key] = Math.round((this.spent[key] ?? 0) + performance.now() - start)
      }
    }
    this.zone = zone
    all.push(this)
  }
  ask = (what: string, more: Json = {}) => this.device.ask(what, more)
  async calls() { return await this.ask('calls') as Call[] }
  /** One pass, however it ends. */
  async pass(): Promise<{ status: Status, calls: Call[], ms: number, merges: number }> {
    const start = performance.now(), merges = this.device.merges
    await this.calls()
    const status = await this.device.run(), calls = status ? await this.calls() : []
    return { status, calls, ms: Math.round(performance.now() - start), merges: this.device.merges - merges }
  }
  override async sync(state = 'idle') {
    const { status, ms } = await this.pass()
    this.times.push(ms)
    assert.equal(status?.state, state, `${this.device.name}: ${JSON.stringify(status)} ${JSON.stringify((await this.device.send('GET', '/api/sync/status')).body)}`)
  }
}
const all: TrialWriter[] = [], zones: string[] = []

function place(name: string) {
  const zone = `${proof ? 'Trial-proof-' + run : env.TRIAL_ZONE ?? 'Trial-' + run}-${name}`
  zones.push(zone)
  return { zone, device: (kind: DeviceKind, name: string = kind, now: string | null = '2027-01-10T10:00:00Z') => new TrialWriter(zone, name, kind, now) }
}
async function begin(name: string, prepare: (mac: TrialWriter) => Promise<void>) {
  const { zone, device } = place(name), mac = device('mac'), phone = device('iphone')
  await prepare(mac)
  await mac.device.turnOn()
  await mac.sync()
  await phone.device.turnOn()
  await phone.sync()
  await same(mac, phone)
  return { zone, device, mac, phone }
}
/** Both until nothing is sent any more. Then every word has to be the same. */
async function settle(...writers: TrialWriter[]) {
  for (let round = 1; ; round++) {
    assert.ok(round < 9, 'still sending')
    let moved = 0
    for (const writer of writers) {
      const { status, calls, merges } = await writer.pass()
      assert.equal(status?.state, 'idle', JSON.stringify([writer.device.name, status, calls]))
      moved += merges + calls.filter(c => c.call === 'save').length
    }
    if (!moved) break
  }
  await same(...writers)
}
/** What the writer presses until nothing is asked any more, as in Settings. */
async function again(w: TrialWriter) {
  for (let i = 0; i < 6; i++) {
    const { status } = await w.pass(), state = status?.state
    if (state === 'ask') assert.equal((await w.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })).status, 200)
    else if (state === 'zoneLost' || state === 'otherLibrary') await w.ask('again', { choice: state === 'zoneLost' ? 'upload' : 'combine' })
    else {
      say(`uploaded again from the ${w.device.name}`, status)
      return assert.equal(state, 'idle')
    }
  }
  raise('end: ' + w.device.name)
}
/** Exactly these paragraphs, on every device, in any order. */
async function pages(day: string, lines: string[], ...writers: TrialWriter[]) {
  for (const writer of writers) assert.deepEqual((await writer.text(day))?.split('\n').filter(Boolean).sort(), lines.slice().sort(), writer.device.name)
}
async function book(texts: string[], ...writers: TrialWriter[]) {
  for (const writer of writers) assert.deepEqual((await writer.chapters()).map(c => c.text), texts, writer.device.name)
}
const remove = (writer: Writer, ...ids: number[]) => writer.book(ten, (project, entry) =>
  restoreChapters(entry, project, project.chapters.filter(c => !ids.some(n => c.id === uuid(n))), writer.device.now))

// Invented writing, always the same.
const WORDS = 'rain harbour lantern bicycle orchard station winter copper river letter window market gravel kitchen thunder ferry shoulder candle meadow engine whistle attic pepper mirror saddle island bakery corridor violin pebble'.split(' ')
function* numbers(seed: number) { for (let x = seed; ;) { x = (x * 1103515245 + 12345) % 2147483648; yield x } }
function prose(count: number, seed: number) {
  const next = numbers(seed), pick = () => WORDS[Math.floor((next.next().value ?? 0) / 65536) % WORDS.length] ?? '', lines: string[] = []
  for (let left = count; left > 0;) {
    const size = Math.min(left, 40 + (next.next().value ?? 0) % 60), words = Array.from({ length: size }, pick)
    lines.push(words.map((w, i) => i % 12 ? w : w[0]?.toUpperCase() + w.slice(1)).join(' ') + '.')
    left -= size
  }
  return lines.join('\n')
}

const scenarios: Record<string, () => Promise<void>> = {
  async account() {
    const { device } = place('account'), mac = device('mac')
    const status = await mac.ask('account')
    say('account', { status })
    assert.equal(status, 'available', 'iCloud is not available for this program')
    say('keychain', await mac.ask('keychain'))
    say('keychain forgotten', await mac.ask('forgetKeychain'))
    say('zones before', await mac.ask('zones'))
    // A zone that was never made.
    say('fetching from a zone that does not exist', await mac.ask('changes'))
    say('saving into it', await mac.ask('save', { records: [{ name: 'day.' + ten, text: '{}' }] }))
    say('looking in it', await mac.ask('look', { names: ['day.' + ten] }))
    say('making it', await mac.ask('makeZone'))
    say('making it again', await mac.ask('makeZone'))
    say('an empty zone', await mac.ask('changes'))
  },

  async first() {
    const { mac, phone } = await begin('first', async mac => {
      await mac.page(nine, () => 'The ferry was late, and nobody minded.')
      mac.device.move('2027-01-10T10:00:00Z')
      await mac.page(ten, () => 'She packed.\nHe slept.')
      await mac.addChapters(ten, ['The bus was late.', 'Rain on the roof.\nSomeone knocked.', 'Morning. Příliš žluťoučký kůň 👨‍👩‍👧‍👦 e\u0301.'])
    })
    say('first upload and first download', { mac: mac.times, phone: phone.times })
    await mac.page(ten, text => text + '\nThen it rained.')
    let sent = await mac.pass(), seen = await phone.pass()
    say('an edit goes out and comes in', { out: short(sent.calls), in: short(seen.calls), text: await phone.text(ten) })
    await pages(ten, ['She packed.', 'He slept.', 'Then it rained.'], mac, phone)
    // How long until the other device can see it? Asked at once, again and again.
    const waits: number[] = []
    for (let i = 0; i < 10; i++) {
      const [from, to] = i % 2 ? [phone, mac] : [mac, phone], line = `Line ${i} of the evening.`
      await from.page(ten, text => text + '\n' + line)
      sent = await from.pass()
      const start = performance.now()
      let tries = 0
      do { seen = await to.pass(); tries++ } while (!(await to.text(ten))?.includes(line) && tries < 50)
      waits.push(Math.round(performance.now() - start))
      assert.ok(tries < 50)
      if (tries > 1) say('it took more than one look', { i, tries })
    }
    say('from the accepted save until the other device has merged it, ms', waits)
    await settle(mac, phone)
  },

  async conflicts() {
    const start = ['The bus was late.', 'Rain on the roof.\nSomeone knocked.\nNobody spoke.', 'Morning.', 'The last page.']
    const { mac, phone } = await begin('conflicts', async mac => {
      await mac.page(ten, () => 'The train was late.\nShe packed.\nHe slept.')
      await mac.addChapters(ten, start)
    })
    const step = async (what: string, change: () => Promise<void>, check: () => Promise<void>) => {
      await change()
      const first = await mac.pass(), second = await phone.pass()
      await settle(mac, phone)
      await check()
      say(what, { mac: short(first.calls), phone: short(second.calls), notes: await phone.notes() })
    }
    await step('the same paragraph on both', async () => {
      await mac.page(ten, text => text.replace('The train', 'The night train'))
      await phone.page(ten, text => text.replace('The train was late.', 'The train never came.'))
    }, () => pages(ten, ['The night train was late.', 'The train never came.', 'She packed.', 'He slept.'], mac, phone))
    await step('the same chapter, different paragraphs', async () => {
      await mac.chapter(ten, uuid(2), text => text.replace('Rain', 'Hail'))
      await phone.chapter(ten, uuid(2), text => text + ' Not even the dog.')
    }, () => book([start[0] ?? '', 'Hail on the roof.\nSomeone knocked.\nNobody spoke. Not even the dog.', 'Morning.', 'The last page.'], mac, phone))
    await step('different chapters', async () => {
      await mac.chapter(ten, uuid(1), text => text + ' Again.')
      await phone.chapter(ten, uuid(3), text => text + ' Grey light.')
    }, () => book(['The bus was late. Again.', 'Hail on the roof.\nSomeone knocked.\nNobody spoke. Not even the dog.', 'Morning. Grey light.', 'The last page.'], mac, phone))
    await step('a paragraph deleted on one and edited on the other', async () => {
      await mac.page(ten, text => text.replace('\nShe packed.', ''), 'deleteByCut')
      await phone.page(ten, text => text.replace('She packed.', 'She packed twice.'))
    }, () => pages(ten, ['The night train was late.', 'The train never came.', 'She packed twice.', 'He slept.'], mac, phone))
    await step('a chapter deleted on one and edited on the other', async () => {
      await remove(mac, 3)
      await phone.chapter(ten, uuid(3), text => text + '\nNobody was there.')
    }, () => book(['The bus was late. Again.', 'Hail on the roof.\nSomeone knocked.\nNobody spoke. Not even the dog.', 'Morning. Grey light.\nNobody was there.', 'The last page.'], mac, phone))
    await step('a chapter deleted and nobody disagrees', () => remove(mac, 4),
      () => book(['The bus was late. Again.', 'Hail on the roof.\nSomeone knocked.\nNobody spoke. Not even the dog.', 'Morning. Grey light.\nNobody was there.'], mac, phone))
    await step('a new chapter on one, another order on the other', async () => {
      await mac.book(ten, (project, entry) => restoreChapters(entry, project, [...project.chapters, { id: uuid(5), title: 'New', text: '' }], mac.device.now))
      await mac.chapter(ten, uuid(5), () => 'A new beginning.')
      await phone.book(ten, project => { project.chapters.reverse() })
    }, async () => {
      const texts = (await mac.chapters()).map(c => c.text)
      assert.deepEqual(texts.filter(text => text !== 'A new beginning.'), ['Morning. Grey light.\nNobody was there.', 'Hail on the roof.\nSomeone knocked.\nNobody spoke. Not even the dog.', 'The bus was late. Again.'])
      assert.ok(texts.includes('A new beginning.'))
      await book(texts, phone)
    })
    await step('icon on one, scene break on the other', async () => {
      await mac.book(ten, project => { project.icon = 'sheep' })
      await phone.book(ten, project => { project.sceneBreak = '👨‍👩‍👧‍👦' })
    }, async () => { for (const w of [mac, phone]) assert.deepEqual((await w.everything()).projects.map(p => [p.icon, p.sceneBreak]), [['sheep', '👨‍👩‍👧‍👦']]) })
    await step('both taken away', () => mac.book(ten, project => { delete project.icon; delete project.sceneBreak }),
      async () => { assert.deepEqual((await phone.everything()).projects.map(p => [p.icon, p.sceneBreak]), [[undefined, undefined]]) })
    await step('a paragraph cut on one device, seen, and put back on the other', async () => {
      await mac.page(ten, text => text.replace('He slept.', '').trimEnd(), 'deleteByCut')
      await mac.sync()
      await phone.sync()
      await phone.page(ten, text => text + '\nHe slept.', 'insertFromPaste')
    }, () => pages(ten, ['The night train was late.', 'The train never came.', 'She packed twice.', 'He slept.'], mac, phone))
    await step('a chapter split on one and a paragraph added on the other', async () => {
      await mac.book(ten, (project, entry) => {
        const chapter = project.chapters.find(c => c.id === uuid(2)) ?? raise('chapter'), next = { id: uuid(6), title: '', text: '' }
        splitChapter(chapter, next, chapter.text.indexOf('Someone'), project, entry)
        project.chapters.splice(project.chapters.indexOf(chapter) + 1, 0, next)
      })
      await phone.page(ten, text => text + '\nThe kettle sang.')
    }, async () => {
      for (const w of [mac, phone]) {
        const text = (await w.chapters()).map(c => c.text).join('\n')
        for (const line of ['Hail on the roof.', 'Someone knocked.', 'Nobody spoke. Not even the dog.']) assert.equal(text.split(line).length, 2, line)
      }
    })
    say('notes', { mac: await mac.notes(), phone: await phone.notes() })
  },

  async together() {
    // Both turn it on in an empty zone at the same moment, each with its own writing.
    const { device } = place('together'), mac = device('mac'), phone = device('iphone'), pad = device('ipad')
    await mac.page(ten, () => 'Written on the Mac.')
    await phone.page(ten, () => 'Written on the phone.')
    await Promise.all([mac, phone].map(w => w.device.turnOn()))
    const first = await Promise.all([mac, phone].map(w => w.pass()))
    say('both start in an empty zone', first.map(p => ({ state: p.status?.state, calls: short(p.calls) })))
    for (const w of [mac, phone]) if ((await w.pass()).status?.state === 'ask')
      assert.equal((await w.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })).status, 200)
    await settle(mac, phone)
    await pages(ten, ['Written on the Mac.', 'Written on the phone.'], mac, phone)
    await pad.device.turnOn()
    const lines = ['Written on the Mac.', 'Written on the phone.'], states: unknown[] = []
    await settle(mac, phone, pad)
    for (let i = 0; i < 12; i++) {
      const some = i % 3 ? [mac, phone, pad] : [mac, phone]
      for (const w of some) {
        const line = `Round ${i} on the ${w.device.name}.`
        await w.page(ten, text => text + '\n' + line)
        lines.push(line)
      }
      const ends = await Promise.all(some.map(w => w.pass()))
      states.push(ends.map(p => [p.status?.state, p.calls.filter(c => c.call === 'save').length, p.calls.filter(c => c.failed).map(c => JSON.stringify(c.failed?.name))].flat().join(' ')))
      await settle(mac, phone, pad)
      await pages(ten, lines, mac, phone, pad)
    }
    say('twelve times at the same moment: state, saves, refusals', states)
  },

  // Three people's worth of random edits, some written offline for a whole
  // evening, some followed by a program that dies. No word is ever typed twice,
  // so each one can be followed. Another run: TRIAL_SEED=7
  async random() {
    const seed = Number(env.TRIAL_SEED ?? 1), next = numbers(seed * 7919), dice = (n: number) => Math.floor((next.next().value ?? 0) / 65536) % n
    const pick = <T>(list: readonly T[]) => list[dice(list.length)] ?? raise('choice')
    let made = 0
    const parts = ['ba', 'ce', 'di', 'fo', 'gu', 'hy', 'ja', 'ke', 'li', 'mo', 'nu', 'pa', 're', 'si', 'to', 'vu', 'wa', 'ze', 'ří', 'žlu', 'öm', 'да', 'νε', 'क']
    const word = () => { let n = made++, text = 'q'; do { text += parts[n % parts.length]; n = Math.floor(n / parts.length) } while (n); return text }
    const line = (count = 2 + dice(9)) => Array.from({ length: count }, word).join(' ')
    const wordsIn = (text: string) => text.match(/[\p{L}\p{M}]+/gu) ?? []
    const { zone, device } = place('random'), people = [device('mac'), device('iphone'), device('ipad')] as const, [mac] = people
    // Every word that was typed, and those somebody took away. `hands` says
    // who changed the same paragraph since all were equal, and `near` who changed
    // the same chapter: one that is deleted here and edited there comes back whole,
    // and one that is split here and edited there may show its second half twice
    // (SPEC 15.3).
    const typed = new Set<string>(), gone = new Set<string>(), hands = new Map<string, Set<string>>(), near = new Map<string, Set<string>>(), whole = new Map<string, string[]>(), halves = new Map<string, string[]>()
    // What somebody took out of a chapter before deleting it comes back with it.
    const cut = new Map<string, string[]>()
    const counts = { edits: 0, passes: 0, died: 0, cutShort: 0, offline: 0, twice: 0, kept: 0 }
    // By its address as well: an empty chapter has no words to know it by.
    const touchChapter = (who: TrialWriter, id: string) => near.set(id, (near.get(id) ?? new Set()).add(who.device.name))
    const touch = (who: TrialWriter, text: string, of = hands) => { for (const w of wordsIn(text)) of.set(w, (of.get(w) ?? new Set()).add(who.device.name)) }
    const noted = (who: TrialWriter, before: string, after: string) => {
      const old = wordsIn(before), now = new Set(wordsIn(after)), was = new Set(old), same = new Set(before.split('\n').filter(l => after.split('\n').includes(l)))
      for (const w of old) if (!now.has(w)) gone.add(w)
      for (const w of now) if (!was.has(w)) typed.add(w)
      for (const text of [before, after]) for (const l of text.split('\n')) if (!same.has(l)) touch(who, l)
      if (before !== after) touch(who, before + '\n' + after, near)
      told.push([who.device.name, before.split('\n').filter(l => !same.has(l)), after.split('\n').filter(l => !same.has(l)), after.split('\n').length])
      counts.edits++
      return after
    }
    // What each edit did this evening, for the moment something looks wrong.
    let told: unknown[] = []
    const change = (text: string) => {
      const lines = text.split('\n'), i = dice(lines.length), words = (lines[i] ?? '').split(' ')
      switch (dice(7)) {
        case 0: case 1: return lines.toSpliced(dice(lines.length + 1), 0, line()).join('\n')
        case 2: return lines.with(i, words.toSpliced(dice(words.length + 1), 0, word()).join(' ')).join('\n')
        case 3: return lines.with(i, words.length > 2 ? words.toSpliced(dice(words.length), 1 + dice(2)).join(' ') : line()).join('\n')
        case 4: return lines.length > 2 ? lines.toSpliced(i, 1).join('\n') : text + '\n' + line()
        case 5: return lines.with(i, words.with(dice(words.length), word()).join(' ')).join('\n')
        default: return [text, line()].filter(Boolean).join('\n')
      }
    }
    const today = (who: TrialWriter) => new Date(who.device.now).toISOString().slice(0, 10)
    const edit = async (who: TrialWriter) => {
      const day = today(who), chapters = await who.chapters(), chapter = pick(chapters), what = dice(14)
      if (what < 5) return who.page(day, text => noted(who, text, change(text)))
      if (what < 9) {
        touchChapter(who, chapter.id)
        return who.chapter(day, chapter.id, text => {
          const next = noted(who, text, change(text)), now = new Set(wordsIn(next)), key = who.device.name + chapter.id
          cut.set(key, [...cut.get(key) ?? [], ...wordsIn(text).filter(w => !now.has(w))])
          return next
        })
      }
      await who.book(day, (project, entry) => {
        const list = project.chapters, a = pick(list), b = pick(list)
        if (what === 9) {
          // One paragraph is cut and pasted into another chapter.
          const text = a.text.split('\n')[0] ?? '', source = { internal: true, ...copiedSource(a, 0, text.length, text) }
          if (a === b || !text || !a.text.includes('\n')) return
          touch(who, text)
          told.push([who.device.name, 'moves', text])
          touch(who, a.text + '\n' + b.text, near)
          for (const { id } of [a, b]) touchChapter(who, id)
          recordManuscriptEdit(entry, project, a, a.text.slice(text.length + 1), who.device.now, 'deleteByCut', '', 0, { start: 0, end: text.length + 1 })
          if (b.text) recordManuscriptEdit(entry, project, b, b.text + '\n', who.device.now, 'insertLineBreak', '\n', 0, { start: b.text.length, end: b.text.length })
          recordManuscriptEdit(entry, project, b, b.text + text, who.device.now, 'insertFromPaste', text, 0, { start: b.text.length, end: b.text.length, ...source })
        } else if (what === 10) restoreChapters(entry, project, list.toSpliced(dice(list.length + 1), 0, { id: crypto.randomUUID(), title: '', text: '' }), who.device.now)
        else if (what === 11 && list.length > 3) {
          touch(who, a.text)
          told.push([who.device.name, 'deletes', a.text.slice(0, 300)])
          touch(who, a.text, near)
          touchChapter(who, a.id)
          for (const w of wordsIn(a.text)) { gone.add(w); whole.set(w, [a.id, ...wordsIn(a.text)]) }
          for (const w of cut.get(who.device.name + a.id) ?? []) whole.set(w, [a.id, ...wordsIn(a.text)])
          restoreChapters(entry, project, list.filter(c => c !== a), who.device.now)
        } else if (what === 12) list.reverse()
        else if (a.text.includes('\n')) {
          touch(who, a.text)
          for (const w of wordsIn(a.text)) halves.set(w, [a.id, ...wordsIn(a.text)])
          told.push([who.device.name, 'splits', a.text.slice(0, 300)])
          touch(who, a.text, near)
          touchChapter(who, a.id)
          const tail = { id: crypto.randomUUID(), title: '', text: '' }
          splitChapter(a, tail, a.text.indexOf('\n') + 1, project, entry)
          list.splice(list.indexOf(a) + 1, 0, tail)
        }
        counts.edits++
      })
    }
    // A long chapter that is gone: the other device asks. Mostly it goes, sometimes it stays.
    const reply = async (who: TrialWriter) => {
      const { question } = (await who.device.send('GET', '/api/sync/status')).body as { question?: { name: string, kind: string } }
      if (!question) return
      const keep = !dice(3)
      say('it asks', { device: who.device.name, ...question, keep })
      if (keep) for (const w of whole.keys()) near.set(w, new Set(['asked', 'kept']))
      assert.equal((await who.device.send('PUT', '/api/sync/apply', { answers: { [question.name]: keep ? 'keep' : 'take' } })).status, 200)
    }
    const pass = async (who: TrialWriter) => {
      counts.passes++
      const how = dice(10)
      let timer: ReturnType<typeof setTimeout> | undefined, killed = false
      if (how < 2) await who.ask('cut', { after: dice(700), how: 'exit' })
      else if (how === 2) await who.ask('cut', { after: dice(300), how: pick(['lost', 'cancel']) })
      // Anywhere at all: while fetching, merging, storing or sending.
      else if (how < 5) { const child = who.device.child; timer = setTimeout(() => { killed = true; child?.kill('SIGKILL') }, dice(1500)) }
      const { status, calls } = await who.pass().catch((error: unknown) => { if (!String(error).includes('stopped')) throw error; return { status: undefined, calls: [] } })
      clearTimeout(timer)
      if (killed) await who.device.stop()
      told.push([who.device.name, 'sync', status?.state])
      if (status?.state === 'ask') return reply(who)
      if (!status) counts.died++
      else if (status.state !== 'idle') counts.cutShort++
      assert.ok(!status || ['idle', 'offline', 'waiting'].includes(status.state), JSON.stringify([who.device.name, status, calls]))
    }
    const all = async (who: TrialWriter) => { const e = await who.everything(); return [...e.entries.map(e => e.text), ...e.projects.flatMap(p => p.chapters.map(c => c.text))].flatMap(wordsIn) }
    const compare = async (who: TrialWriter) => {
      const found = await all(who), there = new Map<string, number>()
      for (const w of found) there.set(w, (there.get(w) ?? 0) + 1)
      const name = who.device.name, disputed = (w: string) => (hands.get(w)?.size ?? 0) > 1 || [whole, halves].some(map => map.get(w)?.some(other => (near.get(other)?.size ?? 0) > 1))
      assert.deepEqual([...typed].filter(w => !gone.has(w) && !there.has(w)), [], name + ' lost words')
      assert.deepEqual([...there.keys()].filter(w => !typed.has(w)), [], name + ' has words nobody typed')
      // Twice, or back after a deletion, only where two devices disagreed.
      const twice = [...there].filter(([, n]) => n > 1).map(([w]) => w), back = [...there.keys()].filter(w => gone.has(w))
      if ([...twice, ...back].some(w => !disputed(w) && !doubled.has(w))) say('this evening', { told, texts: (await who.everything()).projects.flatMap(p => p.chapters.map(c => c.text.slice(0, 1500))), pages: (await who.everything()).entries.map(e => e.text) })
      assert.deepEqual(twice.filter(w => !disputed(w) && !doubled.has(w)), [], name + ' has words twice')
      // Of a word that was there twice, one can go and the other stay.
      assert.deepEqual(back.filter(w => !disputed(w) && !doubled.has(w)), [], name + ' has deleted words')
      return { there, twice, back }
    }
    const doubled = new Set<string>()
    // No two real devices begin a day in the same millisecond. If they do, the
    // two count as one session that a restore has copied.
    const at = (who: TrialWriter, hour: number, evening: number) => Date.UTC(2027, 0, 10 + evening, hour, 0, 0, people.findIndex(p => p === who))

    await mac.page(ten, text => noted(mac, text, [line(), line(), line()].join('\n')))
    await mac.addChapters(ten, Array.from({ length: 5 }, (_, i) => noted(mac, '', Array.from({ length: i ? 6 : 40 }, () => line(i ? 8 : 60)).join('\n'))))
    for (const who of people) { await who.device.turnOn(); await who.sync() }
    await settle(...people)
    for (let evening = 0; evening < 6; evening++) {
      for (const map of [hands, near, whole, halves, cut]) map.clear()
      told = []
      const away = evening % 2 ? people[Math.floor(evening / 2) % 3] : undefined
      for (const who of people) if (who !== away) who.device.move(Math.max(who.device.now, at(who, 18, evening)))
      for (let step = 0; step < 24; step++) {
        const some = people.filter(() => dice(2)).slice(0, 1 + dice(3))
        for (const who of some) for (let n = 1 + dice(3); n; n--) await edit(who)
        const ready = some.filter(who => who !== away)
        counts.offline += some.length - ready.length
        if (dice(3)) await Promise.all(ready.map(pass)); else for (const who of ready) if (dice(2)) await pass(who)
      }
      for (const who of people) who.device.move(Math.max(who.device.now, at(who, 20, evening)))
      // Everybody starts the program again, and nothing is cut short any more.
      for (const who of people) await who.device.stop()
      for (let round = 0; round < 3; round++) for (const who of people) while ((await who.pass()).status?.state === 'ask') await reply(who)
      await settle(...people)
      const [first] = [await compare(mac), await compare(people[1]), await compare(people[2])]
      counts.twice += first.twice.filter(w => !doubled.has(w)).length
      counts.kept += first.back.length
      for (const w of first.twice) doubled.add(w)
      // What came back after a disagreement is there again.
      for (const w of first.back) gone.delete(w)
      say(`evening ${evening + 1}`, { away: away?.device.name, typed: typed.size, there: first.there.size, ...counts, chapters: (await mac.chapters()).length, notes: (await mac.notes()).length })
    }
    // What iCloud itself holds: a device that has never seen anything.
    const last = new TrialWriter(zone, 'new', 'mac', new Date(mac.device.now).toISOString())
    await last.device.turnOn()
    await last.sync()
    await settle(last, ...people)
    const end = await compare(last)
    say('a new device has every word', { seed, typed: typed.size, deleted: gone.size, there: end.there.size, ...counts, summary: await last.ask('summary') })
    assert.equal(end.there.size, typed.size - gone.size)
  },

  async many() {
    const { device } = place('many'), mac = device('mac', 'mac', '2026-03-01T10:00:00Z'), phone = device('iphone')
    const start = performance.now()
    let day = Date.parse('2026-03-01T10:00:00Z')
    const typed = new Map<string, string>()
    for (let i = 0; i < 300; i++, day += 86_400_000) {
      const date = new Date(day).toISOString().slice(0, 10), text = `Day ${i}.\n` + prose(200, i + 1)
      mac.device.move(day)
      await mac.page(date, () => text)
      typed.set(date, text)
    }
    const chapters = Array.from({ length: 30 }, (_, i) => prose(2000, 1000 + i)), today = new Date(day).toISOString().slice(0, 10)
    mac.device.move(day)
    phone.device.move(day)
    await mac.addChapters(today, chapters)
    say('300 days and 60,000 words written, s', Math.round((performance.now() - start) / 1000))
    await mac.device.turnOn()
    const up = await mac.pass()
    say('first upload', { state: up.status?.state, ms: up.ms, calls: short(up.calls) })
    await phone.device.turnOn()
    phone.spent = {}
    const down = await phone.pass()
    say('first download', { state: down.status?.state, ms: down.ms, merges: down.merges, calls: short(down.calls), store: phone.spent })
    const check = async () => {
      for (const w of [mac, phone]) {
        const { entries, projects } = await w.everything()
        for (const [date, text] of typed) assert.equal(entries.find(e => e.date === date)?.text, text, `${w.device.name} ${date}`)
        assert.deepEqual(projects[0]?.chapters.map(c => c.text), chapters)
      }
    }
    await settle(mac, phone)
    await check()
    await phone.chapter(today, uuid(7), text => text + '\nOne line more.')
    chapters[6] += '\nOne line more.'
    const out = await phone.pass(), into = await mac.pass()
    say('one line in a full journal', { out: out.ms, outCalls: short(out.calls), in: into.ms, inCalls: short(into.calls) })
    await settle(mac, phone)
    await check()
    const nothing = await mac.pass()
    say('a pass with nothing to do', { ms: nothing.ms, calls: short(nothing.calls) })
  },

  async halfway() {
    // A first upload in several pieces is stopped again and again, while another device looks.
    const { device } = place('halfway'), mac = device('mac', 'mac', '2026-02-01T10:00:00Z'), phone = device('iphone')
    let day = Date.parse('2026-02-01T10:00:00Z')
    const typed = new Map<string, string>(), seen: unknown[] = []
    for (let i = 0; i < 230; i++, day += 86_400_000) {
      const date = new Date(day).toISOString().slice(0, 10), text = `Day ${i}.\n` + prose(60, i + 500)
      mac.device.move(day)
      await mac.page(date, () => text)
      typed.set(date, text)
    }
    const today = new Date(day).toISOString().slice(0, 10), chapters = Array.from({ length: 12 }, (_, i) => prose(300, 3000 + i))
    mac.device.move(day)
    phone.device.move(day)
    await mac.addChapters(today, chapters)
    await mac.device.turnOn()
    await phone.device.turnOn()
    const look = async (when: string) => {
      const { status, merges } = await phone.pass()
      seen.push({ when, state: status?.state, merges, days: (await phone.everything()).entries.filter(e => e.text).length, held: ((await phone.device.send('GET', '/api/sync/status')).body as Json).held })
    }
    await mac.ask('kill', { at: 'loop.saved' })
    assert.equal(await mac.device.run(), undefined)
    await look('stopped after the first piece was saved')
    await mac.ask('kill', { at: 'loop.accepted' })
    assert.equal(await mac.device.run(), undefined)
    await look('stopped after the second piece was accepted')
    await mac.ask('cut', { how: 'exit', after: 300 })
    await mac.device.run()
    await look('stopped in the middle of the next piece')
    say('the other device meanwhile', seen)
    await settle(mac, phone)
    for (const w of [mac, phone]) {
      const { entries, projects } = await w.everything()
      for (const [date, text] of typed) assert.equal(entries.find(e => e.date === date)?.text, text, `${w.device.name} ${date}`)
      assert.deepEqual(projects[0]?.chapters.map(c => c.text), chapters)
    }
    assert.deepEqual(await phone.notes(), [])
  },

  async answers() {
    const { zone, device } = place('answers'), mac = device('mac'), other = device('iphone')
    await mac.ask('makeZone')
    const save = async (what: string, more: Json, who = mac) => {
      const answer = await who.ask('save', more) as Json
      say(what, answer)
      return answer
    }
    const a = 'day.2027-01-01', b = 'day.2027-01-02', c = 'day.2027-01-03'
    await save('a new record', { records: [{ name: a, bytes: 100 }] })
    await save('creating one that already exists', { records: [{ name: a, bytes: 100 }] })
    await save('the same from another device, with a new one beside it', { records: [{ name: a, bytes: 100 }, { name: b, bytes: 100 }] }, other)
    say('was the new one saved?', await mac.ask('look', { names: [a, b] }))
    await mac.ask('look', { names: [a] })
    await other.ask('look', { names: [a] })
    await save('changed on one device', { records: [{ name: a, bytes: 120, from: 'kept' }] })
    await save('changed on the other from the older version, two new ones beside it', { records: [{ name: b, bytes: 1 }, { name: a, bytes: 130, from: 'kept' }, { name: c, bytes: 1 }] }, other)
    say('nothing of it was saved?', await mac.ask('look', { names: [a, b, c] }))
    await save('not atomic, for comparison', { atomic: false, records: [{ name: b, bytes: 1 }, { name: a, bytes: 130, from: 'kept' }] }, other)
    // Deleted by somebody, then saved from the version we knew.
    await mac.ask('look', { names: [b] })
    await mac.ask('deleteRecord', { name: b })
    await save('saving over a deleted record', { records: [{ name: b, bytes: 5, from: 'kept' }, { name: c, bytes: 1 }] })
    await save('a new record under the name of a deleted one', { records: [{ name: b, bytes: 5 }] })
    say('a name nobody used', await mac.ask('look', { names: ['day.2027-02-02', a] }))
    // A file, then small again without one, from the system fields alone.
    await save('with a file', { records: [{ name: c, text: '@', file: 5000 }] })
    say('as it is there', await other.ask('look', { names: [c] }))
    await save('small again, the file not mentioned', { records: [{ name: c, text: '{}', from: 'kept' }] }, other)
    say('is the file still there?', await mac.ask('look', { names: [c] }))
    await save('small again, and the file set to nil', { records: [{ name: c, text: '{}', file: 'none', from: 'kept' }] })
    say('and now?', await other.ask('look', { names: [c] }))
    say('all changes at once', await mac.ask('changes').then(p => ({ ...(p as Json), token: '…' })))
    for (const question of [{}, { where: 'kind == "day"' }, { where: 'format == 1' }, { where: 'kind == "day"', by: 'kind' }]) {
      const answer = await mac.ask('query', question) as { found?: number, failed?: Json }
      say('is it searchable?', { ...question, found: answer.found, refused: answer.failed?.server })
    }
    say('zone', zone)
  },

  async sizes() {
    const { device } = place('sizes'), mac = device('mac')
    await mac.ask('makeZone')
    let n = 0
    const name = () => `chapter.${uuid(++n)}`
    const save = async (what: string, records: Json[]) => {
      const answer = await mac.ask('save', { records }) as Json
      say(what, answer)
      return !answer.thrown && !answer.refused && !Object.values(answer.each as Json).some(value => typeof value !== 'string')
    }
    for (const kb of [500, 900, 1000, 1024, 1100, 1500]) await save(`one record of ${kb} KB inline`, [{ name: name(), bytes: kb * 1024 }])
    // Between the largest that went and the smallest that didn't.
    let good = 1000 * 1024, bad = 1024 * 1024
    for (let i = 0; i < 6; i++) {
      const size = Math.floor((good + bad) / 2)
      if (await save(`one record of ${size} B inline`, [{ name: name(), bytes: size }])) good = size; else bad = size
    }
    say('the largest record, bytes of text', { good, bad })
    for (const [count, bytes] of [[2, 600], [4, 500], [8, 250], [10, 250], [20, 200], [30, 200], [40, 200], [80, 100]] as const)
      await save(`${count} records of ${bytes} KB, ${count * bytes} KB together`, Array.from({ length: count }, () => ({ name: name(), bytes: bytes * 1024 })))
    for (const count of [200, 400, 401, 450]) await save(`${count} small records`, Array.from({ length: count }, () => ({ name: name(), bytes: 20 })))
    await save('one file of 20 MB', [{ name: name(), text: '@', file: 20 * 1024 * 1024 }])
    await save('200 records, 50 of them with a file of 100 KB', Array.from({ length: 200 }, (_, i) => ({ name: name(), text: '@', ...(i < 50 && { file: 100 * 1024 }) })))
  },

  async large() {
    // One chapter as long as two novels: over 1 MB, which is more than a record holds.
    const { mac, phone } = await begin('large', mac => mac.addChapters(ten, ['Short.', 'Also short.']))
    const text = prose(160_000, 77)
    await mac.chapter(ten, uuid(1), () => text)
    const up = await mac.pass(), down = await phone.pass()
    say('a chapter of 160,000 words', { bytes: text.length, state: [up.status?.state, down.status?.state], up: short(up.calls), upMs: up.ms, down: short(down.calls), downMs: down.ms })
    await phone.chapter(ten, uuid(2), text => text + ' And more.')
    await settle(mac, phone)
    await book([text, 'Also short. And more.'], mac, phone)
    // Almost all of it goes again, so the record is small enough to travel without a file.
    await phone.chapter(ten, uuid(1), () => 'Short again.', 'deleteContentBackward')
    await phone.sync()
    // So much gone at once: the other device asks first.
    assert.equal((await mac.pass()).status?.state, 'ask')
    const { question } = (await mac.device.send('GET', '/api/sync/status')).body as { question: { name: string, kind: string, words?: number } }
    say('it asks', { kind: question.kind, words: question.words })
    await book([text, 'Also short. And more.'], mac)
    assert.equal((await mac.device.send('PUT', '/api/sync/apply', { answers: { [question.name]: 'take' } })).status, 200)
    await settle(phone, mac)
    await book(['Short again.', 'Also short. And more.'], mac, phone)
  },

  async tokens() {
    const { mac, phone } = await begin('tokens', async mac => {
      await mac.page(ten, () => 'She packed.\nHe slept.')
      await mac.addChapters(ten, ['The bus was late.'])
    })
    const page = await mac.ask('changes') as { token: string }
    say('a token', { bytes: atob(page.token).length })
    const { zone, device } = place('tokens2'), other = device('mac')
    await other.ask('makeZone')
    say('a token of another zone', await other.ask('changes', { token: page.token }).then(p => ({ ...(p as Json), zone })))
    // The archive stays whole. The token inside is changed.
    const bytes = Uint8Array.from(atob(page.token), c => c.charCodeAt(0))
    for (const at of [0.3, 0.5, 0.7]) {
      const i = Math.floor(bytes.length * at), broken = bytes.map((byte, k) => k === i ? byte ^ 0x55 : byte)
      try { say(`a token damaged at ${i} of ${bytes.length}`, await mac.ask('changes', { token: btoa(String.fromCharCode(...broken)) })) }
      catch (error) { say(`a token damaged at ${i}: not readable`, String(error)) }
    }
    // The store of a device holds such a token. It fetches everything again, and nothing changes.
    for (const at of [30, 0.5]) {
      const kept = await phone.ask('token') as string, old = Uint8Array.from(atob(kept), c => c.charCodeAt(0)), i = at < 1 ? Math.floor(old.length * at) : at
      await phone.ask('token', { token: btoa(String.fromCharCode(...old.map((byte, k) => k === i ? byte ^ 0x55 : byte))) })
      await mac.page(ten, text => text + `\nToken ${i}.`)
      await mac.sync()
      const { status, calls } = await phone.pass()
      say('a device with a damaged token', { i, status, calls: short(calls) })
    }
    await settle(mac, phone)
    say('how much iCloud holds, without fetching it', { summary: await mac.ask('summary'), calls: short(await mac.calls()) })
  },

  async lost() {
    // Somebody deletes the zone, as "Delete Data from iCloud" does.
    const { mac, phone, device } = await begin('lost', async mac => {
      await mac.page(ten, () => 'She packed.\nHe slept.')
      await mac.addChapters(ten, ['The bus was late.', 'Rain on the roof.'])
    })
    const old = await mac.ask('changes') as { token: string }
    await phone.page(ten, text => text + '\nNever sent before the zone went.')
    await mac.ask('deleteZone')
    say('a zone that is gone, with a token', await mac.ask('changes', { token: old.token }))
    say('without one', await mac.ask('changes'))
    say('a save into it', await mac.ask('save', { records: [{ name: 'day.' + ten, bytes: 5 }] }))
    const seen = [await mac.pass(), await phone.pass()]
    say('both devices notice', seen.map(p => ({ state: p.status?.state, calls: short(p.calls) })))
    for (const p of seen) assert.equal(p.status?.state, 'zoneLost')
    // The writer chooses to upload everything again, on the phone first.
    await again(phone)
    say('the other device now, still paused', (await mac.pass()).status)
    say('the old token in the new zone', await mac.ask('changes', { token: old.token }).then(p => ({ ...(p as Json), names: undefined, tags: undefined })))
    await again(mac)
    await settle(mac, phone)
    await pages(ten, ['She packed.', 'He slept.', 'Never sent before the zone went.'], mac, phone)
    await book(['The bus was late.', 'Rain on the roof.'], mac, phone)
    // A device that only comes back now, and never saw that the zone was gone.
    const pad = device('ipad')
    await pad.device.turnOn()
    await settle(pad, mac)
    await mac.ask('deleteZone')
    await again(mac)
    const late = await pad.pass()
    say('a device that was away while the zone was rebuilt', { state: late.status?.state, calls: short(late.calls) })
    await again(pad)
    await settle(pad, mac)
    await pages(ten, ['She packed.', 'He slept.', 'Never sent before the zone went.'], mac, pad)
    // The Mac's last words are on the phone but not in its pages yet, when the
    // zone goes. The Mac never comes back. So the phone has the only copy.
    for (const why of ['fetched', 'refused'] as const) {
      const { mac, phone, device } = await begin('waiting-' + why, async mac => {
        await mac.page(ten, () => 'She packed.\nHe slept.')
        await mac.addChapters(ten, ['The bus was late.', 'Rain on the roof.'])
      })
      await mac.page(ten, text => text + '\nThe last line from the Mac.')
      await mac.chapter(ten, uuid(2), text => text + ' And hail.')
      await mac.sync()
      await mac.device.stop()
      await phone.chapter(ten, uuid(1), text => text + ' Written on the phone.')
      if (why === 'fetched') {
        await phone.ask('kill', { at: 'loop.fetched' })
        assert.equal(await phone.device.run(), undefined)
      } else {
        phone.device.tamper = () => { throw new MergeFailure(['day.' + ten, 'chapter.' + uuid(2)]) }
        await phone.pass()
        phone.device.tamper = undefined
      }
      const { ready, held } = (await phone.device.send('GET', '/api/sync/status')).body as Json
      assert.ok(why === 'fetched' ? ready : (held as Json).refused, JSON.stringify({ ready, held }))
      await pages(ten, ['She packed.', 'He slept.'], phone)
      await phone.ask('deleteZone')
      const { status } = await phone.pass()
      say('the zone goes while something waits here', { why, ready, held, state: status?.state })
      assert.equal(status?.state, 'zoneLost')
      await again(phone)
      const pad = device('ipad')
      await pad.device.turnOn()
      await settle(phone, pad)
      await pages(ten, ['She packed.', 'He slept.', 'The last line from the Mac.'], phone, pad)
      await book(['The bus was late. Written on the phone.', 'Rain on the roof. And hail.'], phone, pad)
    }
  },

  async reset() {
    // Nobody can reset an account's security for a test, so the devices only
    // hear that answer. The deletion after it is a real one, of this run's zone.
    const { mac, phone, zone } = await begin('reset', async mac => {
      await mac.page(ten, () => 'She packed.\nHe slept.')
      await mac.addChapters(ten, ['The bus was late.', 'Rain on the roof.'])
    })
    const zones = async () => (await mac.ask('zones') as string[]).includes(zone), count = (calls: Call[], call: string) => calls.filter(c => c.call === call).length
    const press = async (w: TrialWriter) => {
      await w.calls()
      let error = ''
      try { await w.ask('again', { choice: 'upload' }) } catch (e) { error = String(e) }
      return { calls: await w.calls(), error }
    }
    // Every answer is a good one, so nothing is deleted, whatever this device thinks.
    await mac.ask('pause', { reason: 'zoneLost' })
    const fine = await press(mac)
    say('pressed while iCloud is well', { calls: short(fine.calls), error: fine.error })
    assert.deepEqual([count(fine.calls, 'delete'), fine.error], [0, ''])
    assert.equal((await mac.ask('changes') as { names: string[] }).names.includes('day.' + ten), true)
    await again(mac)
    await again(phone)
    await settle(mac, phone)
    // Reset. Both have something that iCloud never got.
    await mac.page(ten, text => text + '\nOnly on the Mac.')
    await phone.chapter(ten, uuid(1), text => text + '\nOnly on the phone.')
    for (const w of [mac, phone]) {
      await w.ask('pretendReset')
      const { status, calls } = await w.pass()
      say(`${w.device.name} hears of a reset`, { state: status?.state, calls: short(calls) })
      assert.equal(status?.state, 'zoneLost')
    }
    assert.ok(await zones())
    const first = await press(mac)
    say('Upload it again, on the Mac', { calls: short(first.calls), error: first.error })
    assert.deepEqual([count(first.calls, 'delete'), first.error], [1, ''])
    await mac.sync()
    assert.equal((await mac.ask('changes') as { names: string[] }).names.includes('day.' + ten), true)
    // The phone still hears the old answer, and deletes what the Mac has just sent.
    const second = await press(phone)
    say('Upload it again, on the phone, which deletes the Mac’s new copy', { calls: short(second.calls), error: second.error })
    assert.deepEqual([count(second.calls, 'delete'), second.error], [1, ''])
    assert.deepEqual((await phone.ask('changes') as { names: string[] }).names, [])
    const seen = await mac.pass()
    say('the Mac notices', { state: seen.status?.state, calls: short(seen.calls) })
    assert.equal(seen.status?.state, 'zoneLost')
    await again(phone)
    await again(mac)
    await settle(mac, phone)
    const all = async () => {
      await pages(ten, ['She packed.', 'He slept.', 'Only on the Mac.'], mac, phone)
      await book(['The bus was late.\nOnly on the phone.', 'Rain on the roof.'], mac, phone)
    }
    await all()
    // Deleted, and the answer got lost. The next look finds no zone, so nothing is deleted twice.
    await mac.ask('pretendReset', { losesAnswer: true })
    assert.equal((await mac.pass()).status?.state, 'zoneLost')
    const lost = await press(mac)
    say('the answer to the deletion is lost', { calls: short(lost.calls), error: lost.error })
    assert.match(lost.error, /noReply/)
    assert.equal(await zones(), false)
    say('what Apple says about it now', { changes: await mac.ask('changes'), delete: await mac.ask('deleteOwnZone') })
    const next = await press(mac)
    say('pressed once more', { calls: short(next.calls), error: next.error })
    assert.deepEqual([count(next.calls, 'delete'), next.error], [0, ''])
    await again(mac)
    await again(phone)
    await settle(mac, phone)
    await all()
  },

  async remade() {
    // The zone is deleted while sync is off here. Turning it on makes an empty
    // one, and nothing here may count as sent because of that.
    const { mac, phone, device } = await begin('remade', async mac => {
      await mac.page(ten, () => 'She packed.\nHe slept.')
      await mac.addChapters(ten, ['The bus was late.', 'Rain on the roof.'])
    })
    await mac.ask('disable')
    await mac.ask('deleteZone')
    await mac.device.turnOn()
    for (const w of [mac, phone]) {
      const { status, calls } = await w.pass()
      say(`${w.device.name} finds an empty zone`, { state: status?.state, calls: short(calls), summary: await w.ask('summary') })
      assert.equal(status?.state, 'zoneLost')
    }
    await mac.ask('makeZone')
    await mac.ask('restart', { library: crypto.randomUUID(), account: await mac.ask('accountHash') })
    await mac.sync()
    const pad = device('ipad')
    await pad.device.turnOn()
    await settle(mac, pad)
    await pages(ten, ['She packed.', 'He slept.'], mac, pad)
    await book(['The bus was late.', 'Rain on the roof.'], mac, pad)
  },

  async schema() {
    // What Development says about the fields, without a token for Apple's tools.
    const { device } = place('schema'), mac = device('mac')
    await mac.ask('makeZone')
    const refused = await mac.ask('types') as Record<string, Json>
    for (const [field, answer] of Object.entries(refused)) say(field, answer.server ?? answer.text ?? answer)
    for (const where of ['TRUEPREDICATE', 'kind == "day"', 'format == 1']) say(where, await mac.ask('query', { where }).then(a => (a as { failed?: Json }).failed?.server ?? a))
    for (const by of ['kind', 'format', 'modificationDate', 'creationDate']) say('sorted by ' + by, await mac.ask('query', { where: 'kind == "day"', by }).then(a => (a as { failed?: Json }).failed?.server ?? a))
  },

  async cut() {
    const { mac, phone } = await begin('cut', async mac => {
      await mac.page(ten, () => 'She packed.')
      await mac.addChapters(ten, ['The bus was late.', prose(3000, 5)])
    })
    const lines = ['She packed.'], chapter = [prose(3000, 5)], ends: unknown[] = []
    let i = 0
    for (const [how, after] of [['exit', 0], ['exit', 30], ['exit', 80], ['exit', 150], ['exit', 250], ['exit', 400], ['exit', 700], ['lost', 0], ['cancel', 0], ['cancel', 60], ['cancel', 200], ['cancel', 400]] as const) {
      const line = `Cut number ${++i}.`
      await phone.page(ten, text => text + '\n' + line)
      await phone.chapter(ten, uuid(2), text => text + '\n' + line)
      lines.push(line)
      chapter.push(line)
      await phone.ask('cut', { how, after })
      const { status, calls } = await phone.pass()
      // Did it arrive although the answer didn't?
      const arrived = (await mac.pass()).merges > 0
      // Every other time he goes on writing before the next try.
      if (i % 2) {
        await phone.page(ten, text => text.replace(line, line + ' And on.'))
        lines[lines.length - 1] += ' And on.'
      }
      await phone.device.stop()
      await settle(phone, mac)
      await pages(ten, lines, mac, phone)
      await book(['The bus was late.', chapter.join('\n')], mac, phone)
      ends.push({ how, after, state: status?.state ?? 'stopped', arrived, calls: short(calls).slice(0, 4) })
    }
    say('a save that was cut off', ends)
    say('notes', { mac: await mac.notes(), phone: await phone.notes() })
  },

  async live() {
    // The app's own runner decides when to sync, on both, by the real clock.
    const { device } = place('live'), mac = device('mac', 'mac', null), phone = device('iphone', 'iphone', null)
    const today = new Date().toISOString().slice(0, 10)
    await mac.page(today, () => 'Written before.')
    say('turned on', await mac.ask('perform', { action: 'enable' }))
    await mac.ask('live', { seconds: 5 })
    say('turned on', await phone.ask('perform', { action: 'enable' }))
    await phone.ask('live', { seconds: 5 })
    assert.equal(await phone.text(today), 'Written before.')
    const waits: number[] = []
    for (let i = 0; i < 3; i++) {
      const line = `Live line ${i}.`, start = performance.now()
      await mac.page(today, text => text + '\n' + line)
      let seen = 0, over = false
      const there = (async () => { while (!over) await mac.ask('live', { seconds: 1 }) })()
      while (!seen && performance.now() - start < 180_000) {
        await phone.ask('live', { seconds: 1 })
        if ((await phone.text(today))?.includes(line)) seen = performance.now() - start
      }
      over = true
      await there
      assert.ok(seen, 'never arrived')
      waits.push(Math.round(seen / 1000))
    }
    say('from the last key until it is on the other device, s', waits)
    // Both write at the same time, and both runners send when they like.
    const lines = ['Written before.', 'Live line 0.', 'Live line 1.', 'Live line 2.']
    for (let i = 0; i < 6; i++) {
      for (const w of [mac, phone]) {
        const line = `Both, ${i}, on the ${w.device.name}.`
        await w.page(today, text => text + '\n' + line)
        lines.push(line)
      }
      await Promise.all([mac, phone].map(w => w.ask('live', { seconds: 12 })))
    }
    await Promise.all([mac, phone].map(w => w.ask('live', { seconds: 75 })))
    await Promise.all([mac, phone].map(w => w.ask('live', { seconds: 65 })))
    await pages(today, lines, mac, phone)
    await same(mac, phone)
    say('status', (await phone.device.send('GET', '/api/sync/status')).body)
    for (const w of [mac, phone]) await w.ask('forgetKeychain')
  },
}

const wanted = argv.slice(2), names = wanted.length ? wanted : proof ? proven : Object.keys(scenarios)
if (proof) for (const name of names) if (!proven.includes(name)) raise('proof called ' + name + ', only ' + proven.join(', '))
let failed = 0
for (const name of names) {
  const start = performance.now()
  say(`== ${name}`)
  try { await (scenarios[name] ?? raise('scenario ' + name))() } catch (error) {
    failed++
    // Whole books would come with it.
    say(`${name} FAILED`, (error instanceof Error ? error.stack ?? '' : String(error)).split('\n').map(line => line.slice(0, 200)).slice(0, 60).join('\n'))
  }
  for (const writer of all.splice(0)) await writer.device.stop()
  say(`== ${name} took ${Math.round((performance.now() - start) / 1000)} s`)
  if (failed && (proof || name === 'account')) break
}
// Everything that was sent, also what replaced something.
const sent = globSync([join(base, '*', '*.log')]).flatMap(file => readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Call)).filter(c => c.call === 'save')
say('sent in all', { saves: sent.length, records: sent.reduce((n, c) => n + (c.records ?? 0), 0), bytes: sent.reduce((n, c) => n + (c.inline ?? 0) + (c.fileBytes ?? 0), 0) })
if (!env.TRIAL_KEEP) {
  const cleaner = place('clean').device('mac')
  for (const zone of zones) try { await cleaner.ask('deleteZone', { zone }) } catch (error) { say('zone not removed', { zone, error: String(error) }) }
  const left = await cleaner.ask('zones') as string[]
  say('zones left', left)
  if (zones.some(zone => left.includes(zone))) failed++
  await cleaner.device.stop()
  rmSync(base, { recursive: true, force: true })
}
say(failed ? `${failed} failed` : 'all passed', report)
exit(failed ? 1 : 0)
