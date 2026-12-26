// Devices that all have writing of their own turn sync on in any order, with
// clocks apart, stops, faults and words typed on the way. No word is lost, no
// line stands twice in one document, and "up to date" is only said when it is so.
//   SYNC_FROM=5000 SYNC_RUNS=300 node --test tests/sync-joining-random.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import test from 'node:test'
import { randomSource } from './credit-seeds.ts'
import { skip, world } from './sync-devices.ts'
import { raise, uuid, Writer } from './sync-writer.ts'

const from = Number(env.SYNC_FROM ?? 1), runs = Number(env.SYNC_RUNS ?? 12), hour = 3_600_000, noon = Date.parse('2027-01-10T10:00:00Z')
const stops = ['enable', 'receive.items', 'receive.token', 'sort', 'loop.page', 'loop.fetched', 'loop.combined', 'apply.checked', 'apply.closed', 'apply.copied', 'apply.documents',
  'apply.settled', 'apply.end', 'outgoing', 'loop.written', 'loop.saved', 'accepted', 'loop.accepted']
const saves = ['lost', 'never', 'late', 'ghost', 'noReply', 'tooLarge', 'full', 'signedOut', 'retry']
const wordsIn = (text: string) => text.match(/w\d+/g) ?? [], missing = (from: Iterable<string>, words: ReadonlySet<string>) => [...from].filter(word => !words.has(word))
interface Status { state: string, waiting: number, ready: number, held: object, stopped?: object, rejected?: object, unsent?: boolean, lastSent?: number, lastReceived?: number, question?: { kind: string, name: string, date: string } }

