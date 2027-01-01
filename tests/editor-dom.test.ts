import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { chapterCopy, createEditor, editMarkdown, plainText, renderLine, splitMarkdown, type Editor } from '../src/editor.ts'
import { combineChapters, lexMarkdown, markdown, htmlDocument, orderedMarker, renderMarkdown } from '../src/markdown.ts'
import { blankEntry, countWords, dailyCount, recordEdit, recordImport, vocabularyWords } from '../src/journal.ts'
import { wordContent } from '../src/docx-content.ts'
import { isRecord } from '../src/types.ts'
import { roundTrip } from './export.ts'

Object.defineProperty(navigator, 'platform', {value:'MacIntel', configurable:true})

function editor(t: TestContext, source: string, ask?: Parameters<typeof createEditor>[0], chapters?: string[]) {
  const ed = createEditor(ask, chapters)
  ed.value = source
  document.body.append(ed)
  ed.focus()
  t.after(() => { ed.dispose(); ed.remove() })
  return ed
}

function selection() {
  const sel = document.getSelection()
  assert.ok(sel)
  return sel
}

// Select displayed characters independently of the editor's Markdown offsets.
function select(ed: Editor, shown: string, reverse = false) {
  const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT)
  let start = ed.textContent.indexOf(shown)
  assert.ok(start >= 0, shown)
  let end = start + shown.length, first: Text | undefined
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue
    if (!first && start < node.length) first = node
    if (first && end <= node.length) {
      if (reverse) selection().setBaseAndExtent(node, end, first, start)
      else selection().setBaseAndExtent(first, start, node, end)
      return
    }
    if (!first) start -= node.length
    end -= node.length
  }
  assert.fail('Missing selection ' + shown)
}

function type(ed: Editor, data: string | null) {
  const inputType = data === null ? 'deleteContentBackward' : 'insertText'
  const event = new InputEvent('beforeinput', {inputType, data, bubbles: true, cancelable: true})
  ed.dispatchEvent(event)
  assert.ok(event.defaultPrevented, inputType)
}

// For keystrokes the editor leaves to the browser, mutate the text node
// and advance the caret between beforeinput and input.
function keystroke(ed: Editor, data: string) {
  const event = {inputType:'insertText', data, bubbles:true, cancelable:true}
  if (!ed.dispatchEvent(new InputEvent('beforeinput', event))) return false
  const sel = selection(), text = sel.focusNode, at = sel.focusOffset
  assert.ok(text instanceof Text)
  text.insertData(at, data)
  sel.collapse(text, at + data.length)
  ed.dispatchEvent(new InputEvent('input', event))
  return true
}

function shortcut(ed: Editor, key: string) {
  const event = new KeyboardEvent('keydown', {key, metaKey: true, shiftKey:key === 'x' || key === 'h', bubbles: true, cancelable: true})
  ed.dispatchEvent(event)
  assert.ok(event.defaultPrevented)
}

const flavor = 'application/x-wordhoard'
function copiedMarkdown(data: DataTransfer) {
  const clip: unknown = JSON.parse(data.getData(flavor))
  assert.ok(isRecord(clip) && typeof clip.markdown === 'string')
  return clip.markdown
}
function clipboard(ed: Editor, action: 'cut' | 'paste' | 'copy', source?: string) {
  const clipboardData = new DataTransfer()
  if (source) clipboardData.setData(flavor, JSON.stringify({markdown:source, definitions:''}))
  const event = new ClipboardEvent(action, {clipboardData, bubbles: true, cancelable: true})
  ed.dispatchEvent(event)
  assert.ok(event.defaultPrevented)
  return clipboardData
}

test('a repeated composition start and trailing native input still commit once', async t => {
  const ed = editor(t, 'Start '), words: (string | null)[] = []
  ed.addEventListener('input', ev => words.push(ev.data))
  ed.setSelectionRange(ed.value.length)
  ed.dispatchEvent(new window.Event('compositionstart'))
  const waiting = ed.composition
  assert.ok(waiting)
  ed.dispatchEvent(new window.Event('compositionstart'))
  assert.equal(ed.composition, waiting)
  const node = selection().focusNode
  assert.ok(node instanceof Text)
  node.appendData('夜')
  selection().collapse(node, node.length)
  ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:'夜', isComposing:true}))
  ed.dispatchEvent(Object.assign(new window.Event('compositionend'), {data:'夜'}))
  ed.dispatchEvent(new InputEvent('input', {inputType:'insertFromComposition', data:'夜'}))
  assert.equal(ed.composition, undefined)
  await waiting
  assert.deepEqual(words, ['夜'])
  assert.equal(ed.value, 'Start 夜')
  ed.undo()
  assert.equal(ed.value, 'Start ')
})

test('replacement typing across formatting and link boundaries keeps the surviving style', t => {
  const ed = editor(t, '')
  for (const [span, leftover, tag] of [
    ['**brown fox**', '**fox**', 'strong'],
    ['[brown fox](https://example.org)', '[fox](https://example.org)', '.link'],
    ['[*brown fox*](https://example.org)', '[*fox*](https://example.org)', '.link em'],
  ] as const) {
    ed.value = 'A slow ' + span + ' ran'
    select(ed, 'slow brown', true)
    type(ed, 'quick red')
    assert.equal(ed.value, 'A quick red ' + leftover + ' ran')
    assert.equal(ed.selectionStart, 'A quick red'.length)
    assert.equal(ed.querySelector(tag)?.textContent, 'fox')
    assert.equal(plainText(ed.value), 'A quick red fox ran')
    ed.undo()
    select(ed, span.startsWith('[') ? 'fox(https://example.org) ran' : 'fox ran')
    type(ed, 'bear slept')
    assert.equal(plainText(ed.value), 'A slow brown bear slept')
    // Typing takes the style of the first letter it replaces, but a link
    // never grows past the words the writer put in it.
    assert.equal(ed.querySelector(tag)?.textContent, tag === 'strong' ? 'brown bear slept' : 'brown')
  }
  ed.value = '_one_ and _more_'
  select(ed, ' and ')
  type(ed, 'X')
  assert.equal(ed.value, '*one*X*more*')
  assert.equal(ed.textContent, 'oneXmore')
})

test('Backspace and Delete at the edge of a styled line remove just the line break', t => {
  const ed = editor(t, '')
  // Where the caret sits at the start and end of each span.
  for (const [span, start, end] of [['*Go*', 1, 3], ['**Go**', 2, 4], ['==Go==', 2, 4], ['`Go`', 1, 3], ['***Go***', 3, 5],
    ['[^1]', 2, 3], ['[Go](https://example.org)', 1, 25]] as const) {
    ed.value = 'She ran.\n' + span + ' he *never* ran.'
    ed.setSelectionRange(9 + start)
    type(ed, null)
    assert.equal(ed.value, 'She ran.' + span + ' he *never* ran.')
    ed.value = span + '\nHe *never* ran.'
    ed.setSelectionRange(end)
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentForward', cancelable:true}))
    assert.equal(ed.value, span + 'He *never* ran.')
  }
})

test('joining a word to styled punctuation keeps symbols, tags and links whole', t => {
  const ed = editor(t, '')
  // The browser names the space or dash that it is about to delete.
  for (const [text, from, inputType, want] of [
    ['cried **Stop!** again', 15, 'deleteContentBackward', 'cried **Stop**!again'],
    ['cried ~~Stop!~~ again', 15, 'deleteContentForward', 'cried ~~Stop~~!again'],
    ['cried ~~“Stop”~~', 5, 'deleteContentBackward', 'cried“~~Stop”~~'],
    ['*Tom &amp;* again', 11, 'deleteContentBackward', '*Tom* &amp;again'],
    ['cried *<u>Stop</u>* again', 19, 'deleteContentBackward', 'cried *<u>Stop</u>*again'],
  ] as const) {
    ed.value = text
    ed.setSelectionRange(from, from + 1)
    const target = selection().getRangeAt(0).cloneRange()
    ed.setSelectionRange(inputType.endsWith('Forward') ? from : from + 1)
    const event = new InputEvent('beforeinput', {inputType, cancelable:true})
    ed.dispatchEvent(Object.assign(event, {getTargetRanges:() => [target]}))
    assert.equal(ed.value, want)
  }
  // An exclamation mark in front of the link would make it an image.
  assert.equal(editMarkdown('*Stop!*—[a](b)', 7, 8, '').text, '*Stop!*[a](b)')
})

test('deleting a word at the edge of a styled line takes just the line break', t => {
  const ed = editor(t, '')
  // WebKit's target runs from the word on one line to the edge of the other.
  for (const [text, at, from, to, side] of [
    ['She ran home.\n*Go!* he said.', 15, 8, 14, 'Backward'], ['She *ran home.*\nHe slept.', 14, 14, 18, 'Forward']] as const) {
    ed.value = text
    ed.setSelectionRange(from, to)
    const target = selection().getRangeAt(0).cloneRange()
    ed.setSelectionRange(at)
    const event = new InputEvent('beforeinput', {inputType:'deleteWord' + side, cancelable:true})
    ed.dispatchEvent(Object.assign(event, {getTargetRanges:() => [target]}))
    assert.equal(plainText(ed.value), plainText(text).replace('\n', ''))
  }
})

