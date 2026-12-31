import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import {installHost, native} from './ios-host.ts'
import {blankEntry, dateOf, iso, shift} from '../src/journal.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

const today = iso(), root = document.documentElement

test('a new iPhone goes with the system’s light or dark, counts towards the goal, and finds words in the text', async t => {
  installHost()
  Object.assign(globalThis, {scrollBy() {}})
  window.localStorage.clear()
  await openApp(t, [{...blankEntry(shift(today, -3)), text:'The swallows left the harbour.', revision:1}], [], run => { setTimeout(run, 0); return 1 })
  assert.equal(root.dataset.theme, 'auto')
  assert.equal(window.localStorage.getItem('ink:theme'), '"auto"')

  assert.equal(get('#wordcount').textContent, '0 of 750 words')
  await tick(9)
  assert.match(get('#writing-days').textContent ?? '', /^Day\s2 starts with your first word\.$/)
  editor().focus()
  editor().insertText('Rain on the pier.')
  await tick()
  assert.equal(get('#wordcount').textContent, '4 of 750 words')
  assert.match(get('#writing-days').textContent ?? '', /^Day\s2\s·/)
  editor().setSelectionRange(0, editor().value.length)
  editor().insertText('Rain. '.repeat(750).trim())
  await tick()
  assert.equal(get('#wordcount').textContent, '750 words')

  // Neither a title nor a date, so look in the text.
  await click('#mast [data-action=switch]')
  const field = get<HTMLInputElement>('#switch-query')
  assert.equal(field.placeholder, 'Title or date, like ' + dateOf(shift(today, -2)).toLocaleDateString('en-US', {month:'long', day:'numeric'}))
  assert.equal(document.querySelector('[data-action=search-text]'), null)
  field.value = 'swallows'
  field.dispatchEvent(new Event('input'))
  assert.deepEqual([...document.querySelectorAll('#switch-results button')].map(el => el.textContent?.trim()), ['Search your writing for “swallows”'])
  assert.equal(get('[data-action=search-text]').getAttribute('aria-selected'), 'true')
  field.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}))
  await tick(12)
  assert.equal(get<HTMLInputElement>('#find').value, 'swallows')
  assert.match(get('#search-results').textContent ?? '', /The swallows left the harbour/)

  await t.test('the header comes back when the page opens, the keyboard goes or a finger pulls the page down', headerComesBack)
})

async function headerComesBack(t: TestContext) {
  await click('[data-go=today]')
  await tick(6)
  const shown = () => root.dataset.header === 'shown'
  let y = 2000
  for (const [on, name, value] of [[globalThis, 'scrollY', () => y], [root, 'scrollHeight', () => 5000], [globalThis, 'innerHeight', () => 800]] as const) {
    const before = Object.getOwnPropertyDescriptor(on, name)
    Object.defineProperty(on, name, {get:value, configurable:true})
    t.after(() => { if (before) Object.defineProperty(on, name, before); else Reflect.deleteProperty(on, name) })
  }
  const to = (next: number) => { y = next; window.dispatchEvent(new Event('scroll')) }
  const finger = () => window.dispatchEvent(new Event('touchmove'))
  native({kind:'keyboard', visible:'yes'})
  assert.ok(!shown())
  native({kind:'keyboard', visible:'no'})
  assert.ok(shown())
  // The page moves by itself after opening. That is no one reading on.
  to(2100)
  assert.ok(shown())
  finger()
  to(2140)
  assert.ok(!shown())
  to(2130)
  assert.ok(!shown(), 'a wobble isn’t a pull')
  to(2100)
  assert.ok(shown())
  // Past the end the page springs back without anyone pulling it.
  to(4180)
  assert.ok(!shown())
  to(4260)
  to(4200)
  assert.ok(!shown())
  to(4100)
  assert.ok(shown())
  // Typing puts it away, also with a keyboard that isn’t on the screen.
  editor().dispatchEvent(new window.InputEvent('beforeinput', {bubbles:true, cancelable:true, inputType:'insertText', data:'a'}))
  assert.ok(!shown())
}
