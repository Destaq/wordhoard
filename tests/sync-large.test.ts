// The first sync of a journal that is years old: 400 pages, six manuscripts,
// one of them of 200,000 words, with versions, badges, a goal and icons.
// Everything in it is invented.
import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { blankEntry, recordEdit, recordManuscriptEdit, restoreChapters, trackProjects } from '../src/journal.ts'
import type { Entry, Project } from '../src/types.ts'
import { SyncDevice, skip, world } from './sync-devices.ts'
import { readAll } from './sync-page.ts'
import { quiet, raise, same, uuid, Writer } from './sync-writer.ts'

const WORDS = 'rain harbour lantern bicycle orchard station winter copper river letter window market gravel kitchen thunder ferry shoulder candle meadow engine whistle attic pepper mirror saddle island bakery corridor violin pebble'.split(' ')
/** Invented words, the same every time. A line has about 60 of them. */
function prose(count: number, seed: number) {
  let n = seed * 7919 + 13
  const words = Array.from({ length: count }, (_, i) => {
    n = (n * 48271) % 2147483647
    return (WORDS[n % WORDS.length] ?? '') + (i % 60 === 59 ? '.\n' : i % 12 === 11 ? '.' : '')
  })
  return words.join(' ').replaceAll('\n ', '\n')
}
const start = Date.parse('2025-12-01T10:00:00Z'), dayLength = 86_400_000, DAYS = 400
const iso = (time: number) => new Date(time).toISOString().slice(0, 10), days = Array.from({ length: DAYS }, (_, i) => iso(start + i * dayLength)), last = days[DAYS - 1] ?? ''
const books = [1, 2, 3, 4, 5, 6].map(n => `64f81d73-dff9-4442-8ab3-60913d25cb0${n}`), sizes = [[40, 5000], [12, 800], [10, 700], [6, 500], [3, 400], [1, 300]] as const
const earned = { streak: '2026-01-07', 'words-100k': '2026-05-02' }

async function put(device: SyncDevice, path: string, body: object) {
  const reply = await device.send('PUT', path, body)
  assert.equal(reply.status, 200, path + JSON.stringify(reply.body).slice(0, 300))
  return reply.body
}
/** Written as the page does it, one save after another, so there are versions. */
async function write(device: SyncDevice) {
  await put(device, '/api/settings', { goal: 500 })
  await put(device, '/api/badges', { earned })
  const projects: Project[] = [], entry = blankEntry(days[0] ?? '')
  for (const [n, [count, size]] of sizes.entries()) {
    const id = books[n] ?? '', first = { id: uuid(n * 100 + 1), title: '', text: '' }
    let project: Project = { id, title: 'Manuscript ' + (n + 1), kind: n === 4 ? 'story' : 'book', archived: n === 5, revision: 0, updatedAt: 0, chapters: [first], icon: n ? 'feather' : 'anchor' }
    trackProjects(entry, [project])
    restoreChapters(entry, project, Array.from({ length: count }, (_, i) => ({ id: uuid(n * 100 + i + 1), title: 'Chapter ' + (i + 1), text: prose(size, n * 100 + i) })), device.now)
    const saved = await put(device, '/api/projects/' + id, { ...project, activity: entry, editedChapters: project.chapters.map(c => c.id) }) as Partial<Project & { activity: Entry }>
    project = { ...project, revision: saved.revision ?? raise('revision'), updatedAt: saved.updatedAt ?? 0 }
    Object.assign(entry, { revision: saved.activity?.revision ?? raise('activity'), updatedAt: saved.activity?.updatedAt })
    projects.push(project)
  }
  for (const [i, day] of days.entries()) {
    if (!i) continue
    device.move(start + i * dayLength)
    const page = blankEntry(day)
    trackProjects(page, projects)
    for (const part of [prose(150, i + 5000), prose(200, i + 6000)]) {
      const before = page.text, text = (before ? before + '\n' : '') + part
      device.move(device.now + 700_000)
      recordEdit(page, text, device.now, 0, 'insertText', text.slice(before.length), { start: before.length, end: before.length })
      const saved = await put(device, '/api/entries/' + day, page) as Partial<Entry>
      Object.assign(page, { revision: saved.revision ?? raise('revision'), updatedAt: saved.updatedAt })
    }
    // Now and then a sentence in the large manuscript, and a whole copy of it among the versions.
    if (i % 10) continue
    const project = projects[0] ?? raise('project'), chapter = project.chapters[i / 10 % 40] ?? raise('chapter'), text = chapter.text + `\nThe ferry was late on day ${i}.`
    device.move(device.now + 20_000)
    recordManuscriptEdit(page, project, chapter, text, device.now, 'insertText', text.slice(chapter.text.length), 0, { start: chapter.text.length, end: chapter.text.length })
    const saved = await put(device, '/api/projects/' + project.id, { ...project, activity: page, editedChapters: [chapter.id] }) as Partial<Project>
    projects[0] = { ...project, revision: saved.revision ?? raise('revision'), updatedAt: saved.updatedAt ?? 0 }
  }
}
type Json = Record<string, unknown>
interface Stored { envelope: string, deleted?: boolean }
const inCloud = (folder: string) => (JSON.parse(readFileSync(join(folder, 'cloud.json'), 'utf8')) as { records: Record<string, Stored> }).records
const status = async (w: Writer) => (await w.device.send('GET', '/api/sync/status')).body as Json & { state: string, waiting?: number, lastSent?: number, lastReceived?: number, alone?: boolean, copy?: string }
/** What the writer would miss: text, titles, order, icons. Taken from the journal itself. */
const writing = async (device: SyncDevice) => {
  const { entries, projects } = await readAll(device.send)
  return JSON.stringify([entries.filter(e => e.text).map(e => [e.date, e.title, e.text]).sort(), projects.map(p => [p.id, p.title, p.kind, p.archived, p.icon, p.chapters.map(c => [c.id, c.title, c.text])]).sort()])
}

