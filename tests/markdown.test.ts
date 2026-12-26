import assert from 'node:assert/strict'
import { memoryUsage } from 'node:process'
import test from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import './dom.mjs'
import { roundTrip } from './export.ts'
import { Marked } from '../src/vendor/marked.esm.ts'
import { blocks } from '../src/blocks.ts'
import { countWords, words } from '../src/journal.ts'
import { combineChapters, formerly, htmlDocument, inlineTokens, lexMarkdown, markdown, renderMarkdown, safeLink } from '../src/markdown.ts'
import { bodyText } from '../src/prose.ts'
import { withoutMarkers } from '../src/scenes.ts'

test('inline tokens retain exact source offsets across nesting and triple-star boundaries', () => {
  for (const line of ['**very *bold***', '*very **bold***', '**bold*x***', '***both***',
    '==**important**== [a *word*](https://example.org)[^one]', 'a `b ==c==` d']) {
    assert.equal(inlineTokens(line).map(t => t.raw).join(''), line)
  }
  assert.equal(renderMarkdown('**very *bold***'), '<p><strong>very <em>bold</em></strong></p>\n')
  assert.equal(renderMarkdown('*very **bold***'), '<p><em>very <strong>bold</strong></em></p>\n')
  assert.equal(renderMarkdown('**bold*x***'), '<p><strong>bold<em>x</em></strong></p>\n')
})

test('links are absolute external addresses, never relative to the app or executable', () => {
  for (const url of ['https://example.test', 'HTTP://example.test/page?a=1&b=2'])
    assert.ok(safeLink(url), url)
  for (const url of ['wordhoard://app', 'file:///etc', '/api/entries', '//example.test', 'https:///x', 'http://',
    'https://a b', 'mailto:', 'mailto:me@example.test', 'data:text/html,test', 'ftp://example.org', 'javascript:alert(1)', 'java\nscript:bad']) {
    assert.equal(safeLink(url), false, url)
  }
  const html = renderMarkdown('[*Read*](https://example.org/a?b=1&c=2) [mail](mailto:me@example.org)')
  assert.match(html, /href="https:\/\/example.org\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer"><em>Read<\/em>/)
  assert.doesNotMatch(html, /mailto:/)
  const unsafe = renderMarkdown('[one](javascript:alert(1)) [two](javascript&#58;alert) [three](//example.org)')
  assert.equal(unsafe, '<p>one two three</p>\n')
  assert.doesNotMatch(renderMarkdown('![cover](https://example.org/cover.png) <img src=x> <input>'), /<(?:img|input)\b/)
})

test('highlight supports other inline styles while code and link destinations remain literal', () => {
  const html = renderMarkdown('==*this* ~~instead~~== and ==`a==b`==\n==[read](https://example.org/a==)==')
  assert.match(html, /<mark><em>this<\/em> <del>instead<\/del><\/mark> and <mark><code>a==b<\/code><\/mark>/)
  assert.match(html, /<mark><a href="https:\/\/example.org\/a==".*>read<\/a><\/mark>/)
  assert.doesNotMatch(renderMarkdown('== spaced == and `==code==`\n\n```\n==literal==[^1]\n[^1]: note\n```'), /<mark>|<sup>|footnotes/)
})

test('footnotes are numbered once in reference order, with inline formatting in the endnotes', () => {
  const html = renderMarkdown('Bird[^z], tree[^a] and bird[^z].\n[^a]: *Second*\n[^z]: ==First==\n\nLast paragraph.')
  assert.equal(html, '<p>Bird<sup>1</sup>, tree<sup>2</sup> and bird<sup>1</sup>.</p>\n' +
    '<p>Last paragraph.</p>\n<ol class="footnotes"><li><mark>First</mark></li><li><em>Second</em></li></ol>')
  assert.match(renderMarkdown('A[^x]: phrase.\n\n[^x]: note'), /A<sup>1<\/sup>: phrase/)
  assert.match(renderMarkdown('Reference[^empty]'), /Reference<sup>empty<\/sup>/)
  assert.doesNotMatch(renderMarkdown('Reference[^<img>]'), /<img>/)
})

test('manuscript previews number colliding chapter notes separately in one endnote list', () => {
  const html = renderMarkdown(['First[^1]\n\n[^1]: North.', 'Second[^1]\n\n[^1]: South.'])
  assert.match(html, /First<sup>1<\/sup>[\s\S]*Second<sup>2<\/sup>[\s\S]*<li>North\.<\/li><li>South\.<\/li>/)
})

