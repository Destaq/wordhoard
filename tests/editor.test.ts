import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import purify from '../src/vendor/purify.es.mts'
import { blankEntry, countWords, dailyCount, recordEdit, words } from '../src/journal.ts'
import { editorDOM } from './editor-dom.ts'
import { createEditor, installClipboard, renderLine, plainText, balancedRange, splitMarkdown, editMarkdown, formatMarkdown } from '../src/editor.ts'

// Read rendered HTML back as Markdown, the way the editor reads the page:
// each element with data-d wraps its text in that delimiter.
function markdown(html: string) {
  const stack: string[] = []
  return html.replace(/<br>/g, '').replace(/<(\/?)([a-z]+)([^>]*)>/g, (_, close: string, _tag: string, attrs: string) => {
    if (close) return stack.pop() ?? ''
    const d = /data-d="([^"]*)"/.exec(attrs)?.[1] ?? ''
    stack.push(d)
    return d
  }).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

test('rendered lines read back as exactly the same Markdown', () => {
  for (const line of ['', 'plain', '*it*', '**bold** and *it*', '***both***', 'a < b & c > d', '# Chapter One',
    '> quoted *line*', '- item', '12. numbered', '* * *', 'snake_case_name', '2*3*4', '*unclosed', '`code *x*`',
    'She said, *“Don’t.”*', '~~gone~~', '__strong__ _em_', '🌙', '**bold *and italic* inside**']) {
    assert.equal(markdown(renderLine(line).html), line, line)
  }
})

test('no asterisk or underscore delimiter is ever shown as text', () => {
  for (const line of ['*it*', '**bold** and *it*', '***both***', '__strong__ _em_', '**bold *and italic* inside**']) {
    const shown = renderLine(line).html.replace(/<[^>]+>/g, '')
    assert.doesNotMatch(shown, /[*_]/, line)
  }
})

test('emphasis becomes markup with marker spans', () => {
  assert.equal(renderLine('a *word* here').html, 'a <em data-d="*">word</em> here')
  assert.equal(renderLine('**strong**').html, '<strong data-d="**">strong</strong>')
  assert.equal(renderLine('***both***').html, '<strong data-d="**"><em data-d="*">both</em></strong>')
  assert.equal(renderLine('**bold *and italic* inside**').html, '<strong data-d="**">bold <em data-d="*">and italic</em> inside</strong>')
})

test('things that only look like emphasis stay plain', () => {
  for (const line of ['snake_case_name', '* not italic *', 'a * b * c', '**', '2 * 3', 'file_name_here.txt'])
    assert.doesNotMatch(renderLine(line).html, /<(em|strong)>/, line)
})

test('one line with more inline runs than the argument limit can be split and deleted', () => {
  const text = '**word** '.repeat(70_000)
  assert.equal(editMarkdown(text, text.length, text.length, '\n').text, text + '\n')
  assert.equal(editMarkdown(text, 0, text.length, '').text, '')
})

test('block kinds', () => {
  assert.equal(renderLine('# Title').kind, 'ln h1')
  assert.equal(renderLine('### Small').kind, 'ln h3')
  assert.equal(renderLine('* * *').kind, 'ln break')
  assert.equal(renderLine('🌙').kind, 'ln break')
  assert.equal(renderLine('> said').kind, 'ln quote')
  assert.equal(renderLine('- item').kind, 'ln item')
  assert.equal(renderLine('#hashtag').kind, 'ln')
  assert.equal(renderLine('').html, '<br>')
})

test('plain text drops markers for excerpts', () => {
  assert.equal(plainText('She *never* said **that**.'), 'She never said that.')
  assert.equal(plainText('# Heading\n> quote'), 'Heading\nquote')
  assert.equal(plainText('snake_case stays'), 'snake_case stays')
  assert.equal(plainText('***both***'), 'both')
})

test('dictation input and undo accepts WebKit dataTransfer replacements with null data', () => {
  const {doc} = editorDOM()
  for (const [before, after, selection] of [
    ['One two', 'Three four', true],
    ['One\ntwo', 'Three\nfour', true],
    ['One\ntwo', 'Three\nfour', false],
  ] as const) {
    const editor = createEditor()
    editor.focus()
    const edits: string[] = []
    editor.addEventListener('input', event => edits.push(event.inputType))
    editor.insertText(before)
    editor.setSelectionRange(0, editor.value.length)
    if (!selection) doc.getSelection().rangeCount = 0
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', after)
    const replacement = new InputEvent('beforeinput', {
      bubbles: true, cancelable: true, inputType: 'insertReplacementText', dataTransfer,
    })
    assert.equal(replacement.data, null)
    assert.equal(editor.dispatchEvent(replacement), false, 'Lost replacement')
    assert.equal(editor.value, after)
    assert.deepEqual(edits, ['insertText', 'insertReplacementText'])
    editor.undo()
    assert.equal(editor.value, before)
    editor.undo()
    assert.equal(editor.value, '')
    editor.dispose()
  }
})

