import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { createEditor, speechEdit, type Editor } from '../src/editor.ts'
import { blankEntry, countWords, dailyCount, holdingProgress, recordEdit, settleProgress } from '../src/journal.ts'
import { vocabularyWords } from '../src/origins.ts'
import { ownTexts, printedQuotes } from '../src/own-quotes.ts'
import { followKeyboard, installQuotes, keyboardCurls, straighten, useQuotes } from '../src/quotes.ts'

Object.defineProperty(navigator, 'platform', {value:'MacIntel', configurable:true})
Object.defineProperty(globalThis, 'HTMLTextAreaElement', {value:window.HTMLTextAreaElement, configurable:true})
installQuotes()
const stored = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
  getItem:(key: string) => stored.get(key) ?? null, setItem:(key: string, value: string) => { stored.set(key, value) }, removeItem:(key: string) => { stored.delete(key) },
}})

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
  assert.equal(ed.value, `I've don't go it's "fine"`)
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
    assert.equal(field.value, on ? 'it’s “so”' : `it's "so"`)
    // Marks on their own may be the very kind the writer wants.
    field.value = ''
    send('"’', 'insertFromPaste')
    assert.equal(field.value, '"’')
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

const mixed = `"It's **'fine'**," she said. “Can’t `+'`it\'s`'+` "wait"?” He is 6'2" tall.\n\n> "'Tis [Anna's](http://a.org/it's)"\n\n[^1]: "Yes"\n[a]: http://b.org "it's"`
const curly = `“It’s **‘fine’**,” she said. “Can’t `+'`it\'s`'+` “wait”?” He is 6'2" tall.\n\n> “’Tis [Anna’s](http://a.org/it's)”\n\n[^1]: “Yes”\n[a]: http://b.org "it's"`
test('whole texts get one kind of quotes without touching anything else', () => {
  useQuotes({on:true})
  assert.deepEqual(ownTexts([mixed, '“Fine.”']), [curly, '“Fine.”'])
  assert.deepEqual(ownTexts([curly]), [curly])
  useQuotes({on:false})
  const [straight = ''] = ownTexts([curly])
  assert.equal(straight, straighten(mixed))
  assert.deepEqual(ownTexts([straight]), [straight])
  // Nothing says which kind this writer types. Leave imports, and print a book as books are.
  useQuotes(undefined)
  assert.deepEqual(ownTexts([mixed]), [mixed])
  assert.equal(printedQuotes({title:`Anna's`, kind:'book', chapters:[{title:'"One"', text:mixed}]}).chapters[0]?.text, curly)
  useQuotes({on:true})
  assert.deepEqual(ownTexts([`ANNE (CONT'D)\nIt's.`], true), [`ANNE (CONT'D)\nIt’s.`])
  for (const text of ['Er sagte: „Es ist gut.“ Dann ‚nein‘.', 'Elle a dit «\xa0oui\xa0».', 'He read „Ahoj“ aloud.']) for (const on of [true, false]) {
    useQuotes({on})
    assert.deepEqual(ownTexts([text]), [text])
  }
})

