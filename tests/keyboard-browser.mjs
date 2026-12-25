// After npm run build, run node tests/keyboard-browser.mjs with local Playwright.
import assert from 'node:assert/strict'
import test from 'node:test'
import {engine, project, start} from './browser.mjs'

const voyage = () => project('Voyage', [['One', 'First.'], ['Two', 'Second.'], ['Three', 'Third.']])
async function openBook(b, title = 'Voyage') {
  await b.page.click('nav [data-go=library]')
  await b.page.click('.book-row [data-action=open]:has-text("' + title + '")')
  await b.page.waitForSelector('.book #editor')
}
const toEnd = b => b.page.evaluate(() => {
  const ed = document.querySelector('#editor')
  ed.focus()
  ed.setSelectionRange(ed.value.length)
})
const texts = b => b.server.projects[0].chapters.map(c => c.text)

for (const [name, shortcut, want] of [
  ['the next chapter', 'ControlOrMeta+Shift+]', ['First. More.', 'then this Second.', 'Third.']],
  ['a new chapter', 'ControlOrMeta+Enter', ['First. More.', 'then this ', 'Second.', 'Third.']],
]) test('words typed while ' + name + ' opens go into it', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  b.server.delay = 250
  await b.type(' More.')
  await b.key(shortcut)
  await b.type('then this ', 40)
  await b.page.waitForTimeout(600)
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), want)
  await b.close()
})

test('words typed during a move that fails stay in the chapter', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  Object.assign(b.server, {delay:600, fail:true})
  await b.type(' More.')
  await b.key('ControlOrMeta+Shift+]')
  await b.type(' Kept.', 20)
  await b.page.waitForSelector('#modal .recovery')
  assert.equal(await b.text(), 'First. More. Kept.')
  // The writing goes on after the save has been tried again.
  b.server.fail = false
  await b.key('Enter')
  await b.page.waitForFunction(() => !document.querySelector('#modal').open)
  await b.type(' On.', 20)
  assert.equal(await b.text(), 'First. More. Kept. On.')
  await b.close()
})

for (const own of [true, false]) test('words typed while a new chapter cannot be saved go into it after ' + (own ? 'another' : 'an automatic') + ' try', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  Object.assign(b.server, {delay:200, fail:request => request.postDataJSON().chapters?.length > 3})
  await b.type(' More.')
  await b.key('ControlOrMeta+Enter')
  await b.type('Held.', 20)
  await b.page.waitForSelector('#modal .recovery')
  assert.match(await b.page.textContent('#modal .hint'), /“Held\.”/)
  b.server.fail = false
  if (own) await b.key('Enter')
  await b.page.waitForFunction(() => !document.querySelector('#modal').open, null, {timeout:9000})
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['First. More.', 'Held.', 'Second.', 'Third.'])
  await b.close()
})

test('words typed before a conflict are added at the end of the saved version', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  Object.assign(b.server, {delay:200, fail(request) {
    if (request.postDataJSON().chapters?.length !== 4) return false
    // Another tab has saved the same book meanwhile.
    const {id, updatedAt, activity} = b.server.projects[0]
    b.server.projects = [{...voyage(), id, updatedAt, revision:9}]
    b.server.projects[0].chapters[0].text = 'A longer first. More.'
    return {status:409, json:{project:b.server.projects[0], entry:activity}}
  }})
  await b.type(' More.')
  await b.key('ControlOrMeta+Enter')
  await b.type('Held.', 20)
  await b.page.waitForSelector('#modal .recovery')
  b.server.fail = false
  await b.page.click('[data-action=reload-version]')
  await b.page.waitForFunction(() => !document.querySelector('#modal').open)
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['A longer first. More.\n\nHeld.', 'Second.', 'Third.'])
  await b.close()
})

test('words typed while a chapter opens stay in the last one when the writer leaves', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  b.server.delay = 400
  await b.type(' More.')
  await b.key('ControlOrMeta+Enter')
  await b.type(' Held.')
  await b.page.click('nav [data-go=library]')
  await b.page.waitForSelector('#results')
  assert.deepEqual(texts(b), ['First. More. Held.', 'Second.', 'Third.'])
  // Back from the first page of the book leaves it too, and typing can go on.
  await openBook(b)
  await toEnd(b)
  await b.type(' More.')
  await b.key('ControlOrMeta+Enter')
  await b.type(' Held.')
  await b.page.evaluate(() => history.back())
  await b.type(' Late.')
  await b.page.waitForSelector('#results')
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['First. More. Held. More. Held. Late.', 'Second.', 'Third.'])
  // The same with the button, which takes the focus, and with a second try.
  await openBook(b)
  await toEnd(b)
  await b.type(' A')
  await b.page.click('[data-action=append-chapter]')
  await b.page.evaluate(() => history.back())
  await b.type(' B')
  await b.key('ControlOrMeta+Enter')
  await b.page.click('[data-action=append-chapter]')
  await b.type(' C')
  await b.page.waitForSelector('#results')
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['First. More. Held. More. Held. Late. A B C', 'Second.', 'Third.'])
  await b.close()
})