test('WebKit replacement ranges inside and across emphasis keep formatting and exact whitespace', () => {
  editorDOM()
  const editor = createEditor()
  editor.focus()
  for (const [text, across, expected] of [
    ['thought', true, 'A *very* thought|.'],
    ['  thought\t ', true, 'A *very*   thought\t |.'],
    ['thought ', false, 'A *very thought* | idea.'],
    ['new\nthought', false, 'A *very new*\n*thought|* idea.'],
  ] as const) {
    const original = 'A *very bad* idea.'
    editor.value = original
    // The Node DOM doesn't parse HTML. Supply the rendered nodes so the
    // target can run from inside <em> to the plain text after it.
    const line = editor.children[0]
    assert.ok(line)
    const prefix = document.createElement('span'), em = document.createElement('em'), rest = document.createElement('span')
    prefix.textContent = 'A '
    em.dataset.d = '*'
    em.textContent = 'very bad'
    rest.textContent = ' idea.'
    line.replaceChildren(prefix, em, rest)
    editor.setSelectionRange(0)
    const startContainer = em.firstChild, endContainer = across ? rest.firstChild : em.firstChild
    assert.ok(startContainer && endContainer)
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', text)
    const event = new InputEvent('beforeinput', {inputType: 'insertReplacementText', cancelable: true, dataTransfer})
    event.getTargetRanges = () => [{startContainer, startOffset: 5, endContainer, endOffset: across ? 5 : 8, collapsed: false}]
    assert.equal(editor.dispatchEvent(event), false)
    assert.equal(editor.value, expected.replace('|', ''))
    assert.equal(editor.selectionStart, expected.indexOf('|'))
    editor.undo()
    assert.equal(editor.value, original)
  }
  editor.dispose()
})

test('multiline WebKit text and dictation preserve both styled edges and exact spacing', () => {
  editorDOM()
  const editor = createEditor()
  editor.focus()
  const original = 'A *very old*\n**bleak idea**.'
  for (const inputType of ['insertFromDictation', 'insertDictationText', 'insertText', 'insertFromComposition']) {
    editor.value = original
    editor.setSelectionRange(original.indexOf('old'), original.indexOf(' idea'))
    const event = new InputEvent('beforeinput', {inputType, cancelable: true, data: 'fresh'})
    assert.equal(editor.dispatchEvent(event), false)
    assert.equal(editor.value, 'A *very fresh* **idea**.', inputType)
    assert.equal(editor.selectionStart, 'A *very fresh'.length)
    editor.undo()
    assert.equal(editor.value, original)
  }
  editor.value = 'A *very old* idea.'
  editor.setSelectionRange(8, 11)
  const dataTransfer = new DataTransfer()
  dataTransfer.setData('text/plain', ' fresh\r\nnew\t')
  const event = new InputEvent('beforeinput', {inputType: 'insertFromDictation', cancelable: true, dataTransfer})
  assert.equal(editor.dispatchEvent(event), false)
  assert.equal(editor.value, 'A *very  fresh*\n*new*\t idea.')
  assert.equal(editor.selectionStart, 'A *very  fresh*\n*new*\t'.length)
  editor.dispose()
})

test('pending and continued formatting wraps each nonempty dictated line and keeps the caret inside', () => {
  const {doc} = editorDOM()
  const editor = createEditor()
  editor.focus()
  function input(inputType: string, data = '') {
    const event = new InputEvent('beforeinput', {inputType, cancelable: true, data})
    assert.equal(editor.dispatchEvent(event), false)
  }
  for (const [format, mark] of [['formatItalic', '*'], ['formatBold', '**']] as const) {
    for (const mode of ['insertText', 'insertFromDictation', 'speech']) {
      for (const continued of [false, true]) {
        editor.value = ''
        editor.setSelectionRange(0)
        input(format)
        if (continued) input('insertText', 'once ')
        const phrase = 'first \r\n\r\n second'
        const expected = mark + (continued ? 'once ' : '') + 'first' + mark + ' \n\n ' + mark + 'second' + mark
        if (mode === 'speech') {
          const at = editor.selectionEnd
          editor.setReadOnly(true)
          if (continued) editor.setSelectionRange(0, at)
          else doc.getSelection().rangeCount = 0
          doc.dispatchEvent(new Event('selectionchange'))
          assert.equal(editor.insertSpeech(phrase, at, at), expected.length - mark.length)
          editor.setReadOnly(false)
        } else input(mode, phrase)
        assert.equal(editor.value, expected)
        assert.equal(editor.selectionStart, expected.length - mark.length)
        editor.undo()
        assert.equal(editor.value, continued && mode !== 'insertText' ? mark + 'once' + mark + ' ' : '')
      }
    }
  }
  editor.dispose()
})

