import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { createEditor } from '../src/editor.ts'
import { blankEntry, dailyCount, recordEdit, recordImport } from '../src/journal.ts'
import type { Project } from '../src/types.ts'

test('the find bar navigates, replaces and previews without changing the document until commit', async t => {
  document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="dock"></div><div id="toast"></div>'
  const {openFind, closeFind, openPastFind} = await import('../src/find.ts')
  const {$, modal} = await import('../src/ui.ts')
  const text = 'One **red** horse. Red red red.'
  const project: Project = {id:'book', title:'Book', kind:'book', revision:1, updatedAt:2, archived:false, chapters:[
    {id:'1', title:'Start', text},
    {id:'2', title:'End', text:'red fox. '.repeat(48)},
  ]}
  const editor = createEditor()
  editor.dataset.chapter = '1'
  editor.value = text
  $('#main').append(editor)
  t.after(() => { closeFind(); editor.dispose() })
  const enter = (key: string, shiftKey = false) => {
    const event = new KeyboardEvent('keydown', {key, shiftKey, cancelable:true, bubbles:true})
    document.activeElement?.dispatchEvent(event)
    assert.ok(event.defaultPrevented)
  }
  const field = (selector: string) => $<HTMLInputElement>(selector)
  let commit: Map<string, string> | undefined
  const actions = {
    replace: async (next: string, caret: number) => editor.applyReplacement(next, caret),
    replaceBook(changes: Map<string, string>) { commit = changes },
    chapterName: () => 'Chapter',
  }
  const at = text.indexOf('red')
  editor.focus()
  editor.setSelectionRange(at, at + 3)
  openFind(editor, project, false, actions)
  assert.ok(document.activeElement === $('#find-query'))
  assert.equal(field('#find-query').value, 'red')
  assert.equal($('#find-count').textContent, '1 of 4')
  assert.equal($('#find-toggle').getAttribute('aria-expanded'), 'false')
  enter('Enter', true)
  assert.equal($('#find-count').textContent, '4 of 4')
  enter('Enter')
  enter('Enter')
  enter('Escape')
  assert.ok(document.activeElement === editor)
  // Nothing stays marked, and typing goes on after the word.
  assert.deepEqual([editor.selectionStart, editor.selectionEnd], [text.indexOf('Red') + 3, text.indexOf('Red') + 3])
  editor.setSelectionRange(text.indexOf('Red'), text.indexOf('Red') + 3)
  openFind(editor, project, true, actions)
  assert.equal($('#find-toggle').getAttribute('aria-expanded'), 'true')
  field('#find-case').click()
  assert.equal($('#find-count').textContent, '1 of 1')
  field('#find-with').value = 'blue'
  field('#find-with').focus()
  enter('Enter')
  await Promise.resolve()
  assert.equal(editor.value, 'One **red** horse. blue red red.')
  editor.undo()
  assert.equal(editor.value, text)
  field('#find-case').click()
  // Avoid leaving the success toast timer open after this test finishes.
  const timer = globalThis.setTimeout
  globalThis.setTimeout = () => 0
  t.after(() => { globalThis.setTimeout = timer })
  $('#replace-all').focus()
  $('#replace-all').click()
  await Promise.resolve()
  assert.ok(document.activeElement === $('#find-with'))
  assert.equal(editor.value, 'One **blue** horse. blue blue blue.')
  editor.undo()
  assert.equal(editor.value, text)
  editor.redo()
  assert.equal(editor.value, 'One **blue** horse. blue blue blue.')
  editor.undo()
  assert.equal(editor.value, text)
  $('#replace-book').click()
  assert.ok(modal.open)
  assert.equal(commit, undefined)
  assert.equal(modal.querySelectorAll('li').length, 50)
  const sample = modal.querySelectorAll('li')[24]?.textContent ?? ''
  assert.ok(/^…fox\. .* red → blue fox\. .* red…$/.test(sample), sample)
  assert.equal($('#changes-count').textContent, '1–50 of 52')
  $('#changes-next').click()
  assert.equal($('#changes-count').textContent, '51–52 of 52')
  assert.equal(modal.querySelectorAll('li').length, 2)
  $('#changes-apply').click()
  assert.deepEqual(commit, new Map([['1', 'One **blue** horse. blue blue blue.'], ['2', 'blue fox. '.repeat(48)]]))
  modal.close()
  field('#find-query').value = 'fox'
  field('#find-query').dispatchEvent(new InputEvent('input'))
  assert.equal($('#find-count').textContent, 'None in this chapter')
  closeFind()

  // Keep the editor selection in an unchanged paragraph during the edit.
  editor.value = 'Some line\n\nA red house.\n\nA red car.\n\nA red book.'
  editor.focus()
  editor.setSelectionRange(2)
  openFind(editor, undefined, true, actions)
  field('#find-query').value = 'red'
  field('#find-query').dispatchEvent(new InputEvent('input'))
  enter('Enter')
  assert.equal($('#find-count').textContent, '2 of 3')
  field('#find-with').value = 'blue'
  $('#replace-one').focus()
  $('#replace-one').click()
  await Promise.resolve()
  assert.ok(document.activeElement === $('#find-with'))
  assert.equal($('#find-count').textContent, '2 of 2')
  assert.ok(editor.value.includes('A blue car.'))
  enter('Escape')
  assert.equal(editor.selectionStart, editor.value.lastIndexOf('red') + 3)

  const past = document.createElement('article')
  past.className = 'prose'
  $('#main').append(past)
  let hit: [number | undefined, number | undefined] | undefined
  openPastFind(text, (start, end) => { hit = [start, end] })
  assert.ok($('#find-toggle').hidden)
  field('#find-query').value = 'red'
  field('#find-query').dispatchEvent(new InputEvent('input'))
  assert.deepEqual(hit, [at, at + 3])
  enter('Escape')
  assert.ok(document.activeElement === past)
  assert.deepEqual(hit, [undefined, undefined])
})

