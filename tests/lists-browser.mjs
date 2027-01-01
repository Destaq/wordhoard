// npm run build, then node tests/lists-browser.mjs with local Playwright.
// Set BROWSER=webkit for the engine of the Mac app. The default is Chromium.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {after, test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {blankEntry, iso} from '../src/journal.ts'

const engine = process.env.BROWSER ?? 'chromium'
const browser = await createRequire(import.meta.url)('playwright')[engine].launch({executablePath:engine === 'chromium' ? process.env.CHROMIUM : process.env.WEBKIT})
after(() => browser.close())
const long = 'the ferry left before dawn, and nobody on the quay waved to her as she went out past the lock. '.repeat(3)
const text = [`- Bullet, ${long}`, `* Star, ${long}`, `  - Nested, ${long}`, `\t- Tab, ${long}`, `9. Nine, ${long}`, `10. Ten, ${long}`, `100. Hundred, ${long}`,
  `- [ ] Task, ${long}`, `  - [x] Done, ${long}`, '', `> - Quoted, ${long}`, '', `- פריט ${'המעבורת יצאה לפני עלות השחר ואיש לא נופף לה '.repeat(4)}`].join('\n')

async function open(style, options = {}, words = text) {
  const page = await browser.newPage({reducedMotion:'reduce', viewport:{width:900, height:700}, ...options})
  page.setDefaultTimeout(6000)
  await page.addInitScript(style => localStorage.setItem('ink:style', JSON.stringify(style)), style)
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/api/')) return route.fulfill({path:fileURLToPath(new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url))})
    const api = {'/api/health':{app:'wordhoard', journalId:crypto.randomUUID()}, '/api/projects':{projects:[]}, '/api/day-drafts':{dayDrafts:[]},
      '/api/entries':{entries:[{...blankEntry(iso()), text:words, revision:1}]}}
    return route.fulfill({json:api[path] ?? route.request().postDataJSON() ?? {}})
  })
  await page.goto('http://127.0.0.1:7590/')
  await page.waitForSelector('#editor')
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(150)
  return page
}
// Where the words of each row start, from the edge the line starts on.
const rows = page => page.evaluate(() => [...document.querySelectorAll('#editor>:is(.item,.task)')].map(line => {
  const words = [...line.childNodes].findLast(node => node instanceof Text), range = document.createRange(), rtl = getComputedStyle(line).direction === 'rtl'
  range.setStart(words, words.data.length - words.data.trimStart().length)
  range.setEnd(words, words.data.trimEnd().length)
  const box = line.getBoundingClientRect(), starts = new Map()
  for (const rect of range.getClientRects()) {
    const at = rtl ? box.right - rect.right : rect.left - box.left, y = Math.round(rect.top / 8)
    if (rect.width > 1) starts.set(y, Math.min(at, starts.get(y) ?? Infinity))
  }
  return [...starts.values()]
}))

test('every row of an item starts under its words, in each font, on a phone and with the caret in it', async () => {
  for (const [face, size, options] of [['serif', 21], ['lora', 17], ['sans', 21], ['mono', 28], ['serif', 19, {viewport:{width:390, height:760}}]]) {
    const page = await open({face, size, theme:'day', spacing:1.75}, options)
    for (const at of [undefined, 4, text.indexOf('Quoted'), text.indexOf('פריט')]) {
      if (at !== undefined) await page.locator('#editor').evaluate((ed, at) => { ed.focus(); ed.setSelectionRange(at) }, at)
      const found = await rows(page), names = ['bullet', 'star', 'nested', 'tab', 'nine', 'ten', 'hundred', 'task', 'done', 'quoted', 'hebrew']
      assert.equal(found.length, names.length)
      for (const [i, starts] of found.entries()) {
        const seen = `${face} ${size} ${at} ${names[i]} ${starts}`
        assert.ok(starts.length > 1, seen)
        // WebKit gives the later rows in whole pixels.
        for (const start of starts) assert.ok(Math.abs(start - starts[0]) < 1.5, seen)
      }
      const [bullet, , nested, tab, nine, ten, hundred, task, done] = found.map(([first]) => first)
      assert.ok(nested > bullet + size * .7 && tab > bullet + size * .7 && done > task + size * .7 && nine < ten && ten < hundred)
    }
    await page.close()
  }
})

test('a list nested many times over still has room for its words on a phone', async () => {
  for (const mark of ['-', '- [ ]']) {
    const deep = Array.from({length:10}, (_, i) => '    '.repeat(i) + `${mark} Level ${i}, ${long}`).join('\n')
    const page = await open({face:'serif', size:19, theme:'day', spacing:1.75}, {viewport:{width:390, height:760}}, deep)
    const room = await page.evaluate(() => [...document.querySelectorAll('#editor>:is(.item,.task)')].map(line => line.clientWidth - parseFloat(getComputedStyle(line).paddingLeft)))
    assert.equal(room.length, 10)
    assert.ok(Math.min(...room) > 140, room.join())
    await page.close()
  }
})

test('a list typed from nothing keeps what was typed, and its keys do what they did', async () => {
  const page = await open({face:'serif', size:21, theme:'day', spacing:1.75}), value = () => page.locator('#editor').evaluate(ed => ed.value)
  await page.locator('#editor').evaluate(ed => { ed.value = ''; ed.focus(); ed.setSelectionRange(0) })
  await page.keyboard.type('- ')
  assert.equal(await page.locator('#editor .dot').count(), 1)
  const caret = () => page.locator('#editor').evaluate(ed => ed.caretRect(ed.selectionEnd).left)
  const empty = await caret()
  await page.keyboard.type('Rope')
  await page.keyboard.press('Enter')
  assert.equal(await value(), '- Rope\n- ')
  assert.ok(Math.abs(await caret() - empty) < 1.5)
  await page.keyboard.type('Oil')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  assert.equal(await value(), '- Rope\n- Oil\n\n')
  await page.locator('#editor').evaluate(ed => ed.setSelectionRange(9))
  await page.keyboard.press('Backspace')
  assert.equal(await value(), '- Rope\n-Oil\n\n')
  await page.keyboard.type(' ')
  await page.keyboard.press('Tab')
  assert.equal(await value(), '- Rope\n- \tOil\n\n')
  await page.close()
})