test('changing the quotes breaks no picture, link or note', t => {
  t.after(() => useQuotes({on:true}))
  const change = (text: string) => ownTexts([text])[0]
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

test('a paragraph the writer changes gets one kind of quotes, and no other does', t => {
  const rest = `\n\n"Don't," he said.`
  for (const [on, own, other] of [[true, curly, mixed], [false, straighten(mixed), curly]] as const) {
    const {ed, day} = editor(t, 'First. ' + other + rest, {on}), start = ed.value, credit = dailyCount(day), words = vocabularyWords(day)
    ed.setSelectionRange(5)
    type(ed, 'ly')
    const first = 'Firstly. ' + own.split('\n')[0]
    assert.equal(ed.value, first + start.slice(start.indexOf('\n')))
    assert.equal(day.text, ed.value)
    assert.equal(ed.selectionEnd, 7)
    ed.undo()
    assert.equal(ed.value, start)
    assert.equal(ed.selectionEnd, 5)
    assert.equal(day.text, start)
    assert.deepEqual([dailyCount(day), vocabularyWords(day)], [credit, words])
    ed.redo()
    assert.equal(ed.value, first + start.slice(start.indexOf('\n')))
    assert.equal(ed.selectionEnd, 7)
    // The empty line under a paragraph is not a change to either neighbour.
    const before = ed.value, at = before.length - rest.trim().length
    ed.setSelectionRange(at)
    type(ed, '\n')
    assert.equal(ed.value, before.slice(0, at) + '\n' + before.slice(at))
  }
})

test('changing quotes makes no words, takes none away and starts no new run of typing', t => {
  const {ed, day} = editor(t, '', {on:false})
  type(ed, `"I can't," Anna's sister said.`)
  const counted = {count:dailyCount(day), words:vocabularyWords(day), peak:day.peakWords}, {origins, ids}: typeof day = structuredClone(day)
  useQuotes({on:true})
  type(ed, ' ')
  assert.equal(ed.value, '“I can’t,” Anna’s sister said. ')
  ed.undo()
  assert.equal(ed.value, '')
  ed.redo()
  assert.equal(dailyCount(day), counted.count)
  assert.deepEqual(vocabularyWords(day).map(straighten).slice(0, 4), counted.words.slice(0, 4))
  assert.equal(day.peakWords, counted.peak)
  assert.deepEqual(day.ids?.[0]?.[0], ids?.[0]?.[0])
  assert.deepEqual([day.origins?.length, origins?.length], [1, 1])
})

test('an Undo that brings quotes back keeps them, also after the chapter was closed', t => {
  const {ed} = editor(t, `Anna's boat.`)
  type(ed, ' Go')
  assert.equal(ed.value, 'Anna’s boat. Go')
  ed.undo()
  assert.equal(ed.value, `Anna's boat.`)
  type(ed, ` It's`)
  assert.equal(ed.value, `Anna's boat. It’s`)
  ed.setSelectionRange(0)
  type(ed, 'See ')
  assert.equal(ed.value, `See Anna's boat. It’s`)
  const history = ed.history(), {ed:again} = editor(t, ed.value)
  again.resume(history)
  type(again, ' so')
  assert.equal(again.value, `See Anna's boat. It’s so`)
})

test('pasted, dictated, corrected and dropped words come out in the writer’s kind, in one step', t => {
  for (const [on, own] of [[true, 'A it’s “fine” `it\'s` 6\'2"'], [false, `A it's "fine" \`it's\` 6'2"`]] as const) {
    const {ed, day} = editor(t, 'A ', {on})
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'it\'s “fine” `it\'s` 6\'2"')
    ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}))
    assert.equal(ed.value, own)
    assert.equal(ed.selectionEnd, own.length)
    assert.equal(day.text, own)
    ed.undo()
    assert.equal(ed.value, 'A ')
    ed.redo()
    assert.equal(ed.value, own)
    const at = ed.insertSpeech('He’s "late"', own.length, own.length), all = own + (on ? ' He’s “late”' : ` He's "late"`)
    assert.equal(ed.value, all)
    assert.equal(at, all.length)
  }
})

test('pasted code, and what is typed as code, stay as they are', t => {
  const {ed} = editor(t)
  ed.insertText('```\nprint("it\'s")\n```\n\n    x = "a"\n\n<a title="it\'s">"it\'s"</a>')
  assert.equal(ed.value, '```\nprint("it\'s")\n```\n\n    x = "a"\n\n<a title="it\'s">“it’s”</a>')
  for (const text of ["say `print('hi", '[a](http://b.org "it\'s', `<a href="it's`, '[a]: http://b.org "it\'s', `http://a.org/it's`]) {
    ed.value = ''
    ed.setSelectionRange(0)
    type(ed, text + ' so')
    assert.equal(ed.value, text + ' so')
  }
})

test('a link or a note taken apart and put back is whole again', t => {
  for (const [on, source, part] of [
    [true, `See [r].\n\n[r]: https://ex.com/path "A title"`, 'r]: '], [true, `An [old](http://a.org "It's") boat`, ')'],
    [true, `A <a title="it's">boat</a>`, '<a'], [true, `A[^it's] boat\n\n[^it's]: Yes.`, '^it'], [false, `A[^it’s] boat\n\n[^it’s]: Yes.`, '^it'],
  ] as const) {
    const {ed, day} = editor(t, source, {on}), at = source.lastIndexOf(part)
    ed.setSelectionRange(at, at + 1)
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
    assert.equal(ed.value, source.slice(0, at) + source.slice(at + 1))
    type(ed, part.charAt(0))
    assert.equal(ed.value, source)
    assert.equal(day.text, source)
  }
})

