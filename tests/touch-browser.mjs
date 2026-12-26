// Every view on iPhone and iPad, in headless Chrome that says it has a touch
// screen. After npm run build, with local Playwright on NODE_PATH:
//   SHOTS=/some/folder node tests/touch-browser.mjs
// It writes to a temporary journal filled with invented text, and checks that
// nothing runs off the side and everything tappable is at least 44 points.
// ONLY=stats,library and WIDTHS=375 narrow a run. SHOTS is optional.
import assert from 'node:assert/strict'
import {execFileSync, spawn} from 'node:child_process'
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test, {after} from 'node:test'
import {fileURLToPath} from 'node:url'

const {chromium} = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url)), port = process.env.PORT ?? '7597'
const home = mkdtempSync(join(tmpdir(), 'wordhoard-touch-')), env = {...process.env, WORDS_HOME:join(home, 'journal')}
const shots = process.env.SHOTS, only = process.env.ONLY?.split(','), widths = process.env.WIDTHS?.split(',').map(Number)
if (shots) mkdirSync(shots, {recursive:true})
const server = spawn('python3', ['-B', 'server.py', '--port', port], {cwd:root, env, stdio:'ignore'})
let browser
after(async () => {
  await browser?.close()
  server.kill()
  rmSync(home, {recursive:true, force:true})
})

async function launchUrl() {
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break } catch { await new Promise(r => setTimeout(r, 100)) }
  }
  return execFileSync('python3', ['-B', 'server.py', '--port', port, '--launch-url'], {cwd:root, env, encoding:'utf8'}).trim()
}
const url = await launchUrl()
execFileSync('python3', ['-B', 'scripts/showcase/seed.py'], {cwd:root, env, input:url + '\n'})

const words = text => text.split(/\s+/).filter(Boolean).length
const lines = ['The tide had gone out further than anyone remembered.', 'Mara counted the boats twice and got a different number each time.',
  '“You said Tuesday,” said Ivo.', '“I said a Tuesday.” She laughed and looked away from the water.', 'Nobody was happy about the rope.',
  'By evening the harbour smelled of tar and cold iron, and the lamps were lit one by one along the wall, slowly, as if somebody were thinking about it.']
const scene = n => Array.from({length:10}, (_, i) => lines[(i * n + i) % lines.length] + ' ' + lines[(i + n) % lines.length]).join('\n\n')
const chapter = (title, text) => ({id:crypto.randomUUID(), title, text, written:words(text)})
const project = (kind, title, chapters, more = {}) => ({id:crypto.randomUUID(), title, kind, revision:1, updatedAt:Date.now() - 6e8, archived:false,
  chapters, written:chapters.reduce((n, c) => n + c.written, 0), ...more})
const novel = project('book', 'The Harbourmaster’s Unreasonably Long Winter Ledger', Array.from({length:14}, (_, i) =>
  chapter(i % 3 ? '' : 'What the tide left behind, part ' + (i + 1), (i ? '' : '## The first morning\n\n> A quoted line from the ledger.\n\n- [ ] Ask about the *rope*\n- [x] Mend the **net**\n\nSee [the chart](https://example.org/chart).\n\n') +
    [1, 2, 3].map(n => scene(n + i)).join('\n\n---\n\n'))), {cast:[['Tom', ''], ['Harbourmaster of the Northern Lights and Lower Quay', 'Mara']]})
const play = project('script', 'Low Water', [chapter('', 'INT. HARBOUR OFFICE - NIGHT\n\nRain on the glass. MARA counts coins into a tin.\n\nIVO\n(from the door)\nYou said Tuesday.\n\nMARA\nI said a Tuesday.\n\nCUT TO:\n\nEXT. QUAY - DAWN\n\nThe boats are gone.')])
const old = project('story', 'An older draft', [chapter('', lines.join('\n\n'))], {archived:true})
// The seed leaves this day empty. It gets three sittings.
const sat = new Date(Date.now() - 9 * 864e5), daily = [sat.getFullYear(), sat.getMonth() + 1, sat.getDate()].map(n => String(n).padStart(2, '0')).join('-')
sat.setHours(7, 2, 0, 0)
const timeline = [0, 95, 260].flatMap((from, i) => Array.from({length:11}, (_, minute) => [+sat + (from + minute) * 6e4, i * 60 + minute * 6]))
const day = {date:daily, text:scene(2), goal:750, projectWords:0, timeline, revision:1, updatedAt:timeline.at(-1)[0], activeMs:18e5, breaks:2,
  completedAt:null, timeTo750Ms:null, startedAt:+sat, peakWords:words(scene(2))}
const key = url.split('#key=')[1]
const response = await fetch(`http://127.0.0.1:${port}/api/import`, {method:'POST', headers:{'Content-Type':'application/json', 'X-Wordhoard-Key':key},
  body:JSON.stringify({version:1, entries:[day], projects:[novel, play, old], dayDrafts:[]})})
assert.ok(response.ok, await response.text())

browser = await chromium.launch({channel:'chrome', headless:true, args:['--mute-audio']})
const all = [
  {name:'375', width:375, height:812, insets:{top:50, bottom:34}},
  {name:'390', width:390, height:844, insets:{top:47, bottom:34}},
  {name:'402', width:402, height:874, insets:{top:62, bottom:34}},
  {name:'744', width:744, height:1133, insets:{top:24, bottom:20}},
  {name:'1194', width:1194, height:834, insets:{top:24, bottom:20}},
]
const devices = all.filter(d => !widths || widths.includes(d.width))
const [, , iphone, , ipad] = all, sideways = {name:'874', width:874, height:402, insets:{left:62, right:62, bottom:20}}
// An iPad app in a third of the screen.
const split = {name:'320', width:320, height:1133, idiom:'pad', insets:{top:24, bottom:20}}

