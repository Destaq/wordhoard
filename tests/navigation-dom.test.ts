import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import './dom.mjs'
import { blankEntry, dailyCount, iso, shift } from '../src/journal.ts'
import type { Editor } from '../src/editor.ts'
import type { Project, ProjectUpdate, Entry } from '../src/types.ts'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector)
  assert.ok(node, selector)
  return node
}
const editor = () => get<Editor>('#editor')
async function click(selector: string) {
  get(selector).click()
  await tick()
}
function field(selector: string, text: string) {
  const input = get<HTMLInputElement>(selector)
  input.value = text
  input.dispatchEvent(new InputEvent('input', {bubbles:true}))
}
async function key(key: string, modifiers: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body
  const event = new KeyboardEvent('keydown', {bubbles:true, cancelable:true, key, ...modifiers})
  // Happy DOM treats every Alt press as AltGraph. Browsers can report either.
  if (modifiers.modifierAltGraph !== undefined)
    event.getModifierState = key => key === 'AltGraph' && !!modifiers.modifierAltGraph
  target.dispatchEvent(event)
  await tick()
  return event.defaultPrevented
}

// Run navigation through the real DOM, editor and store. Only the HTTP
// transport is replaced, retaining every revision submitted by the writer.
test('navigation through a writing session', async t => {
  const index = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')
  document.body.innerHTML = index.split('<body>')[1]?.split('</body>')[0] ?? ''
  const today = iso(), old = shift(today, -4)
  const start = 'Mira went home.\n\n***\n\nMira stayed.[^a]\n\n[^a]: Hidden note'
  const openingId = crypto.randomUUID(), shoreId = crypto.randomUUID()
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Journey', archived:false, revision:1, updatedAt:2,
    chapters:[{id:openingId, title:'', text:start, written:5}, {id:shoreId, title:'', text:'## The shore\n\nMira waited.'}]}
  const day = {...blankEntry(today), revision:1, text:'Mira wrote.'}
  const past = {...blankEntry(old), title:'First steps', text:'A **secret** letter.\n\nAnother secret.', revision:1}
  const draftDay = {...blankEntry(shift(today,-40)), revision:1, projectWords:2}
  const draft = {projectId:book.id, projectTitle:book.title, chapterId:openingId, title:'',
    text:'Distant **secret**.', updatedAt:1}
  const archive = {...draft, chapterId:shoreId, title:'The end', text:'The end.\n\n[archive]: https://example.org/archive'}
  const notes = {...archive, chapterId:crypto.randomUUID(), text:'[^1]: For my sister.', updatedAt:3}
  const letter = {...draft, text:'I read [the letter][archive].[^1] Distant **secret**.\nLove, J.\n\n[local]: /mine', updatedAt:2,
    chapterOrder:[openingId,notes.chapterId,shoreId]}
  const books = [book], days = [day]
  let historyUnavailable = false
  const saved: ProjectUpdate[] = [], keptDays: string[] = []
  let holdSave: Promise<void> | undefined, holdProject: Promise<void> | undefined
  function stub(obj: object, name: string, value: unknown) {
    const original = Object.getOwnPropertyDescriptor(obj, name)
    Object.defineProperty(obj, name, {value, configurable:true})
    t.after(() => {
      if (original) Object.defineProperty(obj, name, original)
      else Reflect.deleteProperty(obj, name)
    })
  }
  stub(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/badges') return Response.json(JSON.parse(String(init.body)))
    if (init.method === 'PUT') {
      if (path.startsWith('/api/projects/')) {
        const draft: ProjectUpdate = JSON.parse(String(init.body))
        Reflect.deleteProperty(draft, 'saveId')
        if (holdProject) await holdProject
        saved.push(structuredClone(draft))
        const {editedChapters, editedChapter, joinedChapter, projectSize, activity, keepPrevious, ...body} = draft
        body.revision++
        books.push(body)
        if (activity) { activity.revision++; days.push(activity) }
        return Response.json({...body, activity})
      }
      const entry: Entry = JSON.parse(String(init.body))
      Reflect.deleteProperty(entry, 'saveId')
      if (Reflect.has(entry, 'keepPrevious')) keptDays.push(entry.date)
      Reflect.deleteProperty(entry, 'keepPrevious')
      if (holdSave) await holdSave
      entry.revision++
      days.push(entry)
      return Response.json(entry)
    }
    if (path.startsWith('/api/entries/') && path.endsWith('/revisions/list')) return Response.json({versions:days.slice(0,-1).reverse()})
    if (path.startsWith('/api/entries/') && path.includes('/revisions/')) return Response.json({entries:days.filter(e => path.endsWith('/' + e.revision))})
    if (path.endsWith('/revisions/list')) return Response.json({versions:books.slice(0,-1).reverse()})
    if (path.includes('/revisions/')) return Response.json({projects:books.filter(p => path.endsWith('/' + p.revision))})
    if (path.endsWith('/chapters')) return Response.json({chapters:path.includes(old)?[letter,notes]:[draft]})
    if (historyUnavailable && path.endsWith('/day-drafts')) return new Response(null, {status:503})
    if (path.endsWith('/day-drafts')) return Response.json({dayDrafts:[
      {...archive,date:today,text:'[archive]: https://example.org/new'},
      {...draft,date:draftDay.date,chapterId:crypto.randomUUID(),text:'[^1]: Deleted.\n\n[archive]: /private'},
      {...letter,date:old},{...notes,date:old},{...archive,date:draftDay.date}
    ]})
    return Response.json({entries:[day, past, draftDay], projects:[book]})
  })
  stub(navigator, 'platform', 'MacIntel')
  stub(window, 'innerWidth', 375)
  stub(globalThis, 'scrollBy', () => {})
  stub(document, 'fonts', {ready:Promise.resolve()})
  stub(globalThis, 'setInterval', () => 0)
  const frames: FrameRequestCallback[] = []
  let painted = false
  stub(globalThis, 'requestAnimationFrame', (fn: FrameRequestCallback) => {
    if (painted) queueMicrotask(() => fn(0))
    else frames.push(fn)
    return 1
  })
  for (const name of ['Event','matchMedia','getComputedStyle','localStorage','location','scrollY','scrollX','innerHeight','HTMLFormElement','FormData','ResizeObserver'] as const)
    stub(globalThis, name, window[name])
  await import('../src/app.ts')
  const store = await import('../src/store.ts')
  await tick()
  await t.test('the editor is ready before computing historical writing totals', async () => {
    assert.equal(editor().value, day.text)
    assert.equal(get('#writing-days').textContent, '')
    painted = true
    for (const frame of frames) frame(0)
    await tick()
    assert.match(get('#writing-days').textContent, /^Day 3/)
  })
  const mod = {metaKey:true}, option = {...mod, altKey:true}
  await t.test('recent documents, arrow keys and a heading open a chapter', async () => {
    await key('p', mod)
    assert.equal(get('#switch-results [aria-selected=true]').dataset.day, today)
    field('#switch-query', 'journey')
    await key('ArrowDown')
    assert.equal(get('#switch-results [aria-selected=true]').dataset.chapter, shoreId)
    await key('Enter')
    assert.equal(editor().dataset.chapter, shoreId)
    assert.match(get('[data-action=chapters]').textContent, /The shore/)
  })
  await t.test('chapter shortcuts remember both carets and scenes jump in place', async () => {
    editor().focus()
    editor().setSelectionRange(7)
    await key('ArrowLeft', option)
    const ed = editor()
    assert.equal(ed.dataset.chapter, openingId)
    ed.focus()
    await key('ArrowDown', option)
    assert.equal(ed.selectionStart, start.indexOf('***') + 4)
    await key('ArrowUp', option)
    assert.equal(ed.selectionStart, 0)
    await key('o', option)
    assert.equal(get('.scene-list [aria-current]').dataset.scene, '0')
    assert.equal(document.querySelectorAll('.outline-chapters button').length, 2)
    assert.equal(get('[data-scene="1"] small').textContent, '2')
    await key('ArrowDown')
    assert.ok(document.activeElement === get('[data-scene="1"]'))
    await click('[data-scene="1"]')
    assert.ok(!document.querySelector('.outline'))
    assert.ok(editor() === ed)
    assert.ok(document.activeElement === ed)
    ed.setSelectionRange(3)
    await key('ArrowRight', option)
    assert.equal(editor().selectionStart, 7)
    await key('ArrowLeft', option)
    assert.equal(editor().selectionStart, 3)
  })
  await t.test('a pinned outline marks the scene on screen and stays open across chapters', async t => {
    stub(window, 'innerWidth', 1600)
    // Happy DOM has no layout. Give every line of the book 100 pixels.
    let scrolled = 0, measured = 0
    const bounds = window.HTMLElement.prototype.getBoundingClientRect
    window.HTMLElement.prototype.getBoundingClientRect = function(this: HTMLElement) {
      measured++
      const line = this.matches('.ln,.book>section>h2') ? this : this.matches('.book>section') ? this.querySelector('h2') :
        this.matches('#editor,.chapter-copy') ? this.querySelector('.ln') : null
      const top = line ? [...document.querySelectorAll('.book :is(.ln,h2)')].filter(el => !el.closest('.outline')).indexOf(line) * 100 - scrolled : this.id === 'dock' ? 700 : 0
      return new window.DOMRect(0, top, 100, line ? 30 : 0)
    }
    const scroll = async (y: number) => {
      scrolled += y
      stub(globalThis, 'scrollY', scrolled)
      window.dispatchEvent(new window.Event('scroll'))
      await tick()
    }
    for (const target of [window, globalThis]) stub(target, 'scrollBy', (_: number, y: number) => { void scroll(y) })
    stub(document.documentElement, 'scrollHeight', 9000)
    t.after(() => {
      window.HTMLElement.prototype.getBoundingClientRect = bounds
      stub(globalThis, 'scrollY', 0)
      for (const target of [window, globalThis]) stub(target, 'scrollBy', () => {})
    })
    const line = innerHeight * .31
    const marks = () => [...document.querySelectorAll<HTMLElement>('.outline [aria-current]')].map(el =>
      (el.dataset.scene ?? el.dataset.chapter) + ' ' + el.getAttribute('aria-current'))
    await key('ArrowRight', option)
    await key('ArrowLeft', option)
    await key('o', option)
    assert.equal(get('.project-top [data-action=outline]').getAttribute('aria-expanded'), 'true')
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(0)
    // The opening's title, then its first scene.
    await scroll(-scrolled + 1)
    await scroll(-1)
    assert.deepEqual(marks(), ['0 location', openingId + ' page'])
    // The second scene starts on the blank line after the break. The caret
    // stays where it was, and moving it doesn't move the mark.
    await scroll(400 - line)
    assert.equal(get('#editor').children[3]?.textContent, '')
    assert.deepEqual(marks(), ['1 location', openingId + ' page'])
    ed.setSelectionRange(3)
    document.dispatchEvent(new window.Event('selectionchange'))
    await tick()
    assert.deepEqual(marks(), ['1 location', openingId + ' page'])
    // Reading on into another chapter lists its scenes.
    await scroll(400)
    assert.deepEqual(marks(), ['0 location', shoreId + ' page'])
    assert.deepEqual([...document.querySelectorAll('.scene-list button span')].map(el => el.textContent), ['The shore'])
    assert.equal(get('.scene-list small').textContent, '4')
    assert.ok(editor() === ed && document.activeElement === ed)
    assert.equal(ed.selectionStart, 3)
    // A row for the chapter being written returns to it with its caret.
    await click('.outline-chapters [data-chapter="' + openingId + '"]')
    assert.ok(editor() === ed && ed.selectionStart === 3)
    assert.deepEqual(marks(), ['0 location', openingId + ' page'])
    // A scene in another chapter opens it there, on the reading line.
    await scroll(-scrolled + 900 - line)
    await click('.scene-list [data-scene="0"]')
    await tick()
    assert.equal(editor().dataset.chapter, shoreId)
    assert.ok(document.activeElement === editor())
    assert.equal(Math.round(editor().caretRect(0).top), Math.round(line))
    assert.deepEqual(marks(), ['0 location', shoreId + ' page'])
    // From there the keys go back across the chapter, and stop at the ends.
    await key('ArrowUp', option)
    await tick()
    assert.equal(editor().dataset.chapter, openingId)
    assert.equal(editor().selectionStart, start.indexOf('***') + 4)
    await key('ArrowUp', option)
    assert.deepEqual(marks(), ['0 location', openingId + ' page'])
    await key('ArrowUp', option)
    assert.equal(get('#toast').textContent, 'At the first scene.')
    // With the caret out of sight they go on from the scene on screen.
    await scroll(-scrolled + 800 - line)
    assert.deepEqual(marks(), ['0 location', shoreId + ' page'])
    await key('ArrowUp', option)
    assert.equal(editor().selectionStart, start.indexOf('***') + 4)
    assert.deepEqual(marks(), ['1 location', openingId + ' page'])
    // A focused scene keeps its row while the page moves on to another chapter.
    get('.scene-list [data-scene="0"]').focus()
    await key('ArrowDown')
    const row = document.activeElement
    await scroll(-scrolled + 800 - line)
    assert.ok(document.activeElement === row)
    assert.equal(document.querySelectorAll('.scene-list button').length, 2)
    assert.deepEqual(marks(), ['1 location', openingId + ' page'])
    editor().focus()
    await tick()
    assert.deepEqual(marks(), ['0 location', shoreId + ' page'])
    // Opened from the keyboard, it lets go of its row to follow the page.
    await key('o', option)
    await key('o', option)
    assert.equal(document.activeElement?.getAttribute('aria-current'), 'location')
    await scroll(-scrolled + 1)
    await scroll(-1)
    assert.deepEqual(marks(), ['0 location', openingId + ' page'])
    assert.ok(document.activeElement === get('.outline'))
    await key('ArrowDown')
    assert.ok(document.activeElement === get('.scene-list [data-scene="1"]'))
    await key('Escape')
    assert.ok(!document.querySelector('.outline'))
    const shut = editor(), rect = shut.getBoundingClientRect
    measured = 0
    await scroll(200)
    assert.equal(measured, 0, 'a closed outline measures nothing')
    shut.getBoundingClientRect = () => { measured++; return rect.call(shut) }
    shut.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText'}))
    assert.equal(measured, 0, 'nor while someone types')
    shut.getBoundingClientRect = rect
  })
  await t.test('the chapter picker keeps Join in sync when reordering either way', async () => {
    await click('[data-action=chapters]')
    const join = () => get<HTMLButtonElement>('[data-action=join]')
    assert.equal(join().disabled, false)
    await click('.chosen [data-action=move-down]')
    const atEnd = join().disabled
    // A stale Join request must not leave the dialog stuck on Saving.
    join().disabled = false
    await click('[data-action=join]')
    const status = get('#change-status').textContent
    join().disabled = atEnd
    await click('.chosen [data-action=move-up]')
    const atStart = join().disabled
    await click('#modal [data-action=close]')
    assert.deepEqual([atEnd, status, atStart], [true, '', false])
  })
  await t.test('words typed while a switch waits for the save go to the chosen chapter', async () => {
    const first = editor(), before = first.value
    first.focus()
    first.setSelectionRange(before.length)
    first.insertText(' Late.')
    let release = () => {}
    holdProject = new Promise(resolve => { release = resolve })
    const other = [...document.querySelectorAll<HTMLElement>('.chapter-copy')][0]
    assert.ok(other)
    other.click()
    for (const letter of 'Hi x') await key(letter)
    await key('Backspace')
    await key('Enter')
    assert.equal(first.value, before + ' Late.')
    release()
    holdProject = undefined
    await tick(); await tick()
    assert.ok(editor() !== first)
    assert.ok(editor().value.startsWith('Hi \n'), editor().value)
    assert.equal(await window.wordhoard?.flush(), true)
    editor().undo()
    while (editor().value.startsWith('H')) editor().undo()
    await key('ArrowLeft', option)
    await key('ArrowRight', option)
    if (editor().dataset.chapter !== first.dataset.chapter) await key('ArrowLeft', option)
    editor().value = before
    editor().dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertReplacementText'}))
    assert.equal(await window.wordhoard?.flush(), true)
  })
  await t.test('new chapter opens without a dialog, a first heading names it, and the manual title wins', async () => {
    await click('[data-action=add-chapter]')
    assert.equal(get<HTMLDialogElement>('#modal').open, false)
    assert.equal(editor().value, '')
    assert.equal(get('[data-action=chapters]').textContent, 'Chapter 2')
    editor().focus()
    editor().insertText('# Arrival\n\nMira smiled.')
    await click('[data-action=chapters]')
    assert.equal(get('.chapter-row.chosen .pick').firstChild?.textContent, 'Arrival')
    await click('#modal [data-action=close]')
    await click('.book [data-action=name-chapter]')
    field('#title', 'Harbour')
    get('#naming').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    await tick()
    assert.equal(get('[data-action=chapters]').textContent, 'Harbour')
    assert.equal(editor().value, '# Arrival\n\nMira smiled.')
  })
  await t.test('split and join save dated chapters together and can be undone through history', async () => {
    await key('ArrowLeft', option)
    const before = dailyCount(store.entryFor())
    await click('[data-action=chapters]')
    await click('[data-action=split-scenes]')
    const split = books.at(-1)
    assert.ok(split)
    assert.equal(split.chapters.length, 4)
    assert.equal(saved.at(-1)?.editedChapters?.length, 2)
    assert.equal(split.chapters[1]?.split?.from, split.chapters[0]?.id)
    assert.equal(saved.at(-1)?.projectSize, 12)
    assert.equal(split.chapters[0]?.text, 'Mira went home.')
    assert.match(split.chapters[1]?.text ?? '', /Hidden note/)
    assert.equal(dailyCount(store.entryFor()), before)
    await click('[data-action=chapters]')
    await click('[data-action=join]')
    assert.equal(books.at(-1)?.chapters.length, 3)
    assert.equal(saved.at(-1)?.editedChapters?.length, 1)
    assert.equal(saved.at(-1)?.joinedChapter, split.chapters[1]?.id)
    assert.equal(saved.at(-1)?.projectSize, 12)
    assert.equal(dailyCount(store.entryFor()), before)
    await click('[data-action=versions]')
    await click('[data-action=version]')
    await click('[data-action=restore]')
    assert.deepEqual(books.at(-1)?.chapters, split.chapters)
    assert.equal(dailyCount(store.entryFor()), before)
  })
  await t.test('find and replace flushes unsaved prose first and can be undone in one step', async () => {
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(ed.value.length)
    ed.insertText(' Mira waved.')
    const count = dailyCount(store.entryFor()), before = ed.value
    await key('f', option)
    field('#find-query', 'Mira')
    field('#find-with', 'Dr Vera')
    assert.match(get('#find-count').textContent, /of 2/)
    await click('#replace-all')
    assert.equal(books.at(-2)?.chapters[0]?.text, before)
    assert.equal(books.at(-1)?.chapters[0]?.text, before.replaceAll('Mira', 'Dr Vera'))
    assert.equal(dailyCount(store.entryFor()), count - 1)
    await key('Escape')
    ed.undo()
    assert.equal(ed.value, before)
    assert.equal(dailyCount(store.entryFor()), count)
    await store.flush()
  })
  await t.test('the manuscript preview commits exactly the reviewed chapters in one save', async () => {
    const before = books.length, count = dailyCount(store.entryFor())
    await key('f', option)
    field('#find-query', 'Mira')
    field('#find-with', 'Dr Vera')
    await click('#replace-book')
    assert.equal(get('#changes-list').querySelectorAll('li').length, 5)
    assert.equal(books.length, before)
    await click('#changes-apply')
    assert.equal(books.length, before + 1)
    assert.equal(saved.at(-1)?.editedChapters?.length, 4)
    assert.equal(saved.at(-1)?.keepPrevious, true)
    assert.equal(dailyCount(store.entryFor()), count - 2)
    assert.ok(books.at(-1)?.chapters.every(c => c.text.includes('Dr Vera')))
  })
  await t.test('undoing a shorter manuscript replacement restores growth without adding hand entry', async () => {
    const prior = books.at(-1), original = structuredClone(store.entryFor())
    await key('f', option)
    field('#find-query', 'Dr Vera')
    field('#find-with', 'Mira')
    await click('#replace-book')
    await click('#changes-apply')
    assert.equal(dailyCount(store.entryFor()), dailyCount(original))
    assert.equal(store.entryFor().projectWords, original.projectWords)
    await key('f', option)
    field('#find-query', 'Mira')
    field('#find-with', 'Anne')
    await click('#replace-book')
    await click('#changes-apply')
    await click('[data-action=versions]')
    const undo = '[data-action=version][data-i="' + prior?.revision + '"]'
    assert.match(get(undo).textContent, /Before replacement/)
    await click(undo)
    await click('[data-action=restore]')
    assert.deepEqual(books.at(-1)?.chapters, prior?.chapters)
    assert.equal(saved.at(-1)?.keepPrevious, true)
    assert.equal(store.entryFor().projectWords, original.projectWords)
    assert.equal(dailyCount(store.entryFor()), dailyCount(original))
  })
  await t.test('a library hit jumps to the correct manuscript source offset, including the second sentence', async () => {
    await click('[data-go=library]')
    field('#find', '"Dr Vera"')
    await tick()
    const second = get<HTMLButtonElement>('.passage[data-chapter="' + openingId + '"] + .passage')
    assert.match(second.textContent, /waved/)
    second.click()
    await tick()
    assert.equal(editor().selectionStart, editor().value.lastIndexOf('Dr Vera'))
  })
  await t.test('a formatted journal hit opens in the reader and Cmd+F stays read-only', async () => {
    await click('[data-go=library]')
    await click('[data-shelf=journal]')
    assert.ok(get('.browse-year').textContent)
    assert.match(get('.browse-month summary').textContent, /words? · .*days? written/)
    field('#find', 'secret')
    await tick()
    await click('.passage + .passage')
    assert.ok(!document.querySelector('#editor'))
    assert.match(get('#main > article').textContent, /Another secret/)
    await key('f', mod)
    field('#find-query', 'secret')
    assert.equal(get('#find-count').textContent, '1 of 2')
    assert.equal(get('#find-toggle').hidden, true)
    await key('Escape')
    await key('p', mod)
    field('#switch-query', today)
    await key('Enter')
    assert.equal(editor().dataset.date, today)
  })
  await t.test('shorter and longer journal replacements leave hand entry alone', async () => {
    const before = dailyCount(store.entryFor())
    for (const [from, to] of [['Mira', 'Ms Vera'], ['Ms Vera', 'Lena']] as const) {
      await key('f', option)
      field('#find-query', from)
      field('#find-with', to)
      await click('#replace-one')
      assert.equal(editor().value, to + ' wrote.')
      assert.equal(dailyCount(store.entryFor()), before)
      await key('Escape')
    }
    // One word at a time shouldn't fill history with whole books.
    assert.deepEqual(keptDays, [])
    await click('#writer-more')
    await click('#modal [data-action=versions]')
    assert.match(get('[data-action=version]').textContent, /Before replacement/)
    await click('[data-action=version]')
    await click('[data-action=restore]')
    assert.equal(editor().value, 'Ms Vera wrote.')
    assert.equal(dailyCount(store.entryFor()), before)
    assert.deepEqual(keptDays, [today])
  })
  await t.test('selecting the same day or chapter in the switcher keeps its caret and undo', async () => {
    for (const destination of [today, 'journey']) {
      if (destination !== today) {
        await key('p', mod)
        field('#switch-query', destination)
        await key('Enter')
      }
      const ed = editor(), before = ed.value
      ed.focus()
      ed.setSelectionRange(2)
      ed.insertText('!')
      await key('p', mod)
      await key('Enter')
      assert.ok(editor() === ed)
      assert.ok(document.activeElement === ed)
      assert.equal(ed.selectionStart, 3)
      await key('z', mod)
      assert.equal(ed.value, before)
    }
    await store.flush()
  })
  await t.test('clicking the empty part of the page returns to the end of the writing', async () => {
    for (const destination of [today, 'journey']) {
      await key('p', mod)
      field('#switch-query', destination)
      await key('Enter')
      const ed = editor()
      ed.setSelectionRange(1)
      ed.blur()
      document.querySelector<HTMLElement>('#main')?.click()
      await tick(); await tick()
      assert.ok(document.activeElement === editor())
      assert.equal(editor().selectionStart, editor().value.length)
    }
  })
  await t.test('choosing the current chapter in Outline preserves the caret and undo', async () => {
    for (const width of [375, 1600]) {
      stub(window, 'innerWidth', width)
      const ed = editor(), before = ed.value
      ed.focus()
      ed.setSelectionRange(2)
      ed.insertText('!')
      await key('o', option)
      await click('.outline-chapters [aria-current=page]')
      assert.equal(!!document.querySelector('.outline'), width === 1600)
      assert.ok(document.activeElement === editor())
      assert.equal(editor().selectionStart, 3)
      await key('z', mod)
      assert.equal(editor().value, before)
      if (width === 1600) await key('Escape')
    }
    await store.flush()
  })
  await t.test('Find includes an automatically opened dated draft with no journal text', async () => {
    const live = store.projects.get(book.id)?.chapters.find(c => c.id === openingId)
    assert.ok(live)
    const title = live.title
    live.title = 'Private new title'
    await key('p', mod)
    field('#switch-query', draftDay.date)
    await key('Enter')
    await tick()
    assert.ok(get('#main > article').hidden)
    assert.match(get('#past-drafts article').textContent, /Distant secret/)
    // An untitled copy and its download name must not borrow a later heading.
    live.title = title
    assert.equal(get('#past-drafts summary span').textContent, '· Draft 1')
    let highlighted = ''
    const rect = window.Range.prototype.getBoundingClientRect
    stub(window.Range.prototype, 'getBoundingClientRect', function(this: Range) {
      highlighted = this.toString()
      return rect.call(this)
    })
    await key('f', mod)
    field('#find-query', 'secret')
    assert.equal(get('#find-count').textContent, '1 of 1')
    assert.ok(get('#find-toggle').hidden)
    assert.equal(highlighted, 'secret')
    await key('Escape')
    assert.ok(document.activeElement === get('#past-drafts article'))
  })
  await t.test('Find follows expanded dated drafts alongside the journal', async () => {
    await key('p', mod)
    field('#switch-query', old)
    await key('Enter')
    // A part of a pixel would move the picture in WebKit away from the page.
    const places: number[] = []
    const bounds = window.Range.prototype.getBoundingClientRect
    stub(window.Range.prototype, 'getBoundingClientRect', () => new window.DOMRect(0, 1000.6, 10, 20))
    stub(window, 'scrollTo', (_: number, y: number) => { places.push(y) })
    await key('f', mod)
    field('#find-query', 'secret')
    get('#find-next').click()
    get('#find-prev').click()
    stub(window.Range.prototype, 'getBoundingClientRect', bounds)
    assert.ok(places.length > 2 && places.every(y => y > 0 && Number.isInteger(y)), String(places))
    assert.equal(get('#find-count').textContent, '1 of 2')
    const details = get<HTMLDetailsElement>('#past-drafts details')
    details.open = true
    await tick()
    assert.equal(get('#find-count').textContent, '1 of 3')
    details.open = false
    await tick()
    assert.equal(get('#find-count').textContent, '1 of 2')
    await key('Escape')
  })
  async function downloadChapter() {
    let file: Blob | undefined
    stub(URL, 'createObjectURL', (blob: Blob) => { file = blob; return 'blob:file' })
    stub(window.HTMLAnchorElement.prototype, 'click', () => {})
    const timer = setTimeout
    stub(globalThis, 'setTimeout', () => 0)
    get('[data-action=copy-day]').click()
    stub(globalThis, 'setTimeout', timer)
    assert.ok(file)
    return file.text()
  }
  await t.test('a dated chapter reads and downloads shared references from that day and earlier ones', async () => {
    get<HTMLDetailsElement>('#past-drafts details').open = true
    await tick()
    const text = await downloadChapter()
    // The two lines stay apart in other apps.
    assert.match(text, /Distant \*\*secret\*\*\. {2}\nLove, J\.\n/)
    assert.match(text, /\[archive\]: https:\/\/example.org\/archive/)
    assert.match(text, /\[\^1\]: For my sister\./)
    assert.doesNotMatch(text, /The end|example.org\/new/)
    const article = get('#past-drafts article')
    assert.equal(article.querySelector('a')?.getAttribute('href'), 'https://example.org/archive')
    assert.equal(article.querySelector('.footnotes li')?.textContent, 'For my sister.')
  })
  await t.test('Mac caret and editing commands stay with the system', async () => {
    await click('[data-go=today]')
    for (const k of ['f', 'p', 'b', 'k', 's', 'F11']) {
      editor().focus()
      assert.equal(await key(k, {ctrlKey:true}), false, 'Ctrl+' + k)
    }
    assert.equal(await key('f', mod), true)
    await key('Escape')
  })
  await t.test('shortcuts need no Option key', async () => {
    await click('[data-go=library]')
    await click('[data-action=open]')
    editor().focus()
    assert.equal(await key('o', mod), true)
    assert.ok(document.querySelector('.outline'))
    assert.equal(await key('o', mod), true)
    editor().focus()
    assert.equal(await key('F', {...mod, shiftKey:true}), true)
    assert.equal(get('#modal-heading').textContent, 'Search manuscript')
    await click('#modal [data-action=close]')
    assert.equal(await key('ƒ', {...option, code:'KeyF'}), true)
    assert.equal(get('#find-replace').hidden, false)
    await key('Escape')
    assert.equal(await key('h', mod), false, '⌘ H hides the app')
    editor().focus()
    assert.equal(await key(']', mod), true)
    assert.equal(await key('[', mod), true)
    // Browsers differ on whether Shift changes the reported bracket.
    await key('{', {...mod, shiftKey:true})
    await key('[', {...mod, shiftKey:true})
    const first = editor().dataset.chapter
    await key('}', {...mod, shiftKey:true})
    assert.notEqual(editor().dataset.chapter, first)
    await key('{', {...mod, shiftKey:true})
    assert.equal(editor().dataset.chapter, first)
    for (const arrow of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
      assert.equal(await key(arrow, mod), false, arrow + ' stays with the system')
  })
  await t.test('AltGr punctuation is never a document shortcut', async () => {
    stub(navigator, 'platform', 'Win32')
    assert.equal(await key('[', {code:'KeyF', ctrlKey:true, altKey:true, modifierAltGraph:false}), false)
    assert.equal(await key('f', {code:'KeyF', ctrlKey:true, modifierAltGraph:true}), false)
    assert.equal(await key('f', {ctrlKey:true}), true)
    assert.ok(get('#find-replace').hidden)
    assert.equal(await key('h', {ctrlKey:true}), true)
    assert.equal(get('#find-replace').hidden, false)
    await key('Escape')
    assert.equal(await key('F', {ctrlKey:true, shiftKey:true}), true)
    assert.match(get('#modal-heading').textContent, /^Search /)
    await click('#modal [data-action=close]')
    await key('p', {ctrlKey:true})
    field('#switch-query', 'journey')
    await key('Enter')
    assert.equal(await key('ø', {code:'KeyO', ctrlKey:true, altKey:true, modifierAltGraph:false}), false)
    assert.equal(await key('O', {ctrlKey:true, shiftKey:true}), true)
    assert.ok(document.querySelector('.outline'))
    await key('Escape')
  })
  await t.test('typing after Escape saves at the replacement, never over an earlier selection', async () => {
    stub(navigator, 'platform', 'MacIntel')
    await click('[data-go=today]')
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(0, ed.value.length)
    ed.insertText('Other text.\n\nMira went home.')
    ed.setSelectionRange(0, 5)
    await key('f', option)
    field('#find-query', 'Mira')
    field('#find-with', 'Jo')
    await click('#replace-one')
    assert.equal(days.at(-1)?.text, 'Other text.\n\nJo went home.')
    await key('Escape')
    ed.insertText('!')
    await store.flush()
    assert.equal(days.at(-1)?.text, 'Other text.\n\nJo! went home.')
  })
  await t.test('a replacement waiting for the original draft to save can be cancelled or superseded', async () => {
    for (const cancel of ['Escape', 'change query']) {
      const ed = editor()
      ed.focus()
      ed.setSelectionRange(0, ed.value.length)
      ed.insertText('Keep this.\n\nMira went home. ' + cancel)
      const before = ed.value
      await key('f', option)
      field('#find-query', 'Mira')
      field('#find-with', 'Jo')
      const saving = Promise.withResolvers<void>()
      holdSave = saving.promise
      await click('#replace-all')
      assert.equal(ed.value, before)
      if (cancel === 'Escape') await key('Escape')
      else field('#find-query', 'Keep')
      holdSave = undefined
      saving.resolve()
      await tick()
      if (cancel !== 'Escape') await key('Escape')
      assert.equal(ed.value, before, cancel)
      assert.equal(days.at(-1)?.text, before, cancel)
    }
  })
  await t.test('a stale editor cannot replace a newer draft in the same entry', async () => {
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(0, ed.value.length)
    ed.insertText('Mira stayed.')
    await store.flush()
    await key('f', option)
    field('#find-query', 'Mira')
    field('#find-with', 'Jo')
    assert.equal(get('#find-count').textContent, '1 of 1')
    const entry = store.entryFor(), newer = entry.text + '\n\nA newer paragraph.'
    entry.text = newer
    await click('#replace-one')
    await key('Escape')
    assert.equal(entry.text, newer)
    ed.insertText('!')
    assert.equal(entry.text, newer)
  })
  await t.test('a manuscript preview rechecks the other chapters after waiting for the writer', async () => {
    await key('p', mod)
    field('#switch-query', 'journey')
    await key('Enter')
    const other = store.projects.get(book.id)?.chapters.find(c => c.id !== editor().dataset.chapter && c.text.includes('Dr Vera'))
    assert.ok(other)
    await key('f', option)
    field('#find-query', 'Dr Vera')
    field('#find-with', 'Jo')
    await click('#replace-book')
    const before = books.length
    get('#changes-apply').click()
    other.text += '\n\nA newer paragraph.'
    await tick()
    assert.equal(books.length, before)
    assert.match(get('#change-status').textContent, /changed/)
  })
  await t.test('unavailable earlier history still leaves the dated copy and same-day notes accessible', async () => {
    await click('#modal [data-action=close]')
    historyUnavailable = true
    await store.loadAll()
    await key('p', mod)
    field('#switch-query', old)
    await key('Enter')
    get<HTMLDetailsElement>('#past-drafts details').open = true
    await tick()
    const copy = await downloadChapter()
    assert.match(copy, /I read \[the letter\]\[archive\]/)
    assert.match(copy, /\[\^1\]: For my sister\./)
    historyUnavailable = false
    await click('[data-action=retry-drafts]')
    assert.match(await downloadChapter(), /\[archive\]: https:\/\/example.org\/archive/)
  })
  await t.test('reordering refreshes copied references without losing the selection or undo', async () => {
    const link = 'I read [the letter][archive].', source = link + '[^1]'
    const room: Project = {...book, id:crypto.randomUUID(), title:'Room #', revision:100, chapters:[
      {id:crypto.randomUUID(), title:'Letter', text:source},
      {id:crypto.randomUUID(), title:'North', text:'[archive]: https://north.example\n\n[^1]: North'},
      {id:crypto.randomUUID(), title:'South', text:'[archive]: https://south.example\n\n[^1]: South'},
    ]}
    store.projects.set(room.id, room)
    await key('p', mod)
    field('#switch-query', 'Room #')
    await key('Enter')
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(ed.value.length)
    ed.insertText(' Again.')
    ed.setSelectionRange(0, source.length)
    await click('[data-action=chapters]')
    await click('[data-action=move-up][data-i="2"]')
    await click('#modal [data-action=close]')
    assert.deepEqual([ed.selectionStart, ed.selectionEnd], [0, source.length])
    for (const markdown of [link, source]) {
      ed.setSelectionRange(0, markdown.length)
      const clipboardData = new DataTransfer()
      ed.dispatchEvent(new ClipboardEvent('copy', {clipboardData, cancelable:true}))
      const copy: unknown = JSON.parse(clipboardData.getData('application/x-wordhoard'))
      const definitions = '[archive]: https://south.example' + (markdown === source ? '\n\n[^1]: South' : '')
      assert.deepEqual(copy, {markdown, definitions})
    }
    ed.undo()
    assert.equal(ed.value, source)
    assert.equal(get('#editor .link').dataset.url, 'https://south.example')
    await store.flush()
  })
  await t.test('an earlier version retains the trailing hash in a book title', async () => {
    await click('[data-action=versions]')
    await click('[data-action=version]')
    assert.equal(get('#modal .prose h1').textContent, 'Room #')
  })
  await t.test('a new chapter from the keyboard keeps focus mode on', async () => {
    await click('#modal [data-action=close]')
    const id = editor().dataset.chapter
    editor().focus()
    await key('F11')
    assert.ok(document.body.classList.contains('focusing'))
    assert.equal(await key('Enter', mod), true)
    await store.flush()
    await tick()
    assert.notEqual(editor().dataset.chapter, id)
    assert.equal(editor().value, '')
    assert.ok(document.body.classList.contains('focusing'))
    await key('Escape')
  })
  await t.test('manuscript search includes unsaved words, opens the match and keeps its place', async () => {
    const shift = {...mod, shiftKey:true}
    await click('[data-go=library]')
    await click('[data-action=open]')
    const shown = () => editor().dataset.chapter
    const list = store.projects.get(book.id)?.chapters ?? [], ids = [list[0]?.id, list.at(-1)?.id]
    async function start(id: string | undefined, text: string) {
      if (shown() !== id) await click('.book h2 [data-chapter="' + id + '"]')
      assert.equal(shown(), id)
      editor().focus()
      editor().setSelectionRange(0)
      editor().insertText(text)
    }
    await start(ids[1], 'A **zebra** slept. ')
    await start(ids[0], 'Zebra one. Zebra two. ')
    const first = editor()
    assert.ok(!books.at(-1)?.chapters.some(c => c.text.includes('Zebra two')), 'not saved yet')
    // Widening Find carries the words and options along.
    await key('f', mod)
    field('#find-query', 'zebra')
    assert.match(get('#find-count').textContent, /of 2/)
    await click('#find-all')
    assert.ok(!document.querySelector('#document-find'))
    assert.equal(get<HTMLInputElement>('#all-query').value, 'zebra')
    assert.equal(get('#all-count').textContent, '3 matches in 2 scenes')
    assert.deepEqual([...document.querySelectorAll('#all-results mark')].map(m => m.textContent), ['Zebra', 'Zebra', 'zebra'])
    // The second match is in the open scene, so its undo history stays.
    await key('ArrowDown')
    await key('Enter')
    assert.ok(editor() === first)
    assert.equal(first.selectionStart, 'Zebra one. '.length)
    await key('F', shift)
    assert.equal(get('#all-results [aria-selected=true]').id, 'hit-1')
    await key('ArrowDown')
    await key('Enter')
    assert.equal(editor().dataset.chapter, ids[1])
    assert.equal(editor().selectionStart, 'A **'.length)
    assert.ok(books.at(-1)?.chapters.some(c => c.text.includes('Zebra two')), 'the scene left behind was saved')
    await key('F', shift)
    assert.equal(get('#all-results [aria-selected=true]').id, 'hit-2')
    get('#all-case').click()
    assert.equal(get('#all-count').textContent, '1 match in 1 scene')
    get('#all-case').click()
    // Replacing goes through the same preview, save and version as Find.
    await click('#all-toggle')
    get<HTMLInputElement>('#all-with').value = 'horse'
    await click('#all-preview')
    assert.equal(get('#changes-list').querySelectorAll('li').length, 3)
    await click('#changes-apply')
    assert.ok(books.at(-1)?.chapters.every(c => !/zebra/i.test(c.text)))
    await click('[data-action=versions]')
    assert.match(get('[data-action=version]').textContent, /Before replacement/)
    assert.ok(books.at(-2)?.chapters.some(c => c.text.includes('Zebra two')))
    await click('#modal [data-action=close]')
  })
  await t.test('from a journal day the same shortcut searches every entry', async () => {
    await click('[data-go=today]')
    await key('F', {...mod, shiftKey:true})
    assert.equal(get('#modal-heading').textContent, 'Search journal')
    assert.ok(get('#all-toggle').hidden)
    field('#all-query', 'secret')
    assert.equal(get('#all-count').textContent, '2 matches in 1 day')
    assert.match(get('#all-results h3').textContent, /^First steps/)
    await key('ArrowDown')
    await key('Enter')
    assert.ok(!document.querySelector('#editor'))
    assert.match(get('#main > article').textContent, /Another secret/)
    await click('[data-go=today]')
  })
  await t.test('from the other pages it goes to the Library search', async () => {
    await click('[data-go=settings]')
    await key('F', {...mod, shiftKey:true})
    await tick()
    assert.ok(document.activeElement === get('#find'))
  })
  await t.test('outside the Mac app the browser underlines misspelled words', async () => {
    const toggle = async () => {
      await click('[data-go=settings]')
      const box = get<HTMLInputElement>('[data-opt=spell]')
      assert.equal(box.closest('label')?.textContent, 'Underline misspelled words')
      box.checked = !box.checked
      box.dispatchEvent(new Event('change'))
      await click('[data-go=write]')
      return editor().spellcheck
    }
    const before = await toggle()
    assert.equal(await toggle(), !before)
  })
  await t.test('words typed while a move waits never replace a selected passage', async () => {
    const id = crypto.randomUUID()
    store.projects.set(id, {...book, id, title:'Tale #', kind:'story',
      chapters:['One', 'Two'].map(text => ({id:crypto.randomUUID(), title:'', text}))})
    await key('p', mod)
    field('#switch-query', 'Tale #')
    await key('Enter')
    const ed = editor(), save = Promise.withResolvers<void>()
    ed.insertText('!')
    ed.setSelectionRange(0, ed.value.length)
    // A real press on the page drops the browser's selection.
    document.getSelection()?.removeAllRanges()
    holdProject = save.promise
    get('.chapter-copy').click()
    for (const letter of ' Hi') await key(letter)
    save.reject(Error('offline'))
    for (let i = 0; i < 6; i++) await tick()
    holdProject = undefined
    assert.equal(ed.value, '!One Hi')
    await click('#modal [data-action=retry]')
    assert.equal(store.projects.get(id)?.chapters[0]?.text, '!One Hi')
  })
})