test('pending dictation preserves automatic spaces and continues after a trailing line break', () => {
  editorDOM()
  const editor = createEditor()
  editor.value = 'Ileft'
  editor.setSelectionRange(1)
  editor.dispatchEvent(new InputEvent('beforeinput', {inputType: 'formatItalic', cancelable: true}))
  const at = editor.insertSpeech('just\r\nnow', 1, 1)
  assert.equal(editor.value, 'I *just*\n*now* left')
  assert.equal(at, 'I *just*\n*now'.length)
  editor.value = ''
  editor.dispatchEvent(new InputEvent('beforeinput', {inputType: 'formatBold', cancelable: true}))
  const next = editor.insertSpeech('one\r\n', 0, 0)
  editor.insertSpeech('two\nthree', next, next)
  assert.equal(editor.value, '**one**\n**two**\n**three**')
  editor.value = 'left'
  editor.dispatchEvent(new InputEvent('beforeinput', {inputType: 'formatItalic', cancelable: true}))
  editor.dispatchEvent(new InputEvent('beforeinput', {inputType: 'insertText', cancelable: true, data: 'I '}))
  editor.insertSpeech('just\nnow', editor.selectionEnd, editor.selectionEnd)
  assert.equal(editor.value, '*I just*\n*now* left')
  editor.dispose()
})

test('a pending phrase survives select all, typing, undo and a noncancelable edit', () => {
  editorDOM()
  const editor = createEditor()
  editor.focus()
  editor.insertText('Once upon')
  const at = editor.selectionEnd
  editor.setReadOnly(true)
  editor.setSelectionRange(0, editor.value.length)
  editor.insertText('\t')
  editor.undo()
  assert.equal(editor.dispatchEvent(new InputEvent('beforeinput', {
    inputType: 'insertText', cancelable: true, data: 'changed',
  })), false)
  const line = editor.children[0]
  assert.ok(line)
  line.textContent = 'changed'
  editor.dispatchEvent(new InputEvent('input', {inputType: 'insertCompositionText'}))
  assert.equal(editor.value, 'Once upon')
  assert.equal(editor.textContent, 'Once upon')
  editor.insertSpeech('a time', at, at)
  assert.equal(editor.value, 'Once upon a time')
  editor.setReadOnly(false)
  editor.undo()
  assert.equal(editor.value, 'Once upon')
  editor.dispose()
  assert.equal(editor.disposed, true)
})

test('dictated phrases keep punctuation and case, with spaces at both joins', () => {
  editorDOM()
  const editor = createEditor()
  const cases = [
    ['', '  Once upon a time. ', 'Once upon a time.'],
    ['Wait!', ' “Yes.”', 'Wait! “Yes.”'],
    ['New ', ' words', 'New words'],
    ['She said, “', 'Hello!”', 'She said, “Hello!”'],
    ['He said,"', 'Hello."', 'He said,"Hello."'],
    ['She heard', "'Don't go.'", "She heard 'Don't go.'"],
    ['She heard', "'Wait", "She heard 'Wait"],
    ['Simon', "'s friends' names", "Simon's friends' names"],
    ['I', "'ll go.", "I'll go."],
    ['Wait', ' ...', 'Wait...'],
    ['A (', 'word', 'A (word'],
    ['Příběh', ' pokračuje.', 'Příběh pokračuje.'],
    ['新', '年。', '新年。'],
    ['Two', '\r\nlines', 'Two\nlines'],
    ['Next\n', ' line', 'Next\nline'],
    ['Alone.', '  ', 'Alone.'],
  ] as const
  for (const [value, phrase, expected] of cases) {
    editor.value = value
    editor.insertSpeech(phrase, value.length, value.length)
    assert.equal(editor.value, expected)
  }
  editor.value = 'A bad idea.'
  editor.insertSpeech('good', 2, 5)
  assert.equal(editor.value, 'A good idea.')
  editor.value = 'A **bad** idea.'
  editor.insertSpeech('good', 4, 7)
  assert.equal(editor.value, 'A **good** idea.')
  editor.value = 'We meet'
  let at = 3
  for (const phrase of ['could', ',', 'perhaps', ',']) at = editor.insertSpeech(phrase, at, at)
  assert.equal(editor.value, 'We could, perhaps, meet')
  assert.equal(editor.selectionStart, editor.value.indexOf(', meet') + 1)
  editor.value = 'Go.'
  editor.insertSpeech('now', 2, 2)
  assert.equal(editor.value, 'Go now.')
  editor.dispose()
})

test('dictation in and beside formatted dialogue preserves Markdown runs', () => {
  editorDOM()
  const editor = createEditor()
  for (const [source, selected, expected] of [
    ['“*bad*”', 'bad', '“*good*”'],
    ['(**x**)', 'x', '(**good**)'],
    ['—*x*—', 'x', '—*good*—'],
    ['**She said “*bad*”**', 'bad', '**She said “*good*”**'],
    ['“***bad***”', 'bad', '“***good***”'],
    ['He said,\n“_bad_”', 'bad', 'He said,\n“_good_”'],
    ['“*|idea*”', '|', '“*good idea*”'],
    ['(**very|**)', '|', '(**very good**)'],
    ['—|*idea*—', '|', '—good *idea*—'],
    ['“*very*|”', '|', '“*very* good”'],
    ['An *|', '|', 'An * good'],
  ] as const) {
    editor.value = source.replace('|', '')
    const start = source.indexOf(selected)
    editor.setSelectionRange(start, start + (selected === '|' ? 0 : selected.length))
    editor.insertSpeech('good', editor.selectionStart, editor.selectionEnd)
    assert.equal(editor.value, expected, source)
  }
  editor.dispose()
})

