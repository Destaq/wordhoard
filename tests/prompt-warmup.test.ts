import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { PROMPTS, createPromptDeck, type PromptFilter } from '../src/prompts.ts'

const deckKey = 'wordhoard:prompt-deck'
const modal = { open: true, dataset: {}, innerHTML: '', close() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] }

async function warmup(t: TestContext, localStorage: Pick<Storage, 'getItem' | 'setItem'>) {
  const reading = { innerHTML: '' }
  const control = {
    classList: { toggle() {} }, setAttribute() {}, insertAdjacentHTML() {}, querySelector() { return this }, focus() {},
  }
  const elements = new Map<string, object>([
    ['#modal', modal], ['#tool-reading', reading],
  ])
  const doc = {
    addEventListener() {},
    querySelector: (selector: string) => elements.get(selector) ?? control,
    createElement: () => ({dataset: {}, disabled: false}),
  }
  const overrides = { document: doc, window: new EventTarget(), localStorage }
  for (const [key, value] of Object.entries(overrides)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {value, configurable: true})
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const { setupTools } = await import('../src/tools.ts')
  let pinned = ''
  const dispatch = setupTools({getTotal: () => 0, setPrompt(text) { pinned = text }})
  function click(action: 'warmup' | 'reading' | 'category' | 'shuffle', data: {category?: string, reading?: string} = {}) {
    const button = document.createElement('button')
    Object.assign(button.dataset, data)
    dispatch('tool-' + action, button)
  }
  click('warmup')
  const tag = modal.innerHTML.match(/<button\b[^>]*\sdata-action="tool-pin"[^>]*>/)
  assert.ok(tag, 'Missing Pin button')
  const pin = document.createElement('button')
  pin.disabled = /\sdisabled[\s=>]/i.test(tag[0])
  elements.set('[data-action="tool-pin"]', pin)
  function clickPin() {
    assert.equal(pin.disabled, false)
    dispatch('tool-pin', pin)
  }
  return { click, clickPin, reading, pin, get pinned() { return pinned } }
}

test('switching modes and categories draws only the prompts shown and Pin works immediately', async t => {
  const deck = createPromptDeck(PROMPTS, null, 42)
  const storage = new Map([[deckKey, JSON.stringify(deck.state())]])
  const ui = await warmup(t, {
    getItem: key => storage.get(key) ?? null,
    setItem(key, value) { storage.set(key, value) },
  })
  function shown(filter: PromptFilter) {
    const prompt = deck.draw(filter)
    assert.ok(prompt)
    assert.ok(ui.reading.innerHTML.includes(prompt.text))
    assert.equal(ui.pin.disabled, false)
    return prompt.text
  }
  shown('All')
  ui.click('reading', {reading: 'quote'})
  assert.match(ui.reading.innerHTML, /<blockquote>/)
  ui.click('reading', {reading: 'prompt'})
  shown('All')
  ui.click('category', {category: 'Dialogue'})
  shown('Dialogue')
  ui.click('category', {category: 'Places'})
  ui.click('category', {category: 'Places'})
  const last = shown('Places')
  ui.clickPin()
  assert.equal(ui.pinned, last)
  assert.deepEqual(JSON.parse(storage.get(deckKey) ?? 'null'), deck.state())
})

for (const access of ['full', 'blocked']) {
  test('warm-up completes a category in memory when storage is ' + access, async t => {
    const deck = createPromptDeck(PROMPTS, null, 42)
    const saved = JSON.stringify(deck.state())
    const ui = await warmup(t, {
      getItem(key) {
        if (access === 'blocked') throw new DOMException('Denied', 'SecurityError')
        return key === deckKey ? saved : null
      },
      setItem() { throw new DOMException('Full', 'QuotaExceededError') },
    })
    const first = PROMPTS.find(p => ui.reading.innerHTML.includes(p.text))
    assert.ok(first)
    if (access === 'full') assert.equal(first.id, deck.draw()?.id)
    const dialogue = PROMPTS.filter(p => p.category === 'Dialogue')
    ui.click('category', {category: 'Dialogue'})
    const shown = new Set<number>()
    for (let i = 0; i < dialogue.length; i++) {
      if (i) ui.click('shuffle')
      const prompt = dialogue.find(p => ui.reading.innerHTML.includes(p.text))
      assert.ok(prompt)
      shown.add(prompt.id)
    }
    assert.equal(shown.size, dialogue.length)
    ui.clickPin()
    assert.ok(ui.pinned && ui.reading.innerHTML.includes(ui.pinned))
  })
}
