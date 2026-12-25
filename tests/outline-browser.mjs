// After npm run build, run node tests/outline-browser.mjs with local Playwright
// and WebKit. Happy DOM has no layout, so check here that the outline marks what
// is on screen. Set WEBKIT to use a browser outside Playwright's own folder.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import test, {after} from 'node:test'
import {fileURLToPath} from 'node:url'
import {blankEntry, iso} from '../src/journal.ts'

const {webkit} = createRequire(import.meta.url)('playwright')
const browser = await webkit.launch({executablePath:process.env.WEBKIT})
after(() => browser.close())
const errors = [], journalId = crypto.randomUUID()
const words = ['tide', 'lantern', 'harbour', 'she', 'waited', 'under', 'the', 'old', 'bridge', 'while', 'rain', 'fell']
const prose = (count, seed) => Array.from({length:count}, (_, i) => words[(i * 7 + seed) % words.length] + (i % 60 === 59 ? '.\n\n' : '')).join(' ')
const scene = (name, count, seed) => name + ' ' + prose(count, seed).trim()
const chapter = (id, title, scenes) => ({id, title, text:scenes.join('\n\n***\n\n')})

async function open(t, project, {width = 1600, height = 900, place, pin = true} = {}) {
  const page = await browser.newPage({viewport:{width, height}, reducedMotion:'reduce'})
  t.after(() => page.close())
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.stack))
  let projects = [{revision:1, updatedAt:1, archived:false, ...project}]
  await page.route('**/*', route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (!path.startsWith('/api/'))
      return route.fulfill({path:fileURLToPath(new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url))})
    if (request.method() === 'PUT') {
      const {saveId, editedChapter, editedChapters, joinedChapter, projectSize, checkGoal, ...draft} = request.postDataJSON()
      if (path.startsWith('/api/projects/')) projects = [draft]
      draft.revision++
      if (draft.activity) draft.activity.revision++
      return route.fulfill({json:draft})
    }
    return route.fulfill({json:{'/api/health':{app:'wordhoard', journalId}, '/api/entries':{entries:[blankEntry(iso())]},
      '/api/projects':{projects}, '/api/day-drafts':{dayDrafts:[]}}[path] ?? {}})
  })
  await page.addInitScript(([id, place]) => {
    localStorage.setItem('ink:last-book', JSON.stringify(id))
    if (place) localStorage.setItem('ink:place-' + id, JSON.stringify(place))
  }, [project.id, place])
  await page.goto('http://127.0.0.1:7590/')
  await page.click('.resume')
  await page.waitForSelector('.book #editor')
  await page.waitForFunction(count => document.querySelectorAll('.chapter-copy').length === count, project.chapters.length - 1)
  await page.evaluate(() => document.fonts.ready)
  if (pin) await toggle(page)
  await settle(page)
  return page
}
// Playwright's click would first scroll the page clear of the sticky bar.
async function toggle(page) {
  const box = await page.locator('.project-top [data-action=outline]').boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}
const settle = page => page.evaluate(() => new Promise(done =>
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))))
const marked = page => page.evaluate(() => {
  const scenes = document.querySelectorAll('.scene-list [aria-current=location]'), chapters = document.querySelectorAll('.outline-chapters [aria-current=page]')
  if (chapters.length !== 1 || scenes.length > 1) return chapters.length + ' chapters and ' + scenes.length + ' scenes marked'
  return chapters[0].querySelector('span').textContent + (scenes[0] ? '/' + scenes[0].querySelector('span').textContent.split(' ')[0] : '')
})
// Work out the answer the slow way, from the first word of every scene.
const expected = (page, y = .31) => page.evaluate(y => {
  let found = ''
  for (const section of document.querySelectorAll('.book>section')) {
    if (section.getBoundingClientRect().top > innerHeight * y + 2) break
    const title = section.querySelector('h2').textContent
    let first = true
    for (const line of section.querySelector('#editor,.chapter-copy').children) {
      const name = /^\w+-\w+/.exec(line.textContent)?.[0]
      if (!name) continue
      // A scene begins on the blank line after its break.
      const start = first ? line : line.previousElementSibling
      if (first || start.getBoundingClientRect().top <= innerHeight * y + 2) found = title + '/' + name
      first = false
    }
  }
  return found
}, y)
const state = page => page.evaluate(() => {
  const ed = document.querySelector('#editor')
  return [ed.dataset.chapter, ed.selectionStart, document.activeElement.id].join()
})
const scrollTo = async (page, y) => { await page.evaluate(y => scrollTo(0, y), y); await settle(page) }
const names = 'abcdefgh'
const novel = () => ({id:'novel', kind:'book', title:'Low Water', chapters:Array.from({length:6}, (_, c) =>
  chapter('c' + c, 'Part ' + names[c], Array.from({length:c === 5 ? 3 : 4}, (_, s) => scene(names[c] + '-' + s, c === 5 && s ? 5 : 160 + s * 40, c + s))))})

