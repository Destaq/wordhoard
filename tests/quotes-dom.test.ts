import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { createEditor, speechEdit, type Editor } from '../src/editor.ts'
import { blankEntry, countWords, dailyCount, recordEdit, recordManuscriptEdit, replaceChapters } from '../src/journal.ts'
import { vocabularyWords } from '../src/origins.ts'
import { quoteChanges } from '../src/find-text.ts'
import { installQuotes, useQuotes } from '../src/quotes.ts'
import type { Chapter, Project } from '../src/types.ts'

Object.defineProperty(navigator, 'platform', {value:'MacIntel', configurable:true})
Object.defineProperty(globalThis, 'HTMLTextAreaElement', {value:window.HTMLTextAreaElement, configurable:true})
installQuotes()

function editor(t: TestContext, source = '', {script = false, chapters = [] as string[], on = true as boolean | null} = {}) {
  useQuotes({on})
  const day = blankEntry('2026-12-21')
  const ed = createEditor(undefined, chapters, undefined, undefined, () => day, script)
  ed.addEventListener('input', ev => recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput))
  document.body.append(ed)
  ed.focus()
  if (source) {
    ed.value = source
    recordEdit(day, source, 1, 0, 'insertFromPaste', source)
    ed.setSelectionRange(source.length)
  }
  t.after(() => { ed.dispose(); ed.remove(); useQuotes(undefined) })
  return {ed, day}
}

// Each key goes through beforeinput. Whatever the editor doesn't take over is
// typed into the page, as a browser would.
function type(ed: Editor, keys: string) {
  for (const data of keys) {
    const event = {inputType:data === '\n' ? 'insertParagraph' : 'insertText', data:data === '\n' ? null : data, bubbles:true, cancelable:true}
    if (!ed.dispatchEvent(new InputEvent('beforeinput', event))) continue
    const sel = document.getSelection()
    assert.ok(sel?.focusNode)
    let node = sel.focusNode, at = sel.focusOffset
    if (!(node instanceof Text)) {
      const text = document.createTextNode('')
      node.insertBefore(text, node.childNodes[at] ?? null)
      node = text; at = 0
    }
    assert.ok(node instanceof Text)
    node.insertData(at, data)
    sel.collapse(node, at + 1)
    ed.dispatchEvent(new InputEvent('input', event))
  }
}

