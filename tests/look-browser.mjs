// npm run build, then node tests/look-browser.mjs with local Playwright. Set
// BROWSER=webkit for the engine of the Mac app. The default is Chromium.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp, rm} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {after, test} from 'node:test'
import {fileURLToPath} from 'node:url'

const engine = process.env.BROWSER ?? 'chromium'
const browser = await createRequire(import.meta.url)('playwright')[engine].launch({executablePath:engine === 'chromium' ? process.env.CHROMIUM : undefined})
after(() => browser.close())
const page = await browser.newPage({reducedMotion:'reduce', viewport:{width:1000, height:700}})
page.setDefaultTimeout(6000)
const errors = []
// Leaving a page stops what it is still loading. WebKit then reports the modules
// and requests that were on their way. Until the next page is there, that is no
// fault of the app. At any other time it is.
let leaving = false
const cutOff = /^Importing a module script failed\.$|due to access control checks\.$/
page.on('pageerror', error => { if (!leaving || !cutOff.test(error.message)) errors.push(error.message + '\n' + error.stack) })
async function leave(go) {
  leaving = true
  try { await go({waitUntil:'commit'}) } finally { leaving = false }
  await page.waitForLoadState()
}
let projects = [], saved = [], server, url
page.on('request', request => { if (request.method() === 'PUT') saved.push(request.postDataJSON()) })
// Each page gets a journal of its own from the real store.
async function serve(books) {
  await stop()
  const home = await mkdtemp(join(tmpdir(), 'wordhoard-look-'))
  const child = spawn(process.env.PYTHON || 'python3', ['-B', fileURLToPath(new URL('../server.py', import.meta.url)), '--port', '0'],
    {env:{...process.env, WORDS_HOME:home}, stdio:['pipe', 'pipe', 'inherit']})
  server = {home, child}
  const [line] = await once(createInterface({input:child.stdout}), 'line')
  ;[url] = /http:\/\/127\.0\.0\.1:\d+\/#key=[a-f0-9]+/.exec(line)
  const {origin, hash} = new URL(url)
  const api = async (path, options) => (await fetch(origin + '/api/' + path, {...options,
    headers:{'X-Wordhoard-Key':hash.slice(5), 'Content-Type':'application/json', Origin:origin, 'Sec-Fetch-Site':'same-origin'}})).json()
  await api('import', {method:'POST', body:JSON.stringify({entries:[], projects:books})})
  ;({projects} = await api('projects'))
  return url
}
async function stop() {
  if (!server) return
  const {home, child} = server
  server = undefined
  child.kill()
  await once(child, 'close')
  await rm(home, {recursive:true, force:true})
}
after(stop)
const action = name => page.click('[data-action="' + name + '"]')
const value = () => page.locator('#editor').evaluate(ed => ed.value)
const place = (at, end = at) => page.locator('#editor').evaluate((ed, [a, b]) => { ed.focus(); ed.setSelectionRange(a, b) }, [at, end])
const command = process.platform === 'darwin' ? 'Meta+' : 'Control+'
const text = 'One.\n\n***\n\nTwo.\n\n🌙\n\nThree.'
const book = (more = {}) => ({id:'00000000-0000-4000-8000-000000000001', kind:'book', title:'The Quiet Flock', revision:1, updatedAt:1, archived:false,
  chapters:[{id:'00000000-0000-4000-8000-000000000002', title:'One', text}, {id:'00000000-0000-4000-8000-000000000003', title:'Two', text:'Later.\n\n---\n\nThe end.'}], ...more})
async function start(...books) {
  await leave(options => page.goto('about:blank', options))
  saved = []
  errors.length = 0
  await page.goto(await serve(books))
}
// Another window saves the book, which leaves the one from before as a version.
async function saveElsewhere(book) {
  const {origin, hash} = new URL(url)
  const response = await fetch(origin + '/api/projects/' + book.id, {method:'PUT', body:JSON.stringify(book),
    headers:{'X-Wordhoard-Key':hash.slice(5), 'Content-Type':'application/json', Origin:origin, 'Sec-Fetch-Site':'same-origin'}})
  assert.equal(response.status, 200)
}
async function library(...books) {
  await start(...books)
  await page.click('[data-go=library]')
}
async function write(more) {
  await library(book(more))
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('.chapter-copy .break')
}
// What a reader sees on each break line, the live chapter first.
const drawn = () => page.evaluate(() => [...document.querySelectorAll('.book .break')].map(line => {
  const mark = getComputedStyle(line, '::before'), own = getComputedStyle(line).color
  const clear = own === 'rgba(0, 0, 0, 0)' || own === 'transparent'
  return clear ? JSON.parse(/^"(?:[^"\\]|\\.)*"/.exec(mark.content)[0]) : mark.content === 'none' ? line.textContent : 'both'
}))

test('choosing a mark changes every break on the page and nothing in the text', async () => {
  await write()
  assert.deepEqual(await drawn(), ['***', '🌙', '---'])
  await action('project-menu')
  await action('scene-breaks')
  await page.locator('[name=mark][aria-label=Leaf]').check()
  await page.click('#scene-breaks [type=submit]')
  await page.waitForFunction(() => document.querySelector('.book.marked'))
  assert.equal(saved.length, 1)
  assert.equal(saved[0].sceneBreak, '❧')
  assert.deepEqual(saved[0].chapters.map(c => c.text), projects[0].chapters.map(c => c.text))
  assert.equal(saved[0].activity, undefined)
  assert.deepEqual(await drawn(), ['❧', '❧', '❧'])
  assert.equal(await value(), text)
  // Back to the breaks as typed.
  await action('project-menu')
  await action('scene-breaks')
  assert.equal(await page.locator('[name=mark]:checked').getAttribute('aria-label'), 'Leaf')
  await page.locator('[name=mark][aria-label="As typed"]').check()
  await page.click('#scene-breaks [type=submit]')
  await page.waitForFunction(() => !document.querySelector('.book.marked'))
  assert.ok(!('sceneBreak' in saved[1]))
  // The first save only added what the store works out for older chapters.
  assert.deepEqual(saved[1].chapters, saved[0].chapters)
  assert.deepEqual(await drawn(), ['***', '🌙', '---'])
  assert.deepEqual(errors, [])
})

test('the cursor shows what was typed without moving the page', async () => {
  await write({sceneBreak:'🐑'})
  const boxes = () => page.evaluate(() => [...document.querySelectorAll('.book .ln')].map(l => { const {top, height} = l.getBoundingClientRect(); return [top, height] }))
  await place(0)
  const before = await boxes()
  await place(text.indexOf('***') + 1)
  assert.deepEqual(await drawn(), ['***', '🐑', '🐑'])
  assert.deepEqual(await boxes(), before)
  await place(text.length)
  assert.deepEqual(await drawn(), ['🐑', '🐑', '🐑'])
  // The arrow keys walk through the typed line.
  await place(text.indexOf('***'))
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.locator('#editor').evaluate(ed => ed.selectionStart), text.indexOf('***') + 1)
  // A click on the mark puts the cursor in the line.
  await place(0)
  await page.locator('#editor .break').nth(1).click()
  await page.waitForSelector('#editor .break.on')
  assert.deepEqual(await drawn(), ['🐑', '🌙', '🐑'])
})

test('typing, undo, copying and find work on the typed line', async () => {
  await write({sceneBreak:'❧'})
  await place(text.length)
  await page.keyboard.type('\n---\nFour.')
  assert.equal(await value(), text + '\n---\nFour.')
  assert.deepEqual(await drawn(), ['❧', '❧', '❧', '❧'])
  while (await value() !== text) {
    const old = await value()
    await page.keyboard.press(command + 'z')
    assert.notEqual(await value(), old)
  }
  await place(0, text.length)
  const copied = await page.evaluate(() => {
    const data = new DataTransfer()
    document.querySelector('#editor').dispatchEvent(new ClipboardEvent('copy', {clipboardData:data, bubbles:true, cancelable:true}))
    return Object.fromEntries(data.types.map(type => [type, data.getData(type)]))
  })
  assert.doesNotMatch(Object.values(copied).join(), /❧/)
  assert.match(copied['text/html'], /<hr>/)
  assert.ok(Object.values(copied).some(data => data.includes('***')))
  // Delete the first break, which joins the paragraphs around it.
  await place(text.indexOf('***'), text.indexOf('***') + 4)
  await page.keyboard.press('Backspace')
  assert.equal(await value(), text.replace('***\n', ''))
  await page.keyboard.press(command + 'z')
  // Find steps over a break to the words around it.
  await page.keyboard.press(command + 'f')
  await page.fill('#find-query', 'Two')
  await page.waitForFunction(() => document.querySelector('#find-count').textContent === '1 of 1')
  assert.deepEqual(await drawn(), ['❧', '❧', '❧'])
  assert.deepEqual(errors, [])
})

test('a mark can hold quotes, tags and backslashes without becoming code', async () => {
  for (const mark of ['"\\', '<b>', '-->', '&lt;', "';}"]) {
    await write({sceneBreak:mark})
    await place(0)
    assert.deepEqual(await drawn(), [mark, mark, mark])
    await action('reading')
    await page.waitForSelector('.reading #editor')
    assert.deepEqual(await drawn(), [mark, mark, mark])
    await action('project-menu')
    await action('book-export')
    await page.evaluate(() => { window.print = () => {} })
    await page.click('#modal [data-action=print]')
    assert.deepEqual(await page.locator('#print-copy hr').evaluateAll(list => list.map(hr => hr.dataset.mark)), [mark, mark, mark])
    assert.equal(await page.locator('#print-copy b').count(), 0)
  }
})

test('your own mark is one to three characters as people count them', async () => {
  await write()
  await action('project-menu')
  await action('scene-breaks')
  await page.fill('#own-mark', 'abcd')
  assert.equal(await page.locator('[name=mark]:checked').getAttribute('value'), 'own')
  await page.click('#scene-breaks [type=submit]')
  assert.equal(saved.length, 0)
  await page.fill('#own-mark', ' 👨‍👩‍👧‍👦 ')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.book.marked'))
  assert.equal(saved[0].sceneBreak, '👨‍👩‍👧‍👦')
})

const focused = label => page.waitForFunction(label => document.activeElement.getAttribute('aria-label') === label, label)
const boxOf = selector => page.locator(selector).first().boundingBox()
test('an icon is chosen with the keyboard and shows wherever the manuscript is listed', async () => {
  await library(book(), {...book({icon:'from-a-newer-version'}), id:'00000000-0000-4000-8000-000000000009', kind:'script', title:'Later'})
  const shown = selector => page.locator(selector + ' use').first().getAttribute('href')
  assert.equal(await shown('.book-row:has-text("Quiet")'), '/icons.svg#book')
  assert.equal(await shown('.book-row:has-text("Later")'), '/icons.svg#clapperboard')
  await page.click('[aria-label="Options for The Quiet Flock"]')
  await action('project-icon')
  await focused('Search icons')
  await page.keyboard.press('ArrowDown')
  await focused('Standard')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await focused('Standard')
  await page.keyboard.press('ArrowUp')
  await focused('Search icons')
  await page.keyboard.type('flock')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.book-row [href$="#sheep"]')
  assert.equal(saved[0].icon, 'sheep')
  assert.match(await page.textContent('.book-row:has-text("Quiet") small'), /^Book · /)
  await page.fill('#find', 'Later')
  await page.waitForSelector('.passages')
  assert.equal(await shown('.passages:has-text("Quiet")'), '/icons.svg#sheep')
  await page.fill('#find', '')
  await page.click('.book-row:has-text("Quiet") [data-action=open]')
  await page.click('[data-go=today]')
  assert.equal(await shown('.resume'), '/icons.svg#sheep')
  await page.locator('[data-action=switch]').first().click()
  assert.equal(await shown('#switch-results [data-chapter]'), '/icons.svg#sheep')
  assert.deepEqual(errors, [])
})