test('the mark follows the page through every chapter without moving the cursor', async t => {
  const page = await open(t, novel(), {place:{id:'c0', pos:4}})
  const before = await state(page), seen = new Set()
  const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
  await page.mouse.move(900, 500)
  for (let y = 40; y < end - 40; y += 137) {
    await scrollTo(page, y)
    const mark = await marked(page)
    assert.equal(mark, await expected(page), 'at ' + y)
    seen.add(mark)
  }
  assert.ok(seen.size >= 20, [...seen].join())
  assert.equal(await state(page), before)
  assert.equal(await page.textContent('.scene-list button:nth-child(1) small'), '161')
  await scrollTo(page, end)
  assert.equal(await marked(page), 'Part f/f-2')
  await page.mouse.wheel(0, -200)
  await settle(page)
  assert.equal(await marked(page), await expected(page))
})

test('a chosen scene lands on the reading line, in this chapter and in others', async t => {
  const page = await open(t, novel(), {place:{id:'c0', pos:4}})
  const top = name => page.evaluate(name => [...document.querySelectorAll('#editor .ln')].find(l => l.textContent.startsWith(name))
    .previousElementSibling.getBoundingClientRect().top / innerHeight, name)
  await page.click('[data-scene="2"]')
  await settle(page)
  assert.equal(await marked(page), 'Part a/a-2')
  assert.ok(Math.abs(await top('a-2') - .31) < .02)
  const caret = await page.evaluate(() => document.querySelector('#editor').selectionStart)
  // Read on in another chapter. Its scenes open it there.
  await page.evaluate(() => scrollBy(0, document.querySelectorAll('.book>section')[2].getBoundingClientRect().top))
  await settle(page)
  assert.match(await marked(page), /^Part c/)
  await page.click('[data-scene="3"]')
  await page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 'c2')
  await settle(page)
  assert.equal(await marked(page), 'Part c/c-3')
  assert.ok(Math.abs(await top('c-3') - .31) < .02)
  assert.equal(await page.evaluate(() => document.activeElement.id), 'editor')
  // The chapter being written comes back with its cursor.
  await page.keyboard.press('Meta+BracketLeft')
  await settle(page)
  assert.equal(await marked(page), 'Part c/c-2')
  const written = await state(page)
  await scrollTo(page, 100)
  assert.equal(await marked(page), 'Part a/a-0')
  await page.click('.outline-chapters [data-chapter=c2]')
  await settle(page)
  assert.equal(await state(page), written)
  assert.equal(await marked(page), 'Part c/c-2')
  await page.click('.outline-chapters [data-chapter=c0]')
  await page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 'c0')
  await settle(page)
  assert.equal(await page.evaluate(() => document.querySelector('#editor').selectionStart), caret)
  assert.match(await marked(page), /^Part a\/a-2/)
})