test('words typed, composed or pasted beside a note stay outside its marker', t => {
  const ed = editor(t, '')
  for (const [text, at, letters, result] of [
    ['Rain[^1]', 7, ', he said', 'Rain[^1], he said'],
    ['*[^1] fell*', 1, 'Snow', '*Snow[^1] fell*'],
    // Another digit, or a new note anywhere in front, keeps its place.
    ['Rain[^1] fell', 7, '2', 'Rain[^12] fell'],
    ['[^1] fell', 0, '[^2], he', '[^2], he[^1] fell'],
    ['Rain fell[^1]', 5, '[^4]', 'Rain [^4]fell[^1]'],
  ] as const) {
    ed.value = text
    ed.setSelectionRange(at)
    for (const letter of letters) keystroke(ed, letter)
    assert.equal(ed.value, result)
  }
  ed.value = 'Rain[^1] fell'
  ed.setSelectionRange(7)
  ed.dispatchEvent(new window.Event('compositionstart'))
  ed.querySelector('sup')?.append('日')
  ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:'日', isComposing:true}))
  ed.dispatchEvent(Object.assign(new window.Event('compositionend'), {data:'日'}))
  assert.equal(ed.value, 'Rain[^1]日 fell')
  ed.setSelectionRange(7)
  ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertFromPaste', data:' hard', cancelable:true}))
  assert.equal(ed.value, 'Rain[^1] hard日 fell')
})

test('Mac Control shortcuts leave system caret navigation to the editor', t => {
  const ed = editor(t, 'Start')
  ed.setSelectionRange(0, ed.value.length)
  for (const key of ['b', 'i', 'k', 'y', 'z']) {
    const event = new KeyboardEvent('keydown', {key, ctrlKey:true, bubbles:true, cancelable:true})
    ed.dispatchEvent(event)
    assert.equal(event.defaultPrevented, false, key)
  }
  assert.equal(ed.value, 'Start')
  shortcut(ed, 'b')
  assert.equal(ed.value, '**Start**')
})

test('Return on an empty asterisk list item exits the list without adding a scene break', t => {
  const ed = editor(t, '* apple')
  const day = {...blankEntry('2026-12-21'), text:ed.value}
  recordImport(day)
  ed.addEventListener('input', ev => recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput))
  ed.setSelectionRange(ed.value.length)
  enter(ed)
  assert.equal(ed.value, '* apple\n* ')
  enter(ed)
  ed.insertText('Next paragraph.')
  assert.equal(ed.value, '* apple\n\nNext paragraph.')
  assert.deepEqual(vocabularyWords(day), ['Next','paragraph'])
  assert.equal(dailyCount(day), 2)
  assert.match(markdown(ed.value), /<\/ul>\s*<p[^>]*>Next paragraph\.<\/p>/)
  assert.ok(!ed.querySelector('.break'))
})

test('a deleted link label keeps its destination through a chapter split or Enter', t => {
  const ed = editor(t, 'Hello [source](https://example.org) world')
  select(ed, 'source')
  type(ed, null)
  const tail = '[](https://example.org) world'
  assert.equal(ed.value, 'Hello ' + tail)
  for (const at of [6, 7]) {
    ed.setSelectionRange(at)
    assert.deepEqual(splitMarkdown(ed.value, ed.selectionStart), ['', 'Hello ' + tail])
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertParagraph', cancelable:true}))
    assert.equal(ed.value, 'Hello \n' + tail)
    assert.equal(ed.selectionStart, 7)
    assert.equal(ed.querySelector('.url')?.textContent, '(https://example.org)')
    ed.undo()
  }
  ed.setSelectionRange(7)
  ed.insertText('new')
  assert.equal(ed.value, 'Hello [new](https://example.org) world')
  ed.value = 'Hello [*source*](https://example.org) world'
  select(ed, 'source')
  type(ed, null)
  assert.equal(ed.value, 'Hello ' + tail)
  ed.value = '[](same)[](same)end'
  select(ed, 'end')
  type(ed, null)
  assert.equal(ed.value, '[](same)[](same)')
  assert.equal(ed.selectionStart, ed.value.length)
})

test('splitting inside a quoted or listed fence moves to the preceding paragraph', t => {
  const ed = editor(t, '')
  for (const block of ['> ~~~\n> Hello world\n> ~~~', '- ~~~\n  Hello world\n  ~~~']) {
    const tail = 'Before.\n\n' + block + '\n\nAfter.'
    for (const prefix of ['', 'Earlier.\n\n']) {
      ed.value = prefix + tail
      ed.setSelectionRange(ed.value.indexOf('world'))
      assert.deepEqual(splitMarkdown(ed.value, ed.selectionStart), [prefix, tail])
    }
  }
})

test('a reference definition elsewhere controls the displayed and edited link', t => {
  const ed = editor(t, 'See [Map][place].\n\n[place]: https://example.org/north')
  assert.equal(ed.querySelector<HTMLElement>('.link')?.dataset.url, 'https://example.org/north')
  select(ed, 'Map')
  shortcut(ed, 'b')
  assert.equal(ed.value, 'See [**Map**][place].\n\n[place]: https://example.org/north')
  assert.equal(ed.querySelector('.link strong')?.textContent, 'Map')
  select(ed, 'north')
  type(ed, 'south')
  assert.equal(ed.querySelector<HTMLElement>('.link')?.dataset.url, 'https://example.org/south')
  assert.match(markdown(ed.value), /south.*><strong>Map<\/strong>/)
  ed.setSelectionRange(ed.value.indexOf('Map') + 3)
  shortcut(ed, 'i')
  type(ed, 's')
  assert.equal(ed.querySelector('.link strong em')?.textContent, 's')
})

test('a multiline span stays together on split and balanced on deletion', t => {
  const ed = editor(t, 'A **bold\nword** here')
  select(ed, 'word')
  assert.equal(copiedMarkdown(clipboard(ed, 'copy')), '**word**')
  ed.setSelectionRange(ed.value.indexOf('or'))
  assert.deepEqual(splitMarkdown(ed.value, ed.selectionStart), ['', ed.value])
  select(ed, 'word')
  type(ed, null)
  assert.equal(ed.value, 'A **bold**\n here')
  ed.undo()
  select(ed, 'bold')
  type(ed, null)
  assert.equal(ed.value, 'A \n**word** here')
})

function enter(ed: Editor) {
  ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertParagraph', cancelable:true}))
}

test('double Enter ends every list marker, including quoted and indented asterisks', t => {
  const ed = editor(t, '')
  for (const prefix of ['', '  ', '> ', '> > ', '>   ']) {
    for (const marker of ['*', '-', '+', '3.', '3)', '- [x]']) {
      const line = prefix + marker + ' First'
      ed.value = line
      ed.setSelectionRange(line.length)
      enter(ed)
      assert.equal(ed.value, line + '\n' + prefix + marker.replace('3', '4').replace('[x]', '[ ]') + ' ')
      enter(ed)
      ed.insertText('Next.')
      assert.equal(ed.value, line + '\n\nNext.', line)
      ed.value = roundTrip(ed.value)
      assert.equal(countWords(ed.value), 2)
      for (const html of [markdown(ed.value), htmlDocument('Title', ed.value)]) {
        const body = new DOMParser().parseFromString(html, 'text/html').body
        assert.ok(!body.querySelector('hr'))
        assert.equal(body.lastElementChild?.localName, 'p')
        assert.equal(body.lastElementChild?.textContent, 'Next.')
      }
      assert.deepEqual(wordContent(ed.value).chapters[0]?.blocks.map(b => b.kind), ['list','body'])
    }
  }
  for (const source of ['Before\n* ', '* First\n*', '```\n* First\n* ']) {
    ed.value = source
    ed.setSelectionRange(source.length)
    enter(ed)
    assert.equal(ed.value, source + '\n')
  }
})

test('Enter after item 999 adds no prose number or daily credit', t => {
  for (const line of ['999. Ready', '999) Ready']) {
    const ed = editor(t, ''), day = blankEntry('2026-12-21')
    ed.addEventListener('input', ev => recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput))
    ed.insertText(line)
    assert.equal(dailyCount(day), 1)
    enter(ed)
    assert.equal(dailyCount(day), 1)
    assert.equal(ed.value, line + '\n')
    assert.equal(countWords(roundTrip(ed.value)), 1)
  }
})

