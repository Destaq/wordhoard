import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { blankEntry, countWords, iso, plainWords, words } from '../src/journal.ts'
import { inspectProse } from '../src/insights.ts'
import type { Editor } from '../src/editor.ts'
import type { Entry, ProjectUpdate } from '../src/types.ts'
import { markdown } from '../src/markdown.ts'
import { plainText } from '../src/prose.ts'
import { exportBackup, exportText } from '../src/transfer.ts'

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

test('the writer handles reading view, exports, imported books and draft recovery', async t => {
  const entry = {...blankEntry(iso()), revision:1}
  document.body.innerHTML = `<header id="mast"></header><main id="main"></main><div id="toast"></div><dialog id="modal"></dialog><div id="dock"><div class="dock-inner">
    <button data-action="new"></button><button id="save" data-action="save"></button><button id="wordcount"></button><div id="tools"></div></div></div>`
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
    doc.revision++
    if ('chapters' in doc) {
      if (doc.activity) doc.activity.revision++
      delete doc.editedChapters
    }
    return Response.json(doc)
  })
  stub(globalThis, 'setInterval', () => 0)
  stub(globalThis, 'requestAnimationFrame', () => 0)
  for (const name of ['Event','matchMedia','localStorage','location','scrollY','innerHeight','HTMLFormElement','FormData'] as const) stub(globalThis, name, window[name])
  await import('../src/app.ts')
  const timeout = setTimeout
  const nextTask = () => new Promise(resolve => timeout(resolve, 0))
  await nextTask()
  const editor = document.querySelector<Editor>('#editor')
  assert.ok(editor, document.querySelector('#main')?.textContent)
  const files: Blob[] = []
  stub(URL, 'createObjectURL', (blob: Blob) => { files.push(blob); return 'blob:file' })
  stub(window.HTMLAnchorElement.prototype, 'click', () => {})
  stub(globalThis, 'setTimeout', () => 0)
  function click(action: string) {
    const button = document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)
    assert.ok(button, action)
    button.click()
  }
  await t.test('typed <!-- x --> is literal prose in the reader, exports, clipboard and word count', async () => {
    const source = '<!-- x -->'
    editor.focus()
    for (const ch of source) editor.insertText(ch)
    assert.equal(editor.value, source)
    assert.equal(editor.textContent, source)
    assert.equal(editor.querySelector('.mk'), null)
    assert.equal(countWords(editor.value), 1)
    assert.equal(document.querySelector('#wordcount')?.textContent, '1 word')
    const day = {...entry, text:editor.value}
    assert.ok(exportText([day]).endsWith(source))
    assert.ok(exportBackup([day]).includes(source))
    editor.setSelectionRange(0, source.length)
    const clipboardData = new DataTransfer()
    editor.dispatchEvent(new ClipboardEvent('copy', {clipboardData, bubbles:true, cancelable:true}))
    assert.deepEqual(JSON.parse(clipboardData.getData('application/x-wordhoard')), {markdown:source, definitions:''})
    assert.equal(clipboardData.getData('text/plain'), source)
    window.dispatchEvent(new window.Event('beforeprint'))
    const printed = document.querySelector('#print-copy')
    window.dispatchEvent(new window.Event('afterprint'))
    assert.equal(document.querySelector('#print-copy'), null)
    click('more')
    click('export-one')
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
  })

  const store = await import('../src/store.ts')
  assert.ok(await store.flush())
  const book = '## First\nBefore After\n\nSee [Map][city] and [^date].\n\n~~~\n## Code\n~~~\n\n## Second\nEnd.\n\n[city]: https://example.org/map\n[^date]: In *May*.'
  click('new')
  const form = document.querySelector('form')
  const title = document.querySelector<HTMLInputElement>('#title')
  const file = document.querySelector<HTMLInputElement>('#source')
  const kind = document.querySelector<HTMLInputElement>('[value=book]')
  assert.ok(form && title && file && kind)
  title.value = 'Book'
  kind.checked = true
  stub(file, 'files', [{text:async () => book}])
  form.dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
  await nextTask()
  const {projects} = store
  const imported = [...projects.values()][0]
  assert.ok(imported, document.querySelector('#modal')?.textContent)
  assert.deepEqual(imported.chapters.map(c => c.title), ['First', 'Second'])
  await t.test('the live count and chapters list exclude reference IDs and footnote definitions', () => {
    assert.equal(document.querySelector('#chapterTotal')?.textContent, '6 words')
    click('chapters')
    assert.deepEqual([...document.querySelectorAll('.chapter-row small')].map(el => el.textContent), ['6 words', '1 word'])
    click('close')
  })
  click('project-menu')
  click('book-export')
  click('view-book')
  const article = document.querySelector('#modal .prose')
  assert.ok(article)
  assert.match(article.textContent, /First[\s\S]*Second/)
  assert.equal(article.querySelector('code')?.textContent.trim(), '## Code')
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
    click('preview')
    click('html')
    const chapter = await files[3]?.text(), html = await files[4]?.text()
    assert.ok(chapter && html)
    assert.doesNotMatch(chapter + html, /End\./i)
    for (const root of [printed, document.querySelector('#modal .prose'), read(chapter), read(saved),
      new DOMParser().parseFromString(html, 'text/html')]) {
      assert.equal(root?.querySelector('a')?.href, 'https://example.org/map')
      assert.equal(root?.querySelector('.footnotes em')?.textContent, 'May')
    }
    assert.equal(ed.querySelector('.link')?.textContent, 'Map')
    assert.doesNotMatch(ed.value, /example.org/)
  })
  click('close')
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
        assert.match(document.querySelector('#modal')?.textContent ?? '', /no paragraph break/)
      } else {
        assert.ok(form, word)
        assert.equal(/moved.*paragraph/i.test(form.textContent), word === 'Code', word)
      }
      click('close')
    }
  })

  // Even cancelling the browser download must leave a recoverable draft.
  const savedEntry = {...entry, revision:10}, savedBook = {...imported, revision:10}
  stub(globalThis, 'fetch', async (_url: string, options: RequestInit) => options.method === 'PUT'
    ? Response.json({entry:savedEntry, project:savedBook}, {status:409})
    : Response.json({entries:[savedEntry], projects:[savedBook]}))
  const raw = 'A paragraph.\n\nA second paragraph.'
  const draftTitle = 'Working title'
  const day = store.entryFor()
  day.text = raw
  day.title = draftTitle
  for (const project of [structuredClone(imported), null]) {
    if (project) {
      project.title = draftTitle
      const chapter = project.chapters[0]
      assert.ok(chapter)
      chapter.title = draftTitle
      chapter.text = raw
    }
    store.mark(project, project ? null : day)
    assert.equal(await store.flush(), false)
    click('save')
    click('reload-version')
    await nextTask()
    const draft = await files.at(-1)?.text()
    assert.ok(draft && draft.includes(raw), draft)
    assert.ok(draft.includes(draftTitle))
    if (project) assert.ok(draft.includes('## Second'))
    assert.ok(Object.keys(localStorage).some(k => k.startsWith('ink:draft-') && localStorage.getItem(k)?.includes('A second paragraph.')))
    assert.equal(store.dirty(), false)
  }
  assert.equal(store.drafts().filter(d => d.retained).length, 2)
  // With storage full, keep the live draft until the writer explicitly discards it.
  stub(globalThis, 'localStorage', {setItem() { throw new DOMException('Full', 'QuotaExceededError') }})
  day.text = raw + '\n\nOne last paragraph.'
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
})