for (const [name, source, at, keys, expected] of [
  ['an empty page', '', 0, `"It's 'fine'," she said.\n"Go."`, '“It’s ‘fine’,” she said.\n“Go.”'],
  ['the middle of a line', 'One two.', 4, `"cat's" `, 'One “cat’s” two.'],
  ['inside bold', 'A **bold** end', 5, `'s "x" `, 'A **b’s “x” old** end'],
  ['the end of bold', 'A **bold** end', 8, " 'tis ", 'A **bold ’tis**  end'],
  ['the start of bold', '**bold**', 2, '"', '**“bold**'],
  ['before a word', 'tis true', 0, "'", '’tis true'],
  ['a list', '- [ ] ', 6, `"a" 'b'`, '- [ ] “a” ‘b’'],
  ['a quotation', '> ', 2, '"a"', '> “a”'],
  ['a heading', '## ', 3, `"a"`, '## “a”'],
  ['a table', '| a | b |\n| - | - |\n| c |  |', 26, `"d"`, '| a | b |\n| - | - |\n| c | “d” |'],
  ['a note', '[^1]: ', 6, `"a"`, '[^1]: “a”'],
  ['elisions', '', 0, "'tis rock 'n' roll of the '90s\n", '’tis rock ’n’ roll of the ’90s\n'],
  ['a decade', '', 0, "the 1990's", 'the 1990’s'],
  ['a measurement', '', 0, `6'2" tall`, `6'2" tall`],
  ['code', 'A `code` end', 5, `'"`, 'A `co\'"de` end'],
  ['unfinished code', '', 0, "a `b's \"c\"`, it's", "a `b's \"c\"`, it’s"],
  ['a code block', '```\n', 4, `"a" 'b'`, '```\n"a" \'b\''],
  ['indented code', 'a\n\n    b', 8, `"a"`, 'a\n\n    b"a"'],
  ['a link', '', 0, `[it's](http://a.org/it's "x") it's`, `[it’s](http://a.org/it's "x") it’s`],
  ['the address of a link', '[a](http://b.org/c) d', 17, "'", "[a](http://b.org/'c) d"],
  ['a plain address', '', 0, `see http://a.org/it's`, `see http://a.org/it's`],
  ['an HTML tag', '', 0, `<a href="x's">it's</a>`, `<a href="x's">it’s</a>`],
  ['a definition', '', 0, `[a]: http://b.org "it's"`, `[a]: http://b.org "it's"`],
  ['an escaped mark', '', 0, `\\"a" \\'`, `\\"a” \\'`],
  ['italics typed by hand', '', 0, `*"Go," she said.* He read _'Emma'_ today`, '*“Go,” she said.* He read _‘Emma’_ today'],
  ['other styles typed by hand', '', 0, `**"No!"** ~~'a'~~ ==“b”== ***"c"*** "*d*" "**'e'**"`, '**“No!”** ~~‘a’~~ ==“b”== ***“c”*** “*d*” “**‘e’**”'],
  ['a line that starts with italics', 'One.\n', 5, `_"Go"_ and ==\n=='a'==`, 'One.\n_“Go”_ and ==\n==‘a’=='],
  ['a line like a scene break', 'One.\n', 5, `***"Go"*** and _`, 'One.\n***“Go”*** and _'],
  ['the last word', '', 0, "I gave 'em up in '69", 'I gave ’em up in ’69'],
  ['a name in brackets', '', 0, `[Anna]: it's "late", yes it's`, '[Anna]: it’s “late”, yes it’s'],
  ['a definition with a longer address', '', 0, `[a]: b.org/it's 'it"s'`, `[a]: b.org/it's 'it"s'`],
] as const) test('typing quotes in ' + name, t => {
  const {ed, day} = editor(t, source)
  ed.setSelectionRange(at)
  type(ed, keys)
  assert.equal(ed.value, expected)
  assert.equal(day.text, expected)
  assert.equal(countWords(expected), countWords(expected.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')))
})

test('with smart quotes off, or a keyboard that sees to them, quotes stay as typed', t => {
  for (const on of [false, null]) {
    const {ed} = editor(t, '', {on})
    const text = `"It's 'fine'," she said, 'tis the '90s.`
    type(ed, text)
    assert.equal(ed.value, text)
  }
})

test('a screenplay keeps the straight mark of a continued speech', t => {
  const {ed} = editor(t, '', {script:true})
  type(ed, `ANNE (CONT'D)\nIt's "fine".`)
  assert.equal(ed.value, `ANNE (CONT'D)\nIt’s “fine”.`)
})

test('one Undo gives back the straight mark, and typing on leaves it alone', t => {
  const {ed, day} = editor(t)
  type(ed, "The cat'")
  assert.equal(ed.value, 'The cat’')
  const {origins} = day
  ed.undo()
  assert.equal(ed.value, "The cat'")
  assert.equal(ed.selectionEnd, 8)
  assert.deepEqual(day.origins, origins)
  type(ed, 's tail')
  assert.equal(ed.value, "The cat's tail")
  assert.equal(dailyCount(day), 3)
  assert.deepEqual(vocabularyWords(day), ['The', "cat's", 'tail'])
  ed.undo(); ed.undo()
  assert.equal(ed.value, '')
  ed.redo(); ed.redo()
  assert.equal(ed.value, "The cat's tail")
  assert.equal(day.text, ed.value)
})

test('later on, Undo takes a quote together with the words around it', t => {
  const {ed} = editor(t)
  type(ed, `"It's 'fine'," she`)
  ed.undo()
  assert.equal(ed.value, '')
  ed.redo()
  assert.equal(ed.value, '“It’s ‘fine’,” she')
  type(ed, "'")
  ed.undo()
  ed.redo()
  assert.equal(ed.value, '“It’s ‘fine’,” she’')
})

test('an undone mark is not put right by the letters after it', t => {
  const {ed} = editor(t)
  type(ed, "'")
  ed.undo()
  type(ed, 'tis so')
  assert.equal(ed.value, "'tis so")
})

test('an apostrophe is right as soon as its word is there, wherever the writer goes next', t => {
  const {ed, day} = editor(t, 'I gave  up. Next.')
  ed.setSelectionRange(7)
  type(ed, "'em")
  assert.equal(ed.value, 'I gave ’em up. Next.')
  assert.equal(ed.selectionEnd, 10)
  assert.equal(day.text, ed.value)
  ed.setSelectionRange(ed.value.length)
  type(ed, " 'embers")
  assert.equal(ed.value, 'I gave ’em up. Next. ‘embers')
  ed.undo(); ed.undo()
  assert.equal(ed.value, 'I gave  up. Next.')
  ed.redo(); ed.redo()
  assert.equal(ed.value, 'I gave ’em up. Next. ‘embers')
  // The quote before another place says nothing about these letters.
  ed.value = '\n\n'
  ed.setSelectionRange(0)
  type(ed, "'")
  ed.setSelectionRange(ed.value.length)
  type(ed, 'em')
  assert.equal(ed.value, '‘\n\nem')
})

test('a curled quote is drawn in the line it has', t => {
  const {ed} = editor(t, 'One\n\nTwo\n\nThree'), line = ed.children[2]
  ed.setSelectionRange(8)
  type(ed, "'s")
  assert.equal(ed.value, 'One\n\nTwo’s\n\nThree')
  assert.ok(ed.children[2] === line)
})

test('quotes follow the language of the page and the chapters beside it', t => {
  const czech = 'Že jsem byl jako když jeho nebo ještě. '
  for (const [source, chapters] of [[czech, []], ['', [czech]]] as const) {
    const {ed} = editor(t, source, {chapters:[...chapters]})
    type(ed, `"Ahoj," řekl. 'Je t`)
    assert.equal(ed.value, source + '„Ahoj,“ řekl. ‚Je t')
  }
})

test('a selection, a dead key, a correction and dictation get the same marks', t => {
  const {ed} = editor(t, 'One two three')
  ed.setSelectionRange(4, 7)
  type(ed, '"')
  assert.equal(ed.value, 'One “ three')
  ed.value = 'cat'
  ed.setSelectionRange(3)
  ed.dispatchEvent(new window.Event('compositionstart'))
  const node = document.getSelection()?.focusNode
  assert.ok(node instanceof Text)
  node.appendData("'")
  document.getSelection()?.collapse(node, 4)
  ed.dispatchEvent(Object.assign(new window.Event('compositionend'), {data:"'"}))
  assert.equal(ed.value, 'cat’')
  assert.equal(ed.selectionEnd, 4)
  ed.undo()
  assert.equal(ed.value, "cat'")
  ed.undo()
  assert.equal(ed.value, 'cat')
  ed.value = 'Well, '
  ed.setSelectionRange(6)
  ed.insertText(`"it's [so][r]"\n\n[r]: http://a.org "It's"`)
  assert.equal(ed.value, `Well, “it’s [so][r]”\n\n[r]: http://a.org "It's"`)
  ed.value = 'I dont go'
  ed.correct(2, 6, "don't")
  assert.equal(ed.value, 'I don’t go')
  ed.insertSpeech(`it's "fine"`, 10, 10)
  assert.equal(ed.value, 'I don’t go it’s “fine”')
  assert.equal(speechEdit('Well,', 5, 5, `"it's"`).text, 'Well, “it’s”')
  // An apostrophe before a word doesn't join it to the one dictated in front.
  for (const [text, at, phrase, expected] of [['’Tis late', 0, 'Well', 'Well ’Tis late'], ['the ’90s were', 4, 'early', 'the early ’90s were'],
    ['I’ll take ’em all', 10, 'both of', 'I’ll take both of ’em all'], ['’s notebook', 0, 'Anna', 'Anna’s notebook']] as const)
    assert.equal(speechEdit(text, at, at, phrase).text, expected)
  useQuotes({on:false})
  assert.equal(speechEdit('Well,', 5, 5, '“it’s”').text, `Well, "it's"`)
  ed.correct(0, 1, 'I’ve')
  assert.match(ed.value, /^I've don’t/)
})

test('pasted text keeps the quotes it came with', t => {
  const {ed} = editor(t, 'A ')
  const clipboardData = new DataTransfer(), text = `it's "fine" ’x’`
  clipboardData.setData('text/plain', text)
  ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}))
  assert.equal(ed.value, 'A ' + text)
})

