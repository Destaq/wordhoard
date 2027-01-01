// Reading mode, links, lists and sync together, in the built app. After npm run
// build, with local Playwright on NODE_PATH: node tests/reading-browser.mjs
// The random part types, reads, follows links, changes chapters, undoes and
// takes in writing from elsewhere. After every step the page and the store have
// to hold the same words as a model. SEED, ROUNDS and STEPS repeat a run.
// ENGINE=chromium takes the other browser.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import test, {after} from 'node:test'
import {fileURLToPath} from 'node:url'
import {Desk} from './live-checks.ts'

const engine = process.env.ENGINE ?? 'webkit', first = Number(process.env.SEED ?? 1), rounds = Number(process.env.ROUNDS ?? 4), steps = Number(process.env.STEPS ?? 90)
const browser = await createRequire(import.meta.url)('playwright')[engine].launch({executablePath:process.env.BROWSER, ...(engine === 'chromium' && {args:['--mute-audio']})})
after(() => browser.close())
const today = '2027-01-08', past = '2027-01-05', journalId = crypto.randomUUID(), other = '00000000-0000-4000-8000-000000000400'
const long = n => `The ferry left before dawn on trip ${n}, and nobody on the quay waved to her as she went out past the lock. `.repeat(2).trim()
const filler = (from, n = 12) => Array.from({length:n}, (_, i) => long(from + i)).join('\n\n')
const light = `[The Light](wordhoard:manuscript/${other})`
const chapters = [
  `# Morning\n\nSee @January 5, 2027 for it.\n\n- rope ${long(1)}\n- oil\n  - lamp ${long(2)}\n\n${filler(10)}\n\nAsk ${light} about it.`,
  `Mara said *nothing* of it.\n\n1. one ${long(3)}\n2. two\n\n> quoted **words** here\n\nSee [a chart](https://example.org/chart) now.\n\n${filler(30)}`,
  `- [ ] row ${long(4)}\n- [x] bail\n\nBack to @January 8, 2027 again.\n\nAn ending.`]

