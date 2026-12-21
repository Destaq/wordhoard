import assert from 'node:assert/strict'
import test from 'node:test'
import { CATEGORIES, PROMPTS, createPromptDeck, type Category, type Prompt } from '../src/prompts.ts'

test('the prompt pool is substantial, categorized and balanced', () => {
  assert.ok(PROMPTS.length >= 500)
  const targets: Record<Category, number> = {
    Scenes: 30, Characters: 15, Dialogue: 10, Places: 10, Craft: 15, Journal: 20,
  }
  assert.deepEqual(CATEGORIES, Object.keys(targets))
  assert.equal(new Set(PROMPTS.map(p => p.id)).size, PROMPTS.length)
  for (const prompt of PROMPTS) {
    assert.ok(CATEGORIES.includes(prompt.category), prompt.text)
    assert.ok(prompt.text.trim() && prompt.text.length < 220, prompt.text)
    assert.doesNotMatch(prompt.text, /["']/, prompt.text)
  }
  for (const category of CATEGORIES) {
    const share = PROMPTS.filter(p => p.category === category).length * 100 / PROMPTS.length
    assert.ok(Math.abs(share - targets[category]) <= 5, category + ' ' + share + '%')
  }
})

test('prompts have unique text and five-word openings, with no dominant first word', () => {
  const texts = new Set<string>(), openings = new Set<string>()
  const starts = new Map<string, number>()
  for (const {text} of PROMPTS) {
    const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    const first = words[0]
    assert.ok(first, text)
    const normalized = words.join(' '), opening = words.slice(0, 5).join(' ')
    assert.ok(!texts.has(normalized), text)
    assert.ok(!openings.has(opening), text)
    texts.add(normalized)
    openings.add(opening)
    starts.set(first, (starts.get(first) ?? 0) + 1)
  }
  for (const [word, count] of starts) assert.ok(count <= PROMPTS.length * .05, word + ' starts ' + count)
})

test('seeded order and position survive reloads through a complete deck', () => {
  let deck = createPromptDeck(PROMPTS, null, 12345)
  const {order} = deck.state()
  assert.deepEqual(order, createPromptDeck(PROMPTS, null, 12345).state().order)
  assert.notEqual(order.join(), createPromptDeck(PROMPTS, null, 98765).state().order.join())
  const shown = new Set<number>()
  for (const [index, id] of order.entries()) {
    if (index % 13 === 0) deck = createPromptDeck(PROMPTS, JSON.parse(JSON.stringify(deck.state())))
    const prompt = deck.draw()
    assert.ok(prompt)
    assert.equal(prompt.id, id)
    assert.equal(deck.state().position, index)
    assert.ok(!shown.has(prompt.id))
    shown.add(prompt.id)
  }
  assert.deepEqual(shown, new Set(PROMPTS.map(p => p.id)))
  assert.notEqual(deck.draw()?.id, order.at(-1))
})

const sample: Prompt[] = Array.from({length: 12}, (_, id) => ({
  id, category: id % 3 ? 'Scenes' : 'Journal', text: 'Prompt ' + id,
}))

test('a changed pool keeps surviving cards in place and deals additions after the current card', () => {
  const deck = createPromptDeck(sample, null, 73)
  for (let i = 0; i < 5; i++) deck.draw()
  const saved = deck.state()
  const kept = sample.filter(p => p.id !== saved.order[1] && p.id !== saved.order[8])
  const additions = sample.map(p => ({...p, id: p.id + 20}))
  const updated = [...additions, ...kept.toReversed()]
  const restored = createPromptDeck(updated, saved)
  const {order, position} = restored.state()
  assert.equal(position, 3)
  assert.equal(order[position], saved.order[saved.position])
  assert.deepEqual(order.filter(id => id < 20), saved.order.filter(id => kept.some(p => p.id === id)))
  assert.ok(additions.every(p => order.indexOf(p.id) > position))
  assert.deepEqual(order, createPromptDeck(updated, saved).state().order)
  assert.deepEqual(order.slice(position + 1).map(() => restored.draw()?.id), order.slice(position + 1))
})

test('removing the current prompt continues with its successor', () => {
  const deck = createPromptDeck(sample, null, 32)
  const first = deck.draw(), second = deck.draw()
  const remaining = sample.filter(p => p !== first && p !== second)
  const restored = createPromptDeck(remaining, deck.state())
  assert.equal(restored.draw()?.id, deck.draw()?.id)
  assert.equal(restored.state().position, 0)
})

for (const category of ['Scenes', 'Journal'] as const) {
  test('adding a ' + category + ' prompt preserves the current Journal cycle', () => {
    const pool = sample.slice(0, 4)
    const deck = createPromptDeck(pool, {order: [0, 3, 1, 2], seed: 42, position: -1, seen: []})
    for (const id of [0, 3, 0]) assert.equal(deck.draw('Journal')?.id, id)
    // Move past 3, the only prompt left in the second Journal cycle.
    assert.equal(deck.draw('Scenes')?.id, 1)

    const updated = [...pool, {id: 4, category, text: 'New prompt'}]
    const restored = createPromptDeck(updated, deck.state())
    if (category === 'Journal') assert.equal(restored.draw('Journal')?.id, 4)
    assert.equal(restored.draw('Journal')?.id, 3)
  })
}

test('moving a prompt and adding another keeps every unseen prompt available to All', () => {
  const pool = sample.slice(0, 4)
  const deck = createPromptDeck(pool, {order: [0, 1, 2, 3], seed: 42, position: -1, seen: []})
  // Journal spans two passes through All. Only the previous pass showed 0.
  for (const filter of ['Journal', 'Journal', 'Journal', 'All', 'All', 'Scenes', 'Scenes', 'Journal'] as const) {
    deck.draw(filter)
  }
  const saved = deck.state()
  assert.deepEqual(saved.seen, [1, 2, 3])
  const moved = pool.map((p): Prompt => p.id === 0 ? {...p, category: 'Scenes'} : p)
  assert.equal(createPromptDeck(moved, saved).draw()?.id, 0)

  const updated: Prompt[] = [...moved, {id: 4, category: 'Scenes', text: 'New prompt'}]
  const restored = createPromptDeck(updated, saved)
  const first = restored.draw('Scenes')
  const reloaded = createPromptDeck(updated, restored.state())
  assert.deepEqual(new Set([first?.id, reloaded.draw()?.id]), new Set([0, 4]))
})

test('each filter traverses the same order, wrapping only after every match', () => {
  for (const category of CATEGORIES) {
    const deck = createPromptDeck(PROMPTS, null, 182)
    const ids = new Set(PROMPTS.filter(p => p.category === category).map(p => p.id))
    const expected = deck.state().order.filter(id => ids.has(id))
    assert.deepEqual(expected.map(() => deck.draw(category)?.id), expected)
    assert.equal(deck.draw(category)?.id, expected[0])
  }
})

test('alternating Dialogue and Places completes every cycle across reloads', () => {
  let deck = createPromptDeck(PROMPTS, null, 42)
  for (let cycle = 1; cycle <= 3; cycle++) {
    const dialogue = new Set<number>(), places = new Set<number>()
    for (let i = 0; i < 64; i++) {
      if (i === 32) deck = createPromptDeck(PROMPTS, JSON.parse(JSON.stringify(deck.state())))
      const line = deck.draw('Dialogue'), place = deck.draw('Places')
      assert.ok(line && line.category === 'Dialogue')
      assert.ok(place && place.category === 'Places')
      dialogue.add(line.id)
      places.add(place.id)
    }
    assert.deepEqual([dialogue.size, places.size], [64, 64], 'cycle ' + cycle)
  }
})

test('switching categories and reloading preserves skipped prompts for All', () => {
  const order = sample.map(p => p.id)
  const deck = createPromptDeck(sample, {order, seed: 42, position: -1, seen: []})
  assert.equal(deck.draw()?.id, 0)
  assert.equal(deck.draw('Journal')?.id, 3)
  assert.equal(deck.draw('Scenes')?.id, 4)
  const restored = createPromptDeck(sample, deck.state())
  const rest = [5, 6, 7, 8, 9, 10, 11, 1, 2]
  assert.deepEqual(rest.map(() => restored.draw()?.id), rest)
})

test('wrapping All preserves a partially repeated category and its remaining prompts', () => {
  const order = sample.map(p => p.id)
  const deck = createPromptDeck(sample, {order, seed: 42, position: -1, seen: []})
  const journal = [0, 3, 6, 9, 0]
  assert.deepEqual(journal.map(() => deck.draw('Journal')?.id), journal)
  const scenes = [1, 2, 4, 5, 7, 8, 10, 11]
  assert.deepEqual(scenes.map(() => deck.draw()?.id), scenes)
  const restored = createPromptDeck(sample.toReversed(), deck.state())
  const next = order.map(() => restored.draw()?.id)
  assert.deepEqual(new Set(next), new Set(order))
  assert.deepEqual(next.filter(id => id !== undefined && sample[id]?.category === 'Journal'), [3, 6, 9, 0])
})

test('exhausting one category leaves the rest of the deck intact', () => {
  const deck = createPromptDeck(sample, null, 123)
  const {order} = deck.state()
  for (let i = 0; i < 5; i++) assert.equal(deck.draw('Journal')?.category, 'Journal')
  const remaining = order.filter(id => sample[id]?.category === 'Scenes')
  assert.deepEqual(new Set(remaining.map(() => deck.draw()?.id)), new Set(remaining))
})

test('missing categories and corrupt storage cannot strand the deck', () => {
  const deck = createPromptDeck(sample, {order: ['invalid'], position: 100}, 36)
  assert.equal(deck.draw('Craft'), undefined)
  assert.equal(deck.state().position, -1)
  assert.deepEqual(new Set(sample.map(() => deck.draw()?.id)), new Set(sample.map(p => p.id)))
})
