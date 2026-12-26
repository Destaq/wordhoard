// iPhone and iPad layout, as far as it can be checked without a browser. The
// views themselves are checked by touch-browser.mjs.
import './dom.mjs'
import {installHost} from './ios-host.ts'
import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import test from 'node:test'

const file = (name: string) => readFile(new URL('../public/' + name, import.meta.url), 'utf8')

test('hover styles only apply where the pointer can hover', async () => {
  for (const name of (await readdir(new URL('../public/', import.meta.url))).filter(name => name.endsWith('.css'))) {
    const css = await file(name), open: string[] = []
    let from = 0
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '{') {
        const selector = css.slice(from, i)
        if (selector.includes(':hover') && !selector.trim().startsWith('@')) {
          assert.ok(open.some(rule => rule.replaceAll(' ', '').includes('@media(hover:hover)')), name + ': ' + selector.trim())
        }
        open.push(selector)
        from = i + 1
      } else if (css[i] === '}' || css[i] === ';') {
        if (css[i] === '}') open.pop()
        from = i + 1
      }
    }
    assert.equal(open.length, 0, name)
  }
})

test('touch styles come last and never load for a mouse', async () => {
  const sheets = (await file('index.html')).match(/<link rel="stylesheet"[^>]*>/g) ?? []
  assert.equal(sheets.at(-1), '<link rel="stylesheet" href="/touch.css" media="(pointer:coarse)">')
})

test('a tap on a chart writes the nearest value under it', async () => {
  installHost()
  const {showValue, valueHint} = await import('../src/chart-values.ts')
  document.body.innerHTML = `<section><div class="ins-cadence"><i title="Sentence 1 · 4 words"></i><i title="Sentence 2 · 9 words"></i></div>
    <div class="ins-scale"></div>${valueHint('Tap a bar for its length.')}</section><p id="elsewhere"></p>`
  const chart = document.querySelector('.ins-cadence')!, bars = [...chart.children]
  bars.forEach((bar, i) => { bar.getBoundingClientRect = () => new window.DOMRect(i * 10, 50, 4, 50) })
  const line = document.querySelector('.ins-value')!
  assert.equal(line.textContent, 'Tap a bar for its length.')
  const tap = (x: number, y: number, target: Element) => {
    target.addEventListener('click', event => showValue(event as MouseEvent), {once:true})
    target.dispatchEvent(new window.MouseEvent('click', {clientX:x, clientY:y, bubbles:true}))
  }
  tap(8, 5, chart)
  assert.equal(line.textContent, 'Sentence 2 · 9 words')
  assert.deepEqual([...document.querySelectorAll('.picked')], [bars[1]])
  tap(1, 5, chart)
  assert.equal(line.textContent, 'Sentence 1 · 4 words')
  assert.deepEqual([...document.querySelectorAll('.picked')], [bars[0]])
  assert.equal(document.querySelectorAll('.ins-value').length, 1)
  tap(1, 5, document.querySelector('#elsewhere')!)
  assert.equal(line.textContent, 'Sentence 1 · 4 words')
})
