import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {click, editor, get, openApp, tick} from './app-dom.ts'
import {dateText} from '../src/at-dates.ts'
import {blankEntry, countWords, dailyCount, iso, recordEdit, shift} from '../src/journal.ts'
import {markdown} from '../src/markdown.ts'
import {manuscriptLink, withoutPlaces} from '../src/places.ts'
import {exportPassage, importPassage} from '../src/scenes.ts'
import {manuscript} from '../src/manuscript.ts'
import {exportText} from '../src/transfer.ts'
import type {Project} from '../src/types.ts'

const book = (title: string, more: Partial<Project> = {}): Project => ({id:crypto.randomUUID(), kind:'book', title, archived:false, revision:1, updatedAt:2,
  chapters:[{id:crypto.randomUUID(), title:'One', text:'The ferry left.'}], ...more})
const today = iso(), rows = () => [...document.querySelectorAll('.at-list [role=option]')]
const names = () => rows().map(row => row.firstElementChild?.textContent)
const marked = () => rows().findIndex(row => row.getAttribute('aria-selected') === 'true')
function type(text: string) { for (const letter of text) editor().insertText(letter) }
// Returns whether the page let the browser have the key.
function press(key: string, modifiers: KeyboardEventInit = {}) {
  const ev = new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true, ...modifiers})
  editor().dispatchEvent(ev)
  return !ev.defaultPrevented
}
const toast = () => get('#toast').textContent
const followed = async (link: Element) => { link.dispatchEvent(new window.MouseEvent('click', {bubbles:true, cancelable:true, detail:1, metaKey:true, ctrlKey:!/Mac/.test(navigator.platform)})); await tick(8) }

