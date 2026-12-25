import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import {createEditor} from '../src/editor.ts'
import {readerRange} from '../src/highlight.ts'
import {markdown, readingPage} from '../src/markdown.ts'
import {chapterTexts, type Manuscript} from '../src/manuscript.ts'
import {searchText} from '../src/search-text.ts'
import type {Chapter, Project} from '../src/types.ts'

document.body.innerHTML = '<button data-action="outline">Outline</button><dialog id="modal"></dialog>'
const {$, modal, popup} = await import('../src/ui.ts')

test('past-entry matches ignore custom list markers inside and after the list', () => {
  const source = '1) First paragraph.\n2) Second **paragraph**.\n\nHere comes the treasure.'
  const article = document.createElement('article')
  article.innerHTML = markdown(source)
  const view = searchText(source)
  assert.equal(article.querySelectorAll('.marker').length, 2)
  for (const word of ['treasure', 'First', 'Second']) {
    const start = source.indexOf(word)
    const range = readerRange(article, view.text, view.visibleOffset(start), view.visibleOffset(start + word.length))
    assert.equal(range?.toString(), word)
  }
})

test('replacing an open dialog focuses its new heading unless a control asks for focus', t => {
  t.after(() => modal.close())
  popup('Writing options', '<button autofocus>Version history</button>')
  assert.equal(document.activeElement?.textContent, 'Version history')
  popup('Version history', '<button>Version 1</button>')
  assert.equal(document.activeElement?.id, 'modal-heading')
  popup('Version 1', '<article>Earlier words</article>')
  assert.equal(document.activeElement?.id, 'modal-heading')
  popup('Rename', '<input autofocus>')
  assert.equal(document.activeElement?.localName, 'input')
})

async function openOutline(t: TestContext, project: Project, chapter: Chapter) {
  const {setupOutline} = await import('../src/outline.ts'), {bookPage} = await import('../src/book-page.ts')
  const stubs = ['matchMedia', 'ResizeObserver', 'scrollY', 'innerHeight'] as const
  for (const name of stubs) Object.defineProperty(globalThis, name, {configurable:true, value:window[name]})
  const ed = createEditor()
  ed.value = chapter.text
  const book = bookPage(() => {})
  document.body.append(book.root)
  book.show(project, chapter, ed, [])
  const outline = setupOutline(ed, project, chapter, book, () => {})
  t.after(() => {
    outline.dispose()
    book.dispose()
    ed.dispose()
    book.root.remove()
    for (const name of stubs) Reflect.deleteProperty(globalThis, name)
  })
  return {outline, root:book.root}
}

test('a story’s outline has one flat list of scenes', async t => {
  const chapter = {id:'a', title:'At home', text:'First.\n\n***\n\nLast.'}
  const {outline} = await openOutline(t, {kind:'story', id:'story', title:'Travel', revision:1, updatedAt:1, archived:false,
    chapters:[chapter, {id:'b', title:'Away', text:'Gone.'}]}, chapter)
  outline.toggle()
  assert.equal($('.outline-chapters').previousElementSibling?.firstChild?.textContent?.trim(), 'Scenes')
  assert.deepEqual(Array.from(document.querySelectorAll('.outline-chapters button span'), el => el.textContent), ['At home', 'Away'])
  assert.equal(document.querySelector('.scene-list'), null)
})

test('the outline finds the scene on screen whatever line endings a chapter was saved with', async t => {
  const chapter = {id:'a', title:'At home', text:'Start.'}, text = 'One.\n\n***\n\nTwo.\n\n***\n\nThree.'
  for (const end of ['\n', '\r\n', '\r']) {
    const {outline, root} = await openOutline(t, {kind:'book', id:'book', title:'Travel', revision:1, updatedAt:1, archived:false,
      chapters:[chapter, {id:'b', title:'Away', text:text.replaceAll('\n', end)}]}, chapter)
    // Happy DOM has no layout. Give each line 100 pixels, with the second
    // scene on the reading line.
    const copy = root.querySelector<HTMLElement>('.chapter-copy'), reading = window.innerHeight * .31
    assert.ok(copy)
    root.querySelector('section')!.getBoundingClientRect = () => new window.DOMRect(0, -1000, 100, 100)
    for (const [i, line] of [...copy.children].entries()) line.getBoundingClientRect = () => new window.DOMRect(0, reading + (i - 3) * 100, 100, 30)
    copy.parentElement!.getBoundingClientRect = () => new window.DOMRect(0, reading - 400, 100, 900)
    outline.toggle()
    assert.equal($('.scene-list [aria-current]').textContent, 'Two.1')
    outline.close()
  }
})

test('reading a book or a chapter preserves title hashes without changing authored heading syntax', () => {
  const book: Manuscript = {kind:'book', title:'Room #', chapters:[
    {title:'#', text:'## A heading ##\n\nProse.'}, {title:'###', text:'Later.'},
  ]}
  const chapters = chapterTexts(book)
  const page = readingPage(book.title, chapters)
  assert.equal(page.name, 'Room #')
  assert.equal(page.heading, 'Room #')
  const html = new DOMParser().parseFromString(page.html(), 'text/html')
  assert.deepEqual(Array.from(html.querySelectorAll('h1,h2'), el => el.textContent), ['Room #', '#', 'A heading', '###'])
  assert.equal(readingPage('#', chapters, 0).heading, '#')
  assert.equal(readingPage('###', chapters, 1).name, '###')
})

test('a failed chapter Markdown download keeps the dialog open and explains the error', async t => {
  const {exportMenu} = await import('../src/submission.ts')
  const create = URL.createObjectURL
  t.after(() => { URL.createObjectURL = create; modal.close() })
  URL.createObjectURL = () => { throw Error('Object URL unavailable') }
  exportMenu({kind:'book', title:'Trip', chapters:[{title:'North', text:'Snow.'}]}, 0)
  $('#export-md').click()
  assert.equal(modal.open, true)
  assert.match($('.export-error').textContent, /Couldn’t create the Markdown file/)
})