test('a web view cannot change the quotes a second time', t => {
  const {ed} = editor(t, 'cats')
  function correct(data: string) {
    const event = new InputEvent('beforeinput', {inputType:'insertReplacementText', data, bubbles:true, cancelable:true})
    const node = ed.querySelector('.ln')?.firstChild
    assert.ok(node instanceof Text)
    const range = {startContainer:node, startOffset:3, endContainer:node, endOffset:4, collapsed:false}
    Object.defineProperty(event, 'getTargetRanges', {value:() => [range]})
    return ed.dispatchEvent(event)
  }
  ed.value = "cat's"
  assert.equal(correct('’'), false)
  assert.equal(ed.value, "cat's")
  correct('q')
  assert.equal(ed.value, 'catqs')
})

test('titles and the replacement field get curly quotes, and search fields what was typed', t => {
  useQuotes({on:true})
  for (const [id, expected] of [['title', 'The “cat’s” and ’90s 6\'2" x'], ['find-query', `The "cat's" and '90s 6'2" x`]] as const) {
    const field = document.createElement('input')
    field.id = id
    document.body.append(field)
    t.after(() => field.remove())
    for (const data of `The "cat's" and '90s 6'2" x`) {
      const event = {inputType:'insertText', data, bubbles:true, cancelable:true}
      if (!field.dispatchEvent(new InputEvent('beforeinput', event))) continue
      field.setRangeText(data, field.value.length, field.value.length, 'end')
      field.dispatchEvent(new InputEvent('input', event))
    }
    assert.equal(field.value, expected)
    assert.equal(field.selectionStart, expected.length)
  }
})