test('dictation over a selection takes the style of its first letter and preserves each unselected run', () => {
  editorDOM()
  const editor = createEditor()
  for (const [source, selected, expected] of [
    ['I *really disliked* that idea.', 'disliked* that', 'I *really liked* idea.'],
    ['I disliked **that idea**.', 'disliked **that', 'I liked **idea**.'],
    ['I _really disliked_ **that idea**.', 'disliked_ **that', 'I _really liked_ **idea**.'],
    ['I *disliked* **that** idea.', 'disliked* **that', 'I *liked* idea.'],
    ['I **really _disliked_ that idea**.', 'disliked_ that', 'I **really _liked_ idea**.'],
    ['I *really disliked*\n~~that idea~~.', 'disliked*\n~~that', 'I *really liked* ~~idea~~.'],
  ] as const) {
    editor.value = source
    const start = source.indexOf(selected)
    const caret = editor.insertSpeech('liked', start, start + selected.length)
    assert.equal(editor.value, expected, source)
    assert.equal(caret, expected.indexOf('liked') + 'liked'.length)
    editor.undo()
    assert.equal(editor.value, source)
  }
  editor.dispose()
})

test('dictation closes and reopens emphasis on nonempty lines and keeps the caret inside', () => {
  editorDOM()
  const editor = createEditor()
  for (const [source, phrase, expected] of [
    ['I *really liked* it.', 'very\nvery', 'I *really very*\n*very| liked* it.'],
    ['I **really liked** it.', '\n\n', 'I **really** \n\n**|liked** it.'],
    ['I ***really liked*** it.', 'very\n', 'I ***really very***\n***|liked*** it.'],
  ] as const) {
    editor.value = source
    const at = source.indexOf('liked')
    const caret = editor.insertSpeech(phrase, at, at)
    assert.equal(editor.value, expected.replace('|', ''), source)
    assert.equal(caret, expected.indexOf('|'))
  }
  editor.dispose()
})

