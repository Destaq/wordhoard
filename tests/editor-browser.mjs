// npm run build, then node tests/editor-browser.mjs with local Playwright and Chromium.
// Exercise native editing, including Chromium's selection of hidden Markdown.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {after, test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {blankEntry, dailyCount, iso} from '../src/journal.ts'
import {formattedYear} from './stats-year.ts'

const {chromium} = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({executablePath:process.env.CHROMIUM, args:process.argv.slice(2)})
after(() => browser.close())
const page = await browser.newPage({reducedMotion:'reduce'})
const cdp = await page.context().newCDPSession(page)
const url = 'http://127.0.0.1:7590/'
const health = {app:'wordhoard', journalId:crypto.randomUUID()}
let entries, projects
const errors = []
page.on('pageerror', error => errors.push(error.stack))
page.setDefaultTimeout(6000)
await page.route('**/*', route => {
  const request = route.request(), path = new URL(request.url()).pathname
  if (!path.startsWith('/api/')) {
    const file = new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url)
    return route.fulfill({path:fileURLToPath(file)})
  }
  if (path === '/api/import') {
    const [{plainText, ...entry}] = request.postDataJSON().entries
    entries = [{...entry, revision:1}]
    return route.fulfill({json:{imported:1, skipped:0, projectsImported:0, projectsSkipped:0}})
  }
  if (request.method() === 'PUT') {
    const draft = request.postDataJSON()
    if (path.startsWith('/api/entries/')) entries = [draft]
    if (path.startsWith('/api/projects/')) projects = [draft]
    draft.revision++
    if (draft.activity) draft.activity.revision++
    return route.fulfill({json:draft})
  }
  const api = {'/api/health':health, '/api/entries':{entries}, '/api/projects':{projects}, '/api/day-drafts':{dayDrafts:[]}}
  return route.fulfill({json:api[path] ?? {}})
})
const key = k => page.keyboard.press(k)
const type = text => page.keyboard.type(text)
const action = name => page.click('[data-action="' + name + '"]')
const read = () => page.locator('#editor').evaluate(ed => ed.value)
const flush = () => page.evaluate(() => window.wordhoard.flush())
async function open(text = '', books = []) {
  await page.goto('about:blank')
  entries = text ? [{...blankEntry(iso()), text, revision:1}] : []
  projects = books
  errors.length = 0
  await page.goto(url)
  await page.waitForSelector('#editor')
  await page.focus('#editor')
}
const mod = await page.evaluate(() => navigator.platform.startsWith('Mac') ? 'Meta+' : 'Control+')

for (const prefix of ['## A heading', '> Quote', '## **Only heading**']) {
  test('Select All includes the source of ' + prefix, async () => {
    const source = prefix + '\n\nA **word**.'
    await open(source)
    await key(mod + 'a')
    const copy = await page.evaluate(() => {
      const clip = new DataTransfer()
      document.activeElement.dispatchEvent(new ClipboardEvent('copy', {clipboardData:clip, cancelable:true}))
      return JSON.parse(clip.getData('application/x-wordhoard')).markdown
    })
    await key('Backspace')
    await type('New')
    assert.deepEqual([copy, await read()], [source, 'New'])
    assert.ok(await flush())
    assert.equal(entries[0].text, 'New')
  })
}

for (const mark of ['**', '*', '~~']) test('typing after a multiline ' + mark + ' span', async () => {
  await open()
  await type('A ' + mark + 'bold')
  await key('Enter')
  await type('word' + mark + ' here')
  // Return carries the style over, and each line gets its own markers.
  assert.equal(await read(), 'A ' + mark + 'bold' + mark + '\n' + mark + 'word' + mark + ' here')
})

test('replace just the first displayed line of multiline emphasis', async () => {
  await open('A **bold\nword** here')
  await key(mod === 'Meta+' ? 'Meta+ArrowUp' : 'Control+Home')
  await key(mod === 'Meta+' ? 'Meta+Shift+ArrowRight' : 'Shift+End')
  assert.equal(await page.evaluate(() => getSelection().toString()), 'A bold')
  await type('Q')
  assert.equal(await read(), 'Q\n**word** here')
})

for (const item of ['- [x] Pick up mail', '* First', '1. First']) test('exit ' + item + ' with Return twice', async () => {
  await open()
  await type(item)
  await key('Enter')
  await key('Enter')
  await type('Next.')
  assert.equal(await read(), item + '\n\nNext.')
  const printed = await page.evaluate(async text => (await import('/js/markdown.js')).markdown(text), item + '\n\nNext.')
  assert.match(printed, /<p[^>]*>Next\.<\/p>/)
})