test('combined Markdown keeps North and South footnotes separate and code literal', () => {
  const chapters = ['First[^1]\n\n[^1]: North.', 'Second[^1]\n\n[^1]: South.'] as const
  const html = renderMarkdown(combineChapters(chapters))
  assert.match(html, /First<sup>1<\/sup>[\s\S]*Second<sup>2<\/sup>/)
  assert.match(html, /<li>North\.<\/li><li>South\.<\/li>/)

  const literal = '`[^1]` and \\[^1]\n\n    [^1]: indented\n\n~~~md\n[^1]: literal\n~~~\n\n```\n[^1]\n```'
  const joined = combineChapters([chapters[0], literal + '\n\n*Again[^1]*\n\n[^1]: South.'])
  assert.ok(joined.includes(literal))
  assert.match(renderMarkdown(joined), /<em>Again<sup>2<\/sup><\/em>/)
})

test('reading, print and HTML export retain safe line breaks and strip unsafe markup', () => {
  assert.equal(renderMarkdown('Alpha<br>beta<BR />gamma'), '<p>Alpha<br>beta<br>gamma</p>\n')
  const block = renderMarkdown('Visible<br onclick="oops">line\n\n' +
    '<p style="color:red"><em>Safe</em> <img src="x"><input></p>')
  assert.match(block, /Visible<br>line/)
  assert.match(block, /<p><em>Safe<\/em>/)
  assert.doesNotMatch(block, /onclick|style=|<img|<input/)
})

test('deeply nested Markdown falls back to escaped literal text', () => {
  const stars = '*'.repeat(5000)
  const source = stars + 'Title' + stars
  assert.deepEqual(inlineTokens(source).map(t => t.raw), [source])
  assert.ok(renderMarkdown(source).includes(source))
  const unsafe = stars + '<img src=x> Title &' + stars
  assert.ok(renderMarkdown(unsafe).includes(stars + '&lt;img src=x&gt; Title &amp;' + stars))
  assert.ok(combineChapters([source + '[^1]', 'Last']).startsWith(source + '[^1]'))
  const mixed = renderMarkdown('*Start*\n\n' + source + ' &amp;\n\n*End*')
  assert.match(mixed, /<em>Start<\/em>[\s\S]*&amp;amp;[\s\S]*<em>End<\/em>/)
  assert.ok(renderMarkdown('> '.repeat(5000) + 'Title').includes('&gt; '.repeat(5000) + 'Title'))
})

test('lower headings, read-only task states and aligned GFM tables survive sanitization', () => {
  const article = document.createElement('article')
  article.innerHTML = markdown('#### Four\n##### Five\n###### Six\n\n- [x] done\n- [ ] revise\n\n| A | B |\n| --- | :---: |\n| *a* | ==b== |')
  assert.deepEqual([...article.children].map(el => el.localName), ['h4', 'h5', 'h6', 'ul', 'table'])
  assert.deepEqual([...article.querySelectorAll<HTMLInputElement>('ul > li > input[type=checkbox][disabled]')].map(box => box.checked), [true, false])
  assert.equal(article.querySelector('td > em')?.textContent, 'a')
  assert.equal(article.querySelector('td[align=center] > mark')?.textContent, 'b')
})

test('a leading ordered list retains its start number and item boundaries after sanitization', () => {
  const article = document.createElement('article')
  article.innerHTML = markdown('3. Three\n4. Four')
  assert.deepEqual([...article.querySelectorAll('ol[start="3"] > li')].map(li => li.textContent), ['Three', 'Four'])
})

test('years and longer numbers remain prose, even immediately after a list', () => {
  for (const suffix of ['.', ')']) {
    const lines = ['1945', '1968', '1989', '123456789', '0001'].map(n => n + suffix + ' We returned.')
    const article = document.createElement('article')
    article.innerHTML = markdown(['3' + suffix + ' First', ...lines].join('\n\n'))
    assert.equal(article.querySelectorAll('li').length, 1)
    assert.deepEqual([...article.querySelectorAll('p')].map(p => p.textContent), lines)
  }
})