test('a dictated line break in nested emphasis leaves no visible delimiters', () => {
  editorDOM()
  const editor = createEditor()
  editor.value = '**_one_ *two three* _four_**'
  const at = editor.value.indexOf('three')
  const caret = editor.insertSpeech('new\nwords', at, at)
  const lines = editor.value.split('\n').map(line => renderLine(line).html.replace(/ data-d="[^"]*"/g, ''))
  assert.deepEqual(lines, [
    '<strong><em>one</em> <em>two new</em></strong>',
    '<strong><em>words three</em> <em>four</em></strong>',
  ])
  assert.equal(caret, editor.value.indexOf('words') + 'words'.length)
  editor.dispose()
})

test('a dictated replacement keeps highlights and links defined in other chapters', () => {
  editorDOM()
  const editor = createEditor(undefined, ['[town]: https://example.org'])
  for (const [source, expected] of [
    ['A [very old][town] map.', 'A [very new][town]\n[word][town] map.'],
    ['A ==very old== map.', 'A ==very new==\n==word== map.'],
  ] as const) {
    editor.value = source
    const start = source.indexOf('old')
    const caret = editor.insertSpeech('new\nword', start, start + 3)
    assert.equal(editor.value, expected)
    assert.equal(caret, expected.indexOf('word') + 4)
    editor.undo()
    assert.equal(editor.value, source)
  }
  editor.dispose()
})

test('dictation keeps hyphenated compounds together at either edge', () => {
  editorDOM()
  const editor = createEditor()
  for (const hyphen of ['‑', '‐', '-']) {
    editor.value = 'well' + hyphen + 'known'
    editor.insertSpeech('little', 0, 4)
    assert.equal(editor.value, 'little' + hyphen + 'known')
    editor.insertSpeech('used', 7, editor.value.length)
    assert.equal(editor.value, 'little' + hyphen + 'used')
    assert.equal(countWords(editor.value), 1)
    editor.value = 'well' + hyphen
    editor.insertSpeech('known', 5, 5)
    assert.equal(editor.value, 'well' + hyphen + 'known')
  }
  editor.dispose()
})

test('word connectors cross only the formatting delimiters hidden by the editor', () => {
  assert.deepEqual(words("*Simon*'s **well**-**known** _O_’Neil"), ["Simon's", 'well-known', 'O’Neil'])
  assert.deepEqual(words("~~one‑~~off well*‐known* **_Simon_**’s"), ['one‑off', 'well‐known', 'Simon’s'])
  assert.deepEqual(words("Simon*'s\nwell-*known\n`*Simon*'s`"), ['Simon', 's', 'well', 'known', 'Simon', 's'])
})

test('dictation keeps word-internal apostrophes attached at either edge', () => {
  editorDOM()
  const editor = createEditor()
  for (const apostrophe of ["'", '’']) {
    editor.value = 'Simon' + apostrophe + 's notebook'
    editor.insertSpeech('Peter', 0, 5)
    assert.equal(editor.value, 'Peter' + apostrophe + 's notebook')
    editor.value = 'O' + apostrophe + 'Neil'
    editor.insertSpeech('Brien', 2, 6)
    assert.equal(editor.value, 'O' + apostrophe + 'Brien')
    editor.value = '*O*' + apostrophe + 'Neil'
    editor.insertSpeech('Brien', 4, 8)
    assert.equal(editor.value, '*O*' + apostrophe + 'Brien')
    editor.value = "'Simon" + apostrophe + "s notebook'"
    editor.insertSpeech('Peter', 1, 6)
    assert.equal(editor.value, "'Peter" + apostrophe + "s notebook'")
  }
  editor.dispose()
})

test('dictation distinguishes a closing dialogue quote after a comma from an opening one', () => {
  editorDOM()
  const editor = createEditor()
  for (const [open, close] of [['"', '"'], ["'", "'"], ['“', '”'], ['„', '“'], ['‚', '‘']] as const) {
    const dialogue = open + 'Hello,' + close
    editor.value = dialogue
    editor.insertSpeech('he said.', dialogue.length, dialogue.length)
    assert.equal(editor.value, dialogue + ' he said.')
    editor.value = 'He said, ' + open
    editor.insertSpeech('Hello.' + close, editor.value.length, editor.value.length)
    assert.equal(editor.value, 'He said, ' + open + 'Hello.' + close)
  }
  editor.dispose()
})

test('straight, curly and Czech quotes hug replacements but stay separated from adjacent words', () => {
  editorDOM()
  const editor = createEditor()
  for (const [open, close] of [['"', '"'], ["'", "'"], ['‘', '’'], ['„', '“'], ['‚', '‘']] as const) {
    editor.value = open + 'bad' + close
    editor.insertSpeech('good', 1, 4)
    assert.equal(editor.value, open + 'good' + close)
    editor.insertSpeech('again', editor.value.length, editor.value.length)
    assert.equal(editor.value, open + 'good' + close + ' again')
  }
  editor.dispose()
})

// A single plain text node exercises the editor's native input fallback.
// Programmatic edits and clipboard events use its normal text model.
function writer(t: TestContext, beforeEdit?: () => void) {
  class TextNode { data = '' }
  class Control extends EventTarget {
    dataset: Record<string,string> = {}
    classList = {contains: () => false, toggle() {}}
    children = []
    childNodes = [new TextNode()]
    innerHTML = ''
    append(text: string) { this.innerHTML += text }
    set textContent(data: string) { this.childNodes = [Object.assign(new TextNode(), {data})] }
    replaceChildren() {}
    querySelectorAll() { return [] }
    setAttribute() {}
    focus() {}
  }
  class EditEvent extends Event {
    constructor(type: string, init: InputEventInit) {
      super(type, init)
      Object.assign(this, {inputType: init.inputType, data: init.data, isComposing: init.isComposing})
    }
  }
  const document = Object.assign(new EventTarget(), {
    createElement: () => new Control(), createDocumentFragment: () => new Control(), getSelection: () => null,
  })
  for (const [key, value] of Object.entries({document, Text: TextNode, InputEvent: EditEvent, HTMLInputElement: Control})) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {value, configurable: true})
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key) })
  }
  // The DOM tests exercise sanitization with a browser DOM.
  Object.assign(purify, {sanitize: (html: string) => html})
  const entry = blankEntry('2026-12-21'), editor = createEditor(undefined, [], beforeEdit, undefined, () => entry)
  editor.addEventListener('input', ev => recordEdit(entry, editor.value, 1, 0, ev.inputType, ev.data, editor.selectionBeforeInput))
  function transfer(action: string, data = new Map<string,string>(), target: EventTarget = editor) {
    const clipboard = {getData: (type: string) => data.get(type) ?? '', setData: (type: string, text: string) => data.set(type, text)}
    target.dispatchEvent(Object.assign(new Event(action, {cancelable: true}), {clipboardData: clipboard, dataTransfer: clipboard}))
    return data
  }
  const external = (text: string, action = 'paste') => transfer(action, new Map([['text/plain', text]]))
  return {editor, entry, transfer, external, Control}
}

test('typed and dictated replacements use the selection before native input', t => {
  const {editor, entry, external} = writer(t)
  external('word '.repeat(750))
  for (const [i, inputType] of ['insertText', 'insertFromDictation'].entries()) {
    editor.setSelectionRange(0, 4)
    const data = i ? 'said' : 'made'
    editor.dispatchEvent(new InputEvent('beforeinput', {inputType, data}))
    editor.textContent = data + editor.value.slice(4)
    editor.dispatchEvent(new InputEvent('input', {inputType, data}))
    assert.equal(dailyCount(entry), 1, inputType)
    assert.deepEqual(entry.origins?.[0], [0, 4, i ? 'dictated' : 'typed', entry.date])
  }
  editor.setSelectionRange(0, 4)
  editor.insertText('said')
  assert.equal(dailyCount(entry), 1)
  assert.deepEqual(entry.origins?.[0], [0, 4, 'typed', entry.date])
})

