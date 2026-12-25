// After npm run build, run node tests/random-browser.mjs with local Playwright.
// Writes at random moments of moving, saving, failing and closing. Every typed
// word is different and has to be stored and shown in one piece at the end.
// ENGINE=chromium takes the other browser. SEED and ROUNDS repeat a run.
import assert from 'node:assert/strict'
import test from 'node:test'
import {day, project, start} from './browser.mjs'

const first = Number(process.env.SEED ?? 1), rounds = Number(process.env.ROUNDS ?? 25)
const letters = 'bcdfghjklmnprstvwxz'
const sleep = ms => new Promise(done => setTimeout(done, ms))
function random(seed) {
  return () => {
    seed = seed + 0x6D2B79F5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}
// What the page puts in front of the next key.
const look = page => page.evaluate(() => {
  const el = document.activeElement, writing = document.querySelector('#editor')
  return {focus:!el || el === document.body ? 'nothing' : el.id || el.tagName, dialog:!!document.querySelector('#modal').open, writing:!!writing,
    field:el?.matches('input') || !!el?.closest('.outline'), text:writing?.value ?? '', refused:window.refused}
})

async function round(seed) {
  const words = [], log = [], next = random(seed)
  let quit, failed = false
  const book = (title, n) => project(title, Array.from({length:n}, (_, i) => ['', title + ' starts ' + i + '.\n\nIt goes on.']), title === 'Beta' && seed % 3 === 0 ? 'story' : 'book')
  const b = await start({projects:[book('Alpha', 3), book('Beta', 2)].map(p => ({...p, chapters:p.chapters.map((c, i) => ({...c, id:p.title + i}))})),
    entries:[day(0, ''), day(1, 'Yesterday.'), day(4, 'Before.')]})
  const {page, server, key} = b
  page.on('dialog', dialog => dialog.accept().catch(() => {}))
  // Two saves of one revision must never both be taken.
  server.fail = request => {
    if (server.down) return failed = true, {status:500, json:{error:'The disk is full.'}}
    const body = request.postDataJSON(), old = body.chapters && server.projects.find(p => p.id === body.id)
    if (old && old.revision !== body.revision) log.push('stale save of ' + body.title)
    return false
  }
  // After a failed change the chapter takes no text until the next try is over.
  const watch = () => page.evaluate(() => {
    window.refused = 0
    addEventListener('pointerdown', event => { window.pressed = event.target }, true)
    addEventListener('keydown', () => { if (document.querySelector('#editor')?.getAttribute('aria-readonly') === 'true') window.refused++ })
  })
  await watch()
  // The start of a line is never inside a word.
  async function click(selector) {
    const pick = next(), at = await page.evaluate(([selector, pick]) => {
      const list = [...document.querySelectorAll(selector)].filter(el => el.checkVisibility() && !el.disabled), el = list[Math.floor(pick * list.length)]
      if (!el) return
      if (el.getBoundingClientRect().top < 60 || el.getBoundingClientRect().bottom > innerHeight - 70) el.scrollIntoView({block:'center'})
      const box = el.getBoundingClientRect(), x = box.left + (el.matches('#editor,.chapter-copy') ? 2 : Math.min(box.width / 2, 200)), y = box.top + Math.min(box.height / 2, 40)
      return el.contains(document.elementFromPoint(x, y)) && {x, y}
    }, [selector, pick])
    if (!at) return
    await page.mouse.click(at.x, at.y)
    // The page may have scrolled in between, so the click met something else.
    if (await page.evaluate(selector => !window.pressed?.closest(selector) && !document.querySelector('#modal').open, selector)) await page.focus('#editor', {timeout:500}).catch(() => {})
  }
  async function write(count) {
    const delay = next() < .4 ? 0 : Math.floor(next() * 35)
    if (!(await look(page)).writing) await click('#mast [data-go=today],#mast [data-go=write]')
    for (; count > 0; count--) {
      let n = words.length, word = ''
      do { word = letters[n % letters.length] + word; n = Math.floor(n / letters.length) } while (n)
      word = 'q' + word.padStart(3, 'q')
      const before = await look(page)
      await b.type(word + ' ', delay)
      const after = await look(page)
      // A dialog, a field, the outline or another page takes its own keys.
      words.push({word, step:log.length, counts:before.writing && after.writing && !(failed && before.refused !== after.refused) && ![before, after].some(at => at.dialog || at.field)})
    }
  }
  const actions = {
    type:[9, () => write(1 + Math.floor(next() * 4))],
    nextChapter:[2, () => key('ControlOrMeta+Shift+]')], previousChapter:[2, () => key('ControlOrMeta+Shift+[')],
    newChapter:[2, () => key('ControlOrMeta+Enter')], newChapterButton:[1.5, () => click('[data-action=append-chapter]')],
    clickChapter:[2, () => click('.chapter-copy')], clickTitle:[1, () => click('.book h2 button[data-action=open]')],
    back:[1.5, () => page.evaluate(() => history.back())], forward:[1, () => page.evaluate(() => history.forward())],
    page:[2, () => click('#mast [data-go]')], day:[.5, () => click('.days button')],
    open:[2, async () => { await click('nav [data-go=library]'); await sleep(next() * 250); await click('.book-row [data-action=open]') }],
    dialog:[1, () => click('[data-action=chapters],[data-action=project-menu],[data-action=more]')], save:[1, () => click('#save')],
    escape:[2, () => key('Escape')], retry:[1, () => click('#modal[open] .recovery .primary')],
    jump:[1, async () => { await key('ControlOrMeta+p'); await b.type(next() < .5 ? 'alpha' : 'beta'); await key(next() < .6 ? 'Enter' : 'Escape') }],
    find:[1, async () => { await key('ControlOrMeta+f'); await b.type('goes'); await key('Escape') }],
    undo:[1, async () => {
      const before = (await look(page)).text
      for (const name of ['ControlOrMeta+z', 'ControlOrMeta+z', 'ControlOrMeta+Shift+z', 'ControlOrMeta+Shift+z']) await key(name)
      const after = (await look(page)).text
      // The last words may have waited for a chapter and gone in only then.
      for (const one of words) if ((before.includes(one.word) || one.step === log.length - 1) && !after.includes(one.word)) one.counts = false
    }],
    slow:[1.5, () => { server.delay = Math.floor(next() * 400) }], down:[1.5, () => { server.down = !server.down }],
    reload:[.7, async () => { server.down = false; await page.reload(); await page.waitForSelector('#mast:not([hidden])'); await watch() }],
    quit:[.7, async () => { if (await page.evaluate(() => Promise.race([window.wordhoard.flush(), new Promise(done => setTimeout(done, 1500))]))) quit = await page.evaluate(() => JSON.stringify(localStorage)) }],
    focusMode:[.5, () => key('ControlOrMeta+Shift+Enter')], wait:[1.5, () => sleep(next() * 500)],
  }
  const total = Object.values(actions).reduce((n, [weight]) => n + weight, 0)
  server.delay = seed % 5 * 60
  await page.click('nav [data-go=library]')
  await page.click('.book-row [data-action=open]')
  await page.waitForSelector('.book #editor')
  await write(2)
  for (let i = 0; i < 18 && quit === undefined; i++) {
    let at = next() * total
    const [name, [, run]] = Object.entries(actions).find(([, [weight]]) => (at -= weight) < 0)
    log.push(name)
    await run()
    if (quit === undefined && next() < .5) await write(1 + Math.floor(next() * 2))
  }
  Object.assign(server, {down:false, delay:0})
  // Try again until everything is stored, as the writer would.
  for (let i = 0; i < 60 && quit === undefined; i++) {
    const saved = await page.evaluate(() => {
      const retry = document.querySelector('#modal[open] .recovery .primary')
      if (retry) return void (retry.disabled || retry.click())
      return Promise.race([window.wordhoard.flush(), new Promise(done => setTimeout(done, 800))])
    })
    if (saved) break
    if (i % 5 === 4) await key('Escape')
    await sleep(150)
  }
  const shown = quit === undefined && await page.evaluate(() => { const ed = document.querySelector('#editor'); return ed && {id:ed.dataset.chapter, text:ed.value} })
  const drafts = quit ?? await page.evaluate(() => JSON.stringify(localStorage))
  const activity = server.projects.flatMap(p => p.activity ?? []), chapters = server.projects.flatMap(p => p.chapters)
  const stored = [...server.entries, ...activity, ...chapters].map(doc => doc.text).join('\n')
  const about = 'SEED=' + seed + ' ROUNDS=1: ' + log.join(', ')
  assert.deepEqual(words.filter(({word, counts}) => counts && !stored.includes(word) && !drafts.includes(word)).map(({word, step}) => word + ' after ' + log[step - 1]), [], about)
  assert.deepEqual(log.filter(line => line.startsWith('stale')), [], about)
  if (shown?.id) assert.equal(chapters.find(c => c.id === shown.id)?.text, shown.text, about)
  // A reload stops what is loading, and WebKit reports that.
  assert.deepEqual(server.errors.filter(error => !/access control|module script failed/.test(error)), [], about)
  await b.close()
  return words.filter(one => one.counts).length
}

for (let seed = first; seed < first + rounds; seed++) test('no typed word is lost, seed ' + seed, async t => {
  t.diagnostic(await round(seed) + ' words')
})