test('a click on an icon in the Library changes it and leaves everything else in place', async () => {
  const id = n => '00000000-0000-4000-8000-0000000001' + String(n).padStart(2, '0')
  const books = Array.from({length:30}, (_, i) => book({id:id(i), title:'Book ' + i, updatedAt:1e12 - i * 1e9, archived:i > 27,
    chapters:[{id:id(i + 40), title:'', text:'One.'}]}))
  const loaded = []
  const watch = request => loaded.push(new URL(request.url()).pathname)
  page.on('request', watch)
  await start(...books)
  await page.evaluate(() => {
    window.shownAt = new Promise(done => new MutationObserver((_, observer) => {
      if (document.querySelector('.book-row')) { observer.disconnect(); done(performance.now()) }
    }).observe(document.querySelector('#main'), {childList:true, subtree:true}))
  })
  await page.click('[data-go=library]')
  await page.waitForSelector('.book-row')
  // The icon window is fetched before anyone asks for it, but never ahead of the Library.
  const windowFiles = ['/js/icon-picker.js', '/js/icon-search.js', '/js/icon-words.js']
  await page.waitForFunction(files => files.every(file => performance.getEntriesByType('resource').some(entry => entry.name.endsWith(file))),
    // Chromium fetches a file of drawings only once one of them shows.
    engine === 'webkit' ? [...windowFiles, '/manuscript-icons.svg'] : windowFiles)
  const wait = await page.evaluate(async file => performance.getEntriesByType('resource').find(entry => entry.name.endsWith(file)).startTime - await window.shownAt, windowFiles[0])
  assert.ok(wait > 200, 'the icon window was fetched ' + wait + ' ms after the Library')
  const rows = () => page.locator('.book-row').evaluateAll(rows => rows.map(row => row.textContent.trim().replace(/\s+/g, ' ')))
  const before = await rows(), row = '.book-row:has-text("Book 20")', button = row + ' .book-icon'
  assert.equal(await page.locator(button).getAttribute('aria-label'), 'Change icon of Book 20')
  assert.equal(await page.locator('button button').count(), 0)
  await page.locator(button).scrollIntoViewIfNeeded()
  const scroll = await page.evaluate(() => scrollY), title = await boxOf(row + ' strong')
  assert.ok(scroll > 0)
  const history = await page.evaluate(() => window.history.length)
  // WebKit gives a clicked button no focus, so there would be none to return.
  await page.locator(button).press('Enter')
  await focused('Search icons')
  assert.deepEqual(windowFiles.map(file => loaded.filter(path => path === file).length), [1, 1, 1], 'the click loads nothing again')
  await page.keyboard.type('lighthouse')
  await page.waitForSelector('#icon-list [data-icon=lighthouse]')
  await page.click('#icon-list [data-icon=lighthouse]')
  await page.waitForSelector('#modal', {state:'hidden'})
  assert.equal(await page.locator(button + ' use').getAttribute('href'), '/manuscript-icons.svg#lighthouse')
  assert.ok(await page.locator(button + ' svg').evaluate(svg => svg.querySelector('use').getBBox().width > 5), 'the drawing shows')
  await focused('Change icon of Book 20')
  assert.equal(await page.evaluate(() => scrollY), scroll)
  assert.deepEqual(await boxOf(row + ' strong'), title)
  assert.equal(await page.evaluate(() => window.history.length), history)
  assert.deepEqual(await rows(), before)
  // The date and the order hold after a restart too.
  await leave(options => page.reload(options))
  await page.click('[data-go=library]')
  await page.waitForSelector('.book-row')
  assert.deepEqual(await rows(), before)
  assert.equal(await page.locator(button + ' use').getAttribute('href'), '/manuscript-icons.svg#lighthouse')
  await page.click('[data-shelf=archived]')
  await page.click('.book-row:has-text("Book 28") .book-icon')
  await page.click('#icon-list [data-icon=cat]')
  await page.waitForSelector('#modal', {state:'hidden'})
  assert.equal(await page.locator('.book-row:has-text("Book 28") use').first().getAttribute('href'), '/icons.svg#cat')
  assert.equal(saved.at(-1).archived, true)
  await page.click('.book-row:has-text("Book 28") strong')
  await page.waitForSelector('#editor')
  page.off('request', watch)
  assert.deepEqual(errors, [])
})

test('an icon that could not be saved is saved on the next try, still in the Library', async () => {
  await library(book())
  let down = true
  await page.route('**/api/projects/*', route => down && route.request().method() === 'PUT' ? route.abort() : route.continue())
  await page.click('.book-icon')
  await page.click('#icon-list [data-icon=ghost]')
  await page.waitForSelector('.recovery .primary')
  assert.equal(await page.locator('.book-icon use').getAttribute('href'), '/icons.svg#book')
  down = false
  await page.click('.recovery .primary')
  await page.waitForSelector('#modal', {state:'hidden'})
  await page.unroute('**/api/projects/*')
  assert.equal(await page.locator('.book-icon use').getAttribute('href'), '/icons.svg#ghost')
  assert.deepEqual(errors, [])
})

test('the icon window keeps its size, and Escape clears the search before it closes', async () => {
  await library(book({icon:'zap'}))
  await page.locator('.book-icon').press('Enter')
  await focused('Search icons')
  const size = await boxOf('#modal'), field = await boxOf('#icon-query')
  // The current icon is far down, and still in view.
  const inside = async selector => {
    const [tile, list] = [await boxOf(selector), await boxOf('#icon-list')]
    return tile.y >= list.y && tile.y + tile.height <= list.y + list.height
  }
  assert.ok(await inside('#icon-list [aria-pressed=true]'))
  assert.equal(await page.evaluate(() => document.querySelector('#modal').scrollTop), 0)
  for (const query of ['ghost', 'asdfgh', 's']) {
    await page.fill('#icon-query', query)
    assert.deepEqual([await boxOf('#modal'), await boxOf('#icon-query')], [size, field], query)
  }
  await page.fill('#icon-query', 'asdfgh')
  assert.equal(await page.textContent('#icon-list'), 'No matching icons.')
  await page.keyboard.press('Escape')
  assert.equal(await page.inputValue('#icon-query'), '')
  assert.ok(await page.isVisible('#modal'))
  assert.ok(await inside('#icon-list [aria-pressed=true]'))
  await page.keyboard.press('Escape')
  await page.waitForSelector('#modal', {state:'hidden'})
  await focused('Change icon of The Quiet Flock')
  assert.deepEqual([saved, errors], [[], []])
})

test('the icon of a manuscript is large enough to tap and opens nothing else', async () => {
  for (const [width, height] of [[375, 760], [1000, 700]]) {
    await page.setViewportSize({width, height})
    await library(book())
    const [button, row, svg] = [await boxOf('.book-icon'), await boxOf('.book-row .row'), await boxOf('.book-icon svg')]
    assert.ok(button.width >= 44 && button.height >= 44, JSON.stringify(button))
    assert.ok(Math.abs(svg.x - (await boxOf('.book-row')).x) < .5, 'the icon lines up with the page')
    assert.ok(row.x >= button.x + button.width - 1.5)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.mouse.click(svg.x + 2, svg.y + 2)
    await page.waitForSelector('#icon-picker')
    assert.equal(await page.locator('#editor').count(), 0)
  }
})

test('a mark can be saved after an empty one was refused', async () => {
  await write()
  await action('project-menu')
  await action('scene-breaks')
  await page.locator('[name=mark][value=own]').check()
  await page.locator('#own-mark').press('Enter')
  assert.equal(await page.locator('#own-mark').evaluate(field => field.validationMessage), 'Enter an emoji or up to 3 characters.')
  await page.locator('[name=mark][aria-label=Leaf]').check()
  await page.click('#scene-breaks [type=submit]')
  await page.waitForSelector('.book.marked')
  assert.deepEqual(saved.map(p => p.sceneBreak), ['❧'])
})

test('a choice that changes nothing makes no new version', async () => {
  // A line of five sheep in a story leaves a mark longer than the field takes.
  for (const more of [{}, {sceneBreak:'🐑', icon:'cat'}, {sceneBreak:'🐑🐑🐑🐑🐑'}, {kind:'story'}, {kind:'story', sceneBreak:'* * *'}]) {
    await library(book(more))
    await page.click('[aria-label="Options for The Quiet Flock"]')
    await action('project-icon')
    await page.click('.icon-grid [aria-pressed=true]')
    await page.waitForSelector('#modal', {state:'hidden'})
    await page.click('[aria-label="Options for The Quiet Flock"]')
    await action('scene-breaks')
    await page.click('#scene-breaks [type=submit]')
    await page.waitForSelector('#modal', {state:'hidden'})
    assert.deepEqual(saved, [], JSON.stringify(more))
  }
})

test('a sheep between the scenes of a story stays a sheep', async () => {
  await library(book({kind:'story', chapters:[{id:'00000000-0000-4000-8000-000000000002', title:'', text:'She lay awake.'}]}))
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('#editor')
  await place('She lay awake.'.length)
  await page.keyboard.type('\n')
  await page.keyboard.insertText('🐑')
  await page.keyboard.type('\n')
  await page.waitForFunction(() => document.querySelectorAll('.book .chapter-copy').length === 1 && document.querySelector('#editor')?.value === '')
  await page.keyboard.type('Then she slept.')
  const rest = await page.waitForResponse(response => response.request().postDataJSON()?.chapters?.at(-1).text === 'Then she slept.')
  assert.equal(rest.status(), 200)
  const last = saved.at(-1)
  assert.equal(last.sceneBreak, '🐑')
  assert.equal(last.chapters[0].text, 'She lay awake.')
  // The setting shows it as the writer's own mark, not as one it offers, and says where a story shows it.
  await action('project-menu')
  await action('scene-breaks')
  assert.equal(await page.locator('[name=mark]:checked').getAttribute('aria-label'), 'Your own')
  assert.equal(await page.inputValue('#own-mark'), '🐑')
  assert.deepEqual(await page.locator('[name=mark]').evaluateAll(list => list.map(mark => mark.ariaLabel)), ['Asterisks', 'Asterism', 'Leaf', 'Blank space', 'Your own'])
  assert.match(await page.textContent('#scene-breaks p'), /between scenes in PDFs/)
  await page.locator('[name=mark][aria-label=Asterisks]').check()
  await page.click('#scene-breaks [type=submit]')
  await page.waitForSelector('#modal', {state:'hidden'})
  assert.equal(saved.at(-1).sceneBreak, '* * *')
  assert.deepEqual(errors, [])
})

test('an earlier version is shown and restored with its own look', async () => {
  await write({sceneBreak:'🐑', icon:'cat'})
  // Versions 1.0.6 and 1.0.7 leave both settings out when they save.
  const {sceneBreak, icon, ...plain} = projects[0]
  await saveElsewhere(plain)
  await leave(options => page.goto('about:blank', options))
  await page.goto(url)
  await page.click('[data-go=library]')
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('.chapter-copy .break')
  assert.deepEqual(await drawn(), ['***', '🌙', '---'])
  await page.locator('[data-action=versions]').first().click()
  await page.click(`[data-action=version][data-i="${projects[0].revision}"]`)
  await page.waitForSelector('#modal .prose hr')
  assert.deepEqual(await page.locator('#modal hr').evaluateAll(list => list.map(hr => hr.dataset.mark)), ['🐑', '🐑', '🐑'])
  await action('restore')
  await page.waitForSelector('.book.marked')
  assert.deepEqual([saved.at(-1).sceneBreak, saved.at(-1).icon], ['🐑', 'cat'])
  assert.deepEqual(saved.at(-1).chapters.map(c => c.text), projects[0].chapters.map(c => c.text))
})

test('both choices fit a phone', async () => {
  await page.setViewportSize({width:390, height:760})
  for (const name of ['project-icon', 'scene-breaks']) {
    await library(book())
    await page.click('[aria-label="Options for The Quiet Flock"]')
    await action(name)
    await page.waitForSelector('#icon-picker, #scene-breaks')
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('#modal *')].every(el => el.getBoundingClientRect().right <= document.querySelector('#modal').getBoundingClientRect().right)), name)
  }
  await page.setViewportSize({width:1000, height:700})
})

test('in print, room is kept under a heading only when something follows it in the text or quote', async () => {
  await library(book())
  await page.emulateMedia({media:'print'})
  try {
    const heights = await page.evaluate(async () => {
      const {markdown, htmlDocument} = await import('/js/markdown.js')
      const measure = root => [...root.querySelectorAll('blockquote')].map(quote => {
        const heading = quote.querySelector('h2')
        return Math.round(quote.getBoundingClientRect().height - heading.getBoundingClientRect().bottom + quote.getBoundingClientRect().top)
      })
      const source = '> Dear reader\n>\n> ## Yours, Ann\n\nNext paragraph.'
      const article = document.body.appendChild(Object.assign(document.createElement('article'), {className:'prose', innerHTML:markdown(source)}))
      article.style.display = 'block'
      const shown = measure(article), room = getComputedStyle(article.querySelector('h2'), '::after').content
      article.innerHTML = markdown('## One\n\nText.')
      const kept = getComputedStyle(article.querySelector('h2'), '::after').content
      article.remove()
      const frame = document.body.appendChild(document.createElement('iframe'))
      frame.srcdoc = htmlDocument('Tides', source)
      await new Promise(done => { frame.onload = done })
      const file = measure(frame.contentDocument)
      frame.remove()
      return {shown, room, kept, file}
    })
    assert.equal(heights.room, 'none')
    assert.equal(heights.kept, '""')
    for (const below of [...heights.shown, ...heights.file]) assert.ok(below >= 0 && below < 40, JSON.stringify(heights))
  } finally { await page.emulateMedia({media:null}) }
})