test('a second shortcut, a tab and pasted text reach the new chapter too', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  b.server.delay = 250
  await b.type(' More.')
  await b.key('ControlOrMeta+Enter')
  await b.key('Tab')
  await b.type('New')
  await b.key('ControlOrMeta+Enter')
  await b.page.evaluate(() => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', ' - a\r\n- b 😀')
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}))
  })
  await b.key('Backspace')
  await b.type('wrong word')
  await b.key('Control+Backspace')
  await b.key('Control+Backspace')
  await b.type('.')
  await b.page.waitForTimeout(700)
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['First. More.', '\tNew\n\n - a\n- b .', 'Second.', 'Third.'])
  await b.close()
})

test('words typed after New chapter is pressed go into it', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  b.server.delay = 250
  await b.type(' More.')
  await b.page.focus('[data-action=append-chapter]')
  await b.page.dblclick('[data-action=append-chapter]')
  await b.type('New words', 30)
  await b.page.waitForTimeout(700)
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['First. More.', 'Second.', 'Third.', 'New words'])
  await b.close()
})

test('a paste while a chapter opens keeps its formatting and the credit for moved words', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  await b.type(' Blue *paper boats* sail.')
  await b.page.evaluate(() => {
    const ed = document.querySelector('#editor')
    ed.setSelectionRange(ed.value.indexOf('*'), ed.value.lastIndexOf('*') + 1)
    window.clip = new DataTransfer()
    ed.dispatchEvent(new ClipboardEvent('cut', {clipboardData:window.clip, bubbles:true, cancelable:true}))
  })
  b.server.delay = 250
  await b.key('ControlOrMeta+Shift+]')
  await b.page.evaluate(() => document.activeElement.dispatchEvent(new ClipboardEvent('paste', {clipboardData:window.clip, bubbles:true, cancelable:true})))
  await b.type(' and ')
  await b.page.waitForTimeout(700)
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['First. Blue  sail.', '*paper boats* and Second.', 'Third.'])
  assert.ok(b.server.projects[0].chapters[1].origins.every(([, , kind]) => kind !== 'pasted'), JSON.stringify(b.server.projects[0].chapters[1].origins))
  await b.close()
})

for (const [how, choose] of [
  ['its title is clicked', b => b.page.click('.book h2 button[data-action=open]:has-text("Three")')],
  ['it is clicked in the outline', async b => {
    await b.key('ControlOrMeta+o')
    await toEnd(b)
    await b.type(' More.')
    await b.page.click('.outline-chapters [data-action=open]:has-text("Three")')
  }],
  ['it is chosen in Jump to', async b => {
    await b.key('ControlOrMeta+p')
    await b.type('three')
    await b.key('Enter')
  }],
]) test('words typed while a chapter opens go into it after ' + how, async () => {
  const b = await start({projects:[voyage()], viewport:{width:1700, height:900}})
  await openBook(b)
  await toEnd(b)
  b.server.delay = 500
  await b.type(' More.')
  await choose(b)
  await b.type('then this ')
  await b.page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 'book2')
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.match(texts(b)[2], /then this /)
  assert.equal(await b.focus(), 'editor')
  await b.close()
})