test('a chapter opened from the outline is marked even when it starts below the reading line', async t => {
  const page = await open(t, novel(), {place:{id:'c0', pos:4}})
  for (const [i, name] of [[3, 'd'], [1, 'b'], [4, 'e']]) {
    await page.click(`.outline-chapters [data-chapter=c${i}]`)
    await page.waitForFunction(i => document.querySelector('#editor').dataset.chapter === 'c' + i, i)
    await settle(page)
    assert.equal(await marked(page), `Part ${name}/${name}-0`)
    await page.mouse.move(900, 500)
    await page.mouse.wheel(0, 30)
    await settle(page)
    assert.equal(await marked(page), await expected(page))
  }
})

test('the short scenes at the end of the page can each be marked', async t => {
  const page = await open(t, novel(), {place:{id:'c5', pos:4}})
  for (const i of [2, 1, 2, 1]) {
    await page.click(`[data-scene="${i}"]`)
    await settle(page)
    assert.equal(await marked(page), 'Part f/f-' + i)
    await page.setViewportSize({width:1600, height:i === 1 ? 900 : 860})
    await settle(page)
    assert.equal(await marked(page), 'Part f/f-' + i, 'after a resize')
  }
  await page.mouse.move(900, 500)
  await page.mouse.wheel(0, -30)
  await settle(page)
  assert.equal(await marked(page), await expected(page))
  await page.mouse.wheel(0, 4000)
  await settle(page)
  assert.equal(await marked(page), 'Part f/f-2')
})

test('typing at the end of the book never flickers between scenes', async t => {
  const page = await open(t, novel(), {place:{id:'c5', pos:0}})
  await page.click('[data-scene="2"]')
  await page.keyboard.press('Meta+ArrowDown')
  await page.evaluate(() => {
    window.marks = []
    new MutationObserver(list => {
      for (const {target} of list) if (target.getAttribute('aria-current') === 'location') window.marks.push(target.textContent)
    }).observe(document.querySelector('.outline'), {subtree:true, attributeFilter:['aria-current']})
  })
  for (let i = 0; i < 14; i++) {
    await page.keyboard.type('A line of the last scene. ')
    await page.keyboard.press('Enter')
    if (i % 3 === 0) await page.waitForTimeout(220)
  }
  assert.deepEqual(await page.evaluate(() => window.marks), [])
  assert.equal(await marked(page), 'Part f/f-2')
  // A new scene is marked as it is written, once.
  await page.keyboard.type('***')
  await page.keyboard.press('Enter')
  await page.keyboard.type('f-3 opens here.')
  await page.waitForTimeout(250)
  assert.equal(await marked(page), 'Part f/f-3')
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Enter')
    await page.keyboard.type('And goes on.')
    await page.waitForTimeout(i % 2 ? 200 : 20)
  }
  assert.equal((await page.evaluate(() => window.marks)).length, 1)
  for (let i = 0; i < 40; i++) await page.keyboard.press('Meta+KeyZ')
  await page.waitForTimeout(250)
  assert.match(await marked(page), /^Part f\/f-2/)
})

test('the scene keys go on from the cursor in sight, and from the page when it is not', async t => {
  const page = await open(t, novel(), {place:{id:'c0', pos:4}})
  const next = async key => { await page.keyboard.press(key); await page.waitForTimeout(60); await settle(page); return marked(page) }
  assert.equal(await next('Meta+BracketRight'), 'Part a/a-1')
  assert.equal(await next('Meta+BracketRight'), 'Part a/a-2')
  await page.evaluate(() => scrollBy(0, document.querySelectorAll('.book>section')[3].getBoundingClientRect().top - 60))
  await settle(page)
  assert.equal(await marked(page), 'Part d/d-0')
  assert.equal(await next('Meta+BracketLeft'), 'Part c/c-3')
  assert.equal(await next('Meta+BracketRight'), 'Part d/d-0')
  await toggle(page)
  assert.equal(await page.evaluate(() => document.querySelector('.outline')), null)
  await scrollTo(page, 0)
  await page.keyboard.press('Meta+BracketRight')
  await settle(page)
  await page.waitForTimeout(60)
  await toggle(page)
  assert.equal(await marked(page), 'Part a/a-1')
})