test('a field settles its last word and takes whole phrases, and one Undo keeps the caret', t => {
  const field = document.createElement('input')
  field.id = 'title'
  document.body.append(field)
  t.after(() => { field.remove(); useQuotes(undefined) })
  function send(data: string, inputType = 'insertText') {
    const event = {inputType, data, bubbles:true, cancelable:true}
    if (!field.dispatchEvent(new InputEvent('beforeinput', event))) return
    field.setRangeText(data, field.selectionStart ?? 0, field.selectionEnd ?? 0, 'end')
    field.dispatchEvent(new InputEvent('input', event))
  }
  for (const [on, keys, phrase, changed] of [[true, 'Summer of ’69', 'Anna’s “cat”', 'don’t'], [false, "Summer of '69", `Anna's "cat"`, "don't"]] as const) {
    useQuotes({on})
    field.value = ''
    for (const key of "Summer of '69") send(key)
    assert.equal(field.value, keys)
    for (const type of ['insertText', 'insertFromDictation']) {
      field.value = ''
      send(`Anna's "cat"`, type)
      assert.equal(field.value, phrase)
    }
    field.value = 'I dont go'
    field.setSelectionRange(2, 6)
    send("don't", 'insertReplacementText')
    assert.equal(field.value, `I ${changed} go`)
    field.value = ''
    send(`it's "so"`, 'insertFromPaste')
    assert.equal(field.value, `it's "so"`)
  }
  // Undo selects the mark it brings back.
  field.value = 'The ‘'
  field.setSelectionRange(4, 5)
  field.dispatchEvent(new InputEvent('input', {inputType:'historyUndo', bubbles:true}))
  assert.deepEqual([field.selectionStart, field.selectionEnd], [5, 5])
})