for (const shortcut of ['ControlOrMeta+Shift+]', 'ControlOrMeta+Enter']) {
  test('quitting while a chapter opens saves the words typed meanwhile, ' + shortcut, async () => {
    const b = await start({projects:[voyage()]})
    await openBook(b)
    await toEnd(b)
    b.server.delay = 250
    await b.type(' More.')
    await b.key(shortcut)
    await b.type('then this ')
    assert.equal(await b.page.evaluate(() => window.wordhoard.flush()), true)
    assert.equal(texts(b)[1].slice(0, 10), 'then this ')
    await b.close()
  })

  test('a page closed while a chapter opens keeps the words typed meanwhile, ' + shortcut, async () => {
    const b = await start({projects:[voyage()]})
    b.page.on('dialog', dialog => dialog.accept())
    await openBook(b)
    await toEnd(b)
    b.server.delay = 700
    await b.type(' More.')
    await b.key(shortcut)
    await b.type('then this ')
    // The second time, the new chapter is on its way to the disk.
    if (shortcut.endsWith('Enter')) await b.page.waitForSelector('#editor[aria-readonly=true]')
    await b.page.reload()
    await b.page.waitForSelector('#mast:not([hidden])')
    await b.page.waitForTimeout(900)
    const kept = texts(b).join('\n') + await b.page.evaluate(() => JSON.stringify(localStorage))
    assert.match(kept, /then this /)
    await b.close()
  })

  test('text inserted without a key while a chapter opens is kept in order, ' + shortcut, async () => {
    const b = await start({projects:[voyage()]})
    await openBook(b)
    await toEnd(b)
    b.server.delay = 300
    await b.type(' More.')
    await b.key(shortcut)
    await b.type('one ')
    await b.page.keyboard.insertText('🌊')
    await b.type(' two ')
    await b.page.waitForTimeout(900)
    await b.page.evaluate(() => window.wordhoard.flush())
    assert.equal(texts(b)[0], 'First. More.')
    assert.equal(texts(b)[1].slice(0, 11), 'one 🌊 two ')
    await b.close()
  })
}

test('a paste while a chapter opens keeps its place when the writer goes back', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  b.server.delay = 300
  await b.type(' More.')
  await b.key('ControlOrMeta+Enter')
  await b.type(' a ')
  await b.page.evaluate(() => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'pasted')
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}))
  })
  await b.type(' b')
  await b.page.evaluate(() => history.back())
  await b.type(' c')
  await b.page.waitForSelector('#results')
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['First. More. a pasted b c', 'Second.', 'Third.'])
  await b.close()
})

test('a click on Save leaves the caret where it was', async () => {
  const b = await start({projects:[project('Voyage', [['One', 'First.\n\nLast.']])]})
  await openBook(b)
  await b.page.evaluate(() => {
    const ed = document.querySelector('#editor')
    ed.focus()
    ed.setSelectionRange(6)
  })
  await b.type(' More.')
  await b.page.click('#save')
  await b.type(' On and on.', 10)
  assert.equal(await b.text(), 'First. More. On and on.\n\nLast.')
  await b.close()
})

test('words typed after another page is clicked stay in the page being left', async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  b.server.delay = 400
  await b.type(' More.')
  await b.page.click('nav [data-go=library]')
  await b.type(' Late.')
  await b.page.waitForSelector('#results')
  assert.deepEqual(texts(b), ['First. More. Late.', 'Second.', 'Third.'])
  await b.page.click('#mast [data-go=today]')
  await b.page.waitForSelector('#editor[data-date]')
  await b.type('Today.')
  await b.page.click('nav [data-go=library]')
  await b.type(' Late.')
  await b.page.waitForSelector('#results')
  assert.equal(b.server.entries.at(-1).text, 'Today. Late.')
  await b.close()
})

test('a composition while a chapter opens is not lost', {skip:engine !== 'chromium' && 'needs Chromium'}, async () => {
  const b = await start({projects:[voyage()]})
  await openBook(b)
  await toEnd(b)
  b.server.delay = 300
  const cdp = await b.page.context().newCDPSession(b.page)
  await b.type(' More.')
  await b.key('ControlOrMeta+Shift+]')
  await cdp.send('Input.imeSetComposition', {text:'に', selectionStart:1, selectionEnd:1})
  await b.page.waitForTimeout(500)
  await cdp.send('Input.insertText', {text:'日本'})
  await b.page.waitForFunction(() => document.querySelector('#editor').dataset.chapter === 'book1')
  await b.type('then this ')
  await b.page.evaluate(() => window.wordhoard.flush())
  assert.deepEqual(texts(b), ['First. More.日本', 'then this Second.', 'Third.'])
  await b.close()
})

test('a failed save is said once, and again when it is over', async () => {
  const b = await start()
  await b.page.focus('#editor')
  b.server.fail = true
  await b.said()
  await b.type('Some words')
  await b.page.waitForSelector('#save.error')
  await b.type(' and more')
  await b.page.waitForTimeout(1200)
  const failed = await b.said()
  assert.equal(failed.length, 1)
  assert.match(failed[0], /^Save failed\. Press (Command|Control) S to review\.$/)
  assert.equal(await b.focus(), 'editor')
  b.server.fail = false
  await b.type('.')
  await b.page.waitForTimeout(1000)
  assert.deepEqual(await b.said(), ['Your writing is saved again.'])
  assert.equal(await b.page.textContent('#save-alert'), '')
  await b.close()
})