async function play(seed: number, ends: (() => unknown)[]) {
  const random = randomSource(seed), pick = <T>(list: readonly T[]) => list[random() % list.length] as T, log: string[] = [], written = new Set<string>()
  const place = world({ after: end => { ends.push(end as () => unknown) } }), today = (w: Writer) => new Date(w.device.now).toISOString().slice(0, 10)
  const line = () => Array.from({ length: 1 + random() % 4 }, () => { const word = 'w' + (written.size + 1); written.add(word); return word }).join(' ')
  const people = (['mac', 'iphone', 'ipad'] as const).slice(0, 2 + random() % 2).map((kind, i) =>
    new Writer(place.device(kind, kind, new Date(noon + (i && (random() % 3 ? (random() % 7200 - 3600) * 1000 : (random() % 40 - 20) * hour))).toISOString())))
  const [mac = raise('Mac')] = people, on = new Set<Writer>()
  const type = async (w: Writer) => {
    const add = (text: string) => text ? text.split('\n').toSpliced(random() % (text.split('\n').length + 1), 0, line()).join('\n') : line()
    const chapters = await w.chapters()
    if (chapters.length && random() % 2) await w.chapter(today(w), pick(chapters).id, add)
    else await w.page(today(w), add)
  }
  const texts = async (w: Writer) => { const { entries, projects } = await w.everything(); return [...entries.map(e => e.text), ...projects.flatMap(p => p.chapters.map(c => c.text))] }
  const inCloud = () => Object.entries((JSON.parse(readFileSync(join(place.cloud, 'cloud.json'), 'utf8')) as { records: Record<string, { envelope?: string }> }).records).flatMap(([name, { envelope }]) => {
    const body = envelope && /^(day|chapter)/.test(name) ? (JSON.parse(envelope) as { body: { gone?: boolean, text?: string } }).body : undefined
    return body && !body.gone ? wordsIn(body.text ?? '') : []
  })
  const status = async (w: Writer) => (await w.device.send('GET', '/api/sync/status')).body as unknown as Status
  async function pass(w: Writer, calm = false) {
    const device = w.device.name, faults = calm ? [] : Array.from({ length: random() % 3 }, () => random() % 4 ? { device, call: 'save', kind: pick(saves) } :
      { device, call: 'changes', ...pick([{ kind: 'slow', data: { size: 1 + random() % 4 } }, { kind: 'offline' }, { kind: 'tokenExpired' }]) })
    const stop = !calm && random() % 3 === 0 ? pick(stops) : undefined
    place.write('faults', faults)
    if (stop) await w.device.ask('kill', { at: stop, n: 1 + random() % 3 })
    const state = (await w.device.run('manual'))?.state
    log.push(`${device} ${faults.map(f => f.kind).join()} ${stop ?? ''} ${state ?? 'stopped'}`)
    place.write('faults', [])
    if (!state) return
    await w.device.ask('kill', { at: 'none', n: 1 })
    const now = await status(w)
    if (state === 'idle' && now.state === 'idle' && !now.waiting && !now.ready && !now.unsent && !now.stopped && !now.rejected && !Object.keys(now.held).length && (now.lastSent ?? now.lastReceived)) {
      const there = new Set(inCloud()), here = new Set((await texts(w)).flatMap(wordsIn))
      assert.deepEqual([missing(here, there), missing(there, here)], [[], []], device + ' says it is up to date')
    }
    return state
  }
  try {
    // What each has written before.
    for (let i = random() % 3; i >= 0; i--) { mac.device.move(noon - (i + 1) * 24 * hour); await mac.page(today(mac), line) }
    mac.device.move(noon)
    await type(mac)
    if (random() % 4) await mac.addChapters(today(mac), Array.from({ length: 1 + random() % 3 }, () => line() + '\n' + line()))
    for (const [i, w] of people.entries()) if (i) {
      const how = pick(['nothing', 'a page', 'the same names', 'another manuscript', 'a backup'])
      log.push(`${w.device.name} has ${how}`)
      if (how === 'another manuscript') await w.book(today(w), p => { p.title = 'Other'; for (const c of p.chapters) c.id = uuid(990 + i) }, uuid(980 + i))
      if (how === 'a backup') {
        const { entries, projects, dayDrafts } = (await mac.device.send('GET', '/api/backup')).body
        assert.equal((await w.device.send('POST', '/api/import', { version: 2, entries, projects, dayDrafts })).status, 200)
      }
      if (how !== 'nothing') await type(w)
      if (how === 'the same names') await w.addChapters(today(w), [line()])
    }
    for (let step = 0; step < 26; step++) {
      const w = pick(people), what = random() % 12
      if (what < 3) { log.push(w.device.name + ' writes'); await type(w) }
      else if (what === 3) { if (on.delete(w)) await w.device.ask('disable') }
      else if (what === 4) await w.device.ask('late')
      else if (what === 5) w.device.move(w.device.now + random() % 5 * hour)
      else if (!on.has(w)) { log.push(w.device.name + ' turns it on'); await w.device.turnOn(); on.add(w) }
      else if (await pass(w) === 'ask' && random() % 2 && (await status(w)).question?.kind === 'first') await w.device.send('PUT', '/api/sync/apply', { answers: { first: 'combine' } })
    }
    // Then all is calm, and everybody combines and keeps.
    const latest = Math.max(...people.map(w => w.device.now))
    for (const w of people) { await w.device.stop(); w.device.move(latest); await w.device.turnOn() }
    for (let round = 0, same = 0, before = ''; same < 2; round++) {
      assert.ok(round < 15, 'still sending')
      for (const w of people) while (await pass(w, true) === 'ask') {
        const { kind = '', name = '', date = '' } = (await status(w)).question ?? {}
        await w.device.send('PUT', '/api/sync/apply', { answers: kind === 'first' ? { first: 'combine' } : kind === 'clock' ? { bring: date } : { [name]: 'keep' } })
      }
      const now = readFileSync(join(place.cloud, 'cloud.json'), 'utf8')
      if (now === before) { same++; for (const w of people) w.device.move(w.device.now + 24 * hour) }
      before = now
    }
    const all = await Promise.all(people.map(texts))
    for (const list of all) {
      assert.deepEqual(missing(written, new Set(list.flatMap(wordsIn))), [], 'lost')
      for (const text of list) assert.equal(new Set(wordsIn(text)).size, wordsIn(text).length, 'twice in one document: ' + text)
      assert.deepEqual(list.toSorted(), all[0]?.toSorted())
    }
  } catch (error) { throw Error(`seed ${seed}: ${(error as Error).message}\n${log.join(', ')}`, { cause: error }) }
}

test('devices with writing of their own join in any order, and no word is lost', { skip }, async () => {
  for (let seed = from; seed < from + runs; seed++) {
    const ends: (() => unknown)[] = []
    try { await play(seed, ends) } finally { for (const end of ends) await end() }
  }
})