async function open(device, theme, seed = {}, scale = 100) {
  const context = await browser.newContext({viewport:{width:device.width, height:device.height}, isMobile:true, hasTouch:true, deviceScaleFactor:2, reducedMotion:'reduce'})
  const page = await context.newPage(), cdp = await context.newCDPSession(page)
  page.inset = async ({top = 0, bottom = 0, left = 0, right = 0}) =>
    cdp.send('Emulation.setSafeAreaInsetsOverride', {insets:{top, bottom, left, right, topMax:top, bottomMax:bottom, leftMax:left, rightMax:right}})
  await page.inset(device.insets)
  // What the app does around the page.
  await context.addInitScript(({idiom, theme, seed, scale}) => {
    window.wordhoardHost = {platform:'ios', idiom, version:'1.0', can:{sync:false, dictation:false, print:false, sounds:false, settings:true}}
    window.webkit = {messageHandlers:{wordhoard:{async postMessage(message) {
      if (message.action === 'drafts') return []
      if (message.action === 'draft') return {saved:true}
      return {reminder:true, minutes:1140, nudge:true, denied:true, lock:true, lockName:idiom === 'pad' ? 'Touch ID' : 'Face ID', delay:5, dictation:false}
    }}}}
    for (const [name, value] of Object.entries({theme, ...seed})) if (localStorage.getItem('ink:' + name) === null) localStorage.setItem('ink:' + name, JSON.stringify(value))
    addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = scale + '%'
      document.querySelector('meta[name=viewport]').content = 'width=device-width,initial-scale=1,viewport-fit=cover' })
  }, {idiom:device.idiom ?? (device.width < 700 || device.height < 500 ? 'phone' : 'pad'), theme, seed, scale})
  await page.goto(url)
  await page.waitForSelector('#editor')
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(400)
  return page
}

