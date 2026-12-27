// Random writing in which the devices often make the very same change: a paragraph
// moved or deleted here, and then there as well, taken back or not, while saves get
// lost, arrive late or are cut off, and the clocks differ by hours. In the last
// kind, older copies of a journal are put back as well. The other random tests
// hardly ever do the same thing twice. A longer run:
//   SYNC_RUNS=200 SYNC_FROM=1 SYNC_DEVICES=3 SYNC_ONLY=moves node --test tests/sync-same-random.test.ts
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import test, { type TestContext } from 'node:test'
import { recordEdit, recordManuscriptEdit } from '../src/journal.ts'
import { copiedSource } from '../src/origins.ts'
import type { Chapter, Entry, Project } from '../src/types.ts'
import { randomSource } from './credit-seeds.ts'
import { copyHome, skip, world } from './sync-devices.ts'
import { quiet, Writer } from './sync-writer.ts'

const from = Number(env.SYNC_FROM ?? 1), runs = Number(env.SYNC_RUNS ?? 2), devices = Number(env.SYNC_DEVICES ?? 0), only = env.SYNC_ONLY
const day = '2027-01-10', wordsIn = (text: string) => text.match(/w\d+/g) ?? []
const points = ['receive.items', 'receive.token', 'sort', 'apply.closed', 'apply.copied', 'apply.documents', 'apply.settled', 'apply.end', 'outgoing', 'loop.written', 'loop.saved', 'accepted', 'loop.accepted']
type Doc = Entry | Chapter
type Op = { kind: 'cut' | 'move', line: string, to: number }
const tally: Record<string, number> = {}, note = (what: string) => { tally[what] = (tally[what] ?? 0) + 1 }