test('the panel scrolls for the mark but not away from the person using it', async t => {
  const long = {id:'long', kind:'book', title:'Shoals', chapters:[
    chapter('one', 'Part a', Array.from({length:40}, (_, i) => scene('a-' + i, 90, i))), chapter('two', 'Part b', [scene('b-0', 700, 1)])]}
  const page = await open(t, long, {place:{id:'one', pos:0}})
  const inView = () => page.evaluate(() => {
    const row = document.querySelector('.scene-list [aria-current]').getBoundingClientRect(), box = document.querySelector('.outline').getBoundingClientRect()
    return row.top >= box.top && row.bottom <= box.bottom
  })
  const panel = () => page.evaluate(() => document.querySelector('.outline').scrollTop)
  await page.mouse.move(900, 500)
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, 700)
    await settle(page)
    assert.ok(await inView(), await marked(page))
  }
  assert.ok(await panel() > 0)
  await toggle(page)
  await toggle(page)
  await settle(page)
  assert.ok(await inView(), 'on opening')
  const box = await page.locator('.outline').boundingBox()
  await page.mouse.move(box.x + 80, box.y + 200)
  await page.mouse.wheel(0, -5000)
  await settle(page)
  assert.equal(await panel(), 0)
  const before = await marked(page)
  await page.evaluate(() => scrollBy(0, 1500))
  await settle(page)
  assert.notEqual(await marked(page), before)
  assert.equal(await panel(), 0)
  await page.mouse.move(900, 500)
  await page.mouse.wheel(0, 1500)
  await settle(page)
  assert.ok(await inView(), 'after leaving the panel')
  // Keyboard focus in the panel is the person's place.
  await page.focus('.scene-list button')
  const place = await panel()
  await page.evaluate(() => scrollBy(0, 2500))
  await settle(page)
  assert.equal(await panel(), place)
})

test('the mark stays right while the page changes without a scroll', async t => {
  const page = await open(t, novel(), {place:{id:'c2', pos:4}})
  const agrees = async why => { await settle(page); assert.equal(await marked(page), await expected(page), why) }
  await page.mouse.move(900, 500)
  await page.mouse.wheel(0, 900)
  await agrees('scrolled')
  await page.evaluate(() => document.documentElement.style.setProperty('--size', '1.75rem'))
  await agrees('larger type')
  await page.setViewportSize({width:1500, height:700})
  await agrees('smaller window')
  // Clicking the text of another chapter moves the cursor but not the page.
  await page.evaluate(() => scrollBy(0, document.querySelectorAll('.book>section')[4].getBoundingClientRect().top - innerHeight * .6))
  await agrees('between chapters')
  const before = await marked(page)
  assert.match(before, /^Part d/)
  await page.mouse.click(760, 600)
  await page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 'c4')
  await settle(page)
  assert.equal(await marked(page), before)
  await page.click('.project-top [data-action=chapters]')
  await page.click('.chosen [data-action=move-up]')
  await page.waitForFunction(() => document.querySelectorAll('.book>section')[3].querySelector('#editor'))
  await page.click('#modal [data-action=close]')
  await agrees('moved')
  assert.deepEqual(await page.locator('.outline-chapters button span').allTextContents(), ['Part a', 'Part b', 'Part c', 'Part e', 'Part d', 'Part f'])
  await page.keyboard.press('Meta+KeyF')
  await page.fill('#find-query', 'e-3')
  await settle(page)
  // The match is halfway down the window, but it is what the person is after.
  assert.equal(await marked(page), 'Part e/e-3')
  await page.keyboard.press('Escape')
  await page.mouse.move(900, 500)
  await page.mouse.wheel(0, 60)
  await agrees('read on')
})