const tap = (page, selector) => page.locator(selector).first().tap()
const go = where => async page => {
  await tap(page, `#mast [data-go=${where}]`)
  await page.waitForTimeout(500)
}
const menu = action => async page => {
  await tap(page, '#dock [data-action=more]')
  await tap(page, `#modal [data-action=${action}]`)
  await page.waitForTimeout(600)
}
const book = id => page => page.evaluate(id => window.wordhoard.open({project:id}), id).then(() => page.waitForTimeout(700))
const native = (page, detail) => page.evaluate(detail => window.dispatchEvent(new CustomEvent('wordhoard-native', {detail})), detail)
// The app ends the page at the top of its keyboard bar.
const raise = async page => {
  const {width, height} = page.viewportSize()
  await page.inset({...[...all, sideways, split].find(d => d.width === width).insets, bottom:0})
  await page.setViewportSize({width, height:Math.round(height * .56)})
  await native(page, {kind:'keyboard', visible:'yes'})
  await page.waitForTimeout(400)
}
const keyboard = async page => { await page.focus('#editor'); await raise(page) }
const both = (...steps) => async page => { for (const step of steps) await step(page) }
const stats = (tab, more) => async page => {
  await go('stats')(page)
  await tap(page, `.ins-tabs [data-do=${tab}]`)
  await page.waitForTimeout(1500)
  if (tab === 'craft' || tab === 'book') {
    await page.selectOption('[data-change=source]', novel.id)
    await page.waitForTimeout(2500)
  }
  await more?.(page)
}
const unfold = async page => {
  for (const summary of await page.locator('.ins-fold summary').all()) await summary.tap()
  await page.waitForTimeout(300)
}
const exporting = both(book(novel.id), page => tap(page, '.project-top [data-action=project-menu]'), page => tap(page, '#modal [data-action=book-export]'))
const importing = both(go('settings'), page => tap(page, '[data-action=import]'))
const searchFor = async (page, query) => {
  await page.fill('#all-query', query)
  await page.waitForTimeout(500)
}
const searching = query => async page => {
  await menu('search-all')(page)
  await searchFor(page, query)
}
const views = {
  today: async () => {},
  'today-typing': keyboard,
  month: page => tap(page, '.month-title'),
  options: page => tap(page, '#dock [data-action=more]'),
  'past-day': both(page => tap(page, '.month-title'), async page => { await tap(page, '.month-list .row:nth-child(3)'); await page.waitForTimeout(500) }),
  'past-find': both(page => tap(page, '.month-title'), async page => { await tap(page, '.month-list .row:nth-child(3)'); await page.waitForTimeout(500) }, menu('find')),
  manuscript: book(novel.id),
  'manuscript-typing': both(book(novel.id), keyboard),
  script: book(play.id),
  'script-export': both(book(play.id), page => tap(page, '.project-top [data-action=project-menu]'), page => tap(page, '#modal [data-action=book-export]')),
  outline: both(book(novel.id), page => tap(page, '.project-top [data-action=outline]')),
  chapters: both(book(novel.id), page => tap(page, '.project-top [data-action=chapters]')),
  'manuscript-menu': both(book(novel.id), page => tap(page, '.project-top [data-action=project-menu]')),
  'project-icon': both(book(novel.id), page => tap(page, '.project-top [data-action=project-menu]'), page => tap(page, '#modal [data-action=project-icon]')),
  'project-icon-typing': both(book(novel.id), page => tap(page, '.project-top [data-action=project-menu]'), page => tap(page, '#modal [data-action=project-icon]'), page => page.fill('#icon-query', 'sea'), raise),
  'scene-breaks': both(book(novel.id), page => tap(page, '.project-top [data-action=project-menu]'), page => tap(page, '#modal [data-action=scene-breaks]')),
  export: both(book(novel.id), page => tap(page, '.project-top [data-action=project-menu]'), page => tap(page, '#modal [data-action=book-export]')),
  'export-pdf': both(exporting, page => tap(page, '#export-pdf'), page => page.waitForSelector('#book-export')),
  'export-layout': both(exporting, page => tap(page, '#export-pdf'), page => tap(page, '.page-layout summary'), page => page.selectOption('[name=margins]', 'custom')),
  'export-epub': both(exporting, page => tap(page, '#export-epub'), page => page.waitForSelector('#book-export')),
  'export-journal': both(page => tap(page, '.month-title'), page => tap(page, '#modal [data-action=all-text],#modal [data-action=export-month]')),
  versions: both(book(novel.id), menu('versions')),
  reading: both(book(novel.id), menu('preview')),
  formatting: menu('formatting'),
  find: both(menu('find'), async page => { await page.fill('#find-query', 'the'); await page.waitForTimeout(400) }),
  'find-typing': both(book(novel.id), menu('find'), async page => { await page.fill('#find-query', 'the') }, raise),
  'find-replace': both(book(novel.id), menu('find'), async page => { await page.fill('#find-query', 'the'); await tap(page, '#find-toggle') }, raise),
  'search-all': both(book(novel.id), searching('the')),
  'search-all-typing': both(book(novel.id), searching('the'), raise),
  'search-all-replace': both(book(novel.id), searching('rope'), page => tap(page, '#all-toggle'), async page => { await page.fill('#all-with', 'line') }, raise),
  'search-all-preview': both(book(novel.id), searching('rope'), page => tap(page, '#all-toggle'), async page => { await page.fill('#all-with', 'line'); await tap(page, '#all-preview'); await page.waitForTimeout(400) }),
  'search-journal': searching('the'),
  focus: async page => { await tap(page, '#tools [data-action=focus]'); await page.waitForTimeout(300) },
  jump: async page => { await tap(page, '#mast [data-action=switch]'); await page.waitForTimeout(300) },
  library: go('library'),
  'library-new': both(go('library'), page => tap(page, '.page-top [data-action=new]')),
  'library-journal': both(go('library'), async page => { await tap(page, '[data-shelf=journal]'); await page.waitForTimeout(400); await tap(page, '.browse-month summary') }),
  'library-archived': both(go('library'), async page => { await tap(page, '[data-shelf=archived]'); await page.waitForTimeout(400) }),
  'library-search': both(go('library'), async page => { await page.fill('#main input[type=search]', 'tom'); await page.waitForTimeout(1200) }),
  'stats-overview': stats('overview'),
  'stats-habit': stats('habit', unfold),
  'stats-daily': stats('daily'),
  'stats-book': stats('book', unfold),
  'stats-craft': stats('craft', unfold),
  cast: stats('craft', both(unfold, page => tap(page, '[data-cast]'), page => page.waitForSelector('#cast-form'))),
  'cast-changes': stats('craft', both(unfold, page => tap(page, '[data-cast-changes]'), page => page.waitForSelector('#cast-form'))),
  'daily-stats': both(page => page.evaluate(date => window.wordhoard.open({day:date}), daily).then(() => page.waitForTimeout(500)), menu('daily'), async page => { await page.waitForTimeout(1200) }, unfold),
  badges: both(go('badges'), page => page.waitForTimeout(1500)),
  share: both(go('badges'), async page => { await page.waitForTimeout(1000); await tap(page, '#main .page-top .btn'); await page.waitForTimeout(500) }),
  settings: go('settings'),
  'settings-help': both(go('settings'), page => page.locator('#version').scrollIntoViewIfNeeded()),
  submission: both(go('settings'), page => tap(page, '[data-action=submission-details]')),
  import: importing,
  'import-choice': both(importing, page => page.setInputFiles('#file', {name:'Harbour notes.md', mimeType:'text/markdown', buffer:Buffer.from('# Harbour notes\n\nThe rope was wet.')}), page => page.waitForSelector('[data-action=import-draft]')),
  'import-draft': both(go('library'), page => tap(page, '.page-top [data-action=new]'), page => page.setInputFiles('#source', {name:'Harbour notes.rtf', mimeType:'application/rtf', buffer:Buffer.from('{\\rtf1 The rope was {\\i wet}.}')}), page => page.waitForFunction(() => /word/.test(document.querySelector('#draft-status').textContent) && !/Reading/.test(document.querySelector('#draft-status').textContent))),
  'import-skipped': both(importing, page => page.setInputFiles('#file', {name:'backup.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify({entries:[day, {...day, date:'2019-03-04'}],
    projects:[{...novel, chapters:novel.chapters.slice(1)}, play]}))}), page => page.waitForSelector('#import-result .rules')),
  acknowledgments: both(go('settings'), page => tap(page, '[data-action=acknowledgments]'), page => tap(page, '.license summary'), page => page.waitForSelector('.license[data-read]')),
  warmup: page => tap(page, '[data-action=tool-warmup]'),
  'warmup-mine': async page => { await tap(page, '[data-action=tool-warmup]'); await tap(page, '[data-reading=mine]') },
  sprint: page => tap(page, '[data-action=tool-timer]'),
}

// Look at where a tap would land rather than at the size of the drawing.
function small() {
  const top = [...document.querySelectorAll('dialog')].filter(d => d.matches(':modal')).at(-1) ?? document
  const found = [], seen = new Set()
  const usable = 'button,a[href],input,select,textarea,summary,[role=button]'
  for (const node of top.querySelectorAll(usable)) {
    if (node.matches('.skip,[type=hidden],.prose input:disabled')) continue
    const el = node.matches('input') && node.closest('label') || node
    if (seen.has(el) || !el.checkVisibility({visibilityProperty:true, contentVisibilityAuto:true}) || !el.getClientRects().length) continue
    seen.add(el)
    el.scrollIntoView({block:'center', inline:'center', behavior:'instant'})
    const box = el.getClientRects()[0], x = box.left + box.width / 2, y = box.top + box.height / 2
    // The search bar floats over the page. What it hides for now isn't small.
    if (document.elementFromPoint(x, y)?.closest('#document-find') && !el.closest('#document-find')) continue
    // A checkbox or link in the text can't be taller than its line.
    const inText = node.matches('.task input,.prose a'), up = inText ? 13 : 21
    const missed = [[0, 0], [-21, 0], [21, 0], [0, -up], [0, up]].filter(([dx, dy]) => {
      const px = x + dx, py = y + dy
      if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) return false
      const hit = document.elementFromPoint(px, py)
      if (hit?.closest('#document-find') && !el.closest('#document-find')) return false
      return !hit || !el.contains(hit) && hit.closest('label')?.control !== el
    })
    if (missed.length) found.push([node.tagName.toLowerCase(), node.id && '#' + node.id, node.className && '.' + node.className, node.dataset.action ?? node.dataset.do ?? '',
      JSON.stringify((node.textContent || node.getAttribute('aria-label') || '').trim().slice(0, 28)), Math.round(box.width) + 'x' + Math.round(box.height), JSON.stringify(missed), document.elementFromPoint(x + missed[0][0], y + missed[0][1])?.outerHTML.slice(0, 160)].filter(Boolean).join(' '))
  }
  scrollTo(0, 0)
  return found
}

