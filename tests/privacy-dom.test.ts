import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { roundTrip } from './export.ts'
import { blankEntry, countWords, iso, plainWords, recordEdit, recordManuscriptEdit, words } from '../src/journal.ts'
import { inspectProse, renderInsights } from '../src/insights.ts'
import type { Editor } from '../src/editor.ts'
import type { Entry, ProjectUpdate } from '../src/types.ts'
import { markdown } from '../src/markdown.ts'
import { plainText } from '../src/prose.ts'
import { exportBackup, exportText, parseFile, previewImport } from '../src/transfer.ts'

function read(source: string) {
  const article = document.createElement('article')
  article.innerHTML = markdown(source)
  return article
}

test('the shared prose extractor counts decoded characters exactly as the reader displays them', () => {
  for (const [source, visible] of [
    ['Tom &amp; Jerry', 'Tom & Jerry'],
    ['L&rsquo;oiseau &amp; l&#39;ami', "L’oiseau & l'ami"],
    ['Fran&ccedil;ois', 'François'],
    ['**Fran&#231;ois** &amp; [Ana&#xEF;s](https://example.org)', 'François & Anaïs'],
    ['<p>Tom &amp; Jerry</p>', 'Tom & Jerry'],
    ['`Fran&ccedil;ois` and \\&amp;', 'Fran&ccedil;ois and &amp;'],
    ['~~~\nTom &amp; Jerry\n~~~', 'Tom &amp; Jerry'],
    ['&amp;amp; and &nonsense;', '&amp; and &nonsense;'],
    ['&notreally; &copycat; and &copy', '&notreally; &copycat; and &copy'],
  ] as const) {
    const article = read(source)
    assert.equal(article.textContent.trim(), visible, source)
    assert.equal(plainText(source).trim(), visible, source)
    assert.deepEqual(words(source), plainWords(visible), source)
    assert.equal(inspectProse([source]).total, words(source).length)
    assert.match(exportText([{...blankEntry('2026-12-21'), text:source}]), new RegExp('=== WORDS: ' + words(source).length + ' ==='))
  }
})

test('Daily explains why even a short import earns no goal credit', t => {
  const today = '2026-12-21', root = document.createElement('main')
  const [entry] = parseFile('draft.md', 'A short draft', today, 3)
  assert.ok(entry)
  t.after(renderInsights(root, {entries:new Map([[today, entry]]), projects:new Map(), today, day:today,
    onDay(){}, onChapter(){}, saveTarget:async()=>true}).dispose)
  assert.equal(root.querySelector('.ins-metrics dd')?.textContent, '0')
  assert.match(root.textContent ?? '', /Imports don’t count/)
})