// The colors in a part of the page, drawn on its own as after a small change.
const colors = async clip => {
  const png = (await page.screenshot({clip})).toString('base64')
  return page.evaluate(async png => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))]))
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')
    context.drawImage(image, 0, 0)
    const {data} = context.getImageData(0, 0, image.width, image.height), found = {}
    for (let i = 0; i < data.length; i += 4) { const color = data.slice(i, i + 3).join(); found[color] = (found[color] ?? 0) + 1 }
    return found
  }, png)
}

// On a busy Mac a new selection is drawn a little later. Ask again for up to two
// seconds. A color that is wrong for good stays wrong each time.
const finalColors = async (clip, right) => {
  let found = await colors(clip)
  for (const end = Date.now() + 2000; !right(found) && Date.now() < end; found = await colors(clip)) await page.waitForTimeout(50)
  return found
}

// WebKit draws a selected line's color up to the letters above it. It left that
// part out when only the space between two lines was drawn again, and let the
// space at the end of a line stick out of the column.
// Chromium ends the color of a line where its text ends.
test('a selection is one solid block with a straight edge', {skip:engine === 'chromium'}, async () => {
  const long = 'By autumn they had a list. The lamp came on after rain, never before nine, and only when the ferry had gone. ' +
    'Orla wrote each night in a copybook with a *blue* cover: the hour, the weather, the colour of the light. Tam drew the `window`, badly, over and over, as though the drawing would explain it. '
  await library(book({chapters:[1, 2].map(i => ({id:'00000000-0000-4000-8000-00000000000' + (i + 1), title:'Part ' + i, text:long + long + '\n\n' + long}))}))
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('.chapter-copy .ln')
  let hanging = 0
  for (const [face, size, leading, theme] of [['lora', 18, 2, 'day'], ['serif', 21, 1.75, 'night'], ['sans', 20, 1.45, 'cream'], ['mono', 19, 1.75, 'day']]) for (const selector of ['#editor', '.chapter-copy']) {
    const name = [face, size, leading, theme, selector].join(' ')
    const {left, end, last, tops, over} = await page.evaluate(async ([face, size, leading, theme, selector]) => {
      const root = document.documentElement, block = document.querySelector(selector), range = document.createRange()
      Object.assign(root.dataset, {face, theme})
      root.style.setProperty('--size', size / 16 + 'rem')
      root.style.setProperty('--leading', leading)
      await Promise.all([...document.fonts].map(font => font.load()))
      block.scrollIntoView()
      if (block.id === 'editor') { block.focus(); block.setSelectionRange(0, block.value.length) }
      else getSelection().selectAllChildren(block)
      range.selectNodeContents(block.firstElementChild)
      const boxes = [...range.getClientRects()], {left, right} = block.firstElementChild.getBoundingClientRect(), end = block.getBoundingClientRect().right
      const tops = [...new Set([...block.firstElementChild.childNodes].filter(node => node.nodeType === 3).flatMap(node => {
        range.selectNode(node)
        return [...range.getClientRects()].map(box => box.top)
      }))].sort((a, b) => a - b)
      return {left, end, last:boxes.at(-1).right, tops, over:boxes.filter(box => box.right > right + 1).length}
    }, [face, size, leading, theme, selector])
    assert.ok(tops.length > 3, name)
    hanging += over
    const [paper] = Object.keys(await colors({x:Math.ceil(end) + 20, y:Math.round(tops[1]), width:4, height:4}))
    for (const top of tops.slice(1)) {
      // The last row is only selected as far as its last word.
      const strip = await finalColors({x:Math.ceil(left) + 1, y:Math.round(top) - 2, width:Math.floor((top === tops.at(-1) ? last : end) - left) - 2, height:1}, found => !found[paper])
      assert.ok(!strip[paper], `${name}: the space above a line is not selected: ${JSON.stringify(strip)}`)
    }
    const edge = await colors({x:Math.ceil(end) + 1, y:Math.round(tops[0]), width:30, height:Math.round(tops.at(-1) - tops[0])})
    assert.deepEqual(Object.keys(edge), [paper], name + ': the right edge')
  }
  assert.ok(hanging, 'no line ends in a space past the column')
})

// A slanted letter reaches past its own box, and past the column at the end of a line.
test('a line shows whole letters, and a selection hides nothing under it', async () => {
  await library(book({chapters:[{id:'00000000-0000-4000-8000-000000000002', title:'One', text:'***' + 'f'.repeat(160) + '***\n\nHe was *off* again, with a ==yellow scarf== on.\n\n> *Gone.*\n\nThe end.'}]}))
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('#editor .ln')
  let past = 0
  for (const size of [20, 22, 24, 26, 28, 32]) {
    await page.evaluate(async size => {
      Object.assign(document.documentElement.dataset, {face:'lora', theme:'day'})
      document.documentElement.style.setProperty('--size', size / 16 + 'rem')
      await Promise.all([...document.fonts].map(font => font.load()))
      document.activeElement.blur()
      getSelection().removeAllRanges()
      document.querySelector('#editor').style.clipPath = ''
    }, size)
    const {x, width, y, height} = await page.locator('#editor .ln').first().boundingBox()
    const edge = () => page.screenshot({clip:{x:Math.floor(x + width) - 40, y, width:70, height}})
    const shown = await edge()
    const cut = at => page.evaluate(at => { document.querySelector('#editor').style.clipPath = at }, at)
    await cut('none')
    assert.ok(shown.equals(await edge()), size + ': the edge of the page cuts a letter')
    await cut('inset(0 calc(var(--over) + .06rem) 0 0)')
    if (!shown.equals(await edge())) past++
  }
  assert.ok(past, 'no letter reaches past the column')
  if (engine === 'chromium') return // Its selection is opaque.

  await page.evaluate(() => { const ed = document.querySelector('#editor'); ed.focus(); ed.setSelectionRange(0, ed.value.length); ed.style.clipPath = ''; document.querySelector('#editor mark').scrollIntoView({block:'center'}) })
  const part = async (selector, i, side) => {
    const {x, y, width, height} = await page.locator('#editor ' + selector).nth(i).boundingBox()
    const found = await colors({x:Math.round(side < 0 ? x : side > 0 ? x + width : x + 4), y:Math.round(y), width:side ? 3 : Math.round(width) - 8, height:side ? Math.round(height) : 3})
    const [most] = Object.entries(found).sort((a, b) => b[1] - a[1])[0]
    return {most, step:Math.max(...Object.keys(found).map(color => Math.abs(color.split(',')[1] - most.split(',')[1])))}
  }
  assert.ok((await part('em', 1, 1)).step > 12, 'the end of a slanted letter')
  assert.ok((await part('.quote', 0, -1)).step > 8, 'the bar beside a quote')
  assert.notEqual((await part('mark', 0, 0)).most, (await part('em', 1, 0)).most, 'marked text')
})

