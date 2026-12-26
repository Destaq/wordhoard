import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import './dom.mjs'

document.body.innerHTML = '<dialog id="modal"></dialog>'
let phone = false
Object.assign(globalThis, {matchMedia:() => ({matches:phone})})
type Ask = {action: string, text: string, words: string[], answer: (near: unknown) => void, fail: () => void}
const asked: Ask[] = []
Object.assign(window, {webkit:{messageHandlers:{wordhoard:{postMessage:(message: Ask) => new Promise((answer, fail) => {
  asked.push({...message, answer, fail:() => fail(Error('No answer'))})
})}}}})
const {chooseIcon} = await import('../src/icon-picker.ts')
const {choices} = await import('../src/icon-search.ts')

const modal = document.querySelector('dialog')!
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const buttons = () => [...modal.querySelectorAll<HTMLButtonElement>('#icon-list button')]
const names = () => buttons().map(b => b.dataset.icon)
const field = () => modal.querySelector<HTMLInputElement>('#icon-query')!
const list = () => modal.querySelector('#icon-list')!
const type = (text: string) => { field().value = text; field().dispatchEvent(new InputEvent('input', {bubbles:true})) }
const press = (key: string, on: Element = document.activeElement!) => {
  const event = new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true})
  on.dispatchEvent(event)
  return event.defaultPrevented
}
const open = (icon?: string, t?: TestContext) => {
  t?.mock.timers.enable({apis:['setTimeout']})
  asked.length = 0
  chooseIcon({kind:'book', icon} as Parameters<typeof chooseIcon>[0])
}

test('the window opens on its search, with the current icon marked', () => {
  open('sheep')
  assert.equal(modal.querySelector('h2')?.textContent, 'Choose icon')
  assert.ok(document.activeElement === field())
  assert.deepEqual(names(), ['', ...choices.map(c => c.name)])
  assert.deepEqual(buttons().filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.icon), ['sheep'])
  // Tab goes to one icon, not through all of them.
  assert.deepEqual(buttons().filter(b => b.tabIndex === 0).map(b => b.dataset.icon), ['sheep'])
  for (const button of buttons()) assert.ok(button.getAttribute('aria-label'))
  const groups = [...modal.querySelectorAll('#icon-list [role=group]')].map(g => g.getAttribute('aria-label'))
  assert.deepEqual(groups, [...modal.querySelectorAll('#icon-list h3')].map(h => h.textContent))
  phone = true
  open('a-newer-icon')
  assert.ok(document.activeElement !== field(), 'the keyboard of a phone stays away')
  assert.deepEqual(buttons().filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.icon), [''])
  phone = false
})

test('typing narrows the icons and Return takes the first', () => {
  open()
  const all = buttons().length
  type('ghost')
  assert.equal(names()[0], 'ghost')
  assert.ok(buttons().length < all)
  let chosen = ''
  modal.addEventListener('click', ev => { chosen = (ev.target as Element).closest('button')?.dataset.icon ?? '' }, {once:true})
  assert.ok(press('Enter'))
  assert.equal(chosen, 'ghost')
  // Escape clears the search. The second one is left to the window.
  assert.ok(press('Escape'))
  assert.equal(field().value, '')
  assert.equal(buttons().length, all)
  assert.ok(!press('Escape'))
  let clicks = 0
  modal.addEventListener('click', () => clicks++, {once:true})
  press('Enter')
  assert.equal(clicks, 0, 'Return in an empty search chooses nothing')
})

test('Return puts the keyboard on the screen away and chooses nothing', () => {
  open()
  type('ghost')
  document.documentElement.dataset.keyboard = 'up'
  let clicks = 0
  const count = () => clicks++
  modal.addEventListener('click', count)
  assert.ok(press('Enter'))
  modal.removeEventListener('click', count)
  delete document.documentElement.dataset.keyboard
  assert.equal(clicks, 0)
  assert.ok(document.activeElement !== field())
  assert.equal(names()[0], 'ghost', 'what was found stays')
})

test('arrow keys move between the search and the icons', () => {
  open()
  press('ArrowDown')
  assert.ok(document.activeElement === buttons()[0])
  press('ArrowRight')
  assert.ok(document.activeElement === buttons()[1])
  assert.deepEqual(buttons().filter(b => b.tabIndex === 0), [buttons()[1]])
  press('End')
  assert.ok(document.activeElement === buttons().at(-1))
  press('ArrowRight')
  assert.ok(document.activeElement === buttons().at(-1))
  press('Home')
  press('ArrowUp')
  assert.ok(document.activeElement === field())
})

test('other words are looked up by meaning once typing pauses', async t => {
  open(undefined, t)
  type('nup')
  t.mock.timers.tick(100)
  type('nuptials')
  assert.equal(list().textContent, 'Searching…')
  t.mock.timers.tick(249)
  assert.equal(asked.length, 0)
  t.mock.timers.tick(1)
  assert.equal(asked.length, 1)
  const {action, text, words, answer} = asked[0]!
  assert.deepEqual([action, text], ['closeness', 'nuptials'])
  answer(words.map(word => word === 'wedding' ? .7 : 0))
  await settle()
  const found = names()
  assert.ok(found.length && found.length <= 8)
  assert.match(modal.querySelector('#icon-count')!.textContent!, /^\d icons?$/)
  type('blorf')
  t.mock.timers.tick(250)
  asked[1]!.answer(null)
  await settle()
  assert.equal(list().textContent, 'No matching icons.')
  assert.equal(modal.querySelector('#icon-count')!.textContent, 'No matching icons.')
})

test('a late answer changes nothing', async t => {
  open(undefined, t)
  type('nuptials')
  t.mock.timers.tick(250)
  type('ghost')
  const ghosts = names()
  asked[0]!.answer(asked[0]!.words.map(() => .9))
  await settle()
  assert.deepEqual(names(), ghosts)
  type('nuptials')
  t.mock.timers.tick(250)
  const late = asked.at(-1)!
  type('')
  late.answer(late.words.map(() => .9))
  await settle()
  assert.equal(buttons().length, choices.length + 1)
  type('nuptials')
  t.mock.timers.tick(250)
  const last = asked.at(-1)!
  open()
  last.answer(last.words.map(() => .9))
  await settle()
  assert.equal(buttons().length, choices.length + 1)
})

test('icons that arrive late join the ones already there', async t => {
  open(undefined, t)
  type('druid')
  const first = names()
  assert.ok(first.length && first.length < 6)
  press('ArrowDown')
  const [chosen] = buttons()
  t.mock.timers.tick(250)
  asked[0]!.answer(asked[0]!.words.map(word => word === 'dragon' ? .7 : 0))
  await settle()
  assert.ok(names().length > first.length)
  assert.deepEqual(names().slice(0, first.length), first)
  assert.ok(document.activeElement === chosen && buttons()[0] === chosen)
})

test('without an answer the search still works by name and word', async t => {
  open(undefined, t)
  for (const respond of [(ask: Ask) => ask.fail(), (ask: Ask) => ask.answer([1, 2]), (ask: Ask) => ask.answer('no')]) {
    asked.length = 0
    type('umbrela')
    t.mock.timers.tick(250)
    respond(asked[0]!)
    await settle()
    assert.equal(names()[0], 'umbrella')
  }
})