test('the writer handles reading view, exports, imported books and draft recovery', async t => {
  const entry = {...blankEntry(iso()), revision:1}
  document.body.innerHTML = `<header id="mast"><button data-action="switch"></button></header><main id="main"></main><div id="toast"></div><dialog id="modal"></dialog><div id="dock"><div class="dock-inner">
    <button data-action="new"></button><button id="save" data-action="save"></button><button id="wordcount"></button>
    <div id="tools"></div></div></div>`
  function stub(obj: object, key: string, value: unknown) {
    const original = Object.getOwnPropertyDescriptor(obj, key)
    Object.defineProperty(obj, key, {value, configurable:true})
    t.after(() => {
      if (original) Object.defineProperty(obj, key, original)
      else Reflect.deleteProperty(obj, key)
    })
  }
  stub(document, 'fonts', {ready:Promise.resolve()})
  stub(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (options.method !== 'PUT') return Response.json({entries:[entry], projects:[]})
    const doc: Entry | ProjectUpdate = JSON.parse(String(options.body))
    Reflect.deleteProperty(doc, 'saveId')
    doc.revision++
    if ('chapters' in doc) {
      if (doc.activity) doc.activity.revision++
      delete doc.editedChapters
      delete doc.projectSize
    }
    return Response.json(doc)
  })
  stub(globalThis, 'setInterval', () => 0)
  stub(globalThis, 'requestAnimationFrame', () => 0)
  for (const name of ['Event','matchMedia','getComputedStyle','localStorage','location','scrollY','innerHeight','HTMLFormElement','FormData'] as const) stub(globalThis, name, window[name])
  await import('../src/app.ts')
  const timeout = setTimeout
  const nextTask = () => new Promise(resolve => timeout(resolve, 0))
  await nextTask()
  const editor = document.querySelector<Editor>('#editor')
  assert.ok(editor, document.querySelector('#main')?.textContent)
  const files: Blob[] = []
  stub(URL, 'createObjectURL', (blob: Blob) => { files.push(blob); return 'blob:file' })
  let filename = ''
  stub(window.HTMLAnchorElement.prototype, 'click', function(this: HTMLAnchorElement) { filename = this.download })
  stub(globalThis, 'setTimeout', () => 0)
  function click(action: string) {
    const button = document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)
    assert.ok(button, action)
    button.click()
  }
  function chooseExport(format: 'md' | 'docx') {
    const button = document.querySelector<HTMLButtonElement>('#export-' + format)
    assert.ok(button, format)
    button.click()
  }
  // Typed <!-- x --> is literal prose in the reader, exports, clipboard and
  // word count. No subtest, because Node 24 wouldn't wait here for its end.
  {
    const source = '<!-- x -->'
    editor.focus()
    for (const ch of source) editor.insertText(ch)
    assert.equal(editor.value, source)
    assert.equal(editor.textContent, source)
    assert.ok(!editor.querySelector('.mk'))
    assert.equal(countWords(editor.value), 1)
    assert.equal(document.querySelector('#wordcount')?.textContent, '1 word')
    const day = {...entry, text:editor.value}
    assert.ok(exportText([day]).endsWith(source))
    assert.ok(exportBackup([day]).includes(source))
    editor.setSelectionRange(0, source.length)
    const clipboardData = new DataTransfer()
    editor.dispatchEvent(new ClipboardEvent('copy', {clipboardData, bubbles:true, cancelable:true}))
    assert.equal(JSON.parse(clipboardData.getData('application/x-wordhoard')).markdown, source)
    assert.equal(clipboardData.getData('text/plain'), source)
    window.dispatchEvent(new window.Event('beforeprint'))
    const printed = document.querySelector('#print-copy')
    window.dispatchEvent(new window.Event('afterprint'))
    assert.ok(!document.querySelector('#print-copy'))
    click('more')
    click('export-one')
    await nextTask()
    chooseExport('md')
    click('more')
    click('preview')
    const preview = document.querySelector('#modal .prose')
    click('html')
    click('close')
    const chapter = await files[0]?.text(), html = await files[1]?.text()
    assert.ok(chapter && html)
    assert.doesNotMatch(chapter + html, /<!--/)
    assert.equal(new DOMParser().parseFromString(html, 'text/html').querySelector('p')?.textContent, source)
    for (const root of [printed, preview, read(chapter),
      new DOMParser().parseFromString(clipboardData.getData('text/html'), 'text/html').body]) {
      assert.equal(root?.textContent.trim(), source)
    }
  }

  const store = await import('../src/store.ts')
  assert.ok(await store.flush())
  const book = '## First[^year]\nBefore After\n\nSee [Map][city] and [^date].\n\n~~~\n## Code\n~~~\n\n<!--\n' +
    '## Second\n-->\nEnd.\n\n[city]: https://example.org/map\n[^date]: In *May*.\n[^year]: 1922.\n[^title]: First edition.'
  const {projects} = store
  async function importBook(book: string, name: string) {
    click('new')
    const form = document.querySelector('form')
    const title = document.querySelector<HTMLInputElement>('#title')
    const file = document.querySelector<HTMLInputElement>('#source')
    const kind = document.querySelector<HTMLInputElement>('[value=book]')
    assert.ok(form && title && file && kind)
    title.value = name
    kind.checked = true
    stub(file, 'files', [new File([book], 'book.md')])
    form.dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    await nextTask()
    return [...projects.values()].find(p => p.title === name)
  }
  const imported = await importBook(book, '*Book*[^title]')
  assert.ok(imported, document.querySelector('#modal')?.textContent)
  // Comment delimiters are ordinary prose on either side of a real heading.
  assert.deepEqual(imported.chapters.map(c => c.title), ['First[^year]', 'Second'])
  assert.ok(imported.chapters[0]?.text.endsWith('\n<!--'))
  assert.ok(imported.chapters[1]?.text.startsWith('-->\n'))
  await t.test('the live count and chapters list exclude reference IDs and footnote definitions', () => {
    assert.equal(document.querySelector('#chapterTotal')?.textContent, '6 words')
    click('chapters')
    assert.deepEqual([...document.querySelectorAll('.chapter-row small')].map(el => el.textContent), ['6 words', '1 word'])
    click('close')
  })
  click('project-menu')
  click('book-export')
  chooseExport('md')
  click('project-menu')
  click('view-book')
  const article = document.querySelector('#modal .prose')
  assert.ok(article)
  assert.match(article.textContent, /First[\s\S]*Second/)
  assert.equal(article.querySelector('code')?.textContent.trim(), '## Code')
  await nextTask()
  const saved = await files[2]?.text()
  assert.ok(saved)
  for (const output of [saved, article.innerHTML]) {
    assert.match(output, /Before\s+After/)
    assert.match(output, /End\./)
  }

  const ed = document.querySelector<Editor>('#editor')
  assert.ok(ed)
  click('close')
  await t.test('a chapter can use later definitions when reading, printing and exporting', async () => {
    window.dispatchEvent(new window.Event('beforeprint'))
    const printed = document.querySelector('#print-copy')
    window.dispatchEvent(new window.Event('afterprint'))
    click('more')
    click('export-one')
    chooseExport('md')
    click('more')
    click('preview')
    click('html')
    const chapter = await files[3]?.text(), html = await files[4]?.text()
    assert.ok(chapter && html)
    assert.doesNotMatch(chapter + html, /End\./i)
    assert.equal(chapter, roundTrip(imported, 0))
    assert.doesNotMatch(chapter, /1922/)
    assert.equal(filename, 'First.html')
    assert.equal(document.querySelector('#modal-heading')?.innerHTML, 'First<sup>1</sup>')
    assert.match(html, /<h1 dir="auto">First<sup>1<\/sup><\/h1>/)
    assert.match(html, /<li dir="auto">1922\.<\/li>/)
    for (const root of [printed, document.querySelector('#modal .prose'), read(chapter), read(saved),
      new DOMParser().parseFromString(html, 'text/html')]) {
      assert.equal(root?.querySelector('a')?.href, 'https://example.org/map')
      assert.equal(root?.querySelector('.footnotes em')?.textContent, 'May')
    }
    assert.equal(ed.querySelector('.link')?.textContent, 'Map')
    assert.doesNotMatch(ed.value, /example.org/)
  })
  click('close')
  await t.test('the chapter menu opens submission details and downloads a Word file with later definitions', async () => {
    click('chapters')
    click('export-one')
    chooseExport('docx')
    const form = document.querySelector<HTMLFormElement>('#submission')
    assert.ok(form)
    for (const [name, value] of Object.entries({legalName:'Ada', address:'Prague', phone:'123', email:'ada@example.org'})) {
      const field = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)
      assert.ok(field)
      field.value = value
    }
    form.dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    const file = files.at(-1)
    assert.ok(file)
    assert.equal(file.type, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    const parts = await file.text()
    assert.match(parts, /Book.*?1.*? - .*?First/)
    assert.match(parts, /1922\./)
    assert.match(parts, /May/)
    assert.doesNotMatch(parts, /End\.|example\.org\/map/)
    assert.equal(store.dirty(), false)
  })
  await t.test('the reader, HTML and Markdown number title, chapter and body notes in order', async () => {
    click('project-menu')
    click('view-book')
    click('html')
    const html = await files.at(-1)?.text()
    assert.ok(html)
    const page = new DOMParser().parseFromString(html, 'text/html')
    assert.equal(filename, 'Book.html')
    assert.equal(page.title, 'Book')
    assert.equal(saved, roundTrip(imported))
    const preview = document.querySelectorAll('#modal-heading, #modal .prose > *')
    for (const [heading, blocks] of [['h2', preview], ['h1', page.body.children], ['h1', read(saved).children]] as const) {
      assert.deepEqual(Array.from(blocks, el => el.localName), [heading, 'h2', 'p', 'p', 'pre', 'p', 'h2', 'p', 'ol'])
      assert.equal(blocks[0]?.innerHTML, '<em>Book</em><sup>1</sup>')
      assert.equal(blocks[1]?.innerHTML, 'First<sup>2</sup>')
      assert.equal(blocks[3]?.querySelector('sup')?.textContent, '3')
      assert.equal(blocks[6]?.textContent, 'Second')
      const notes = blocks[8]
      assert.ok(notes && notes.matches('ol.footnotes'))
      assert.deepEqual([...notes.children].map(el => el.outerHTML),
        ['<li dir="auto">First edition.</li>', '<li dir="auto">1922.</li>', '<li dir="auto">In <em>May</em>.</li>'])
    }
    click('close')
  })
  await t.test('the split dialog explains moving to a paragraph or having no earlier break', () => {
    for (const word of ['After', 'Code', 'See']) {
      const at = ed.value.indexOf(word)
      ed.focus()
      ed.setSelectionRange(at)
      click('chapters')
      click('split')
      const form = document.querySelector('#naming')
      if (word === 'After') {
        assert.equal(form, null)
        assert.match(document.querySelector('#modal')?.textContent ?? '', /start of a later paragraph/)
      } else {
        assert.ok(form, word)
        assert.equal(/last paragraph break/i.test(form.textContent), word === 'Code', word)
      }
      click('close')
    }
  })

  // Let the export and split subtests finish before switching the store to conflict responses.
  await nextTask()
  // A chapter changed after an echo jump cannot be overwritten by typing.
  {
    const [first, second] = imported.chapters
    assert.ok(first && second)
    const original = [first.text, second.text] as const
    first.text = 'Snow.[^1]\n\n[^1]: Winter'
    const source = second.text = 'In Prague.[^1] Rain rain.\n\n[^1]: Autumn'
    // Allow the local analysis fallback to run, keeping long timers disabled.
    stub(globalThis, 'setTimeout', (fn: () => void, delay: number) => delay ? 0 : timeout(fn, 0))
    click('craft')
    await nextTask()
    const select = document.querySelector<HTMLSelectElement>('[data-change="chapter"]')
    assert.ok(select)
    select.value = second.id
    select.dispatchEvent(new window.Event('change', {bubbles:true}))
    await nextTask()
    for (const panel of document.querySelectorAll('details')) panel.dispatchEvent(new window.Event('toggle'))
    const jump = document.querySelector<HTMLButtonElement>('.craft-echoes button')
    assert.ok(jump)
    jump.click()
    await nextTask()
    const selected = document.querySelector<Editor>('#editor')
    assert.ok(selected)
    assert.equal(document.getSelection()?.toString(), 'rain')
    second.text = 'A newer draft.'
    selected.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertText', data:'mist', cancelable:true}))
    assert.equal(second.text, 'A newer draft.')
    assert.equal(selected.value, source)
    assert.match(document.querySelector('#toast')?.textContent ?? '', /manuscript changed/)
    first.text = original[0]
    second.text = original[1]
    stub(globalThis, 'setTimeout', () => 0)
  }

  // Book Markdown export keeps chapter boundaries for untitled chapters on reimport.
  {
    const original = imported.chapters
    imported.chapters = ['# Arrival\nFirst.', '# Departure\nSecond.', '## Home\nThird.'].map((text,i) =>
      ({id:String(i), title:'', text}))
    click('project-menu')
    click('book-export')
    chooseExport('md')
    imported.chapters = original
    const exported = await files.at(-1)?.text()
    assert.ok(exported)
    assert.deepEqual(exported.match(/^## .+$/gm), ['## Arrival', '## Departure', '## Home'])
    const copy = await importBook(exported, 'Reimported')
    assert.ok(copy, document.querySelector('#modal')?.textContent)
    assert.deepEqual(copy.chapters.map(c => c.title), ['', '', ''])
    assert.deepEqual(copy.chapters.map(c => c.text), ['# Arrival\nFirst.', '# Departure\nSecond.', '## Home\nThird.'])
  }

  // Scene headings stay inside their chapters on Markdown reimport.
  {
    const first = {id:'a', title:'', text:'## Arrival\nFirst.\n\n## Departure\nSecond.'}
    const second = {id:'b', title:'Part Two', text:'Opening.\n\n## Home\nThird.\n\n~~~\n\n[wordhoard-chapter:title]: #4\n\n## Code\n~~~'}
    const last = {id:'c', title:'Last', text:'## Arrival\n\nFourth.'}
    const untitled = {id:'d', title:'', text:'No heading here.'}
    for (const chapters of [[first], [first, second, last, untitled]]) {
      const book = projects.get(document.querySelector<Editor>('#editor')?.dataset.project ?? '')
      assert.ok(book)
      const original = book.chapters
      book.chapters = chapters
      click('project-menu')
      click('book-export')
      chooseExport('md')
      book.chapters = original
      const exported = await files.at(-1)?.text()
      assert.ok(exported)
      assert.deepEqual([...read(exported).querySelectorAll('h2')].map(h => h.textContent),
        chapters.length === 1 ? ['Arrival', 'Departure'] : ['Arrival', 'Departure', 'Part Two', 'Home', 'Last', 'Arrival', 'Chapter 4'])
      const copy = await importBook(exported, 'Book with scenes ' + chapters.length)
      assert.ok(copy, document.querySelector('#modal')?.textContent)
      assert.deepEqual(copy.chapters.map(c => [c.title, c.text]), chapters.map(c => [c.title, c.text]))
    }
    const ordinary = await importBook('[wordhoard-chapter:title]: #2\n\n## First\n\nOne.\n\n## Last\n\nTwo.', 'Ordinary Markdown')
    assert.deepEqual(ordinary?.chapters.map(c => c.title), ['First', 'Last'])
    assert.doesNotMatch(JSON.stringify(ordinary), /wordhoard-chapter/)
  }

  // Another window saved after this one opened. Export and show the text on disk.
  const open = projects.get(document.querySelector<Editor>('#editor')?.dataset.project ?? '')
  assert.ok(open)
  const newest = {...open, revision:open.revision+1, chapters:open.chapters.map(({id, title}) => ({id, title, text:'Newest words.'}))}
  for (const online of [true, false]) {
    stub(globalThis, 'fetch', async () => online ? Response.json({entries:[], projects:[newest]}) : Promise.reject(Error('Offline')))
    for (const [menu, action] of [['project-menu','book-export'], ['more','export-one'], ['project-menu','view-book'], ['more','preview']] as const) {
      click(menu)
      click(action)
      assert.ok(document.querySelector<HTMLElement>('.modal-body')?.inert)
      await nextTask()
      assert.ok(!document.querySelector<HTMLElement>('.modal-body')?.inert)
      let text = document.querySelector('#modal')?.textContent
      assert.equal(text?.includes('Couldn’t check for newer writing.'), !online, action)
      if (action.includes('export')) {
        chooseExport('md')
        text = await files.at(-1)?.text()
      }
      assert.equal(text?.includes('Newest words.'), online, action)
    }
    click('close')
  }

  // Even cancelling the browser download must leave a recoverable draft.
  const savedEntry = {...entry, revision:10}, savedBook = {...imported, revision:10}
  stub(globalThis, 'fetch', async (_url: string, options: RequestInit) => options.method === 'PUT'
    ? Response.json({entry:savedEntry, project:savedBook}, {status:409})
    : Response.json({entries:[savedEntry], projects:[savedBook]}))
  const raw = 'A paragraph.\n\nA second paragraph.'
  const draftTitle = 'Working title'
  const day = store.entryFor()
  day.title = draftTitle
  for (const project of [structuredClone(imported), null]) {
    recordEdit(day, project ? 'Private journal text.' : raw, Date.now())
    if (project) {
      project.title = draftTitle
      const chapter = project.chapters[0]
      assert.ok(chapter)
      chapter.title = draftTitle
      recordManuscriptEdit(day, project, chapter, raw+'\n\n<!-- ordinary words -->', Date.now())
    }
    store.mark(project, day)
    assert.equal(await store.flush(), false)
    click('save')
    click('reload-version')
    await nextTask()
    const draft = await files.at(-1)?.text()
    assert.ok(draft)
    if (project) {
      assert.equal(files.at(-1)?.type, 'application/json')
      assert.doesNotMatch(draft, /Private journal text|"credit"|"entered"/)
      const {projects, entries, dayDrafts} = previewImport('draft.json', draft, day.date)
      assert.deepEqual([entries, dayDrafts], [[], []])
      const [copy] = projects
      assert.ok(copy)
      assert.equal(copy.title, draftTitle)
      assert.equal(copy.credit, undefined)
      assert.notEqual(copy.id, project.id)
      assert.deepEqual(copy.chapters.map(c => [c.title,c.text]), project.chapters.map(c => [c.title,c.text]))
    } else {
      assert.ok(draft.includes(raw) && draft.includes(draftTitle))
      assert.doesNotMatch(draft, /ordinary words|## Second/)
    }
    assert.ok(Object.keys(localStorage).some(k => k.startsWith('ink:draft-') && localStorage.getItem(k)?.includes('A second paragraph.')))
    assert.equal(store.dirty(), false)
  }
  assert.equal(store.drafts().filter(d => d.retained).length, 2)
  // With storage full, keep the live draft until the writer explicitly discards it.
  stub(globalThis, 'localStorage', {setItem() { throw new DOMException('Full', 'QuotaExceededError') }})
  recordEdit(day, raw + '\n\nOne last paragraph.', Date.now())
  store.mark(null, day)
  assert.equal(await store.flush(), false)
  click('save')
  click('reload-version')
  await nextTask()
  assert.equal(store.unsaved()?.entry?.text, day.text)
  assert.ok((await files.at(-1)?.text())?.includes(day.text))
  click('draft')
  assert.ok((await files.at(-1)?.text())?.includes(day.text))
  click('discard-version')
  await nextTask()
  assert.equal(store.dirty(), false)

  // Drafts of two days return to their own dates with their titles.
  const days = [{...day, date:'2026-03-10', title:'The funeral', text:'It rained.'}, {...day, date:'2026-03-11', text:'Second day.'}]
  for (const page of days) {
    store.mark(null, page)
    store.endWritingDay()
  }
  document.querySelector<HTMLDialogElement>('#modal')?.close()
  click('save')
  await nextTask()
  click('draft')
  const found = parseFile(filename, await files.at(-1)?.text() ?? '', '2026-03-12', 0)
  assert.deepEqual(found.map(e => [e.date, e.title ?? '', e.text]), days.map(e => [e.date, e.title ?? '', e.text]))
  store.discardLocal()
})
