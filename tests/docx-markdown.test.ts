import assert from 'node:assert/strict'
import test from 'node:test'
import { wordContent, type Paragraph, type Run } from '../src/docx-content.ts'

const join = (runs: Run[]) => runs.map(r => r.text).join('')
const text = (p: Paragraph) => join(p.runs)
function paragraphs(source: string) {
  const {chapters, notes} = wordContent(source)
  const lines = (chapters[0]?.blocks ?? []).map(p => {
    assert.ok(p.kind !== 'table')
    return p
  })
  return {lines, notes}
}

test('nested emphasis, links, image labels and code become runs without losing spaces', () => {
  const {lines} = paragraphs('“**Don’t *go***,” ~~said~~ [*Žofie*](https://example.org).\n`*literal*` ![==map==](cover.png)')
  assert.deepEqual(lines, [
    {kind:'body', runs:[
      {text:'“'}, {text:'Don’t ', bold:true}, {text:'go', bold:true, italic:true},
      {text:',” '}, {text:'said', strike:true}, {text:' '}, {text:'Žofie', italic:true}, {text:'.'}
    ]},
    {kind:'body', runs:[{text:'*literal*', code:true}, {text:' '}, {text:'map', highlight:true}]}
  ])
})

test('decode names and numeric references once, keeping escapes, code and incomplete references literal', () => {
  const {lines} = paragraphs([
    '&ldquo;*Caf&eacute;*&mdash;[tea &amp; toast](menu)&rdquo;',
    'Caf&#233; Caf&#xE9; &amp;lt; &#38;amp; &NotEqualTilde; &unknown; \\&copy;',
    '&notreally; &copycat; &copy \\&#233; \\&#xE9;', '`&amp;`', '```html', '&mdash;', '```',
  ].join('\n'))
  assert.deepEqual(lines.map(text), ['“Café—tea & toast”', 'Café Café &lt; &amp; ≂\u0338 &unknown; &copy;',
    '&notreally; &copycat; &copy &#233; &#xE9;', '&amp;', '&mdash;'])
  assert.deepEqual(lines[0]?.runs[1], {text:'Café', italic:true})
})

test('ATX and Setext headings, literal hashes, CRLF and multiline formatting follow the reader', () => {
  const {lines} = paragraphs('First.\r\n*Second\r\nline.*\r\n\r\n###### Part *II* ###\nNext\n===\n\\## Literal #\n\n> Dear **Ada**,\n> I’m home.')
  assert.deepEqual(lines.map(p => [p.kind, text(p)]), [
    ['body', 'First.'], ['body', 'Second'], ['body', 'line.'], ['heading', 'Part II'],
    ['heading', 'Next'], ['body', '## Literal #'], ['quote', 'Dear Ada,'], ['quote', 'I’m home.']
  ])
  assert.deepEqual(lines[2]?.runs, [{text:'line.', italic:true}])
  assert.deepEqual(lines[3]?.runs, [{text:'Part ', bold:true}, {text:'II', bold:true, italic:true}])
  assert.ok(lines[6]?.runs[1]?.bold)
})

test('scene breaks stay out of fenced and indented code, inline code and escaped examples', () => {
  const {lines} = paragraphs('Before\n⁂\nAfter\n\n***\n\n\\#\n`⁂`\n\n\t* * *\n\n~~~md\n***\n[^1]: plain text\n~~~\n\n    ---')
  assert.deepEqual(lines.map(p => [p.kind, text(p)]), [
    ['body', 'Before'], ['break', '#'], ['body', 'After'], ['break', '#'], ['body', '#'], ['body', '⁂'],
    ['code', '* * *'], ['code', '***\n[^1]: plain text'], ['code', '---']
  ])
})

test('scene dividers terminate a quotation and an ordered list without blank lines', () => {
  const {lines} = paragraphs('> Dear Ada.\n⁂\nThe sun rose.\n\n3. Old\n⁂\n1. New')
  assert.deepEqual(lines.map(p => [p.kind, text(p)]), [
    ['quote', 'Dear Ada.'], ['break', '#'], ['body', 'The sun rose.'],
    ['list', '3. Old'], ['break', '#'], ['list', '1. New']
  ])
})

test('whole-line ornaments inside multiline emphasis break the scene and retain surrounding styles', () => {
  const {lines} = paragraphs('*One\n⁂\nTwo*\n\n**Three\n✦☾✦\nFour**\n\n*Five\n`⁂`\n\\*\n&#8258;\nSix*')
  assert.deepEqual(lines.map(text), ['One','#','Two','Three','#','Four','Five','⁂','*','⁂','Six'])
  assert.deepEqual(lines.filter(p => p.kind === 'break').map(p => p.runs), [[{text:'#'}], [{text:'#'}]])
  assert.ok(lines[0]?.runs[0]?.italic && lines[2]?.runs[0]?.italic)
  assert.ok(lines[3]?.runs[0]?.bold && lines[5]?.runs[0]?.bold)
  assert.deepEqual(paragraphs('### ⁂\nA [⁂](url) here.').lines.map(text), ['⁂', 'A ⁂ here.'])
})

test('HTML horizontal rules make submission breaks, leaving literal examples alone', () => {
  const {lines} = paragraphs('Winter.\n\n<hr>\n\nSpring.\n\n<p>Summer.<HR class="rule" />Autumn.</p>\n\n`<hr>`\n\\<hr>')
  assert.deepEqual(lines.map(p => [p.kind, text(p)]), [
    ['body','Winter.'], ['break','#'], ['body','Spring.'], ['body','Summer.'],
    ['break','#'], ['body','Autumn.'], ['body','<hr>'], ['body','<hr>']
  ])
})

