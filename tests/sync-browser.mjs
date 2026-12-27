// Writing from another device arrives above the line someone is on, and the
// line stays where it is on the screen. After npm run build, with local
// Playwright on NODE_PATH: ENGINES=chromium,webkit node tests/sync-browser.mjs
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import test, {after} from 'node:test'
import {fileURLToPath} from 'node:url'
import {Desk} from './live-checks.ts'

const engines = createRequire(import.meta.url)('playwright')
const journalId = crypto.randomUUID(), second = 1000, minute = 60 * second
const paragraph = n => `Paragraph ${n}. ` + 'The tide had gone out further than anyone remembered, and the boats lay on their sides. '.repeat(1 + n % 4).trim()
const text = (from, to) => Array.from({length:to - from}, (_, i) => paragraph(from + i)).join('\n')

for (const name of (process.env.ENGINES ?? 'chromium').split(',')) {
  const browser = await engines[name].launch()
  after(() => browser.close())
  async function open(desk, size = {width:1100, height:800}) {
    const context = await browser.newContext({viewport:size, timezoneId:'UTC', reducedMotion:'reduce'}), page = await context.newPage()
    await page.clock.install({time:desk.time})
    await page.addInitScript(() => {
      window.wordhoardHost = {platform:'mac', idiom:'desktop', can:{sync:true, dictation:false, print:false, sounds:false, settings:false}}
      const messageHandlers = {wordhoard:{postMessage:async message => message.action === 'drafts' ? [] : message.action === 'draft' ? {saved:true} : {}}}
      if (!window.webkit?.messageHandlers) Object.defineProperty(window, 'webkit', {value:{messageHandlers}, configurable:true})
    })
    await page.route('**/*', async route => {
      const request = route.request(), {pathname} = new URL(request.url())
      if (!pathname.startsWith('/api/')) return route.fulfill({path:fileURLToPath(new URL('../public' + (pathname === '/' ? '/index.html' : pathname), import.meta.url))})
      if (pathname === '/api/health') return route.fulfill({json:{app:'wordhoard', journalId}})
      const {status, body} = await desk.ask({method:request.method(), path:pathname, body:request.postDataJSON()})
      return route.fulfill({status, json:body})
    })
    await page.goto('http://127.0.0.1:7591/')
    await page.waitForSelector('#editor')
    page.on('pageerror', error => console.error(name, error))
    return page
  }
  // The top of the caret's line, or of the first line that can be read.
  const line = page => page.evaluate(() => {
    const ed = document.querySelector('#editor')
    return {top:Math.round(ed.caretRect().top), at:ed.selectionStart, focused:document.activeElement === ed, before:ed.value.slice(Math.max(0, ed.selectionStart - 20), ed.selectionStart), y:Math.round(scrollY)}
  })
  const place = (page, words) => page.evaluate(words => {
    const ed = document.querySelector('#editor'), at = ed.value.indexOf(words) + words.length
    ed.focus()
    ed.setSelectionRange(at, at)
    scrollTo(0, scrollY + ed.caretRect().top - 400)
  }, words)
  // The browser reports scrolling with its next frame. Only then does the page
  // know that he has stopped.
  const rest = async (page, time, frame = 100) => {
    await new Promise(done => setTimeout(done, frame))
    await page.clock.runFor(time)
  }
  // The page's own clock stands still in between.
  const merge = page => page.evaluate(() => window.wordhoard.merge())

  test(name + ': a change from another device moves no row of the Library and takes no focus', async () => {
    const desk = new Desk()
    desk.writeBook('One.', 'Two.')
    const [[, rain]] = desk.books
    for (let i = 1; i <= 40; i++) {
      const id = '00000000-0000-4000-8000-0000000004' + String(i).padStart(2, '0')
      desk.books.set(id, {...structuredClone(rain), id, title:'Book ' + String(i).padStart(2, '0'), updatedAt:desk.time - i * 1000, chapters:[{id:id.replace('00004', '00005'), title:'', text:'One.'}]})
    }
    rain.updatedAt = desk.time - 20.5 * 1000
    const page = await open(desk)
    await page.click('nav [data-go=library]')
    const titles = () => page.locator('.book-row strong').allTextContents()
    for (const order of ['title', 'recent']) {
      await page.selectOption('#library-order', order)
      const before = await titles(), at = before.findIndex(title => title.startsWith('Rain')), menu = await page.locator('#library-order').elementHandle()
      const near = page.locator('.book-row').nth(at - 1).locator('.row')
      await near.evaluate(el => { el.scrollIntoView({block:'center'}); el.focus() })
      await rest(page, 2 * minute)
      const place = () => page.evaluate(() => [scrollY, document.activeElement.dataset.id, document.activeElement.getBoundingClientRect().top])
      const was = await place()
      assert.ok(was[0] > 300, String(was))
      desk.bookFrom('iphone', project => { project.title = order === 'title' ? 'Rain again' : 'Rain at last' })
      assert.equal(await merge(page), 'applied')
      const now = await titles()
      assert.notDeepEqual(now, before)
      assert.deepEqual(now.with(at, before[at]), before, order)
      assert.deepEqual(await place(), was, order)
      assert.ok(await menu.evaluate(menu => menu.isConnected))
      // The same with the menu in use.
      await menu.focus()
      await rest(page, 2 * minute)
      desk.bookFrom('iphone', project => { project.title += '!' })
      assert.equal(await merge(page), 'applied')
      assert.ok(await menu.evaluate(menu => document.activeElement === menu))
      await page.click('[data-shelf=projects]')
      await page.waitForFunction(() => !document.querySelector('.none'))
    }
    await page.context().close()
  })

  test(name + ': paragraphs arrive above the caret of the same page', async () => {
    const desk = new Desk()
    desk.write('2027-01-08', text(0, 120))
    const page = await open(desk)
    await place(page, 'Paragraph 60. The tide')
    await rest(page, 2 * minute)
    const before = await line(page)
    assert.ok(before.focused && before.y > 1000, JSON.stringify(before))
    desk.dayFrom('iphone', '2027-01-08', all => text(200, 212) + '\n' + all.replace(paragraph(3) + '\n', '').replace(paragraph(59), paragraph(59) + ' And then it rained.'))
    assert.equal(await merge(page), 'applied')
    const now = await line(page)
    assert.ok(now.focused && now.at > before.at)
    assert.equal(now.before, before.before)
    assert.ok(Math.abs(now.top - before.top) <= 1, JSON.stringify([before, now]))
    await page.context().close()
  })

  test(name + ': another chapter grows above the one being written', async () => {
    const desk = new Desk()
    desk.writeBook(text(0, 30), text(30, 60), text(60, 90))
    const page = await open(desk)
    await page.evaluate(chapter => {
      const button = document.createElement('button')
      Object.assign(button.dataset, {action:'open', id:chapter.book, chapter:chapter.id})
      document.body.append(button)
      button.click()
      button.remove()
    }, {book:desk.books.keys().next().value, id:desk.books.values().next().value.chapters[1].id})
    await page.waitForFunction(() => document.querySelector('#editor')?.value.startsWith('Paragraph 30'))
    await place(page, 'Paragraph 45. The tide')
    await page.keyboard.type(' slowly')
    await rest(page, 4 * second)
    const before = await line(page)
    assert.ok(before.focused && before.y > 1000, JSON.stringify(before))
    desk.chapterFrom('ipad', 1, all => all + '\n' + text(200, 215))
    assert.equal(await merge(page), 'applied')
    await page.keyboard.type(' and quietly')
    const now = await line(page)
    assert.equal(now.before.slice(-20), 'e slowly and quietly')
    assert.ok(now.focused && Math.abs(now.top - before.top) <= 1, JSON.stringify([before, now]))
    await page.context().close()
  })

  test(name + ': a merge lands far from the caret of a very long chapter', async () => {
    const desk = new Desk(), long = Array.from({length:4000}, (_, i) => i % 11 ? `“Line ${i}, and the boats lay still.”` : `*Line ${i}* was **quiet**.`).join('\n\n')
    desk.writeBook('One.', long)
    const page = await open(desk)
    await page.evaluate(chapter => {
      const button = document.createElement('button')
      Object.assign(button.dataset, {action:'open', id:chapter.book, chapter:chapter.id})
      document.body.append(button)
      button.click()
      button.remove()
    }, {book:desk.books.keys().next().value, id:desk.books.values().next().value.chapters[1].id})
    await page.waitForFunction(() => document.querySelector('#editor')?.value.startsWith('*Line 0*'))
    await place(page, 'Line 2003, and the')
    await page.keyboard.type(' small')
    // WebKit takes longer to lay out and scroll this much.
    await rest(page, 2 * minute, 1500)
    const before = await line(page)
    assert.ok(before.focused && before.y > 10_000, JSON.stringify(before))
    desk.chapterFrom('ipad', 2, all => '*New* from the iPad.\n\n' + all.replace('“Line 5, and the boats lay still.”\n\n', '').replace('*Line 22* was **quiet**.', '$&\n\n' + paragraph(3)) + '\n\nThe end.')
    assert.equal(await merge(page), 'applied')
    const now = await line(page), value = () => page.evaluate(() => document.querySelector('#editor').value)
    assert.equal(now.before, before.before)
    assert.ok(now.focused && Math.abs(now.top - before.top) <= 1, JSON.stringify([before, now]))
    const merged = await value()
    assert.ok(merged.startsWith('*New*') && merged.endsWith('The end.') && merged.includes('Line 2003, and the small boats') && !merged.includes('Line 5, '))
    // The caret, the keys and Undo go on in the text that is there now, on the same line of the screen.
    await page.evaluate(() => {
      window.times = []
      addEventListener('keydown', () => { const start = performance.now(); setTimeout(() => { document.body.getBoundingClientRect(); times.push(performance.now() - start) }) }, true)
    })
    const near = async (what, top) => { const {focused, top:at} = await line(page); assert.ok(focused && Math.abs(at - top) <= 60, what + ' ' + JSON.stringify([at, top])) }
    await page.keyboard.press('Enter')
    assert.equal(await value(), merged.replace('and the small boats', 'and the small\n boats'))
    await near('Return', now.top)
    await page.keyboard.press('Backspace')
    assert.equal(await value(), merged)
    await near('Delete', now.top)
    for (let i = 0; i < 4; i++) await page.evaluate(() => document.querySelector('#editor').undo())
    assert.equal(await value(), merged)
    await near('Undo', now.top)
    console.log(name, 'Return and Delete with 8,000 lines, ms:', await page.evaluate(() => times.map(Math.round)))
    // Each line of a long selection goes without asking the browser for the selection again.
    const caret = await page.evaluate(() => {
      const editor = document.querySelector('#editor'), at = editor.selectionStart
      editor.setSelectionRange(at, at + 20_000)
      times.length = 0
      return at
    })
    await page.keyboard.press('Backspace')
    assert.equal(await value(), merged.slice(0, caret) + merged.slice(caret + 20_000))
    const [took] = await page.evaluate(() => times)
    console.log(name, 'deleting 20,000 letters, ms:', Math.round(took))
    assert.ok(took < 1500, took + ' ms')
    await page.evaluate(() => document.querySelector('#editor').undo())
    assert.equal(await value(), merged)
    await page.evaluate(at => document.querySelector('#editor').setSelectionRange(at, at), caret)
    await page.keyboard.type(' white')
    await rest(page, 10 * second)
    assert.equal(desk.chapters()[1], merged.replace('and the small boats', 'and the small white boats'))
    await page.context().close()
  })

  test(name + ': the page is only being read', async () => {
    const desk = new Desk()
    desk.write('2027-01-08', text(0, 120))
    const page = await open(desk), first = () => page.evaluate(() => {
      const el = [...document.querySelectorAll('.ln')].find(l => l.getBoundingClientRect().bottom > 90 && l.textContent.trim())
      return [el.textContent.slice(0, 14), Math.round(el.getBoundingClientRect().top)]
    })
    await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 2500) })
    await rest(page, 4 * second)
    const before = await first()
    desk.dayFrom('iphone', '2027-01-08', all => text(200, 206) + '\n' + all)
    assert.equal(await merge(page), 'applied')
    const now = await first()
    assert.equal(now[0], before[0])
    assert.ok(Math.abs(now[1] - before[1]) <= 1, JSON.stringify([before, now]))
    await page.context().close()
  })
}