function random(seed) {
  return () => {
    seed = seed + 0x6D2B79F5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}
function deskOf() {
  const desk = new Desk()
  desk.time = Date.UTC(2027, 0, 8, 9)
  desk.write(past, `An older day with ${light}.`)
  desk.write(today, `Rain. Look at ${light}.\n\n* star ${long(5)}\n\n${filler(50, 8)}\n\nAlso @January 5, 2027.`)
  desk.writeBook(...chapters)
  const [rain] = desk.books.values()
  desk.books.set(other, {...structuredClone(rain), id:other, title:'The Light', chapters:[{id:'00000000-0000-4000-8000-000000000401', title:'', text:'The lamp turned.\n\nSee @January 5, 2027 as well.\n\n' + filler(70, 6)}]})
  return desk
}
async function open(desk, {size = {width:1100, height:800}, ...options} = {}) {
  const context = await browser.newContext({viewport:size, timezoneId:'UTC', locale:'en-US', reducedMotion:'reduce', ...options}), page = await context.newPage(), errors = []
  page.setDefaultTimeout(6000)
  page.on('pageerror', error => errors.push(error.stack))
  // The clock goes on by itself and can be put forward.
  await page.addInitScript(time => {
    const Real = Date, start = Real.now()
    window.ahead = Number(sessionStorage.ahead ?? 0)
    const now = () => time + Real.now() - start + window.ahead
    window.Date = class extends Real {
      constructor(...args) { super(...args.length ? args : [now()]) }
      static now() { return now() }
    }
    window.opened = []
    HTMLAnchorElement.prototype.click = function () { window.opened.push(this.href) }
    window.wordhoardHost = {platform:'mac', idiom:'desktop', can:{sync:true, dictation:false, print:false, sounds:false, settings:false}}
    const messageHandlers = {wordhoard:{postMessage:async message => message.action === 'drafts' ? [] : message.action === 'draft' ? {saved:true} : {}}}
    if (!window.webkit?.messageHandlers) Object.defineProperty(window, 'webkit', {value:{messageHandlers}, configurable:true})
  }, desk.time)
  await page.route('**/*', async route => {
    const request = route.request(), {pathname} = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.fulfill({path:fileURLToPath(new URL('../public' + (pathname === '/' ? '/index.html' : pathname), import.meta.url))})
    if (pathname === '/api/health') return route.fulfill({json:{app:'wordhoard', journalId}})
    if (request.method() === 'PUT' && desk.slow) await new Promise(done => setTimeout(done, desk.slow))
    if (request.method() === 'PUT' && desk.down) return route.fulfill({status:500, json:{error:'The disk is full.'}})
    const {status, body} = await desk.ask({method:request.method(), path:pathname, body:request.postDataJSON()})
    return route.fulfill({status, json:body})
  })
  await page.goto('http://127.0.0.1:7591/')
  await page.waitForSelector('#mast:not([hidden])')
  const wait = async ms => { desk.time += ms; await page.evaluate(ms => { window.ahead += ms }, ms) }
  const mod = await page.evaluate(() => navigator.platform.startsWith('Mac')) ? 'Meta' : 'Control'
  return {page, errors, wait, mod, key:name => page.keyboard.press(name.replace('Mod', mod)), close:() => context.close(),
    look:() => page.evaluate(() => {
      const ed = document.querySelector('#editor')
      return {id:ed?.dataset.chapter ?? ed?.dataset.date, text:ed?.value, at:ed?.selectionStart, end:ed?.selectionEnd, reading:document.body.classList.contains('reading'), locked:ed?.readOnly,
        undo:ed?.history().past.length, redo:ed?.history().future.length, back:!!document.querySelector('.go-back'), dialog:document.querySelector('#modal').open, y:Math.round(scrollY), opened:window.opened.length,
        copies:[...document.querySelectorAll('.book>section:not(.writing) .chapter-copy')].map(el => el.textContent)}
    }),
    // Out of the way of every timer that goes by the clock.
    settle:() => page.evaluate(() => Promise.race([window.wordhoard.flush(), new Promise(done => setTimeout(done, 3000, 'late'))])),
    async go(chapter) {
      const [id, {chapters}] = chapter === undefined ? [undefined, {}] : [...desk.books][0]
      await page.evaluate(data => {
        const button = document.createElement('button')
        Object.assign(button.dataset, data)
        document.body.append(button)
        button.click()
        button.remove()
      }, id ? {action:'open', id, chapter:chapters[chapter].id} : {go:'today'})
      await page.waitForFunction(id => { const ed = document.querySelector('#editor'); return (ed?.dataset.chapter ?? ed?.dataset.date) === id }, id ? chapters[chapter].id : today)
      await page.waitForTimeout(60)
    },
  }
}
const stored = desk => new Map([...[...desk.days].map(([day, e]) => [day, e.text]), ...[...desk.books.values()].flatMap(p => p.chapters.map(c => [c.id, c.text]))])

async function round(seed, t) {
  const next = random(seed), pick = list => list[Math.floor(next() * list.length)], desk = deskOf(), b = await open(desk), {page, key} = b
  const model = stored(desk), undo = new Map(), log = []
  const stack = id => { if (!undo.has(id)) undo.set(id, {past:[], future:[]}); return undo.get(id) }
  let n = 0, counted = 0
  const word = () => { let i = n++, s = ''; do { s = 'bcdfghjklmnprstvwxz'[i % 19] + s; i = Math.floor(i / 19) } while (i); return 'q' + s.padStart(3, 'q') }
  const change = (id, text) => { const s = stack(id); s.past.push(model.get(id)); s.future = []; model.set(id, text) }
  // Going somewhere else may drop the steps to undo, but never mix them up.
  // A link, the way back and another chapter keep them.
  const arrive = async linked => {
    if (!linked) for (const s of undo.values()) s.old = true
    await page.waitForTimeout(80)
    const now = await b.look()
    if (!now.id) return now
    const s = stack(now.id)
    if (now.undo !== s.past.length || now.redo !== s.future.length) {
      assert.deepEqual([now.undo, now.redo, !s.old], [0, 0, false], 'undo was lost on the way to ' + now.id)
    }
    if (!now.undo && !now.redo) undo.delete(now.id)
    return now
  }
  // Somewhere in ordinary words: after a letter that a letter or a space follows.
  const spot = text => {
    const places = [...text.matchAll(/[a-z](?=[a-z ])/g)].map(m => m.index + 1)
    const syntax = [...text.matchAll(/\[[^\]\n]*\]\([^)\n]*\)|@\w+ \d+, \d+|\*+[^*\n]+\*+/g)].map(m => [m.index - 1, m.index + m[0].length + 1])
    const free = places.filter(at => !syntax.some(([a, z]) => at >= a && at <= z))
    return pick(free)
  }
  const caret = at => page.evaluate(at => { const ed = document.querySelector('#editor'); ed.focus({preventScroll:true}); ed.setSelectionRange(at) }, at)
  const visible = selector => page.evaluate(([selector, choice]) => {
    const list = [...document.querySelectorAll(selector)].filter(el => el.checkVisibility()), el = list[Math.floor(choice * list.length)]
    if (!el) return
    const box = () => el.getClientRects()[0]
    if (box().top < 90 || box().top > innerHeight - 120) scrollBy(0, box().top - innerHeight / 2)
    const {left, top, width, height} = box(), x = left + Math.min(width / 2, 60), y = top + Math.min(height / 2, 14)
    return el.contains(document.elementFromPoint(x, y)) ? {x, y, url:el.dataset.url, text:el.textContent} : undefined
  }, [selector, next()])
  const same = async (run, why) => {
    const was = await b.look()
    await run()
    await page.waitForTimeout(40)
    const now = await b.look()
    assert.deepEqual([now.id, now.text, now.reading], [was.id, was.text, was.reading], why)
  }
  const actions = {
    type:[10, async now => {
      if (!now.id) return
      const text = word()
      if (now.reading) return same(async () => { await page.keyboard.type(text); for (const name of ['Backspace', 'Enter', 'Tab', 'Mod+b', 'Mod+z', 'Mod+x', 'Mod+v']) await key(name) }, 'typing while reading')
      const set = next() < .6
      if (set) await caret(spot(now.text))
      const at = (await b.look()).at, end = (await b.look()).end, all = now.text
      // Words typed where a link, a jump or reading left the caret go in there.
      const before = all[at - 1] ?? '\n', plain = set || /[a-z.]/.test(before) && !/\]\([^)]*$|\[[^\]]*$|@\w+( \d*,?)?( \d*)?$|[*_]$/.test(all.slice(0, at).split('\n').at(-1)) && !/^\)|^[*_]/.test(all.slice(at))
      if (!plain || at !== end) return
      await page.keyboard.type(text)
      change(now.id, all.slice(0, at) + text + all.slice(at))
      assert.equal((await b.look()).at, at + text.length)
      counted++
    }],
    back:[2, async now => {
      if (!now.id || now.reading) return
      await caret(spot(now.text))
      const {at} = await b.look()
      await key('Backspace')
      change(now.id, now.text.slice(0, at - 1) + now.text.slice(at))
    }],
    enter:[2, async now => {
      if (!now.id || now.reading) return
      const ends = [...now.text.matchAll(/[a-z.]$/gm)].map(m => m.index + 1)
      const at = pick(ends), line = now.text.slice(now.text.lastIndexOf('\n', at - 1) + 1, at), [, space = '', number, mark = ''] = /^( *)(?:(\d+)\.|([-*](?: \[[ x]\])?)) /.exec(line) ?? []
      if (line.startsWith('>')) return
      await caret(at)
      await key('Enter')
      change(now.id, now.text.slice(0, at) + '\n' + (number ? space + (Number(number) + 1) + '. ' : mark ? space + mark.replace('x', ' ') + ' ' : '') + now.text.slice(at))
      // An item without words, or a line with some.
      await b.wait(5000)
      const text = word(), {at:here, text:all} = await b.look()
      await page.keyboard.type(text)
      change(now.id, all.slice(0, here) + text + all.slice(here))
      assert.equal((await b.look()).text, model.get(now.id))
    }],
    box:[1, async now => {
      const spot = now.id && await visible('#editor input')
      if (!spot) return
      const at = now.text.match(/\[[ x]\]/)?.index
      if (now.reading) return same(() => page.mouse.click(spot.x, spot.y), 'a box while reading')
      await page.locator('#editor input').first().click()
      change(now.id, now.text.slice(0, at + 1) + (now.text[at + 1] === ' ' ? 'x' : ' ') + now.text.slice(at + 2))
    }],
    undo:[3, async now => {
      if (!now.id) return
      await page.evaluate(() => document.querySelector('#editor').focus({preventScroll:true}))
      const s = stack(now.id), again = next() < .4, from = again ? s.future : s.past, to = again ? s.past : s.future
      await key(again ? 'Mod+Shift+z' : 'Mod+z')
      if (now.reading || !from.length) return
      to.push(model.get(now.id))
      model.set(now.id, from.pop())
    }],
    mode:[6, async now => {
      if (!now.id) return
      if (next() < .5) await key('Mod+Shift+e')
      else if (now.reading && next() < .6) await page.click('#edit')
      else await page.click('#main [data-action=reading]')
      await page.waitForFunction(was => document.body.classList.contains('reading') !== was, now.reading)
      await page.waitForTimeout(40)
      const then = await b.look()
      assert.deepEqual([then.id, then.text, then.at, then.end, then.undo, then.redo, then.locked], [now.id, now.text, now.at, now.end, now.undo, now.redo, !now.reading], 'the other mode')
    }],
    link:[6, async now => {
      const on = await visible('#editor .link,.chapter-copy .link,.write>article .link')
      if (!on) return
      await page.mouse.click(on.x, on.y)
      if (on.url || on.text.includes('January 8') && now.id === today) {
        await page.waitForTimeout(80)
        const then = await b.look()
        assert.equal(then.opened - now.opened, on.url ? 1 : 0)
        return assert.deepEqual([then.id, then.text, then.at, then.end], [now.id, now.text, now.at, now.end], 'an address')
      }
      await page.waitForFunction(was => document.querySelector('.go-back') && (document.querySelector('#editor')?.dataset.chapter ?? document.querySelector('#editor')?.dataset.date) !== was, now.id)
      await arrive(true)
    }],
    // The button goes down before the mode changes and comes up after it.
    held:[2, async now => {
      const on = now.id && await visible('#editor .link,.chapter-copy .link')
      if (!on) return
      await page.mouse.move(on.x, on.y)
      await page.mouse.down()
      await key('Mod+Shift+e')
      await page.waitForFunction(was => document.body.classList.contains('reading') !== was, now.reading)
      await page.mouse.up()
      await page.waitForTimeout(100)
      await arrive(true)
    }],
    goBack:[5, async now => {
      if (!now.back) return
      await page.click('.go-back button')
      await page.waitForFunction(was => (document.querySelector('#editor')?.dataset.chapter ?? document.querySelector('#editor')?.dataset.date) !== was, now.id)
      await arrive(true)
    }],
    step:[3, async now => { if (now.id) { await key(next() < .5 ? 'Mod+Shift+]' : 'Mod+Shift+['); await arrive(true) } }],
    copy:[3, async now => {
      const on = await visible('.chapter-copy .ln')
      if (!on) return
      if (now.reading) return same(() => page.mouse.click(on.x, on.y), 'a click in another chapter')
      await page.mouse.click(on.x, on.y)
      await arrive(true)
    }],
    select:[2, async now => {
      const on = now.id && await visible('#editor .ln')
      if (!on) return
      await same(async () => {
        await page.mouse.move(on.x, on.y)
        await page.mouse.down()
        await page.mouse.move(on.x + 200, on.y + 60, {steps:4})
        await page.mouse.up()
        await key('Mod+c')
      }, 'a selection')
    }],
    find:[1, async now => { if (now.id) await same(async () => { await key('Mod+f'); await page.keyboard.type('the'); await key('Enter'); await key('Escape') }, 'find') }],
    look:[1, async now => { if (now.id) await same(() => page.evaluate(n => { const root = document.documentElement; root.style.setProperty('--size', 1 + n / 2 + 'rem'); scrollBy(0, 300 * n - 150) }, next()), 'another size') }],
    open:[2, async now => {
      await b.go(now.id && next() < .4 ? undefined : Math.floor(next() * 3))
      await arrive(false)
    }],
    slow:[1, () => { desk.slow = Math.floor(next() * 300) }],
    // Another device adds a paragraph, to the open page or to another one.
    sync:[5, async now => {
      const text = word() + ' from elsewhere', book = [...desk.books.values()][0], i = Math.floor(next() * 4), id = i < 3 ? book.chapters[i].id : today, here = next() < .3 && now.id && !now.reading
      assert.equal(await b.settle(), true)
      const top = next() < .5, add = all => top ? text + '\n\n' + all : all + '\n\n' + text
      await b.wait(1000)
      if (i < 3) desk.chapterFrom('ipad', i + 1, add)
      else desk.dayFrom('ipad', today, add)
      // Words typed here meanwhile are in the result as well.
      if (here) {
        await caret(spot(now.text))
        const {at} = await b.look(), own = word()
        await page.keyboard.type(own)
        change(now.id, now.text.slice(0, at) + own + now.text.slice(at))
        assert.equal(await b.settle(), true)
      }
      // The browser reports scrolling with its next frame.
      await page.waitForTimeout(100)
      await b.wait(120_000)
      assert.equal(await page.evaluate(() => window.wordhoard.merge()), 'applied')
      await page.waitForTimeout(40)
      model.set(id, add(model.get(id)))
      undo.delete(id)
      const then = await b.look()
      assert.equal(then.reading, now.reading)
      counted++
    }],
  }
  const total = Object.values(actions).reduce((sum, [weight]) => sum + weight, 0)
  await b.go(0)
  for (let i = 0; i < steps; i++) {
    let at = next() * total
    const [name, [, run]] = Object.entries(actions).find(([, [weight]]) => (at -= weight) < 0), now = await b.look()
    log.push(name)
    const about = `SEED=${seed} ROUNDS=1, step ${i + 1}, ${now.reading ? 'reading' : 'writing'} ${now.id}: ${log.slice(-12).join(', ')}`
    try {
      assert.ok(!now.dialog, 'a dialog is open')
      await run(now)
      const then = await b.look()
      if (then.id) assert.equal(then.text, model.get(then.id))
      assert.equal(await b.settle(), true)
      // Both sides hold the same words, and the other chapters on the page too.
      for (const [id, text] of stored(desk)) assert.equal(text, model.get(id), id)
      const bare = text => text.replace(/^( *[-*] )\[[ x]\] /gm, '').replace(/\([^)]*\)|[^\p{L}\d]/gu, ''), [book] = desk.books.values()
      if (book.chapters.some(c => c.id === then.id)) for (const [i, c] of book.chapters.filter(c => c.id !== then.id).entries()) assert.equal(bare(then.copies[i]), bare(model.get(c.id)))
      assert.deepEqual(b.errors, [])
      // Each step is one to undo.
      await b.wait(5000)
    } catch (error) {
      throw Error(about + '\n' + error.message, {cause:error})
    }
  }
  t.diagnostic(counted + ' words')
  await b.close()
}
for (let seed = first; seed < first + rounds; seed++) test(`${engine}: every word stays where it was typed, seed ${seed}`, t => round(seed, t))

