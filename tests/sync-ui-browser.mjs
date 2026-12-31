// Every state of sync as the writer sees it, in headless Chrome, with a
// pretend store and a pretend app. After npm run build, with local Playwright:
//   SHOTS=/some/folder node tests/sync-ui-browser.mjs
// Nothing may run off the side, and on iPhone and iPad everything tappable is
// at least 44 points. ONLY=full,pair and ON=iphone narrow a run.
import assert from 'node:assert/strict'
import {mkdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import test, {after} from 'node:test'
import {fileURLToPath} from 'node:url'
import {hash} from '../src/hash.ts'
import {Desk} from './live-checks.ts'

const {chromium} = createRequire(import.meta.url)('playwright')
const shots = process.env.SHOTS, only = process.env.ONLY?.split(','), on = process.env.ON?.split(',')
if (shots) mkdirSync(shots, {recursive:true})
const browser = await chromium.launch({args:['--mute-audio']})
after(() => browser.close())

const today = '2027-01-08', chapterId = n => `4a7b315f-70de-4b87-912d-${String(n).padStart(12, '0')}`, note = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const lines = ['The tide had gone out further than anyone remembered.', 'Mara counted the boats twice and got a different number each time.',
  '“You said Tuesday,” said Ivo.', '“I said a Tuesday.” She laughed and looked away from the water.',
  'By evening the harbour smelled of tar and cold iron, and the lamps were lit one by one along the wall, slowly, as if somebody were thinking about it.']
const first = 'The night train to Plovdiv was late, and nobody on the platform seemed surprised.', second = 'The night train to Plovdiv never came, and nobody on the platform seemed surprised.'
const pair = {id:note(1), a:hash(first), b:hash(second), second:{origins:[[0, second.length, 'typed', today]]}}
const long = 'Everything about the harbour was wrong that morning. '.repeat(14).trim()
const iso = Date.UTC(2027, 0, 8, 9)
const good = {enabled:true, state:'idle', waiting:0, ready:0, held:{}, lastSent:iso - 60e3, lastReceived:iso - 60e3}
const counts = (days, books) => ({days, books})

// What is on screen, and how to get there.
const press = selector => page => page.locator(selector).first().click()
const states = {
  // Never on a Mac.
  offer:{at:'opening', touch:true, signedIn:true, status:{enabled:false, state:'off'}, then:[page => page.getByText('Write on all your devices').waitFor()]},
  off:{status:{enabled:false, state:'off'}},
  'turn-on':{status:{enabled:false, state:'off'}, then:[press('#sync-on')]},
  'turning-on':{status:{enabled:false, state:'off'}, app:() => new Promise(() => {}), then:[press('#sync-on'), press('[data-action=sync-enable]')]},
  'turn-on-failed':{status:{enabled:false, state:'off'}, app:() => ({failed:'offline'}), then:[press('#sync-on'), press('[data-action=sync-enable]')]},
  first:{status:{enabled:false, state:'off'}, app:() => ({...good, state:'ask', question:{kind:'first', cloud:counts(212, 2), here:counts(219, 2), together:counts(221, 2)}}),
    then:[press('#sync-on'), press('[data-action=sync-enable]')]},
  'first-later':{status:{...good, state:'ask', question:{kind:'first', cloud:counts(212, 2), here:counts(219, 2), together:counts(221, 2)}}},
  idle:{status:good},
  alone:{status:{...good, alone:true}},
  syncing:{status:{...good, state:'syncing', waiting:212}},
  waiting:{status:{...good, waiting:3}},
  offline:{status:{...good, state:'offline', waiting:14}},
  'signed-out':{status:{...good, state:'signedOut', waiting:3}},
  full:{status:{...good, state:'full', waiting:14}},
  account:{status:{...good, state:'otherAccount'}},
  place:{status:{...good, state:'otherPlace'}},
  'use-place':{status:{...good, state:'otherPlace'}, then:[press('[data-action=sync-place]')]},
  'use-account':{status:{...good, state:'otherAccount'}, then:[press('[data-action=sync-account]')]},
  library:{status:{...good, state:'otherLibrary'}},
  zone:{status:{...good, state:'zoneLost'}},
  // Somebody else has signed in since.
  'zone-account':{status:{...good, state:'zoneLost'}, app:() => ({...good, state:'otherAccount'}),
    then:[press('[data-action=sync-choose]'), page => page.getByText('Put your journal in this account?').waitFor()]},
  update:{status:{...good, state:'update'}},
  unsupported:{status:{...good, state:'unsupported'}},
  deleted:{status:{...good, state:'ask', question:{kind:'deleted', name:'chapter.' + chapterId(2), title:'', words:1912, from:'ipad'}}},
  shortened:{status:{...good, state:'ask', question:{kind:'shortened', name:'day.2027-01-06', title:'', words:1204, from:'mac'}}},
  clock:{status:{...good, state:'ask', question:{kind:'clock', name:'day.2027-12-24', date:'2027-12-24', from:'ipad'}}},
  stopped:{status:{...good, state:'refused', held:{refused:1, size:1, damaged:1, linked:2}, stopped:[{name:'chapter.' + chapterId(1), why:'refused'},
    {name:'day.2027-01-06', why:'size'}, {name:'chapter.' + chapterId(2), why:'damaged'}]}},
  // iCloud lost its copy, and this device kept what had arrived.
  kept:{status:{...good, state:'refused', held:{refused:2}, stopped:[{name:'chapter.' + chapterId(1), why:'refused', kept:true}, {name:'day.2027-01-06', why:'refused'}]}, copies:'waiting'},
  versions:{status:{...good, state:'refused', held:{refused:1}, stopped:[{name:'chapter.' + chapterId(1), why:'refused'}]}, then:[press('[data-action=sync-versions]')]},
  rejected:{status:{...good, rejected:['chapter.' + chapterId(1), 'chapter.' + chapterId(2), 'day.2027-01-06', 'day.2027-01-05', 'day.2027-01-04', 'book.64f81d73-dff9-4442-8ab3-60913d25cb5d']}},
  group:{status:{...good, held:{group:46, linked:3}, until:iso + 864e5}},
  file:{status:{...good, held:{linked:3}, file:true, until:iso + 864e5}},
  tomorrow:{status:{...good, held:{later:2, linked:4}, ahead:{date:'2027-01-09', from:'ipad'}}},
  unsent:{status:{...good, unsent:true}},
  later:{status:{...good, held:{later:1}, later:'2027-12-24'}},
  'turn-off':{status:{...good, waiting:3}, then:[press('#sync-on')]},
  'turn-off-old':{status:{...good, state:'signedOut', waiting:21, lastSent:iso - 9 * 864e5}, then:[press('#sync-on')]},
  notes:{status:good, notes:true, then:[press('[data-action=sync-notes]')]},
  copies:{status:good, copies:true, then:[press('[data-action=sync-copies]')]},
  copy:{status:good, copies:true, then:[press('[data-action=sync-copies]'), press('[data-action=sync-copy]')]},
  'page-pair':{at:'today', status:good, pair:true},
  pair:{at:'today', status:good, pair:true, then:[press('[data-action=sync-pair]')]},
  'page-ask':{at:'today', status:{...good, state:'ask', question:{kind:'deleted', name:'chapter.' + chapterId(2), title:'', words:1912, from:'ipad'}}},
  'page-question':{at:'today', status:{...good, state:'ask', question:{kind:'deleted', name:'chapter.' + chapterId(2), title:'', words:1912, from:'ipad'}}, then:[press('[data-action=sync-ask]')]},
  'page-first':{at:'today', status:{...good, state:'ask', question:{kind:'first', cloud:counts(212, 2), here:counts(219, 2), together:counts(221, 2)}}},
  'page-place':{at:'today', status:{...good, state:'otherPlace'}},
  'page-account':{at:'today', status:{...good, state:'otherAccount'}},
  'page-ahead':{at:'today', status:{...good, ahead:{date:'2027-01-09', from:'iphone'}}},
  'page-waiting':{at:'today', status:{...good, state:'signedOut', waiting:14, lastSent:iso - 2 * 864e5, lastReceived:iso - 2 * 864e5}, seed:{'sync-waiting':iso - 2 * 864e5}},
  'chapter-pair':{at:'chapter', status:good, pair:true},
}
const devices = [
  {name:'iphone', kind:'iphone', theme:'day', width:390, height:844, insets:{top:47, bottom:34}},
  {name:'iphone-large', kind:'iphone', theme:'night', width:375, height:812, insets:{top:50, bottom:34}, scale:135},
  {name:'ipad', kind:'ipad', theme:'cream', width:744, height:1133, insets:{top:24, bottom:20}},
  {name:'ipad-night', kind:'ipad', theme:'night', width:1194, height:834, insets:{top:24, bottom:20}, only:['off', 'first', 'stopped', 'pair', 'page-pair']},
  {name:'mac', kind:'mac', theme:'day', width:1100, height:800},
  {name:'mac-night', kind:'mac', theme:'night', width:1100, height:800, only:['idle', 'first', 'account', 'stopped', 'pair', 'notes', 'copy', 'page-pair', 'page-ahead']},
]

function deskFor(kind, state) {
  const desk = new Desk(kind)
  for (const day of ['2027-01-04', '2027-01-05', '2027-01-06']) desk.write(day, lines.join('\n'))
  desk.writeBook(lines.join('\n'), [...lines].reverse().join('\n'), lines.slice(1).join('\n'))
  const book = desk.books.values().next().value
  book.title = 'The Harbourmaster’s Unreasonably Long Winter Ledger'
  desk.write(today, [lines[0], first, second, ...lines.slice(1)].join('\n'))
  if (state.pair) {
    desk.pairs['day.' + today] = [pair]
    desk.notes = [{at:iso - 36e5, note:{id:note(11), of:'day.' + today, kind:'pair', pair:pair.id}}]
    if (state.at === 'chapter') {
      desk.pairs = {['chapter.' + chapterId(2)]:[pair]}
      book.chapters[1].text = [first, second, ...lines].join('\n')
      book.chapters[1].origins = [[0, book.chapters[1].text.length, 'imported']]
      delete book.chapters[1].ids
    }
  }
  if (state.notes) {
    desk.pairs['day.' + today] = [pair]
    desk.notes = [{id:note(11), of:'day.' + today, kind:'pair', pair:pair.id},
      {id:note(12), of:'day.2027-01-06', kind:'title', cloud:'A long walk', here:'Harbour, second visit'},
      {id:note(13), of:'chapter.' + chapterId(2), kind:'returned'},
      {id:note(14), of:'chapter.' + chapterId(3), kind:'beside', cloud:long, here:long.slice(0, 300)}].map((note, i) => ({at:iso - i * 9e7, note}))
  }
  if (state.copies) desk.copies = [
    {id:note(21), name:'chapter.' + chapterId(2), title:'', at:iso - 36e5, reason:'merge', body:{id:chapterId(2), book:book.id, title:'', text:lines.slice(1).join('\n'), origins:[]}},
    {id:note(23), name:'chapter.' + chapterId(7), title:'', at:iso - 72e5, reason:'merge', body:{id:chapterId(7), book:book.id, title:'', text:lines.slice(2).join('\n'), origins:[]}},
    {id:note(22), name:'day.2027-01-05', title:'', at:iso - 9e7, reason:state.copies === 'waiting' ? 'waiting' : 'merge', body:{date:'2027-01-05', goal:750, text:long, origins:[]}}]
  desk.versions['chapter.' + chapterId(1)] = {name:'chapter.' + chapterId(1), here:{id:chapterId(1), book:book.id, title:'', text:lines.join('\n')}, cloud:{id:chapterId(1), book:book.id, title:'', text:[...lines].reverse().join('\n')}}
  desk.status = state.status
  if (state.app) desk.app = state.app
  if (state.signedIn) desk.signedIn = true
  return desk
}
async function open(desk, {kind, theme, width, height, insets, scale = 100}, state) {
  const touch = kind !== 'mac'
  const context = await browser.newContext({viewport:{width, height}, timezoneId:'UTC', reducedMotion:'reduce', deviceScaleFactor:touch ? 2 : 1, ...(touch && {isMobile:true, hasTouch:true})})
  const page = await context.newPage()
  if (insets) {
    const cdp = await context.newCDPSession(page), {top, bottom} = insets
    await cdp.send('Emulation.setSafeAreaInsetsOverride', {insets:{top, bottom, left:0, right:0, topMax:top, bottomMax:bottom, leftMax:0, rightMax:0}})
  }
  await page.clock.install({time:desk.time})
  await page.exposeFunction('askApp', message => desk.tell(message))
  await page.addInitScript(({kind, touch, seed, scale}) => {
    window.wordhoardHost = {platform:touch ? 'ios' : 'mac', idiom:kind === 'iphone' ? 'phone' : touch ? 'pad' : 'desktop', can:{sync:true, dictation:false, print:false, sounds:false, settings:touch}}
    const postMessage = async message => message.action === 'sync' ? window.askApp(message) : message.action === 'drafts' ? [] : message.action === 'draft' ? {saved:true} :
      {reminder:false, minutes:1140, nudge:false, denied:false, lock:false, delay:5, dictation:false}
    Object.defineProperty(window, 'webkit', {value:{messageHandlers:{wordhoard:{postMessage}}}, configurable:true})
    for (const [name, value] of Object.entries(seed)) localStorage.setItem('ink:' + name, JSON.stringify(value))
    addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = scale + '%'
      document.querySelector('meta[name=viewport]').content = 'width=device-width,initial-scale=1,viewport-fit=cover' })
  }, {kind, touch, scale, seed:{theme, ...state.seed}})
  await page.route('**/*', async route => {
    const request = route.request(), {pathname} = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.fulfill({path:fileURLToPath(new URL('../public' + (pathname === '/' ? '/index.html' : pathname), import.meta.url))})
    if (pathname === '/api/health') return route.fulfill({json:{app:'wordhoard', journalId:note(99)}})
    const {status, body} = await desk.ask({method:request.method(), path:pathname, body:request.postDataJSON()})
    return route.fulfill({status, json:body})
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.stack))
  await page.goto('http://127.0.0.1:7591/')
  await page.waitForSelector('#editor')
  await page.evaluate(() => document.fonts.ready)
  return {page, errors}
}
const problems = touch => {
  // Any color as the browser paints it.
  const context = Object.assign(document.createElement('canvas'), {width:1, height:1}).getContext('2d', {willReadFrequently:true})
  const light = color => {
    context.fillStyle = color
    context.fillRect(0, 0, 1, 1)
    const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
    return .2126 * r + .7152 * g + .0722 * b
  }
  const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth, found = wide > 0 ? [`${wide} px too wide`] : []
  const dialog = document.querySelector('#modal[open]'), areas = dialog ? [dialog] : document.querySelectorAll('#sync,#sync-line')
  for (const mark of document.querySelectorAll('.sync-text mark')) {
    const {color, backgroundColor} = getComputedStyle(mark), [a, b] = [light(color), light(backgroundColor)].sort((a, b) => b - a), contrast = (a + .05) / (b + .05)
    if (contrast < 4.5) found.push(`marked words have a contrast of ${contrast.toFixed(1)}`)
  }
  // A question whose answers are out of sight looks like a message.
  for (const answer of document.querySelectorAll('.modal-body:has(.sync-table) [data-action=sync-answer]')) {
    const {bottom} = answer.getBoundingClientRect(), end = dialog.getBoundingClientRect().bottom
    if (bottom > end) found.push(`${answer.textContent.trim()} is ${Math.round(bottom - end)} px below the window`)
  }
  for (const area of areas) {
    if (area.scrollWidth > area.clientWidth + 1) found.push(`${area.id} is too wide inside`)
    for (const el of area.querySelectorAll('button,summary,label.pref')) {
      const {width, height} = el.getBoundingClientRect()
      if (touch && height && (height < 43.5 || width < 43.5)) found.push(`${el.textContent.trim() || el.ariaLabel} is ${Math.round(width)} × ${Math.round(height)}`)
      if (!(el.textContent.trim() || el.ariaLabel)) found.push('a button without a name')
    }
  }
  return found
}
for (const device of devices) if (!on || on.includes(device.name)) for (const [name, state] of Object.entries(states))
  if ((!only || only.includes(name)) && (!device.only || device.only.includes(name)) && !(state.touch && device.kind === 'mac')) test(`${device.name}: ${name}`, async () => {
    const desk = deskFor(device.kind, state), {page, errors} = await open(desk, device, state)
    try {
      if (!state.at) await page.locator('[data-go=settings]:visible, [data-action=settings]:visible').first().click()
      else if (state.at !== 'opening') await page.evaluate(({at, id}) => {
        const button = document.createElement('button')
        Object.assign(button.dataset, at === 'today' ? {go:'today'} : {action:'open', id:'64f81d73-dff9-4442-8ab3-60913d25cb5d', chapter:id})
        document.body.append(button)
        button.click()
        button.remove()
      }, {at:state.at, id:chapterId(1)})
      await page.clock.runFor(1500)
      if (!state.at) await page.locator('#sync').evaluate(el => scrollTo(0, scrollY + el.getBoundingClientRect().top - 90))
      for (const step of state.then ?? []) { await step(page); await page.clock.runFor(600) }
      if (state.at && !state.then) {
        // Wherever the page opens, the line can be read and hides no title.
        await page.waitForSelector('#sync-line')
        const [top, bottom, bar] = await page.evaluate(() => {
          const line = document.querySelector('#sync-line').getBoundingClientRect(), bar = document.querySelector('.project-top')?.getBoundingClientRect()
          return [line.top, line.bottom, bar?.top <= line.top ? bar.bottom : 0]
        })
        const moved = await page.evaluate(() => {
          const editor = document.querySelector('#editor'), line = document.querySelector('#sync-line'), at = editor.getBoundingClientRect().top
          window.dispatchEvent(new Event('wheel'))
          const passed = line.classList.contains('passed'), moved = editor.getBoundingClientRect().top - at
          line.classList.remove('passed')
          return passed ? moved : 'stays'
        })
        assert.equal(moved, 0, 'the text moved')
        assert.ok(top >= Math.max(device.insets?.top ?? 0, bar - 1) && bottom < device.height / 2, `the line is at ${top} to ${bottom}, the bar ends at ${bar}`)
      }
      if (shots) await page.screenshot({path:`${shots}/${device.name}-${name}.png`})
      assert.deepEqual(await page.evaluate(problems, device.kind !== 'mac'), [])
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })
