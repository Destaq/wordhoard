// npm run build, then node tests/at-links-browser.mjs with local Playwright.
// Set BROWSER=webkit for the engine of the Mac app. The default is Chromium.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {after, test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {blankEntry, iso, shift} from '../src/journal.ts'
import {dateText} from '../src/at-dates.ts'

const engine = process.env.BROWSER ?? 'chromium'
const browser = await createRequire(import.meta.url)('playwright')[engine].launch({executablePath:engine === 'chromium' ? process.env.CHROMIUM : process.env.WEBKIT})
after(() => browser.close())
const today = iso(), past = shift(today, -3), url = 'http://127.0.0.1:7590/'
const filler = Array.from({length:40}, (_, i) => `Paragraph ${i + 1}. The ferry left before dawn, and nobody on the quay waved to her as she went out past the lock.`).join('\n\n')
const book = (title, more = {}) => ({id:crypto.randomUUID(), kind:'book', title, archived:false, revision:1, updatedAt:2,
  chapters:[{id:crypto.randomUUID(), title:'One', text:'The ferry left.'}, {id:crypto.randomUUID(), title:'Two', text:filler}], ...more})
const lighthouse = book('The Lighthouse'), notes = book('Ferry Notes')
const errors = []

async function open(text, options = {}) {
  const page = await browser.newPage({reducedMotion:'reduce', viewport:{width:1000, height:700}, locale:'en-US', ...options})
  page.setDefaultTimeout(6000)
  page.on('pageerror', error => errors.push(error.stack))
  await page.route('**/*', route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (!path.startsWith('/api/')) return route.fulfill({path:fileURLToPath(new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url))})
    if (request.method() === 'PUT') {
      const draft = request.postDataJSON()
      draft.revision++
      if (draft.activity) draft.activity.revision++
      return route.fulfill({json:draft})
    }
    if (/chapters$/.test(path)) return route.fulfill({json:{chapters:[]}})
    const api = {'/api/health':{app:'wordhoard', journalId:crypto.randomUUID()}, '/api/projects':{projects:[lighthouse, notes]}, '/api/day-drafts':{dayDrafts:[]},
      '/api/entries':{entries:[{...blankEntry(today), text, revision:1},
        {...blankEntry(past), text:`${filler}\n\nSee @${dateText(shift(today, -4))} there.\n\n${filler}`, revision:1}]}}
    return route.fulfill({json:api[path] ?? {}})
  })
  if (options.host) await page.addInitScript(host => {
    window.wordhoardHost = host
    window.webkit = {messageHandlers:{wordhoard:{postMessage:async () => ({})}}}
  }, options.host)
  await page.goto(url)
  await page.waitForSelector('#editor')
  return page
}
const value = page => page.locator('#editor').evaluate(ed => ed.value)
const place = (page, at) => page.locator('#editor').evaluate((ed, at) => { ed.focus(); ed.setSelectionRange(at) }, at)
const rows = page => page.locator('.at-list [role=option]').count()
const where = page => page.evaluate(() => [Math.round(scrollY), document.querySelector('#editor')?.selectionStart])
const mod = await browser.newPage().then(async page => { const mac = await page.evaluate(() => navigator.platform.startsWith('Mac')); await page.close(); return mac ? 'Meta' : 'Control' })
after(() => assert.deepEqual(errors, []))

