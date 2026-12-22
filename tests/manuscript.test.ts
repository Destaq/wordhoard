import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { roundTrip } from './export.ts'
import { prepareSubmission, type Manuscript } from '../src/docx.ts'
import { bookSource, chapterTexts } from '../src/manuscript.ts'
import { htmlDocument, markdown } from '../src/markdown.ts'
import { chapterMarkdown } from '../src/references.ts'
import { markedChapters } from '../src/scenes.ts'
import { marked } from '../src/vendor/marked.esm.ts'

function read(source: string) {
  const article = document.createElement('article')
  article.innerHTML = markdown(source)
  return article
}

// Reading view parses the chapters separately. Reopening the exported file
// as a single document must give the same headings, links and endnotes.
function combined(work: Manuscript) {
  const source = roundTrip(work)
  const article = read(source)
  const html = htmlDocument(work.title, chapterTexts(work))
  assert.equal(article.innerHTML, new DOMParser().parseFromString(html, 'text/html').body.innerHTML)
  return {source, article}
}

test('ordinary books retain automatic titles, authored headings and exact blank lines', () => {
  const work: Manuscript = {kind:'book', title:'Book', chapters:[
    {title:'', text:'## Dawn\n\nSunrise.'},
    {title:'', text:'## Night\n\nNight.'},
  ]}
  const {source} = combined(work)
  assert.deepEqual(markedChapters(bookSource(source, 'Book')), work.chapters)
  const html = marked.parse(source, {async:false})
  assert.doesNotMatch(html, /wordhoard-chapter/)
  assert.equal(html.match(/<h2>/g)?.length, 2)
})

test('book boundaries survive literal examples, empty chapters, escaped dates and unclosed fences', () => {
  const work: Manuscript = {kind:'book', title:'Room #', chapters:[
    {title:'', text:'\n\n## First\n\n1995. Winter.\n\n<!-- literal --> &lt;!--\n\n\n'},
    {title:'#', text:'~~~\n[wordhoard-chapter:title]: #4\n\n## Code'},
    {title:'', text:''},
    {title:'Again', text:'  \n\nBack.\n\n'},
  ]}
  const {source} = combined(work)
  assert.deepEqual(markedChapters(bookSource(source, 'Another')), work.chapters)
  assert.match(marked.parse(source, {async:false}), /<h2>Again<\/h2>/)
})

