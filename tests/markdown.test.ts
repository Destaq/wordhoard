import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { combineChapters, inlineTokens, markdown, renderMarkdown, safeLink } from '../src/markdown.ts'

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