test('rich paste numbers each ordered list from its own start and explicit values', t => {
  const ed = editor(t, '')
  const clip = new DataTransfer()
  clip.setData('text/plain', 'First\nSecond\nThird\nFourth\nFifth\nSixth\nSeventh')
  clip.setData('text/html', '<ol><li><i>First</i></li><li>Second</li><li>Third' +
    '<ol start="7"><li>Fourth</li><li value="12">Fifth</li><li>Sixth</li></ol></li><li>Seventh</li></ol>')
  ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData:clip, cancelable:true}))
  assert.equal(ed.value, '1. *First*\n\n2. Second\n\n3. Third\n\n   7. Fourth\n\n   12. Fifth\n\n   13. Sixth\n\n4. Seventh')
  ed.value = roundTrip(ed.value)
  assert.equal(countWords(ed.value), 7)
  const body = new DOMParser().parseFromString(markdown(ed.value), 'text/html').body
  assert.deepEqual(Array.from(body.querySelectorAll('li'), li => li.value), [1, 2, 3, 7, 12, 13, 4])
  assert.equal(body.querySelectorAll('ol ol li').length, 3)
  assert.deepEqual(wordContent(ed.value).chapters[0]?.blocks.map(b => b.kind === 'list' && b.runs[0]?.text),
    ['1. ', '2. ', '3. ', '7. ', '12. ', '13. ', '4. '])
})

test('pasting a rendered list preserves the explicit marker exactly once', t => {
  const ed = editor(t, '')
  const source = '003) *First*\n\n7) Last'
  for (const text of ['003) First\n7) Last', 'First\nLast']) {
    ed.value = ''
    const clip = new DataTransfer()
    clip.setData('text/plain', text)
    clip.setData('text/html', markdown(source))
    ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData:clip, cancelable:true}))
    assert.equal(roundTrip(ed.value), source)
  }
})

test('NUL characters, pasted or already stored, cannot shift later edits', t => {
  const ed = editor(t, '')
  const clip = new DataTransfer()
  clip.setData('text/plain', 'of\0ice and dark')
  ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData:clip, cancelable:true}))
  assert.equal(ed.value, 'ofice and dark')
  for (const text of [ed.value, 'of\0ice and dark']) {
    ed.value = text
    // A browser drops NUL from innerHTML, so the page must not hold one.
    assert.equal(ed.textContent.includes('\0'), false)
    select(ed, 'dark')
    type(ed, 'warm')
    assert.equal(ed.value, text.replace('dark', 'warm'))
  }
})

test('pasted ordered lists keep zero, empty markers and paragraph wrappers', t => {
  const ed = editor(t, '')
  const clip = new DataTransfer()
  clip.setData('text/plain', 'Zero\n\nTwo')
  clip.setData('text/html', '<ol start="0"><li><p>Zero</p></li><li></li><li>Two</li></ol>')
  ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData:clip, cancelable:true}))
  assert.equal(roundTrip(ed.value), '0. Zero\n\n1.\n\n2. Two')
  assert.equal(countWords(ed.value), 2)
})

test('the parser, editor, Enter, paste, counts and exports agree on one to three digit markers', t => {
  for (const [source, markers, next, words] of [
    ['1. Rain\n2. Snow', ['1.', '2.'], '3. ', 2],
    ['03) Rain\n17) Snow', ['03)', '17)'], '18) ', 2],
    ['998. Rain\n999. Snow', ['998.', '999.'], '', 2],
    ['999. Rain\n1000. Snow', ['999.'], '', 3],
    ['1999. Rain\n2000. Snow', [], '', 4],
    ['1968. We returned.', [], '', 3],
    ['123456) We counted.', [], '', 3],
    ['1989.', [], '', 1],
    ['0001) Rain\n0002) Snow', [], '', 4],
    ['1999. [x] Leave', [], '', 3],
    ['123456789. Rain\n123456790. Snow', [], '', 4],
    ['2.5 hours', [], '', 3],
  ] as const) {
    const ed = editor(t, source), lines = source.split('\n')
    assert.deepEqual(lines.map(orderedMarker).filter(Boolean), markers, source)
    const items = lexMarkdown(source).flatMap(token => token.type === 'list' ? token.items : [])
    assert.deepEqual(items.map(item => orderedMarker(item.raw)), markers, source)
    assert.deepEqual(Array.from(ed.querySelectorAll('.bullet'), el => el.textContent.trim()), markers, source)
    assert.equal(countWords(source), words, source)
    const file = roundTrip(source)
    assert.equal(countWords(file), words, file)
    assert.equal(markdown(file), markdown(source), source)
    const doc = wordContent(file).chapters[0]?.blocks
    assert.deepEqual(doc?.flatMap(b => b.kind === 'list' ? [b.runs[0]?.text.trim()] : []), markers, file)
    ed.setSelectionRange(0, source.length)
    const clip = clipboard(ed, 'copy')
    ed.value = ''
    ed.setSelectionRange(0)
    ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData:clip, cancelable:true}))
    assert.equal(ed.value, source)
    assert.equal(countWords(ed.value), words)
    enter(ed)
    assert.equal(ed.value, source + '\n' + next)
    assert.equal(countWords(ed.value), words)
  }
})

test('a click opens a link in the chapters beside the one being written, and leaves the caret', t => {
  const opened: string[] = [], ed = editor(t, 'One two')
  const copy = chapterCopy('See [map](https://example.org/map)\n- Rope').el, link = copy.querySelector('.link')
  const proto = Object.getPrototypeOf(document.createElement('a')), before = proto.click
  proto.click = function (this: HTMLAnchorElement) { opened.push(this.href) }
  document.body.append(copy)
  let asked = 0
  const chapter = () => { asked++ }
  document.body.addEventListener('click', chapter)
  t.after(() => { proto.click = before; copy.remove(); document.body.removeEventListener('click', chapter) })
  ed.setSelectionRange(3)
  const press = (target: Element | null) => { for (const type of ['mousedown', 'mouseup', 'click'])
    target?.dispatchEvent(new window.MouseEvent(type, {bubbles:true, cancelable:true, detail:1})) }
  press(link)
  assert.deepEqual(opened, ['https://example.org/map'])
  assert.equal(asked, 0)
  assert.equal(document.activeElement, ed)
  assert.equal(ed.selectionEnd, 3)
  // Anywhere else the click is for the chapter.
  press(copy.querySelector('.url'))
  press(copy.querySelector('.dot'))
  assert.equal(opened.length, 1)
  assert.equal(asked, 2)
})

test('a link that was held but not clicked lets go of the caret', t => {
  const opened: string[] = [], source = 'One two\n> Said [map](https://example.org/map) twice\n# Last', ed = editor(t, source)
  const proto = Object.getPrototypeOf(document.createElement('a')), before = proto.click
  proto.click = function (this: HTMLAnchorElement) { opened.push(this.href) }
  t.after(() => { proto.click = before })
  const link = ed.querySelector('.link')
  const send = (type: string) => link?.dispatchEvent(new window.MouseEvent(type, {bubbles:true, cancelable:true, detail:1}))
  const go = (start: Node, from: number, end = start, to = from) => {
    document.getSelection()?.setBaseAndExtent(start, from, end, to)
    document.dispatchEvent(new window.Event('selectionchange'))
  }
  const active = () => Array.from(ed.children, line => line.classList.contains('on'))
  const [first, , last] = ed.children, words = link?.firstChild
  assert.ok(first?.firstChild && last && words)
  // Selected words that are dragged away take the mouseup with them.
  ed.setSelectionRange(0, source.indexOf('twice'))
  send('mousedown')
  send('dragstart')
  go(last, last.childNodes.length)
  assert.deepEqual(active(), [false, false, true])
  // A selection that went out and came back has moved the caret.
  ed.setSelectionRange(3)
  send('mousedown')
  go(words, 1, first.firstChild, 2)
  go(words, 1)
  send('mouseup')
  send('click')
  assert.deepEqual(opened, [])
  assert.equal(ed.selectionEnd, source.indexOf('ap]'))
  assert.equal(ed.value, source)
})

test('the mark of an item stays in the text as typed, under its bullet', t => {
  const source = '- Rope\n* Oil\n  + Wick\n\t- Lamp\n\n10. Row\n\n- [ ] Ask\n\n> - Said\n\n- - Twice\n\n- \n\n-'
  const ed = editor(t, source), lines = [...ed.children]
  assert.deepEqual(Array.from(ed.querySelectorAll('.dot'), el => el.textContent), ['-', '*', '+', '-', '-', '-', '-', '-'])
  assert.deepEqual(Array.from(ed.querySelectorAll('.nest,.nest-tab'), el => el.textContent), ['  ', '\t'])
  for (const [i, line] of source.split('\n').entries()) if (!line.includes('[')) assert.equal(lines[i]?.textContent, line)
  // The mark of the quote is hidden like any other until the caret is there.
  assert.equal(ed.querySelector('.quote .mk')?.textContent, '> ')
  assert.equal(ed.value, source)
  const box = source.indexOf('- [ ]')
  for (let at = 0; at <= source.length; at++) {
    // A checkbox stands for its own mark, with a place on either side.
    if (at > box && at < box + 5) continue
    ed.setSelectionRange(at)
    assert.equal(ed.selectionStart, at)
  }
  // A hyphen alone may still become a dash.
  ed.setSelectionRange(source.length)
  ed.insertText(' ')
  assert.equal(ed.querySelectorAll('.dot').length, 9)
  ed.insertText('S')
  assert.equal(ed.value, source + ' S')
  assert.equal(ed.lastElementChild?.textContent, '- S')
  ed.undo()
  assert.equal(ed.value, source)
  // Hyphens elsewhere are only hyphens.
  ed.value = 'A - b\n\n-5 degrees\n\n- a - b\n\n---'
  assert.equal(ed.querySelectorAll('.dot').length, 1)
})