test('the marks are right in a chapter saved with other line endings', async t => {
  const old = novel()
  old.chapters[2].text = old.chapters[2].text.replaceAll('\n', '\r\n')
  old.chapters[3].text = old.chapters[3].text.replaceAll('\n', '\r')
  const page = await open(t, old, {place:{id:'c0', pos:4}})
  const [from, to] = await page.evaluate(() => [2, 4].map(i => document.querySelectorAll('.book>section')[i].getBoundingClientRect().top))
  for (let y = from; y < to; y += 150) {
    await scrollTo(page, y)
    assert.equal(await marked(page), await expected(page), 'at ' + y)
  }
})

test('the panel keeps its place while a scene in another chapter opens', async t => {
  const long = {id:'long', kind:'book', title:'Shoals', chapters:[
    chapter('one', 'Part a', [scene('a-0', 400, 1)]), chapter('two', 'Part b', Array.from({length:40}, (_, i) => scene('b-' + i, 90, i))), chapter('three', 'Part c', [scene('c-0', 500, 1)])]}
  const page = await open(t, long, {place:{id:'one', pos:4}})
  await scrollTo(page, await page.evaluate(() => [...document.querySelectorAll('.chapter-copy .ln')].find(l => l.textContent.startsWith('b-15')).getBoundingClientRect().top))
  const row = name => page.evaluate(name => {
    const box = [...document.querySelectorAll('.scene-list button')].find(b => b.textContent.startsWith(name + ' ')).getBoundingClientRect()
    return {x:box.x + 60, y:box.y + 15}
  }, name)
  const before = await row('b-18')
  assert.ok(before.y > 100 && before.y < 860)
  await page.mouse.dblclick(before.x, before.y)
  await page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 'two')
  await settle(page)
  assert.equal(await marked(page), 'Part b/b-18')
  assert.deepEqual(await row('b-18'), before)
  assert.match(await page.evaluate(() => { const ed = document.querySelector('#editor'); return ed.value.slice(ed.selectionStart).trim() }), /^b-18/)
})

test('nudging the page keeps the chapter just chosen, and the scene being typed in', async t => {
  const page = await open(t, novel(), {place:{id:'c0', pos:4}})
  for (const [i, name] of [[3, 'd'], [2, 'c'], [3, 'd']]) {
    await page.click(`.outline-chapters [data-chapter=c${i}]`)
    await page.waitForFunction(i => document.querySelector('#editor').dataset.chapter === 'c' + i, i)
    await settle(page)
    await page.mouse.move(900, 500)
    for (const y of [6, 40, 40]) {
      await page.mouse.wheel(0, y)
      await settle(page)
      assert.equal(await marked(page), `Part ${name}/${name}-0`)
    }
  }
  // Below the reading line, with the scene above on it.
  await scrollTo(page, await page.evaluate(() => scrollY + [...document.querySelectorAll('#editor .ln')].find(l => l.textContent.startsWith('d-1')).getBoundingClientRect().top - innerHeight * .6))
  assert.equal(await marked(page), 'Part d/d-0')
  const line = await page.evaluate(() => [...document.querySelectorAll('#editor .ln')].find(l => l.textContent.startsWith('d-1')).getBoundingClientRect().top)
  await page.mouse.click(900, line + 12)
  await page.mouse.move(900, 500)
  for (let i = 0; i < 4; i++) {
    await page.keyboard.type('word ')
    await page.waitForTimeout(220)
    assert.equal(await marked(page), 'Part d/d-1')
    await page.mouse.wheel(0, 4)
    await settle(page)
    assert.equal(await marked(page), 'Part d/d-1')
  }
  await page.mouse.wheel(0, 40)
  await settle(page)
  assert.equal(await marked(page), await expected(page))
})

test('closing the outline leaves the page where it is', async t => {
  const page = await open(t, novel(), {place:{id:'c0', pos:4}})
  for (const close of [() => page.click('.outline header button'), () => toggle(page), () => page.keyboard.press('Escape'), () => page.keyboard.press('Meta+KeyO')]) {
    await scrollTo(page, 4000)
    await page.evaluate(() => document.activeElement.blur())
    await close()
    await settle(page)
    assert.equal(await page.evaluate(() => document.querySelector('.outline')), null)
    assert.deepEqual(await page.evaluate(() => [scrollY, document.activeElement.id]), [4000, 'editor'])
    await toggle(page)
    await settle(page)
    assert.equal(await marked(page), await expected(page))
  }
})

