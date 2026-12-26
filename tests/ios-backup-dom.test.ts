import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost, native} from './ios-host.ts'
import {blankEntry, iso, shift} from '../src/journal.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

test('Today asks for a backup once a week, and only for words that need one', async t => {
  installHost('pad')
  const today = iso(), old = shift(today, -9), days = (n: number) => Date.now() - n * 864e5
  const blank = {...blankEntry(old), revision:1, updatedAt:days(9)}
  const {days:saved, books} = await openApp(t, [blank], [])
  const store = await import('../src/store.ts')
  // Assert doesn't print a whole page well, so compare what it says.
  const notice = () => document.querySelector('#backup-notice')?.textContent
  const remember = (key: string, value: unknown) => window.localStorage.setItem('ink:' + key, JSON.stringify(value))
  const forget = (key: string) => window.localStorage.removeItem('ink:' + key)
  const reopen = async () => {
    await click('[data-go=library]')
    await click('[data-go=today]')
  }

  await t.test('a journal without words is left alone', async () => {
    assert.equal(notice(), undefined)
    await reopen()
    assert.equal(notice(), undefined)
  })
  const page = {...blank, text:'Rain on the pier.', revision:2}
  await t.test('it stays on Today until it is closed', async () => {
    store.entries.set(old, page)
    saved.set(old, page)
    await reopen()
    assert.match(notice() ?? '', /^If you lose this iPad, you could lose your writing too\.\s*Full backup/)
    await reopen()
    assert.ok(notice())
    get('#backup-notice [data-action=close-backup-notice]').focus()
    await click('#backup-notice [data-action=close-backup-notice]')
    assert.equal(notice(), undefined)
    assert.equal(document.activeElement?.id, 'main') // Not the editor, which opens the keyboard.
    await reopen()
    assert.equal(notice(), undefined)
  })
  await t.test('it comes back after a week, closed or not', async () => {
    for (const closed of [true, false]) {
      remember('backup-notice', {day:shift(today, -6), closed})
      await reopen()
      assert.equal(notice(), undefined)
      remember('backup-notice', {day:shift(today, -7), closed})
      await reopen()
      assert.ok(notice())
    }
  })
  await t.test('it waits while the keyboard is up', async () => {
    native({kind:'keyboard', visible:'yes'})
    await reopen()
    assert.equal(notice(), undefined)
    native({kind:'keyboard', visible:'no'})
  })
  await t.test('a backup needs new words to be out of date', async () => {
    forget('backup-notice')
    remember('last-backup', days(8))
    await reopen()
    assert.equal(notice(), undefined)
    remember('last-backup', days(10))
    await reopen()
    assert.ok(notice())
  })
  await t.test('closing the share sheet without choosing anything leaves it there', async () => {
    const request = globalThis.fetch
    globalThis.fetch = async (url, init) => String(url).endsWith('/backup') ?
      Response.json({version:2, entries:[...saved.values()], projects:[...books.values()], dayDrafts:[], earned:{}, revisions:[], projectRevisions:[]}) :
      request(url, init)
    get('#backup-notice [data-action=backup]').click()
    await tick(10)
    globalThis.fetch = request
    get('#backup-notice [data-action=backup]').focus()
    native({kind:'shared', done:'no'})
    await tick()
    assert.ok(notice())
    assert.equal((document.activeElement as HTMLElement | null)?.dataset.action, 'backup')
    globalThis.fetch = async (url, init) => String(url).endsWith('/backup') ? Response.json({error:'The disk is full.'}, {status:500}) : request(url, init)
    get('#backup-notice [data-action=backup]').click()
    await tick(8)
    globalThis.fetch = request
    assert.match(get('#modal').textContent ?? '', /Couldn’t save your backup/)
    await click('[data-action=close]')
    globalThis.fetch = async (url, init) => String(url).endsWith('/backup') ?
      Response.json({version:2, entries:[...saved.values()], projects:[...books.values()], dayDrafts:[], earned:{}, revisions:[], projectRevisions:[]}) :
      request(url, init)
    get('#backup-notice [data-action=backup]').click()
    await tick(10)
    globalThis.fetch = request
    get('#backup-notice [data-action=backup]').focus()
    native({kind:'shared', done:'yes'})
    await tick()
    assert.equal(notice(), undefined)
    assert.equal(document.activeElement?.id, 'main')
    await reopen()
    assert.equal(notice(), undefined)
  })
  await t.test('it goes away with the first words and can come back on an empty page', async () => {
    forget('backup-notice')
    remember('last-backup', days(10))
    await reopen()
    assert.ok(notice())
    editor().focus()
    editor().insertText('J')
    assert.equal(notice(), undefined)
    assert.equal(editor().value, 'J')
    editor().insertText('ust now.')
    await reopen()
    assert.equal(notice(), undefined)
    editor().setSelectionRange(0, editor().value.length)
    editor().insertText('')
    await reopen()
    assert.equal(editor().value, '')
    assert.ok(notice())
  })
  await t.test('closing it leaves a writer in the text', async () => {
    editor().focus()
    get('#backup-notice [data-action=close-backup-notice]').click()
    assert.equal(notice(), undefined)
    assert.ok(document.activeElement === editor())
  })
  await t.test('a backup that fails after the writer has gone on says so', async () => {
    const request = globalThis.fetch, toast = get('#toast'), modal = get<HTMLDialogElement>('#modal')
    let fail = () => {}
    globalThis.fetch = async (url, init) => {
      if (!String(url).endsWith('/backup')) return request(url, init)
      await new Promise<void>(resolve => { fail = resolve })
      return Response.json({error:'The disk is full.'}, {status:500})
    }
    const start = async () => {
      forget('backup-notice')
      toast.textContent = ''
      await reopen()
      get('#backup-notice [data-action=backup]').click()
      await tick(8)
    }
    await start()
    editor().focus()
    editor().insertText('S')
    fail()
    await tick(8)
    assert.equal(modal.open, false)
    assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
    editor().setSelectionRange(0, 1)
    editor().insertText('')
    // Autosave may finish before the backup does.
    await start()
    editor().focus()
    editor().insertText('The harbour ')
    assert.equal(await store.flush(), true)
    assert.equal(store.dirty(), false)
    fail()
    await tick(8)
    assert.equal(modal.open, false)
    assert.ok(document.activeElement === editor())
    assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
    editor().setSelectionRange(0, editor().value.length)
    editor().insertText('')
    // Reading the page isn't going on, but typing and then hiding the keyboard is.
    await start()
    editor().focus()
    editor().insertText('Gulls.')
    assert.equal(await store.flush(), true)
    editor().blur()
    fail()
    await tick(8)
    assert.equal(modal.open, false)
    editor().focus()
    editor().setSelectionRange(0, editor().value.length)
    editor().insertText('')
    // A window would cover the message, so it waits until that is closed.
    await start()
    await click('[data-action=more]')
    assert.equal(modal.open, true)
    fail()
    await tick(8)
    assert.equal(toast.textContent, '')
    await click('[data-action=close]')
    assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
    await start()
    await click('[data-go=library]')
    fail()
    await tick(8)
    assert.equal(modal.open, false)
    assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
    globalThis.fetch = request
    await click('[data-go=today]')
  })
  await t.test('a full backup includes the words just typed', async () => {
    editor().focus()
    editor().insertText('Later.')
    await click('[data-go=settings]')
    const request = globalThis.fetch
    globalThis.fetch = async (url, init) => String(url).endsWith('/backup') ?
      Response.json({version:2, entries:[...saved.values()], projects:[...books.values()], dayDrafts:[], earned:{}, revisions:[], projectRevisions:[]}) :
      request(url, init)
    get('main .actions [data-action=backup]').click()
    await tick(10)
    globalThis.fetch = request
    assert.equal(saved.get(today)?.text, 'Later.')
    const button = get('main .actions [data-action=backup]')
    assert.ok(document.activeElement === button)
    native({kind:'shared', done:'yes'})
    await tick()
    assert.ok(document.activeElement === button)
    assert.match(get('#last-backup').textContent ?? '', /^Last backup: /)
  })
  // Holds the reply until finish() or fail().
  const slowBackup = () => {
    const request = globalThis.fetch
    let reply = (_: Response) => {}
    globalThis.fetch = async (url, init) => String(url).endsWith('/backup') ?
      new Promise<Response>(resolve => { reply = resolve }) : request(url, init)
    t.after(() => { globalThis.fetch = request })
    return {
      finish: async () => {
        reply(Response.json({version:2, entries:[...saved.values()], projects:[...books.values()], dayDrafts:[], earned:{}, revisions:[], projectRevisions:[]}))
        globalThis.fetch = request
        await tick(8)
      },
      fail: async () => {
        reply(Response.json({error:'The disk is full.'}, {status:500}))
        globalThis.fetch = request
        await tick(8)
      },
    }
  }
  const toast = get('#toast'), modal = get<HTMLDialogElement>('#modal')
  const files: string[] = [], createURL = URL.createObjectURL
  URL.createObjectURL = file => {
    if (file instanceof Blob) files.push(file.type)
    return createURL(file)
  }
  t.after(() => { URL.createObjectURL = createURL })
  await t.test('Settings keeps the goal being typed, and the place in it', async () => {
    for (const selector of ['#goal', '#week-start']) {
      remember('last-backup', days(8))
      await click('[data-go=library]')
      await click('[data-go=settings]')
      assert.ok(document.querySelector('#backup-due'))
      const backup = slowBackup()
      get('#backup-due [data-action=backup]').click()
      await tick(8)
      const field = get(selector)
      get<HTMLInputElement>('#goal').value = '1234'
      field.focus()
      await backup.finish()
      assert.ok(document.activeElement === field)
      native({kind:'shared', done:'yes'})
      await tick()
      assert.ok(document.activeElement === field)
      assert.equal(get<HTMLInputElement>('#goal').value, '1234')
      assert.ok(!document.querySelector('#backup-due'))
      assert.doesNotMatch(get('#last-backup').textContent ?? '', /No backup/)
      // A failure doesn't take the next key either.
      const second = slowBackup()
      get('main .actions [data-action=backup]').click()
      await tick(8)
      field.focus()
      toast.textContent = ''
      await second.fail()
      assert.equal(modal.open, false)
      assert.ok(document.activeElement === field)
      assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
    }
  })
  await t.test('the button above Settings hands its place to the other one', async () => {
    remember('last-backup', days(8))
    await click('[data-go=library]')
    await click('[data-go=settings]')
    const backup = slowBackup()
    get('#backup-due [data-action=backup]').click()
    await tick(8)
    await backup.finish()
    assert.ok(document.activeElement === get('#backup-due [data-action=backup]'))
    native({kind:'shared', done:'yes'})
    await tick()
    assert.ok(!document.querySelector('#backup-due'))
    assert.ok(document.activeElement === get('main .actions [data-action=backup]'))
  })
  await t.test('a window opened meanwhile stays open, and the backup is still saved', async () => {
    remember('last-backup', days(8))
    await click('[data-go=library]')
    await click('[data-go=settings]')
    const backup = slowBackup()
    get('#backup-due [data-action=backup]').click()
    await tick(8)
    await click('[data-action=acknowledgments]')
    toast.textContent = ''
    files.length = 0
    await backup.finish()
    assert.deepEqual(files, ['application/json'])
    assert.equal(modal.open, true)
    native({kind:'shared', done:'yes'})
    await tick()
    assert.ok(document.querySelector('#backup-due'))
    await click('[data-action=close]')
    assert.equal(toast.textContent, '')
    assert.ok(!document.querySelector('#backup-due'))
    assert.doesNotMatch(get('#last-backup').textContent ?? '', /No backup/)
  })
  await t.test('words saved after a backup started are newer than it', async () => {
    remember('last-backup', days(8))
    await click('[data-go=library]')
    await click('[data-go=settings]')
    const backup = slowBackup()
    get('#backup-due [data-action=backup]').click()
    await tick(8)
    await click('[data-go=today]')
    await tick(5)
    editor().focus()
    editor().insertText(' Newer.')
    assert.equal(await store.flush(), true)
    await backup.finish()
    assert.ok(document.activeElement === editor())
    native({kind:'shared', done:'yes'})
    await tick()
    assert.ok(Number(window.localStorage.getItem('ink:last-backup')) < (store.entries.get(today)?.timeline.at(-1)?.[0] ?? 0))
  })
  await t.test('a change saved from a window needs a new backup', async () => {
    await click('[data-go=settings]')
    const backup = slowBackup()
    get('main .actions [data-action=backup]').click()
    await tick(8)
    await click('[data-go=today]')
    await click('[data-action=name-day]')
    get<HTMLInputElement>('#title').value = 'Low water'
    get('#naming').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    await tick(10)
    assert.equal(saved.get(today)?.title, 'Low water')
    toast.textContent = ''
    files.length = 0
    await backup.finish()
    assert.deepEqual(files, [])
    if (modal.open) await click('[data-action=close]')
    assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
  })
  await t.test('unsaved words need a new backup too', async () => {
    await click('[data-go=today]')
    remember('last-backup', days(8))
    await click('[data-go=settings]')
    const backup = slowBackup()
    get('#backup-due [data-action=backup]').click()
    await tick(8)
    await click('[data-go=today]')
    editor().focus()
    editor().insertText('More.')
    assert.equal(store.dirty(), true)
    files.length = 0
    await backup.finish()
    assert.deepEqual(files, [])
    assert.equal(toast.textContent, 'Writing changed. Start the backup again.')
    assert.ok(document.activeElement === editor())
    assert.equal(await store.flush(), true)
  })
})