test('Enter and deletion keep emphasis balanced on either side of a line break', t => {
  const ed = editor(t, '')
  for (const mark of ['*', '**', '***']) {
    const source = 'She ' + mark + 'left\nvery early' + mark + '.'
    ed.value = source
    ed.setSelectionRange(source.indexOf('early'))
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertParagraph', cancelable:true}))
    const left = 'She ' + mark + 'left' + mark + '\n' + mark + 'very' + mark + ' \n'
    assert.equal(ed.value, left + mark + 'early' + mark + '.')
    assert.equal(ed.selectionStart, left.length)
    assert.doesNotMatch(markdown(ed.value), /\*/)
    ed.undo()
    select(ed, 'very early')
    type(ed, null)
    assert.equal(ed.value, 'She ' + mark + 'left' + mark + '\n.')
    ed.undo()
    assert.equal(ed.value, source)
  }
  ed.value = 'A **one\nx**'
  ed.setSelectionRange(ed.value.indexOf('x') + 1)
  type(ed, null)
  assert.equal(ed.value, 'A **one**\n')
  ed.value = 'She *_left_\nearly*.'
  ed.setSelectionRange(ed.value.indexOf('early'))
  type(ed, null)
  assert.equal(ed.value, 'She *leftearly*.')
})

test('toggling one fragment balances the surviving emphasis across physical lines', t => {
  const ed = editor(t, '')
  for (const gap of ['\n', ' \n  ']) {
    const source = 'A **one' + gap + 'two** three'
    ed.value = source
    select(ed, 'one')
    shortcut(ed, 'b')
    assert.equal(ed.value, 'A one' + gap + '**two** three')
    assert.equal(selection().toString(), 'one')
    ed.undo()
    select(ed, 'two')
    shortcut(ed, 'b')
    assert.equal(ed.value, 'A **one**' + gap + 'two three')
    assert.equal(selection().toString(), 'two')
    ed.undo()
    assert.equal(ed.value, source)
  }
})

test('cut through the closing parenthesis includes the complete styled link on the clipboard', t => {
  const link = '[*this*](https://example.org)'
  const ed = editor(t, 'Read ' + link + ' now')
  select(ed, 'this(https://example.org)', true)
  const data = clipboard(ed, 'cut')
  assert.equal(ed.value, 'Read  now')
  assert.equal(copiedMarkdown(data), link)
  assert.equal(data.getData('text/plain'), 'this')
  assert.match(data.getData('text/html'), /<a .*><em>this<\/em><\/a>/)
  assert.equal(ed.selectionStart, 5)
})

test('a pending emphasis waits through punctuation that cannot open it', t => {
  const ed = editor(t, '')
  for (const [outer, key, tags] of [['**', 'i', 'strong em'], ['*', 'b', 'em strong']] as const) {
    ed.value = outer + 'Hello' + outer
    ed.setSelectionRange(outer.length + 5)
    shortcut(ed, key)
    type(ed, '!')
    assert.equal(ed.value, outer + 'Hello!' + outer)
    assert.equal(ed.textContent, 'Hello!')
    type(ed, 'Again')
    assert.equal(ed.textContent, 'Hello!Again')
    assert.equal(ed.querySelector(tags)?.textContent, 'Again')
    assert.equal(plainText(ed.value), 'Hello!Again')
  }
})

test('typing punctuation before a word keeps emphasis balanced and the following space outside', t => {
  const ed = editor(t, 'She went.')
  for (const [key, mark] of [['i', '*'], ['b', '**']] as const) {
    for (const input of ['Wait! ', ['Wait!', ' '], ['Wait! ']]) {
      ed.value = 'She went.'
      ed.setSelectionRange(0)
      shortcut(ed, key)
      let typed = '', native = ''
      for (const data of input) {
        if (keystroke(ed, data)) native += data
        typed += data
        assert.equal(ed.textContent, typed + 'She went.')
      }
      if (typeof input === 'string') assert.ok(native.includes('ait'))
      assert.equal(ed.value, mark + 'Wait!' + mark + ' She went.')
      assert.equal(ed.selectionStart, ed.value.indexOf('She'))
      assert.equal(plainText(ed.value), 'Wait! She went.')
      ed.undo()
      assert.equal(ed.value, 'She went.')
    }
  }
})

// Delete one letter the way WebKit does, moving out of an emptied element.
function backspace(ed: Editor, times = 1) {
  for (let i = 0; i < times; i++) {
    const event = {inputType:'deleteContentBackward', bubbles:true, cancelable:true}
    if (!ed.dispatchEvent(new InputEvent('beforeinput', event))) continue
    const sel = selection()
    let text = sel.focusNode, at = sel.focusOffset
    if (!(text instanceof Text) || !at) {
      const before = document.createRange(), walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT)
      assert.ok(text)
      before.setStart(ed, 0)
      before.setEnd(text, at)
      text = null
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        if (node instanceof Text && node.length && before.comparePoint(node, node.length) <= 0) text = node
      assert.ok(text instanceof Text)
      at = text.length
    }
    text.deleteData(at - 1, 1)
    sel.collapse(text, at - 1)
    ed.dispatchEvent(new InputEvent('input', event))
  }
}
const write = (ed: Editor, words: string) => { for (const letter of words) keystroke(ed, letter) }

for (const [key, mark, tag] of [['i', '*', 'em'], ['b', '**', 'strong'], ['x', '~~', 'del'], ['h', '==', 'mark']] as const) {
  test('deleting back inside ' + tag + ' keeps the style for the next letters', t => {
    const ed = editor(t, 'The ')
    ed.setSelectionRange(4)
    shortcut(ed, key)
    write(ed, 'cold wind')
    backspace(ed, 4)
    write(ed, 'air')
    assert.equal(ed.value, 'The ' + mark + 'cold air' + mark)
    // Back to the first letter, then past it.
    backspace(ed, 8)
    assert.equal(ed.value, 'The ')
    write(ed, 'rain')
    assert.equal(ed.value, 'The ' + mark + 'rain' + mark)
    backspace(ed, 5)
    write(ed, 'n')
    assert.equal(ed.value, 'Then')
    assert.ok(!ed.querySelector(tag))
  })

  test('Return, undo and typing over a selection keep ' + tag, t => {
    const ed = editor(t, '')
    ed.setSelectionRange(0)
    shortcut(ed, key)
    write(ed, 'one')
    enter(ed)
    write(ed, 'two')
    assert.equal(ed.value, mark + 'one' + mark + '\n' + mark + 'two' + mark)
    select(ed, 'two', true)
    type(ed, 'x')
    write(ed, 'y')
    assert.equal(ed.value, mark + 'one' + mark + '\n' + mark + 'xy' + mark)
    select(ed, 'xy')
    backspace(ed)
    write(ed, 'z')
    assert.equal(ed.value, mark + 'one' + mark + '\n' + mark + 'z' + mark)
    ed.value = ''
    ed.setSelectionRange(0)
    shortcut(ed, key)
    write(ed, 'gone')
    ed.undo()
    assert.equal(ed.value, '')
    write(ed, 'back')
    assert.equal(ed.value, mark + 'back' + mark)
  })
}

test('a style switched off stays off after deleting a plain letter beside it', t => {
  const ed = editor(t, '')
  ed.setSelectionRange(0)
  shortcut(ed, 'i')
  write(ed, 'word')
  shortcut(ed, 'i')
  write(ed, 's')
  backspace(ed)
  write(ed, 'y')
  assert.equal(ed.value, '*word*y')
})

test('composed text over a selection takes its style', t => {
  const ed = editor(t, 'The *cold* wind')
  select(ed, 'cold')
  ed.dispatchEvent(new window.Event('compositionstart'))
  const node = ed.querySelector('em')?.firstChild
  assert.ok(node instanceof Text)
  // The browser takes the emptied element away and writes plain text.
  const line = ed.firstElementChild
  assert.ok(line)
  line.textContent = 'The é wind'
  assert.ok(line.firstChild)
  selection().collapse(line.firstChild, 5)
  ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:'é', isComposing:true}))
  ed.dispatchEvent(Object.assign(new window.Event('compositionend'), {data:'é'}))
  assert.equal(ed.value, 'The *é* wind')
})