test('links to days and manuscripts in the app', async t => {
  const lighthouse = book('The Lighthouse *at* [Low] Water', {updatedAt:9}), ferry = book('Ferry Notes'), old = book('Lost Property', {archived:true})
  const script = book('Night Bus', {kind:'script', chapters:[{id:crypto.randomUUID(), title:'', text:'INT. BUS\n\n'}]})
  const yesterday = shift(today, -1), past = shift(today, -3)
  Object.assign(globalThis, {scrollBy() {}})
  // Happy DOM keeps no session history.
  const states: unknown[] = []
  let at = -1
  Object.assign(window.history, {
    pushState(state: unknown) { states.splice(++at, Infinity, state) },
    replaceState(state: unknown) { states[at = Math.max(at, 0)] = state },
    back() { const ev = new Event('popstate'); Object.assign(ev, {state:states[--at]}); window.dispatchEvent(ev) },
  })
  await openApp(t, [{...blankEntry(today), text:'Rain.', revision:1},
    {...blankEntry(past), text:`Saw @${dateText(yesterday)} and [the light](wordhoard:manuscript/${lighthouse.id}). \`@${dateText(yesterday)}\``, revision:1}],
    [lighthouse, ferry, old, script])
  let ed = editor()
  const fresh = (text = 'Rain.') => { editor().value = text; editor().setSelectionRange(text.length) }

  await t.test('an @ at the start of a word offers days and the latest manuscripts, and takes no key', () => {
    type(' @')
    assert.deepEqual(names(), ['Today', 'Tomorrow', 'Yesterday', lighthouse.title, 'Ferry Notes', 'Night Bus'])
    assert.equal(marked(), -1)
    assert.equal(ed.getAttribute('aria-activedescendant'), null)
    assert.equal(press('Enter'), true)
    assert.equal(rows().length, 6)
    type('\n')
    assert.equal(rows().length, 0)
    assert.equal(ed.value, 'Rain. @\n')
  })

  await t.test('addresses, names, times and unfinished words keep every letter and Return', () => {
    for (const text of ['write to mara@example.com', 'thanks @tom', 'thanks @sam', 'at @ 5', 'at @5', 'at @5pm', 'at @17:30', 'two @@', 'a @. b', 'meet @today ', 'ask @tom about it']) {
      fresh('')
      type(text)
      assert.equal(ed.value, text)
      assert.equal(press('Enter'), true, text)
      assert.equal(marked(), -1, text)
    }
    fresh('')
    type('mara@')
    assert.equal(rows().length, 0)
  })

  await t.test('Return, Tab and a click choose, and Undo gives back what was typed', () => {
    fresh()
    type(' @tomorrow')
    assert.equal(marked(), 0)
    assert.equal(press('Enter'), false)
    assert.equal(ed.value, `Rain. @${dateText(shift(today, 1))}`)
    assert.equal(ed.selectionStart, ed.value.length)
    assert.equal(rows().length, 0)
    assert.equal(ed.querySelector('.link')?.getAttribute('data-day'), shift(today, 1))
    ed.undo()
    assert.equal(ed.value, 'Rain. @tomorrow')

    fresh()
    type(' @tom')
    assert.equal(marked(), -1)
    assert.equal(press('Tab'), false)
    assert.equal(ed.value, `Rain. @${dateText(shift(today, 1))}`)

    fresh()
    type(' @')
    assert.equal(press('ArrowDown'), false)
    assert.equal(press('ArrowDown'), false)
    assert.equal(ed.getAttribute('aria-activedescendant'), rows()[1]?.id)
    assert.equal(press('ArrowUp'), false)
    assert.equal(press('Enter'), false)
    assert.equal(ed.value, `Rain. @${dateText(today)}`)

    fresh()
    type(' @ferry')
    rows()[0]?.dispatchEvent(new window.MouseEvent('click', {bubbles:true}))
    assert.equal(ed.value, `Rain. [Ferry Notes](wordhoard:manuscript/${ferry.id})`)
  })

  await t.test('a full date typed by hand is a link already, so Return is a new line and its words stay', () => {
    fresh()
    type(` @${dateText(past)}`)
    assert.deepEqual(names(), [])
    assert.equal(press('Enter'), true)
    for (const text of ['@2026-12-31', '@31 December 2026', '@dec 31, 2026']) {
      fresh()
      type(' ' + text)
      assert.equal(marked(), -1, text)
      assert.equal(press('Enter'), true, text)
      assert.equal(ed.querySelector<HTMLElement>('.link')?.dataset.day, '2026-12-31', text)
    }
    // The long form is still there for whoever wants it.
    assert.equal(press('Tab'), false)
    assert.equal(ed.value, `Rain. @${dateText('2026-12-31')}`)
  })

  await t.test('a name after an @ keeps its Return, even when a title or a day begins like it', () => {
    for (const text of ['Dinner with @ferr', 'thanks @ferry', 'thanks @frid']) {
      fresh('')
      type(text)
      assert.ok(rows().length, text)
      assert.equal(marked(), -1, text)
      assert.equal(press('Enter'), true, text)
      assert.equal(ed.value, text)
    }
    for (const text of ['@ferry n', '@ferry notes', '@tomor', '@friday']) {
      fresh('')
      type(text)
      assert.equal(marked(), 0, text)
    }
  })

  await t.test('the list listens to the document only while it is open', () => {
    fresh()
    let listens = false
    const {addEventListener, removeEventListener} = document
    document.addEventListener = function (this: Document, ...args: unknown[]) { if (args[0] === 'selectionchange') listens = true; return Reflect.apply(addEventListener, this, args) }
    document.removeEventListener = function (this: Document, ...args: unknown[]) { if (args[0] === 'selectionchange') listens = false; return Reflect.apply(removeEventListener, this, args) }
    try {
      type(' @tom')
      assert.equal(listens, true)
      press('Escape')
      assert.equal(listens, false)
    } finally { Object.assign(document, {addEventListener, removeEventListener}) }
  })

  await t.test('Escape closes the list and nothing else, for as long as the word goes on', () => {
    fresh()
    type(' @fri')
    assert.equal(press('Escape'), false)
    assert.equal(rows().length, 0)
    type('day')
    assert.equal(rows().length, 0)
    assert.equal(press('Escape'), true)
    assert.equal(ed.value, 'Rain. @friday')
  })

  await t.test('Backspace brings the list back, and moving the caret closes it', async () => {
    fresh()
    type(' @ferx')
    assert.equal(rows().length, 0)
    // Happy DOM deletes nothing itself, as the browser would here.
    const {focusNode} = document.getSelection() ?? {}
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
    assert.ok(focusNode instanceof Text)
    focusNode.data = focusNode.data.slice(0, -1)
    document.getSelection()?.collapse(focusNode, focusNode.data.length)
    ed.dispatchEvent(new InputEvent('input', {inputType:'deleteContentBackward', bubbles:true}))
    assert.deepEqual(names(), ['Ferry Notes'])
    ed.setSelectionRange(0)
    document.dispatchEvent(new Event('selectionchange'))
    await tick()
    assert.equal(rows().length, 0)
  })

  await t.test('no list in code, in an address or while an input method composes', () => {
    for (const text of ['```\n', '`', '`let x = ', '[see](https://example.com/ ', '    indented\n    ']) {
      fresh(text)
      type('@')
      if (!text.startsWith('[')) assert.equal(rows().length, 0, text)
    }
    fresh('[see](https://example.com/')
    type('@')
    assert.equal(rows().length, 0)
    fresh()
    type(' @')
    ed.dispatchEvent(new window.CompositionEvent('compositionstart', {bubbles:true}))
    assert.equal(rows().length, 0)
    ed.dispatchEvent(new window.CompositionEvent('compositionend', {bubbles:true, data:''}))
  })

  await t.test('titles are escaped, an archived one says so, and Backspace takes only the link away', () => {
    fresh()
    type(' @the light')
    press('Enter')
    const link = `[The Lighthouse \\*at\\* \\[Low\\] Water](wordhoard:manuscript/${lighthouse.id})`
    assert.equal(ed.value, 'Rain. ' + link)
    const drawn = ed.querySelector<HTMLElement>('.link')
    assert.equal(drawn?.dataset.manuscript, lighthouse.id)
    assert.equal([...drawn?.childNodes ?? []].filter(n => !(n instanceof HTMLElement)).map(n => n.textContent).join(''), lighthouse.title)
    assert.equal(ed.querySelector('.url')?.textContent, '(manuscript)')
    assert.equal(countWords(ed.value), countWords('Rain. ' + lighthouse.title))
    const back = () => ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
    back()
    assert.equal(ed.value, 'Rain. The Lighthouse \\*at\\* \\[Low\\] Water')
    ed.undo()
    assert.equal(ed.value, 'Rain. ' + link)
    // Nothing is left of a link once its last letter has gone.
    fresh(`Rain. [L](wordhoard:manuscript/${old.id})`)
    ed.setSelectionRange('Rain. [L'.length)
    back()
    assert.equal(ed.value, 'Rain. ')

    // The same when the letters go together, by selection or by word.
    fresh('')
    ed.insertText(`Rain. [Lost Property](wordhoard:manuscript/${old.id}) now`)
    ed.setSelectionRange(7, 20)
    back()
    assert.equal(ed.value, 'Rain.  now')
    // Beside a bold or italic title, the caret stands after its closing mark.
    for (const mark of ['*', '**']) {
      fresh(`Rain. ${mark}[Lost Property](wordhoard:manuscript/${old.id})${mark}`)
      back()
      assert.equal(ed.value, `Rain. ${mark}Lost Property${mark}`)
    }
    // A bracket or star at the end of a title goes with the mark before it.
    const tail = `](wordhoard:manuscript/${old.id})`
    for (const [title, left] of [['Notes \\[old\\]', 'Notes \\[old'], ['One\\*', 'One'], ['A\\\\', 'A']] as const) {
      fresh(`Rain. [${title}${tail}`)
      const at = `Rain. [${title}`.length
      ed.setSelectionRange(at)
      back()
      assert.equal(ed.value, `Rain. [${left}${tail}`)
      ed.undo()
      assert.equal(ed.value, `Rain. [${title}${tail}`)
      ed.setSelectionRange(at - 1, at)
      back()
      assert.equal(ed.value, `Rain. [${left}${tail}`)
    }
    // A whole title in a quotation goes with its marks.
    for (const mark of ['', '*', '**']) {
      const whole = `> ${mark}[Lost]${tail.slice(1)}${mark}`, from = whole.indexOf('Lost')
      fresh(`${whole} and more`)
      ed.setSelectionRange(from, from + 4)
      back()
      assert.doesNotMatch(ed.value, /wordhoard/, mark)
      assert.match(ed.value, /^> \**\s*and more$/)
    }
    // Only the address is marked.
    const whole = `Rain. [Lost Property](wordhoard:manuscript/${old.id})`
    fresh(whole)
    ed.setSelectionRange(20, whole.length)
    back()
    assert.equal(ed.value, 'Rain. Lost Property')

    fresh()
    type(' @lost')
    assert.equal(rows()[0]?.textContent, 'Lost PropertyArchived')
  })

  await t.test('a future day stays closed, a missing manuscript says so', async () => {
    fresh(`@${dateText(shift(today, 40))} [gone](wordhoard:manuscript/${crypto.randomUUID()})`)
    const [day, gone] = ed.querySelectorAll('.link')
    assert.ok(day && gone)
    await followed(day)
    assert.equal(editor(), ed)
    assert.match(toast() ?? '', /^There’s no page yet for /)
    await followed(gone)
    assert.equal(editor(), ed)
    assert.equal(toast(), 'This manuscript isn’t in your Library.')
    fresh(`@${dateText(today)}`)
    await followed(ed.querySelector('.link')!)
    assert.equal(toast(), 'This link goes to the page you’re on.')
  })

  await t.test('a plain click opens a link and leaves the caret, and no other click does', async () => {
    const opened: string[] = []
    Object.assign(Object.getPrototypeOf(document.createElement('a')), {click(this: HTMLAnchorElement) { opened.push(this.href + ' ' + this.target) }})
    const words = `Rain. @${dateText(past)} and [a page](https://example.org/a) [b](javascript:alert) more`
    fresh(words)
    ed.setSelectionRange(3)
    const send = (target: Element, type: string, more: MouseEventInit = {}) =>
      target.dispatchEvent(new window.MouseEvent(type, {bubbles:true, cancelable:true, detail:1, ...more}))
    const press = (target: Element, more: MouseEventInit = {}) => { for (const type of ['mousedown', 'mouseup', 'click']) send(target, type, more) }
    const [day, page] = ed.querySelectorAll('.link'), address = ed.querySelector('.url'), line = ed.firstElementChild
    assert.ok(day && page && address && line)
    assert.equal(ed.querySelectorAll('.link').length, 2)
    for (const more of [{shiftKey:true}, {altKey:true}, {button:1}, {detail:2}]) press(page, more)
    press(address)
    press(line)
    assert.deepEqual(opened, [])
    // A selection that ends on the link, and one that began there
    ed.setSelectionRange(0, 30)
    send(page, 'click')
    send(page, 'mousedown')
    ed.setSelectionRange(10, 30)
    send(page, 'mouseup', {clientX:60})
    send(page, 'click', {clientX:60})
    assert.deepEqual(opened, [])
    await new Promise(resolve => setTimeout(resolve))

    ed.setSelectionRange(3)
    send(page, 'mousedown')
    // The browser puts its caret in the link until the button is up.
    document.getSelection()?.collapse(page.firstChild, 2)
    document.dispatchEvent(new Event('selectionchange'))
    send(page, 'mouseup')
    send(page, 'click')
    assert.deepEqual(opened, ['https://example.org/a _blank'])
    assert.equal(ed.selectionStart, 3)
    assert.equal(ed.selectionEnd, 3)
    ed.insertText('X')
    assert.equal(ed.value, words.slice(0, 3) + 'X' + words.slice(3))
    assert.equal(editor(), ed)

    press(ed.querySelector('.link')!)
    await tick(8)
    assert.match(get('.write>article').textContent ?? '', /^Saw/)
    await click('.go-back button')
    await tick(8)
    ed = editor()
    assert.equal(ed.value, words.slice(0, 3) + 'X' + words.slice(3))
  })

  await t.test('⌥Return opens the link at the caret, and the page leads back', async () => {
    fresh('')
    ed.insertText(`Rain. @${dateText(past)} and more`)
    ed.setSelectionRange(9)
    assert.equal(press('Enter', {altKey:true}), false)
    await tick(8)
    assert.equal(document.querySelector('#editor'), null)
    const article = get('.write>article')
    // Its words are what they were, and the one in code is no link.
    assert.equal(article.textContent?.trim(), `Saw @${dateText(yesterday)} and the light. @${dateText(yesterday)}`)
    assert.equal(article.querySelectorAll('.link').length, 2)
    assert.equal(article.querySelectorAll('a').length, 0)
    assert.equal(get('.go-back').textContent, 'Back to today')
    // An empty day has its own quiet answer.
    get('.write>article .link').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}))
    await tick(8)
    assert.equal(get('.write>article').textContent, 'No journal entry for this day.')
    await click('.go-back button')
    await tick(8)
    assert.match(get('.write>article').textContent ?? '', /^Saw/)
    await click('.go-back button')
    await tick(8)
    assert.equal(editor().value, `Rain. @${dateText(past)} and more`)
    assert.equal(editor().selectionStart, 9)
    assert.equal(document.querySelector('.go-back'), null)
  })

  await t.test('a manuscript opens under its new name, and says when it is archived', async () => {
    editor().value = `[Old name](wordhoard:manuscript/${old.id})`
    await followed(get('#editor .link'))
    assert.equal(get('.heading-wrap').textContent?.trim(), 'Lost Property')
    assert.match(toast() ?? '', /archived/)
    assert.equal(get('.go-back').textContent, 'Back to today')
    // Typing on the page means the writer is staying.
    editor().insertText('x')
    assert.equal(document.querySelector('.go-back'), null)
  })

  await t.test('undo goes on after a link and the way back', async () => {
    const link = `[Lost Property](wordhoard:manuscript/${old.id})`, typed = `See ${link}. Later.`
    const back = async () => { await click('.go-back button'); await tick(8) }
    await click('[data-go=library]')
    await click('[data-go=today]')
    await tick(5)
    editor().value = ''
    editor().insertText(typed)
    await followed(get('#editor .link'))
    editor().insertText('Kept. ')
    // It isn’t the undo of the page before.
    editor().undo()
    assert.equal(editor().value, 'xThe ferry left.')
    editor().undo()
    assert.equal(editor().value, 'xThe ferry left.')
    editor().redo()
    // Typing took the button away, so go back through the menu.
    await click('[data-go=today]')
    await tick(8)
    assert.equal(editor().value, typed)
    editor().undo()
    assert.equal(editor().value, '')
    editor().redo()
    assert.equal(editor().value, typed)
    // Over a page that can’t be edited, and back again with the button.
    editor().value = `@${dateText(past)}`
    editor().insertText('Rain. ')
    await followed(get('#editor .link'))
    await back()
    editor().undo()
    assert.equal(editor().value, `@${dateText(past)}`)
    editor().redo()
    assert.equal(editor().value, `Rain. @${dateText(past)}`)
    // Any other way off the page still begins anew.
    await click('[data-go=library]')
    await tick(5)
    await click('[data-go=today]')
    await tick(5)
    editor().undo()
    assert.equal(editor().value, `Rain. @${dateText(past)}`)
  })

  await t.test('a script has neither', async () => {
    await click('[data-go=library]')
    await click(`[data-action=open][data-id="${script.id}"]`)
    await tick(5)
    editor().setSelectionRange(editor().value.length)
    type('@')
    assert.equal(rows().length, 0)
    type(dateText(past))
    assert.equal(editor().querySelector('.link'), null)
  })
})

test('two manuscripts with one title can be told apart, and quotes in a title are found as typed', async () => {
  const {atRows} = await import('../src/at-list.ts')
  const at = (updatedAt: number, title = 'Lost Property') => ({id:crypto.randomUUID(), title, archived:false, updatedAt})
  const [a, b, c] = atRows('lost', today, [at(Date.parse('2026-11-16T09:05')), at(Date.parse('2026-12-03T14:30')), at(1, 'Lost Keys')])
  assert.match(a?.detail ?? '', /^Last changed 3 Dec 2026\D+14:30$/)
  assert.match(b?.detail ?? '', /^Last changed 16 Nov 2026\D+09:05$/)
  assert.equal(c?.detail, 'Manuscript')
  assert.notEqual(a?.text, b?.text)
  assert.equal(atRows('“qu', today, [at(1, '"Quiet" Water')]).length, 1)
})

test('no title reads as Markdown, with its link or without', () => {
  for (const title of ['1. Winter', '2) Winter', '# One', '- Rain', '+ Rain', '---', '^1', '[^1]', '***', '> Quiet', '1984', 'a | b']) {
    const link = manuscriptLink(title, 'a-1')
    assert.ok(link)
    const page = document.createElement('div')
    page.innerHTML = markdown(link, {places:true})
    assert.equal(page.querySelector('.link')?.textContent, title)
    assert.equal(page.textContent?.trim(), title)
    page.innerHTML = markdown(withoutPlaces(link))
    assert.equal(page.textContent?.trim(), title)
    assert.equal(page.querySelector('h1,li,hr,sup,blockquote'), null, title)
  }
})