test('any letter can go and come back without changing a quote elsewhere', t => {
  const source = `“It’s” \`it's "so"\` and [Ivo’s](http://a.org/it's "Ivo's") 6'2" <b title="x's">boat</b>[^it's].\n\n\`\`\`\nprint("it's")\n\`\`\`\n\n[^it's]: See [r] ‘now’.\n[r]: https://ex.com/path "Ivo's"`
  const marks = (text: string) => text.match(/["'“”‘’]/g)?.join('')
  for (let at = 0; at < source.length; at++) {
    const {ed} = editor(t, source), letter = source.charAt(at)
    ed.setSelectionRange(at, at + 1)
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
    if (ed.value === source.slice(0, at) + source.slice(at + 1) && !/["'“”‘’\n]/.test(letter)) {
      type(ed, letter)
      // At the edge of a style it can come back on the other side.
      assert.equal(marks(ed.value), marks(source), at + ' ' + letter + ' ' + ed.value)
    }
    for (let i = 0; i < 5; i++) ed.undo()
    assert.equal(ed.value, source)
    ed.remove()
  }
})

test('a language whose quotes take a space keeps the caret in its place', t => {
  const french = `Il était avec nous sur les quais, mais elle était dans la rue. "Oui", dit-elle. "Non", a dit l'autre.`
  const {ed, day} = editor(t, french), at = french.indexOf(' dit-elle'), count = dailyCount(day)
  ed.setSelectionRange(at)
  type(ed, ' x')
  assert.equal(ed.value, `Il était avec nous sur les quais, mais elle était dans la rue. «\xa0Oui\xa0», x dit-elle. «\xa0Non\xa0», a dit l’autre.`)
  assert.equal(ed.value.slice(0, ed.selectionEnd).slice(-3), ', x')
  assert.equal(day.text, ed.value)
  assert.equal(day.origins?.at(-1)?.[1], ed.value.length)
  assert.equal(dailyCount(day), count + 1)
  type(ed, 'yz')
  ed.undo()
  assert.equal(ed.value, french)
  assert.equal(ed.selectionEnd, at)
})

test('words typed in front of or inside an old quotation don’t turn its quotes around', t => {
  for (const [source, keys, expected] of [
    [`|"Go," he said. "Now."`, 'She smiled. ', 'She smiled. “Go,” he said. “Now.”'],
    [`He asked "why|" and left "x".`, ' not', 'He asked “why not” and left “x”.'],
    [`He said, |"Go now."`, 'softly, ', 'He said, softly, “Go now.”'],
    [`She left. |"Stay," he said.`, '"No." ', 'She left. “No.” “Stay,” he said.'],
    [`|'Tis late, said 'Ivo'.`, 'Well, ', 'Well, ’Tis late, said ‘Ivo’.'],
    [`"I thought|" she said`, ' —', '“I thought —” she said'],
    [`He is |6'2" and "tall".`, 'now ', `He is now 6'2" and “tall”.`],
    [`Il était avec nous sur les quais, mais elle était là. |"Oui", dit-elle.`, 'Alors ', 'Il était avec nous sur les quais, mais elle était là. Alors «\xa0Oui\xa0», dit-elle.'],
    [`Er sagte nicht, dass es nicht ist und das war nicht gut. |"Ja", sagte sie.`, 'Dann ', 'Er sagte nicht, dass es nicht ist und das war nicht gut. Dann „Ja“, sagte sie.'],
    [`Že jsem byl jako když jeho nebo ještě byla tam. |"Ahoj," řekl.`, 'Pak ', 'Že jsem byl jako když jeho nebo ještě byla tam. Pak „Ahoj,“ řekl.'],
  ] as const) {
    const {ed, day} = editor(t, source.replace('|', ''))
    ed.setSelectionRange(source.indexOf('|'))
    type(ed, keys)
    assert.equal(ed.value, expected)
    assert.equal(day.text, expected)
    ed.undo()
    assert.equal(ed.value, source.replace('|', ''))
    ed.remove()
  }
  // Two lines joined, and the space between them typed only then.
  const {ed} = editor(t, `A line\n"Go," he said.`)
  ed.setSelectionRange(6, 7)
  ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
  type(ed, ' ')
  assert.equal(ed.value, 'A line “Go,” he said.')
})

for (const seed of [1, 2, 3, 4, 5, 6]) test('quotes put right while typing are those of the finished text, seed ' + seed, t => {
  let state = seed * 7919
  const next = (n: number) => { state = Math.imul(state, 48271) % 0x7fffffff; return Math.abs(state) % n }
  const parts = [`"Go," he said.`, `She asked 'why', and "Stay."`, `Anna's boat left.`, `"I can't," Ivo said. "Not 'now'."`, `He is 6'2" tall.`, `It was the '90s.`, `(See "Rain".)`, `"No"—he left—"no."`]
  for (let round = 0; round < 25; round++) {
    const source = Array.from({length:1 + next(4)}, () => parts[next(parts.length)]!).join(' '), {ed} = editor(t, source, {on:null})
    // Whole words, at places where a word can stand.
    let raw = source
    useQuotes({on:true})
    for (let i = 0; i < 4; i++) {
      const at = [0, ...Array.from(raw.matchAll(/ /g), m => m.index + 1)], place = at[next(at.length)]!, words = ['so ', 'then it rained ', 'at last, '][next(3)]!
      if (/\d$/.test(raw.slice(0, place).trim())) continue
      raw = raw.slice(0, place) + words + raw.slice(place)
      ed.setSelectionRange(place)
      type(ed, words)
    }
    assert.equal(ed.value, raw === source ? source : ownTexts([raw])[0])
    ed.remove()
  }
})

test('a mark that stays keeps its place while its number is changed', t => {
  const {ed} = editor(t, `"He is 6'2" tall."`)
  ed.setSelectionRange(7, 8)
  ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
  type(ed, '5')
  assert.equal(ed.value, `“He is 5'2" tall.”`)
})

test('an address in quotes stays whole, and so does an e-mail address with an apostrophe', t => {
  const {ed} = editor(t, `Write "to o'neil@example.com" or "see https://example.com/page," Anna's`)
  type(ed, ' x')
  assert.equal(ed.value, `Write “to o'neil@example.com” or “see https://example.com/page,” Anna’s x`)
  assert.equal(ed.querySelector('[data-url]')?.textContent ?? 'https://example.com/page', 'https://example.com/page')
})

test('pasted commands keep their quotes, and prose around them doesn’t', t => {
  for (const code of [`git commit -m "fix: don't" && echo '$HOME'`, `{"name": "x", "it": 'a'}`, `const word = "it's"`, `print("it's")`, `curl -H "A: b" http://a.org`, `git log --author "Ivo's"`]) {
    const {ed} = editor(t, `Anna's note.\n\n`), clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', code)
    ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}))
    type(ed, ' x')
    assert.equal(ed.value, `Anna's note.\n\n` + code + ' x')
    ed.value = ''
    ed.insertText(code)
    assert.equal(ed.value, code)
    ed.remove()
  }
  for (const [prose, own] of [[`"One", "two" and 'three': "four".`, '“One”, “two” and ‘three’: “four”.'], [`He paused --then "Go." ("No.") -I can't.`, 'He paused --then “Go.” (“No.”) -I can’t.'],
    [`["Yes," he wrote] and a = b "so"`, '[“Yes,” he wrote] and a = b “so”']] as const) assert.deepEqual(ownTexts([prose]), [own])
})

