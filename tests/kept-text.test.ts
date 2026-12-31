import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import './dom.mjs'
import { everyExport, script, story } from './every-export.ts'
import { countWords } from '../src/journal.ts'
import { exportMarkdown, formerly, htmlDocument, lexMarkdown, markdown } from '../src/markdown.ts'
import { straighten } from '../src/quotes.ts'
import { markedChapters } from '../src/scenes.ts'
import { Marked } from '../src/vendor/marked.esm.ts'

const elsewhere = (source: string) => {
  const page = document.createElement('article')
  page.innerHTML = new Marked().parse(exportMarkdown(source), {async:false})
  return page
}

test('words in angle brackets stay in every export', async () => {
  const lines = ['She typed <delete> twice.', '<quietly>', '“<sigh> Go.”', '<I can hear you>', '<main road> ahead', '</end>']
  const all = await everyExport(story(lines.join('\n\n')))
  for (const [name, text] of Object.entries(all.text)) for (const line of lines) assert.ok(text.includes(line), name + ' lost ' + line)
  assert.equal(all.words, 15)
  for (const line of lines) assert.equal(elsewhere(line).textContent?.trim(), line)
  assert.equal(markdown('Before\n<header says hi>\nafter'), '<p dir="auto">Before<br>&lt;header says hi&gt;<br>after</p>\n')
})

test('formatting tags, links and addresses are still markup', () => {
  assert.equal(markdown('<em>It</em> <b>is</b> <center>late</center>'), '<p dir="auto"><em>It</em> is late</p>\n')
  assert.equal(markdown('One<br>two'), '<p dir="auto">One<br>two</p>\n')
  assert.match(markdown('<https://example.org>'), /<a href="https:\/\/example\.org"/)
  assert.equal(markdown('<a href="https://example.org" class="x">Map</a>'), '<p dir="auto">Map</p>\n')
  assert.equal(exportMarkdown('<em>It</em> `<sigh>`'), '<em>It</em> `<sigh>`')
  assert.equal(countWords('<span class="a b">One</span>'), 1)
  // Text from other Markdown apps, by the words a reader should see.
  for (const [html, words] of [['He was <strike>angry</strike> calm.', 'He was angry calm.'], ['The <ruby>漢<rt>かん</rt></ruby> sign, said the <abbr>WHO</abbr>.', 'The 漢かん sign, said the WHO.'],
    ['One<Br>two <Strong>three</Strong>', 'Onetwo three'], ['<details><summary>More</summary>\n\nBody\n\n</details>', 'MoreBody'], ['At <time datetime="10:30">half ten</time>.', 'At half ten.'],
    ['<section>\n\nOne <q>two</q> <tt>three</tt>\n\n</section>', 'One two three']]) {
    const page = document.createElement('article')
    page.innerHTML = markdown(html ?? '')
    assert.equal(page.textContent?.trim(), words)
  }
  assert.equal(countWords('<ruby>漢<rt>かん</rt></ruby> word'), 2)
  assert.equal(countWords('<Mark> you there? <Li> <title>'), 5)
})