test('a chosen day counts like the words it stands for', () => {
  const entry = blankEntry('2026-12-26')
  let text = ''
  for (const letter of 'See @dec 31') { const at = text.length; text += letter; recordEdit(entry, text, 1000 + at, 1000 + at - 1, 'insertText', letter, {start:at, end:at}); entry.text = text }
  assert.equal(dailyCount(entry), 3)
  text = 'See @December 31, 2026'
  recordEdit(entry, text, 3000, 2900, 'insertReplacementText', '@December 31, 2026', {start:4, end:11, internal:false})
  assert.equal(dailyCount(entry), 4)
})

test('nothing private leaves the app, and older pages read as the words', async () => {
  const id = crypto.randomUUID(), link = manuscriptLink('Rain & [Low] *Water*', id)
  assert.ok(link)
  const text = `See ${link}, @December 31, 2026 and [a page](https://example.com).`
  const words = 'See Rain & [Low] *Water*, @December 31, 2026 and a page.'
  const page = document.createElement('div')
  page.innerHTML = markdown(text)
  assert.equal(page.textContent?.trim(), words)
  assert.deepEqual([...page.querySelectorAll('a')].map(a => a.getAttribute('href')), ['https://example.com'])
  assert.doesNotMatch(page.innerHTML, /wordhoard|data-/)
  const project = book('Ferry', {chapters:[{id:crypto.randomUUID(), title:'One', text}, {id:crypto.randomUUID(), title:'', text}]})
  const entry = {...blankEntry('2026-12-26'), text}
  for (const out of [exportPassage(text), manuscript(project), exportText([entry])]) {
    assert.doesNotMatch(out, /wordhoard:manuscript/)
    assert.match(out, /Rain/)
    assert.match(out, /https:\/\/example\.com/)
  }
  assert.equal(importPassage(exportPassage(text)), withoutPlaces(text))
  assert.equal(manuscriptLink('  ', id), undefined)
  assert.equal(manuscriptLink('x', 'a)(b'), undefined)
  // Only the exact form of an address is one.
  page.innerHTML = markdown('[x](wordhoard:manuscript/a?b) [y](wordhoard:day/1)', {places:true})
  assert.equal(page.querySelector('.link'), null)
})