test('ordered items retain their own numbers after sanitization, including nested and loose lists', () => {
  const article = document.createElement('article')
  article.innerHTML = markdown('3. Three\n9. Nine\n   1) One\n   4) Four\n\n9. [x] Also nine\n0. Zero')
  assert.equal(article.querySelector('ol')?.getAttribute('start'), '3')
  assert.deepEqual([...article.querySelectorAll('li')].map(li => li.getAttribute('value')), ['3','9','1','4','9','0'])
})

test('adjacent scene dividers end quotes and separate lists in the reader', () => {
  const article = document.createElement('article')
  for (const mark of ['⁂', '✦☾✦', '❧', '🌙', '*', '***']) {
    article.innerHTML = markdown('> Dear Ada.\n' + mark + '\nThe sun rose.\n\n3. First\n' + mark + '\n8. New list')
    assert.equal(article.querySelector('blockquote')?.textContent.trim(), 'Dear Ada.', mark)
    assert.deepEqual([...article.querySelectorAll('ol')].map(ol => ol.textContent.trim()), ['First', 'New list'], mark)
  }
})

test('ornaments end GFM tables before later rows can lose extra cells', () => {
  const table = 'North | South\n--- | ---\nRain | Snow'
  for (const mark of ['⁂', '✦☾✦', '🌙', '❧', '*', '#', '~']) {
    const source = table + '\n' + mark + '\nWe left.\nOne | two | three'
    const file = roundTrip(source)
    assert.deepEqual(words(source), ['North', 'South', 'Rain', 'Snow', 'We', 'left', 'One', 'two', 'three'], mark)
    assert.equal(blocks(source.split('\n')).filter(b => b.kind === 'table').length, 3)
    assert.match(markdown(file), /<\/table>\s*<hr>\s*<p dir="auto">We left\.<br>One \| two \| three<\/p>/)
    assert.match(new Marked().parse(file, {async:false}), /three/, mark)
  }
})

test('a divider outside a list still ends its last table in a standard reader', () => {
  const source = '- List\n  A | B\n  --- | ---\n  a | b\n⁂\nOne | Two | Three'
  const file = roundTrip(source)
  assert.match(new Marked().parse(file, {async:false}), /Three/)
  assert.equal(markdown(file), markdown(source))
})

test('a line of dashes under a paragraph is a scene break, never a heading', () => {
  for (const dashes of ['---', '  ----  ', '-', '--']) {
    const html = markdown(roundTrip('The end.\n' + dashes + '\nNew day.'))
    assert.doesNotMatch(html, /<h\d/)
    assert.equal(html.includes('<hr>'), dashes.trim().length > 2)
  }
})

test('dividers end paragraphs before numbered lists and Setext headings', () => {
  for (const mark of ['⁂', '#', '    ⁂', '🌙', '✦☾✦']) {
    const source = 'Before\n' + mark + '\n3. Three\n4. Four'
    const file = roundTrip(source)
    assert.equal(countWords(file), 3, mark)
    assert.match(markdown(file), /<p dir="auto">Before<\/p>\s*<hr>\s*<ol start="3">/)
    const heading = roundTrip('Before\n' + mark + '\nNew scene\n===')
    assert.match(markdown(heading), /<p dir="auto">Before<\/p>\s*<hr>\s*<h1 dir="auto">New scene<\/h1>/)
  }
})

test('an indented ornament ends a lazy quote but stays literal in code', () => {
  const source = '> Quoted.\n    ⁂\nNext.\n\n    ⁂\n    Sample\n\n~~~\n⁂\n~~~'
  const html = markdown(roundTrip(source))
  assert.match(html, /<\/blockquote>\s*<hr>\s*<p dir="auto">Next\.<\/p>/)
  assert.match(html, /<code>⁂\nSample\n<\/code>/)
  assert.match(html, /<code>⁂\n<\/code>/)
})

test('scene parsing keeps multiline code and emphasis intact', () => {
  const source = 'Read `start\n⁂\nend`.\n⁂\n*One\n  ✦\nTwo*\n\n[Three\n  ⁂\nFour](https://example.org)'
  const html = markdown(roundTrip(source))
  assert.match(html, /<code>start ⁂ end<\/code>\.<\/p>\s*<hr>/)
  assert.match(html, /<em>One<br>✦<br>Two<\/em>/)
  assert.match(html, /<a [^>]+>Three<br>⁂<br>Four<\/a>/)
})