test('no marker shows when deleting makes two spans meet or a letter joins nested emphasis', () => {
  const at = (s: string) => ({text:s.replace('|', ''), pos:s.indexOf('|')})
  for (const [source, taken, expected] of [
    ['*a*==|e==*d*', 1, 'ad'], ['*Wait!|a*b', 1, 'Wait!b'], ['~~Wait!|a~~b', 1, 'Wait!b'],
  ] as const) {
    const {text, pos} = at(source)
    assert.equal(plainText(editMarkdown(text, pos, pos + taken, '').text), expected, source)
  }
  for (const [source, letter, styles, expected] of [
    ['*haeg **f|***', 'x', ['*'], 'haeg fx'], ['*a fg**eb|**g*', '!', ['*', '**'], 'a fgeb!g'],
    ['~~d!|~~', 'e', [], 'd!e'], ['**g,|**', 'g', [], 'g,g'],
  ] as const) {
    const {text, pos} = at(source)
    assert.equal(plainText(editMarkdown(text, pos, pos, letter, [...styles], undefined, {phrase:true}).text), expected, source)
  }
})

test('typing beside existing emphasis keeps nested emphasis and literal markers intact', t => {
  const ed = editor(t, '')
  for (const [source, key, input, expected] of [
    ['***Wait|***She', '', '! ', '***Wait!*** She'],
    ['**Wait|***She*', '', '! ', '**Wait!** *She*'],
    ['__Wait|__', '', '! ', '__Wait!__ '],
    ['A *|word*.', 'b', '* ', 'A * *word*.'],
    ['A _|word_.', 'b', '_ ', 'A _ _word_.'],
  ] as const) {
    ed.value = source.replace('|', '')
    ed.setSelectionRange(source.indexOf('|'))
    if (key) shortcut(ed, key)
    for (const data of input) keystroke(ed, data)
    assert.equal(ed.value, expected)
  }
})

test('typing over world preserves adjacent nested spans and whitespace-only code', t => {
  const ed = editor(t, '')
  for (const prefix of ['***one******two***', '`   `', '**`   `**', '*a*__b__***c***']) {
    ed.value = prefix + ' Hello world'
    select(ed, 'world')
    type(ed, 'new')
    assert.equal(ed.value, prefix + ' Hello new')
    assert.equal(ed.selectionStart, ed.value.length)
    ed.undo()
    assert.equal(selection().toString(), 'world')
    type(ed, null)
    assert.equal(ed.value, prefix + ' Hello ')
    assert.ok(keystroke(ed, 'x'))
    assert.equal(ed.value, prefix + ' Hello x')
    assert.equal(ed.selectionStart, ed.value.length)
  }
})

test('delete and cut across either end of a visible link destination', t => {
  const source = 'Notes [source](https://example.org) here'
  const ed = editor(t, source)
  select(ed, 'Notes source(https://')
  type(ed, null)
  assert.equal(ed.value, 'example.org) here')
  ed.undo()
  select(ed, 'example.org) here', true)
  const data = clipboard(ed, 'cut')
  assert.equal(ed.value, 'Notes [source](https://')
  assert.equal(copiedMarkdown(data), 'example.org) here')
  assert.equal(data.getData('text/plain'), 'example.org) here')
  ed.value = source
  select(ed, 'Notes source(https://')
  assert.equal(copiedMarkdown(clipboard(ed, 'cut')), 'Notes [source](https://')
  assert.equal(ed.value, 'example.org) here')
  ed.value = 'Earlier\nNotes [*source*](https://example.org) here'
  select(ed, 'EarlierNotes source(https://')
  type(ed, null)
  assert.equal(ed.value, 'example.org) here')
  ed.value = source
  select(ed, 'urce(https://example.org)')
  assert.equal(copiedMarkdown(clipboard(ed, 'cut')), '[urce](https://example.org)')
  assert.equal(ed.value, 'Notes [so](https://example.org) here')
  ed.value = '[ old ](https://old.org) Tom'
  select(ed, 'Tom')
  type(ed, null)
  assert.equal(ed.value, '[ old ](https://old.org) ')
  ed.value = '[s](d) other *abc*'
  select(ed, ' other ab')
  assert.equal(copiedMarkdown(clipboard(ed, 'cut')), ' other *ab*')
  assert.equal(ed.value, '[s](d)*c*')
})

test('pasting a Wordhoard link over old replaces its destination', t => {
  const ed = editor(t, '[old](https://old.org)')
  select(ed, 'old')
  clipboard(ed, 'paste', '[new](https://new.org)')
  assert.equal(ed.value, '[new](https://new.org)')
  ed.undo()
  select(ed, 'old')
  clipboard(ed, 'paste', 'ordinary text')
  assert.equal(ed.value, '[ordinary text](https://old.org)')
  ed.value = '**[old](https://old.org)**'
  select(ed, 'old')
  const links = '[a](u)[b](u) and [more](https://example.org)'
  clipboard(ed, 'paste', links)
  assert.equal(ed.value, '**' + links + '**')
})

test('Cmd+I and Cmd+B leave punctuation readable after removing emphasis', t => {
  const ed = editor(t, '')
  for (const [source, word, key, expected, html] of [
    ['*Hello.*', 'Hello', 'i', 'Hello.', 'Hello.'],
    ['**Keep this.**', 'this', 'b', '**Keep** this.', '<strong>Keep</strong> this.'],
    ['*“Hello”*', 'Hello', 'i', '“Hello”', '“Hello”'],
    ['*Hello, there.*', 'Hello', 'i', 'Hello, *there.*', 'Hello, <em>there.</em>'],
    ['***one******two***', 'onetwo', 'i', '**onetwo**', '<strong>onetwo</strong>'],
  ] as const) {
    ed.value = source
    select(ed, word)
    shortcut(ed, key)
    assert.equal(ed.value, expected)
    assert.equal(selection().toString(), word)
    assert.equal(renderMarkdown(ed.value), '<p>' + html + '</p>\n')
  }
})

test('Cmd+K offers Remove link only for a shared destination across rows and table cells', t => {
  const url = 'https://example.org/map'
  let linked = false
  const ed = editor(t, '', (accept, remove) => {
    linked = remove
    accept(remove ? '' : url)
  })
  for (const source of ['First *place*.\n\nSecond place.', '| Name | Place |\n| --- | --- |\n| Leo | Paris |']) {
    ed.value = source
    selection().selectAllChildren(ed)
    shortcut(ed, 'k')
    assert.equal(linked, false)
    assert.ok(ed.querySelectorAll('.link').length >= 2)
    shortcut(ed, 'k')
    assert.equal(linked, true)
    assert.equal(ed.value, source)
  }
  for (const other of ['Unlinked', '`plain`', '    code', '[Elsewhere](https://example.org/other)']) {
    ed.value = '[First](' + url + ')\n\n' + other + '\n\n[Last](' + url + ')'
    selection().selectAllChildren(ed)
    shortcut(ed, 'k')
    assert.equal(linked, false)
  }
})

test('Cmd+B formats table cells separately and preserves the separator row', t => {
  const source = '| Name | Place |\n| --- | --- |\n| Leo | Paris |'
  const ed = editor(t, source)
  select(ed, 'Name | Place')
  shortcut(ed, 'b')
  assert.equal(ed.value, '| **Name** | **Place** |\n| --- | --- |\n| Leo | Paris |')
  assert.match(renderMarkdown(ed.value), /<th><strong>Name<\/strong><\/th>\n<th><strong>Place<\/strong><\/th>/)
  ed.undo()
  selection().selectAllChildren(ed)
  shortcut(ed, 'b')
  assert.equal(ed.value, '| **Name** | **Place** |\n| --- | --- |\n| **Leo** | **Paris** |')
  assert.match(renderMarkdown(ed.value), /^<table>/)
  shortcut(ed, 'b')
  assert.equal(ed.value, source)
  ed.value = 'Name | Place\n:--- | ---:\nA\\|B | Paris'
  selection().selectAllChildren(ed)
  shortcut(ed, 'i')
  assert.equal(ed.value, '*Name* | *Place*\n:--- | ---:\n*A\\|B* | *Paris*')
  assert.match(renderMarkdown(ed.value), /<em>A\|B<\/em>/)
})

test('table formatting respects short rows, block quotes, headings and code fences', t => {
  const ed = editor(t, 'Name | Place\n--- | ---\nLeo\nKate | Paris\n### Next | chapter')
  selection().selectAllChildren(ed)
  shortcut(ed, 'b')
  assert.equal(ed.value, '**Name** | **Place**\n--- | ---\n**Leo**\n**Kate** | **Paris**\n### **Next | chapter**')
  const table = '| Name | Place |\n| --- | --- |\n| Leo | Paris |'
  ed.value = 'Name\n|---|\nLeo\n\n- | Name | Place |\n  | --- | --- |\n  | Leo | Paris |'
  selection().selectAllChildren(ed)
  shortcut(ed, 'b')
  assert.equal(ed.value, '**Name**\n|---|\n**Leo**\n\n- | **Name** | **Place** |\n  | --- | --- |\n  | **Leo** | **Paris** |')
  assert.equal(renderMarkdown(ed.value).match(/<table>/g)?.length, 2)
  for (const fence of ['~~~', '```']) {
    const example = fence + '\n' + table + '\n' + fence
    ed.value = example + '\n\n> ' + table.replaceAll('\n', '\n> ')
    selection().selectAllChildren(ed)
    shortcut(ed, 'i')
    assert.equal(ed.value, example + '\n\n> | *Name* | *Place* |\n> | --- | --- |\n> | *Leo* | *Paris* |')
  }
})