test('speech replaces its reserved range while typing is locked and the selection has moved', t => {
  const {editor, entry, external} = writer(t)
  external('word '.repeat(100))
  editor.setReadOnly(true)
  editor.setSelectionRange(0, editor.value.length)
  editor.insertSpeech("**Simon**'s", 0, 4)
  assert.equal(editor.value, "**Simon**'s " + 'word '.repeat(99))
  assert.equal(dailyCount(entry), 1)
  editor.readOnly = false
  editor.insertText(' notebook')
  assert.equal(dailyCount(entry), 2)
})

test('formatted possessives count as single words at the paste cutoff', t => {
  const {entry, external} = writer(t)
  external("**Simon**'s ".repeat(99))
  assert.equal(dailyCount(entry), 99)
  external("**Simon**'s ".repeat(100))
  assert.equal(dailyCount(entry), 99)
})

test('the first keystroke after a new day targets a fresh editor range', t => {
  const {editor} = writer(t, () => {
    editor.value = 'Today '
    editor.setSelectionRange(editor.value.length)
  })
  editor.value = 'Yesterday'
  editor.setSelectionRange(0, editor.value.length)
  const ev = new InputEvent('beforeinput', {inputType:'insertText', data:'a', cancelable:true})
  editor.dispatchEvent(ev)
  assert.ok(ev.defaultPrevented)
  assert.equal(editor.value, 'Today a')
  assert.equal(editor.selectionBeforeInput?.start, 6)
})

test('multi-line dictation keeps the replacement supplied through dataTransfer', t => {
  const {editor, entry, external} = writer(t)
  external('word\n' + 'word '.repeat(99))
  editor.setSelectionRange(0, 'word\nword'.length)
  const dataTransfer = {getData:(type: string) => type === 'text/plain' ? 'new phrase' : ''}
  const event = new InputEvent('beforeinput', {inputType:'insertFromDictation', cancelable:true})
  editor.dispatchEvent(Object.assign(event, {dataTransfer}))
  assert.equal(editor.value, 'new phrase ' + 'word '.repeat(98))
  assert.equal(dailyCount(entry), 2)
})

test('an IME replacement counts the committed words once', t => {
  const {editor, entry, external} = writer(t)
  external('word '.repeat(100))
  editor.setSelectionRange(0, 4)
  editor.dispatchEvent(new Event('compositionstart'))
  for (const data of ['first draft candidate', 'final']) {
    editor.textContent = data + ' ' + 'word '.repeat(99)
    editor.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', isComposing:true, data}))
  }
  editor.dispatchEvent(new Event('compositionend'))
  assert.equal(dailyCount(entry), 1)
})

test('short cuts, copies and drops from Wordhoard cannot turn a bulk paste into a goal', t => {
  const {editor, entry, transfer, external} = writer(t)
  const text = 'word '.repeat(750)
  external(text)
  for (let i = 0; i < 10; i++) {
    editor.setSelectionRange(0, 'word '.length * 75)
    transfer('paste', transfer('cut'))
  }
  assert.equal(entry.text, text)
  assert.equal(dailyCount(entry), 0)
  editor.setSelectionRange(0, 5)
  const copied = transfer('copy')
  assert.equal(copied.get('text/plain'), 'word ')
  assert.equal(copied.get('text/html')?.trimEnd(), '<p dir="auto">word </p>')
  editor.setSelectionRange(0)
  transfer('paste', copied)
  transfer('drop', copied)
  assert.equal(dailyCount(entry), 0)
  for (const action of ['paste', 'drop']) {
    external('outside '.repeat(99), action)
    external('outside '.repeat(100), action)
  }
  assert.equal(dailyCount(entry), 198)
})

test('a native paste delivered through beforeinput keeps the clipboard origins', t => {
  const {editor, entry, transfer} = writer(t)
  editor.insertText('rain')
  editor.setSelectionRange(0, 4)
  const data = transfer('cut')
  const dataTransfer = {getData:(type: string) => data.get(type) ?? ''}
  const event = new InputEvent('beforeinput', {inputType:'insertFromPaste', cancelable:true})
  editor.dispatchEvent(Object.assign(event, {dataTransfer}))
  assert.ok(event.defaultPrevented)
  assert.equal(entry.text, 'rain')
  assert.deepEqual(entry.origins, [[0, 4, 'typed', entry.date]])
})

test('copying and dragging from past writing also preserves the source', t => {
  const {entry, transfer} = writer(t)
  installClipboard()
  const text = 'past writing '
  const element = {nodeType:1, closest: (selector: string) => selector.includes('.prose') ? element : null, matches: () => false}
  const range = {commonAncestorContainer:element, cloneContents: () => text}
  const selection = {rangeCount:1, getRangeAt: () => range, toString: () => text}
  Object.assign(document, {getSelection: () => selection})
  const copy = transfer('copy', undefined, document)
  const drag = transfer('dragstart', new Map([['text/plain', text]]), document)
  Object.assign(document, {getSelection: () => null})
  transfer('paste', copy)
  transfer('drop', drag)
  assert.equal(entry.text, text.repeat(2))
  assert.equal(dailyCount(entry), 0)
})