test('list items preserve code spans and emphasis across ornament lines', () => {
  const source = '- *Before\n  ⁂\n  After*\n- `first\n  ⁂\n  second`'
  const html = markdown(roundTrip(source))
  assert.match(html, /<em>Before<br>⁂<br>After<\/em>/)
  assert.match(html, /<code>first ⁂ second<\/code>/)
})

test('an ornament inside a formatted Setext title stays part of the title', () => {
  {
    const title = '*One\n⁂\nTwo* and `a\n✦\nb`\n==='
    const html = markdown(roundTrip(title))
    assert.match(html, /^<h1 dir="auto"><em>One<br>⁂<br>Two<\/em> and <code>a ✦ b<\/code><\/h1>/)
  }
})

test('standard Markdown readers see the written dates, including inside quotes and lists', () => {
  const source = '1945. We fled.\n\n1968. We returned.\n\n1989.\n\n> 123456) Later\n\n' +
    '3. First\n9. Last\n1945. Home\n\n- 2000. Here\n\n    1945. Also here'
  const file = roundTrip(source)
  assert.equal(markdown(file), markdown(source))
  assert.ok(withoutMarkers(file).startsWith('1945\\. We fled.\n\n1968\\. We returned.\n\n1989\\.'))
  assert.ok(file.includes('> 123456\\) Later'))
  assert.ok(file.includes('3. First\n9. Last\n\n1945\\. Home'))
  const article = document.createElement('article')
  article.innerHTML = new Marked().parse(file, {async:false})
  assert.equal(article.querySelectorAll('ol').length, 1)
  assert.equal(article.querySelector('ol')?.getAttribute('start'), '3')
  for (const date of ['1945.', '1968.', '1989.', '123456)', '2000.']) assert.ok(article.textContent.includes(date))
})

test('date escapes preserve surrounding block boundaries and literal examples', () => {
  for (const previous of ['> Earlier', 'A | B\n--- | ---\nx | y', '- List']) {
    const source = previous + '\n1945. News\nOne | two | three'
    assert.equal(markdown(roundTrip(source)), markdown(source))
  }
  const code = '    1945. Code\n\n```\n1968. Code\n```\n\n`start\n1989. Code\nend`'
  assert.equal(withoutMarkers(roundTrip(code + '\n\n1945. Prose')), code + '\n\n1945\\. Prose')
  for (const source of ['1945. News\n===', '> 1945. News\n> ---']) {
    assert.equal(markdown(roundTrip(source)), markdown(source))
  }
  const mixed = '1945. News\r\n\r\n```\n1968. Code\n```'
  assert.equal(withoutMarkers(roundTrip(mixed)), '1945\\. News\n\n```\n1968. Code\n```')
})

test('a year at the start of a Setext title or table header stays visible', () => {
  for (const source of ['1945.\n---\n1968.', '1945. North | South\n--- | ---\nRain | Snow']) {
    const file = roundTrip(source)
    const ordinary = new Marked().parse(file, {async:false})
    assert.doesNotMatch(ordinary, /<ol/)
    assert.match(ordinary, /1945\./)
    assert.equal(markdown(file), markdown(source))
  }
})

test('an escaped date keeps a footnote and the following divider outside the paragraph', () => {
  const source = '1945. We fled.[^when]\n[^when]: In May.\n---\nHome at last.'
  const file = roundTrip(source)
  assert.ok(withoutMarkers(file).startsWith('1945\\.'))
  assert.equal(countWords(file), 6)
  assert.equal(renderMarkdown(file), '<p>1945. We fled.<sup>1</sup></p>\n<hr>\n<p>Home at last.</p>\n' +
    '<ol class="footnotes"><li>In May.</li></ol>')
  assert.match(new Marked().parse(file, {async:false}), /<hr>/)
  const list = '- ' + source.replaceAll('\n', '\n  ') + '\n- Next'
  assert.equal(markdown(roundTrip(list)), markdown(list))
  const title = source.replace('---\nHome at last.', 'Home at last.\n===')
  assert.equal(markdown(roundTrip(title)), markdown(title))
  const literal = source.replace('[^when]\n', '[^when][^where]\n[^where]: Prague.\n').replace('---', '===')
  assert.equal(markdown(roundTrip(literal)), markdown(literal))
})