test('tight, loose and nested lists keep typed numbers and one checkbox per task', () => {
  const {lines} = paragraphs('3) **Third**\n9) Fourth\n\n- [x] ==Done==\n- [ ] Still here\n  - Nested\n\n> - [x] First\n>\n> - [ ] Second')
  assert.deepEqual(lines.map(text), ['3) Third', '9) Fourth', '☑ Done', '☐ Still here', '• Nested', '☑ First', '☐ Second'])
  assert.deepEqual(paragraphs('9. List\n\n   5) Nested\n   2) Next\n\n9. [x] Done').lines.map(text),
    ['9. List', '5) Nested', '2) Next', '9. ☑ Done'])
  assert.ok(lines.every(p => p.kind === 'list'))
  assert.equal(lines[4]?.depth, 1)
  assert.deepEqual(lines[0]?.runs.at(-1), {text:'Third', bold:true})
})

test('safe HTML, line breaks and attributes use the same visible text and emphasis as the reader', () => {
  const {lines} = paragraphs('Before <em title="not prose">after</em>.\n\n<p hidden>Stay <strong>close</strong>.<br>Wait.</p>\n\n' +
    '<div title="`">one</div>\n\n<script type="application/json">{"secret":true}</script>\n\n`<style>literal</style>`')
  assert.deepEqual(lines.map(text), ['Before after.', 'Stay close.', 'Wait.', 'one', '{"secret":true}', '<style>literal</style>'])
  assert.ok(lines[0]?.runs.some(run => run.italic && run.text === 'after'))
  assert.ok(lines[1]?.runs.some(run => run.bold && run.text === 'close'))
})

test('literal comments, unpaired backticks, escapes and incomplete openers never suppress later text', () => {
  const {lines} = paragraphs('He read `left\nright`. <!-- check `right`\n⁂\nAlternate ending -->\n' +
    'A\\\\<!-- comment -->B\nHe typed \\<!-- and pressed Enter.\n\nUnmatched `before.\n\n<!-- earlier <!-- nested --> later -->\n\n<!-- unfinished\n\nDone.')
  assert.deepEqual(lines.map(text), [
    'He read left right. <!-- check right', '#', 'Alternate ending -->', 'A\\<!-- comment -->B',
    'He typed <!-- and pressed Enter.', 'Unmatched `before.', '<!-- earlier <!-- nested --> later -->', '<!-- unfinished', 'Done.'
  ])
})

test('repeated, missing, nested and unreferenced notes follow first use then definition order', () => {
  const {lines, notes} = paragraphs('Once[^b], **again[^b]**, [^a], [^missing], `[^a]` and \\[^a].\n\n' +
    '[^a]: Second.\n[^c]: *Third*.[^a]\n[^b]: First.[^c]\n[^d]: Fourth.\n\n    Continued.')
  assert.deepEqual(lines.map(text), ['Once1, again1, 2, missing, [^a] and [^a].', 'Continued.'])
  assert.deepEqual(notes.map(text), ['[1] First.3', '[2] Second.', '[3] Third.2', '[4] Fourth.'])
  assert.deepEqual(lines[0]?.runs.filter(r => r.superscript).map(r => r.text), ['1','1','2','missing'])
  assert.ok(notes[2]?.runs[1]?.italic)
})

test('a duplicate footnote uses the last definition and does not swallow intervening paragraphs', () => {
  const {lines, notes} = paragraphs('Story.[^a]\n\n[^a]: One.\n\nAfterward, he opened the drawer.\n\n[^a]: Two.\n[ref]: /here')
  assert.deepEqual(lines.map(text), ['Story.1', 'Afterward, he opened the drawer.'])
  assert.deepEqual(notes.map(text), ['[1] Two.'])
})

test('table cells retain code, escaped pipes and references without guessing where the table ends', () => {
  const {chapters, notes} = wordContent('A | B\n--- | :---:\nx\\|y | `z` | discarded\n[^a]: In the table.\n\nSee[^a].\n\n[^a]: Actual note.')
  const table = chapters[0]?.blocks[0]
  assert.ok(table?.kind === 'table')
  assert.deepEqual(table.rows.map(row => row.map(cell => join(cell.runs))), [
    ['A', 'B'], ['x|y', 'z'], ['1: In the table.', '']
  ])
  assert.equal(table.rows[1]?.[1]?.align, 'center')
  assert.deepEqual(notes.map(text), ['[1] Actual note.'])
})

test('backticks in other blocks, attributes or link targets never suppress later comments', () => {
  for (const prefix of ['<span title="`">One</span>', 'See [x](foo`)', '## `title\nNext', '> `quote\nNext',
    '- `item\nNext', 'Unmatched `tick\n \nNext', 'Unmatched `tick\n⁂\nNext', '==a `b==',
    '<style>p { color: red; }</style> He read `left\nright`.', 'See[^a].\n\n[^a]: `left\nright`.']) {
    const {lines, notes} = paragraphs(prefix + ' <!-- check `right`\n⁂\nAlternate ending --> Done.')
    const visible = [...lines, ...notes].map(text).join('\n')
    assert.match(visible, /<!-- check/, prefix)
    assert.match(visible, /Alternate ending --> Done\./, prefix)
  }
})

test('a reference in a quoted or listed definition stays with the endnotes', () => {
  const {lines, notes} = paragraphs('See[^x].\n\n> [^x]: Quoted [map][city] and [^y].\n\n- [^y]: Listed.\n\n[city]: https://example.org')
  assert.deepEqual(lines.map(text), ['See1.', '• '])
  assert.deepEqual(notes.map(text), ['[1] Quoted map and 2.', '[2] Listed.'])
})