test('Escape during a replacement save never selects the previous match over new text', async t => {
  document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="dock"></div>'
  const {openFind, closeFind} = await import('../src/find.ts')
  const {$} = await import('../src/ui.ts')
  const editor = createEditor()
  $('#main').append(editor)
  t.after(() => { closeFind(); editor.dispose() })
  for (const [source, replacement, expected] of [
    ['Mira went home.', 'Jo', 'Jo! went home.'],
    ['Mira[^a]\n\n[^a]: Other text.', 'Jo', 'Jo![^a]\n\n[^a]: Other text.'],
    ['Other text.\n\nMira went home.', 'Jo', 'Other text.\n\nJo! went home.'],
    ['Other text.\n\n**Mira**[^a]\n\n[^a]: Note', '', 'Other text.\n\n![^a]\n\n[^a]: Note'],
    ['[Mira](https://site) stayed.', 'Jo', '[Jo!](https://site) stayed.'],
  ] as const) {
    editor.value = source
    editor.focus()
    editor.setSelectionRange(0, source.startsWith('Other') ? 5 : 4)
    const saving = Promise.withResolvers<void>()
    openFind(editor, undefined, true, {
      async replace(text, caret) { editor.applyReplacement(text, caret); await saving.promise },
      replaceBook() { assert.fail('Unexpected manuscript replacement') },
      chapterName: () => '',
    })
    const query = $<HTMLInputElement>('#find-query')
    query.value = 'Mira'
    query.dispatchEvent(new InputEvent('input'))
    const field = $<HTMLInputElement>('#find-with')
    field.value = replacement
    field.focus()
    $('#replace-one').click()
    assert.equal(editor.value, expected.replace('!', ''))
    field.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', cancelable:true, bubbles:true}))
    assert.ok(document.activeElement === editor)
    editor.insertText('!')
    saving.resolve()
    await saving.promise
    assert.equal(editor.value, expected, source)
  }
})

test('Find deletes the selected occurrence when typed and imported words are identical', async t => {
  document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="dock"></div>'
  const {openFind, closeFind} = await import('../src/find.ts')
  const {$} = await import('../src/ui.ts')
  const ed = createEditor()
  $('#main').append(ed)
  t.after(() => { closeFind(); ed.dispose() })
  let day = blankEntry('2026-12-21')
  ed.addEventListener('input', ev => recordEdit(day, ed.value, 2, 1, ev.inputType, ev.data, ed.selectionBeforeInput))
  for (const typedFirst of [true, false]) {
    day = blankEntry(day.date)
    ed.value = day.text = typedFirst ? 'rain' : 'rain '
    recordImport(day)
    ed.focus()
    ed.setSelectionRange(typedFirst ? 0 : ed.value.length)
    ed.insertText(typedFirst ? 'rain ' : 'rain')
    assert.equal(day.text, 'rain rain')
    openFind(ed, undefined, true, {
      async replace(text, caret, current, plan) {
        assert.ok(current())
        ed.applyReplacement(text, caret, plan)
      },
      replaceBook() { assert.fail('Unexpected manuscript replacement') },
      chapterName: () => '',
    })
    const query = $<HTMLInputElement>('#find-query')
    query.value = 'rain '
    query.dispatchEvent(new InputEvent('input'))
    $('#replace-one').click()
    await Promise.resolve()
    closeFind()
    for (let i = 0; i < 2; i++) {
      assert.equal(day.text, 'rain')
      assert.deepEqual(day.origins, typedFirst ? [[0,4,'imported']] : [[0,4,'typed',day.date]])
      assert.equal(dailyCount(day), typedFirst ? 0 : 1)
      ed.undo()
      assert.equal(day.text, 'rain rain')
      ed.redo()
    }
  }
})

