import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {blankEntry, iso, shift} from '../src/journal.ts'
import {createEditor} from '../src/editor.ts'
import {appleKeyboard} from '../src/shortcuts.ts'
import type {Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

const mac = appleKeyboard(), mod = mac ? {metaKey:true} : {ctrlKey:true}, name = mac ? '⌘' : 'Ctrl'
const reading = () => document.body.classList.contains('reading')
const marked = () => document.querySelectorAll('.ln.on').length
async function key(key: string, more: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {bubbles:true, cancelable:true, key, ...more})
  const on = document.activeElement ?? document.body
  on.dispatchEvent(event)
  await tick()
  return event.defaultPrevented
}
const toggle = () => key('e', {...mod, shiftKey:true})
function type(text: string) {
  editor().dispatchEvent(new InputEvent('beforeinput', {inputType:'insertText', data:text, bubbles:true, cancelable:true}))
}

test('reading and a locked page are two reasons, and each holds on its own', () => {
  const ed = createEditor()
  document.body.replaceChildren(ed)
  ed.value = '## A **bold** start'
  const open = () => !ed.readOnly && ed.contentEditable !== 'false'
  ed.reading = true
  assert.ok(ed.readOnly)
  ed.setReadOnly(true)
  ed.reading = false
  assert.ok(ed.readOnly && !open())
  ed.reading = true
  ed.setReadOnly(false)
  assert.ok(ed.readOnly && !open())
  ed.reading = false
  assert.ok(open())
  ed.remove()
})