const routes = {
  sprint:async () => { await action('tool-timer'); await page.click('#tool-sprint [type=submit]') },
  prompt:async () => { await action('tool-warmup'); await action('tool-pin') },
  Find:async () => { await key(mod + 'f'); await page.fill('#find-query', 'missing'); await key('Escape') },
  switcher:async () => { await action('switch'); await page.click('#switch-results [aria-selected=true]') },
  dialog:async () => { await action('name-day'); await key('Escape') },
  reading:async () => { await action('reading'); await page.click('#edit') },
  focus:async () => { await action('focus'); await key('Escape') },
}
for (const [name, back] of Object.entries(routes)) test('resume typing after ' + name, async () => {
  await open('This is the end.')
  await key('ArrowLeft')
  await back()
  await type(' here')
  assert.equal(await read(), 'This is the end here.')
})

for (const [source, at, keys, expected] of [
  ['A ==big *lamp*== burned', 13, ['!', 'Delete', 't'], 'A big lamp!tburned'],
  ['A *lamp* burned', 0, [mod + 'b', mod + 'Shift+h', '.', 'Delete', 'Space'], '.  lamp burned'],
  ['A *lamp* burned', 7, [mod + 'Shift+h', ',', 'ArrowRight', '!', 'Backspace', 'Backspace', 't'], 'A lamp,tburned'],
]) test('typing after a deletion writes punctuation once: ' + keys.join(' '), async () => {
  await open(source)
  await page.locator('#editor').evaluate((ed, at) => ed.setSelectionRange(at), at)
  for (const k of keys) await key(k)
  assert.equal(await page.locator('#editor').evaluate(ed => [...ed.children].map(line => line.textContent).join('\n').replaceAll('\u00a0', ' ')), expected)
})

test('saving an entry title preserves a selection inside the entry', async () => {
  await open('This is the end.')
  await key('ArrowLeft')
  for (let i = 0; i < 3; i++) await key('Shift+ArrowLeft')
  await action('name-day')
  await page.fill('#title', 'An entry')
  await key('Enter')
  await page.waitForSelector('#modal', {state:'hidden'})
  await type('start')
  assert.equal(await read(), 'This is the start.')
})

test('typing after Find goes on after the match and never replaces it', async () => {
  await open('This is the end.')
  await key(mod + 'f')
  await page.fill('#find-query', 'end')
  await key('Escape')
  await type(' at last')
  assert.equal(await read(), 'This is the end at last.')
})

// The ranges marked on the page, as text, and how many of them are on screen.
const marks = () => page.evaluate(() => {
  const ranges = [...CSS.highlights.get('found') ?? []].map(mark => {
    const range = document.createRange()
    range.setStart(mark.startContainer, mark.startOffset)
    range.setEnd(mark.endContainer, mark.endOffset)
    return range
  })
  const seen = ranges.filter(range => { const {top, bottom} = range.getBoundingClientRect(); return bottom > 0 && top < innerHeight })
  return {words:ranges.map(String), seen:seen.length, match:[...CSS.highlights.get('match') ?? []].map(String)}
})
const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))))
test('Find marks all its matches while it is open, and leaves nothing behind', async () => {
  await open('The bus left us.\n\n> Trust **us**, famo**us** Ursula.\n\nNobody else came.')
  await page.evaluate(() => document.fonts.ready)
  const text = page.locator('#editor')
  const picture = async () => {
    await page.mouse.move(0, 0)
    await text.evaluate(ed => { ed.focus(); ed.setSelectionRange(ed.value.length); ed.blur() })
    return text.screenshot({animations:'disabled', style:'#toast{display:none}'})
  }
  const before = await picture()
  await page.focus('#editor')
  await key(mod + 'f')
  await page.fill('#find-query', 'us')
  await frame()
  assert.equal(await page.textContent('#find-count'), '1 of 5')
  assert.deepEqual(await marks(), {words:Array(5).fill('us'), seen:5, match:['us']})
  await page.check('#find-word')
  await frame()
  assert.deepEqual((await marks()).words, ['us', 'us'])
  await page.uncheck('#find-word')
  // Type a match and take it back.
  await page.locator('#editor .ln').last().click()
  await key('End')
  await type(' Not us.')
  await page.waitForFunction(() => document.querySelector('#find-count').textContent.endsWith('of 6'))
  await frame()
  assert.equal((await marks()).words.length, 6)
  await key(mod + 'z')
  await page.waitForFunction(() => document.querySelector('#find-count').textContent.endsWith('of 5'))
  // Before the next search, the marks after the caret move along with their words.
  await page.evaluate(() => {
    const ed = document.querySelector('#editor')
    ed.setSelectionRange(0)
    ed.addEventListener('input', () => requestAnimationFrame(() => {
      window.typed = [...CSS.highlights.get('found')].map(mark =>
        mark.startContainer.data?.slice(mark.startOffset, mark.endOffset))
    }), {once:true})
  })
  await type('A')
  await page.waitForFunction(() => window.typed)
  assert.deepEqual(await page.evaluate(() => window.typed), Array(5).fill('us'))
  await page.waitForFunction(() => document.querySelector('#find-count').textContent.endsWith('of 5'))
  await key(mod + 'z')
  await page.waitForFunction(() => document.querySelector('#editor').value.startsWith('The') && document.querySelector('#find-count').textContent.endsWith('of 5'))
  await frame()
  assert.equal((await marks()).words.length, 5)
  await key('Escape')
  assert.deepEqual(await marks(), {words:[], seen:0, match:[]})
  assert.ok((await picture()).equals(before), 'the text looks as it did before Find')
  assert.deepEqual(errors, [])
})

