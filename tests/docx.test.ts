import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { roundTrip } from './export.ts'
import { createEditor } from '../src/editor.ts'
import { sceneLengths, withoutMarkers } from '../src/scenes.ts'
import { plainWords } from '../src/journal.ts'
import { lexMarkdown, markdown } from '../src/markdown.ts'
import { chapterTexts } from '../src/manuscript.ts'
import { chapterMarkdown } from '../src/references.ts'
import { entryDocx, manuscriptDocx, prepareScript, prepareSubmission, roundedWords, xml, type Manuscript, type SubmissionDetails } from '../src/docx.ts'
import { straighten } from '../src/quotes.ts'
import { isRecord } from '../src/types.ts'
import { readZip } from './pdf-text.ts'
import { runWith } from './run-with.ts'

const writer: SubmissionDetails = {
  legalName: 'Ada Nováková', byline: 'L. D’Arcy', address: '12 Lake & Hill\nPraha 1',
  phone: '+420 123 456 789', email: 'ada@example.com', website: 'example.com',
  membership: 'Active member, SFWA', paper: 'US Letter', font: 'Times New Roman',
}

// Parse every XML part independently. textutil reads body text only, so check
// the running header, including its PAGE field, in the package on every OS.
function inspect(work: Manuscript, details = writer, only?: number) {
  const input = only === undefined ? manuscriptDocx(work, details) : prepareSubmission(work, only).docx(details)
  const result = runWith(input, 'python3', ['-c', `
import json, pathlib, subprocess, sys, tempfile, zipfile
import xml.etree.ElementTree as ET

with tempfile.TemporaryDirectory() as folder:
    path = pathlib.Path(folder) / 'sample.docx'
    path.write_bytes(sys.stdin.buffer.read())
    with zipfile.ZipFile(path) as archive:
        parts = {name: archive.read(name).decode() for name in archive.namelist()}
    roots = {name: ET.fromstring(data) for name, data in parts.items()}
    if sys.platform == 'darwin':
        parts['text'] = subprocess.check_output(['textutil', '-convert', 'txt', '-stdout', path]).decode()
    else:
        doc = roots['word/document.xml']
        for tab in doc.findall('.//{*}r/{*}tab'):
            tab.text = '\\t'
        for br in doc.findall('.//{*}r/{*}br'):
            br.text = '\\n'
        parts['text'] = '\\n'.join(''.join(p.itertext()) for p in doc.findall('.//{*}p'))
    print(json.dumps(parts))
`])
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  const parts: unknown = JSON.parse(result.stdout)
  assert.ok(isRecord(parts))
  const part = (key: string) => {
    const value = parts[key]
    assert.ok(typeof value === 'string', 'Missing ' + key)
    return value
  }
  const doc = part('word/document.xml'), header = part('word/header1.xml')
  assert.match(part('[Content_Types].xml'), /wordprocessingml\.document\.main\+xml/)
  assert.match(part('_rels/.rels'), /officeDocument" Target="word\/document.xml"/)
  assert.match(part('word/_rels/document.xml.rels'), /Id="header"[^>]+Target="header1.xml"/)
  assert.match(doc, /<w:headerReference w:type="default" r:id="header"\/>/)
  assert.match(doc, /<w:titlePg\/>/)
  assert.match(header, /<w:jc w:val="right"\/>/)
  assert.match(header, /<w:instrText[^>]*> PAGE <\/w:instrText>/)
  assert.match(doc, /w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/)
  assert.match(part('word/settings.xml'), /autoHyphenation w:val="false"/)
  const styles = part('word/styles.xml')
  assert.match(styles, /w:before="0" w:after="0" w:line="480" w:lineRule="auto"/)
  assert.match(styles, /<w:jc w:val="left"\/>/)
  assert.match(styles, /w:sz w:val="24"/)
  assert.ok(styles.includes('w:ascii="' + details.font + '"'))
  const paragraphs = part('text').replace(/\r?\n$/, '').split(/\r?\n/)
  return {doc, header, core: part('docProps/core.xml'), paragraphs, text: part('text').trim().replace(/\s+/g, ' ')}
}

test('XML keeps multilingual text and handles invalid code points and metacharacters', () => {
  assert.equal(xml('“Дům” 漢字 🐦\t\n&<>"\'\u0000\u000b\ud800\uffff'), '“Дům” 漢字 🐦\t\n&amp;&lt;&gt;&quot;&apos;����')
})

test('the cover counts decoded text and XML escapes the resulting ampersand once', () => {
  const {doc, paragraphs} = inspect({kind: 'story', title: 'Names', chapters: [{title: '', text: 'Tom &amp; Jerry.'}]})
  assert.equal(paragraphs[0], 'Ada Nováková\t2 words')
  assert.equal(paragraphs.at(-2), 'Tom & Jerry.')
  assert.match(doc, /Tom &amp; Jerry\./)
})

test('list continuations follow the item indent without repeating its marker or hanging indent', () => {
  const text = roundTrip('- Outer\n  1. Nested\n     Continued\n\n     Second paragraph\n\n' +
    '     > Quoted\n\n     ~~~\n     Sample\n     ~~~\n\n  Outer again\n\nTail')
  const {paragraphs, doc} = inspect({kind:'story', title:'List', chapters:[{title:'', text}]})
  assert.deepEqual(paragraphs.slice(-9), [
    '• Outer', '1. Nested', 'Continued', 'Second paragraph', 'Quoted', 'Sample', 'Outer again', 'Tail', 'END',
  ])
  assert.deepEqual(doc.split('<w:p>').slice(-9, -1).map(p => p.match(/<w:ind ([^/]+)\/>/)?.[1]), [
    'w:left="720" w:hanging="360"', 'w:left="1080" w:hanging="360"',
    'w:left="1080"', 'w:left="1080"', 'w:left="1080" w:right="720"', 'w:left="1080"',
    'w:left="720"', 'w:firstLine="720"',
  ])
})

test('word counts round at the boundaries for flash fiction, stories and novels', () => {
  assert.deepEqual([0, 37, 354, 355, 999, 1049, 1050, 9949, 9999, 10499, 10500, 115321].map(roundedWords),
    [0, 37, 350, 360, 1000, 1000, 1100, 9900, 10000, 10000, 11000, 115000])
})

test('the cover counts visible prose across runs before rounding', () => {
  const story = (text: string) => inspect({kind: 'story', title: 'A Long Title', chapters: [{title: '', text}]})
  const link = '[Read](https://example.org) it.'
  assert.equal(story(link).paragraphs[0], 'Ada Nováková\t2 words')
  assert.equal(story('word '.repeat(1047) + link).paragraphs[0], 'Ada Nováková\tAbout 1,000 words')
  assert.equal(story('un*broken*\nword<!-- comment -->').paragraphs[0], 'Ada Nováková\t3 words')
})

test('story has a single-spaced contact block, byline, indented prose, scene breaks and END', () => {
  const {doc, header, core, text} = inspect({kind: 'story', title: 'The Kite & I', chapters: [
    {title: 'Private outline', text: '“*Čekám*,” **she** ~~said~~.\n\n> 雨\n\n***\n\nI can’t.'},
    {title: 'Empty', text: ''},
    {title: 'Final scene', text: 'We flew.'},
  ]})
  assert.equal(text, 'Ada Nováková 8 words 12 Lake & Hill Praha 1 +420 123 456 789 ada@example.com example.com ' +
    'Active member, SFWA The Kite & I by L. D’Arcy “Čekám,” she said. 雨 # I can’t. # We flew. END')
  assert.match(core, /<dc:title>The Kite &amp; I<\/dc:title><dc:creator>L. D’Arcy<\/dc:creator>/)
  assert.match(header, /D’Arcy \/ Kite \/ /)
  assert.match(doc, /<w:pgSz w:w="12240" w:h="15840"/)
  assert.match(doc, /<w:tab w:val="right" w:pos="9360"/)
  assert.equal(doc.match(/w:line="240"/g)?.length, 7)
  assert.equal(doc.match(/w:firstLine="720"/g)?.length, 3)
  assert.match(doc, /<w:ind w:left="720" w:right="720"/)
  assert.match(doc, /<w:i\/>/)
  assert.match(doc, /<w:b\/>/)
  assert.match(doc, /<w:strike\/>/)
  assert.equal(doc.match(/<w:jc w:val="center"\/>/g)?.length, 5)
  assert.doesNotMatch(doc, /pageBreakBefore/)
})

test('A4 novel uses legal name without a pen name, a cover and three new chapter pages', () => {
  const {doc, header, core, text} = inspect({kind: 'book', title: 'Winter Birds', chapters: [
    {title: 'Arrival', text: 'They came.'},
    {title: '', text: '## A letter\n\n[Read](https://example.org) it.'},
    {title: 'Departure', text: 'We waited.'},
  ]}, {...writer, byline: '', font: 'Courier New', paper: 'A4', website: '', membership: ''})
  assert.match(text, /Winter Birds by Ada Nováková Arrival They came\. Chapter 2 A letter Read it\. Departure We waited\. END$/)
  assert.doesNotMatch(text, /SFWA|D’Arcy|https:/)
  assert.match(core, /<dc:creator>Ada Nováková<\/dc:creator>/)
  assert.match(header, /Nováková \/ Winter \/ /)
  assert.match(doc, /<w:pgSz w:w="11906" w:h="16838"/)
  assert.match(doc, /<w:tab w:val="right" w:pos="9026"/)
  assert.equal(doc.match(/<w:pageBreakBefore\/>/g)?.length, 3)
  assert.equal(doc.match(/w:line="4173" w:lineRule="exact"/g)?.length, 3)
  assert.match(doc, /<w:b\/>/)
})

test('the cover counts body prose without note text or generated markers', () => {
  const story = (text: string) => inspect({kind: 'story', title: 'Winter', chapters: [{title: '', text}]})
  assert.equal(story('Rain[^a].\n\n[^a]: Snow.').paragraphs[0], 'Ada Nováková\t1 word')
  assert.equal(story('Rain[^a] | [1]\n--- | ---\n\n[^a]: Snow.').paragraphs[0], 'Ada Nováková\t2 words')
})

test('titles and note markers do not push the cover count past the rounding boundary', () => {
  const {text, paragraphs} = inspect({kind: 'story', title: 'Many words in this title', chapters: [
    {title: 'None of these words count', text: 'one-two '.repeat(1045) + 'Rain[^1].\n\n[^1]: A final note.'},
  ]})
  assert.equal(paragraphs[0], 'Ada Nováková\tAbout 1,000 words')
  assert.match(text, /Rain1\. END Notes \[1\] A final note\.$/)
})

test('a scene after a table keeps the entire following paragraph in the submission', () => {
  const text = 'North | South\n--- | ---\nRain | Snow\n⁂\nWe left.\nOne | two | three'
  for (const draft of [text, roundTrip(text)]) {
    const {paragraphs, doc} = inspect({kind:'story', title:'Directions', chapters:[{title:'', text:draft}]})
    assert.deepEqual(paragraphs.slice(-4), ['#', 'We left.', 'One | two | three', 'END'])
    assert.equal(paragraphs[0], 'Ada Nováková\t9 words')
    assert.equal(doc.match(/<w:tr>/g)?.length, 2)
  }
})

test('only a bare hash divides scenes in the parser, editor, Book stats, reading view and DOCX', t => {
  const ed = createEditor()
  t.after(() => ed.dispose())
  const text = 'First\n# \nSecond\n#\t\nThird\n # \nFourth\n#\nLast'
  ed.value = text
  assert.deepEqual(lexMarkdown(text).map(token => token.type),
    ['paragraph', 'heading', 'paragraph', 'heading', 'paragraph', 'heading', 'paragraph', 'hr', 'paragraph'])
  assert.deepEqual(Array.from(ed.querySelectorAll('.h1,.break'), el => el.className),
    ['ln h1', 'ln h1', 'ln h1', 'ln break'])
  assert.deepEqual(sceneLengths(text), [4, 1])
  const article = document.createElement('article')
  article.innerHTML = markdown(roundTrip(text))
  assert.deepEqual(Array.from(article.querySelectorAll('h1,hr'), el => el.outerHTML),
    ['<h1 dir="auto"></h1>', '<h1 dir="auto"></h1>', '<h1 dir="auto"></h1>', '<hr>'])
  const {paragraphs} = inspect({kind:'story', title:'Winter', chapters:[{title:'', text}]})
  assert.deepEqual(paragraphs.slice(-7), ['First', 'Second', 'Third', 'Fourth', '#', 'Last', 'END'])
})

test('an ornament inside an emphasized Setext heading keeps its text and heading formatting', () => {
  const text = '*One\n⁂\nTwo*\n==='
  const {paragraphs, doc} = inspect({kind:'story', title:'Winter', chapters:[{title:'', text}]})
  assert.deepEqual(paragraphs.slice(-4), ['One', '⁂', 'Two', 'END'])
  for (const line of doc.split('<w:p>').slice(-4, -1)) {
    assert.match(line, /<w:keepNext\/>/)
    assert.match(line, /<w:b\/>/)
    assert.match(line, /<w:i\/>/)
  }
})

test('an excerpt omits uncited notes without printing the link destination as code', () => {
  for (const notes of ['[^unused]: Secret.', '[^a]: Secret.\n  [^b]: Draft.']) {
    const text = 'Our plan\n* ' + notes + '\n    [Map](https://example.org/road)'
    const {paragraphs, doc} = inspect({kind:'book', title:'Winter', chapters:[{title:'Trip', text}]}, writer, 0)
    assert.equal(paragraphs[0], 'Ada Nováková\t3 words')
    assert.deepEqual(paragraphs.slice(-3), ['Our plan', '•   Map', 'END'])
    assert.doesNotMatch(doc, /Secret|Draft|example\.org/)
  }
})

test('unescaped years stay in the body and count towards the cover', () => {
  const lines = ['1945. We fled.', '1968. We returned.', '1989.']
  for (const gap of ['\n', '\n\n']) {
    const {paragraphs, doc} = inspect({kind:'story', title:'Years', chapters:[{title:'', text:lines.join(gap)}]})
    assert.deepEqual(paragraphs.slice(-4), [...lines, 'END'])
    assert.equal(paragraphs[0], 'Ada Nováková\t7 words')
    assert.doesNotMatch(doc, /w:hanging|w:numPr/)
  }
})

test('textutil reads every paragraph of a tricky manuscript exactly', () => {
  const dividers = ['***', '* * *', '---', '- - -', '___', '_ _ _', '#', '##', '###', '# # #', '• • •', '✦ ✦ ✦', '~ ~ ~',
    '⁂', '❧', '•', '·', '🌙', '🐑', '☾', '✦', '*', '~', '✦☾✦']
  const long = 'There was no going back across the ice. '.repeat(49) + 'Only the darkness stretched before them.'
  assert.equal(long.length, 2000)
  const {doc, paragraphs} = inspect({kind: 'book', title: 'The Crossing', chapters: [
    {title: 'The Wall', text: [
      '1945. We fled.', '', '1968. We returned.', '', '1989.', '', 'The Wall came down.',
      '“Wait—”  Надя whispered.  “It’s 美咲…”', '"I know," he said. "Don\'t..."',
      '*One more night', 'and then home.*', '<!-- replace the ending -->',
      'Keep the [key](https://example.org)[^a].', '', '003) First', '7) Last', '- A map', '- A compass',
      '> You must leave.', ...dividers, 'He folded the note.', 'Then he left.', '', '[^a]: Brass.'
    ].join('\n')},
    {title: '', text: ''},
    {title: 'The River', text: 'Another letter[^a].\n' + long + '\n\n[^a]: Unsigned.'},
  ]})
  assert.deepEqual(paragraphs, [
    'Ada Nováková\tAbout 450 words', '12 Lake & Hill', 'Praha 1', '+420 123 456 789', 'ada@example.com',
    'example.com', 'Active member, SFWA', 'The Crossing', 'by L. D’Arcy',
    '', 'The Wall', '1945. We fled.', '1968. We returned.', '1989.', 'The Wall came down.',
    '“Wait—”  Надя whispered.  “It’s 美咲…”', '“I know,” he said. “Don’t...”',
    'One more night', 'and then home.', '<!-- replace the ending -->', 'Keep the key1.', '003) First', '7) Last', '• A map', '• A compass',
    'You must leave.', ...dividers.map(() => '#'), 'He folded the note.', 'Then he left.',
    '', 'Chapter 2', '', 'The River', 'Another letter2.', long, 'END', 'Notes', '[1] Brass.', '[2] Unsigned.'
  ])
  const scenes = doc.split('<w:p>').filter(p => p.includes('>#</w:t>'))
  assert.equal(scenes.length, dividers.length)
  for (const scene of scenes) assert.match(scene, /<w:jc w:val="center"\/>/)
  assert.doesNotMatch(doc, /example\.org/)
  assert.equal(doc.match(/w:left="720" w:right="720"/g)?.length, 1)
  assert.equal(doc.match(/w:hanging="360"/g)?.length, 6) // four items and two notes
  assert.equal(doc.match(/<w:i\/>/g)?.length, 2)
})

test('literal comments in the cover, chapter titles and body survive across chapter boundaries', () => {
  const work: Manuscript = {kind:'book', title:'<!-- Draft --> The Rain', chapters:[
    {title:'Winter <!-- change the ending -->', text:'Snow fell.<!-- unfinished'},
    {title:'<!-- Spring -->', text:'Alternate ending\n-->Thaw.'},
  ]}
  const before = structuredClone(work)
  const {header, core, text} = inspect(work)
  assert.match(header, /D’Arcy \/ Draft \/ /)
  assert.match(core, /<dc:title>&lt;!-- Draft --&gt; The Rain<\/dc:title>/)
  assert.match(text, /The Rain by L. D’Arcy Winter <!-- change the ending --> Snow fell.<!-- unfinished <!-- Spring --> Alternate ending -->Thaw\. END$/)
  assert.deepEqual(work, before)
})

test('a chapter with an unfinished comment or a fence-like title exports independently', () => {
  const work: Manuscript = {kind:'book', title:'Rain &amp; Snow', chapters:[
    {title:'~~~ Winter <!-- draft', text:'Before -->Snow fell.<!-- open\n\nCold.'},
    {title:'<span title="attribute">*Spring*</span> ##', text:'Thaw.'},
  ]}
  const first = prepareSubmission(work, 0)
  assert.equal(first.title, 'Rain & Snow - ~~~ Winter <!-- draft')
  assert.equal(first.markdownName, first.title)
  assert.equal(withoutMarkers(first.markdown), 'Before -->Snow fell.&lt;!-- open\n\nCold.')
  assert.match(inspect(work, writer, 0).text, /Before -->Snow fell.<!-- open Cold. END$/)
  assert.equal(prepareSubmission(work, 1).title, 'Rain & Snow - Spring')
  assert.throws(() => prepareSubmission(work, 2), /missing/)
})

test('single-scene exports keep the story name and use a scene label for the Markdown filename', () => {
  const work: Manuscript = {kind:'story', title:'Winter', chapters:[{title:'', text:'**Snow**.'}]}
  const chapter = prepareSubmission(work, 0)
  assert.equal(chapter.title, 'Winter')
  assert.equal(chapter.markdownName, 'Winter - Scene 1')
  assert.equal(chapter.markdown, '**Snow**.')
})

test('hashes in book and chapter titles survive the DOCX cover, chapter pages and metadata', () => {
  const book: Manuscript = {kind:'book', title:'Room #', chapters:[
    {title:'#', text:'First.'}, {title:'###', text:'Last.'},
  ]}
  const whole = inspect(book)
  assert.match(whole.text, /Room # by L\. D’Arcy # First\. ### Last\. END$/)
  assert.match(whole.core, /<dc:title>Room #<\/dc:title>/)
  const chapter = inspect(book, writer, 0)
  assert.match(chapter.text, /Room # - # by L\. D’Arcy First\. END$/)
  assert.match(chapter.core, /<dc:title>Room # - #<\/dc:title>/)
})

test('the cover counts original chapter bodies with shared destinations, excluding titles and endnotes', () => {
  const work: Manuscript = {kind:'book', title:'Weather', chapters:[
    {title:'Rain', text:"**Simon**'s [forecast][city map] improved[^a].\n\n- [x] Done\n\n`[literal](path)`"},
    {title:'Thaw', text:'<!-- More snow -->\n\n[city map]: https://example.org\n[^a]: A very long footnote.'},
  ]}
  const {doc, paragraphs} = inspect(work)
  assert.equal(paragraphs[0], 'Ada Nováková\t8 words')
  assert.doesNotMatch(doc, /city map|example\.org/)
  assert.equal(inspect(work, writer, 0).paragraphs[0], 'Ada Nováková\t6 words')
})

test('the cover separates nested HTML blocks and keeps emphasis inside a word', () => {
  const source = '<ol><li>O<em>n</em>e<ul><li>Inside</li></ul></li><li>Two</li></ol>'
  const {paragraphs} = inspect({kind:'story', title:'List', chapters:[{title:'', text:roundTrip(source)}]})
  assert.equal(paragraphs[0], 'Ada Nováková\t3 words')
  assert.deepEqual(paragraphs.slice(-4), ['1. One', '• Inside', '2. Two', 'END'])
})

test('the reader’s HTML text is included without source attributes or executable markup', () => {
  const {doc, paragraphs} = inspect({kind:'story', title:'Storm', chapters:[
    {title:'', text:'<style>p { color: red; }</style>\nIt rained.\n<script type="application/json">{"secret":true}</script>'},
  ]})
  assert.doesNotMatch(doc, /application\/json|<script|<style/)
  assert.equal(paragraphs[0], 'Ada Nováková\t7 words')
  assert.deepEqual(paragraphs.slice(-4), ['p { color: red; }', 'It rained.', '{"secret":true}', 'END'])
})

// Include browser-generated ordered list numbers and separate blocks. Keep
// adjacent inline nodes together so emphasis within a word cannot split it.
function readerWords(source: string | string[]) {
  const article = document.createElement('article')
  article.innerHTML = markdown(source)
  for (const ol of article.querySelectorAll('ol')) {
    let number = ol.start
    for (const li of ol.children) {
      if (li.hasAttribute('value')) number = Number(li.getAttribute('value'))
      li.prepend(number + '. ')
      number++
    }
  }
  for (const el of article.querySelectorAll('p,br,h1,h2,h3,h4,h5,h6,pre,li,blockquote,td,th,hr')) {
    el.before(' ')
    el.after(' ')
  }
  return plainWords(article.textContent)
}

test('textutil reads the same visible words as reading view for a book and its individual chapters', () => {
  const book: Manuscript = {kind:'book', title:'Borderlands', chapters:[
    {title:'*Opening* [map][city] ###', text:[
      "“**Simon**'s well*-known* ==story==,” said *Zoë*.", 'Underlined', '===', '',
      'A \\*literal\\* \\# and \\[brackets\\]. \\<!-- Hi --> \\\\<!-- again -->', '',
      'Caf&#233; &#xE9; &copy; &copy &amp;lt; \\&amp; `&amp;`.', '',
      'See [the map][city] and ![**alt** text](never.png)[^n]. Then[^n] and [^missing].', '',
      '> Quote with ~~deletion~~ and [link](https://example.org).', '> Next line.', '',
      '3. First', '9. Second', '   - Nested child', '', '- [x] Finished', '- [ ] Pending',
    ].join('\n')},
    {title:'East[^n]', text:[
      'A | B', ':--- | ---:', 'One | Two[^n] | dropped', 'Three | `Four`', '',
      '## Real heading ##', '\\## Not a heading', '<!-- words', 'and more -->', '',
      '[city]: https://example.org/east', '[^n]: Earlier version.', '[^n]: *East* [map][city].',
      '[^extra]: An unreferenced note.', '', '~~~md', '## literal', '<!-- literal -->', '[^n]: code',
    ].join('\n')},
    {title:'', text:'Again[^n].\n\n[^n]: **West**.[^next]\n[^next]: Later.\n\n' +
      '    [^n]: Indented code.\n\n<p>Tom &amp; <em>Jerry</em><br>here.</p>\n\n' +
      '<ol><li>One<ul><li>Inside</li></ul></li><li>Two</li></ol>\n\n<!-- unfinished'},
  ]}
  for (const only of [undefined, 0, 1, 2]) {
    const {paragraphs, doc} = inspect(book, writer, only)
    const source = only === undefined ? chapterTexts(book) : chapterMarkdown(book.chapters.map(c => c.text), only)
    const start = paragraphs.indexOf('by ' + writer.byline), end = paragraphs.lastIndexOf('END')
    assert.ok(start > 0 && end > start)
    const body = paragraphs.slice(start + 1, end)
    if (paragraphs[end + 1] === 'Notes') body.push(...paragraphs.slice(end + 2))
    assert.deepEqual(plainWords(body.join('\n')).map(straighten), readerWords(source), 'chapter ' + only)
    assert.doesNotMatch(doc, /never\.png|example\.org|dropped|Earlier version/)
    if (only === undefined) {
      assert.match(doc, /<w:tbl>.*<w:tr>.*<w:tc>.*<w:jc w:val="right"\/>/s)
      assert.match(doc, /<w:vertAlign w:val="superscript"\/>/)
      assert.match(doc, /<w:highlight w:val="yellow"\/>/)
      assert.match(doc, /<w:rFonts w:ascii="Courier New"/)
    }
  }
})

test('a chapter leaves out uncited definitions and the other chapters’ notes they cite', () => {
  const book: Manuscript = {kind:'book', title:'Rain', chapters:[
    {title:'Opening', text:'Rain fell.\n\n[^answer]: June did it.[^why]\n[clue]: https://example.org/secret'},
    {title:'Ending', text:'She confessed.[^answer]\n\n[^why]: She wanted the farm.'},
  ]}
  const before = structuredClone(book)
  const first = roundTrip(book, 0)
  assert.equal(first.trim(), 'Rain fell.')
  assert.doesNotMatch(inspect(book, writer, 0).text, /June|farm|confessed|Notes/)
  for (const only of [1, undefined]) {
    const md = roundTrip(book, only)
    assert.match(md, /June did it\./)
    assert.match(md, /She wanted the farm\./)
    assert.match(inspect(book, writer, only).text, /Notes \[1\] June did it\.2 \[2\] She wanted the farm\./)
  }
  assert.deepEqual(book, before)
})

test('an excerpt follows references only in the retained version of each endnote', () => {
  const text = 'A day[^date].\n\n[^date]: Original version[^ending].\n[^date]: Tuesday.'
  const book: Manuscript = {kind:'book', title:'Calendar', chapters:[
    {title:'Opening', text},
    {title:'Ending', text:'[^ending]: The mystery is solved by Jan.'},
  ]}
  const excerpt = roundTrip(book, 0)
  assert.doesNotMatch(excerpt, /Original|ending|Jan/)
  assert.match(excerpt, /\[\^date\]: Tuesday\./)
  assert.match(inspect(book, writer, 0).text, /A day1\. END Notes \[1\] Tuesday\.$/)
})

test('both formats keep the writing from when the export menu opened', () => {
  const chapter = {title:'Early', text:'First draft.'}
  const book: Manuscript = {kind:'book', title:'Morning', chapters:[chapter]}
  const work = prepareSubmission(book)
  book.title = 'Evening'
  chapter.title = 'Late'
  chapter.text = 'Later draft.'
  assert.equal(work.markdown, '# Morning\n\n[wordhoard-chapter:title]: #1\n\n## Early\n\nFirst draft.')
  const parts = new TextDecoder().decode(work.docx(writer))
  assert.match(parts, /Morning[\s\S]*Early[\s\S]*First draft\./)
  assert.doesNotMatch(parts, /Evening|Late/)
})

test('a printed excerpt title draws its own endnotes from other chapters and keeps filenames plain', () => {
  const book: Manuscript = {kind:'book', title:'Rain', chapters:[
    {title:'*Winter*[^date]', text:'Snow[^body].\n\n[^body]: Deep.'},
    {title:'Spring', text:'[^date]: 1922.\n[^extra]: Unrelated.'},
  ]}
  const excerpt = prepareSubmission(book, 0)
  assert.equal(excerpt.title, 'Rain - Winter')
  assert.equal(excerpt.markdownName, excerpt.title)
  assert.doesNotMatch(roundTrip(book, 0), /1922|Unrelated/)
  const {doc, core, text} = inspect(book, writer, 0)
  assert.match(core, /<dc:title>Rain - Winter<\/dc:title>/)
  assert.match(text, /Rain - Winter1 by L. D’Arcy Snow2\. END Notes \[1\] 1922\. \[2\] Deep\.$/)
  assert.equal(doc.match(/w:val="superscript"/g)?.length, 2)
})

test('the cover and chapter headings share body numbering, even with conflicting local definitions', () => {
  const book: Manuscript = {kind:'book', title:'Rain[^date]', chapters:[
    {title:'Autumn', text:'[^date]: Old.'},
    {title:'Winter[^date]', text:'Frost[^date].\n\n[^date]: New.'},
  ]}
  for (const only of [undefined, 1]) {
    const {text, header} = inspect(book, writer, only)
    assert.match(text, /Rain1 .*Winter2 .*Frost2\. END Notes \[1\] Old\. \[2\] New\.$/)
    assert.match(header, /D’Arcy \/ Rain \/ /)
    assert.equal(prepareSubmission(book, only).title, only === undefined ? 'Rain' : 'Rain - Winter')
  }
})

test('omitted scene headings never reserve a number before visible story references', () => {
  const story: Manuscript = {kind:'story', title:'Rain', chapters:[
    {title:'Winter[^date]', text:'Snow[^body].\n\n[^date]: 1922.\n[^body]: Deep.'},
  ]}
  assert.match(inspect(story).text, /Rain by L. D’Arcy Snow1\. END Notes \[1\] Deep\. \[2\] 1922\.$/)
  assert.match(inspect(story, writer, 0).text, /Rain by L. D’Arcy Snow1\. END Notes \[1\] Deep\.$/)
  assert.doesNotMatch(roundTrip(story, 0), /1922/)
})

test('a chapter prints the same link labels and paragraph styles after removing an unused definition', () => {
  const book: Manuscript = {kind:'book', title:'Routes', chapters:[
    {title:'Trip', text:'[x]: https://unused.example\n    [Map](https://private.example)\n    [Sea][route]\n\n    Code sample.'},
    {title:'Port', text:'[route]: https://port.example'},
  ]}
  function body(only?: number) {
    const {doc} = inspect(book, writer, only)
    assert.doesNotMatch(doc, /private\.example|unused\.example|port\.example/)
    return doc.match(/<w:p>.*?<\/w:p>/g)?.filter(p => /Map|Sea|Code sample/.test(p))
  }
  const original = body()
  assert.equal(original?.length, 3)
  assert.match(original?.[0] ?? '', /w:firstLine="720".*>Map<\/w:t>/)
  assert.match(original?.[1] ?? '', /w:firstLine="720".*>Sea<\/w:t>/)
  assert.match(original?.[2] ?? '', /w:left="720".*>Code sample\.<\/w:t>/)
  assert.deepEqual(body(0), original)
})

test('Word lists chapters, headings and acts in its Navigation pane', () => {
  const style = (doc: string, text: string) => doc.split('<w:p>').find(p => p.includes('>' + text + '<'))?.match(/w:pStyle w:val="(\w+)"/)?.[1]
  const book = inspect({kind:'book', title:'Tides', chapters:[{title:'Harbour', text:'One.[^a]\n\n### Inland\n\nTwo.\n\n[^a]: Yes.'}, {title:'', text:'Three.'}]})
  assert.deepEqual(['Harbour', 'Inland', 'Chapter 2', 'Notes', 'One.', 'Tides'].map(text => style(book.doc, text)),
    ['Heading1', 'Heading2', 'Heading1', 'Heading1', undefined, undefined])
  const play = readZip(prepareScript({kind:'script', title:'Tides', chapters:[{title:'Act One', text:'Rain.'}, {title:'', text:'Sun.'}]}).docx(writer)).files
  for (const act of ['ACT ONE', 'ACT 2']) assert.equal(style(play.get('word/document.xml') ?? '', act), 'Heading1')
  for (const level of [1, 2]) assert.match(play.get('word/styles.xml') ?? '', new RegExp(`w:styleId="Heading${level}">\\s*<w:name w:val="heading ${level}"/>[^]*?<w:outlineLvl w:val="${level - 1}"/>`))
})

test('Arabic and Hebrew paragraphs and phrases carry their direction for Word', () => {
  const text = '“איפה היית?” שאלה.\n\nהיא אמרה OK, thanks 5 ואז הלכה.\n\nHe said שלום עולם! again.\n\n- לחם\n\n| שם | Name |\n|:--|--:|\n| רות | Ruth |\n\nPlain.'
  const {doc, paragraphs} = inspect({kind:'book', title:'Tides', chapters:[{title:'הנמל', text}]})
  const blocks = doc.split('<w:p>').slice(1), find = (s: string) => blocks.find(p => p.replace(/<[^>]+>/g, '').includes(s)) ?? ''
  const runs = (p: string) => [...p.matchAll(/<w:r>([^]*?)<\/w:r>/g)].map(m => [m[1]?.includes('<w:rtl/>'), m[1]?.replace(/<[^>]+>/g, '')])
  for (const line of ['“איפה היית?” שאלה.', 'הנמל', '• לחם', 'רות', 'היא אמרה']) assert.match(find(line), /<w:bidi\/>/, line)
  for (const line of ['He said', 'Plain.', 'Ruth', 'Tides']) assert.doesNotMatch(find(line), /<w:bidi/, line)
  assert.deepEqual(runs(find('היא אמרה')), [[true, 'היא אמרה '], [false, 'OK, thanks 5'], [true, ' ואז הלכה.']])
  assert.deepEqual(runs(find('He said')), [[false, 'He said '], [true, 'שלום עולם'], [false, '! again.']])
  // Word swaps the sides of a right-to-left cell. The format fixes the order of the marks.
  assert.match(find('רות'), /<w:bidi\/><w:jc w:val="right"\/>/)
  assert.match(find('Ruth'), /<w:jc w:val="right"\/>/)
  assert.match(find('הנמל'), /<w:pStyle[^>]+><w:keepNext\/><w:bidi\/><w:spacing[^>]+><w:jc w:val="center"\/>/)
  assert.ok(paragraphs.includes('היא אמרה OK, thanks 5 ואז הלכה.'))
})

test('an entry is a plain Word document without a manuscript’s header or contact details', () => {
  const text = 'It was *cold*.[^a]\n\n## Boats\n\n- [x] rope\n\n| Boat | Paint |\n|---|---|\n| Heron | blue |\n\n***\n\n> Said nobody.\n\n\tcode\n\n日記 🐑 שלום\n\n[^a]: At dawn.'
  const {files} = readZip(entryDocx({title:'Low & high tide', date:'Saturday, December 26th, 2026', text}, 'A4'))
  assert.ok(![...files.keys()].some(name => name.includes('header')))
  assert.ok(![...files.values()].some(part => /header1|Header/.test(part)))
  const page = files.get('word/document.xml')!, doc = new DOMParser().parseFromString(page, 'text/xml')
  assert.ok(!doc.querySelector('parsererror'))
  const lines = Array.from(page.matchAll(/<w:p>.*?<\/w:p>/gs), ([p]) => Array.from(p.matchAll(/<w:t [^>]*>([^<]*)/g), m => m[1]).join(''))
  assert.deepEqual(lines, ['Saturday, December 26th, 2026', 'Low &amp; high tide', 'It was cold.1', 'Boats', '☑ rope', 'Boat', 'Paint', 'Heron', 'blue', '',
    '* * *', 'Said nobody.', 'code', '日記 🐑 שלום', 'Notes', '[1] At dawn.'])
  const hebrew = entryDocx({title:'', date:'2026-12-26', text:'הפרדס היה מתחת לזכוכית[^1].\n\n[^1]: זמן רב.'}, 'A4')
  assert.match(readZip(hebrew).files.get('word/document.xml')!, /<w:pStyle w:val="Heading2"\/>(?:(?!<\/w:p>).)*<w:bidi\/>(?:(?!<\/w:p>).)*>הערות</)
  assert.match(page, /<w:pgSz w:w="11906" w:h="16838"\/>/)
  assert.match(files.get('word/styles.xml')!, /w:line="276"/)
  // Without a title, the date is the heading and isn't repeated.
  assert.equal(readZip(entryDocx({title:'', date:'Saturday', text:'Fog.'}, 'US Letter')).files.get('word/document.xml')!.match(/Saturday/g)?.length, 1)
})