test('a replacement goes stale if the editor switches to a new day just before editing', t => {
  const ed = createEditor(undefined, [], () => { ed.value = 'Today’s writing.' })
  document.body.append(ed)
  t.after(() => { ed.dispose(); ed.remove() })
  ed.value = 'Mira went home.'
  ed.applyReplacement('Jo went home.', 2)
  assert.equal(ed.value, 'Today’s writing.')
})

test('seeded find, replace, Escape and history edits preserve every untouched range', async t => {
  document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="dock"></div><div id="toast"></div>'
  const {openFind, closeFind} = await import('../src/find.ts')
  const {$} = await import('../src/ui.ts')
  const ed = createEditor()
  $('#main').append(ed)
  t.after(() => { closeFind(); ed.dispose() })
  const actions = {
    replace: async (text: string, caret: number) => ed.applyReplacement(text, caret),
    replaceBook() { assert.fail('Unexpected manuscript replacement') },
    chapterName: () => '',
  }
  // Keep adjacent keystrokes in one undo group and skip the success toast timer.
  t.mock.timers.enable({apis:['Date'], now:new Date('2026-12-21T12:00:00Z')})
  const timer = globalThis.setTimeout
  globalThis.setTimeout = () => 0
  t.after(() => { globalThis.setTimeout = timer })
  let seed = 3291
  function pick<T>(items: T[]) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const item = items[Math.floor(seed / 2 ** 32 * items.length)]
    assert.ok(item !== undefined)
    return item
  }
  // The model uses only literal source slices. Never derive its edit range
  // from the editor selection, Find's matches or the resulting document.
  ed.value = 'Other text.\n\nMira went home. Jo waited.\n\nMira[^a]\n\n[^a]: A private note.'
  ed.focus()
  ed.setSelectionRange(0)
  let model = {text:ed.value, start:0, end:0}, typingAt = -1
  const past: typeof model[] = [], future: typeof model[] = []
  function change(text: string, at: number, typing = false) {
    if (!typing || model.start !== model.end || model.start !== typingAt) past.push(model)
    typingAt = typing ? at : -1
    future.length = 0
    model = {text, start:at, end:at}
  }
  const names = ['Mira', 'Jo', 'Ada', 'Vera']
  let query = '', match = -1
  for (let i = 0; i < 500; i++) {
    const choices = query ? ['escape', 'find', ...(match < 0 ? [] : ['replace', 'replace-all'])] :
      ['find', 'find', 'type', 'type', 'undo', 'redo']
    const action = pick(choices)
    const {text, start, end} = model
    if (action === 'find') {
      const available = names.filter(name => text.includes(name))
      query = pick(available.length ? available : names)
      if (document.activeElement === ed && text.startsWith('Other') && pick([true, false])) {
        ed.setSelectionRange(0, 5)
        model = {text, start:0, end:5}
      }
      openFind(ed, undefined, true, actions)
      const field = $<HTMLInputElement>('#find-query')
      field.value = query
      field.dispatchEvent(new InputEvent('input'))
      match = text.indexOf(query, model.start)
      if (match < 0) match = text.indexOf(query)
    } else if (action === 'replace' || action === 'replace-all') {
      const value = pick(names.filter(name => name !== query))
      const all = action === 'replace-all', at = all ? text.indexOf(query) : match
      $<HTMLInputElement>('#find-with').value = value
      $(all ? '#replace-all' : '#replace-one').click()
      const next = all ? text.replaceAll(query, value) : text.slice(0, at) + value + text.slice(at + query.length)
      change(next, at + value.length)
      await Promise.resolve()
      match = next.indexOf(query, model.start)
      if (match < 0) match = next.indexOf(query)
    } else if (action === 'escape') {
      $('#find-query').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))
      if (match >= 0) model = {text, start:match + query.length, end:match + query.length}
      query = ''
    } else if (action === 'type') {
      const value = pick(['!', 'é', ' Mira', ' Jo'])
      ed.insertText(value)
      change(text.slice(0, start) + value + text.slice(end), start + value.length, true)
    } else {
      const undo = action === 'undo'
      if (undo) ed.undo()
      else ed.redo()
      const previous = (undo ? past : future).pop()
      if (previous) {
        if (undo) future.push(model)
        else past.push(model)
        model = previous
        typingAt = -1
      }
    }
    assert.equal(ed.value, model.text, 'step ' + i + ' ' + action)
    if (!query) assert.deepEqual([ed.selectionStart, ed.selectionEnd], [model.start, model.end], 'step ' + i + ' ' + action)
  }
})