for (const device of devices) for (const [name, act] of Object.entries(views)) {
  if (only && !only.includes(name)) continue
  test(name + ' at ' + device.name, async () => {
    for (const theme of process.env.THEMES?.split(',') ?? ['day', 'cream', 'night']) {
      const page = await open(device, theme, {'last-book':novel.id})
      const errors = []
      page.on('pageerror', error => errors.push(String(error)))
      await act(page)
      await page.waitForTimeout(150)
      if (shots) {
        // Scrolled lists and long pages have more to look at below the fold.
        await page.screenshot({path:join(shots, `${name}-${device.name}-${theme}.png`)})
        if (theme === 'day' && /^(stats|daily|settings|badges)/.test(name)) await page.screenshot({path:join(shots, `${name}-${device.name}-full.png`), fullPage:true})
      }
      assert.deepEqual(errors, [])
      if (theme === 'day') {
        const over = await page.evaluate(width => document.documentElement.scrollWidth - width, device.width)
        const tiny = await page.evaluate(small)
        assert.deepEqual({over:Math.max(0, over), tiny}, {over:0, tiny:[]})
      }
      await page.context().close()
    }
  })
}

const once = (name, device, seed, run, scale) => (!only || only.includes(name)) && test(name, async () => {
  const page = await open(device, 'day', seed, scale)
  await run(page)
  if (scale) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'runs off the side')
  if (shots) await page.screenshot({path:join(shots, name.replaceAll(' ', '-') + '.png')})
  await page.context().close()
})
const top = (page, selector) => page.locator(selector).first().evaluate(el => el.getBoundingClientRect().top)

once('a search shows several matches above the keyboard', all[0], {'last-book':novel.id}, async page => {
  await views['search-all-typing'](page)
  const seen = () => page.evaluate(() => [...document.querySelectorAll('#all-results [data-hit]')].filter(row => {
    const {top, bottom, left} = row.getBoundingClientRect()
    return bottom <= innerHeight && row.contains(document.elementFromPoint(left + 20, bottom - 8)) && row.contains(document.elementFromPoint(left + 20, top + 8))
  }).length)
  assert.ok(await seen() >= 3, String(await seen()))
  await tap(page, '#all-toggle')
  assert.ok(await seen() >= 1, String(await seen()))
})
once('the icon in the Library opens its window', iphone, {}, async page => {
  await go('library')(page)
  const row = `.book-row:has([data-id="${play.id}"])`, icon = page.locator(row + ' .book-icon')
  assert.equal(await icon.getAttribute('aria-label'), 'Change icon of Low Water')
  await icon.scrollIntoViewIfNeeded()
  const box = await icon.boundingBox()
  // The very edge of it, beside the title.
  await page.touchscreen.tap(box.x + box.width - 2, box.y + box.height / 2)
  await page.waitForSelector('#icon-picker')
  // Focus in the field would bring up the keyboard.
  assert.equal(await page.evaluate(() => document.activeElement.matches('input')), false)
  assert.deepEqual(await page.locator('#icon-query').evaluate(field => ['autocorrect', 'autocapitalize'].map(name => field.getAttribute(name))), ['off', 'none'])
  await page.locator('#icon-query').tap()
  await raise(page)
  await page.keyboard.type('harbour')
  await page.waitForSelector('#icon-list [data-icon=anchor]')
  // Return puts the keyboard away. It chooses nothing that the writer may not have seen.
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => document.activeElement.matches('input')), false)
  assert.ok(await page.isVisible('#icon-picker'))
  await native(page, {kind:'keyboard', visible:'no'})
  await page.setViewportSize({width:iphone.width, height:iphone.height})
  await tap(page, '#icon-list [data-icon=anchor]')
  await page.waitForSelector('#modal', {state:'hidden'})
  assert.equal(await icon.locator('use').getAttribute('href'), '/manuscript-icons.svg#anchor')
  // The header goes away with the keyboard up, so Chromium scrolls a little.
  const after = await icon.boundingBox()
  assert.ok(after.y > 0 && Math.abs(after.y - box.y) < iphone.height / 4, JSON.stringify([box, after]))
  assert.equal(await page.locator('#editor').count(), 0)
  const title = await page.locator(row + ' .row').boundingBox()
  await page.touchscreen.tap(title.x + 3, title.y + title.height / 2)
  await page.waitForSelector('#editor')
  assert.equal(await page.locator('#editor').getAttribute('data-project'), play.id)
})
for (const [name, device, least] of [['an iPhone', all[0], 10], ['an iPhone on its side', sideways, 10], ['an iPad on its side', ipad, 12], ['an upright iPad', all[3], 12], ['an iPad in a narrow split', split, 12]]) for (const scale of [100, 135])
  once(`icons are found above the keyboard on ${name}${scale > 100 ? ' with the largest text' : ''}`, device, {}, async page => {
    await go('library')(page)
    await tap(page, '.book-icon')
    await page.waitForSelector('#icon-picker')
    assert.deepEqual(await page.evaluate(small), [])
    await page.locator('#icon-query').tap()
    await raise(page)
    await page.keyboard.type('sea')
    await page.waitForFunction(() => document.querySelectorAll('#icon-list button').length > 5)
    // Icons that can be tapped, and the field with what was typed.
    const seen = await page.evaluate(() => [...document.querySelectorAll('#icon-list button')].filter(tile => {
      const {top, bottom, left, right} = tile.getBoundingClientRect(), x = (left + right) / 2
      return bottom <= innerHeight && tile.contains(document.elementFromPoint(x, bottom - 3)) && tile.contains(document.elementFromPoint(x, top + 3))
    }).length)
    assert.ok(seen >= (scale > 100 ? 4 : least), String(seen))
    const [field, close, modal] = await Promise.all(['#icon-query', '#modal [data-action=close]', '#modal'].map(selector => page.locator(selector).boundingBox()))
    assert.ok(field.y >= (device.insets.top ?? 0) && field.x + field.width <= close.x + 1 || field.y >= close.y + close.height, JSON.stringify([field, close]))
    assert.ok(modal.x >= 0 && modal.x + modal.width <= device.width && modal.y >= (device.insets.top ?? 0))
    assert.equal(await page.locator('#modal').evaluate(el => el.scrollHeight - el.clientHeight), 0, 'only the list scrolls')
    assert.deepEqual(await page.evaluate(small), [])
  }, scale)