test('the outline opened from the keyboard follows the page until its keys are used', async t => {
  const page = await open(t, novel(), {place:{id:'c0', pos:4}, pin:false})
  const focused = () => page.evaluate(() => document.activeElement.textContent.slice(0, 3))
  await page.keyboard.press('Meta+KeyO')
  assert.equal(await focused(), 'a-0')
  await page.evaluate(() => {
    window.focused = []
    document.querySelector('.outline').addEventListener('focusin', ev => window.focused.push(ev.target.id || ev.target.textContent.slice(0, 3)))
  })
  await page.mouse.move(900, 500)
  const to = async i => {
    await page.mouse.wheel(0, await page.evaluate(i => document.querySelectorAll('.book>section')[i].getBoundingClientRect().top, i))
    await settle(page)
  }
  for (const i of [1, 2, 5]) {
    await to(i)
    assert.equal(await marked(page), await expected(page))
    assert.equal(await page.evaluate(() => document.activeElement.id), 'manuscript-outline')
  }
  assert.deepEqual(await page.evaluate(() => window.focused), ['manuscript-outline'])
  // The keys go on from the mark, and the row they reach stays what it is.
  await to(3)
  assert.equal(await marked(page), 'Part d/d-0')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  assert.equal(await focused(), 'd-3')
  await to(5)
  assert.equal(await focused(), 'd-3')
  assert.equal(await marked(page), 'Part d/d-0')
  await page.keyboard.press('Shift+Tab')
  await page.focus('.outline-chapters button')
  await settle(page)
  assert.equal(await marked(page), await expected(page))
  assert.match(await marked(page), /^Part f/)
})

test('stories mark their scene, and scripts their act and scene', async t => {
  const story = {id:'story', kind:'story', title:'Skiff', chapters:Array.from({length:7}, (_, i) => ({id:'s' + i, title:'Part ' + names[i], text:scene(names[i] + '-0', 260, i)}))}
  let page = await open(t, story, {place:{id:'s0', pos:0}})
  const heights = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
  for (let y = 60; y < heights - 40; y += 333) {
    await scrollTo(page, y)
    assert.equal(await marked(page) + '/', (await expected(page)).replace(/[^/]*$/, ''))
  }
  assert.equal(await page.evaluate(() => document.querySelector('#editor').dataset.chapter), 's0')
  // The keys leave from the scene on screen, unless the caret is there.
  const scrolled = await page.evaluate(() => { scrollBy(0, document.querySelectorAll('.book>section')[5].getBoundingClientRect().top - 200); return scrollY })
  await settle(page)
  assert.equal(await marked(page), 'Part f')
  await page.keyboard.press('Meta+BracketLeft')
  await page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 's4')
  await settle(page)
  assert.equal(await marked(page), 'Part e')
  assert.ok(await page.evaluate(() => scrollY) < scrolled)
  await page.keyboard.press('Meta+BracketRight')
  await page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 's5')
  await page.mouse.move(900, 500)
  await page.mouse.wheel(0, 30)
  await settle(page)
  assert.equal(await marked(page), 'Part f')
  // Back to the scene being written from the one after it, with its caret.
  await page.keyboard.type('Now ')
  await page.waitForTimeout(220)
  await page.evaluate(() => scrollBy(0, document.querySelectorAll('.book>section')[6].getBoundingClientRect().top - 120))
  await settle(page)
  const written = await state(page)
  assert.equal(await marked(page), 'Part g')
  await page.keyboard.press('Meta+BracketLeft')
  await settle(page)
  assert.equal(await state(page), written)
  assert.equal(await marked(page), 'Part f')
  const script = {id:'script', kind:'script', title:'Ferry', chapters:[0, 1, 2].map(a => ({id:'a' + a, title:'Part ' + names[a],
    text:[0, 1, 2].map(s => `INT. ${names[a].toUpperCase()}-${s} - DAY\n\n${prose(200, s)}\n\nMIRA\nCome in.`).join('\n\n')}))}
  page = await open(t, script, {place:{id:'a0', pos:0}})
  await page.evaluate(() => scrollBy(0, [...document.querySelectorAll('.chapter-copy .ln')].find(l => l.textContent.includes('B-2')).getBoundingClientRect().top - 200))
  await settle(page)
  assert.equal(await page.textContent('.scene-list [aria-current]').then(s => s.slice(0, 8)), 'INT. B-2')
  assert.equal(await page.textContent('.outline-chapters [aria-current] span'), 'Part b')
  await page.click('[data-scene="1"]')
  await page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 'a1')
  await settle(page)
  assert.equal(await page.textContent('.scene-list [aria-current]').then(s => s.slice(0, 8)), 'INT. B-1')
})