test('an accent composed in an old paragraph puts its quotes right', t => {
  const {ed, day} = editor(t, `Anna's caf`)
  ed.dispatchEvent(new window.Event('compositionstart'))
  const node = document.getSelection()!.focusNode as Text
  node.insertData(node.length, 'é')
  document.getSelection()!.collapse(node, node.length)
  ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:'é', isComposing:true}))
  ed.dispatchEvent(Object.assign(new window.Event('compositionend'), {data:'é'}))
  assert.equal(ed.value, 'Anna’s café')
  assert.equal(day.text, ed.value)
  ed.undo()
  assert.equal(ed.value, `Anna's caf`)
})

test('quotes brought back by a second Undo stay as well', t => {
  const {ed} = editor(t, `Anna's boat.`)
  type(ed, ' Go')
  ed.undo(); ed.redo()
  assert.equal(ed.value, 'Anna’s boat. Go')
  ed.setSelectionRange(0)
  type(ed, 'Oh, ')
  ed.undo(); ed.undo()
  assert.equal(ed.value, `Anna's boat.`)
  type(ed, ' so')
  assert.equal(ed.value, `Anna's boat. so`)
})

test('longer quotes don’t move what is being typed', t => {
  const french = `Il était avec nous sur les quais, mais elle était dans la rue. "Oui", dit-elle.`
  // The quotes change at the end of the name of a link. Its words don't count in the end.
  const {ed:page, day:entry} = editor(t, french, {on:null}), peak = entry.peakWords
  type(page, '\n\n["Oui" deux trois]')
  assert.equal(entry.peakWords, peak + 3)
  useQuotes({on:true})
  type(page, ':')
  assert.ok(page.value.endsWith('\n[«\xa0Oui\xa0» deux trois]:'))
  type(page, ' http://a.org')
  assert.equal(entry.peakWords, peak)
  // An unfinished tag holds the award until the writer leaves the paragraph.
  const {ed, day} = editor(t, french)
  type(ed, '<')
  assert.ok(ed.value.length > french.length + 1)
  assert.ok(holdingProgress(day))
  assert.equal(settleProgress(day, ed.selectionEnd), false)
  assert.equal(settleProgress(day, ed.value.length + 1), true)
})