test('the list stands at the @, inside the window, and the keys that choose go no further', async () => {
  const page = await open(filler)
  await place(page, filler.length)
  await page.keyboard.type(' Meet @')
  const boxes = await page.evaluate(() => {
    const ed = document.querySelector('#editor'), caret = ed.caretRect(ed.value.length - 1), list = document.querySelector('.at-list').getBoundingClientRect()
    return {caret:{left:caret.left, top:caret.top, bottom:caret.bottom}, list:{left:list.left, top:list.top, bottom:list.bottom, right:list.right}, dock:document.querySelector('#dock').getBoundingClientRect().top, width:innerWidth}
  })
  assert.ok(Math.abs(boxes.list.left - boxes.caret.left) < 2 || boxes.list.right > boxes.width - 12, JSON.stringify(boxes))
  assert.ok(boxes.list.top >= boxes.caret.bottom || boxes.list.bottom <= boxes.caret.top, JSON.stringify(boxes))
  assert.ok(boxes.list.top >= 0 && boxes.list.bottom <= boxes.dock, JSON.stringify(boxes))
  assert.equal(await page.evaluate(() => document.activeElement.id), 'editor')
  await page.keyboard.press('Enter')
  assert.equal(await value(page), filler + ' Meet @\n')
  await page.keyboard.type('@tomorrow')
  await page.keyboard.press('Enter')
  const tomorrow = dateText(shift(today, 1))
  assert.equal(await value(page), filler + ' Meet @\n@' + tomorrow)
  await page.keyboard.type(', then')
  assert.equal(await value(page), filler + ` Meet @\n@${tomorrow}, then`)
  await page.keyboard.press(mod + '+z')
  await page.keyboard.press(mod + '+z')
  assert.equal(await value(page), filler + ' Meet @\n@tomorrow')
  // A native Backspace works on the list as well.
  await page.keyboard.type(' @ferx')
  assert.equal(await rows(page), 0)
  await page.keyboard.press('Backspace')
  assert.equal(await rows(page), 1)
  await page.keyboard.press('Tab')
  assert.match(await value(page), new RegExp(`\\[Ferry Notes\\]\\(wordhoard:manuscript/${notes.id}\\)$`))
  await page.keyboard.type('.')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  assert.ok((await value(page)).endsWith(' Ferry Notes'))
  await page.keyboard.press(mod + '+z')
  assert.ok((await value(page)).endsWith(')'))
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('X')
  assert.match(await value(page), /\[Ferry NoteXs\]\(|\[Ferry NotesX\]\(/)
  await page.close()
})

test('ordinary typing comes out letter for letter', async () => {
  const page = await open('')
  await page.focus('#editor')
  const text = 'Write to mara@example.com @ 5 or @5pm, says @tom\nand @sam_b @ the lock. @friday\t@@ `@today` @December 3'
  for (const part of text.split(/([\n\t])/)) {
    if (part === '\n') await page.keyboard.press('Enter')
    // A Tab after a whole date chooses it, so leave the list first.
    else if (part === '\t') { await page.keyboard.press('Escape'); await page.keyboard.press('Space') }
    else await page.keyboard.type(part)
  }
  assert.equal(await value(page), text.replace('\t', ' '))
  await page.close()
})

test('a date typed out in full and a name keep their Return', async () => {
  const page = await open('')
  await page.focus('#editor')
  // One in the form of this reader's language, one in another
  for (const text of ['Seen @December 31, 2026', 'Seen @31 December 2026', 'Dinner with @ferry']) {
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }
  assert.equal(await value(page), 'Seen @December 31, 2026\nSeen @31 December 2026\nDinner with @ferry\n')
  await page.close()
})

test('deleting at a title link takes the link, the word or the line, and never leaves an address', async () => {
  const page = await open(''), link = `[Ferry](wordhoard:manuscript/${notes.id})`
  const mac = mod === 'Meta', word = (mac ? 'Alt' : 'Control') + '+Backspace'
  const after = async (text, at, ...keys) => {
    await page.locator('#editor').evaluate((ed, text) => { ed.value = text }, text)
    await place(page, at)
    for (const key of keys) await page.keyboard.press(key)
    return value(page)
  }
  assert.equal(await after('See ' + link, 4 + link.length, 'Backspace'), 'See Ferry')
  assert.equal(await after(`See *${link}*`, 6 + link.length, 'Backspace', 'Backspace'), 'See *Ferr*')
  assert.equal(await after('See ' + link, 10, word), 'See ')
  assert.equal(await after('See ' + link, 5, ...Array(5).fill('Shift+ArrowRight'), 'Backspace'), 'See ')
  if (mac) assert.equal(await after('See ' + link, 4 + link.length, 'Meta+Backspace'), '')
  await page.close()
})

test('in a low window the list gets shorter and leaves the tools and its line free', async () => {
  const page = await open(filler, {viewport:{width:1000, height:330}})
  await place(page, filler.length)
  await page.keyboard.type(' @')
  await page.waitForTimeout(100)
  const {list, line, dock, rows, height} = await page.evaluate(() => {
    const ed = document.querySelector('#editor'), box = document.querySelector('.at-list'), {top, bottom} = box.getBoundingClientRect(), options = box.firstElementChild
    return {list:{top, bottom}, line:ed.caretRect(ed.selectionEnd), dock:document.querySelector('#dock').getBoundingClientRect().top, rows:options.scrollHeight, height:options.clientHeight}
  })
  const seen = JSON.stringify({list, line, dock, rows, height})
  assert.ok(list.top >= 0 && list.bottom <= dock, seen)
  assert.ok(list.bottom <= line.top || list.top >= line.bottom, seen)
  assert.ok(rows > height && height > 40, seen)
  // The arrows still reach the last row.
  await page.keyboard.press('ArrowUp')
  assert.ok(await page.evaluate(() => { const row = document.querySelector('.at-list [aria-selected=true]').getBoundingClientRect(), box = document.querySelector('.at-list').getBoundingClientRect(); return row.top >= box.top && row.bottom <= box.bottom }))
  await page.close()
})

test('a long title keeps its line on a phone, and the note beside it goes under it', async () => {
  const titles = [lighthouse.title, notes.title]
  lighthouse.title = notes.title = 'The Long Way Home from the Lighthouse'
  const page = await open('', {viewport:{width:390, height:760}});
  [lighthouse.title, notes.title] = titles
  await page.focus('#editor')
  await page.keyboard.type('@the long')
  const cut = await page.locator('.at-list [role=option] span').evaluateAll(spans => spans.map(span => span.scrollWidth > span.clientWidth))
  assert.deepEqual(cut, [false, false])
  await page.close()
})

test('the list leaves with a click elsewhere, and a click on a row keeps the caret in the text', async () => {
  const page = await open('Rain.\n\nMore.')
  await place(page, 5)
  await page.keyboard.type(' @')
  await page.click('#editor .ln:nth-child(3)')
  await page.waitForFunction(() => !document.querySelector('.at-list'))
  await place(page, 7)
  await page.keyboard.press('Backspace')
  await page.keyboard.type('@tomor')
  await page.click('.at-list [role=option]')
  await page.keyboard.type('!')
  assert.equal(await value(page), `Rain. @${dateText(shift(today, 1))}!\n\nMore.`)
  await page.close()
})

test('a link opens by click and by key, and the way back is the same line on the same spot', async () => {
  const text = `${filler}\n\nSee @${dateText(past)} and [the light](wordhoard:manuscript/${lighthouse.id}).\n\n${filler}`
  const page = await open(text)
  await place(page, text.indexOf('See'))
  await page.locator('#editor .link').first().evaluate(link => scrollTo(0, scrollY + link.getBoundingClientRect().top - 300))
  // A plain click is for the caret.
  await page.click('#editor .link >> nth=0')
  assert.equal(await page.locator('#editor').count(), 1)
  for (const [n, open] of [[0, () => page.click('#editor .link >> nth=0', {modifiers:[mod]})], [1, () => page.click('#editor .link >> nth=1', {modifiers:[mod]})],
    [0, () => page.keyboard.press('Alt+Enter')]]) {
    if (n === 0) await place(page, text.indexOf('@') + 4)
    await page.waitForTimeout(150)
    const before = await where(page)
    const seen = await page.locator('#editor .link').nth(n).evaluate(link => link.getBoundingClientRect().top)
    await open()
    await page.waitForSelector(n ? '.project-top' : '.write>article')
    if (n) assert.equal((await page.textContent('.heading-wrap')).trim(), 'The Lighthouse')
    await page.click('.go-back button')
    await page.waitForSelector('#editor[data-date]')
    await page.waitForTimeout(150)
    const now = await page.locator('#editor .link').nth(n).evaluate(link => link.getBoundingClientRect().top)
    assert.ok(Math.abs(now - seen) < 2, `${seen} ${now} ${before} ${await where(page)}`)
    assert.equal(await page.evaluate(() => document.activeElement.id), 'editor')
    assert.equal(await page.locator('.go-back').count(), 0)
  }
  // The browser's own Back does the same.
  await page.click('#editor .link >> nth=0', {modifiers:[mod]})
  await page.waitForSelector('.write>article')
  // On a page for reading, a click is enough, and Return on the link.
  const link = page.locator('.write>article .link')
  await link.scrollIntoViewIfNeeded()
  const top = await link.evaluate(link => link.getBoundingClientRect().top)
  await link.focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.write>article')?.textContent === 'No journal entry for this day.')
  await page.goBack()
  await page.waitForFunction(() => document.querySelector('.write>article .link'))
  await page.waitForTimeout(100)
  assert.ok(Math.abs(await link.evaluate(link => link.getBoundingClientRect().top) - top) < 2)
  await page.goBack()
  await page.waitForSelector('#editor[data-date]')
  await page.close()
})

test('VoiceOver presses a link without a pointer', async () => {
  const page = await open(`See @${dateText(past)}.`)
  assert.equal(await page.getByRole('link', {name:'@' + dateText(past)}).count(), 1)
  await page.locator('#editor .link').evaluate(link => link.click())
  await page.waitForSelector('.write>article')
  await page.close()
})

test('on a phone a tap opens a link while the keyboard is away, and places the caret while writing', async () => {
  const page = await open(`Rain. See @${dateText(past)} and more words after it.`, {viewport:{width:390, height:760}, hasTouch:true, ...(engine === 'webkit' && {isMobile:true}),
    host:{platform:'ios', idiom:'phone', version:'1.2', can:{}}})
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'editor')
  await page.tap('#editor .link')
  await page.waitForSelector('.write>article')
  await page.tap('.go-back button')
  await page.waitForSelector('#editor')
  await page.evaluate(() => { document.querySelector('#editor').focus(); document.querySelector('#editor').setSelectionRange(2) })
  await page.tap('#editor .link')
  await page.waitForTimeout(100)
  assert.equal(await page.locator('#editor').count(), 1)
  await page.evaluate(() => { const link = document.querySelector('#editor .link'); document.getSelection().collapse(link.firstChild, 4) })
  await page.tap('#editor .link')
  await page.waitForSelector('.write>article')
  await page.tap('.go-back button')
  await page.waitForSelector('#editor')
  // The list is as wide as a thumb needs and stays in the window.
  await page.evaluate(() => { const ed = document.querySelector('#editor'); ed.focus(); ed.setSelectionRange(5); ed.insertText(' '); ed.insertText('@') })
  const {list, row, choice} = await page.evaluate(() => {
    const box = el => { const {left, right, height} = el.getBoundingClientRect(); return {left, right, height} }
    const [first] = document.querySelectorAll('.at-list [role=option]')
    return {list:box(document.querySelector('.at-list')), row:box(first), choice:first.textContent}
  })
  assert.ok(list.left >= 0 && list.right <= 390 && choice.startsWith('Today'), JSON.stringify(list))
  if (engine === 'webkit') assert.ok(row.height >= 44, JSON.stringify(row))
  await page.tap('.at-list [role=option]')
  assert.ok((await value(page)).startsWith(`Rain. @${dateText(today)} See`))
  await page.close()
})