test('the page can be read without changing anything', async t => {
  const today = iso(), before = shift(today, -1)
  const text = '## The *quay*\n\n- [ ] Ask Ivo\n\nSee [the chart](https://example.org/chart). Rain **again**.'
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:1, updatedAt:1,
    chapters:[{id:crypto.randomUUID(), title:'One', text, written:0}, {id:crypto.randomUUID(), title:'Two', text:'Rain on the *boats*.\n\n- [ ] Row', written:0}]}
  const script: Project = {id:crypto.randomUUID(), kind:'script', title:'Low Water', archived:false, revision:1, updatedAt:1,
    chapters:[{id:crypto.randomUUID(), title:'', text:'INT. KITCHEN - NIGHT\n\nMARA\nSix.', written:0}]}
  const {days, books} = await openApp(t, [{...blankEntry(today), text:'Rain.', revision:1}, {...blankEntry(before), text:'Fog.', revision:1}], [book, script])
  const button = () => get('#main [data-action=reading]')
  const icon = () => button().querySelector('use')?.getAttribute('href')
  const open = async (title: string) => {
    await click('#mast [data-go=library]')
    await tick(6)
    const row = [...document.querySelectorAll('.book-row')].find(r => r.textContent.includes(title))
    row?.querySelector<HTMLElement>('[data-action=open]')?.click()
    await tick(6)
  }

  // Words typed a moment ago are saved first, and the caret stays where it was.
  assert.deepEqual([button().title, icon()], [`Switch to reading (${name} Shift E)`, '/icons.svg#pencil'])
  editor().focus()
  editor().setSelectionRange(5)
  editor().insertText(' Snow.')
  await click('#main [data-action=reading]')
  await tick(6)
  assert.ok(reading() && editor().readOnly)
  assert.equal(days.get(today)?.text, 'Rain. Snow.')
  assert.deepEqual([button().title, icon()], [`Switch to editing (${name} Shift E)`, '/icons.svg#book-open'])
  assert.equal(get('#edit').textContent, 'Edit')
  type('x')
  await key('b', mod)
  await key('z', mod)
  assert.equal(editor().value, 'Rain. Snow.')
  assert.ok(await key('Backspace'), 'WebKit would go back a page')
  await click('#edit')
  await tick(6)
  assert.ok(!reading() && !editor().readOnly)
  assert.equal(editor().selectionStart, 11)
  editor().undo()
  assert.equal(editor().value, 'Rain.')
  editor().redo()

  // Another day, a book or today again opens to write.
  await toggle()
  await tick(6)
  await open('The Crossing')
  assert.ok(!reading() && !editor().readOnly)
  await toggle()
  await tick(6)
  assert.ok(reading() && editor().readOnly)
  assert.equal(marked(), 0)
  assert.deepEqual([...document.querySelectorAll<HTMLButtonElement>('.book h2 button, .heading-wrap button')].map(el => el.disabled), [true, true, true])
  for (const box of document.querySelectorAll<HTMLInputElement>('#editor input, .chapter-copy input')) { box.click(); await tick() }
  await key('Enter', mod)
  assert.equal(editor().value, text)
  assert.equal(document.querySelectorAll('.chapter-copy').length, 1)
  await toggle()
  await tick(6)
  editor().focus()
  editor().setSelectionRange(0)
  assert.equal(marked(), 1)
  await toggle()
  await tick(6)
  assert.equal(marked(), 0)

  // A plain click follows a link.
  const opened: string[] = [], press = window.HTMLAnchorElement.prototype.click
  window.HTMLAnchorElement.prototype.click = function(this: HTMLAnchorElement) { opened.push(this.href) }
  t.after(() => { window.HTMLAnchorElement.prototype.click = press })
  document.getSelection()?.removeAllRanges()
  get('#editor .link').dispatchEvent(new window.MouseEvent('click', {bubbles:true, cancelable:true, button:0}))
  assert.deepEqual(opened, ['https://example.org/chart'])

  // Find looks, and replaces nothing.
  await key('f', mod)
  const query = get<HTMLInputElement>('#find-query')
  query.value = 'rain'
  query.dispatchEvent(new InputEvent('input', {bubbles:true}))
  await tick()
  assert.match(get('#find-count').textContent, /1/)
  assert.ok(get('#find-replace').hidden)
  await key('Escape')
  assert.equal(editor().selectionStart, 0)

  // The menus keep what reads and leave out what writes.
  const rows = () => [...document.querySelectorAll('#modal .menu-list button')].map(el => el.textContent)
  await click('#writer-more')
  assert.deepEqual(rows(), ['Find in chapter', 'Search manuscript', 'Version history', 'Export this chapter…'])
  await click('[data-action=close]')
  await click('#main [data-action=chapters]')
  assert.deepEqual(rows(), ['Export this chapter…'])
  assert.ok(!document.querySelector('#modal [data-action=move-up]'))
  await click(`#modal .pick[data-chapter="${book.chapters[1]!.id}"]`)
  await tick(6)
  assert.equal(editor().dataset.chapter, book.chapters[1]!.id)
  assert.ok(reading() && editor().readOnly)
  await click('#main [data-action=project-menu]')
  assert.deepEqual(rows(), ['Read manuscript', 'Craft stats', 'Export…', 'Archive project'])
  await click('[data-action=close]')

  // Scripts too. A page that isn't for writing has nothing to switch.
  await open('Low Water')
  assert.ok(!reading() && !editor().readOnly)
  await toggle()
  await tick(6)
  assert.ok(reading() && editor().readOnly)
  assert.match(editor().value, /MARA/)
  await click('#mast [data-go=settings]')
  assert.ok(!reading())
  assert.match(get('#main').textContent, /Reading or editing(⌘|Ctrl) \+ Shift \+ E/)
  await click('#mast [data-go=write]')
  await tick(6)
  assert.ok(reading())
  await toggle()
  await tick(6)
  assert.ok(!reading() && !editor().readOnly)

  // Read manuscript, in the Library, opens it at the start.
  await open('The Crossing')
  await click('#mast [data-go=library]')
  await tick(6)
  const at = [...document.querySelectorAll('.book-row')].findIndex(r => r.textContent.includes('The Crossing'))
  document.querySelectorAll<HTMLElement>('.book-row [data-action=manage]')[at]!.click()
  await tick()
  await click('#modal [data-action=view-book]')
  await tick(6)
  assert.ok(reading() && editor().readOnly)
  assert.equal(editor().dataset.chapter, book.chapters[0]!.id)
  await toggle()
  await tick(6)
  assert.deepEqual(books.get(book.id)?.chapters.map(c => c.text), book.chapters.map(c => c.text))

  // A web page and paper are in Export.
  await click('#main [data-action=project-menu]')
  await click('#modal [data-action=book-export]')
  await tick(6)
  assert.deepEqual(rows().slice(-2), ['Web page (.html)', 'Print…'])
  const print = window.print
  let printed = ''
  Object.assign(window, {print() { printed = get('#print-copy').textContent }})
  t.after(() => { Object.assign(window, {print}) })
  await click('#modal [data-action=print]')
  assert.match(printed, /The Crossing[\s\S]*One[\s\S]*Ask Ivo[\s\S]*Two[\s\S]*Row/)
  window.dispatchEvent(new window.Event('afterprint'))
  assert.ok(!document.querySelector('#print-copy'))

  // A word still being composed is finished first, and a sprint waits.
  await toggle()
  await tick(6)
  await click('[data-go=today], #mast [data-go=write]')
  await tick(6)
  assert.equal(editor().dataset.date, today)
  assert.ok(!reading() && !editor().readOnly)
  await click('[data-action=tool-timer]')
  get('#tool-sprint').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
  await tick()
  const sprint = () => get('[data-action=tool-timer]').title
  assert.match(sprint(), /left$/)
  if (get<HTMLDialogElement>('#modal').open) await click('#modal [data-action=close]')
  const ed = editor(), words = ed.value
  ed.focus()
  ed.setSelectionRange(words.length)
  ed.dispatchEvent(new window.CompositionEvent('compositionstart', {bubbles:true}))
  await click('#main [data-action=reading]')
  await tick(6)
  assert.ok(!reading())
  ed.dispatchEvent(new window.CompositionEvent('compositionend', {bubbles:true}))
  await tick(6)
  assert.ok(reading())
  assert.equal(ed.value, words)
  assert.match(sprint(), /paused at/)
  await toggle()
  await tick(6)
  assert.match(sprint(), /left$/)
})