// WebKit colors the rest of a row once the line break after it is selected.
const mixed = ['Before this one.', '', 'A short line on its own.', '', 'A paragraph that is long enough to wrap in the column, so that its *first row* reaches the edge while the last one stops early, somewhere after the start.',
  'Right below it.', '', '## A heading', '> A short quote.', '- An item', '- [ ] A task', '', '***', '', 'After it all.'].join('\n')
test('the color of a selection ends at the last word of a paragraph', {skip:engine === 'chromium'}, async () => {
  await library(book({sceneBreak:'* * *', chapters:[1, 2].map(i => ({id:'00000000-0000-4000-8000-00000000000' + (i + 1), title:'Part ' + i, text:mixed}))}))
  await saveElsewhere({...projects[0], title:'The Loud Flock'})
  await leave(options => page.goto('about:blank', options))
  await page.goto(url)
  await page.click('[data-go=library]')
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('.chapter-copy .ln')
  for (const [face, size, leading, theme, selector] of [['lora', 18, 2, 'day', '#editor'], ['serif', 21, 1.75, 'night', '.chapter-copy'], ['mono', 19, 1.45, 'cream', '#editor'], ['lora', 18, 2, 'day', '#modal .prose']]) {
    const name = [face, size, leading, theme, selector].join(' ')
    if (selector.startsWith('#modal')) { await page.locator('[data-action=versions]').first().click(); await page.click(`[data-action=version][data-i="${projects[0].revision}"]`); await page.waitForSelector(selector + ' p') }
    const rows = await page.evaluate(async ([face, size, leading, theme, selector]) => {
      const root = document.documentElement, box = document.querySelector(selector), range = document.createRange()
      Object.assign(root.dataset, {face, theme})
      root.style.setProperty('--size', size / 16 + 'rem')
      root.style.setProperty('--leading', leading)
      await Promise.all([...document.fonts].map(font => font.load()))
      box.scrollIntoView()
      if (box.id === 'editor') { box.focus(); box.setSelectionRange(0, box.value.length) }
      else getSelection().selectAllChildren(box)
      await new Promise(done => setTimeout(done, 100))
      // WebKit can fail to draw what a script selects just as a window opens. It
      // draws the next selection, such as a drag, so select again.
      if (box.closest('dialog')) {
        getSelection().removeAllRanges()
        await new Promise(done => setTimeout(done, 100))
        getSelection().selectAllChildren(box)
        await new Promise(done => setTimeout(done, 100))
      }
      const reading = box.matches('.prose'), {right} = box.getBoundingClientRect()
      return [...reading ? box.querySelectorAll('p,h2,li') : box.children].slice(0, -1).flatMap(line => {
        range.selectNodeContents(line)
        const text = [...range.getClientRects()].filter(rect => rect.width), whole = line.getBoundingClientRect()
        if (line.matches('.break')) return []
        const rows = []
        for (const rect of text) {
          const row = rows.find(row => rect.top < row.bottom - 4 && rect.bottom > row.top + 4)
          if (row) row.end = Math.max(row.end, rect.right)
          else rows.push({top:rect.top, bottom:rect.bottom, end:rect.right})
        }
        if (!rows.length) return [{text:'', y:whole.top + whole.height / 2, end:whole.left, right, last:true}]
        // A break inside a paragraph for reading ends a row as well.
        return rows.map((row, i) => ({text:line.textContent, y:(row.top + row.bottom) / 2, end:row.end, right, last:i === rows.length - 1 || reading && line.querySelector('br') && row.end < right - 100}))
      }).filter(row => row.y > 80 && row.y < innerHeight - 90)
    }, [face, size, leading, theme, selector])
    assert.ok(rows.length > 7 && rows.some(row => !row.last), name + JSON.stringify(rows))
    for (const {text, y, end, right, last} of rows) {
      const paper = Object.keys(await colors({x:Math.round(right) + 14, y:Math.round(y), width:3, height:1}))[0]
      const found = await finalColors({x:Math.ceil(end) + 2, y:Math.round(y), width:Math.floor(right - end) - 4, height:1}, found => last ? Object.keys(found).join() === paper : !found[paper])
      if (last) assert.deepEqual(Object.keys(found), [paper], `${name}: ${text || 'a blank line'}`)
      else assert.ok(!found[paper], `${name}: a full row stops before the edge: ${text}`)
    }
  }
})

// The space under the last row of a paragraph means its end to WebKit, also
// while something is selected.
test('a selection never changes where a click or a drag lands', async () => {
  const lines = ['A first line.', '', 'A paragraph that is long enough to wrap in the column, so that its *first row* reaches the edge while the last one stops early.', 'Right below it.', '', '## A heading', 'Last.'].join('\n')
  await library(book({chapters:[{id:'00000000-0000-4000-8000-000000000002', title:'One', text:lines}]}))
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('#editor .ln')
  await page.evaluate(async () => {
    const root = document.documentElement
    root.dataset.face = 'lora'
    root.style.setProperty('--size', '1.125rem')
    root.style.setProperty('--leading', 2)
    await Promise.all([...document.fonts].map(font => font.load()))
  })
  // Tall enough that nothing ever scrolls.
  const size = page.viewportSize()
  await page.setViewportSize({width:size.width, height:1300})
  const {x, y:from} = await page.locator('#editor').boundingBox(), last = await page.locator('#editor .ln').last().boundingBox()
  const to = last.y + last.height + 30
  const spot = () => page.evaluate(() => {
    const {anchorNode, anchorOffset, focusNode, focusOffset} = getSelection(), range = document.createRange()
    return [[anchorNode, anchorOffset], [focusNode, focusOffset]].map(([node, offset]) => {
      const line = [...document.querySelectorAll('#editor .ln')].findIndex(line => line.contains(node))
      if (line < 0) return node?.nodeName + offset
      range.selectNodeContents(document.querySelectorAll('#editor .ln')[line])
      range.setEnd(node, offset)
      return line + ':' + range.toString().length
    }).join()
  })
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))))
  const pass = async ends => {
    await page.evaluate(ends => {
      document.querySelector('style#plain')?.remove()
      if (!ends) document.head.insertAdjacentHTML('beforeend', '<style id="plain">[data-sel]::before,[data-sel]::after{content:none!important}</style>')
    }, ends)
    const places = []
    for (let at = from; at < to; at += 4.7) {
      await page.locator('#editor').evaluate(ed => { ed.focus({preventScroll:true}); ed.setSelectionRange(0, ed.value.length) })
      await settle()
      await page.mouse.move(x + 60, at)
      await page.mouse.down()
      await page.mouse.up()
      await settle()
      places.push(await spot())
    }
    await page.evaluate(() => document.querySelector('#editor').setSelectionRange(0, 0))
    await settle()
    await page.mouse.move(x + 30, from + 12)
    await page.mouse.down()
    // WebKit looks up the place under a pointer at rest every 50 ms.
    for (let at = from + 12; at < to; at += 4.7) { await page.mouse.move(x + 60, at); await page.waitForTimeout(70); places.push(await spot()) }
    await page.mouse.up()
    assert.ok(new Set(places.slice(-60)).size > 7, places.join(' '))
    return places
  }
  const plain = await pass(false), marked = await pass(true)
  await page.setViewportSize(size)
  assert.ok(new Set(plain).size > 15)
  assert.deepEqual(marked.flatMap((place, i) => place === plain[i] ? [] : [[i, place, plain[i]]]), [])
})