test('escaping a date preserves a linked footnote and divider in chapter and book Markdown', () => {
  const text = '1945. We fled.[^a]\n[^a]: In May. See [map].\n[map]: https://example.org\n---\nHome at last.'
  const chapter = roundTrip(text)
  const book = roundTrip({kind:'book', title:'Journey', chapters:[{title:'Home', text}]})
  assert.equal(countWords(chapter), 6)
  for (const file of [chapter, book]) {
    const article = document.createElement('article')
    article.innerHTML = markdown(file)
    assert.equal(article.querySelector('p:has(+ hr) sup')?.textContent, '1')
    assert.equal(article.querySelector('.footnotes a')?.getAttribute('href'), 'https://example.org')
    assert.match(new Marked().parse(file, {async:false}), /<hr>/)
  }
})

test('a divider after a multiline link definition or numbered items stays outside the dated paragraph', () => {
  for (const opening of [
    '1945. We fled.\n3. Rain',
    '1945. We fled.[^a]\n[^a]: In May.\n3. Rain\n4. Snow',
    '1945. We fled.[^a]\n[^a]: See [map].\n[map]:\n  https://example.org\n  "Map title"',
  ]) {
    const text = opening + '\n---\nHome at last.'
    for (const source of [text, '- ' + text.replaceAll('\n', '\n  ') + '\n- Next']) {
      const file = roundTrip(source)
      assert.equal(markdown(file), markdown(source))
      assert.match(new Marked().parse(file, {async:false}), /<hr>/)
    }
  }
})

test('escaping a four-digit number on a later prose line preserves dividers and literal underlines', () => {
  for (const source of ['Start\n0001) Rain\n---', 'First\n0001. Rain\n===']) {
    const file = roundTrip(source)
    assert.equal(markdown(file), markdown(source))
    assert.doesNotMatch(new Marked().parse(file, {async:false}), /<h[12]>/)
  }
})

test('a numbered item and literal underline remain outside a linked footnote after date escaping', () => {
  const source = '1945. We fled.[^a]\n[^a]: See [map].\n[map]: https://example.org\n3. Rain\n==='
  const file = roundTrip(source)
  assert.match(new Marked().parse(file, {async:false}), /<ol start="3">/)
})

test('a linked note before a Setext heading keeps the surrounding list tight', () => {
  const source = '- 1945. First[^a]\n  [^a]: See [map].\n  [map]: https://example.org\n  Spring\n  ===\n- Next'
  const file = roundTrip(source)
  assert.equal(markdown(file), markdown(source))
  assert.match(markdown(file), /<h1 dir="auto">Spring<\/h1>/)
})

test('an escaped list comment ends before a footnote and the following Setext heading', () => {
  const source = 'See[^a].\n\n- <!-- note -->\n[^a]: News.\nSpring\n==='
  const file = roundTrip(source)
  assert.equal(renderMarkdown(file), '<p>See<sup>1</sup>.</p>\n<ul>\n<li>&lt;!-- note --&gt;</li>\n</ul>\n' +
    '<h1>Spring</h1>\n<ol class="footnotes"><li>News.</li></ol>')
})

test('an escaped final list comment cannot absorb a link definition or a Setext title', () => {
  for (const prefix of ['', '> ']) {
    for (const following of ['[city]: https://example.org', 'Spring\n---', 'Spring\n===', 'Next.']) {
      const source = 'See [the map][city].\n\n' + prefix +
        ('- <!-- note -->\n' + following).replaceAll('\n', '\n' + prefix)
      const file = roundTrip(source)
      assert.equal(markdown(file), markdown(source), file)
      if (following.startsWith('[')) assert.match(markdown(file), /href="https:\/\/example.org"/)
    }
  }
})

test('a literal example at the end of a list needs no extra separator', () => {
  const code = '- `<!-- note -->`\n# Title'
  assert.equal(roundTrip(code), code)
})

test('an escaped final list comment inside a quote keeps the next block outside', () => {
  for (const following of ['[city]: https://example.org', 'Spring\n===']) {
    const source = 'See [map][city].\n\n> - <!-- note -->\n' + following
    assert.equal(markdown(roundTrip(source)), markdown(source))
  }
})

test('literal ordered markers survive sanitization and HTML download without doubling default markers', () => {
  const source = '003) First\n7) Last\n\n01. Again\n9. Plain'
  const file = roundTrip(source)
  for (const html of [markdown(file), htmlDocument('List', file)]) {
    const article = document.createElement('article')
    article.innerHTML = html
    assert.deepEqual([...article.querySelectorAll('li')].map(li => li.textContent.trim()),
      ['003) First', '7) Last', '01. Again', 'Plain'])
  }
  assert.deepEqual(words(file), ['First','Last','Again','Plain'])
})