test('reading, print and downloaded HTML keep safe line breaks', () => {
  const source = 'Alpha<br>line<br onclick="alert(1)">end'
  for (const html of [markdown(source), htmlDocument('Chapter', source)]) {
    assert.doesNotMatch(html, /onclick/)
    assert.match(html, /Alpha<br>line<br>end/)
  }
})

test('5,000 asterisks around Title open, count, edit and export as literal text', t => {
  const stars = '*'.repeat(5000), source = stars + 'Title' + stars
  const ed = editor(t, source)
  assert.equal(renderLine(source).html, source)
  assert.equal(ed.textContent, source)
  assert.equal(plainText(source), source)
  assert.equal(countWords(source), 1)
  assert.ok(htmlDocument('Story', source).includes(source))
  assert.ok(markdown('<strong>'.repeat(5000) + 'Title' + '</strong>'.repeat(5000)).includes('Title'))
  select(ed, 'Title')
  type(ed, 'Draft')
  assert.equal(ed.value, stars + 'Draft' + stars)
})

// Parent boundaries and text endpoints can denote the same caret. Index
// every equivalent position using the delimiters actually present in the DOM.
interface Position { node: Node, offset: number, source: number }
function positions(ed: Editor) {
  const points: Position[] = []
  const spans: {start: number, end: number}[] = []
  let source = ''
  function walk(node: Node) {
    if (node instanceof Text) {
      for (let i = 0; i <= node.length; i++) points.push({node, offset:i, source:source.length + i})
      source += node.data
      return
    }
    const mark = node instanceof HTMLElement ? node.dataset.d ?? '' : ''
    const start = source.length
    source += mark
    points.push({node, offset:0, source:source.length})
    node.childNodes.forEach((child, i) => {
      walk(child)
      points.push({node, offset:i + 1, source:source.length})
    })
    source += mark.startsWith('[') ? ']' : mark
    if (mark && node instanceof HTMLElement && node.parentElement === ed.firstElementChild) {
      const url = mark === '[' && node.nextElementSibling?.classList.contains('url') ? node.nextElementSibling.textContent : ''
      spans.push({start, end:source.length + url.length})
    }
  }
  walk(ed)
  assert.equal(source, ed.value)
  return {points, spans}
}

function generator() {
  let seed = 424
  return function pick<T>(items: T[]) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const item = items[Math.floor((seed / 2 ** 32) * items.length)]
    assert.ok(item !== undefined)
    return item
  }
}

test('3,000 generated lines round-trip every DOM caret and preserve source on either side of an edit', t => {
  const ed = editor(t, ''), sel = selection(), pick = generator()
  const atoms = ['**a *b***', '***one******two***', '*a **b***', '___yes___', '**a****b**',
    '`   `', '`*b*`', '``a`b``', '==*ink*==', '~~ok~~', '[^1][^2]', '\\*', '\\[', '&<>',
    '[*n*](https://a.b)', '[a](u)[b](u)', '[](url)', 'café', '🌙', ' **z** ', '_in_']
  let respelled = 0
  for (let i = 0; i < 3000; i++) {
    const line = Array.from({length: 4}, () => pick(atoms)).join(pick(['', ' ', ' / ']))
    ed.value = line
    const {points, spans} = positions(ed)
    for (const {node, offset, source} of points) {
      sel.collapse(node, offset)
      assert.equal(ed.selectionStart, source, line)
      ed.setSelectionRange(source)
      assert.ok(points.some(p => p.node === sel.anchorNode && p.offset === sel.anchorOffset && p.source === source),
        line + ' at ' + source)
    }
    const a = pick(points), b = pick(points.filter(p => p.source !== a.source))
    // Only a span touching an edge can need a different opening or closing
    // marker. Determine the protected bytes independently from the DOM.
    const lo = Math.min(a.source, b.source), hi = Math.max(a.source, b.source)
    const left = line.slice(0, spans.find(s => s.start < lo && lo <= s.end)?.start ?? lo)
    const right = line.slice(spans.find(s => s.start <= hi && hi < s.end)?.end ?? hi)
    const [from, to] = a.source < b.source ? [a, b] : [b, a]
    const range = document.createRange()
    range.setStart(ed, 0)
    range.setEnd(from.node, from.offset)
    let shown = range.toString() + 'x'
    range.selectNodeContents(ed)
    range.setStart(to.node, to.offset)
    shown += range.toString()
    sel.setBaseAndExtent(a.node, a.offset, b.node, b.offset)
    type(ed, 'x')
    // When the bytes can't stay without a marker showing up on the page,
    // the rest of the line may be written with other markers.
    const kept = ed.value.startsWith(left) && ed.value.endsWith(right)
    if (!kept) respelled++
    const words = (s: string) => s.replace(/\((u|https:.*?)\)/g, '')
    assert.ok(kept || words(ed.textContent) === words(shown), line + ' became ' + ed.value)
    if (a.node === b.node && a.node instanceof Text && Math.min(a.offset, b.offset) > 0 &&
        Math.max(a.offset, b.offset) < a.node.length) {
      assert.equal(ed.value, line.slice(0, Math.min(a.source, b.source)) + 'x' +
        line.slice(Math.max(a.source, b.source)), line)
    }
  }
  assert.ok(respelled < 60, respelled + ' lines respelled')
})

test('generated edits change only the selection and the delimiters needed to balance its edges', t => {
  const ed = editor(t, ''), pick = generator()
  const spans = ['**', '*', '~~', '==', '***', '_', '[', '[*']
  const wrap = (d: string, text: string) => d + text +
    (d.startsWith('[') ? d.slice(1) + '](https://example.org)' : d)
  for (let i = 0; i < 300; i++) {
    const a = pick(spans), b = pick(spans.filter(d => d[0] !== a[0]))
    const left = '___A___  ' + pick(['[a](u)[b](u)', '`   `', '***one******two***']) + '  '
    const right = '  [^x][^y] [](url)  __Z__'
    const source = left + wrap(a, 'alpha beta') + ' and ' + wrap(b, 'gamma delta') + right
    ed.value = source
    ed.setSelectionRange(source.indexOf('beta'), source.indexOf('delta') - 1)
    const add = pick(['new', '!', '', '\n'])
    if (add === '\n') ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertParagraph', cancelable:true}))
    else type(ed, add || null)
    // A letter typed over the selection takes the style of its first letter.
    const typed = add.trim()
    const expected = left + (typed && a === '[*' ? wrap(a, 'alpha') + ' *' + add + '*' :
      typed && a !== '[' ? wrap(a, 'alpha ' + add) : wrap(a, 'alpha') + ' ' + add) + ' ' + wrap(b, 'delta') + right
    assert.equal(ed.value, expected, source)
    ed.undo()
    assert.equal(ed.value, source)
  }
})

test('generated editor, reading and export DOMs agree on headings, lists, prose, styles, code and task state', t => {
  const ed = editor(t, ''), pick = generator()
  function projection(root: Element) {
    const characters: string[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || parent.closest('.mk, .pipe, .bullet, .fence')) continue
      const style = ['strong', 'em', 'del', 'mark', 'code, .code', 'a, .link'].filter(s => parent.closest(s))
      const link = parent.closest<HTMLElement>('a, .link')
      if (link) style.push(link.dataset.url ?? link.getAttribute('href') ?? '')
      for (const char of node.textContent?.replace(/\s/g, '') ?? '') characters.push([char, ...style].join(' '))
    }
    // The editor paints a line per list item. Record the actual container
    // of every reader item so a detached <li> cannot masquerade as a list.
    const structure = root === ed ? [...root.children].flatMap(line => {
      const heading = [...line.classList].find(cls => /^h[1-6]$/.test(cls))
      if (heading) return [heading]
      const marker = line.querySelector('.bullet')?.textContent ?? line.querySelector('input')?.dataset.source
      if (marker) return [/\d+[.)]/.test(marker) ? 'ol' : 'ul']
      return line.matches('.fence') && line.textContent.startsWith('- ') ? ['ul'] : []
    }) : [...root.querySelectorAll('h1,h2,h3,h4,h5,h6,li')].map(el =>
      el.localName === 'li' ? el.parentElement?.localName : el.localName)
    return {characters, structure, tasks:Array.from(root.querySelectorAll('input'), box => box.checked)}
  }
  const reader = document.createElement('article')
  for (let i = 0; i < 100; i++) {
    const prefix = pick(['', '> ', '> - [x] ', '- [ ] ', '1. ', '    ', '# ', '## ', '### ', '#### ', '##### ', '###### '])
    const word = pick(['rain', '**rain**', '*wind*', '==sky==', '~~sun~~', '`**snow**`', '[map][place]', 'Tom &amp; Jerry', 'Fran&ccedil;ois'])
    const source = prefix + word + '\n\n' + pick(['- ```js\n  *cloud*\n  ```', '> - [ ] *cloud*', '    - [x] cloud',
      '<p>Before<br>After</p>', '**sun\nshine**', 'blue sky']) +
      '\n\n**End**\n\n[place]: https://example.org'
    ed.value = source
    reader.innerHTML = markdown(source)
    const exported = new DOMParser().parseFromString(htmlDocument('Title', source), 'text/html').body
    exported.querySelector('h1')?.remove()
    const actual = projection(reader)
    assert.deepEqual(projection(ed), actual, source)
    assert.deepEqual(projection(exported), actual, source)
    exported.innerHTML = markdown(combineChapters([source, '']))
    assert.deepEqual(projection(exported), actual, source)
    assert.equal(ed.value, source)
  }
})