test('marks of Find are not in the copied text, the saved entry or a printed page', async () => {
  const source = 'The **dusty** road.\n\nMore dust.'
  await open(source)
  // A past day prints the page itself.
  await page.evaluate(() => {
    const paper = document.createElement('p')
    paper.id = 'paper'
    paper.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:9;margin:0;padding:9px;background:white'
    paper.textContent = 'dust'
    document.body.append(paper)
  })
  const paper = page.locator('#paper')
  await page.emulateMedia({media:'print'})
  const plain = await paper.screenshot()
  await page.emulateMedia({media:'screen'})
  await page.focus('#editor')
  await key(mod + 'f')
  await page.fill('#find-query', 'dust')
  await frame()
  assert.equal((await marks()).words.length, 2)
  await page.evaluate(() => {
    const range = document.createRange()
    range.selectNodeContents(document.querySelector('#paper'))
    CSS.highlights.get('found').add(range)
    CSS.highlights.get('match').add(range)
  })
  assert.ok(!(await paper.screenshot()).equals(plain), 'marked on the screen')
  await page.emulateMedia({media:'print'})
  assert.ok((await paper.screenshot()).equals(plain), 'not on paper')
  await page.emulateMedia({media:'screen'})
  const copy = await page.evaluate(() => {
    const ed = document.querySelector('#editor'), clip = new DataTransfer()
    ed.focus()
    ed.setSelectionRange(0, ed.value.length)
    ed.dispatchEvent(new ClipboardEvent('copy', {clipboardData:clip, bubbles:true, cancelable:true}))
    return {markdown:JSON.parse(clip.getData('application/x-wordhoard')).markdown, plain:clip.getData('text/plain'), html:clip.getData('text/html')}
  })
  assert.deepEqual([copy.markdown, copy.plain], [source, 'The dusty road.\n\nMore dust.'])
  assert.doesNotMatch(copy.html, /found|match|background/)
  await page.evaluate(() => { document.querySelector('#editor').setSelectionRange(0) })
  await type('A ')
  assert.ok(await flush())
  assert.equal(entries[0].text, 'A ' + source)
  await key('Escape')
  assert.deepEqual(errors, [])
})

test('Find keeps the marks near the screen in a long chapter', async () => {
  await open(Array.from({length:3000}, (_, i) => 'Another evening ' + i + ' by the sea.').join('\n\n'))
  await page.evaluate(() => { document.querySelector('#editor').setSelectionRange(0) })
  await key(mod + 'f')
  await page.fill('#find-query', 'e')
  await frame()
  for (const move of [() => {}, () => scrollBy(0, 5000), () => scrollBy(0, 400), () => scrollBy(0, -90), () => scrollTo(0, document.body.scrollHeight)]) {
    await page.evaluate(move)
    await frame()
    await frame()
    const {words, seen} = await marks()
    // Each line on the screen has the letter seven times.
    const lines = await page.locator('#editor .ln').evaluateAll(all => all.filter(line => {
      const range = document.createRange()
      range.selectNodeContents(line)
      const {top, bottom} = range.getBoundingClientRect()
      return line.textContent && bottom > 0 && top < innerHeight
    }).map(line => line.textContent.match(/e/gi).length))
    assert.equal(seen, lines.reduce((sum, n) => sum + n, 0))
    assert.ok(words.length < 1500, String(words.length))
  }
  await key('Escape')
  assert.deepEqual((await marks()).words, [])
  assert.deepEqual(errors, [])
})