// Each key press reads the whole chapter. Timing these in Node would prove
// nothing: V8 stops early at rules that WebKit tries at every character.
function readBy(text: string, chosen: (rule: RegExp) => boolean) {
  const exec = RegExp.prototype.exec, rules = new Map<string, number>()
  RegExp.prototype.exec = function(source) {
    const match = exec.call(this, source)
    if (chosen(this)) {
      const end = match ? match.index + match[0].length : source.length
      rules.set(this.source, (rules.get(this.source) ?? 0) + end)
    }
    return match
  }
  try { lexMarkdown(text) } finally { RegExp.prototype.exec = exec }
  return rules
}
const page = ['Plain words.', 'A *b* ==c== `d` [e](https://example.org)', '- one\n- [ ] two', '1. one\n2. two',
  '> quote', '| a | b |\n|---|---|\n| c | d |', 'Title\n===', '***', '<!-- note -->'].join('\n\n') + '\n\n'

test('a Markdown rule without a leading caret reads the chapter only once', () => {
  const text = page.repeat(30) + 'Cited.[^1]\n\n[^1]: Note.'
  let anchored = 0
  const rules = readBy(text, rule => {
    if (rule.source.startsWith('^')) anchored++
    return !rule.global && !rule.source.startsWith('^')
  })
  assert.ok(anchored > 1000)
  for (const [rule, read] of rules) assert.ok(read < text.length * 2, read + ' of ' + text.length + ' by ' + rule)
})

test('the next highlight is found once, not again for each line of a paragraph', () => {
  const text = 'A line of prose\n'.repeat(500) + 'one ==two== three'
  const indexOf = String.prototype.indexOf
  let searches = 0
  String.prototype.indexOf = function(mark, from) {
    if (mark === '==') searches++
    return indexOf.call(this, mark, from)
  }
  try { lexMarkdown(text + '.') } finally { String.prototype.indexOf = indexOf }
  assert.ok(searches < 5, String(searches))
  for (const [rule, read] of readBy(text, rule => !rule.global && !rule.source.startsWith('^')))
    assert.ok(read < text.length * 2, read + ' of ' + text.length + ' by ' + rule)
  assert.match(renderMarkdown(text), /<br>one <mark>two<\/mark> three<\/p>/)
  assert.match(renderMarkdown('a\nb *c ==d== e* f\n==g=='), /<em>c <mark>d<\/mark> e<\/em> f<br><mark>g<\/mark>/)
})

test('an underline further on still makes a title, in a quote or without blank lines', () => {
  const types = (text: string) => lexMarkdown(text).map(token => token.type).join(' ')
  assert.equal(types('One\n===\ntwo\nthree\n  ==\nfour'), 'heading heading paragraph')
  assert.equal(types('- one\ntwo\n\nthree\n===\n> four\n> ===\n\nfive'), 'list space heading blockquote space paragraph')
  assert.equal(types('a\n=== \nb'), 'heading paragraph')
  assert.equal(types('a\n---\nb\n===\nc'), 'paragraph hr heading paragraph')
  const text = page.replace('Title\n===', 'Title').repeat(30)
  const rules = readBy(text, rule => rule.source.includes('(=+|-+)'))
  assert.equal(rules.size, 0)
})

test('open marks can cross a scene break, and closed ones leave it alone', () => {
  const types = (text: string) => lexMarkdown(text).map(token => token.type).join(' ')
  assert.equal(types('A *b* c\n⁂\nd\n🐑\ne'), 'paragraph hr paragraph hr paragraph')
  assert.equal(types('A *b\n⁂\nc* d\n⁂\ne'), 'paragraph hr paragraph')
  assert.equal(types('A `b` `[`\n⁂\nc] d'), 'paragraph')
  // Each mark is still open at the ornament, some of them inside another.
  for (const text of ['**A `b**\n⁂\nc` d', '*a __b*\n⁂\nc__', 'a _b\n🐑\nc_ d', 'a ~~b\n⁂\nc~~ d', '*a <b c="d*\n⁂\ne"> f'])
    assert.equal(types(text), 'paragraph', text)
  const deep = '*a _a '.repeat(31) + '*x*' + ' a_ a*'.repeat(31)
  assert.equal(types('*Hi*\n\n' + deep + '\n⁂\n'), 'paragraph space paragraph hr')
  assert.equal(types('A `b` [c\n⁂\nd](https://example.org)'), 'paragraph')
})

