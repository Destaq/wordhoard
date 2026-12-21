import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { createEditor, splitMarkdown } from '../src/editor.ts'
import { combineChapters, htmlDocument, markdown } from '../src/markdown.ts'
import { bookDefinitions, chapterMarkdown, pasteReferences, withDefinitions } from '../src/references.ts'

function read(source: string | string[]) {
  const article = document.createElement('article')
  article.innerHTML = markdown(source)
  return article
}

function editor(t: TestContext, source: string) {
  const ed = createEditor()
  ed.value = source
  document.body.append(ed)
  t.after(() => { ed.dispose(); ed.remove() })
  ed.focus()
  return ed
}

test('splitting after a footnote preserves its definition for the standalone chapter export', t => {
  const ed = editor(t, 'He ran[^rain].\n\nShe waited.\n\n[^rain]: In *May*.')
  ed.setSelectionRange(ed.value.indexOf('She'))
  const [left, right] = splitMarkdown(ed.value, ed.selectionStart)
  const chapter = read(chapterMarkdown([left, right], 0))
  assert.equal(chapter.querySelector('sup')?.textContent, '1')
  assert.equal(chapter.querySelector('.footnotes em')?.textContent, 'May')
  assert.ok(left.includes('[^rain]: In *May*.'))
  assert.doesNotMatch(right, /rain/)
  const joined = combineChapters([left, right])
  assert.equal(read(joined).querySelector('sup')?.textContent, '1')
  assert.equal(read(joined).querySelectorAll('.footnotes li').length, 1)
})

test('chapter splits keep shared notes and ignore references in code and escapes', t => {
  const ed = editor(t, 'A[^shared].\n\n[^one]: First.\n\n`[^one]` and \\[^one].\n\nB[^shared][^one].\n\n[^shared]: Both.')
  ed.setSelectionRange(ed.value.indexOf('B['))
  const [left, right] = splitMarkdown(ed.value, ed.selectionStart)
  assert.ok(left.includes('`[^one]` and \\[^one].'))
  assert.ok(!left.includes('[^one]:') && right.includes('[^one]: First.'))
  const chapters = [left, right]
  assert.equal(read(chapterMarkdown(chapters, 0)).querySelectorAll('sup').length, 1)
  assert.equal(read(chapterMarkdown(chapters, 1)).querySelector('.footnotes')?.textContent, 'Both.First.')
})

test('combined Markdown resolves each chapter’s own reference links', () => {
  const chapters = ['north', 'south'].map(side =>
    '[*Map*][place], [Place][] and [place].\n\n`[Map][place]`\n\n[PLACE]: https://example.org/' + side)
  const links = (article: Element) => Array.from(article.querySelectorAll('a'), a => [a.innerHTML, a.href])
  const preview = links(read(chapters))
  assert.equal(preview.length, 6)
  const combined = read(combineChapters(chapters))
  assert.deepEqual(links(combined), preview)
  assert.deepEqual(Array.from(combined.querySelectorAll('code'), c => c.textContent), ['[Map][place]', '[Map][place]'])
})