once('an iPhone on its side finds in a manuscript', sideways, {'last-book':novel.id}, async page => {
  await views['search-all-typing'](page)
  const row = page.locator('#all-results [data-hit]').first()
  await row.scrollIntoViewIfNeeded()
  await row.tap()
  await page.waitForTimeout(600)
  assert.equal(await page.locator('#modal').evaluate(el => el.open), false)
})
once('a match opens in its chapter and the search returns to it', iphone, {'last-book':novel.id}, async page => {
  await both(book(novel.id), searching('chart'))(page)
  await searchFor(page, 'cold iron')
  const row = page.locator('#all-results [data-hit]').nth(20), id = await row.getAttribute('id')
  await row.scrollIntoViewIfNeeded()
  await row.tap()
  await page.waitForTimeout(900)
  assert.equal(await page.locator('#modal').evaluate(el => el.open), false)
  assert.equal(await page.evaluate(() => {
    const ed = document.querySelector('#editor'), box = ed.caretRect(ed.selectionStart)
    return ed.value.slice(ed.selectionStart, ed.selectionStart + 9) + (box.top > 0 && box.bottom < innerHeight)
  }), 'cold irontrue')
  assert.notEqual(await page.locator('#editor').getAttribute('data-chapter'), novel.chapters[0].id)
  await menu('search-all')(page)
  assert.equal(await page.inputValue('#all-query'), 'cold iron')
  assert.equal(await page.locator('#all-results [aria-selected=true]').getAttribute('id'), id)
})
once('an iPhone on its side', sideways, {'last-book':novel.id}, async page => {
  await book(novel.id)(page)
  assert.deepEqual(await page.evaluate(small), [])
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await page.locator('#editor').evaluate(el => el.getBoundingClientRect().left >= 62))
})
once('a tap shows the value of a bar', iphone, {}, async page => {
  await stats('habit', unfold)(page)
  const chart = page.locator('.habit-bars').first(), line = page.locator('.habit-bars ~ .ins-value').first()
  assert.equal(await line.textContent(), 'Tap a bar for its value.')
  await chart.scrollIntoViewIfNeeded()
  const box = await chart.boundingBox()
  await page.touchscreen.tap(box.x + box.width * 7.5 / 24, box.y + 10)
  assert.match(await line.textContent(), /^7 am, [\d,]+ words$/)
  await stats('craft')(page)
  await tap(page, '.ins-tone .ins-balance>div:last-child span:nth-child(3)')
  assert.match(await page.locator('.ins-tone .ins-value').textContent(), /^Chapter 3 · /)
  await stats('book', unfold)(page)
  const row = page.locator('.book-scenes li').nth(1)
  await row.scrollIntoViewIfNeeded()
  const bar = await row.locator('svg').boundingBox()
  await page.touchscreen.tap(bar.x + 6, bar.y + 6)
  assert.match(await row.locator('.ins-value').textContent(), /^Scene 1 · \d+ words$/)
})
once('the keyboard hides the header without moving the text', iphone, {}, async page => {
  await book(novel.id)(page)
  await page.focus('#editor')
  await page.evaluate(() => scrollTo(0, 400))
  await page.waitForTimeout(300)
  const line = '#editor .ln:nth-child(9)', before = await top(page, line)
  await native(page, {kind:'keyboard', visible:'yes'})
  assert.ok(await page.locator('#mast').isHidden())
  const near = async () => assert.ok(Math.abs(await top(page, line) - before) < 2, `${before} moved to ${await top(page, line)}`)
  await near()
  await native(page, {kind:'keyboard', visible:'no'})
  await near()
  // At the top there is nothing to hold, so the header comes back into view.
  await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0) })
  await native(page, {kind:'keyboard', visible:'yes'})
  await native(page, {kind:'keyboard', visible:'no'})
  assert.equal(await top(page, '#mast'), 0)
})
// WebKit doesn't hold the text in place by itself when something above it goes.
const unanchored = page => page.addStyleTag({content:'html{overflow-anchor:none}'})
once('the keyboard keeps the text still on an iPhone on its side', sideways, {'last-book':novel.id}, async page => {
  await unanchored(page)
  await book(novel.id)(page)
  await page.focus('#editor')
  await page.evaluate(() => scrollTo(0, 400))
  await page.waitForTimeout(300)
  const {width, height} = page.viewportSize(), low = {width, height:Math.round(height * .56)}
  const line = await page.evaluateHandle(() => document.elementsFromPoint(innerWidth / 2, 110).find(el => el.matches('#editor .ln')))
  // The caret is on the first line in view, so nothing else has a reason to scroll.
  await line.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 8))
  const read = () => line.evaluate(el => el.getBoundingClientRect().top), before = await read()
  await line.evaluate(el => getSelection().collapse(el, 0))
  // The app may tell the page before or after it changes the page's height.
  const say = visible => () => native(page, {kind:'keyboard', visible}), size = to => () => page.setViewportSize(to)
  const leave = () => page.evaluate(() => document.activeElement.blur()), back = () => page.evaluate(() => document.querySelector('#editor').focus({preventScroll:true}))
  for (const [name, ...steps] of [['event, then size', say('yes'), size(low)], ['closing', leave, say('no'), size({width, height})],
    ['size, then event', back, size(low), say('yes')], ['closing by size first', leave, size({width, height}), say('no')]]) {
    for (const step of steps) {
      await step()
      await page.waitForTimeout(200)
      assert.ok(Math.abs(await read() - before) < 2, `${name}: ${before} moved to ${await read()}`)
    }
    assert.equal(await page.locator('#mast').isHidden(), !name.startsWith('closing'))
  }
})
for (const [name, device] of [['iPhone', iphone], ['iPhone on its side', sideways], ['iPad', all[3]]]) once('the backup notice leaves room to write on an ' + name, device, {}, async page => {
  const notice = page.locator('#backup-notice'), tomorrow = new Date()
  // It only shows on a page without words, and the seed has written today's.
  assert.equal(await notice.count(), 0)
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(9, 0, 0, 0)
  await page.clock.install({time:tomorrow})
  await page.reload()
  await notice.waitFor()
  await page.evaluate(() => document.fonts.ready)
  if (shots) for (const theme of ['day', 'cream', 'night']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
    await page.waitForTimeout(250)
    await page.screenshot({path:join(shots, `backup-notice-${device.name}-${theme}.png`)})
  }
  assert.ok((await notice.boundingBox()).height < Math.max(device.height * .16, 70))
  assert.ok(await top(page, '#editor') < device.height * .7, String(await top(page, '#editor')))
  assert.deepEqual((await page.evaluate(small)).filter(found => found.includes('backup')), [])
  const close = () => tap(page, '#backup-notice [data-action=close-backup-notice]'), focused = () => page.evaluate(() => document.activeElement.id)
  await keyboard(page)
  assert.ok(await notice.isHidden())
  // With a hardware keyboard the caret stays in the text, and nothing covers
  // the notice. Closing it must not take the next letter away from the text.
  await native(page, {kind:'keyboard', visible:'no'})
  await close()
  assert.equal(await notice.count(), 0)
  assert.equal(await focused(), 'editor')
  await page.keyboard.type('Rain')
  assert.equal(await page.evaluate(() => document.querySelector('#editor').value), 'Rain')
  // Without one, the caret goes when the keyboard does. The text must not get
  // it back, or the keyboard would open again.
  for (const _ of 'Rain') await page.keyboard.press('Backspace')
  assert.ok(await page.evaluate(() => window.wordhoard.flush()))
  await page.evaluate(() => localStorage.removeItem('ink:backup-notice'))
  await page.reload()
  await notice.waitFor()
  await keyboard(page)
  await page.evaluate(() => window.wordhoard.command('hide-keyboard'))
  await native(page, {kind:'keyboard', visible:'no'})
  await close()
  assert.equal(await focused(), 'main')
  await go('library')(page)
  await tap(page, '#mast .logo')
  await page.waitForTimeout(500)
  assert.equal(await notice.count(), 0)
})
once('a backup that fails leaves the writer in the text', iphone, {}, async page => {
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(9, 0, 0, 0)
  await page.clock.install({time:tomorrow})
  await page.reload()
  let fail, asked
  const held = new Promise(resolve => { fail = resolve }), started = new Promise(resolve => { asked = resolve })
  await page.route('**/api/backup', async route => {
    asked()
    await held
    await route.fulfill({status:500, json:{error:'The disk is full.'}})
  })
  await tap(page, '#backup-notice [data-action=backup]')
  await started
  await page.focus('#editor')
  const saved = page.waitForResponse(reply => reply.request().method() === 'PUT' && reply.url().includes('/entries/'))
  await page.keyboard.type('The harbour ')
  await saved
  await page.waitForTimeout(300)
  fail()
  await page.waitForFunction(() => document.querySelector('#toast').textContent.startsWith('Couldn’t save your backup'))
  await page.keyboard.type('was still.')
  assert.equal(await page.locator('#modal').evaluate(el => el.open), false)
  assert.equal(await page.evaluate(() => document.querySelector('#editor').value), 'The harbour was still.')
})
once('a finished backup leaves the goal being typed in Settings', iphone, {'last-backup':Date.now() - 8 * 864e5}, async page => {
  await go('settings')(page)
  const due = page.locator('#backup-due')
  await due.waitFor()
  let finish, asked
  const held = new Promise(resolve => { finish = resolve }), started = new Promise(resolve => { asked = resolve })
  await page.route('**/api/backup', async route => {
    asked()
    await held
    await route.continue()
  })
  await tap(page, '#backup-due [data-action=backup]')
  await started
  await page.fill('#goal', '1234')
  const file = page.waitForEvent('download')
  finish()
  await file
  await native(page, {kind:'shared', done:'yes'})
  await due.waitFor({state:'detached'})
  assert.equal(await page.inputValue('#goal'), '1234')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'goal')
})
const covered = (page, selector) => page.locator(selector).evaluate(el => {
  const box = el.getBoundingClientRect()
  return box.top < 0 || box.bottom > innerHeight || !el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
})
once('a small iPad on its side has room to write', {name:'1133', width:1133, height:744, insets:{top:24, bottom:20}}, {'last-book':novel.id}, async page => {
  await book(novel.id)(page)
  await page.focus('#editor')
  await page.setViewportSize({width:1133, height:330})
  await native(page, {kind:'keyboard', visible:'yes'})
  assert.ok(await page.locator('#mast').isHidden())
  // Above it stay only the status bar and the chapter's name.
  assert.ok(await page.locator('.project-top').evaluate(el => el.getBoundingClientRect().bottom) < 90)
})
once('an iPhone on its side shows the writing', sideways, {}, async page => {
  assert.ok(await top(page, '#editor') < 402 * .55, String(await top(page, '#editor')))
  await book(novel.id)(page)
  await page.evaluate(() => scrollTo(0, 900))
  assert.ok(await page.locator('.project-top').evaluate(el => el.getBoundingClientRect().bottom) < 0)
})
once('the search bar leaves most of the page', iphone, {'last-book':novel.id}, async page => {
  await views['find-typing'](page)
  assert.ok((await page.locator('#document-find').boundingBox()).height < 75)
  assert.equal(await covered(page, '.project-top'), false)
})
once('the search bar is clear of the project bar on an iPad', ipad, {'last-book':novel.id}, async page => {
  await views['find-typing'](page)
  const bar = await page.locator('#document-find').boundingBox()
  assert.ok(bar.y >= await page.locator('.project-top').evaluate(el => el.getBoundingClientRect().bottom) - 1)
})
for (const device of [all[3], {name:'834', width:834, height:1194, insets:{top:24, bottom:20}}, sideways]) once('the header fits in the largest text at ' + device.name, device, {}, async page => {
  const {left = 0, right = 0} = device.insets
  for (const button of await page.locator('#mast button').all()) {
    const box = await button.boundingBox()
    assert.ok(box.x >= left && box.x + box.width <= device.width - right, `${await button.innerText()} ${JSON.stringify(box)}`)
  }
}, 135)
for (const query of ['boats', 'zebra']) once('the word being looked for shows in the largest text with ' + query, all[0], {'last-book':novel.id}, async page => {
  await book(novel.id)(page)
  await page.evaluate(() => window.wordhoard.command('replace'))
  await page.fill('#find-query', query)
  await page.waitForTimeout(300)
  const box = selector => page.locator(selector).boundingBox(), bar = await box('#document-find')
  assert.ok((await box('#find-query')).width > 200)
  // Beside the count, all three buttons on one line.
  assert.equal((await box('#find-prev')).y, (await box('#find-toggle')).y)
  for (const part of ['#find-toggle', '#find-close', '#replace-all', '#replace-book']) {
    const {x, width} = await box(part)
    assert.ok(x >= bar.x && x + width <= bar.x + bar.width, part)
  }
}, 135)
once('the header comes back whole when the keyboard goes', iphone, {}, async page => {
  const {width, height} = page.viewportSize()
  await keyboard(page)
  await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 30) })
  await page.setViewportSize({width, height})
  await native(page, {kind:'keyboard', visible:'no'})
  await page.waitForTimeout(200)
  assert.equal(await top(page, '#mast'), 0)
  // The keyboard goes first and the page grows after it. This one is short
  // enough to slide back down then, by part of the header.
  await page.evaluate(height => {
    const main = document.querySelector('main'), extra = document.documentElement.scrollHeight - height - 40
    main.style.cssText = `min-height:0;overflow:hidden;height:${main.offsetHeight - extra}px`
  }, height)
  await keyboard(page)
  await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 1000) })
  await native(page, {kind:'keyboard', visible:'no'})
  await page.setViewportSize({width, height})
  await page.waitForTimeout(200)
  assert.equal(await top(page, '#mast'), 0)
})
// Lines break elsewhere when the device turns, so the one being written can end
// up far above the page or below it.
once('turning keeps the line being written in view', iphone, {'last-book':novel.id}, async page => {
  await unanchored(page)
  await book(novel.id)(page)
  await page.evaluate(() => {
    const ed = document.querySelector('#editor'), middle = Math.round(ed.value.length / 2)
    ed.focus({preventScroll:true})
    ed.setSelectionRange(middle, middle)
    scrollBy(0, ed.caretRect().top - 150)
  })
  const {width, height} = page.viewportSize(), sides = [[height, Math.round(width * .45)], [width, Math.round(height * .56)]]
  for (const [w, h] of [sides[1], ...sides]) {
    await page.setViewportSize({width:w, height:h})
    await page.waitForTimeout(700)
    const {top, bottom, bar, dock} = await page.evaluate(() => {
      const {top, bottom} = document.querySelector('#editor').caretRect()
      return {top, bottom, bar:document.querySelector('.project-top').getBoundingClientRect().bottom, dock:innerHeight - document.querySelector('#dock').offsetHeight}
    })
    assert.ok(top >= bar && bottom <= dock, `${w} by ${h}: ${top} to ${bottom}, between ${bar} and ${dock}`)
  }
})
// Every view again in the largest text the app passes on.
for (const [name, act] of Object.entries(views)) once('larger text ' + name, all[0], {'last-book':novel.id}, act, 135)
once('find leaves the page alone once the writer goes back to the text', iphone, {'last-book':novel.id}, async page => {
  await unanchored(page)
  await book(novel.id)(page)
  await menu('find')(page)
  await page.fill('#find-query', 'the')
  const {width, height} = page.viewportSize(), low = Math.round(height * .56)
  const resize = async to => { await page.setViewportSize({width, height:to}); await page.waitForTimeout(300) }
  // With the search field in use, the match moves clear of the keyboard.
  await resize(low)
  const near = () => page.evaluate(() => scrollY)
  // Dragging the text puts the keyboard away and must not lose the place.
  const start = await near()
  await page.evaluate(() => scrollBy(0, 1500))
  const away = await near()
  assert.ok(away > start + 1000)
  await resize(height)
  assert.ok(Math.abs(await near() - away) < 2, `${away} jumped to ${await near()}`)
  // The writer taps a line far from the match, and the keyboard opens.
  await page.evaluate(() => {
    const line = document.elementsFromPoint(innerWidth / 2, 300).find(el => el.matches('#editor .ln'))
    document.querySelector('#editor').focus({preventScroll:true})
    getSelection().collapse(line, 0)
  })
  const caret = () => page.evaluate(() => {
    const at = getSelection().focusNode, line = (at.nodeType === 1 ? at : at.parentElement).closest('.ln').getBoundingClientRect()
    return line.top > 0 && line.top < document.querySelector('#document-find').getBoundingClientRect().top
  })
  assert.ok(await caret())
  for (const to of [low, low - 40, low]) {
    await resize(to)
    assert.ok(await caret(), 'the line being written left the page at ' + to)
  }
  // Back in the search field, the match is brought into view again.
  await page.evaluate(() => document.querySelector('#find-query').focus({preventScroll:true}))
  await resize(low - 40)
  assert.ok(Math.abs(await near() - start) < 200, `${await near()} is not near ${start}`)
})
once('find on an iPhone on its side', sideways, {'last-book':novel.id}, async page => {
  await book(novel.id)(page)
  await menu('find')(page)
  await page.fill('#find-query', 'the')
  await raise(page)
  const bar = await page.locator('#document-find').boundingBox()
  assert.ok(bar.y >= 0 && bar.y + bar.height <= page.viewportSize().height)
})
once('a failed save is seen above the keyboard', iphone, {}, async page => {
  await page.route('**/api/entries/**', route => route.abort())
  await keyboard(page)
  assert.ok(await page.locator('#dock').isHidden())
  await page.keyboard.type(' More words.')
  await page.waitForSelector('#save.error', {timeout:15000})
  assert.ok(await page.locator('#save').isVisible())
  assert.ok(await page.locator('#save').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
})
once('the outline sits beside the page on an iPad on its side', ipad, {}, async page => {
  await book(novel.id)(page)
  await page.evaluate(() => scrollTo(0, 1200))
  await page.waitForTimeout(400)
  const line = await page.evaluateHandle(() => document.elementsFromPoint(innerWidth * .6, innerHeight * .4).find(el => el.matches('.ln')))
  const read = () => line.evaluate(el => el.getBoundingClientRect().top), before = await read()
  const near = async () => assert.ok(Math.abs(await read() - before) < 2, `${before} moved to ${await read()}`)
  await page.locator('.project-top [data-action=outline]').evaluate(el => el.click())
  assert.equal(await page.locator('.outline').evaluate(el => el.open && !el.matches(':modal')), true)
  assert.ok(await page.evaluate(() => document.querySelector('#editor').getBoundingClientRect().left >= document.querySelector('.outline').getBoundingClientRect().right))
  await near()
  await page.locator('.outline [data-action=outline]').evaluate(el => el.click())
  await near()
})
for (const [name, device] of [['words not saved last time', iphone], ['words not saved last time on an iPad', ipad]]) once(name, device, {'last-book':novel.id}, async page => {
  await book(novel.id)(page)
  // Reopened in the middle of a long manuscript.
  const show = () => page.evaluate(() => {
    document.querySelector('#unsaved')?.remove()
    document.querySelector('main').insertAdjacentHTML('afterbegin', '<p id="unsaved" role="status">Some words weren’t saved last time. <button type="button" class="text-btn" data-action="show-drafts">Show</button></p>')
  })
  await page.evaluate(() => scrollTo(0, 3000))
  await show()
  await page.waitForTimeout(300)
  for (const part of ['#unsaved', '#unsaved button', '.project-top']) assert.equal(await covered(page, part), false, part)
  await page.evaluate(() => scrollTo(0, 0))
  assert.deepEqual(await page.evaluate(small), [])
})
// A finger can cross from one chapter into the next. iOS draws the color, so
// the page adds none of the boxes that the Mac needs.
for (const [name, device] of [['a selection over two chapters', iphone], ['a selection over two chapters on an iPad', ipad]]) once(name, device, {'last-book':novel.id}, async page => {
  await page.context().addInitScript(() => {
    const supports = CSS.supports.bind(CSS)
    CSS.supports = (...query) => query[1] === '-apple-system-body' || supports(...query)
  })
  await page.reload()
  await book(novel.id)(page)
  const found = await page.evaluate(async () => {
    const {promise, resolve} = Promise.withResolvers()
    // Not the one being written in. A selection that starts there can't leave it.
    const [first, next] = document.querySelectorAll('section:not(.writing):has(.chapter-copy)'), lines = [...first.querySelector('.chapter-copy').children].slice(-3)
    lines[0].scrollIntoView()
    const before = lines.map(line => line.getBoundingClientRect().height)
    getSelection().setBaseAndExtent(lines[0], 0, next.querySelector('.chapter-copy').children[2], 1)
    requestAnimationFrame(() => requestAnimationFrame(resolve))
    await promise
    addEventListener('copy', ev => { window.copied = ev.clipboardData.getData('text/plain') })
    return {
      marks:document.querySelectorAll('[data-sel],[style*="--cut"]').length,
      same:lines.every((line, i) => line.getBoundingClientRect().height === before[i]),
      wanted:[lines[0].textContent, lines[2].textContent, ...[0, 2].map(i => next.querySelector('.chapter-copy').children[i].textContent)],
      title:next.querySelector('h2').textContent,
    }
  })
  await page.keyboard.press('ControlOrMeta+C')
  const copied = await page.evaluate(() => window.copied)
  assert.equal(found.marks, 0)
  assert.ok(found.same)
  for (const line of found.wanted) assert.ok(line && copied.includes(line), `${line} is not in ${copied}`)
  assert.ok(!copied.includes(found.title))
})
