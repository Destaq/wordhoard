import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost, messages} from './ios-host.ts'

// Just the CSS highlights, which Happy DOM doesn't have.
class Marks extends Set<AbstractRange> { priority = 0 }
class Fixed {
  text: string
  constructor(range: Range) { this.text = String(range) }
  toString() { return this.text }
}
const highlights = new Map<string, Marks>()
Object.assign(globalThis, {
  scrollBy: () => {},
  Highlight: class extends Marks { constructor(...ranges: AbstractRange[]) { super(ranges) } }, StaticRange: Fixed, CSS: {highlights},
})
// Happy DOM has no layout, so every line lies at the top of the window.
Element.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 20)
installHost()
const learned = new Set<string>()
const handler = window.webkit?.messageHandlers?.wordhoard
assert.ok(handler)
const answer = handler.postMessage.bind(handler)
handler.postMessage = async message => {
  if (message.action !== 'spelling') return answer(message)
  messages.push(message)
  return (message.texts as string[]).map(text => [...text.matchAll(/wierd|hosue/g)].flatMap(m => learned.has(m[0]) ? [] : [m.index, m[0].length]))
}
const {click, editor, get, openApp} = await import('./app-dom.ts')
const {native} = await import('./ios-host.ts')

const words = () => [...highlights.get('spelling') ?? []].map(String).sort()
const timer = setTimeout
const wait = (ms = 300) => new Promise(resolve => timer(resolve, ms))
const selected = () => messages.filter(m => m.action === 'misspelling').at(-1)
const press = () => document.dispatchEvent(new window.Event('selectionchange') as unknown as Event)

test('on iPhone the page marks the whole text, and iOS keeps offering its corrections', async t => {
  await openApp(t, [], [], run => Number(timer(run, 0)))
  // The page rests for a moment after each question about the spelling.
  Object.defineProperty(globalThis, 'setTimeout', {configurable:true, value:(run: () => void, ms = 0) => ms <= 100 ? timer(run, ms) : 0})
  editor().focus()
  editor().insertText('The wierd house.\n\nThat hosue again.')
  await wait()
  assert.ok(!messages.some(m => m.action === 'spelling'), 'no work while the setting is off')
  assert.equal(editor().spellcheck, false)
  await click('[data-go=settings]')
  const box = get<HTMLInputElement>('[data-opt=spell]')
  box.checked = true
  box.dispatchEvent(new Event('change', {bubbles:true}))
  await click('[data-go=write]')
  await wait()
  assert.deepEqual(words(), ['hosue', 'wierd'])
  // Without its own check, iOS has no corrections in its menu. Its marks are hidden.
  assert.equal(editor().spellcheck, true)
  assert.equal(editor().getAttribute('autocorrect'), 'off')
  assert.ok(document.documentElement.hasAttribute('data-spelling'))

  await t.test('the app hears which word is selected, and only once', async () => {
    editor().focus()
    const at = editor().value.indexOf('wierd'), before = messages.length
    const choose = (start: number, end = start) => { editor().setSelectionRange(start, end); press(); press() }
    choose(at, at + 5)
    assert.deepEqual(selected(), {action:'misspelling', text:'wierd', at:0, length:5})
    assert.equal(messages.filter(m => m.action === 'misspelling').length, 1)
    // iOS can select a part of what is marked.
    choose(at + 1, at + 3)
    assert.equal(messages.slice(before).filter(m => m.action === 'misspelling').length, 1)
    choose(0, 3)
    assert.deepEqual(selected(), {action:'misspelling', text:'The', at:0, length:0})
    choose(0, 9)
    assert.deepEqual(selected(), {action:'misspelling', text:'', at:0, length:0})
    choose(at, at + 5)
    choose(at)
    assert.deepEqual(selected(), {action:'misspelling', text:'', at:0, length:0})
  })
  await t.test('a learned word loses its mark', async () => {
    learned.add('wierd')
    native({kind:'learned', word:'wierd'})
    await wait()
    assert.deepEqual(words(), ['hosue'])
  })
  await t.test('after a change of language the app is asked about the same lines again', async () => {
    learned.clear()
    learned.add('hosue')
    native({kind:'learned', word:''})
    await wait()
    assert.deepEqual(words(), ['wierd'])
  })
})