test('copies and cuts from a title field retain their source in the editor', t => {
  const {editor, entry, transfer, Control} = writer(t)
  installClipboard()
  const field = Object.assign(new Control(), {
    selectionStart:0, selectionEnd:6, value:'First draft',
    setRangeText(text:string, start:number, end:number){this.value = this.value.slice(0,start) + text + this.value.slice(end)}
  })
  Object.assign(document, {activeElement:field})
  const copied = transfer('copy', undefined, document)
  assert.equal(field.value, 'First draft')
  const cut = transfer('cut', undefined, document)
  assert.equal(field.value, 'draft')
  Object.assign(document, {activeElement:null})
  transfer('paste', copied)
  transfer('paste', cut)
  assert.equal(editor.value, 'First First ')
  assert.equal(dailyCount(entry), 0)
})

test('Enter balances spans while chapter splits move back to the paragraph start', () => {
  for (const [marked, left, right] of [
    ['She said *never again,| not ever*', 'She said *never again,*', ' *not ever*'],
    ['**very *bo|ld***', '**very *bo***', '***ld***'],
    ['*|word*', '', '*word*'],
    ['*word|*', '*word*', ''],
    ['one\n==a |b==\nthree', 'one\n==a== ', '==b==\nthree'],
    ['a [pin|e](https://example.org)', 'a [pin](https://example.org)', '[e](https://example.org)'],
  ] as const) {
    const text = marked.replace('|', ''), at = marked.indexOf('|')
    const intro = 'Opening.\n\n'
    assert.deepEqual(splitMarkdown(intro + text, intro.length + at), [intro, text])
    assert.deepEqual(editMarkdown(text, at, at, '\n'), {text: left + '\n' + right, caret: left.length + 1})
  }
})

test('cut, delete, type and paste across a style boundary retain both surviving sides', () => {
  const text = 'a *word* b'
  assert.equal(editMarkdown(text, 0, 5, '').text, '*rd* b')
  assert.equal(editMarkdown(text, 5, text.length, '').text, 'a *wo*')
  assert.equal(editMarkdown(text, 0, 5, '**new**').text, '**new***rd* b')
  assert.equal(editMarkdown(text, 4, 6, 'x').text, 'a *wxd* b')
  const multi = 'first *italic end*\nnext line', at = multi.indexOf(' end'), end = multi.indexOf(' line')
  assert.equal(editMarkdown(multi, at, end, '').text, 'first *italic* line')
  assert.equal(editMarkdown(multi, at, end, 'X').text, 'first *italic*X line')
  assert.equal(editMarkdown(multi, at, end, 'X\nY').text, 'first *italic*X\nY line')
})

test('joining equivalent runs merges delimiters and places the caret inside', () => {
  assert.deepEqual(editMarkdown('a *b*\n*c* d', 5, 6, ''), {text: 'a *bc* d', caret: 4})
  for (const d of ['*', '**', '***', '_', '~~', '==', '`']) {
    const a = d+'a'+d, b = d+'b'+d
    assert.deepEqual(editMarkdown(a+' '+b, a.length, a.length + 1, ''), {text: d+'ab'+d, caret: d.length + 1})
  }
})

test('toggle within a style, across mixed formatting, and at a triple-star boundary', () => {
  for (const [input, word, mark, expected] of [
    ['**very bold** text', 'bold', '*', '**very *bold*** text'],
    ['*very bold* text', 'bold', '**', '*very **bold*** text'],
    ['**very bold**', 'very', '*', '***very* bold**'],
    ['*very bold*', 'very', '**', '***very** bold*'],
    ['*a b c*', 'b', '*', '*a* b *c*'],
    ['_a b c_', 'b', '*', '_a_ b _c_'],
    ['a *b* c', 'a *b* c', '*', '*a b c*'],
    ['one\ntwo', 'one\ntwo', '==', '==one==\n==two=='],
  ] as const) {
    const pos = input.indexOf(word)
    const result = formatMarkdown(input, pos, pos + word.length, mark)
    assert.equal(result.text, expected)
    for (const line of expected.split('\n')) {
      const html = renderLine(line).html
      assert.equal(markdown(html), line)
      assert.doesNotMatch(html.replace(/<[^>]+>/g, ''), /[*_=]/)
    }
  }
  const typed = editMarkdown('**bold**', 6, 6, 'x', ['**','*'])
  assert.deepEqual(typed, {text: '**bold*x***', caret: 8})
  assert.equal(renderLine(typed.text).html, '<strong data-d="**">bold<em data-d="*">x</em></strong>')
})

test('partial clipboard ranges have balanced Markdown and clean plain text', () => {
  const source = 'a *word* b'
  const copied = balancedRange(source, 0, 5)
  assert.equal(copied, 'a *wo*')
  assert.equal(plainText(copied), 'a wo')
  assert.equal(balancedRange(source, 5, source.length), '*rd* b')
  assert.equal(balancedRange('*first*\n**second**', 3, 12), '*rst*\n**se**')
})