test('a click in the editor still places the caret', async () => {
  await open('First\nSecond')
  await key(mod + 'f')
  await page.locator('#editor .ln').first().click({position:{x:1,y:10}})
  await type('X')
  assert.equal(await read(), 'XFirst\nSecond')
})

const compose = text => cdp.send('Input.imeSetComposition', {text, selectionStart:text.length, selectionEnd:text.length})
test('IME commits the pending style once, in one undo step', async () => {
  await open('Hello ')
  await key(mod + 'b')
  await compose('東')
  await compose('東京')
  await cdp.send('Input.insertText', {text:'東京'})
  assert.equal(await read(), 'Hello **東京**')
  await key(mod + 'z')
  assert.equal(await read(), 'Hello ')
  await key(mod + 'Shift+z')
  assert.equal(await read(), 'Hello **東京**')
})

test('native Quit or Reload and navigation wait for active composition', async () => {
  await open('Mira wrote.')
  await compose('短編小説')
  await page.evaluate(() => {
    window.wordhoard.flush().then(ok => { window.flushed = ok })
    document.querySelector('[data-go="library"]').click()
  })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
  assert.equal(await page.evaluate(() => window.flushed), undefined)
  assert.equal(await read(), 'Mira wrote.短編小説')
  await cdp.send('Input.insertText', {text:'短編小説'})
  await page.waitForSelector('.library')
  await page.waitForFunction(() => window.flushed)
  assert.equal(entries[0].text, 'Mira wrote.短編小説')
})

test('Quit waits if composition starts during the final badge check', {timeout:10000}, async () => {
  const history = Promise.withResolvers()
  await page.route('**/api/day-drafts', route => history.resolve(route), {times:1})
  await open('Mira wrote.')
  const seen = 'wordhoard:badges-seen:' + health.journalId
  await page.evaluate(key => {
    localStorage.removeItem(key)
    window.wordhoard.flush().then(ok => { window.flushed = ok })
  }, seen)
  await compose('夜')
  await (await history.promise).fulfill({json:{dayDrafts:[]}})
  await page.waitForFunction(key => localStorage.getItem(key) !== null, seen)
  const finished = await page.evaluate(() => window.flushed)
  await compose('')
  await page.waitForFunction(() => window.flushed)
  assert.equal(finished, undefined)
  assert.equal(await read(), 'Mira wrote.')
})

test('reload requests confirmation during an IME candidate, cancellation releases the guard', async () => {
  await open('Mira wrote.')
  await key('ArrowLeft')
  await key('ArrowRight')
  assert.ok(await flush())
  await compose('短編小説')
  const dialog = page.waitForEvent('dialog')
  const reload = cdp.send('Page.reload')
  const warning = await dialog
  await warning.dismiss()
  await reload
  assert.equal(warning.type(), 'beforeunload')
  assert.equal(await read(), 'Mira wrote.短編小説')
  await compose('')
  assert.ok(await flush())
  await page.reload()
  assert.equal(await read(), 'Mira wrote.')
})

for (const [name, source] of [
  ['positioned numbers', '1) *Rain*\n2) Snow'],
  ['paragraphs in a list', '1) *Rain*\n\n2) Snow'],
  ['poetry', 'A *short*\npoem\nwithout rhymes.'],
  ['quotation', 'A **description.**\n\n> Third line here.'],
  ['quoted lines', '> *Third* line.\n> Fourth line.'],
]) test('copy while reading and paste over the editor, ' + name, async () => {
  await open()
  await page.locator('#editor').evaluate((ed, text) => ed.insertText(text), source)
  await action('reading')
  await page.waitForSelector('.reading #editor')
  const earned = dailyCount(entries[0])
  await key(mod + 'a')
  const clip = await page.locator('#editor').evaluateHandle(ed => {
    const clipboardData = new DataTransfer()
    ed.dispatchEvent(new ClipboardEvent('copy', {clipboardData, bubbles:true, cancelable:true}))
    return clipboardData
  })
  await page.click('#edit')
  await page.waitForSelector('body:not(.reading)')
  await key(mod + 'a')
  await page.locator('#editor').evaluate((ed, clipboardData) => {
    ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData, cancelable:true}))
  }, clip)
  await clip.dispose()
  assert.ok(await flush())
  assert.equal(entries[0].text, source)
  assert.equal(dailyCount(entries[0]), earned)
})

test('rich table paste keeps the words and separators from plain text', async () => {
  await open()
  const plain = 'Ada\tRome\nSam\tOslo'
  await page.evaluate(text => {
    const clip = new DataTransfer()
    clip.setData('text/plain', text)
    clip.setData('text/html', '<table><tr><td><b>Ada</b></td><td>Rome</td></tr><tr><td>Sam</td><td>Oslo</td></tr></table>')
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', {clipboardData:clip, cancelable:true}))
  }, plain)
  assert.equal(await read(), plain)
})