test('Shift and an arrow key go over blank lines', async () => {
  const lines = ['One line.', '', 'Two lines.', '', 'Three lines.'].join('\n')
  await library(book({chapters:[{id:'00000000-0000-4000-8000-000000000002', title:'One', text:lines}]}))
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('#editor .ln')
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done, 20))))
  const reach = async (key, from) => {
    await page.locator('#editor').evaluate((ed, from) => { ed.focus(); ed.setSelectionRange(from, from) }, from)
    await settle()
    const lengths = []
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Shift+' + key)
      await settle()
      lengths.push(await page.evaluate(() => getSelection().toString().length))
    }
    return lengths
  }
  for (const [key, from] of [['ArrowUp', lines.length], ['ArrowDown', 0]]) {
    const lengths = await reach(key, from)
    assert.ok(lengths.every((length, i) => !i || length > lengths[i - 1]), key + ' ' + lengths)
  }
})

test('the color ends at the last words of a passage selected out of view', {skip:engine === 'chromium'}, async () => {
  const text = Array.from({length:120}, (_, i) => i % 2 ? '' : 'Line ' + i + '.').join('\n')
  await library(book({chapters:[1, 2].map(i => ({id:'00000000-0000-4000-8000-00000000000' + (i + 1), title:'Part ' + i, text}))}))
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('.chapter-copy .ln')
  const line = page.locator('.chapter-copy .ln').nth(110)
  await line.evaluate(async line => {
    scrollTo(0, 0)
    getSelection().selectAllChildren(line.parentElement)
    await new Promise(done => setTimeout(done, 100))
    line.scrollIntoView({block:'center'})
  })
  await page.waitForTimeout(100)
  const box = await line.boundingBox(), y = Math.round(box.y + box.height / 2)
  const [paper] = Object.keys(await colors({x:Math.round(box.x + box.width) + 14, y, width:3, height:1}))
  const found = await colors({x:Math.round(box.x), y:Math.round(box.y + 3), width:Math.round(box.width) - 4, height:1})
  assert.ok(Object.keys(found).some(color => color !== paper), 'the line is selected')
  assert.deepEqual(Object.keys(await colors({x:Math.round(box.x + box.width / 2), y, width:200, height:1})), [paper])
})

// The order of the Library.
const shelfBook = (n, title, more = {}) => ({...book({id:'00000000-0000-4000-8000-0000000002' + String(n).padStart(2, '0'), title, updatedAt:1.7e12 - n * 1e9,
  chapters:[{id:'00000000-0000-4000-8000-0000000003' + String(n).padStart(2, '0'), title:'', text:'One.'}]}), ...more})
const listed = () => page.locator('.book-row strong').allTextContents()
const settled = titles => page.waitForFunction(titles => [...document.querySelectorAll('.book-row strong')].map(el => el.textContent).join() === titles, titles.join())
const row = title => '.book-row:has-text("' + title + '")'
async function rename(from, to) {
  await page.locator('[aria-label="Options for ' + from + '"]').press('Enter')
  await action('rename')
  await page.fill('#title', to)
  await page.keyboard.press('Enter')
  await page.waitForSelector('#modal', {state:'hidden'})
}

test('the chosen order holds after a restart and never touches a manuscript', async () => {
  await library(shelfBook(1, 'Quail'), shelfBook(2, 'Émeu'), shelfBook(3, 'Boar'), shelfBook(4, 'Part 10'), shelfBook(5, 'Part 2'),
    shelfBook(6, 'Wren', {archived:true}), shelfBook(7, 'Asp', {archived:true}))
  await settled(['Quail', 'Émeu', 'Boar', 'Part 10', 'Part 2'])
  assert.equal(await page.locator('#library-order').inputValue(), 'recent')
  const dates = async () => (await page.locator('.book-row').allTextContents()).map(text => text.replace(/\s+/g, ' ').trim()).sort()
  const before = await dates()
  await page.focus('#library-order')
  await page.selectOption('#library-order', {label:'Title A to Z'})
  assert.deepEqual(await listed(), ['Boar', 'Émeu', 'Part 2', 'Part 10', 'Quail'])
  await focused('Sort by')
  await page.click('[data-shelf=archived]')
  await settled(['Asp', 'Wren'])
  await page.click('[data-shelf=journal]')
  assert.equal(await page.locator('#library-order').isVisible(), false)
  // Search finds its own order and has no use for the menu.
  await page.fill('#find', 'one')
  assert.equal(await page.locator('#library-order').isVisible(), false)
  await page.fill('#find', '')
  await leave(options => page.reload(options))
  await page.click('[data-go=library]')
  await settled(['Boar', 'Émeu', 'Part 2', 'Part 10', 'Quail'])
  assert.equal(await page.locator('#library-order').inputValue(), 'title')
  assert.deepEqual(await dates(), before)
  await page.selectOption('#library-order', 'oldest')
  assert.deepEqual(await listed(), ['Part 2', 'Part 10', 'Boar', 'Émeu', 'Quail'])
  // Jump to keeps the latest edit first.
  await page.locator('[data-action=switch]').first().click()
  assert.deepEqual((await page.locator('#switch-results [data-chapter] small').allTextContents()).slice(0, 5), ['Quail', 'Émeu', 'Boar', 'Part 10', 'Part 2'])
  await page.keyboard.press('Escape')
  assert.deepEqual(saved, [])
  assert.deepEqual(errors, [])
})

