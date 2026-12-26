import assert from 'node:assert/strict'
import test from 'node:test'
import {files, installHost, native} from './ios-host.ts'
import {blankEntry, dailyCount, iso, recordEdit, recordManuscriptEdit, shift} from '../src/journal.ts'
import type {Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

test('opening again on the same day, after iOS closed the app', async t => {
  installHost()
  const today = iso(), old = shift(today, -9)
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:3, updatedAt:1,
    chapters:[{id:crypto.randomUUID(), title:'One', text:'Alpha.', written:0}, {id:crypto.randomUUID(), title:'Two', text:'Beta.', written:0}]}
  const [, two] = book.chapters
  assert.ok(two)
  const page = {...blankEntry(today), revision:2}
  const past = {...blankEntry(old), text:'An older page.', revision:1}
  // The save that never arrived: the same revisions, with more words.
  const lost = structuredClone({book, page}), chapter = lost.book.chapters[1]
  assert.ok(chapter)
  recordManuscriptEdit(lost.page, lost.book, chapter, 'Beta. Lost words here.', Date.now(), 'insertText')
  const when = Date.now() - 60000
  const {text: _, ...unchanged} = lost.book.chapters[0]!
  files.set('draft-lost', {when, json:JSON.stringify({entry:lost.page, project:{...lost.book, chapters:[unchanged, chapter]}, compact:true, editedChapter:chapter.id, when})})
  // Words typed between two chapters, and an older draft of a page changed since.
  files.set('draft-held', {when, json:JSON.stringify({loose:true, retained:true, entry:{...blankEntry(today), title:'Two', text:'Between.'}, project:null, editedChapter:null, when:when - 1})})
  const stale = {...past, revision:0, text:'An older page. With a line since lost.'}
  recordEdit(stale, stale.text, Date.now(), 0, 'insertText')
  files.set('draft-stale', {when, json:JSON.stringify({entry:stale, project:null, editedChapter:null, when:when - 2})})
  const other = {...blankEntry(shift(today, -5)), text:'Wrote one ending. And another.', revision:4}
  const rival = {...other, revision:1, text:'Wrote one ending. Lost it.'}
  files.set('draft-rival', {when, json:JSON.stringify({entry:rival, project:null, editedChapter:null, when:when - 4})})
  // The same words as the journal: nothing to show.
  const same = {...blankEntry(shift(today, -3)), text:'Saved already.', revision:1}
  files.set('draft-same', {when, json:JSON.stringify({entry:same, project:null, editedChapter:null, when:when - 3})})
  window.localStorage.setItem('ink:opened', JSON.stringify(today))
  window.localStorage.setItem('ink:last-page', JSON.stringify({where:'project', id:book.id, chapter:two.id}))
  window.localStorage.setItem('ink:last-backup', JSON.stringify(Date.now() - 8 * 864e5))
  const {days, books} = await openApp(t, [page, past, same, other], [book])
  const drafts = () => [...document.querySelectorAll('.unsaved-draft')].map(el => el.textContent ?? '')

  await t.test('it returns to the last chapter, with the keyboard down', () => {
    assert.equal(editor().value, 'Beta.')
    assert.ok(document.activeElement !== editor())
  })
  await t.test('one line offers the words, with both versions', async () => {
    assert.match(get('#unsaved').textContent ?? '', /^Some words weren’t saved last time\. Show$/)
    await click('[data-action=show-drafts]')
    const shown = drafts()
    assert.equal(shown.length, 4)
    assert.match(shown[0] ?? '', /Beta\. Lost words here\..*Saved version.*Beta\./s)
    assert.doesNotMatch(shown[0] ?? '', /Alpha/)
    assert.equal(get<HTMLTextAreaElement>('.unsaved-draft textarea').value, 'Between.')
    assert.equal(!!document.querySelector('[data-action=use-draft][data-key="ink:draft-held"]'), false)
  })
  await t.test('using a lost save restores the text and its credit', async () => {
    await click('[data-action=use-draft][data-key="ink:draft-lost"]')
    await tick(8)
    assert.equal(books.get(book.id)?.chapters[1]?.text, 'Beta. Lost words here.')
    assert.equal(books.get(book.id)?.chapters[0]?.text, 'Alpha.')
    assert.equal(dailyCount(days.get(today)), dailyCount(lost.page))
    assert.equal(editor().value, 'Beta. Lost words here.')
    assert.equal(files.has('draft-lost'), false)
    assert.ok(get('#unsaved'))
  })
  await t.test('a draft of a page changed since says so before replacing it', async () => {
    const button = (key: string) => get(`[data-action=use-draft][data-key="ink:${key}"]`)
    const section = (key: string) => button(key).closest('.unsaved-draft')?.textContent ?? ''
    await click('[data-action=show-drafts]')
    // It only adds to the saved page, so nothing is at stake.
    assert.match(button('draft-stale').textContent ?? '', /Use the unsaved words/)
    assert.doesNotMatch(section('draft-stale'), /Compare|written here since/)
    assert.match(button('draft-rival').textContent ?? '', /Replace the saved version/)
    assert.match(section('draft-rival'), /Compare the two before you replace anything/)
    button('draft-stale').click()
    await tick(8)
    assert.equal(days.get(old)?.text, 'An older page. With a line since lost.')
    assert.equal(files.has('draft-stale'), false)
    await click('[data-action=show-drafts]')
    button('draft-rival').click()
    await tick(8)
    assert.equal(days.get(other.date)?.text, 'Wrote one ending. Lost it.')
    assert.equal(files.has('draft-rival'), false)
  })
  await t.test('discarding from the page stays on the page', async () => {
    await click('[data-action=show-drafts]')
    await click('[data-action=discard-draft][data-key="ink:draft-held"]')
    assert.ok(files.has('draft-held'))
    await click('[data-action=confirm-discard]')
    await tick(4)
    assert.equal(files.has('draft-held'), false)
    assert.ok(document.querySelector('.month-nav'))
    assert.equal(!!document.querySelector('#unsaved'), false)
  })
  await t.test('a backup older than a week is mentioned in Settings, not over a manuscript', async () => {
    assert.equal(!!document.querySelector('#backup-due, #backup-notice'), false)
    await click('[data-go=settings]')
    assert.match(get('#backup-due').textContent ?? '', /^If you lose this iPhone, you could lose your writing too\. Export a backup each week\./)
    assert.match(get('#last-backup').textContent ?? '', /^Last backup: /)
  })
  await t.test('only a backup that was saved somewhere clears it', async () => {
    const backup = async () => {
      get('#backup-due [data-action=backup]').click()
      await tick(8)
      assert.equal(get('#modal').hasAttribute('open'), false)
    }
    const request = globalThis.fetch
    globalThis.fetch = async (url, init) => String(url).endsWith('/backup') ?
      Response.json({version:2, entries:[...days.values()], projects:[...books.values()], dayDrafts:[], earned:{}, revisions:[], projectRevisions:[]}) :
      request(url, init)
    const due = () => !!document.querySelector('#backup-due')
    const names: string[] = [], tap = window.HTMLAnchorElement.prototype.click
    window.HTMLAnchorElement.prototype.click = function(this: HTMLAnchorElement) { names.push(this.download) }
    t.after(() => { window.HTMLAnchorElement.prototype.click = tap })
    await backup()
    // Files can refuse a name that is already there.
    assert.match(names.at(-1) ?? '', /^wordhoard-backup-\d{4}-\d\d-\d\d-\d\d\.\d\d\.\d\d\.json$/)
    assert.equal(due(), true)
    native({kind:'shared', done:'no'})
    await tick()
    assert.equal(due(), true)
    await backup()
    assert.equal(due(), true)
    native({kind:'shared', done:'yes'})
    await tick()
    assert.equal(due(), false)
  })
})