// A soft break in the reader can leave both languages in the same <p>.
// Check the actual punctuation position as well as the direction attribute.
for (const gap of ['\n', '\n\n']) test('Hebrew punctuation in the editor, while reading and in HTML after ' + JSON.stringify(gap), async () => {
  const text = ['Hello.', 'שלום.', 'English.'].join(gap)
  await open(text)
  const stopOnLeft = selector => page.locator(selector).evaluate(root => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf('שלום.')
      if (at < 0) continue
      const x = offset => {
        const range = document.createRange()
        range.setStart(node, at + offset)
        range.setEnd(node, at + offset + 1)
        return range.getBoundingClientRect().x
      }
      return x(4) < x(3)
    }
  })
  assert.equal(await stopOnLeft('#editor'), true)
  await action('reading')
  await page.waitForSelector('.reading #editor')
  assert.equal(await stopOnLeft('#editor'), true)
  const html = await page.evaluate(async text => (await import('/js/markdown.js')).htmlDocument('Title',text), text)
  await page.setContent(html)
  assert.equal(await stopOnLeft('body'), true)
})

test('keystrokes in a formatted 150,000-word manuscript', async t => {
  await open('', [formattedYear().project])
  await page.click('[data-go=library]')
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('#editor[data-chapter]')
  await page.evaluate(() => {
    const ed = document.querySelector('#editor')
    let start
    window.samples = []
    ed.addEventListener('beforeinput', () => { start = performance.now() }, true)
    ed.addEventListener('input', () => window.samples.push(performance.now() - start))
  })
  await type('She paused. '.repeat(6))
  const samples = await page.evaluate(() => window.samples.slice(12).sort((a,b) => a-b))
  assert.equal(samples.length, 60)
  t.diagnostic('beforeinput through input · median ' + samples[30].toFixed(2) + ' ms')
  assert.deepEqual(errors, [])
})

test('a rendering error leaves the notebook usable and the original text available', async () => {
  const source = '## My draft\n\nA **private** paragraph.'
  await open(source)
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('fail-render')) return
    sessionStorage.removeItem('fail-render')
    const replace = Element.prototype.replaceChildren
    Element.prototype.replaceChildren = function (...children) {
      if (this.id === 'editor') {
        Element.prototype.replaceChildren = replace
        throw new RangeError('Unable to display this page')
      }
      return replace.apply(this, children)
    }
  })
  await page.evaluate(() => sessionStorage.setItem('fail-render', '1'))
  await page.reload()
  await page.waitForSelector('#mast')
  assert.equal(await page.locator('#editor').count(), 0)
  const result = page.waitForEvent('download')
  await action('download-source')
  const stream = await (await result).createReadStream()
  let copy = ''
  for await (const chunk of stream) copy += chunk
  assert.equal(copy, source)
  await page.click('[data-go=library]')
  await page.click('[data-go=write]')
  assert.equal(await read(), source)
})

test('import, reopen and edit a 140,001-line journal', async () => {
  await open()
  const source = 'Rose.\n\n'.repeat(70000)
  await page.click('[data-go=library]')
  await action('import')
  await page.setInputFiles('#file', {name:'Diary.txt', mimeType:'text/plain', buffer:Buffer.from(source)})
  await action('do-import')
  await page.waitForSelector('#import-result [data-action=close]', {timeout:30000})
  assert.equal(entries[0].text.length, source.length)
  await page.reload()
  await page.waitForSelector('#mast', {timeout:30000}).catch(() => assert.fail(errors.join('\n') || 'Navigation unavailable'))
  assert.deepEqual(errors, [])
  assert.equal(await page.locator('#editor > .ln').count(), 140001)
  await key('X')
  assert.ok(await flush())
  assert.ok(entries[0].text === source + 'X')
})

test('a 140,001-line manuscript opens and accepts a first edit', async () => {
  const text = 'Rose.\n\n'.repeat(70000)
  const chapter = {id:crypto.randomUUID(), title:'Roses', text}
  await open('', [{id:crypto.randomUUID(), kind:'book', title:'Garden', revision:1, updatedAt:1, archived:false, chapters:[chapter]}])
  await page.click('[data-go=library]')
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('#editor[data-chapter]', {timeout:30000})
  await key('X')
  assert.ok(await flush())
  assert.ok(projects[0].chapters[0].text === 'X' + text)
  assert.deepEqual(errors, [])
})