test('Skip to writing goes to the editor and adds no page to the history', async () => {
  const b = await start()
  const length = () => b.page.evaluate(() => history.length)
  const before = await length()
  await b.page.focus('.skip')
  await b.key('Enter')
  assert.equal(await b.focus(), 'editor')
  assert.equal(await length(), before)
  await b.close()
})

test('Escape and then Tab goes to the tools, and Tab alone still types a tab', async () => {
  const b = await start({projects:[voyage()], viewport:{width:1700, height:900}})
  await openBook(b)
  await toEnd(b)
  const before = await b.text()
  await b.key('Escape')
  await b.key('Tab')
  assert.equal(await b.page.evaluate(() => !!document.activeElement.closest('#dock[role=region][aria-label]')), true)
  assert.equal(await b.text(), before)
  // Someone who only wanted to indent writes on.
  await b.type('Word? ', 10)
  assert.equal(await b.focus(), 'editor')
  assert.equal(await b.text(), before + 'Word? ')
  await b.page.focus('#editor')
  await b.key('Escape')
  await b.type('a')
  await b.key('Tab')
  assert.equal((await b.text()).length, (before + 'Word? ').length + 2)
  // A click in the text, or an outline closed by Escape, starts afresh.
  await b.key('Escape')
  await b.page.click('#editor')
  await b.key('Tab')
  assert.equal(await b.focus(), 'editor')
  await b.key('ControlOrMeta+o')
  await b.page.focus('#editor')
  await b.key('Escape')
  assert.equal(await b.page.locator('.outline').count(), 0)
  await b.key('Tab')
  assert.equal(await b.focus(), 'editor')
  // Escape also leaves focus mode. Then Tab stays with the text.
  await b.key('ControlOrMeta+Shift+Enter')
  await b.key('Escape')
  await b.key('Tab')
  assert.equal(await b.focus(), 'editor')
  await b.close()
})

test('dismissing a prompt goes back to the writing', async () => {
  const b = await start()
  await b.page.click('[data-action=tool-warmup]')
  await b.page.click('#modal button:has-text("Pin")')
  await b.page.focus('[aria-label="Dismiss prompt"]')
  await b.key('Enter')
  assert.equal(await b.focus(), 'editor')
  await b.close()
})

test('Jump to with Find open leaves the caret in the new chapter', async () => {
  const {key, type, page, text, focus, close} = await start({projects:[project('Voyage', [['Harbour', 'The boats.'], ['Ledger', 'Numbers.'], ['Home', 'The end.']])]})
  await page.click('[data-go=library]')
  await page.click('.row[data-action=open]')
  await key('ControlOrMeta+f')
  await type('boats')
  await key('ControlOrMeta+p')
  await type('ledger')
  await key('Enter')
  await page.waitForSelector('#document-find', {state:'detached'})
  await type('x')
  assert.equal(await focus(), 'editor')
  assert.match(await text(), /x/)
  await close()
})

test('Cancelling a replacement preview returns to Find, not to the chapter', async () => {
  const {key, type, page, text, focus, close} = await start({projects:[project('Voyage', [['Harbour', 'The boats.']])]})
  await page.click('[data-go=library]')
  await page.click('.row[data-action=open]')
  await key('ControlOrMeta+f')
  await type('boats')
  await page.click('#find-toggle')
  await page.focus('#replace-book')
  await key('Enter')
  await page.waitForSelector('#changes-apply')
  await key('Escape')
  await type('x')
  assert.equal(await focus(), 'Preview in manuscript…')
  assert.equal(await text(), 'The boats.')
  await close()
})

const earned = {api:{'/api/badges':request => ({json:request.postDataJSON() ?? {earned:{}}})}}

test('Dismissing a badge returns to the writing', async () => {
  const {key, type, page, text, close} = await start(earned)
  await page.waitForTimeout(1500)
  await page.click('#editor')
  await type('Rain all morning.')
  await page.waitForSelector('.earned-card')
  await page.focus('.earned-close')
  await key('Enter')
  await type(' Snow.')
  assert.equal(await text(), 'Rain all morning. Snow.')
  await close()
})