test('partial toggles keep intraword emphasis and split nested styles readable', () => {
  for (const [text, mark, expected] of [
    ['***a b c***', '*', '__*a* b *c*__'],
    ['_abc_', '*', '*a*b*c*'],
    ['__abc__', '**', '**a**b**c**'],
  ] as const) {
    const at = text.indexOf('b'), result = formatMarkdown(text, at, at + 1, mark)
    assert.equal(result.text, expected)
    assert.equal(plainText(expected), plainText(text))
    assert.equal(result.text.slice(result.start, result.end), 'b')
  }
})

test('links wrap mixed content once and keep the destination independently editable', () => {
  const source = 'the *sea* here'
  const result = formatMarkdown(source, 0, 9, '](https://example.org)')
  assert.equal(result.text, '[the *sea*](https://example.org) here')
  const at = result.text.indexOf('example')
  assert.equal(editMarkdown(result.text, at, at + 7, 'other').text, '[the *sea*](https://other.org) here')
  assert.equal(balancedRange(result.text, 2, 7), '[he *s*](https://example.org)')
  assert.equal(plainText(result.text), 'the sea here')
  const html = renderLine(result.text).html
  assert.match(html, /class="link" role="link">the <em data-d="\*">sea<\/em>/)
  assert.match(html, /class="mk url">\(https:\/\/example.org\)/)
  assert.doesNotMatch(html, /<a\b|href=/)
  assert.doesNotMatch(renderLine('[no](javascript:alert(1))').html, /class="link"|href=/)
})

test('revision marks, notes, tasks, lower headings, tables and fences use editor markup', () => {
  assert.equal(renderLine('==*revise*==').html, '<mark data-d="=="><em data-d="*">revise</em></mark>')
  assert.equal(renderLine('word[^1][^2]').html, 'word<sup data-d="[^">1</sup><sup data-d="[^">2</sup>')
  assert.equal(renderLine('[^1]: Note').kind, 'ln note')
  assert.match(renderLine('- [ ] Draft').html, /<input type="checkbox"/)
  assert.match(renderLine('- [x] Draft').html, /data-source="- \[x\]" checked/)
  assert.equal(renderLine('- [X] Finished').kind, 'ln task done')
  for (const n of [4,5,6]) {
    const line = renderLine('#'.repeat(n) + ' Subhead')
    assert.equal(line.kind, 'ln h' + n)
    assert.equal(line.html, '<span class="mk">' + '#'.repeat(n) + ' </span>Subhead')
  }
  assert.equal(renderLine('```ts').kind, 'ln fence')
  assert.equal(renderLine('==literal== *code* &', 'code').html, '==literal== *code* &amp;')
  assert.match(renderLine('| a | *b* |').html, /class="pipe"/)
  const sample = '```ts\n*x*\n```\n*x*'
  assert.equal(plainText(sample).trim(), '*x*\nx')
  assert.equal(plainText(sample.slice(5)).trim(), 'x\n*x*')
  assert.equal(formatMarkdown(sample, 6, 9, '**').text, sample)
  assert.equal(plainText('Name | Room\n--- | ---\nAda | 1'), 'Name Room\n\nAda 1')
})

test('formatting through an existing span keeps its delimiters properly nested', () => {
  for (const [text, mark] of [['a **bold** b', '*'], ['a *bold* b', '**']] as const) {
    const start = text.indexOf('o'), end = text.indexOf('d')
    for (const result of [formatMarkdown(text, 0, end, mark), formatMarkdown(text, start, text.length, mark)]) {
      assert.equal(plainText(result.text), 'a bold b')
      const html = renderLine(result.text).html.replace(/ data-d="[^"]*"/g, '')
      assert.match(html, /<strong>b?<em>|<em>b?<strong>/)
    }
  }
})

test('replacement typing leaves the caret in the surviving style', () => {
  assert.deepEqual(editMarkdown('*word*', 1, 5, 'b'), {text:'*b*', caret:2})
  assert.deepEqual(editMarkdown('**very *bold***', 8, 12, 'b'), {text:'**very *b***', caret:9})
  assert.deepEqual(editMarkdown('[word](https://example.org)', 1, 5, 'b'), {text:'[b](https://example.org)', caret:2})
  const blank = 'a [](https://example.org) b'
  assert.equal(editMarkdown(blank, blank.length - 1, blank.length, '').text, blank.slice(0, -1))
})

test('a partial code block stays literal on the clipboard and in split chapters', () => {
  const text = 'start\n````js\n*not italic*\n````\nend'
  const at = text.indexOf('italic')
  const copied = balancedRange(text, text.indexOf('*'), at + 7)
  assert.equal(copied, '````js\n*not italic*\n````')
  assert.equal(plainText(copied), '*not italic*')
  assert.deepEqual(splitMarkdown(text, at), ['', text])
  assert.equal(editMarkdown(text, 3, at, '').text, 'sta\n````js\nitalic*\n````\nend')
})