test('closing Find puts the caret after the word found before the editor has the focus, however Find closes', async t => {
  document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="dock"></div>'
  const {openFind, closeFind} = await import('../src/find.ts')
  const {$} = await import('../src/ui.ts')
  const editor = createEditor(), text = 'A red fox.\n\n' + 'Nothing else.\n\n'.repeat(50)
  $('#main').append(editor)
  t.after(() => { closeFind(); editor.dispose() })
  editor.value = text
  // WebKit scrolls to the caret the editor has when it gets the focus.
  let focused = -1
  editor.addEventListener('focus', () => { focused = editor.selectionEnd })
  const press = () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))
  // WebKit doesn't focus a button that is clicked.
  const click = (id: string) => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); $(id).click() }
  function open() {
    editor.focus()
    editor.setSelectionRange(text.length)
    openFind(editor, undefined, false, {replace:async () => {}, replaceBook() {}, chapterName:() => ''})
    $<HTMLInputElement>('#find-query').value = 'red'
    $('#find-query').dispatchEvent(new InputEvent('input'))
  }
  for (const [way, close] of Object.entries({Escape:press, 'close button':() => click('#find-close'),
    'arrow, then Escape':() => { click('#find-next'); press() }})) {
    open()
    close()
    assert.equal(focused, 5, way)
    assert.deepEqual([editor.selectionStart, editor.selectionEnd], [5, 5], way)
  }
  // A writer who has gone back to the text stays there.
  for (const close of [press, () => click('#find-close')]) {
    open()
    editor.focus()
    editor.setSelectionRange(20)
    close()
    assert.deepEqual([editor.selectionStart, editor.selectionEnd], [20, 20])
  }
})

test('the mark of a match never outlives the find bar', async t => {
  document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="dock"></div>'
  const {openFind, closeFind, findQuery} = await import('../src/find.ts')
  const {paintMatch} = await import('../src/highlight.ts')
  const {$} = await import('../src/ui.ts')
  const editor = createEditor(), section = document.createElement('section')
  $('#main').append(section)
  section.append(editor)
  editor.value = 'A red fox.\n\nNothing else.'
  t.after(() => { closeFind(); editor.dispose() })
  const marks = () => document.querySelectorAll('.match-layer:not(.found)').length
  const open = () => {
    editor.focus()
    editor.setSelectionRange(2, 5)
    openFind(editor, undefined, false, {replace:async () => {}, replaceBook() {}, chapterName:() => ''})
    assert.equal(marks(), 1)
  }
  const press = (key: string) => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}))
  const ways: Record<string, () => void> = {
    Escape:() => press('Escape'),
    'Escape from the text':() => { editor.focus(); press('Escape') },
    'close button':() => $('#find-close').click(),
    'bar removed':() => $('#document-find').remove(),
    'section emptied':() => section.replaceChildren(editor),
    'page emptied':() => { $('#main').innerHTML = '' },
  }
  for (const [way, close] of Object.entries(ways)) {
    open()
    close()
    await Promise.resolve()
    assert.equal(document.querySelectorAll('.match-layer').length, 0, way)
    assert.equal(findQuery(), undefined, way)
  }
  // A mark from anywhere else goes as well.
  const range = document.createRange()
  range.selectNodeContents(document.body)
  paintMatch(range)
  closeFind()
  assert.equal(marks(), 0)
})
