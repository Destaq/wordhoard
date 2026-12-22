import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {createEditor} from '../src/editor.ts'
import {readerRange} from '../src/highlight.ts'
import {markdown, readingPage} from '../src/markdown.ts'
import {chapterTexts, type Manuscript} from '../src/manuscript.ts'
import {searchText} from '../src/search-text.ts'
import type {Project} from '../src/types.ts'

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

test('the outline distinguishes sections within a story scene from the story’s list of scenes', async t => {
  const {setupOutline} = await import('../src/outline.ts')
  Object.defineProperty(globalThis, 'matchMedia', {configurable:true, value:window.matchMedia})
  t.after(() => { Reflect.deleteProperty(globalThis, 'matchMedia') })
  const chapter = {id:'a', title:'At home', text:'First.\n\n***\n\nLast.'}
  const project: Project = {kind:'story', id:'story', title:'Travel', revision:1, updatedAt:1, archived:false,
    chapters:[chapter, {id:'b', title:'Away', text:'Gone.'}]}
  const ed = createEditor()
  ed.value = chapter.text
  document.body.append(ed)
  const outline = setupOutline(ed, project, chapter, () => {})
  t.after(() => { outline.dispose(); ed.dispose(); ed.remove() })
  outline.toggle()
  assert.equal($('.outline-chapters').previousElementSibling?.textContent, 'Scenes')
  assert.equal($('.scene-list').previousElementSibling?.firstChild?.textContent?.trim(), 'In this scene')
  assert.equal(document.querySelectorAll('.outline-chapters button').length, 2)
  assert.equal(document.querySelectorAll('.scene-list button').length, 2)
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