test('a title link is only its words in every kind of file', async () => {
  const {everyExport, story} = await import('./every-export.ts')
  const link = (title: string) => manuscriptLink(title, 'b-2')
  const book = story(`We read ${link('Low & "High" [Water]')} aloud.\n\n${link('1. Winter')}\n\n*${link('Lost Property')}* on @December 31, 2026.`)
  const {markdown, xml, text} = await everyExport(book)
  for (const [name, out] of Object.entries({markdown, ...xml, ...text})) assert.doesNotMatch(out ?? '', /wordhoard:manuscript/, name)
  for (const [name, out] of Object.entries(text)) {
    const words = out.replace(/[“”]/g, '"').replace(/\s+/g, ' ')
    for (const part of ['Low & "High" [Water] aloud.', '1. Winter', 'Lost Property on @December 31, 2026.']) assert.ok(words.includes(part), name + ': ' + words)
  }
})

test('the PDF and Word document of a journal entry hold the words of a link too', async () => {
  const {readEntry} = await import('../src/book-content.ts'), {bookPdf} = await import('../src/book-pdf.ts'), {entryDocx} = await import('../src/docx.ts')
  const {load, readPdf, readZip} = await import('./pdf-text.ts')
  const text = `\t*"Read ${manuscriptLink('The *Low* Water', 'b-2')},"* she said.\n\n\tNot on @December 31, 2026.`
  const pages = readPdf((await bookPdf(readEntry('Saturday', 'Rain', text, 'en-US'), {plain:true, size:'letter', load})).file).pages
  assert.deepEqual(pages.map(p => p.lines.map(l => l.text)), [['Saturday', 'Rain', '“Read The *Low* Water,” she said.', 'Not on @December 31, 2026.']])
  const word = readZip(entryDocx({title:'Rain', date:'Saturday', text}, 'US Letter')).files.get('word/document.xml') ?? ''
  assert.doesNotMatch(word, /wordhoard|Courier/)
  assert.match(word.replace(/<[^>]+>/g, ''), /“Read The \*Low\* Water,” she said\..*Not on @December 31, 2026\./)
})
