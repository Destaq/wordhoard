import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { createEditor, plainText, renderLine, splitMarkdown, type Editor } from '../src/editor.ts'
import { combineChapters, markdown, htmlDocument, renderMarkdown } from '../src/markdown.ts'
import { countWords } from '../src/journal.ts'
import { isRecord } from '../src/types.ts'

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
    assert.equal(ed.querySelector(tag)?.textContent, 'brown')
  }
  ed.value = '_one_ and _more_'
  select(ed, ' and ')
  type(ed, 'X')
  assert.equal(ed.value, '*one*X*more*')
  assert.equal(ed.textContent, 'oneXmore')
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
    sel.setBaseAndExtent(a.node, a.offset, b.node, b.offset)
    type(ed, 'x')
    assert.ok(ed.value.startsWith(left) && ed.value.endsWith(right), line + ' became ' + ed.value)
    if (a.node === b.node && a.node instanceof Text && Math.min(a.offset, b.offset) > 0 &&
        Math.max(a.offset, b.offset) < a.node.length) {
      assert.equal(ed.value, line.slice(0, Math.min(a.source, b.source)) + 'x' +
        line.slice(Math.max(a.source, b.source)), line)
    }
  }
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
    const expected = left + wrap(a, 'alpha') + ' ' + add + ' ' + wrap(b, 'delta') + right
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
    assert.equal(ed.querySelector('.link'), null)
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
  assert.equal(ed.querySelector('.link'), null)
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