test('a chapter without blank lines is read in proportion to its length', () => {
  const text = '- Item\n' + 'A line of *prose*.\n⁂\n'.repeat(300)
  // The rules which can run on past an ornament or the end of a line.
  const rules = readBy(text, rule => rule.source.includes('(=+|-+)') || rule.source.startsWith('^([^\\n]+'))
  for (const [rule, read] of rules) assert.ok(read < text.length * 4, read + ' of ' + text.length + ' by ' + rule)
})

test('one key press reads the same text only once, in the editor and in the count', async () => {
  const text = 'A *line* of prose.', tokens = lexMarkdown(text)
  // The browser runs microtasks between two listeners of an event.
  await Promise.resolve()
  lexMarkdown('*line*')
  assert.equal(lexMarkdown(text, new Map()), tokens)
  const definitions = new Map([['a', {raw:'[a]: https://example.org', link:{href:'https://example.org', title:undefined}}]])
  assert.notEqual(lexMarkdown(text, definitions), tokens)
  await new Promise(resolve => setTimeout(resolve))
  assert.notEqual(lexMarkdown(text), tokens)
})

test('a divider with words between tildes is prose and leaves the rest of the chapter alone', () => {
  const article = document.createElement('article')
  for (const line of ['~~~ Three days later ~~~', '~~~Later~~~', '~~~ Three days later', '~~~~ * ~~~~']) {
    for (const gap of ['\n', '\n\n']) {
      article.innerHTML = markdown('One.' + gap + line + gap + 'Two *was* late.\n\n***\n\nThree.')
      assert.equal(article.textContent.replace(/\n/g, ''), 'One.' + line + 'Two was late.Three.')
      assert.equal(article.querySelectorAll('em, hr').length, 2, line)
    }
  }
  for (const code of ['~~~\n*x*\n~~~', '~~~ python \n*x*\n~~~', '~~~ {.py .long}\n*x*\n~~~', '```js title\n*x*\n```']) assert.match(markdown(code), /<pre[^]*\*x\*/)
})

// Edits like a writer's: letters, Return, deletions, pasted marks and undo.
const pieces = ['“Come here,” she said.', 'A *b* and ==c==', '⁂', '- one\n- two', '```\ncode\n\n```', 'Title\n===', '*a\nb* c', '> quote',
  '> She said\n> *no*.\n>\n> - one', '> quote\nlazy', 'שלום 🌙', '    code', '| a | b |\n|---|---|\n| c | d |', 'INT. HARBOUR - NIGHT\n\nMARA\n(softly)\nWait.', '## Two', '***']
const typed = ['a', ' ', '\n', '\n\n', '*', '```\n', '===', '- ', '> ', '    ', '⁂\n', '\n\n\n', '\t', '[a]: b', '<!--', '\r\n']
function* edits(count: number) {
  let text = Array.from({length:240}, (_, i) => pieces[i % 5 ? 0 : i / 5 % pieces.length]).join('\n\n') + '\n', seed = 7
  const random = (n: number) => (seed = seed * 48271 % 2147483647) % n
  for (let i = 0; i < count; i++) {
    const at = i % 9 ? random(text.length) : text.length, before = text
    text = text.slice(0, at) + typed[random(typed.length - (i % 20 ? 3 : 0))] + text.slice(at + random(3) * random(12))
    yield text
    if (i % 20 === 0) yield text = before
  }
}
const soon = () => new Promise(resolve => setTimeout(resolve))
const brackets = '[a]\n\n'.repeat(500)

test('only the paragraphs around an edit are read again, with the same tokens, lines and prose as the whole chapter', async () => {
  const texts = [...edits(400)], results: string[] = []
  let kept = 0, lines = 0, before = new Set<unknown>()
  const read = (text: string) => JSON.stringify([lexMarkdown(text), blocks(text.split('\n')), bodyText(text)])
  for (const text of texts) {
    results.push(read(text))
    const rows = blocks(text.split('\n'))
    kept += rows.filter(row => before.has(row)).length
    lines += rows.length
    before = new Set(rows)
    await soon()
  }
  assert.ok(kept > lines * .7, kept + ' of ' + lines)
  for (const [i, text] of texts.entries()) {
    // Nothing of a chapter with brackets is kept for the next one.
    lexMarkdown(brackets)
    await soon()
    assert.ok(read(text) === results[i], text)
    await soon()
  }
})

