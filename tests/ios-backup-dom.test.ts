import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost, native} from './ios-host.ts'
import {blankEntry, iso, shift} from '../src/journal.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

test('Wordhoard never asks for a backup, and one made in Settings leaves the writer in place', async t => {
  installHost('pad')
  const today = iso(), old = shift(today, -40), days = (n: number) => Date.now() - n * 864e5
  const page = {...blankEntry(old), text:'Rain on the pier.', revision:1, updatedAt:days(40)}
  const {days:saved, books} = await openApp(t, [page], [])
  const store = await import('../src/store.ts')
  const remember = (key: string, value: unknown) => window.localStorage.setItem('ink:' + key, JSON.stringify(value))
  const line = () => get('#last-backup').textContent ?? ''
  const reopen = async () => {
    await click('[data-go=library]')
    await click('[data-go=settings]')
  }
  const start = 'main .actions [data-action=backup]'

  await t.test('old writing without a backup is no reason to say anything', async () => {
    const quiet = () => assert.doesNotMatch(get('#main').textContent ?? '', /backup|lose/i)
    quiet()
    await click('[data-go=library]')
    quiet()
    await click('[data-go=today]')
    quiet()
  })
  await t.test('Settings says that copies come by themselves, and how to keep one elsewhere', async () => {
    await reopen()
    assert.match(get('#main').textContent ?? '', /Your writingYour writing is saved on this iPad, with an automatic copy each day\. Use Full backup to keep one somewhere else\./)
    assert.ok(get('#last-backup').hidden)
    assert.doesNotMatch(get('#main').textContent ?? '', /encrypted/)
    remember('last-backup', new Date(2026, 11, 20, 9).getTime())
    await reopen()
    assert.equal(line(), 'Last full backup: Sunday, December 20th, 2026. The file isn’t encrypted.')
    assert.ok(!get('#last-backup').hidden)
    assert.equal(document.querySelectorAll('main [data-action=backup]').length, 1)
  })
  await t.test('only a backup that was saved somewhere counts', async () => {
    const before = line(), request = globalThis.fetch
    globalThis.fetch = async (url, init) => String(url).endsWith('/backup') ?
      Response.json({version:2, entries:[...saved.values()], projects:[...books.values()], dayDrafts:[], earned:{}, revisions:[], projectRevisions:[]}) :
      request(url, init)
    const names: string[] = [], tap = window.HTMLAnchorElement.prototype.click
    window.HTMLAnchorElement.prototype.click = function(this: HTMLAnchorElement) { names.push(this.download) }
    for (const done of ['no', 'yes']) {
      get(start).click()
      await tick(10)
      assert.equal(get('#modal').hasAttribute('open'), false)
      assert.equal(line(), before)
      native({kind:'shared', done})
      await tick()
      assert.equal(line() === before, done === 'no')
    }
    window.HTMLAnchorElement.prototype.click = tap
    globalThis.fetch = request
    // Files can refuse a name that is already there.
    assert.match(names.at(-1) ?? '', /^wordhoard-backup-\d{4}-\d\d-\d\d-\d\d\.\d\d\.\d\d\.json$/)
  })
  await t.test('a backup that fails after the writer has gone on says so', async () => {
    const request = globalThis.fetch, toast = get('#toast'), modal = get<HTMLDialogElement>('#modal')
    let fail = () => {}
    globalThis.fetch = async (url, init) => {
      if (!String(url).endsWith('/backup')) return request(url, init)
      await new Promise<void>(resolve => { fail = resolve })
      return Response.json({error:'The disk is full.'}, {status:500})
    }
    const begin = async () => {
      toast.textContent = ''
      await reopen()
      get(start).click()
      await tick(8)
    }
    const goOn = async () => {
      await begin()
      await click('[data-go=today]')
    }
    await goOn()
    editor().focus()
    editor().insertText('S')
    fail()
    await tick(8)
    assert.equal(modal.open, false)
    assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
    editor().setSelectionRange(0, 1)
    editor().insertText('')
    // Autosave may finish before the backup does.
    await goOn()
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
    // Also with the keyboard hidden again.
    await goOn()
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
    await goOn()
    await click('[data-action=more]')
    assert.equal(modal.open, true)
    fail()
    await tick(8)
    assert.equal(toast.textContent, '')
    await click('[data-action=close]')
    assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
    await begin()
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
    get(start).click()
    await tick(10)
    globalThis.fetch = request
    assert.equal(saved.get(today)?.text, 'Later.')
    const button = get('main .actions [data-action=backup]')
    assert.ok(document.activeElement === button)
    native({kind:'shared', done:'yes'})
    await tick()
    assert.ok(document.activeElement === button)
    assert.match(line(), /Last full backup: /)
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
      const before = line()
      const backup = slowBackup()
      get(start).click()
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
      assert.notEqual(line(), before)
      // A failure doesn't take the next key either.
      const second = slowBackup()
      get(start).click()
      await tick(8)
      field.focus()
      toast.textContent = ''
      await second.fail()
      assert.equal(modal.open, false)
      assert.ok(document.activeElement === field)
      assert.equal(toast.textContent, 'Couldn’t save your backup. Start it again.')
    }
  })
  await t.test('a window opened meanwhile stays open, and the backup is still saved', async () => {
    remember('last-backup', days(8))
    await click('[data-go=library]')
    await click('[data-go=settings]')
    const backup = slowBackup(), before = line()
    get(start).click()
    await tick(8)
    await click('[data-action=acknowledgments]')
    toast.textContent = ''
    files.length = 0
    await backup.finish()
    assert.deepEqual(files, ['application/json'])
    assert.equal(modal.open, true)
    native({kind:'shared', done:'yes'})
    await tick()
    assert.equal(line(), before)
    await click('[data-action=close]')
    assert.equal(toast.textContent, '')
    assert.notEqual(line(), before)
  })
  await t.test('words saved after a backup started are newer than it', async () => {
    remember('last-backup', days(8))
    await click('[data-go=library]')
    await click('[data-go=settings]')
    const backup = slowBackup()
    get(start).click()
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
    get(start).click()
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
    get(start).click()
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