async function scene(t, run, options) {
  const desk = deskOf(), b = await open(desk, options)
  t.after(b.close)
  await run(b, desk)
  assert.deepEqual(b.errors, [])
}
const place = (b, at) => b.page.evaluate(at => { const ed = document.querySelector('#editor'); ed.focus({preventScroll:true}); ed.setSelectionRange(at) }, at)
const mode = async (b, reading) => {
  await b.key('Mod+Shift+e')
  await b.page.waitForFunction(reading => document.body.classList.contains('reading') === reading, reading)
  await b.page.waitForTimeout(60)
}

test(`${engine}: a link and the way back leave a reader’s caret, and the line on the screen`, t => scene(t, async b => {
  const {page} = b, link = () => page.locator('#editor .link').nth(1), top = () => link().evaluate(el => el.getBoundingClientRect().top)
  await place(b, 3)
  await mode(b, true)
  await link().evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 400))
  const was = await top()
  await link().click()
  await page.click('.go-back button')
  await page.waitForSelector(`#editor[data-date="${today}"]`)
  await page.waitForTimeout(100)
  assert.ok(Math.abs(await top() - was) < 3)
  assert.equal((await b.look()).at, 3)
  await mode(b, false)
  await page.keyboard.type('xyz')
  assert.match((await b.look()).text, /^Raixyzn\./)
}))