test('Find replaces a word with either apostrophe, and Undo and closing leave no trace', async t => {
  document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="dock"></div><div id="toast"></div>'
  const {openFind, closeFind} = await import('../src/find.ts')
  const {$} = await import('../src/ui.ts')
  const text = "The cat's bowl.\n\nThe **cat’s** tail.", {ed} = editor(t, text)
  $('#main').append(ed)
  t.after(closeFind)
  const field = (id: string) => $<HTMLInputElement>(id)
  const marks = (kind = ':not(.found)') => document.querySelectorAll('.match-layer' + kind).length
  for (const query of ["cat's", 'cat’s']) {
    ed.setSelectionRange(0)
    openFind(ed, undefined, true, {replace:async (next, caret, _, plan) => ed.applyReplacement(next, caret, plan),
      replaceBook() {}, chapterName:() => ''})
    field('#find-query').value = query
    field('#find-query').dispatchEvent(new InputEvent('input'))
    assert.equal($('#find-count').textContent, '1 of 2')
    assert.equal(marks(), 1)
    field('#find-with').dispatchEvent(new InputEvent('beforeinput', {inputType:'insertText', data:"'", bubbles:true, cancelable:true}))
    assert.equal(field('#find-with').value, '‘')
    for (const word of ['dog’s', "dog's"]) {
      field('#find-with').value = word
      $('#replace-one').click()
      await Promise.resolve()
      assert.equal(ed.value, text.replace("cat's", word))
      ed.undo()
      assert.equal(ed.value, text)
      field('#find-query').dispatchEvent(new InputEvent('input'))
      assert.equal(marks(), 1)
    }
    $('#find-close').click()
    assert.equal(marks(''), 0)
  }
})

