// npm run build, then node tests/find-browser.mjs with local Playwright and WebKit.
// Happy DOM has no layout, so check here that closing Find leaves the page where
// it is, with nothing marked on it.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {after, test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {blankEntry, iso, shift} from '../src/journal.ts'

const {webkit} = createRequire(import.meta.url)('playwright')
const browser = await webkit.launch({executablePath:process.env.WEBKIT})
after(() => browser.close())
const errors = [], journalId = crypto.randomUUID(), old = shift(iso(), -3)
const text = 'The first lantern was lit.\n\n' + 'She waited by the gate for him.\n\n'.repeat(80) + 'The last line'

async function open(t) {
  const page = await browser.newPage({viewport:{width:1120, height:800}, reducedMotion:'reduce'})
  t.after(() => page.close())
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.stack))
  await page.route('**/*', route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (!path.startsWith('/api/'))
      return route.fulfill({path:fileURLToPath(new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url))})
    if (request.method() === 'PUT') {
      const draft = request.postDataJSON()
      draft.revision++
      return route.fulfill({json:draft})
    }
    return route.fulfill({json:{'/api/health':{app:'wordhoard', journalId}, '/api/projects':{projects:[]}, '/api/day-drafts':{dayDrafts:[]},
      [`/api/entries/${old}/chapters`]:{chapters:[]},
      '/api/entries':{entries:[{...blankEntry(iso()), text, revision:1}, {...blankEntry(old), text:'A lantern in the rain.', revision:1}]}}[path] ?? {}})
  })
  await page.goto('http://127.0.0.1:7590/')
  await page.waitForSelector('#editor')
  await page.evaluate(() => document.fonts.ready)
  return page
}
const state = page => page.locator('#editor').evaluate(ed => ({start:ed.selectionStart, end:ed.selectionEnd, text:ed.value, y:Math.round(scrollY)}))

for (const [way, close] of Object.entries({
  Escape:page => page.keyboard.press('Escape'),
  'the close button':page => page.click('#find-close'),
  'an arrow and Escape':async page => { await page.click('#find-next'); await page.keyboard.press('Escape') },
})) test('closing Find with ' + way + ' stays at the word found, ready to write after it', async t => {
  const page = await open(t)
  await page.locator('#editor').evaluate(ed => { ed.focus(); ed.setSelectionRange(ed.value.length) })
  await page.keyboard.type('.')
  const written = await state(page)
  assert.ok(written.y > 1000)
  await page.keyboard.press('Meta+f')
  await page.keyboard.type('lantern')
  const found = await state(page)
  assert.ok(found.y < 100)
  await close(page)
  await page.waitForTimeout(400)
  assert.deepEqual(await state(page), {start:17, end:17, text:written.text, y:found.y})
  await page.keyboard.type('s')
  const {text, y} = await state(page)
  assert.equal(text, written.text.replace('lantern', 'lanterns'))
  assert.equal(y, found.y)
  assert.deepEqual(errors, [])
})

test('a past day looks the same after Find as before', async t => {
  const page = await open(t)
  await page.keyboard.press('Meta+p')
  await page.fill('#switch-query', old)
  await page.keyboard.press('Enter')
  await page.waitForSelector('#main > article.prose')
  const look = () => page.screenshot({animations:'disabled', caret:'hide'})
  await page.mouse.click(5, 500)
  const before = await look()
  for (const close of [() => page.keyboard.press('Escape'), () => page.click('#find-close')]) {
    await page.keyboard.press('Meta+f')
    await page.keyboard.type('lantern')
    assert.equal(await page.textContent('#find-count'), '1 of 1')
    await close()
    await page.mouse.move(5, 500)
    await page.waitForTimeout(400)
    assert.equal(await page.evaluate(() => document.activeElement.className), 'prose')
    assert.ok(before.equals(await look()))
  }
  assert.deepEqual(errors, [])
})