test('no row moves and the focus stays when a manuscript is renamed or more are shown', async () => {
  const titles = Array.from({length:75}, (_, i) => 'Book ' + String(i + 1).padStart(2, '0'))
  await library(...titles.map((title, i) => shelfBook(i, title)), shelfBook(80, 'Lost and found', {archived:true}))
  const chosen = await page.locator('#library-order').elementHandle()
  await chosen.selectOption('title')
  await page.locator('.more-results').press('Enter')
  assert.equal((await listed()).length, 75)
  assert.equal(await page.evaluate(() => document.activeElement.querySelector('strong').textContent), 'Book 61', 'on to the first new one')
  await page.locator(row('Book 40')).scrollIntoViewIfNeeded()
  const scroll = await page.evaluate(() => scrollY), box = await boxOf(row('Book 40')), below = await boxOf(row('Book 41')), history = await page.evaluate(() => window.history.length)
  await rename('Book 40', 'A new name')
  await focused('Options for A new name')
  assert.equal(await page.evaluate(() => scrollY), scroll)
  assert.deepEqual([await boxOf(row('A new name')), await boxOf(row('Book 41'))], [box, below])
  assert.equal(await page.evaluate(() => window.history.length), history)
  assert.deepEqual(saved.map(({title, chapters}) => [title, chapters[0].text]), [['A new name', 'One.']])
  await page.click('[data-shelf=projects]')
  await page.waitForFunction(() => document.querySelector('.book-row strong').textContent === 'A new name')
  // The same by date, where the change would bring it to the top.
  await page.selectOption('#library-order', 'recent')
  await rename('Book 10', 'Another name')
  assert.equal((await listed()).indexOf('Another name'), 10)
  await page.click('[data-shelf=projects]')
  await page.waitForFunction(() => document.querySelector('.book-row strong').textContent === 'Another name')
  // One that goes to the end of the other list is shown there, past the first 60.
  await page.selectOption('#library-order', 'oldest')
  await page.click('[data-shelf=archived]')
  await page.locator('[aria-label="Options for Lost and found"]').press('Enter')
  await action('archive')
  await page.waitForSelector('[data-shelf=projects][aria-pressed=true]')
  await page.waitForFunction(() => document.activeElement.querySelector('strong')?.textContent === 'Lost and found')
  assert.equal((await listed()).indexOf('Lost and found'), 75)
  assert.ok(await page.evaluate(() => { const {top, bottom} = document.activeElement.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight }))
  assert.deepEqual(errors, [])
})

test('an import with the Library open leaves the menu and its choice alone', async () => {
  await library(shelfBook(1, 'Quail'), shelfBook(2, 'Boar'))
  await page.selectOption('#library-order', 'title')
  const menu = await page.locator('#library-order').elementHandle()
  await action('import')
  const backup = {app:'wordhoard', version:1, entries:[], projects:[shelfBook(8, 'Crow')]}
  await page.setInputFiles('#file', {name:'backup.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(backup))})
  await page.click('[data-action=do-import]')
  await settled(['Boar', 'Crow', 'Quail'])
  assert.ok(await menu.evaluate(menu => menu.isConnected && menu.value === 'title'))
  assert.deepEqual(errors, [])
})

test('the order fits beside the tabs or below them, and is large enough to tap', async () => {
  await library(shelfBook(1, 'Quail'), shelfBook(2, 'Boar'))
  const size = page.viewportSize()
  for (const [width, text, beside] of [[1000, 16, true], [820, 16, true], [820, 32, false], [390, 16, false], [320, 16, false], [320, 32, false]]) {
    await page.setViewportSize({width, height:700})
    await page.evaluate(text => { document.documentElement.style.fontSize = text + 'px' }, text)
    const name = width + ' points, text ' + text, menu = await boxOf('#library-order'), tabs = await boxOf('.tabs'), first = await boxOf('.book-row')
    assert.ok(menu.height >= 44, name)
    assert.ok(menu.x >= 0 && menu.x + menu.width <= width, name)
    assert.equal(menu.y + menu.height <= tabs.y + tabs.height + 1, beside, name)
    assert.ok(menu.y + menu.height <= first.y, name)
    for (const label of await page.locator('#library-order option').allTextContents()) {
      const cut = await page.locator('#library-order').evaluate((menu, label) => {
        const style = getComputedStyle(menu), pen = document.createElement('canvas').getContext('2d')
        pen.font = style.font
        return pen.measureText(label).width > menu.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 1
      }, label)
      assert.equal(cut, false, name + ': ' + label)
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = '' })
  await page.setViewportSize(size)
  // The line under it is straight until the keyboard gets there and draws the ring.
  const look = () => page.locator('#library-order').evaluate(menu => {
    const {outlineColor, borderBottomLeftRadius} = getComputedStyle(menu)
    return [menu === document.activeElement, outlineColor !== 'rgba(0, 0, 0, 0)', borderBottomLeftRadius !== '0px']
  })
  await page.locator('.tabs').click({position:{x:2, y:2}})
  await page.locator('#library-order').focus()
  assert.deepEqual(await look(), [true, false, false])
  await page.locator('[data-shelf=archived]').focus()
  await page.keyboard.press('Alt+Tab')
  assert.deepEqual(await look(), [true, true, true])
})

test('a selection dragged onto the bars while reading stays in the text', async () => {
  const long = Array.from({length:30}, (_, i) => 'The boats lay still, line ' + i + '.').join('\n\n')
  await write({chapters:[{id:'00000000-0000-4000-8000-000000000002', title:'One', text:long}, {id:'00000000-0000-4000-8000-000000000003', title:'Two', text:'Later.\n\n---\n\nThe end.'}]})
  await action('reading')
  await page.waitForSelector('.reading #editor')
  await page.evaluate(() => scrollTo(0, 300))
  const dock = await page.locator('#dock').boundingBox(), {x} = await page.locator('#editor').boundingBox()
  await page.mouse.move(x + 20, dock.y - 200)
  await page.mouse.down()
  await page.mouse.move(x + 200, dock.y + 20, {steps:6})
  await page.mouse.up()
  const picked = await page.evaluate(() => getSelection().toString())
  assert.ok(picked.length > 20 && picked.length < 400, picked)
  assert.ok(!picked.includes('The end.'))
})