test('a story marks the scene just started, and the one it is joined to', async t => {
  const draft = {id:'draft', kind:'story', title:'Skiff', chapters:[300, 12, 12].map((n, i) => ({id:'s' + i, title:'', text:scene(names[i] + '-0', n, i)}))}
  const page = await open(t, draft, {place:{id:'s1', pos:0}})
  const mark = () => page.evaluate(() => document.querySelector('.outline-chapters [aria-current=page]').dataset.chapter)
  await page.evaluate(() => document.querySelector('#editor').focus())
  await page.keyboard.press('Meta+ArrowDown')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('***')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('.book>section').length === 4)
  await settle(page)
  const started = await page.evaluate(() => document.querySelector('#editor').dataset.chapter)
  assert.notEqual(started, 's1')
  assert.equal(await mark(), started)
  await page.keyboard.press('Backspace')
  await page.waitForFunction(() => document.querySelectorAll('.book>section').length === 3)
  await settle(page)
  assert.equal(await page.evaluate(() => document.querySelector('#editor').dataset.chapter), 's1')
  assert.equal(await mark(), 's1')
})

test('the drawer in a narrow window opens on the scene on screen', async t => {
  const page = await open(t, novel(), {width:900, height:700, place:{id:'c0', pos:0}, pin:false})
  await page.evaluate(() => scrollBy(0, document.querySelectorAll('.book>section')[4].getBoundingClientRect().top + 900))
  await settle(page)
  await toggle(page)
  await settle(page)
  assert.equal(await marked(page), await expected(page))
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-current')), 'location')
  await page.click('[data-scene="1"]')
  await page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 'c4')
  await settle(page)
  assert.equal(await page.evaluate(() => document.querySelector('.outline')), null)
  await toggle(page)
  assert.equal(await marked(page), 'Part e/e-1')
})