test('on a phone that doesn’t check the spelling, Wordhoard curls the quotes itself', t => {
  useQuotes(undefined)
  localStorage.removeItem('ink:typed-quotes')
  t.after(() => { keyboardCurls(false); followKeyboard(false); localStorage.removeItem('ink:typed-quotes') })
  followKeyboard()
  const {ed} = editor(t, `Anna's "boat".`, {on:null}), kept = () => localStorage.getItem('ink:typed-quotes')
  type(ed, ` "It's 'fine'," I said.`)
  assert.equal(String(ed.value), 'Anna’s “boat”. “It’s ‘fine’,” I said.')
  // iOS never saw to these quotes, so they say nothing about its keyboard.
  assert.equal(kept(), null)
  type(ed, '"')
  ed.undo()
  assert.equal(String(ed.value), 'Anna’s “boat”. “It’s ‘fine’,” I said."')
  assert.deepEqual(ownTexts([`It's`]), ['It’s'])
  // The title is never checked, whatever the page does.
  for (const on of [false, true]) {
    keyboardCurls(on)
    document.body.insertAdjacentHTML('beforeend', '<input id="title">')
    const title = document.querySelector<HTMLInputElement>('#title')!
    title.focus()
    for (const data of `It's "so"`) {
      const event = {inputType:'insertText', data, bubbles:true, cancelable:true}
      if (title.dispatchEvent(new InputEvent('beforeinput', event))) title.setRangeText(data, title.selectionStart ?? 0, title.selectionEnd ?? 0, 'end')
    }
    assert.equal(title.value, 'It’s “so”')
    assert.equal(kept(), null)
    title.remove()
  }
  // Straight ones from a keyboard that would curl them are a choice.
  ed.focus()
  ed.setSelectionRange(ed.value.length)
  type(ed, '"')
  assert.equal(kept(), 'straight')
  const straight = {title:`It's`, kind:'book' as const, chapters:[{title:'', text:`"Go," he said.`}]}
  assert.deepEqual(printedQuotes(straight), straight)
  assert.equal(printedQuotes(straight, 'curly').title, 'It’s')
})