const mixed = `"It's **'fine'**," she said. “Can’t `+'`it\'s`'+` "wait"?” He is 6'2" tall.\r\n\r\n> "'Tis [Anna's](http://a.org/it's)"\r\n\r\n[^1]: "Yes"\r\n[a]: http://b.org "it's"`
test('one command makes the quotes of a manuscript consistent without touching anything else', () => {
  const chapters: Chapter[] = [{id:'1', title:'One', text:mixed}, {id:'2', title:'Two', text:'“Fine.”'}]
  useQuotes({on:true})
  const [change, ...rest] = quoteChanges({chapters})
  assert.ok(change && !rest.length)
  const curly = `“It’s **‘fine’**,” she said. “Can’t `+'`it\'s`'+` “wait”?” He is 6'2" tall.\r\n\r\n> “’Tis [Anna’s](http://a.org/it's)”\r\n\r\n[^1]: “Yes”\r\n[a]: http://b.org "it's"`
  assert.equal(change.text, curly)
  assert.equal(change.matches.length, 13)
  assert.ok(change.matches.every(m => /["']/.test(change.visible.slice(m.from, m.to))))
  assert.deepEqual(quoteChanges({chapters:[{id:'1', title:'', text:curly}]}), [])
  useQuotes({on:false})
  const straight = quoteChanges({chapters:[{id:'1', title:'', text:curly}]})[0]
  assert.equal(straight?.text, mixed.replace(/[“”]/g, '"').replace(/’/g, "'"))
  assert.deepEqual(quoteChanges({chapters:[{id:'1', title:'', text:straight.text}]}), [])
  useQuotes({on:true})
  assert.equal(quoteChanges({kind:'script', chapters:[{id:'1', title:'', text:`ANNE (CONT'D)\nIt's.`}]})[0]?.text, `ANNE (CONT'D)\nIt’s.`)
})

test('changing the quotes breaks no picture, link or note', t => {
  t.after(() => useQuotes({on:true}))
  const change = (text: string) => quoteChanges({chapters:[{id:'1', title:'', text}]})[0]?.text
  // The words are changed. Addresses, and names a definition is found by, aren't.
  const cases = [
    [`![Ivo's boat](ivo's.png "Ivo's") isn't`, `![Ivo’s boat](ivo's.png "Ivo's") isn’t`],
    [`a[^it's] isn't\n\n[^it's]: Ivo's`, `a[^it's] isn’t\n\n[^it's]: Ivo’s`],
    [`[it's] [it's][] ![it's] ![a'b][it's] [a'b][it's] isn't\n\n[it's]: http://a.org`, `[it's] [it's][] ![it's] ![a’b][it's] [a’b][it's] isn’t\n\n[it's]: http://a.org`],
    [`[http://a.org/it's](http://a.org/it's) [www.it's one](http://a.org) isn't`, `[http://a.org/it's](http://a.org/it's) [www.it’s one](http://a.org) isn’t`],
  ] as const
  for (const [straight, curly] of cases) {
    useQuotes({on:true})
    assert.equal(change(straight), curly)
    useQuotes({on:false})
    assert.equal(change(curly), straight)
    const other = curly.replaceAll("'", '’')
    // Neither do curly ones that were there from the start.
    assert.equal(change(other), curly.replaceAll('’', '#').replaceAll("'", '’').replaceAll('#', "'"))
  }
})

test('making quotes consistent changes no count and no word of the writer’s own', t => {
  useQuotes({on:false})
  const day = blankEntry('2026-12-21'), chapter: Chapter = {id:'1', title:'', text:''}
  const project: Project = {id:'b', title:'Book', kind:'book', revision:1, updatedAt:1, archived:false, chapters:[chapter]}
  recordManuscriptEdit(day, project, chapter, `"I can't," Anna's sister said. `, 1, 'insertText')
  const text = chapter.text + `"It's 'quoted' prose."`
  recordManuscriptEdit(day, project, chapter, text, 2, 'insertFromPaste', text.slice(chapter.text.length))
  const before = {count:dailyCount(day), words:vocabularyWords(chapter)}, {origins} = chapter
  useQuotes({on:true})
  const changes = quoteChanges(project)
  replaceChapters(day, project, new Map(changes.map(c => [c.chapter.id, c.text])), 3, new Map(changes.map(c => [c.chapter.id, {matches:c.matches}])))
  assert.equal(chapter.text, `“I can’t,” Anna’s sister said. “It’s ‘quoted’ prose.”`)
  assert.deepEqual({count:dailyCount(day), words:vocabularyWords(chapter).map(w => w.replace('’', "'"))}, before)
  assert.deepEqual(chapter.origins, origins)
  // The same in the journal, where one Undo takes it back.
  const {ed, day:entry} = editor(t, '', {on:false})
  type(ed, `"I can't," Anna's`)
  const typed = ed.value, counted = {count:dailyCount(entry), words:vocabularyWords(entry)}
  useQuotes({on:true})
  const [change] = quoteChanges({chapters:[{id:'', title:'', text:typed}]})
  assert.ok(change)
  ed.applyReplacement(change.text, 5, {matches:change.matches})
  assert.equal(ed.value, '“I can’t,” Anna’s')
  assert.equal(ed.selectionStart, 5)
  assert.deepEqual({count:dailyCount(entry), words:vocabularyWords(entry).map(w => w.replace('’', "'"))}, counted)
  ed.undo()
  assert.equal(ed.value, typed)
  assert.deepEqual({count:dailyCount(entry), words:vocabularyWords(entry)}, counted)
})

test('a long chapter of dialogue is typed at the speed of plain words', t => {
  const {ed} = editor(t, 'She waited by the gate for him. '.repeat(400).concat('\n\n').repeat(25))
  assert.ok(countWords(ed.value) > 60000)
  function time(keys: string) {
    const start = performance.now()
    type(ed, keys)
    return performance.now() - start
  }
  time('warm up ')
  const plain = Math.min(time('aaaaaaaaaa '), time('aaaaaaaaaa ')), quotes = Math.min(time(`"a'a" "a'a`), time(`"a'a" "a'a`))
  console.log(`# 10 keys: ${plain.toFixed(1)} ms plain, ${quotes.toFixed(1)} ms with six quotes`)
})

test('a quote beside a note stays outside its marker, typed or composed, and Undo gives back the straight one', t => {
  const {ed, day} = editor(t)
  for (const at of [7, 8]) for (const composed of [false, true]) {
    ed.value = '“Hi.[^1] he said'
    ed.setSelectionRange(at)
    if (composed) {
      // The browser composes inside the brackets.
      ed.dispatchEvent(new window.Event('compositionstart'))
      ed.querySelector('sup')?.append('"')
      ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:'"', isComposing:true}))
      ed.dispatchEvent(Object.assign(new window.Event('compositionend'), {data:'"'}))
    } else type(ed, '"')
    assert.equal(ed.value, '“Hi.[^1]” he said')
    assert.equal(ed.selectionEnd, 9)
    assert.equal(day.text, ed.value)
    ed.undo()
    assert.equal(ed.value, '“Hi.[^1]" he said')
    ed.undo()
    assert.equal(ed.value, '“Hi.[^1] he said')
  }
  ed.setSelectionRange(8)
  ed.insertText('"')
  assert.equal(ed.value, '“Hi.[^1]” he said')
})
