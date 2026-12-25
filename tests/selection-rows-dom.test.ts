import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {markdown} from '../src/markdown.ts'
import {installClipboard} from '../src/editor.ts'
import {splitRows, withoutRows} from '../src/selection-rows.ts'

Object.defineProperty(globalThis, 'HTMLTextAreaElement', {value:window.HTMLTextAreaElement})

const read = (text: string) => {
  document.body.innerHTML = '<article class="prose">' + markdown(text, {}) + '</article>'
  const article = document.querySelector('.prose')
  assert.ok(article)
  return article
}
const rows = (el: Element) => [...el.querySelectorAll('[data-row]')].map(row => row.textContent?.trim())

test('each row of a page for reading that ends inside its paragraph has an element', () => {
  const article = read('Rain *all* day.\nFog.\nSnow.\n\nOne line.\n\n*Slowly,\nslowly.*\n\n- Boats\n  - Tern\n- [ ] Oars\n  - Two\n- Rope')
  splitRows(document)
  assert.deepEqual(rows(article), ['Rain all day.', 'Fog.', 'Slowly,', 'Boats', 'Oars'])
  assert.equal(article.querySelector('li>input')?.parentElement?.nodeName, 'LI')
  for (const row of article.querySelectorAll('[data-row]')) assert.match(row.nextElementSibling?.nodeName ?? '', /^(BR|UL)$/)
})

test('words outside a paragraph have an element, an empty row has none', () => {
  document.body.innerHTML = '<article class="prose">Only words<p>a<br><br>b</p>\n</article>'
  splitRows(document)
  assert.equal(document.querySelector('.prose')?.innerHTML, '<span data-row="">Only words</span><p><span data-row="">a</span><br><br>b</p>\n')
})

test('an item keeps its paragraphs, quotes and lists as they were', () => {
  const item = (html: string) => {
    document.body.innerHTML = '<article class="prose"><ul><li>' + html + '</li></ul></article>'
    splitRows(document)
    return document.querySelector('.prose li')?.innerHTML
  }
  const kept = '<p><input type="checkbox" checked="">a</p>\n<ul><li>b</li></ul>'
  assert.equal(item(kept), kept)
  assert.equal(item('a<blockquote><p>b</p></blockquote><ul><li>c</li></ul>'), '<span data-row="">a</span><blockquote><p>b</p></blockquote><ul><li>c</li></ul>')
  assert.equal(item('<h2>a</h2>b <em>c</em>'), '<h2>a</h2><span data-row="">b <em>c</em></span>')
})

test('a page can be split by itself', () => {
  document.body.innerHTML = '<article class="prose">Only words<p>a</p></article>'
  const article = document.querySelector('.prose')
  assert.ok(article)
  splitRows(article)
  assert.equal(article.innerHTML, '<span data-row="">Only words</span><p>a</p>')
})

test('spaces after the last word and the line breaks of code have an element', () => {
  document.body.innerHTML = '<article class="prose"><p>a <em>b </em></p><ul><li>c\n<ul><li>d</li></ul></li></ul><pre><code>e\n\n  f\n</code></pre></article>'
  splitRows(document)
  assert.equal(document.querySelector('.prose')?.innerHTML, '<p>a <em>b<span data-space=""> </span></em></p>' +
    '<ul><li><span data-row="">c<span data-space="">\n</span></span><ul><li>d</li></ul></li></ul>' +
    '<pre><code>e<span data-end="">\n\n</span>  f<span data-end="">\n</span></code></pre>')
})

test('a copy has neither rows nor marks', () => {
  const text = 'Rain *all* day.\nFog. \n\n- Boats\n  - Tern\n\n```\na\nb\n```', plain = read(text).innerHTML
  const article = read(text)
  splitRows(document)
  for (const el of article.querySelectorAll('p,li')) { el.setAttribute('data-sel', 'line'); el.setAttribute('style', '--cut: none') }
  assert.notEqual(article.innerHTML, plain)
  const copy = article.cloneNode(true)
  assert.ok(copy instanceof Element)
  withoutRows(copy)
  assert.equal(copy.innerHTML, plain)

  installClipboard()
  const range = document.createRange()
  range.selectNodeContents(article)
  document.getSelection()?.addRange(range)
  const data = new DataTransfer()
  article.dispatchEvent(new ClipboardEvent('copy', {clipboardData:data, bubbles:true, cancelable:true}))
  assert.match(data.getData('text/html'), /<p dir="auto">Rain <em>all<\/em> day\.<br>Fog\. <\/p>/)
})