test('renaming a book keeps literal marker titles, escaped hashes and original line endings', () => {
  const work: Manuscript = {kind:'book', title:'[wordhoard-chapter:auto]: #3', chapters:[
    {title:'[wordhoard-chapter-2:scene]: #3', text:'\r\nRose.\r\n'},
    {title:'Room #', text:'1984. I read [here][ref].\r\n\r\n[ref]: https://example.org'},
    {title:'##', text:'[Here][ref] <!-- prose -->\r\n\r\n[ref]: https://example.org/last'},
  ]}
  const {source} = combined(work)
  assert.match(source, /\[wordhoard-chapter-3:title\]: #3/)
  const chapters = markedChapters(bookSource(source, 'Another book'))
  assert.deepEqual(chapters, work.chapters)
  assert.ok(chapters)
  assert.equal(prepareSubmission({...work, chapters}).markdown, source)
})

test('edited or forged escape information cannot overwrite words on reimport', () => {
  const work: Manuscript = {kind:'book', title:'Book', chapters:[{title:'Before', text:'<!-- literal -->'}]}
  const source = prepareSubmission(work).markdown
  assert.equal(markedChapters(source.replace('&lt;', 'Edit')), undefined)
  assert.equal(markedChapters(source.replace('%3C', 'Hidden')), undefined)
  assert.equal(markedChapters(source.replace('%3C', '%ZZ')), undefined)
})

test('multiline titles from backups stay on the generated heading line and return intact', () => {
  const chapters = ['a\n\nb', 'a\nb', 'Name\r\n #', 'Morning\n<!-- early -->'].map(title => ({title, text:'Hello.\n\n'}))
  for (const title of ['Book\n\nTitle', '']) {
    const source = prepareSubmission({kind:'book', title, chapters}).markdown
    assert.deepEqual(markedChapters(bookSource(source, 'Renamed')), chapters)
    assert.match(source, /## a b\n\nHello\./)
  }
})

test('an automatic heading edited outside Wordhoard becomes the new explicit title', () => {
  const source = prepareSubmission({kind:'book', title:'Book', chapters:[{title:'', text:'Hello.'}]}).markdown
  assert.deepEqual(markedChapters(source.replace('## Chapter 1', '## A New Dawn')), [{title:'A New Dawn', text:'Hello.'}])
})

test('a marked book keeps its scenes, but a chapter carries just its cited definitions', () => {
  const work: Manuscript = {kind:'book', title:'Crossing', chapters:[
    {title:'', text:'## Departure\nSee [port][city][^date].\n\n## Arrival\nSnow.\n\n[^unused]: A surprise.'},
    {title:'Winter', text:'Ice.\n\n[city]: https://example.org/port\n[^date]: December.'},
  ]}
  const {source} = combined(work)
  assert.deepEqual(markedChapters(bookSource(source, 'Renamed')), work.chapters)
  assert.deepEqual(markedChapters(source.slice('# Crossing\n\n'.length)), work.chapters)
  const chapter = roundTrip(work, 0)
  assert.match(chapter, /December/)
  assert.match(chapter, /https:\/\/example.org\/port/)
  assert.doesNotMatch(chapter, /wordhoard-chapter|Winter|surprise/)
})

test('only a matching cover or a complete set of chapter boundaries removes an opening title', () => {
  const work: Manuscript = {kind:'book', title:'North', chapters:[
    {title:'First', text:'Snow.\n\n~~~\n\n[wordhoard-chapter:cover]: #2\n\n## Example\n~~~'}, {title:'Next', text:'Ice.'},
  ]}
  const {source} = combined(work)
  assert.deepEqual(markedChapters(bookSource(source, 'Renamed')), work.chapters)
  const partial = source.replace('## Next', '# Next')
  assert.equal(markedChapters(bookSource(partial, 'Renamed')), undefined)
  const legacy = '# North\n\n' + chapterTexts(work).join('\n\n[wordhoard-chapter-2:cover]: #2\n\n')
  assert.equal(bookSource(legacy, 'Renamed'), chapterTexts(work).join('\n\n'))
  const incomplete = legacy.replace('## Next', '# Next')
  assert.equal(bookSource(incomplete, 'Renamed'), incomplete)
  const ordinary = '# North\n\n## First\n\nSnow.'
  assert.equal(bookSource(ordinary, 'Renamed'), ordinary)
  assert.equal(bookSource(ordinary, 'North'), '## First\n\nSnow.')
})

test('a divider keeps dialogue visible without publishing unreferenced destinations', () => {
  const source = 'Light.\n⁂\n[Anne]: Goodbye.\n⁂\n[route]: https://example.org/private\n[^end]: Secret.'
  const chapter = roundTrip(source)
  assert.match(chapter, /\[Anne\]: Goodbye\./)
  assert.doesNotMatch(chapter, /private|Secret/)
})

test('combined Markdown keeps conflicting chapter links and notes distinct, including in headings', () => {
  const {source, article} = combined({kind:'book', title:'Roads', chapters:[
    {title:'[North][city] ##', text:'The [route][city][^a], again[^a].\n\n' +
      '[city]: https://example.org/north\n[^a]: **First**.'},
    {title:'*[South][city]*', text:'The [route][city][^a]. \\[^a] and `[^a]`\n\n' +
      '[city]: https://example.org/south\n[^a]: *Second*.\n[^z]: Last.'},
  ]})
  assert.ok(source.includes('\\[^a] and `[^a]`'))
  assert.deepEqual(Array.from(article.querySelectorAll('sup'), el => el.textContent), ['1', '1', '2'])
  assert.deepEqual(Array.from(article.querySelectorAll('.footnotes li'), el => el.textContent), ['First.', 'Second.', 'Last.'])
})

test('generated note labels leave unresolved references in the project title alone', () => {
  for (const label of ['2-a', '3-a']) {
    const {article} = combined({kind:'book', title:'Book[^' + label + ']', chapters:[
      {title:'North', text:'One[^a].\n\n[^a]: First.'},
      {title:'South', text:'Two[^a].\n\n[^a]: Second.'},
    ]})
    assert.deepEqual(Array.from(article.querySelectorAll('sup'), el => el.textContent), [label, '1', '2'])
    assert.deepEqual(Array.from(article.querySelectorAll('.footnotes li'), el => el.textContent), ['First.', 'Second.'])
  }
})

test('an excerpt closes an unfinished fence before adding only the definitions it needs', () => {
  const work: Manuscript = {kind:'book', title:'Travel', chapters:[
    {title:'Home', text:'My [home][city][^date].\n\n[city]: https://example.org/paris\n\n~~~text\n[^date]: literal'},
    {title:'Away', text:'A separate scene.\n\n[^date]: *May* in [town][city].\n' +
      '[city]: https://example.org/london\n[^other]: Unrelated.'},
  ]}
  combined(work)
  const excerpt = prepareSubmission(work, 0).markdown
  assert.doesNotMatch(excerpt, /Travel|Away|separate scene|Unrelated/)
  const article = read(excerpt)
  assert.equal(article.innerHTML, markdown(chapterMarkdown(work.chapters.map(c => c.text), 0)))
  assert.equal(article.querySelector('code')?.textContent.trim(), '[^date]: literal')
  assert.equal(article.querySelector('.footnotes em')?.textContent, 'May')
  assert.deepEqual(Array.from(article.querySelectorAll('a'), a => a.href),
    ['https://example.org/paris', 'https://example.org/london'])
})

test('literal comments survive Markdown export in titles and prose without changing code or escapes', () => {
  const work: Manuscript = {kind:'book', title:'Rain <!-- first -->', chapters:[
    {title:'Morning <!-- early -->', text:'A <!-- line --> \\<!-- escaped --> \\\\<!-- even -->.\n\n' +
      '`<!-- code -->`\n\n```md\n## not a heading\n<!-- fenced -->'},
    {title:'', text:'Part *two*\n===\n\n\\## literal\n\n<!-- unfinished'},
  ]}
  const {source, article} = combined(work)
  assert.match(source, /^# Rain &lt;!-- first -->\n\n\[wordhoard-chapter:title\]: #2 "[^"]+"\n\n## Morning &lt;!-- early -->/)
  for (const text of [source, prepareSubmission(work, 0).markdown]) {
    assert.ok(text.includes('A &lt;!-- line --> \\<!-- escaped --> \\\\&lt;!-- even -->.'))
    assert.ok(text.includes('`<!-- code -->`\n\n```md\n## not a heading\n<!-- fenced -->'))
  }
  assert.ok(source.endsWith('&lt;!-- unfinished'))
  assert.deepEqual(Array.from(article.querySelectorAll('h2'), el => el.textContent),
    ['Morning <!-- early -->', 'Part two'])
})

test('a literal comment ends a table, quote or list even after Markdown escaping', () => {
  for (const block of ['A | B\n--- | ---\nx | y', '> quoted', '- list']) {
    const body = block + '\n<!-- comment -->\nOne | two | three\n[^x]: Actual note.'
    for (const [first, rest] of [['', ''], ['> ', '> '], ['- > ', '  > '], ['> 3. > ', '>    > ']] as const) {
      const text = 'See[^x].\n\n' + first + body.replaceAll('\n', '\n' + rest)
      const work: Manuscript = {kind:'book', title:'Home', chapters:[{title:'Above', text}]}
      const {article} = combined(work)
      assert.ok(article.textContent.includes('three'))
      assert.equal(article.querySelector('.footnotes li')?.textContent, 'Actual note.')
      assert.equal(markdown(prepareSubmission(work, 0).markdown), markdown(text))
    }
  }
})

test('a comment after a table in a list keeps the next paragraph and definition outside the table', () => {
  for (const prefix of ['', '> ']) {
    const text = '- A | B\n  --- | ---\n  x | y\n  <!-- comment -->\n  One | two | three\n  [^x]: Actual note.'
    const work: Manuscript = {kind:'book', title:'Home', chapters:[{
      title:'Above', text:'See[^x].\n\n' + prefix + text.replaceAll('\n', '\n' + prefix),
    }]}
    const article = read(prepareSubmission(work, 0).markdown)
    assert.equal(article.querySelectorAll('ul > li > table tr').length, 2)
    assert.ok(article.querySelector('ul > li')?.textContent.includes('One | two | three'))
    assert.equal(article.querySelector('.footnotes li')?.textContent, 'Actual note.')
  }
})

test('escaping a literal comment before a divider does not make a Setext heading', () => {
  for (const [first, rest] of [['', ''], ['> ', '> '], ['- ', '  '], ['> 3. ', '>    ']] as const) {
    const text = first + 'Winter.\n<!-- comment -->\n---\nSpring.'.replaceAll('\n', '\n' + rest)
    const work: Manuscript = {kind:'book', title:'Home', chapters:[{title:'Above', text}]}
    const {article} = combined(work)
    assert.ok(article.querySelector('hr'))
    assert.equal(markdown(prepareSubmission(work, 0).markdown), markdown(text))
  }
})

test('dashes below a literal comment stay a scene break inside a quote', () => {
  const text = '> Winter.\n> <!-- comment -->\n> Snow.\n> Spring\n> ---'
  const {article} = combined({kind:'book', title:'Home', chapters:[{title:'Above', text}]})
  assert.ok(article.querySelector('blockquote hr'))
  assert.equal(article.querySelector('blockquote :is(h1,h2,h3)'), null)
})

test('literal underlines in the same paragraph as a comment remain prose', () => {
  const text = '> Winter.\n> <!-- comment -->\n> ===\n> Spring.\n> --'
  const {article} = combined({kind:'book', title:'Home', chapters:[{title:'Above', text}]})
  assert.ok(article.querySelector('blockquote p')?.textContent.includes('==='))
})

test('a literal comment in a multiline code span leaves the following lines untouched', () => {
  const text = 'Before `start\n<!-- comment -->\n===\nend`'
  const work: Manuscript = {kind:'book', title:'Home', chapters:[{title:'Above', text}]}
  assert.equal(prepareSubmission(work, 0).markdown, text)
  const code = '`start\n===\nend`'
  const {source} = combined({kind:'book', title:'Home', chapters:[{title:'Above', text:'Before.\n<!-- comment -->\n' + code}]})
  assert.ok(source.endsWith(code))
})