test('a 120,000-word book scrolls smoothly with the outline open', async t => {
  const counts = Array.from({length:60}, (_, c) => c < 40 ? 7 : 6)
  const big = {id:'big', kind:'book', title:'Neap', chapters:counts.map((n, c) => chapter('c' + c, 'Part ' + c, Array.from({length:n}, (_, s) => scene('x-' + s, 300, c + s))))}
  const page = await open(t, big, {place:{id:'c0', pos:0}, pin:false})
  const run = () => page.evaluate(async () => {
    let rects = 0, most = 0
    const measure = Element.prototype.getBoundingClientRect
    const costs = [], frames = [], request = window.requestAnimationFrame
    Element.prototype.getBoundingClientRect = function () { rects++; return measure.call(this) }
    window.requestAnimationFrame = fn => request(now => { const from = performance.now(); fn(now); costs.push(performance.now() - from) })
    const end = document.documentElement.scrollHeight - innerHeight
    scrollTo(0, 0)
    let last = await new Promise(request)
    for (let y = 0; y <= end; y += 900) {
      rects = 0
      scrollTo(0, y)
      const now = await new Promise(request)
      frames.push(now - last)
      last = now
      most = Math.max(most, rects)
    }
    Element.prototype.getBoundingClientRect = measure
    window.requestAnimationFrame = request
    const at = (list, p) => +(list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] ?? 0).toFixed(2)
    return {frames:frames.length, frame50:at(frames, .5), frame99:at(frames, .99), measured:costs.length,
      cost50:at(costs, .5), cost99:at(costs, .99), costMost:at(costs, 1), rects:most}
  })
  const closed = await run()
  t.diagnostic('closed ' + JSON.stringify(closed))
  assert.equal(closed.rects, 0)
  assert.equal(closed.measured, 0)
  await toggle(page)
  for (const pass of ['first pass', 'again']) {
    const shown = await run()
    t.diagnostic(pass + ' ' + JSON.stringify(shown))
    assert.ok(shown.measured <= shown.frames + 1, 'one measurement a frame')
    assert.ok(shown.rects <= 20, shown.rects + ' places measured in one frame')
  }
  // Opened near the end, the chapters above are still arriving.
  const late = await open(t, big, {place:{id:'c58', pos:9000}})
  assert.equal(await marked(late), 'Part 58/x-' + await late.evaluate(() => {
    const ed = document.querySelector('#editor')
    return ed.value.slice(0, ed.selectionStart).split('***').length - 1
  }))
  await late.mouse.move(900, 500)
  await late.mouse.wheel(0, -5000)
  await settle(late)
  assert.equal(await marked(late), await expected(late))
})

test('the bar keeps every button on screen and shortens the chapter name instead', async t => {
  const names = ['One', 'The Cold Frame', 'In Which the Harbour Master Counts the Boats Twice', 'Donaudampfschifffahrtsgesellschaftskapitaenswitwe']
  for (const name of names) {
    const page = await open(t, {id:'bar', kind:'book', title:'The Lanterns of Harrow Bay', chapters:[
      chapter('c0', name, [scene('a', 300, 1)]), chapter('c1', 'Low Water', [scene('b', 60, 2)])]}, {width:1000, height:600, pin:false})
    for (const size of [16, 20, 24]) for (let width = 480; width <= 1000; width += 20) {
      await page.setViewportSize({width, height:600})
      const bad = await page.evaluate(size => {
        document.documentElement.style.fontSize = size + 'px'
        const bar = document.querySelector('.project-top'), edge = bar.getBoundingClientRect().right + 1
        const buttons = [...bar.querySelectorAll('button')].filter(b => b.getClientRects().length), bad = []
        for (const button of buttons) {
          const {x, y, width, height, right} = button.getBoundingClientRect(), label = button.getAttribute('aria-label') ?? button.textContent
          const top = document.elementFromPoint(x + width / 2, y + height / 2)
          if (right > edge || !button.contains(top)) bad.push(label + ' out of reach')
          if (buttons.some(b => b !== button && b.getBoundingClientRect().x > x && b.getBoundingClientRect().x < right - 1)) bad.push(label + ' over another button')
        }
        for (const action of ['chapters', 'outline', 'craft', 'versions', 'project-menu'])
          if (!buttons.some(b => b.dataset.action === action)) bad.push('no ' + action)
        const name = bar.querySelector('[data-action=chapters] span')
        if (name.clientWidth < Math.min(name.scrollWidth, size * 2.5)) bad.push('name ' + name.clientWidth + 'px wide')
        // The word count shows in full or not at all.
        const total = document.querySelector('#chapterTotal'), text = document.createRange(), box = total.getBoundingClientRect()
        text.selectNodeContents(total)
        const room = name.getBoundingClientRect().width, letters = document.createRange()
        letters.selectNodeContents(name)
        if (letters.getBoundingClientRect().width > room + .02 && room < size * 16 - 1 && box.width > 1) bad.push('name cut with room to spare')
        for (const line of text.getClientRects()) if (line.top < box.bottom && line.right > box.right + 1) bad.push('count cut')
        return bad
      }, size)
      assert.deepEqual(bad, [], name + ' at ' + width + 'px with ' + size + 'px text')
    }
  }
})

test('no page errors', () => assert.deepEqual(errors, []))