async function play(t: Pick<TestContext, 'after'>, seed: number, count: number, length: number, mode: string) {
  const random = randomSource(seed), pick = <T>(list: readonly T[]) => list[random() % list.length] as T, cuts = mode !== 'moves', copies = mode === 'copies', log: string[] = []
  const place = world(t), kinds = (['mac', 'iphone', 'ipad', 'web'] as const).slice(0, count)
  // Clocks that differ by hours, on the same day.
  const people = kinds.map((kind, i) => new Writer(place.device(kind, kind, `2027-01-10T${['10', '14', '07', '12'][i]}:00:00Z`)))
  let serial = 0
  const phrase = (n = 3) => Array.from({ length: n }, () => 'w' + ++serial).join(' '), all = new Set<string>(), dead = new Map<string, Set<Writer>>(), earlier = {} as Writer
  const edit = async (w: Writer, n: number, start: number, end: number, insert: string, type: string, more: object = {}) => {
    w.device.move(w.device.now + 20_000)
    const at = w.device.now
    if (n) await w.book(day, (project: Project, entry) => {
      const doc = project.chapters[n - 1]
      if (doc) recordManuscriptEdit(entry, project, doc, doc.text.slice(0, start) + insert + doc.text.slice(end), at, type, insert, 0, { start, end, ...more })
    })
    else {
      const { entry } = await w.load(day)
      recordEdit(entry, entry.text.slice(0, start) + insert + entry.text.slice(end), at, 0, type, insert, { start, end, ...more })
      assert.equal((await w.device.send('PUT', '/api/entries/' + day, entry)).status, 200)
    }
  }
  const docs = async (w: Writer): Promise<Doc[]> => { const { entry, projects } = await w.load(day); return [entry, ...projects[0]?.chapters ?? []] }
  const kept = async (w: Writer) => structuredClone(await docs(w))
  const last = new Map<Writer, Doc[]>(), after = new Map<Writer, string>(), recent: { op: Op, who: Writer }[] = [], shelf = new Map<Writer, string>()
  /** The whole paragraph, with the break before or after it. */
  const act = async (w: Writer, op: Op) => {
    const list = await docs(w), n = list.findIndex(doc => doc.text.split('\n').includes(op.line)), doc = list[n]
    if (!doc || op.kind === 'move' && (n === op.to || !list[op.to])) return false
    const at = ('\n' + doc.text + '\n').indexOf('\n' + op.line + '\n'), end = at + op.line.length
    if (doc.text.split('\n').length < 2) return false
    last.set(w, await kept(w))
    const source = copiedSource(doc, at, end, op.line)
    if (at) await edit(w, n, at - 1, end, '', 'deleteByCut'); else await edit(w, n, 0, end + 1, '', 'deleteByCut')
    if (op.kind === 'move') {
      const text = list[op.to]?.text.length ?? 0
      await edit(w, op.to, text, text, '\n', 'insertLineBreak')
      await edit(w, op.to, text + 1, text + 1, op.line, 'insertFromPaste', { internal: true, ...source })
    } else for (const word of wordsIn(op.line)) dead.set(word, (dead.get(word) ?? new Set()).add(w))
    after.set(w, (await docs(w)).map(doc => doc.text).join('|'))
    log.push(`${w.device.name} ${op.kind} ${op.line} ${op.to}`)
    return true
  }
  const undo = async (w: Writer) => {
    const old = last.get(w)
    last.delete(w)
    // Something else has arrived in between, and the whole text of before would take it away.
    if (!old || after.get(w) !== (await docs(w)).map(doc => doc.text).join('|')) return
    const now = await docs(w), had = new Set(now.flatMap(doc => wordsIn(doc.text))), changed = now.flatMap((doc, n) => { const was = old[n]; return was && was.text !== doc.text ? [{ n, was, length: doc.text.length }] : [] })
    for (const { n, was, length } of changed.sort((a, b) => (a.was.text.length - a.length) - (b.was.text.length - b.length))) {
      // Only what it brings back. In an older copy there can be words that this device deleted later.
      for (const word of wordsIn(was.text)) if (!had.has(word)) { dead.get(word)?.delete(w); if (!dead.get(word)?.size) dead.delete(word) }
      await edit(w, n, 0, length, was.text, 'historyUndo', { restore: was })
    }
    log.push(w.device.name + ' undo')
  }
  const type = async (w: Writer, how: number) => {
    const list = await docs(w), n = random() % list.length, doc = list[n], text = phrase(1 + random() % 2)
    if (!doc) return
    for (const word of wordsIn(text)) all.add(word)
    last.delete(w)
    const lines = doc.text.split('\n'), i = random() % lines.length, end = lines.slice(0, i + 1).join('\n').length
    // Into a paragraph that is there, or a new one after it.
    await edit(w, n, end, end, (how % 2 ? ' ' : '\n') + text, 'insertText')
    log.push(`${w.device.name} type ${text} in ${n}`)
  }
  const [first] = people
  assert.ok(first)
  const texts = [0, 1, 2].map(n => Array.from({ length: 5 - n }, () => phrase()).join('\n'))
  for (const word of texts.flatMap(wordsIn)) all.add(word)
  await first.page(day, () => texts[0] ?? '')
  await first.addChapters(day, texts.slice(1))
  for (const w of people) { await w.device.turnOn(); await w.sync() }
  let who = first
  try {
    for (let step = 0; step < length; step++) {
      if (random() % 4 === 0) who = pick(people)
      const what = random() % 20
      if (what < 4) {
        const doc = pick(await docs(who)), op: Op = { kind: cuts && random() % 2 ? 'cut' : 'move', line: pick(doc.text.split('\n')), to: random() % 3 }
        if (op.line && await act(who, op)) recent.push({ op, who })
      } else if (what < 9) {
        const same = recent.slice(-4).filter(r => r.who !== who).at(-1 - random() % 2)
        if (same && await act(who, same.op)) note('the same change')
      } else if (what < 12) { if (last.has(who)) note('undo'); await undo(who) }
      else if (what === 12) await type(who, random())
      else if (what === 13) { await who.device.ask('late') }
      else {
        const fault = random() % 10
        if (fault < 7) place.write('faults', [{ device: who.device.name, call: 'save', kind: pick(['never', 'never', 'never', 'late', 'lost', 'ghost', 'noReply']) }])
        else if (fault === 7) await who.device.ask('kill', { at: pick(points), n: 1 + random() % 2 })
        const state = (await who.device.run())?.state
        log.push(`${who.device.name} sync ${fault} ${state}`)
        place.write('faults', [])
        if (state === 'idle') last.delete(who)
        if (state !== 'idle' || fault === 7) await who.device.stop()
        if (copies && random() % 3 === 0) {
          const at = join(place.folder, who.device.name + '-copy')
          if (!shelf.has(who) || random() % 2) { await who.device.stop(); rmSync(at, { recursive: true, force: true }); copyHome(who.device.home, at); shelf.set(who, at); log.push('copied') }
          else if ((await who.device.run())?.state === 'idle') {
            await who.device.stop(); rmSync(who.device.home, { recursive: true, force: true }); copyHome(at, who.device.home); last.delete(who); log.push('put back'); note('put back')
            // What it deleted has arrived. The older copy can't take that back.
            for (const by of dead.values()) if (by.has(who)) by.add(earlier)
          }
        }
      }
    }
    place.write('late', [])
    for (const w of people) await w.device.stop()
    await quiet(...people)
    const now = await Promise.all(people.map(async w => (await docs(w)).map(doc => doc.text)))
    for (const other of now) assert.deepEqual(other, now[0])
    // Of the same words, one device may have deleted what another one put back.
    const there = new Set((now[0] ?? []).flatMap(wordsIn))
    assert.deepEqual([...all].filter(w => !there.has(w) && !dead.has(w)), [], 'words that nobody deleted')
  } catch (error) { throw Error(`seed ${seed}, ${count} devices: ${(error as Error).message}\n${log.join(', ')}`) }
}
for (const mode of ['moves', 'cuts', 'copies']) if (!only || only === mode) for (const count of [2, 3, 4]) if (devices ? count === devices : count < 4)
  test(`${count} devices make the same changes: ${mode}`, { skip }, async t => {
    const wrong: string[] = []
    for (let seed = from; seed < from + runs; seed++) {
      const done: (() => unknown)[] = []
      try { await play({ after: end => { done.push(end as () => unknown) } }, seed, count, 40, mode) } catch (error) { wrong.push((error as Error).message) } finally { for (const end of done) await end() }
    }
    t.diagnostic(JSON.stringify(tally))
    assert.equal(wrong.length, 0, wrong.join('\n\n'))
  })
