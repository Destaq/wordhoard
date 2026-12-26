import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {choices, combine, findIcons, fold, meant, nearIcons, vocabulary} from '../src/icon-search.ts'

const read = (name: string) => readFile(new URL(name, import.meta.url), 'utf8')
const names = new Set(choices.map(c => c.name))
const queries = new Map<string, [query: string, fitting: string[]][]>()
let section = ''
for (const line of (await read('icon-queries.txt')).split('\n')) {
  if (!line || line.startsWith('#')) continue
  if (line.startsWith('[')) { queries.set(section = line.slice(1, -1), []); continue }
  const [query = '', icons = ''] = line.split(': ')
  queries.get(section)?.push([query, icons.split(' ')])
}
const closeness: Record<string, Record<string, number>> = JSON.parse(await read('icon-closeness.json'))
const near = (query: string) => {
  const words = closeness[meant(query)]
  assert.ok(words, 'No recorded answer for ' + query)
  return nearIcons(vocabulary.map(word => words[word] ?? 0))
}
const plain = (query: string) => combine(findIcons(query), null)

test('an icon that fits is among the first six for every listed query', () => {
  assert.deepEqual([...queries.keys()], ['words', 'more words', 'by meaning'])
  const listed = [...queries.get('words') ?? [], ...queries.get('more words') ?? []]
  assert.ok(listed.length > 250)
  for (const [query, fitting] of [...queries.values()].flat()) for (const icon of fitting) assert.ok(names.has(icon), query + ': ' + icon)
  assert.deepEqual(listed.filter(([query, fitting]) => !plain(query).slice(0, 6).some(icon => fitting.includes(icon))), [])
})

test('words outside the lists find icons by meaning', () => {
  const recorded = (queries.get('by meaning') ?? []).filter(([query]) => closeness[meant(query)])
  assert.ok(recorded.length > 30)
  const missed = recorded.filter(([query, fitting]) => !combine(findIcons(query), near(query)).slice(0, 6).some(icon => fitting.includes(icon)))
  assert.deepEqual(missed.map(([query]) => query), [])
  assert.ok(recorded.filter(([query, fitting]) => plain(query).slice(0, 6).some(icon => fitting.includes(icon))).length < recorded.length / 3)
  for (const [query] of recorded) assert.ok(near(query).length <= 8)
})

test('nonsense finds nothing', () => {
  for (const query of ['asdfgh', 'qwerty', 'xkcd', 'blorf', 'zzz', 'hjkl', '...', '🐑', '1234']) assert.deepEqual(plain(query), [], query)
  // The system knows these words, but nothing here is close to them.
  for (const query of ['zzz', 'protocol', 'quantity']) assert.deepEqual(near(query), [], query)
  assert.deepEqual(findIcons('  '), {sure:[], some:[], slips:[]})
})

test('case, accents, spelling, plurals and the beginning of a word make no difference', () => {
  for (const [query, same] of [['GHOST', 'ghost'], ['Château', 'chateau'], ['Café', 'cafe'], ['colour', 'color'], ['theatre', 'theater']] as const) {
    assert.ok(plain(query).length, query)
    assert.deepEqual(plain(query), plain(same))
  }
  assert.ok(!plain('sea').includes('search') && !plain('sea').includes('sofa'), 'a whole word beats a beginning')
  assert.ok(!plain('car').includes('hand-heart') && plain('caring').includes('hand-heart'))
  assert.deepEqual(plain('bake').slice(0, 3), plain('baking').slice(0, 3))
  assert.equal(fold(' Ça  va! '), 'ca va')
  for (const [query, icon] of [['ghosts', 'ghost'], ['lighth', 'lighthouse'], ['skul', 'skull'], ['umbrela', 'umbrella'], ['the ship', 'ship'], ['s', 'skull']] as const)
    assert.ok(plain(query).includes(icon), query)
})

test('names are spelled as in the rest of the app, and other words for them still work', () => {
  for (const [query, label] of [['spanner', 'Wrench'], ['torch', 'Flashlight'], ['petrol station', 'Gas station'], ['rubbish bin', 'Trash can'], ['theatre', 'Theater'], ['chateau', 'Castle']] as const)
    assert.equal(choices.find(c => c.name === plain(query)[0])?.label, label, query)
})

test('a name comes before a word of another icon, and a meaning after both', () => {
  for (const icon of ['ghost', 'anchor', 'rose', 'violin', 'train-front'].filter(name => names.has(name)))
    assert.equal(plain(choices.find(c => c.name === icon)?.label ?? '')[0], icon)
  const found = {sure:['ship'], some:['map'], slips:[]}
  assert.deepEqual(combine(found, ['anchor', 'ship']), ['ship', 'anchor'])
  assert.deepEqual(combine({...found, sure:[]}, ['anchor']), ['anchor', 'map'])
  // Once the app knows the word, a guess at a slip is worth nothing.
  assert.deepEqual(combine({sure:[], some:[], slips:['baby']}, ['swords']), ['swords'])
  assert.deepEqual(combine({sure:[], some:[], slips:['baby']}, null), ['baby'])
})