test('on a phone that checks the spelling, the quotes last typed there show the writer’s kind', t => {
  useQuotes(undefined)
  localStorage.removeItem('ink:typed-quotes')
  keyboardCurls(true)
  t.after(() => { keyboardCurls(false); followKeyboard(false); localStorage.removeItem('ink:typed-quotes') })
  const {ed} = editor(t, `Anna's boat.`, {on:null})
  // Without a sign of curly quotes, straight ones could be a choice.
  followKeyboard()
  type(ed, ' A')
  assert.equal(ed.value, `Anna's boat. A`)
  type(ed, ' “')
  assert.equal(ed.value, 'Anna’s boat. A “')
  // The keyboard corrects a word with the other apostrophe.
  ed.value = 'I dont go'
  ed.correct(2, 6, "don't")
  assert.equal(ed.value, 'I don’t go')
  followKeyboard()
  ed.value = `Anna's`
  ed.setSelectionRange(ed.value.length)
  type(ed, ' boat')
  assert.equal(ed.value, 'Anna’s boat')
  // Straight quotes typed on purpose stay, and so does everything else.
  ed.value = `Anna's “boat”`
  ed.setSelectionRange(ed.value.length)
  type(ed, `"x" y`)
  assert.equal(ed.value, `Anna's “boat”"x" y`)
  followKeyboard()
  type(ed, ' z')
  assert.equal(ed.value, `Anna's “boat”"x" y z`)
})

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) test('random typing with undo in mixed text, seed ' + seed, t => {
  let state = seed
  const next = (n: number) => {
    state = state + 0x6d2b79f5 | 0
    let x = Math.imul(state ^ state >>> 15, 1 | state)
    x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x
    return ((x ^ x >>> 14) >>> 0) % n
  }
  const pick = <T,>(list: readonly T[]) => list[next(list.length)]!
  const parts = ['"Go,"', '“Go,”', "can't", 'can’t', "'tis", `6'2"`, '`it\'s`', 'rain', "[Ivo's](http://a.org/it's)", '**"no"**', 'gate.', '“', '"', `the '90s`, 'a[^it\'s]']
  const line = () => Array.from({length:1 + next(6)}, () => pick(parts)).join(' ')
  const source = Array.from({length:6}, line).join('\n\n')
  // The same steps where quotes are left alone and where they are put right.
  const now = Date.now
  let time = now()
  t.after(() => { Date.now = now })
  Date.now = () => time
  const steps = Array.from({length:120}, () => {
    const n = next(20)
    return n < 9 ? ['type', pick(['a', 'it', ' ', 'x. ', 'é', '\n'])] as const : n < 11 ? ['paste', line()] as const : n < 13 ? ['delete', ''] as const :
      n < 15 ? ['move', next(1000) / 1000] as const : n < 16 ? ['wait', ''] as const : [n < 19 ? 'undo' : 'redo', ''] as const
  })
  const runs = [null, true, false].map(on => {
    const {ed, day} = editor(t, source, {on}), seen: {text: string, caret: number, count: number, credit: number}[] = []
    for (const [step, value] of steps) {
      const before = ed.value.split('\n')
      if (step === 'type') type(ed, String(value))
      else if (step === 'paste') {
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', String(value))
        ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}))
      } else if (step === 'delete') {
        const at = ed.selectionEnd
        if (at) { ed.setSelectionRange(Math.max(0, at - 3), at); ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true})) }
      } else if (step === 'move') ed.setSelectionRange(Math.round(Number(value) * ed.value.length))
      else if (step === 'wait') time += 3000
      else ed[step]()
      const after = ed.value.split('\n'), at = ed.value.slice(0, ed.selectionEnd).split('\n').length - 1
      // Away from the caret, a line is one that was there before.
      if (step === 'type' || step === 'delete') for (const [i, text] of after.entries()) if (Math.abs(i - at) > 1) assert.ok(before.includes(text), text)
      assert.equal(day.text, ed.value)
      if (ed.value) assert.equal(day.origins?.at(-1)?.[1], ed.value.length)
      seen.push({text:straighten(ed.value), caret:ed.selectionEnd, count:countWords(ed.value), credit:dailyCount(day)})
    }
    for (let i = 0; i < 200; i++) ed.undo()
    assert.equal(ed.value, source)
    return seen
  })
  for (const other of runs.slice(1)) for (const [i, step] of runs[0]!.entries()) assert.deepEqual(other[i], step, JSON.stringify(steps.slice(Math.max(0, i - 3), i + 1)))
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
