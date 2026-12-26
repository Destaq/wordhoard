// The open page while other devices write.
import assert from 'node:assert/strict'
import test from 'node:test'
import { blankEntry, recordEdit } from '../src/journal.ts'
import { chapterBody, dayBody, type SyncBody } from '../src/records.ts'
import { samePlace, tryMerge, type Work } from '../src/sync-work.ts'
import { program } from './live-program.ts'

test('a place in the text is found again after a merge', () => {
  const cases: [from: string, to: string][] = [
    ['One.\nTwo.|', 'Zero.\nOne.\nTwo.|'],
    ['One|.\nTwo.', 'One|.\nBetween.\nTwo.'],
    ['|One.\nTwo.', 'New.\n|One.\nTwo.'],
    // Changed before the place, after it and on both sides of it.
    ['The train |was late.', 'The night train |was late.'],
    ['The |train was late.', 'The |train was very late.'],
    ['She waited |at the station.', 'Mara waited |at the old station.'],
    ['One.\nTwo here|.\nThree.', 'One.\nNew.\nTwo not here|.\nThree.'],
    // Gone. The end of the paragraph before it is the nearest.
    ['One.\nTwo|.\nThree.', 'One.|\nThree.'],
    ['One|.\nTwo.', '|Two.'],
    ['One.\n|', 'Zero.\nOne.\n|'],
    ['One|.', '|'],
  ]
  for (const [a, b] of cases) {
    const text = b.replace('|', ''), at = samePlace(a.replace('|', ''), text, a.indexOf('|'))
    assert.equal(text.slice(0, at) + '|' + text.slice(at), b)
  }
})

test('a document that can’t be merged is named', () => {
  const page = (day: string, text: string) => {
    const entry = blankEntry(day)
    recordEdit(entry, text, 1799575200000, 0, 'insertText', text, { start: 0, end: 0 })
    return entry
  }
  const id = '4a7b315f-70de-4b87-912d-000000000001', book = '64f81d73-dff9-4442-8ab3-60913d25cb5d'
  const here = [page('2027-01-05', 'Rain.'), page('2027-01-06', 'Fog.'), page('2027-01-07', 'Sun.')]
  const work = (...bodies: [string, SyncBody][]): Work => ({ id: 'work', today: '2027-01-08', more: false, pairs: {}, gone: [], items: bodies.map(([name, body]) => {
    const local = here.find(e => 'day.' + e.date === name)
    return { name, cloud: { format: 1, library: 'l', line: 'x', n: 2, trail: [], batch: 'b', writer: 'w', from: 'mac', at: 1, body }, ancestry: 'none', ...(local && { local: dayBody(local) }) }
  }) })
  const good = ['day.2027-01-05', dayBody(page('2027-01-05', 'Wind.'))] as [string, SyncBody]
  const bad = (day: string) => ['day.' + day, { ...dayBody(page(day, 'Wind.')), text: 5 } as unknown as SyncBody] as [string, SyncBody]
  // A chapter of a manuscript that isn't here can't be shown anywhere.
  const chapter = ['chapter.' + id, chapterBody(book, { id, title: '', text: 'Snow.' })] as [string, SyncBody]
  const result = tryMerge(work(good, bad('2027-01-06'), bad('2027-01-07')), here, [], 'mac')
  assert.deepEqual(result, { id: 'work', names: [good[0], 'day.2027-01-06', 'day.2027-01-07'], failed: ['day.2027-01-06', 'day.2027-01-07'] })
  assert.deepEqual(tryMerge(work(good, chapter), here, [], 'mac'), { id: 'work', names: [good[0], chapter[0]], failed: [chapter[0]] })
  const fine = tryMerge(work(good), here, [], 'mac')
  assert.ok('entries' in fine && fine.entries.length === 1)
})

for (const [name, file, input] of [['the open page takes in writing from elsewhere', 'live-checks.ts'], ['each protection of the open page is missed when it’s gone', 'live-checks.ts', '--without'],
  ['what the writer sees of sync', 'sync-ui-checks.ts']] as const) test(name, async t => {
  const { output, errors } = await program(file, input), results = output.trim().split('\n').filter(line => line.startsWith('{"name"'))
  assert.ok(results.length, errors)
  for (const line of results) {
    const { name, error } = JSON.parse(line) as { name: string, error?: string }
    await t.test(name, () => { assert.ok(!error, error) })
  }
})