test('email addresses stay plain in the editor, reader, export and clipboard', t => {
  const ed = editor(t, '')
  for (const source of ['editor@example.org', '<editor@example.org>', '[editor](mailto:editor@example.org)',
    '[editor][mail]\n\n[mail]: MAILTO:editor@example.org']) {
    ed.value = source
    assert.ok(!ed.querySelector('.link'))
    selection().selectAllChildren(ed)
    const clip = clipboard(ed, 'copy')
    for (const html of [markdown(source), htmlDocument('Title', source), clip.getData('text/html')]) {
      assert.match(html, /editor/)
      assert.doesNotMatch(html, /<a\b|mailto:/i)
    }
  }
})

for (const [key, styled, tag] of [
  ['b', '**Blue**', 'strong'], ['i', '*Blue*', 'em'], ['h', '==Blue==', 'mark'],
  ['x', '~~Blue~~', 'del'], ['k', '[Blue](https://example.org)', '.link'],
] as const) {
  for (const [where, text] of [
    ['first paragraph', 'Blue hills.'],
    ['later paragraph', 'A view.\n\nBlue hills.'],
    ['after Enter', 'Blue hills.\n'],
    ['trailing blank lines', 'Blue hills.\n\n\n'],
    ['indented list item', '  - Blue hills.\n'],
    ['removing the last style', 'Before.\n\nBlue hills.\n\n'],
  ] as const) {
    test('formatting ' + tag + ' in ' + where, t => {
      const remove = where === 'removing the last style'
      const marked = text.replace('Blue', styled)
      const ed = editor(t, remove ? marked : text, accept => accept(remove ? '' : 'https://example.org'))
      select(ed, 'Blue')
      shortcut(ed, key)
      assert.equal(ed.value, remove ? text : marked)
      assert.equal(ed.querySelector(tag)?.textContent, remove ? undefined : 'Blue')
      assert.equal(selection().toString(), 'Blue')
      ed.undo()
      assert.equal(ed.value, remove ? marked : text)
    })
  }
}

test('copy resolves reference links from the source chapter and the rest of the book', t => {
  const url = 'https://example.org/london', def = '[city]: ' + url + '\n[unused]: https://example.org/other'
  for (const local of [true, false]) {
    const ed = editor(t, 'See [Map][city].' + (local ? '\n\n' + def : ''), undefined, local ? [] : [def])
    select(ed, 'Map')
    const data = clipboard(ed, 'copy')
    assert.equal(copiedMarkdown(data), '[Map][city]')
    assert.equal(data.getData('text/plain'), 'Map')
    assert.match(data.getData('text/html'), /href="https:\/\/example.org\/london"/)
    assert.doesNotMatch(data.getData('text/html'), /unused|other/)
    for (const tail of ['', '\n\n[city]: https://example.org/rome']) {
      const other = editor(t, 'The  arrived.' + tail)
      other.setSelectionRange(4)
      other.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, cancelable:true}))
      const id = tail ? '[ref-1]' : '[city]'
      assert.equal(other.value, 'The [Map]' + id + ' arrived.' + tail + '\n\n' + id + ': ' + url)
      assert.equal(other.querySelector<HTMLElement>('.link')?.dataset.url, url)
    }
    const linked = editor(t, 'See [old](https://example.org/old).')
    select(linked, 'old')
    linked.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, cancelable:true}))
    assert.equal(linked.value, 'See [Map][city].\n\n[city]: ' + url)
  }
})

test('shortcut and collapsed references keep their destination after a label change', t => {
  const def = '[map]: https://example.org/map'
  for (const local of [true, false]) {
    const ed = editor(t, '', undefined, local ? [] : [def])
    for (const label of ['[Map]', '[Map][]']) {
      const tail = '.' + (local ? '\n\n' + def : '')
      const source = 'See ' + label + tail
      ed.value = source
      select(ed, 'Map')
      shortcut(ed, 'b')
      assert.equal(ed.value, 'See [**Map**][Map]' + tail)
      assert.equal(ed.querySelector('.link strong')?.textContent, 'Map')
      ed.undo()
      type(ed, 'Town')
      assert.equal(ed.value, 'See [Town][Map]' + tail)
      assert.equal(ed.querySelector<HTMLElement>('.link')?.dataset.url, 'https://example.org/map')
      ed.undo()
      assert.equal(ed.value, source)
      ed.setSelectionRange(source.indexOf('ap'))
      type(ed, 'y')
      assert.equal(ed.value, 'See [Myap][Map]' + tail)
    }
  }
})

for (const label of ['[red sky]', '[red sky][]']) test('deleting red keeps sky’s original credit in ' + label, t => {
  const ed = editor(t, ''), day = blankEntry('2026-12-21')
  ed.addEventListener('input', ev => recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput))
  ed.insertText('I saw ' + label + ' today.\n\n[red sky]: https://example.org')
  assert.equal(dailyCount(day), 5)
  const original = day.ids?.[0]?.[0], sky = day.text.indexOf('sky')
  select(ed, 'red')
  type(ed, null)
  function check() {
    assert.match(day.text, /\[sky\]\[red sky\]/)
    assert.equal(dailyCount(day), 4)
    assert.deepEqual(vocabularyWords(day), ['I', 'saw', 'sky', 'today'])
    assert.ok(original && day.live?.[original]?.includes(sky))
    const id = day.text.indexOf('[red sky]')
    assert.ok(day.origins?.some(([a, b, kind]) => a <= id && b >= id + '[red sky]'.length && kind === 'pasted'))
  }
  check()
  ed.undo()
  assert.equal(dailyCount(day), 5)
  ed.redo()
  check()
})

test('starting bold at the caret inside a shortcut preserves the style and reference ID', t => {
  const ed = editor(t, '')
  const tail = '.\n\n[map]: https://example.org'
  for (const label of ['[Map]', '[Map][]']) {
    const source = 'See ' + label + tail
    ed.value = source
    ed.setSelectionRange(source.indexOf('p'))
    shortcut(ed, 'b')
    type(ed, 'Y')
    assert.equal(ed.value, 'See [Ma**Y**p][Map]' + tail)
    assert.equal(ed.querySelector('.link strong')?.textContent, 'Y')
    ed.undo()
    assert.equal(ed.value, source)
  }
})

test('deleting part of a styled link label joins the remaining emphasis', t => {
  const ed = editor(t, '')
  for (const mark of ['*', '**', '~~', '==']) {
    const link = (word: string) => '[' + mark + word + mark + '](https://example.org)'
    ed.value = link('weather')
    select(ed, 'ea')
    type(ed, null)
    assert.equal(ed.value, link('wther'))
    assert.equal(ed.selectionStart, ed.value.indexOf('ther'))
    assert.equal(plainText(ed.value), 'wther')
    ed.undo()
    assert.equal(ed.value, link('weather'))
  }
})

test('whitespace replacing either end of multiline emphasis keeps the surviving word styled', t => {
  const ed = editor(t, '')
  for (const mark of ['*', '**', '~~']) {
    const source = 'A ' + mark + 'bold\nword' + mark + ' here'
    for (const space of [' ', '  ', '\t']) {
      ed.value = source
      select(ed, 'bold')
      type(ed, space)
      assert.equal(ed.value, 'A ' + space + '\n' + mark + 'word' + mark + ' here')
      ed.undo()
      select(ed, 'word')
      type(ed, space)
      assert.equal(ed.value, 'A ' + mark + 'bold' + mark + '\n' + space + ' here')
      ed.undo()
      assert.equal(ed.value, source)
    }
  }
})

