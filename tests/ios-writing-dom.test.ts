import assert from 'node:assert/strict'
import test from 'node:test'
import {files, installHost, messages, native, written} from './ios-host.ts'
import {blankEntry, fullDate, iso, shift} from '../src/journal.ts'
import type {Editor} from '../src/editor.ts'
import type {Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

test('writing on an iPhone', async t => {
  installHost()
  const today = iso(), yesterday = shift(today, -1), sameMonth = yesterday.slice(0, 7) === today.slice(0, 7)
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const
  const chapter = (i: 0 | 1 | 2, text: string) => ({id:ids[i], title:['One', 'Two', 'Three'][i] ?? '', text, written:0})
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:1, updatedAt:1,
    chapters:[chapter(0, 'Alpha.'), chapter(1, 'Beta.'), chapter(2, 'Gamma.')]}
  Object.defineProperty(globalThis, 'scrollBy', {value: () => {}, configurable: true})
  const {books, days} = await openApp(t, [
    {...blankEntry(today), text:'Rain.', goal:3, revision:1}, {...blankEntry(yesterday), text:'Sun.', revision:1},
  ], [book], run => { queueMicrotask(run); return 0 })
  const command = async (name: string) => { window.wordhoard?.command?.(name); await tick() }
  const state = () => messages.findLast(m => m.action === 'state')
  const blur = () => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() }
  const saved = (i: number) => books.get(book.id)?.chapters[i]?.text
  const openBook = async (i: 0 | 1 | 2) => {
    window.wordhoard?.open?.({project:book.id, chapter:ids[i]})
    await tick(6)
  }
  const textarea = () => get<HTMLTextAreaElement>('#held-text')
  const hold = (text: string) => {
    textarea().value += text
    textarea().dispatchEvent(new InputEvent('input', {inputType:'insertText', data:text, bubbles:true}))
  }
  const request = globalThis.fetch
  // Saves wait until released, as they do on a slow device.
  function pause(ok = true) {
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    globalThis.fetch = async (url, init) => {
      if (init?.method !== 'PUT') return request(url, init)
      await gate
      return ok ? request(url, init) : Response.json({error:'The disk is full.'}, {status:500})
    }
    return () => release()
  }

  await t.test('the keyboard never opens by itself', async () => {
    assert.ok(document.activeElement !== editor())
    // Before any dialog, and again after one that gave the keyboard back.
    const remind = async () => {
      native({kind:'today'})
      await tick(4)
      assert.ok(document.activeElement !== editor())
    }
    await remind()
    editor().focus()
    await click('[data-action=more]')
    await click('[data-action=close]')
    assert.ok(document.activeElement === editor())
    blur()
    await remind()
    // A touch that turns into a scroll never clicks.
    editor().focus()
    editor().dispatchEvent(new window.Event('pointerdown', {bubbles:true}))
    editor().dispatchEvent(new window.Event('pointercancel', {bubbles:true}))
    blur()
    await remind()
    await click('[data-go=library]')
    await click('[data-go=today]')
    assert.ok(document.activeElement !== editor())
    await click('[data-action=more]')
    await click('[data-action=close]')
    assert.ok(document.activeElement !== editor())
    native({kind:'today'})
    await tick(4)
    assert.ok(document.activeElement !== editor())
    editor().focus()
    await click('[data-action=more]')
    await click('[data-action=close]')
    assert.ok(document.activeElement === editor())
    blur()
    await command('next-chapter')
    assert.notEqual(document.activeElement?.id, 'held-text')
  })

  await t.test('closing a badge keeps the keyboard and the caret', async () => {
    const {celebrate} = await import('../src/celebrate.ts')
    const media = globalThis.matchMedia
    const still = (value: unknown) => Object.defineProperty(globalThis, 'matchMedia', {value, configurable:true})
    still(() => ({matches:true})) // Reduced motion, so no confetti.
    const badge = {id:0, key:'nest', name:'The nest', desc:'Write your first words.', earned:true} as Parameters<typeof celebrate>[0][number]
    const dismiss = async () => {
      get('.earned-close').dispatchEvent(new Event('pointerdown', {bubbles:true}))
      blur() // iOS does this before the click arrives.
      await click('.earned-close')
      get('.earned-card').remove()
    }
    editor().focus()
    editor().setSelectionRange(2)
    celebrate([badge], () => {})
    await dismiss()
    assert.ok(document.activeElement === editor())
    assert.equal(editor().selectionStart, 2)
    blur()
    celebrate([badge], () => {})
    await dismiss()
    assert.ok(document.activeElement !== editor())
    still(media)
  })
  await t.test('after a turn the page brings the caret back, also if iOS moves it late', () => {
    const ed = editor(), old = {scrollBy, setTimeout, clearTimeout}, width = window.innerWidth
    const set = (name: keyof typeof old, value: unknown) => Object.defineProperty(globalThis, name, {value, configurable:true})
    let hidden = 0, moves = 0, last = 0
    const waiting = new Map<number, [() => void, number]>()
    set('scrollBy', () => { moves++; hidden = -300 })
    set('setTimeout', (run: () => void, ms: number) => { waiting.set(++last, [run, ms]); return last })
    set('clearTimeout', (id: number) => { waiting.delete(id) })
    Object.defineProperty(ed, 'caretRect', {value: () => new window.DOMRect(0, window.innerHeight + hidden, 1, 20), configurable:true})
    // How often the page moved, with the caret under the keyboard again.
    const after = (ms: number) => {
      moves = 0
      hidden = 100
      const [id, timer] = [...waiting].find(([, timer]) => timer[1] === ms) ?? []
      waiting.delete(id ?? 0)
      timer?.[0]()
      return moves
    }
    const turn = (to: number) => {
      Object.defineProperty(window, 'innerWidth', {value: to, configurable:true})
      window.dispatchEvent(new Event('resize'))
    }
    ed.focus()
    turn(width + 200)
    assert.deepEqual([after(400), after(1000)], [1, 1])
    // The writer's own scrolling is left alone.
    turn(width)
    assert.equal(after(400), 1)
    ed.dispatchEvent(new window.Event('pointerdown', {bubbles:true}))
    assert.equal(after(1000), 0)
    Reflect.deleteProperty(ed, 'caretRect')
    for (const name of ['scrollBy', 'setTimeout', 'clearTimeout'] as const) set(name, old[name])
    blur()
  })
  await t.test('one line stands in for the row of days', async () => {
    assert.equal(!!document.querySelector('.days'), false)
    const month = new Intl.DateTimeFormat('en-US', {month:'long'}).format(new Date(today + 'T12:00'))
    // The line below counts the days, so this one doesn't count them again.
    assert.equal(get('.month-nav .month-title').textContent, month)
    assert.match(get('#writing-days').textContent ?? '', new RegExp(`${sameMonth ? '2 days' : '1 day'} this month`))
    await click('.month-nav .month-title')
    assert.ok(get('#modal').hasAttribute('open'))
    await click('[data-action=close]')
  })

  await t.test('the bar hears about the page, and only when it changes', async () => {
    assert.equal(state()?.count, true)
    editor().focus()
    editor().setSelectionRange(editor().value.length)
    editor().insertText(' And')
    await tick()
    const now = state()
    assert.deepEqual([now?.page, now?.editing, now?.canUndo, now?.canRedo, now?.bold, now?.dialog], ['write', true, true, false, false, false])
    assert.equal(now?.goal, 3)
    const count = messages.filter(m => m.action === 'state').length
    document.dispatchEvent(new window.Event('selectionchange'))
    await tick()
    assert.equal(messages.filter(m => m.action === 'state').length, count)
    await command('undo')
    assert.equal(editor().value, 'Rain.')
    assert.equal(state()?.canRedo, true)
    await command('redo')
    assert.equal(editor().value, 'Rain. And')
  })

  await t.test('formatting commands edit the page like their keys', async () => {
    const ed: Editor = editor(), text: string = ed.value
    ed.setSelectionRange(0, 4)
    await command('bold')
    assert.equal(ed.value, '**Rain**. And')
    assert.equal(state()?.bold, true)
    await command('bold')
    await command('italic')
    assert.equal(ed.value, '*Rain*. And')
    await command('italic')
    assert.equal(ed.value, text)
    ed.setSelectionRange(2)
    for (const marker of ['# ', '## ', '### ', '']) {
      await command('heading')
      assert.equal(ed.value, marker + text)
      assert.equal(ed.selectionStart, marker.length + 2)
    }
    await command('quote')
    assert.equal(ed.value, '> ' + text)
    await command('quote')
    assert.equal(ed.value, text)
    ed.setSelectionRange(editor().value.length)
    await command('link')
    assert.equal(get('#toast').textContent, 'Select the words to link first.')
    await command('open-link')
    assert.equal(get('#toast').textContent, 'Put the cursor in a link first.')
    assert.equal(ed.value, text)
    await command('scene')
    assert.match(ed.value, /^Rain\. And\n---\n/)
    for (let i = 0; i < 5 && editor().value !== text; i++) await command('undo')
    assert.equal(ed.value, text)
  })

  await t.test('commands wait for a dialog, except the one that closes it', async () => {
    const text = editor().value
    await command('versions')
    assert.ok(get('#modal').hasAttribute('open'))
    await command('bold')
    await command('today')
    assert.equal(editor().value, text)
    await command('dismiss')
    assert.equal(get('#modal').hasAttribute('open'), false)
    await command('hide-keyboard')
    assert.ok(document.activeElement !== editor())
    await command('no-such-command')
  })

  await t.test('reaching the goal is a tap, not a message, while the keyboard is up', async () => {
    native({kind:'keyboard', visible:'yes'})
    assert.equal(document.documentElement.dataset.keyboard, 'up')
    get('#toast').textContent = ''
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(ed.value.length)
    const before = messages.filter(m => m.action === 'haptic').length
    // Typed one key at a time, so every word counts.
    for (const key of ' then wind came down hard') ed.insertText(key)
    await tick()
    assert.equal(messages.filter(m => m.action === 'haptic').length, before + 1)
    assert.equal(get('#toast').textContent, '')
    native({kind:'keyboard', visible:'no'})
    assert.equal(document.documentElement.dataset.keyboard, undefined)
  })

  await t.test('words typed while a chapter opens go to that chapter', async () => {
    await openBook(0)
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(ed.value.length)
    ed.insertText(' Edited.')
    const release = pause()
    window.wordhoard?.command?.('next-chapter')
    // At once, or iOS closes the keyboard.
    assert.ok(document.activeElement === textarea())
    hold('Bet')
    hold('ween ')
    assert.ok(written().some(d => d.loose && (d.entry as {text: string}).text === 'Between '))
    assert.equal(ed.value, 'Alpha. Edited.')
    release()
    await tick(8)
    globalThis.fetch = request
    assert.match(editor().value, /Between /)
    assert.match(editor().value, /Beta\./)
    assert.ok(document.activeElement === editor())
    assert.equal(textarea().value, '')
    assert.ok(!written().some(d => d.loose))
    assert.equal(await window.wordhoard?.flush(), true)
    assert.equal(saved(0), 'Alpha. Edited.')
    assert.equal(saved(1)?.replace('Between ', ''), 'Beta.')
    assert.equal(files.size, 0)
  })

  await t.test('the bar leaves the last chapter alone while the next one opens', async () => {
    await openBook(0)
    const ed = editor(), before = ed.value
    ed.focus()
    ed.setSelectionRange(before.length)
    ed.insertText(' Dear words.')
    await tick()
    assert.equal(state()?.canUndo, true)
    const release = pause()
    window.wordhoard?.command?.('next-chapter')
    hold('Oops ')
    await tick()
    assert.deepEqual([state()?.editing, state()?.canUndo, state()?.canRedo], [true, false, false])
    for (const name of ['undo', 'redo', 'scene', 'italic', 'bold']) await command(name)
    assert.equal(ed.value, before + ' Dear words.')
    release()
    await tick(8)
    globalThis.fetch = request
    // The next chapter has the words, and its own undo.
    assert.match(editor().value, /Oops /)
    await command('undo')
    assert.doesNotMatch(editor().value, /Oops /)
    assert.equal(await window.wordhoard?.flush(), true)
    assert.equal(saved(0), before + ' Dear words.')
    await openBook(0)
    editor().setSelectionRange(0, editor().value.length)
    editor().insertText(before)
    assert.equal(await window.wordhoard?.flush(), true)
  })

  await t.test('a word being composed is safe before the page has it', async () => {
    const ed = editor(), text = ed.value, loose = () => written().filter(d => d.loose).map(d => (d.entry as {text: string}).text)
    const compose = (type: string, data: string) => ed.dispatchEvent(Object.assign(new window.Event(type, {bubbles:true}), {data}))
    ed.focus()
    ed.setSelectionRange(text.length)
    compose('compositionstart', '')
    compose('compositionupdate', 'に')
    compose('compositionupdate', 'にほん')
    assert.deepEqual(loose(), ['にほん'])
    // WebKit puts the word in the page itself.
    const selection = document.getSelection(), node = selection?.focusNode
    assert.ok(node instanceof Text)
    node.appendData('にほん')
    selection?.collapse(node, node.length)
    ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:'にほん', bubbles:true, isComposing:true}))
    compose('compositionend', 'にほん')
    assert.equal(ed.value, text + 'にほん')
    assert.deepEqual(loose(), [])
    assert.ok(JSON.stringify(written()).includes('にほん'))
    await command('undo')
    assert.equal(ed.value, text)
    assert.equal(await window.wordhoard?.flush(), true)
  })

  await t.test('two quick changes keep both parts', async () => {
    await openBook(0)
    editor().focus()
    editor().insertText('Again. ')
    const release = pause()
    window.wordhoard?.command?.('next-chapter')
    hold('First ')
    window.wordhoard?.open?.({project:book.id, chapter:ids[2]})
    hold('Second ')
    release()
    await tick(12)
    globalThis.fetch = request
    assert.equal(await window.wordhoard?.flush(), true)
    assert.match(saved(0) ?? '', /Again\. /)
    assert.match(saved(1) ?? '', /First /)
    assert.match(saved(2) ?? '', /Second /)
    assert.doesNotMatch([saved(0), saved(2)].join(), /First/)
    assert.match(editor().value, /Second .*Gamma\.|Gamma\..*Second/)
    assert.equal(files.size, 0)
  })

  await t.test('leaving for another page mid-change loses nothing', async () => {
    await openBook(0)
    editor().focus()
    editor().insertText('Once. ')
    const release = pause()
    window.wordhoard?.command?.('next-chapter')
    hold('Late ')
    window.wordhoard?.go?.('library')
    release()
    await tick(12)
    globalThis.fetch = request
    assert.equal(get('h1').textContent, 'Library')
    assert.equal(await window.wordhoard?.flush(), true)
    assert.match(saved(1) ?? '', /Late /)
    assert.doesNotMatch(saved(0) ?? '', /Late/)
    assert.equal(files.size, 0)
  })

  await t.test('every way to another page waits for the words', async () => {
    const back = () => {
      const {route} = window.history.state as {route: string}
      return () => window.dispatchEvent(new window.PopStateEvent('popstate', {state:{route}}))
    }
    await click('[data-go=today]')
    const toToday = back()
    const ways: [string, () => void, string][] = [
      ['a command', () => window.wordhoard?.command?.('today'), today],
      ['Back', toToday, today],
      ['a day', () => window.wordhoard?.open?.({day:yesterday}), yesterday],
      ['a reminder', () => native({kind:'today'}), today],
      ['the last of two choices', () => { window.wordhoard?.go?.('library'); window.wordhoard?.command?.('today') }, today],
    ]
    for (const [i, [name, leave, day]] of ways.entries()) {
      const pages = [today, yesterday].map(date => days.get(date)?.text)
      await openBook(0)
      editor().focus()
      editor().insertText(`Edit${i} `)
      const release = pause()
      window.wordhoard?.command?.('next-chapter')
      hold(`Way${i} `)
      leave()
      release()
      await tick(16)
      globalThis.fetch = request
      assert.equal(get('#modal').hasAttribute('open'), false, name)
      assert.equal(document.querySelector<Editor>('#editor')?.dataset.chapter, undefined, name)
      assert.equal(document.title.startsWith(fullDate(day)), true, name + ': ' + document.title)
      assert.equal(await window.wordhoard?.flush(), true, name)
      assert.ok(saved(1)?.includes(`Way${i} `), name)
      assert.equal(saved(0)?.includes('Way'), false, name)
      assert.deepEqual([today, yesterday].map(date => days.get(date)?.text), pages, name)
      assert.equal(files.size, 0, name)
    }
  })

  await t.test('a reminder waits for a new chapter that is still being saved', async () => {
    await openBook(2)
    editor().focus()
    const count = books.get(book.id)?.chapters.length ?? 0, release = pause()
    get('[data-action=append-chapter]').click()
    await tick()
    hold('New words ')
    native({kind:'today'})
    await tick()
    release()
    await tick(16)
    globalThis.fetch = request
    assert.equal(get('#modal').hasAttribute('open'), false)
    assert.ok(document.title.startsWith(fullDate(today)))
    assert.equal(await window.wordhoard?.flush(), true)
    assert.equal(books.get(book.id)?.chapters.length, count + 1)
    assert.match(saved(count) ?? '', /New words/)
    assert.doesNotMatch(days.get(today)?.text ?? '', /New words/)
    assert.equal(files.size, 0)
  })

  await t.test('a failed save puts the words in the chapter that is still open', async () => {
    await openBook(0)
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(ed.value.length)
    ed.insertText(' Unsaved.')
    const release = pause(false)
    window.wordhoard?.command?.('next-chapter')
    hold(' Kept.')
    release()
    await tick(10)
    const everywhere = [editor().value, ...written().map(d => JSON.stringify(d))]
    assert.ok(everywhere.some(text => text.includes(' Unsaved.')))
    assert.ok(everywhere.some(text => text.includes('Kept.')), everywhere.join('\n'))
    assert.ok(files.size > 0)
    assert.equal(saved(0)?.includes('Unsaved'), false)
    assert.equal(await window.wordhoard?.flush(), false)
    globalThis.fetch = request
    if (get('#modal').hasAttribute('open')) await click('[data-action=close]')
    assert.equal(await window.wordhoard?.flush(), true)
    assert.match(saved(0) ?? '', / Unsaved\. Kept\.$/)
    assert.equal(files.size, 0)
  })

  await t.test('a scene break survives smart dashes', async () => {
    await openBook(0)
    const ed = editor()
    for (const [typed, kept] of [['—-', '---'], ['–-', '---'], ['-—', '---'], ['—--', '---'], ['—', '—'], ['——', '——'], ['Oh—-', 'Oh—-']] as const) {
      ed.setSelectionRange(0, ed.value.length)
      ed.insertText('One.\n' + typed)
      ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertParagraph', bubbles:true, cancelable:true}))
      assert.equal(ed.value, 'One.\n' + kept + '\n', typed)
    }
    ed.setSelectionRange(0, ed.value.length)
    ed.insertText('Alpha.')
    assert.equal(await window.wordhoard?.flush(), true)
    await click('[data-go=today]')
  })
  await t.test('autocorrect is off until someone turns it on in Settings', async () => {
    await click('[data-go=settings]')
    const setting = get<HTMLInputElement>('[data-opt=autocorrect]')
    // Off until the device test (gate G1) shows it is safe.
    assert.equal(setting.checked, false)
    await click('[data-go=today]')
    assert.equal(editor().getAttribute('autocorrect'), 'off')
    assert.equal(editor().getAttribute('autocapitalize'), 'sentences')
    await click('[data-go=settings]')
    get('[data-opt=autocorrect]').click()
    await click('[data-go=today]')
    assert.equal(editor().getAttribute('autocorrect'), 'on')
  })
  await t.test('titles follow the same setting', async () => {
    const field = async () => {
      await click('[data-action=more]')
      await click('[data-action=name-day]')
      const setting = get('#title').getAttribute('autocorrect')
      await click('[data-action=close]')
      return setting
    }
    assert.equal(await field(), 'on')
    await click('[data-go=settings]')
    get('[data-opt=autocorrect]').click()
    await click('[data-go=today]')
    assert.equal(await field(), 'off')
  })
})