test('the scene breaks of other apps are breaks in every export', async () => {
  const marks = ['#', '###', '# # #', '• • •', '✦ ✦ ✦', '~ ~ ~', '* * *'], scenes = ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.', 'Seven.', 'Eight.']
  for (const gap of ['\n', '\n\n']) {
    const text = scenes.map((scene, i) => scene + (marks[i] ? gap + marks[i] : '')).join(gap), all = await everyExport(story(text))
    assert.equal(all.words, 8)
    assert.equal(all.xml.html.match(/<hr/g)?.length, 7)
    assert.equal(all.xml.epub.match(/class="scene"/g)?.length, 7)
    assert.equal(all.text.word.match(/^#$/gm)?.length, 7)
    // Plain marks print as the plain break. Ornaments stay as they were typed.
    assert.equal(all.text.pdf.match(/^\*\s+\*\s+\*$/gm)?.length, 5)
    assert.match(all.text.pdf, /•\s+•\s+•[^]*✦\s*✦\s*✦/)
    const page = elsewhere(text)
    assert.equal(page.querySelectorAll('h1, h2, h3, ul').length, 0)
    assert.equal(page.querySelectorAll('hr').length, 4)
    assert.match(page.textContent ?? '', /• • •[^]*✦ ✦ ✦[^]*~ ~ ~/)
  }
  assert.equal(markdown('### \nText'), '<h3 dir="auto"></h3>\n<p dir="auto">Text</p>\n')
})

test('a paragraph indented with the Tab key is prose in every export', async () => {
  const lines = ['“Go,” she said.', '1945. We fled.', '— No.', '*Never*.'], source = 'Plain.\n\n' + lines.map(l => '\t' + l).join('\n\n')
  const all = await everyExport(story(source))
  assert.doesNotMatch(all.xml.html + all.xml.epub, /<pre|<code/)
  assert.doesNotMatch(all.xml.word, /Courier/)
  for (const [name, text] of Object.entries(all.text)) for (const line of lines) assert.ok(text.includes(line.replaceAll('*', '')), name + ' lost ' + line)
  assert.equal(elsewhere(source).querySelectorAll('pre, ol').length, 0)
  for (const code of ['    code', '\t- item', '\t<b>']) assert.match(markdown(code), /<pre/)
})

test('dialogue after a name in brackets stays in every export', async () => {
  const lines = ['[Mum]: Okay.', '[Dad]: Yes (laughs)', '[Mum]: *Fine.*', '[Dad]: 10:30', '[Mum]: ?', '[Dad]: <sigh>', '[Mum]: What?!', '[Dad]: Yes/no.', '[Mum]: Yes.No.', '[Dad]: #tired!', '[Mum]: yes/no', '[Dad]: 24/7']
  const all = await everyExport(story('She rang.\n\n' + lines.join('\n\n')))
  for (const [name, text] of Object.entries(all.text)) for (const line of lines) assert.ok(text.includes(line.replaceAll('*', '')), name + ' lost ' + line)
  assert.equal(all.words, 31)
  assert.equal(countWords('~ ~\n[Mum]: Yes.No.'), 3)
  for (const def of ['[a]: https://example.org/what?', '[a]: www.example.org.', '[a]: #part-2', '[a]: notes/two.html', '[a]: ./map.png', '[a]: /run.', '[a]: <https://example.org/a.>']) assert.equal(countWords(def), 0, def)
  for (const line of [...lines, '> [Mum]: No.', '- [Mum]: No.']) assert.match(elsewhere(line).textContent ?? '', /\[(?:Mum|Dad)\]: \S/)
  // A line below it is dialogue too, never the title of a link.
  assert.equal(countWords('[Mum]: Okay\n"Fine," she said.'), 5)
  assert.equal(markdown('See [Rome][a] and [b].\n\n[a]: https://example.org/rome "Rome"\n[b]: mailto:ada@example.org\n[c]: map.png'),
    '<p dir="auto">See <a href="https://example.org/rome" target="_blank" rel="noopener noreferrer">Rome</a> and b.</p>\n')
})

test('line breaks pasted from other apps separate words in every export', async () => {
  const marks = ['\v', '\f', '\x85', '\u2028', '\u2029'], names = ['one', 'two', 'three', 'four', 'five', 'six']
  const source = names.map((name, i) => name + (marks[i] ?? '')).join('')
  const book = await everyExport(story('It read ' + source + '.\n\n`' + source + '`\n\n    ' + source)), play = await everyExport(script('INT. PIER - DAY\n\n' + source))
  for (const all of [book, play]) for (const [name, text] of Object.entries(all.text)) {
    assert.match(text, /one\s+two\s+three\s+four\s+five\s+six/, name)
    assert.doesNotMatch(text, /[\v\x85\u2028\u2029\ufffd]|onetwo/, name)
  }
  assert.equal(book.xml.html.match(/<br>/g)?.length, 5)
  assert.equal(play.xml.html.match(/class="action( joined)?"/g)?.length, 6)
})

const notes = ['Ask Jo', 'A cut', 'The storm', 'She lies', '[[', '/*', '= ', '# ', '===', '> ', ' <', '~']
test('the notes, cuts and outline of a script stay off the page in every export', async () => {
  const all = await everyExport(script('# The storm\n\n= She lies.\n\nINT. PIER - DAY\n\nRain. [[Ask Jo.]] Wind.\n\n/* A cut\n\nscene. */\n\nMARA\n[[Ask Jo.]]\nSix.\n\n' +
    '> Later <\n\n~Over the sea\n\n> Burn to white.\n\n===\n\nHe waits. [[half\n\n~5 people'))
  for (const [name, text] of Object.entries(all.text)) {
    for (const note of notes) assert.ok(!text.replace('[[half', '').replace('~5', '').includes(note), name + ' prints ' + note)
    for (const line of [/Rain\. Wind\./, /Later/, /Over the sea/, /Burn to white\./i, /MARA\s+Six\./, /He waits\. \[\[half/, /~5 people/]) assert.match(text, line, name)
  }
  assert.match(all.xml.html, /<p class="center" dir="auto">Later<\/p>[^]*<em>Over the sea<\/em>[^]*<p class="shift" dir="auto">Burn to white\.<\/p>\n<hr class="page">/)
  assert.match(all.xml.epub, /<p class="center">Later<\/p>[^]*<em>Over the sea<\/em>[^]*<hr class="page"\/>/)
  assert.match(all.xml.word, /<w:pageBreakBefore\/>[^]*?He waits/)
  assert.equal(all.pages?.findIndex(page => page.includes('He waits')), 2)
})

test('emphasis in a script never depends on how the line starts, and nothing else in it is Markdown', async () => {
  const lines = ["'Cause I *said* so.", '...*never* mind.', '- *No*, wait.', '1. *One* more.', '<low> *Six*.', '#1 *fan*.', '[Mum]: */home*.', '* A star *is*.', '+ *Plus*.', '— *So.*']
  const all = await everyExport(script('MARA\n' + lines.join('\n') + '\n\n***\n\n> *Later* <\n\n1945. *We* fled.'))
  const shown = [...lines.map(line => line.replace(/\*(?=\S)|(?<=\S)\*/g, '')), '***', '1945. We fled.']
  for (const [name, text] of Object.entries(all.text)) for (const line of shown)
    assert.ok(straighten(text).replaceAll('…', '...').includes(line), name + ' lost ' + line + ' in ' + text)
  for (const xml of [all.xml.html, all.xml.epub]) assert.equal(xml.match(/<em>/g)?.length, 12)
  assert.equal(all.xml.word.match(/<w:i\/>/g)?.length, 12)
  assert.doesNotMatch(all.xml.html, /<(?:ul|ol|h\d|hr|blockquote)/)
})

test('pages for reading indent lists, quotes and names from the side a paragraph starts on', async () => {
  const styles = [await readFile(new URL('../public/style.css', import.meta.url), 'utf8'), htmlDocument('Tides', '')]
  for (const css of styles) {
    const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, name = '']) => (css.startsWith('<') || /\.(?:prose|script)\b/.test(name)) &&
      /(?<![\w.-])(?:blockquote|li|ul|ol)\b|\.(?:footnotes|cue|paren|speech)\b/.test(name))
    assert.ok(rules.length > 6)
    for (const [rule] of rules) assert.doesNotMatch(rule, /(?:padding|margin|border)-(?:left|right)/)
  }
})

test('FADE IN: starts at the left, transitions sit at the right, and words after a parenthetical are speech', async () => {
  const all = await everyExport(script('FADE IN:\n\nINT. PIER - DAY\n\nMARA\n(quietly) Six this morning.\n(beat)\n(to Jo (or Al))\n(still\nNo.\n\nMATCH-CUT TO:\n\nTIME CUT/BACK TO:\n\nFADE OUT.'))
  const kinds = (xml: string) => Array.from(xml.matchAll(/<p class="(\w+)/g), m => m[1])
  const expected = ['action', 'slug', 'cue', 'speech', 'paren', 'paren', 'paren', 'speech', 'shift', 'shift', 'shift']
  assert.deepEqual(kinds(all.xml.html), expected)
  assert.deepEqual(kinds(all.xml.epub), expected)
  const word = all.xml.word.split('<w:p>').slice(-11)
  assert.deepEqual(word.map(p => /w:jc w:val="right"/.test(p)), expected.map(kind => kind === 'shift'))
})

test('an untitled chapter that opens with a heading of any level shows it once', async () => {
  const opened = async (text: string) => (await everyExport({...story(''), kind:'book', chapters:[{title:'', text:text + '\n\nRain.'}]})).xml.html
  assert.match(await opened('# #1 Fan'), /^\s*<h2 dir="auto">#1 Fan<\/h2>\s*<p dir="auto">Rain/)
  assert.match(await opened('# # #'), /Chapter 1<\/h2>\s*<hr>/)
  assert.match(await opened('### ###'), /Chapter 1<\/h2>/)
  for (const mark of ['#', '##', '###', '######']) {
    const all = await everyExport({...story(''), kind:'book', chapters:[{title:'', text:mark + ' The Harbour\n\nThe tide was out.\n\n### Later\n\nSun.'}, {title:'Inland', text:'# Rain\n\nIt fell.'}]})
    for (const xml of [all.xml.html, all.xml.epub]) {
      assert.equal(xml.replace(/<nav[^]*?<\/nav>/g, '').match(/<h\d[^>]*>The Harbour</g)?.length, 1, mark)
      assert.doesNotMatch(xml, /Chapter 1/)
      assert.match(xml, /<h\d[^>]*>Later</)
      assert.match(xml, /<h\d[^>]*>Rain</)
    }
  }
})

test('a divider with words between tildes stays in every export, along with the formatting below it', async () => {
  for (const line of ['~~~ Three days later ~~~', '~~~Later~~~', '~~~ Three days later']) {
    const text = 'She *left*.\n' + line + '\nHe *stayed*.\n\nThe *end*.', all = await everyExport(story(text))
    for (const [name, shown] of Object.entries(all.text)) assert.ok(shown.includes(line) && shown.includes('He stayed.'), name + ' lost ' + line)
    // In another Markdown app the rest of the chapter is no code either.
    const page = elsewhere(text)
    assert.equal(page.querySelector('pre'), null)
    assert.equal(page.querySelectorAll('em').length, 3)
    assert.match(page.textContent ?? '', /~~~ ?(?:Three days later|Later)/)
    assert.equal(markedChapters(all.markdown ?? '', 'story')?.[0]?.text, text)
  }
})

test('a tabbed paragraph that opens with formatted speech is prose, and so are those after it', async () => {
  const lines = ['*"Come here,"* she said.', "**'Come here,'** she said.", '*“Come here,”* she said.', '**‘Come here,’** she said.', '_"Come here,"_ she said.',
    '__“Come here,”__ she said.', '***"Come here,"*** she said.', '*…and then nothing.*', '**...and then nothing.**', '*—No,* he said.', '_– No,_ he said.', '*--No,* he said.',
    '*(He sighed.)* No.', '=="Come here,"== she said.', '~~Come~~ Go away.', '*„Komm her“,* sagte sie.', '*«Viens,»* dit-elle.', '*¿Vienes?*']
  for (const line of lines) {
    const page = document.createElement('article')
    page.innerHTML = markdown('One.\n\n\t' + line + '\n\n\tShe *did* wait.\n\n***\n\nEnd.')
    assert.deepEqual([...page.children].map(el => el.localName), ['p', 'p', 'p', 'hr', 'p'], line)
    assert.equal(page.children[1]?.textContent, line.replace(/[*_~]|==/g, ''))
    assert.equal(elsewhere('One.\n\n\t' + line + '\n\n\tShe waited.').querySelectorAll('pre').length, 0, line)
    assert.equal(countWords('\t' + line), countWords(line), line)
  }
  const all = await everyExport(story(lines.slice(0, 7).map(line => '\t' + line).join('\n\n')))
  assert.doesNotMatch(all.xml.html + all.xml.epub, /<pre|<code/)
  assert.doesNotMatch(all.xml.word, /Courier/)
})

test('code, lists and scene breaks behind a tab are what they were', () => {
  const kinds = (text: string) => lexMarkdown(text).map(token => token.type)
  for (const line of ['* item', '*  "item"', '- "item"', '1. "item"', '***', '* * *', '*', '**', '_', '_ _ _', '___', '---', '~~~', '~~~js', '~~~~js', '==', '== 5', '⁂', '#', '<b>',
    '*(p + 1) = 0;', '*(int*)p = 1;', '*--p = *q;', '*--sp = a*b;', '**(p) = 1;', '_("Hello")', '/* "x" */', '// "x"', '#define A', '{ return; }', '[x]', '> "Come"']) {
    for (const before of ['', 'One.\n\n', 'One.\n', '- One.\n\n', '> One.\n\n']) {
      const text = before + '\t' + line + '\n\n\tTwo.'
      assert.deepEqual(kinds(text), formerly(() => kinds(text), 2), JSON.stringify(text))
    }
    if (!/^---$/.test(line)) assert.match(markdown('\t' + line), /<pre/, line)
  }
  assert.match(markdown('    *"Come here,"* she said.'), /<pre/)
})