test('link destinations decode character references exactly once before validation', t => {
  const ed = editor(t, '')
  for (const suffix of ['?book=a&amp;page=2', '?book=a&#38;page=2', '?book=a&amp;amp;page=2']) {
    const url = 'https://example.org/' + suffix, expected = url.replace(/&(?:amp|#38);/, '&')
    for (const source of ['[Map](' + url + ')', '[Map][city]\n\n[city]: ' + url]) {
      ed.value = source
      assert.equal(ed.querySelector<HTMLElement>('.link')?.dataset.url, expected)
      const doc = new DOMParser().parseFromString(markdown(source), 'text/html')
      assert.equal(doc.querySelector('a')?.getAttribute('href'), expected)
      assert.equal(ed.value, source)
    }
  }
  ed.value = '[hidden](https://example.org/&#10;bad)'
  assert.ok(!ed.querySelector('.link'))
  assert.doesNotMatch(markdown(ed.value), /href=/)
})

test('trimming the last styled word before a soft break accounts for trailing spaces', t => {
  const source = 'A **bold \n  word** here'
  const ed = editor(t, source)
  select(ed, 'bold')
  type(ed, ' ')
  assert.equal(ed.value, 'A   \n  **word** here')
  ed.undo()
  select(ed, 'word')
  type(ed, ' ')
  assert.equal(ed.value, 'A **bold** \n    here')
})

test('cutting from quoted code into prose keeps the fence balanced on internal paste', t => {
  for (const [opener, prefix] of [['> ~~~', '> '], ['> - ~~~', '>   '], ['- ~~~', '  ']] as const) {
    const source = opener + '\n' + prefix + 'Hello world\n' + prefix + '~~~\n\nAfter words.'
    const ed = editor(t, source)
    ed.setSelectionRange(source.indexOf('world'), source.length)
    const cut = clipboard(ed, 'cut')
    const other = editor(t, '')
    other.setSelectionRange(0)
    other.dispatchEvent(new ClipboardEvent('paste', {clipboardData:cut, cancelable:true}))
    assert.equal(other.querySelector('.code')?.textContent, prefix + 'world')
    assert.match(markdown(other.value), /After words\./)
  }
})

test('Select All includes hidden heading and quote prefixes for copy, replacement and undo', t => {
  for (const prefix of ['## Heading', '> Quote', '## **Title**']) {
    const text = prefix + '\n\nA **word**.'
    const ed = editor(t, text)
    const day = {...blankEntry('2026-12-21'), text}
    ed.addEventListener('input', ev => recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput))
    ed.setSelectionRange(text.length)
    shortcut(ed, 'a')
    assert.equal(copiedMarkdown(clipboard(ed, 'copy')), text)
    type(ed, 'New')
    assert.equal(day.text, 'New')
    assert.deepEqual(day.origins, [[0,3,'typed',day.date]])
    ed.undo()
    assert.equal(day.text, text)
    assert.deepEqual(day.origins, [[0,text.length,'legacy']])
  }
})

test('undo and redo sent from another field leave the writing alone', t => {
  const ed = editor(t, '- [ ] Pack'), field = document.createElement('input')
  document.body.append(field)
  t.after(() => field.remove())
  const send = (inputType: string) => ed.dispatchEvent(new InputEvent('beforeinput', {inputType, cancelable:true}))
  ed.setSelectionRange(ed.value.length)
  ed.insertText(' bags')
  field.focus()
  assert.equal(send('historyUndo'), false)
  assert.equal(ed.value, '- [ ] Pack bags')
  ed.querySelector('input')?.focus()
  send('historyUndo')
  assert.equal(ed.value, '- [ ] Pack')
  field.focus()
  send('historyRedo')
  assert.equal(ed.value, '- [ ] Pack')
  ed.focus()
  send('historyRedo')
  assert.equal(ed.value, '- [ ] Pack bags')
  // A replacement made in the Find bar can still be taken back there.
  ed.applyReplacement('- [ ] Pack boxes', 12)
  field.focus()
  send('historyUndo')
  assert.equal(ed.value, '- [ ] Pack bags')
  send('historyRedo')
  assert.equal(ed.value, '- [ ] Pack boxes')
  send('historyUndo')
  send('historyUndo')
  assert.equal(ed.value, '- [ ] Pack bags')
})

test('refocusing after a tool restores the saved selection even if the browser created a new caret', t => {
  const ed = editor(t, 'One two three')
  ed.setSelectionRange(4, 7)
  ed.blur()
  const first = ed.firstChild
  assert.ok(first)
  selection().collapse(first, 0)
  document.dispatchEvent(new window.Event('selectionchange'))
  ed.focus()
  ed.insertText('four')
  assert.equal(ed.value, 'One four three')
})

test('pending IME styles use the committed range, preserving undo, redo and word origins', t => {
  const text = 'Hello again', day = {...blankEntry('2026-12-21'), text}
  const ed = editor(t, text)
  ed.addEventListener('input', ev => recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput))
  ed.setSelectionRange(6)
  shortcut(ed, 'b')
  shortcut(ed, 'i')
  const node = selection().focusNode
  assert.ok(node instanceof Text)
  const compose = (data: string) => {
    ed.dispatchEvent(new window.Event('compositionstart'))
    for (const part of ['東', data]) {
      node.data = 'Hello ' + part + 'again'
      selection().collapse(node, 6 + part.length)
      ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:part, isComposing:true}))
    }
    ed.dispatchEvent(Object.assign(new window.Event('compositionend'), {data}))
  }
  compose('')
  assert.equal(ed.value, text)
  compose('東京 ')
  ed.dispatchEvent(new InputEvent('input', {inputType:'insertFromComposition', data:'東京 '}))
  const styled = 'Hello ***東京*** again'
  assert.equal(day.text, styled)
  assert.equal(ed.querySelector('strong em')?.textContent, '東京')
  assert.equal(ed.selectionStart, styled.indexOf('again'))
  assert.equal(dailyCount(day), 3)
  const origins = day.origins
  assert.deepEqual(origins?.filter(run => run[2] === 'legacy').map(([a,b]) => styled.slice(a,b)), ['Hello ', 'again'])
  const ids = day.ids
  ed.undo()
  assert.equal(day.text, text)
  ed.redo()
  assert.equal(day.text, styled)
  assert.deepEqual(day.origins, origins)
  assert.deepEqual(day.ids, ids)
})

test('composing over a paragraph break keeps the styles of the last paragraph', t => {
  const text = 'She left.\nHe *never* saw **her**.', ed = editor(t, text)
  for (const [data, webkit] of [['é', false], ['', false], ['é', true], ['', true]] as const) {
    ed.setSelectionRange(9, 12)
    const event = {inputType:'deleteByComposition', isComposing:true, cancelable:true}
    if (webkit) ed.dispatchEvent(new InputEvent('beforeinput', event))
    else ed.dispatchEvent(new window.Event('compositionstart'))
    ed.children[1]?.remove()
    ed.children[0]?.replaceChildren('She left.' + data + ' never saw her.')
    if (webkit) {
      ed.dispatchEvent(new InputEvent('input', event))
      ed.dispatchEvent(new window.Event('compositionstart'))
    }
    ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data, isComposing:true}))
    ed.dispatchEvent(Object.assign(new window.Event('compositionend'), {data}))
    assert.equal(ed.value, 'She left.' + data + ' *never* saw **her**.')
    assert.equal(ed.selectionStart, 9 + data.length)
    ed.undo()
    assert.equal(ed.value, text)
  }
})

test('paragraphs, headings, lists and table cells choose their own direction', t => {
  const text = 'English.\n\nשלום.\n\n## שלום!\n\n- שלום?\n\n| Hello | שלום |\n| --- | --- |\n| שלום | Hello |'
  const ed = editor(t, text)
  assert.ok(Array.from(ed.children).every(line => line.getAttribute('dir') === 'auto'))
  for (const html of [markdown(text), htmlDocument('שלום', text)]) {
    const blocks = new DOMParser().parseFromString(html, 'text/html').querySelectorAll('p,h1,h2,li,td,th')
    assert.ok(blocks.length >= 8)
    for (const block of blocks) assert.equal(block.getAttribute('dir'), 'auto', block.outerHTML)
  }
})

test('replacing many lines never looks up each of them by number', t => {
  const lines = Array.from({length:300}, (_, i) => 'Line ' + i), ed = editor(t, lines.join('\n'))
  const children = Object.getOwnPropertyDescriptor(Element.prototype, 'children')?.get
  assert.ok(children)
  let reads = 0
  Object.defineProperty(ed, 'children', {configurable:true, get() { reads++; return children.call(this) }})
  ed.setSelectionRange(lines.slice(0, 2).join('\n').length + 1, lines.slice(0, 298).join('\n').length)
  ed.focus()
  ed.dispatchEvent(new InputEvent('beforeinput', {bubbles:true, cancelable:true, inputType:'insertParagraph'}))
  assert.equal(ed.value, 'Line 0\nLine 1\n\n\nLine 298\nLine 299')
  Reflect.deleteProperty(ed, 'children')
  assert.equal(ed.childElementCount, 6)
  assert.ok(reads < 50, String(reads))
})