test(`${engine}: writing from elsewhere reaches a page while it is being read`, t => scene(t, async (b, desk) => {
  const {page} = b
  await place(b, 3)
  await page.keyboard.type('xyz')
  await mode(b, true)
  await page.evaluate(() => scrollBy(0, 600))
  const line = () => page.evaluate(() => { const el = [...document.querySelectorAll('#editor .ln')].find(el => el.textContent.includes('trip 52,')); return el.getBoundingClientRect().top })
  assert.equal(await b.settle(), true)
  desk.dayFrom('ipad', today, text => 'Up early.\n\n' + text + '\n\nAnd to bed.')
  await page.waitForTimeout(100)
  // Scrolling is reading, not writing.
  await b.wait(5000)
  const was = await line()
  assert.equal(await page.evaluate(() => window.wordhoard.merge()), 'applied')
  const now = await b.look()
  assert.match(now.text, /^Up early\.\n\nRaixyzn\.[^]*And to bed\.$/)
  assert.ok(Math.abs(await line() - was) < 2)
  await mode(b, false)
  await page.keyboard.type('!')
  assert.match((await b.look()).text, /^Up early\.\n\nRaixyz!n\./)
  assert.equal(await b.settle(), true)
  assert.equal(stored(desk).get(today), (await b.look()).text)
  // While writing it waits for a pause.
  desk.dayFrom('ipad', today, text => text + ' Again.')
  await b.wait(5000)
  assert.equal(await page.evaluate(() => window.wordhoard.merge()), 'busy')
}))

test(`${engine}: a finger opens a link while reading and changes nothing`, t => scene(t, async (b, desk) => {
  const {page} = b, before = stored(desk)
  await mode(b, true)
  await page.locator('#editor .ln').nth(3).tap()
  await page.keyboard.type('abc')
  assert.equal((await b.look()).id, today)
  await page.locator('#editor .link').first().tap()
  await page.waitForSelector(`#editor[data-chapter$="401"]`)
  assert.ok((await b.look()).reading)
  await page.locator('.go-back button').tap()
  await page.waitForSelector(`#editor[data-date="${today}"]`)
  assert.equal(await b.settle(), true)
  assert.deepEqual(stored(desk), before)
}, {size:{width:390, height:780}, hasTouch:true}))
