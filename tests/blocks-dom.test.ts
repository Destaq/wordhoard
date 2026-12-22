import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { wordContent } from '../src/docx-content.ts'
import { createEditor, type Editor } from '../src/editor.ts'
import { splitPoint } from '../src/blocks.ts'
import { countWords } from '../src/journal.ts'
import { markdown, htmlDocument } from '../src/markdown.ts'

Object.defineProperty(navigator, 'platform', {value:'MacIntel', configurable:true})

function editor(t: TestContext, source: string) {
  const ed = createEditor()
  ed.value = source
  document.body.append(ed)
  ed.focus()
  t.after(() => { ed.dispose(); ed.remove() })
  return ed
}

function bold(ed: Editor) {
  document.getSelection()?.selectAllChildren(ed)
  ed.dispatchEvent(new KeyboardEvent('keydown', {key:'b', metaKey:true, cancelable:true}))
}

test('bold and checkbox activation retain the entire quoted task marker', t => {
  const ed = editor(t, '> - [x] Explore France')
  bold(ed)
  assert.equal(ed.value, '> - [x] **Explore France**')
  assert.equal(countWords(ed.value), 2)
  assert.equal(ed.querySelector('strong')?.textContent, 'Explore France')
  const box = ed.querySelector('input')
  assert.ok(box?.checked)
  box.click()
  assert.equal(ed.value, '> - [ ] **Explore France**')
  assert.equal(countWords(ed.value), 2)
  ed.undo()
  assert.equal(ed.value, '> - [x] **Explore France**')
})

test('a list fence keeps its contents literal and stops at its own closing line', t => {
  const ed = editor(t, '')
  for (const prefix of ['', '> ']) {
    const code = ['- ```js', '  *example*', '  - [x] Code', '  ```'].map(s => prefix + s).join('\n')
    ed.value = code + '\n\nNext paragraph'
    bold(ed)
    assert.equal(ed.value, code + '\n\n**Next paragraph**')
    assert.equal(ed.querySelectorAll('.code').length, 2)
    assert.ok(!ed.querySelector('em, input'))
    assert.equal(ed.querySelector('strong')?.textContent, 'Next paragraph')
  }
})

test('an indented code sample gains a real task only when it becomes part of a list', t => {
  const row = '    - [x] **example**'
  const ed = editor(t, row)
  assert.ok(!ed.querySelector('input, strong'))
  assert.ok(ed.firstElementChild?.classList.contains('code'))
  bold(ed)
  assert.equal(ed.value, row)
  ed.setSelectionRange(0)
  ed.insertText('- List\n')
  assert.ok(ed.querySelector('input')?.checked)
  assert.equal(ed.querySelector('strong')?.textContent, 'example')
  ed.undo()
  assert.equal(ed.value, row)
  assert.ok(!ed.querySelector('input, strong'))
})

test('only tasks in the document parse get controls in the editor, reader and HTML', t => {
  const ed = editor(t, '')
  const states = (node: ParentNode) => Array.from(node.querySelectorAll('input'), input => input.checked)
  const parser = new DOMParser()
  const lazyQuote = '> - [ ] *First*\n    continuation\n> # Title\n>\n> '
  for (const container of ['', '> ', '> > ', '- ', '> 1. ', lazyQuote]) {
    for (const marker of ['- [x] Done', '+ [ ] Open', '2. [X] Read', '- [ ]', '    - [ ] Code']) {
      ed.value = container + marker
      const read = states(parser.parseFromString(markdown(ed.value), 'text/html'))
      assert.deepEqual(states(ed), read, ed.value)
      assert.deepEqual(states(parser.parseFromString(htmlDocument('Chapter', ed.value), 'text/html')), read, ed.value)
    }
  }
})

test('a quoted span keeps its formatting across physical lines', t => {
  const ed = editor(t, '> **Before\n> after\n> end**')
  const text = Array.from(ed.querySelectorAll('strong'), el => el.textContent)
  assert.deepEqual(text, ['Before', 'after', 'end'])
  const article = new DOMParser().parseFromString(markdown(ed.value), 'text/html')
  assert.equal(article.querySelector('strong')?.textContent, text.join(''))
})

test('an indented divider after a completed span starts a new scene and list', t => {
  const ed = editor(t, '')
  for (const before of ['*Before*', '[Before](https://example.org)', '**Before**  ']) {
    const source = before + '\n  ⁂\n3. Three\n4. Four'
    ed.value = source
    assert.equal(countWords(source), 3, source)
    const body = new DOMParser().parseFromString(markdown(source), 'text/html').body
    assert.deepEqual([...body.children].map(el => el.localName), ['p', 'hr', 'ol'])
    assert.deepEqual(wordContent(source).chapters[0]?.blocks.map(b => b.kind), ['body', 'break', 'list', 'list'])
    ed.setSelectionRange(source.length)
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertParagraph', cancelable:true}))
    assert.equal(ed.value, source + '\n5. ')
    assert.equal(countWords(ed.value), 3)
  }
})

test('nested, loose list items keep their exact prefixes through formatting and undo', t => {
  const source = '- [x] First\n  - [ ] Second\n\n  Continued\n\n- [X] Third\n\nLast'
  const ed = editor(t, source)
  bold(ed)
  assert.equal(ed.value, source.replace(/First|Second|Continued|Third|Last/g, word => '**' + word + '**'))
  assert.deepEqual(Array.from(ed.querySelectorAll('input'), box => box.checked), [true, false, true])
  ed.undo()
  assert.equal(ed.value, source)
})

test('splits skip fences and their containers, including the closing line', () => {
  const intro = 'Intro.\n\n', before = intro + 'Example.\n\n'
  for (const code of ['> ~~~\n> Hello world\n> ~~~', '- ```js\n  Hello world\n  ```', '~~~\n~~~', '~~~\n\nHello world']) {
    const source = before + code + '\n\nAfter.'
    for (let i = 1; i < code.length; i++)
      assert.equal(splitPoint(source, before.length + i), intro.length, source)
    if (code.endsWith('world')) continue
    const end = before.length + code.length
    assert.equal(splitPoint(source, end), intro.length)
    assert.equal(splitPoint(source, end + 3), end + 2)
  }
  const continued = before + '- Example\n\n    ~~~\n    Hello world\n    ~~~'
  assert.equal(splitPoint(continued, continued.indexOf('world')), intro.length)
})

test('splits go back to the last normal paragraph before code, continuations or definitions', () => {
  const before = 'First.\n\n'
  for (const prefix of ['\n', '[^1]: Source.\n\n', '[map]: https://example.org\n\n']) {
    assert.equal(splitPoint(prefix + 'First [map][^1].', prefix.length), 0)
  }
  for (const tail of ['\n\tAfter.', '\n    After.', '\nContinuation.',
    '\n\n- List\n\n  Continued.', '\n\n    Code', '\n\n# Heading', '\n\n> Quote.',
    '\n\n[^1]: Footnote.', '\n\n[map]: https://example.org']) {
    const paragraph = 'Before.' + tail
    assert.equal(splitPoint(paragraph, paragraph.length), 0, tail)
    const source = before + paragraph + '\n\nNext.'
    const point = splitPoint(source, before.length + paragraph.length)
    assert.equal(point, before.length, tail)
    const next = source.indexOf('Next.')
    assert.equal(splitPoint(source, next), next)
  }
})