test('a split carries several notes and their links across a task list', t => {
  const ed = editor(t, '- [x] Done[^first][^second].\n\nNext.\n\n' +
    '[^first]: Here is [the map][place].\n[^second]: Also[^third].\n[^third]: Last.\n\n' +
    '[place]: https://example.org/north')
  ed.setSelectionRange(ed.value.indexOf('Next'))
  const [left, right] = splitMarkdown(ed.value, ed.selectionStart)
  const chapter = read(chapterMarkdown([left, right], 0))
  assert.ok(chapter.querySelector('input')?.checked)
  assert.equal(chapter.querySelectorAll('.footnotes li').length, 3)
  assert.equal(chapter.querySelector('a')?.href, 'https://example.org/north')
  assert.doesNotMatch(right, /\[|https:/)
})

test('a link shared with an unreferenced endnote remains usable on both sides', t => {
  const ed = editor(t, 'First [map].\n\nNext.\n\n[^extra]: Also [map].\n\n[map]: https://example.org/north')
  ed.setSelectionRange(ed.value.indexOf('Next'))
  const chapters = splitMarkdown(ed.value, ed.selectionStart)
  for (const i of [0, 1])
    assert.equal(read(chapterMarkdown(chapters, i)).querySelector('a')?.href, 'https://example.org/north')
})

test('the first book definition resolves missing labels and extra cells cannot shift later links', () => {
  const chapters = ['[Map][place]\n\n[place]: https://example.org/north',
    'A\n|---|\n0 | [ignored]\n[Map][place]\n\n[place]: https://example.org/south',
    'Literal [place] and [ref-1].']
  const joined = combineChapters(chapters)
  assert.ok(joined.includes('0 | [ignored]\n'))
  const article = read(joined)
  assert.deepEqual(Array.from(article.querySelectorAll('a'), a => a.href),
    ['https://example.org/north', 'https://example.org/south', 'https://example.org/north'])
  assert.equal(article.lastElementChild?.textContent, 'Literal place and [ref-1].')
})

test('shared notes keep a single number when chapters are combined', () => {
  const joined = combineChapters(['North[^place].\n\n[^place]: First.', 'South[^place].'])
  assert.deepEqual(Array.from(read(joined).querySelectorAll('sup'), sup => sup.textContent), ['1', '1'])
  assert.equal(read(joined).querySelectorAll('.footnotes li').length, 1)
})

test('later chapters supply definitions to reading, HTML and Markdown exports', () => {
  const chapters = ['## One\n\nSee [map] in the city[^date].', '## Two\n\nLater.\n\n' +
    '[map]: https://example.org/map\n[^date]: In *May*, see [London][city].',
    '## Three\n\n[city]: https://example.org/london']
  const html = new DOMParser().parseFromString(htmlDocument('Book', chapters), 'text/html')
  for (const root of [read(chapters), html.body, read(combineChapters(chapters))]) {
    assert.deepEqual(Array.from(root.querySelectorAll('a'), a => a.href),
      ['https://example.org/map', 'https://example.org/london'])
    assert.equal(root.querySelector('sup')?.textContent, '1')
    assert.equal(root.querySelectorAll('.footnotes li').length, 1)
    assert.equal(root.querySelector('.footnotes em')?.textContent, 'May')
  }
})

test('a fragment carries only the definitions it uses, including links in shared footnotes', () => {
  const definitions = bookDefinitions([
    '[map]: https://example.org/map\n[^date]: In *May*, see [London][city].',
    '[city]: https://example.org/london\n\n[extra]: https://example.org/unrelated\n[^extra]: Unrelated.',
  ])
  const raw = 'See [Map] in the city[^date].'
  const source = withDefinitions(raw, definitions)
  assert.ok(source.startsWith(raw))
  assert.doesNotMatch(source, /extra|unrelated/i)
  assert.equal(withDefinitions(source, definitions), source)
  assert.deepEqual(Array.from(read(source).querySelectorAll('a'), a => a.href),
    ['https://example.org/map', 'https://example.org/london'])
  assert.equal(withDefinitions('[London][city]', definitions), '[London][city]\n\n[city]: https://example.org/london')
  assert.equal(withDefinitions('`[map]` and \\[map] or [missing]', definitions), '`[map]` and \\[map] or [missing]')
})

test('a split keeps conflicting local notes and links with their uses, including nested links', () => {
  const first = 'Paris[^1]. [Map][city].\n\n[^1]: Old city.\n\n[city]: https://example.org/paris'
  const source = 'London[^1]. [Map][city].\n\nNext paragraph. `[^1] [city]`\n\n' +
    '[^1]: New city. See [city].\n\n[city]: https://example.org/london'
  const [left, right] = splitMarkdown(source, source.indexOf('Next'), [first])
  assert.ok(left.includes('[^1]: New city.'))
  assert.ok(left.includes('[city]: https://example.org/london'))
  assert.equal(right.trim(), 'Next paragraph. `[^1] [city]`')
  const chapters = [first, left, right]
  for (const article of [read(chapterMarkdown(chapters, 1)), read(left)]) {
    assert.equal(article.querySelector('.footnotes')?.textContent, 'New city. See city.')
    assert.deepEqual([...article.querySelectorAll('a')].map(a => a.href), Array(2).fill('https://example.org/london'))
  }
  for (const book of [read(chapters), read(combineChapters(chapters))]) {
    assert.deepEqual([...book.querySelectorAll('sup')].map(s => s.textContent), ['1', '2'])
    assert.equal(book.querySelector('.footnotes')?.textContent, 'Old city.New city. See city.')
  }
})

test('internal paste keeps footnotes and nested links at the end in one undo step', t => {
  const body = 'The city[^map].'
  const defs = '[^map]: Prague. See [city].\n\n[city]: https://example.org/prague'
  const ed = editor(t, body + '\n\n' + defs + '\n\n[^unused]: Other note.')
  ed.setSelectionRange(0, body.length)
  const clipboardData = new DataTransfer()
  ed.dispatchEvent(new ClipboardEvent('copy', {clipboardData, cancelable:true}))
  assert.deepEqual([...clipboardData.types].sort(), ['application/x-wordhoard', 'text/html', 'text/plain'])
  assert.deepEqual(JSON.parse(clipboardData.getData('application/x-wordhoard')), {markdown:body, definitions:defs})
  for (const tail of ['', '\n\n' + defs, '\n\n[^map]: London.\n\n[city]: https://example.org/london']) {
    const initial = 'Start.  End.' + tail, other = editor(t, initial)
    other.setSelectionRange(7)
    other.dispatchEvent(new ClipboardEvent('paste', {clipboardData, cancelable:true}))
    const pasted = other.value
    assert.equal(pasted.slice(other.selectionStart, other.selectionStart + 5), ' End.')
    assert.equal(pasted.split('Prague.').length, 2)
    assert.equal(read(pasted).querySelector('.footnotes li')?.textContent, 'Prague. See city.')
    assert.equal(read(pasted).querySelector('a')?.href, 'https://example.org/prague')
    if (tail.includes('London')) assert.ok(pasted.includes(tail))
    else assert.equal(pasted, 'Start. ' + body + ' End.\n\n' + defs)
    other.undo()
    assert.equal(other.value, initial)
    other.redo()
    assert.equal(other.value, pasted)
  }
})

test('paste renames conflicting references while preserving examples and titles', () => {
  const definitions = '[city]: https://example.org/city_(UK)\n  "Old town"\n[^date]: May'
  const literal = ' `[Map][city]` [^date] [here](https://example.org/elsewhere)'
  const raw = '[*Map*][city]' + literal
  const dest = '[city]: https://example.org/paris'
  const {text, extra} = pasteReferences(raw, definitions, dest, [])
  assert.equal(text, '[*Map*][ref-1]' + literal)
  assert.match(extra.join('\n'), /"Old town"/)
  assert.equal(read([text, dest, ...extra].join('\n\n')).querySelector('a')?.href, 'https://example.org/city_(UK)')
  const complete = pasteReferences('[City][], [CITY].\n\n[city]: https://example.org/mine', '', dest, [])
  assert.equal(complete.text, '[City][ref-1], [CITY][ref-1].')
  assert.deepEqual(complete.extra, ['[ref-1]: https://example.org/mine'])
})

test('pasting a whole passage mid-sentence keeps its trailing definitions clear of the next word', () => {
  const body = 'Look[^map] at [Prague][city].'
  const source = body + '\n\n[^map]: May.\n[city]: https://example.org/map'
  const {text, extra} = pasteReferences(source, '', 'Before.  After.', [], 8)
  assert.equal(text, body)
  assert.deepEqual(extra, ['[^map]: May.', '[city]: https://example.org/map'])
})

test('an unfinished fence keeps later chapter prose and appended definitions outside code', () => {
  const defs = '[map]: https://example.org/map\n[^date]: May.'
  for (const fence of ['~~~', '````']) {
    const first = 'See [map] here[^date].\n\n' + fence + 'md\nAn example.'
    const second = 'Later words.\n\n' + defs
    const exported = withDefinitions(first, bookDefinitions([second]))
    const book = combineChapters([first, second])
    for (const source of [exported, book]) {
      const root = read(source)
      assert.equal(root.querySelector('a')?.href, 'https://example.org/map')
      assert.equal(root.querySelector('.footnotes li')?.textContent, 'May.')
      assert.equal(root.querySelector('code')?.textContent.trim(), 'An example.')
    }
    assert.equal(read(book).lastElementChild?.previousElementSibling?.textContent, 'Later words.')
    const closed = first + '\n' + fence + '\n'
    assert.equal(combineChapters([closed, 'Tail']), closed + '\n\nTail')
  }
})

test('a split gives each half a local copy of a shared note with one number in the book', () => {
  const source = 'A[^date].\n\nB[^date].\n\n[^date]: May. See [city].\n\n> [city]: https://example.org/map\n>   "Old town"'
  const chapters = splitMarkdown(source, source.indexOf('B'))
  for (const chapter of chapters) {
    assert.ok(chapter.includes('[^date]: May.'))
    assert.equal(bookDefinitions([chapter]).get('city')?.link?.title, 'Old town')
  }
  for (const article of [read([...chapters]), read(combineChapters(chapters))]) {
    assert.deepEqual([...article.querySelectorAll('sup')].map(s => s.textContent), ['1', '1'])
    assert.equal(article.querySelectorAll('.footnotes li').length, 1)
  }
})

test('links in a shared footnote retain the defining chapter’s destination on single-chapter export', () => {
  const chapters = ['[Map][city] and a date[^date].\n\n[city]: https://example.org/paris',
    '[^date]: See [Map][city].\n\n[city]: https://example.org/london']
  const article = read(chapterMarkdown(chapters, 0))
  assert.equal(article.querySelector<HTMLAnchorElement>('p a')?.href, 'https://example.org/paris')
  assert.equal(article.querySelector<HTMLAnchorElement>('.footnotes a')?.href, 'https://example.org/london')
})