test('the first sync of a large journal: a copy first, true progress, and nothing lost on the way', { skip }, async t => {
  const place = world(t), device = place.device('mac', 'mac', new Date(start).toISOString()), mac = new Writer(device), said: Json = {}
  const time = async <T>(what: string, run: () => Promise<T>) => {
    const begun = performance.now(), result = await run()
    said[what] = Math.round(performance.now() - begun)
    return result
  }
  await time('written', () => write(device))
  const before = await writing(device), whole = JSON.stringify((await device.send('GET', '/api/backup')).body), text = JSON.parse(before) as [unknown[], unknown[]]
  assert.deepEqual([text[0].length, text[1].length], [DAYS - 1, 6])

  // 1. The copy is there, whole, before iCloud has anything.
  await time('copy and turning on', () => device.turnOn())
  assert.deepEqual(inCloud(place.cloud), {})
  const folder = join(device.home, 'backups'), names = globSync([join(folder, 'before-icloud*')]).map(file => file.slice(folder.length + 1))
  assert.deepEqual(names, [`before-icloud-${last}.json.gz`])
  const file = join(folder, names[0] ?? ''), packed = readFileSync(file), copy = new TextDecoder().decode(gunzipSync(packed))
  assert.ok((await status(mac)).copy?.endsWith('/backups/' + (names[0] ?? '')))
  assert.equal((statSync(file, { throwIfNoEntry: false })?.mode ?? 0) & 0o777, 0o600)
  assert.deepEqual(JSON.parse(copy), JSON.parse(whole))
  const inside = JSON.parse(copy) as Record<string, unknown[]>
  Object.assign(said, { copyMB: Math.round(copy.length / 1e5) / 10, packedMB: Math.round(packed.length / 1e5) / 10, versions: [inside.revisions?.length, inside.projectRevisions?.length] })
  assert.ok((inside.revisions?.length ?? 0) >= DAYS - 1 && (inside.projectRevisions?.length ?? 0) > 20)

  // 2. Stopped again and again: the program ends, the network goes, iCloud is
  // full, the account is signed out. Not one word is lost, and it never says
  // it is done before it is.
  const phase = async (what: string) => {
    const now = await status(mac), records = inCloud(place.cloud)
    const missing = days.slice(1).filter(day => !records['day.' + day]).length + books.filter(id => !records['book.' + id]).length
    // Settings says "Up to date" only once something was sent or received, and nothing waits.
    if (missing) assert.ok(now.state !== 'idle' || (now.waiting ?? 0) >= missing || !now.lastSent && !now.lastReceived, `${what}: ${missing} missing, and it says ${JSON.stringify(now)}`)
    assert.equal(await writing(device), before, what)
    return { missing, now }
  }
  const seen: unknown[] = []
  for (const at of ['loop.page', 'loop.fetched', 'outgoing', 'loop.written', 'loop.saved', 'accepted', 'loop.accepted']) {
    await device.ask('kill', { at, n: at === 'loop.saved' ? 2 : 1 })
    assert.equal(await device.run(), undefined, at)
    seen.push([at, (await phase('killed at ' + at)).missing])
  }
  for (const [kind, state] of [['offline', 'offline'], ['full', 'full'], ['signedOut', 'signedOut'], ['noReply', undefined], ['lost', undefined]] as const) {
    place.write('faults', [{ call: 'save', kind }])
    const said = await device.run()
    if (state) assert.equal(said?.state, state, kind)
    seen.push([kind, (await phase(kind)).missing])
    // The lid was closed for a night.
    device.move(device.now + 8 * 3_600_000)
    if (state === 'signedOut') await device.ask('resume')
  }
  said.stops = seen
  await time('rest of the upload', () => mac.sync())
  const done = await phase('done')
  assert.deepEqual([done.missing, done.now.waiting, done.now.state, done.now.alone], [0, 0, 'idle', true])
  // The versions and the copy stay on this Mac.
  assert.deepEqual(readFileSync(file), packed)

  // 3. An iPhone with nothing on it gets all of it, also with a stop on the way.
  const phone = new Writer(place.device('phone', 'iphone', new Date(device.now).toISOString()))
  await phone.device.turnOn()
  await phone.device.ask('kill', { at: 'receive.items', n: 2 })
  await phone.device.run()
  await phone.device.ask('kill', { at: 'apply.documents', n: 1 })
  await phone.device.run()
  await time('download', () => phone.sync())
  assert.equal((await status(phone)).question, undefined)
  assert.equal(await writing(phone.device), before)
  const { goal, earned: badges } = (await phone.device.send('GET', '/api/settings')).body as Json
  assert.deepEqual([goal, badges], [500, earned])
  await quiet(mac, phone)
  await same(mac, phone)
  // The iPhone has written nothing so far, so the Mac can't know of it. One line is enough.
  assert.deepEqual([(await status(mac)).alone, (await status(phone)).alone], [true, undefined])
  await phone.page(last, text => text + '\nThe ferry came at last.')
  await quiet(phone, mac)
  await same(mac, phone)
  assert.equal((await status(mac)).alone, undefined)
  const after = await writing(device)
  assert.notEqual(after, before)

  // 4. The copy alone brings everything back, in an app without sync.
  const again = place.device('again', 'mac', new Date(device.now).toISOString())
  again.args = ['--clock', again.clock]
  assert.ok(!existsSync(again.home))
  assert.equal((await again.send('POST', '/api/import', JSON.parse(copy))).status, 200)
  assert.equal(await writing(again), before)
  t.diagnostic(JSON.stringify(said))
})