test('a tilde divider becomes code when a closing fence is typed far below it', async () => {
  const text = 'Rain.\n\n~~~ Three days later\n\n' + 'Rain.\n\n'.repeat(400)
  const read = (value: string) => JSON.stringify([lexMarkdown(value), blocks(value.split('\n'))])
  lexMarkdown(text)
  await soon()
  const typed = read(text + '~~~\n')
  lexMarkdown(brackets)
  await soon()
  assert.ok(read(text + '~~~\n') === typed)
})

test('tildes typed one by one far below a divider turn it into code, as in the whole chapter', async () => {
  const prose = 'Rain.\n\n'.repeat(400)
  let text = prose
  // Each key continues from the paragraphs kept by the one before.
  for (const added of [...'~~~ Days later\n\n', prose, ...'~~~']) {
    text += added
    lexMarkdown(text)
    await soon()
  }
  const typed = JSON.stringify(lexMarkdown(text))
  lexMarkdown(brackets)
  await soon()
  assert.ok(typed === JSON.stringify(lexMarkdown(text)))
})

test('spaces at the end of a chapter belong to the paragraph typed after them', async () => {
  const text = 'Rain.\n\n'.repeat(400)
  for (const end of ['\t', '  ', '\n ', '⁂\n ']) {
    lexMarkdown(text + end)
    assert.equal(lexMarkdown(text + end + 'She').map(token => token.raw).at(-1), end.replace(/^[^]*\n/, '') + 'She', JSON.stringify(end))
    await soon()
  }
})

test('editing many paragraphs of a long chapter does not keep every version of it in memory', async () => {
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc')
  const heap = () => { collect(); return memoryUsage().heapUsed / 1e6 }
  const row = '| A lantern on the pier | A letter under the stone |'
  const paragraphs = Array.from({length:3000}, (_, i) => i % 10 ? 'Rain fell on the grey roof and she held the lantern, ' + i : row + '\n|---|---|\n' + row)
  let rows = blocks([]), before = 0
  for (let i = 0; i < 160; i++) {
    // The table above it is read again too.
    paragraphs[i * 10 + 1] = 'She wrote one more word, ' + i
    rows = blocks(paragraphs.join('\n\n').split('\n'))
    await soon()
    if (i === 9) before = heap()
  }
  // Each version of this chapter is almost 0.2 MB.
  const grown = heap() - before
  assert.ok(rows.length > 6000 && grown < 5, grown + ' MB')
})

test('a chapter read by the rules of older files leaves nothing for the current ones', async () => {
  const text = 'Rain.\n\n'.repeat(400) + '🐑 🐑\n\nEnd'
  const type = () => lexMarkdown(text + '.').at(-3)?.type
  lexMarkdown(text)
  assert.equal(formerly(() => { lexMarkdown(text); return type() }), 'paragraph')
  assert.equal(type(), 'hr')
})

// WebKit doesn't compile every rule, and where one of the others doesn't match it
// goes on to the end of the chapter. Node can't show how slow that is, so see to
// it that every rule tried for each paragraph is held to the start.
test('no rule goes over the rest of the chapter for each paragraph', t => {
  const dialogue = Array.from({length:60}, (_, i) => '“Wait ' + i + '.”'), exec = RegExp.prototype.exec
  const loose = new Map<string, number>()
  t.after(() => { RegExp.prototype.exec = exec })
  for (const chapter of [dialogue, dialogue.map(line => '- ' + line), ['<sigh> Hm.', ...dialogue], dialogue.map(line => line + '\n***')]) {
    const text = chapter.join('\n\n')
    loose.clear()
    RegExp.prototype.exec = function(this: RegExp, from: string) {
      if (!this.sticky && from.length > text.length / 2) {
        const rule = this.source.slice(0, 80)
        loose.set(rule, (loose.get(rule) ?? 0) + 1)
      }
      return exec.call(this, from)
    }
    lexMarkdown(text)
    formerly(() => lexMarkdown(text))
    RegExp.prototype.exec = exec
    assert.deepEqual([...loose].filter(([, times]) => times > 10), [], text.slice(0, 20))
  }
})
