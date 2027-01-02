import assert from 'node:assert/strict'
import test from 'node:test'
import {files, installHost, written} from './ios-host.ts'
import {lookOf} from '../src/articles.ts'
import {blankEntry, iso, movePage, recordEdit, recordManuscriptEdit, shift} from '../src/journal.ts'
import {manuscriptLink} from '../src/places.ts'
import type {Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

// A draft is kept twice, by the browser and as a file, and iOS may bring back
// an old copy of the browser's.
test('the copy written last wins, whatever the clock said', async t => {
  installHost()
  const today = iso(), [older, clock, more] = [shift(today, -2), shift(today, -1), shift(today, -3)]
  const page = (date: string, text: string, revision: number) => ({...blankEntry(date), text, revision})
  const now = Date.now()
  const copy = (date: string, text: string, revision: number, more: object) => {
    const entry = page(date, 'Base.', revision)
    recordEdit(entry, text, now, 0, 'insertText')
    return JSON.stringify({entry, project:null, editedChapter:null, ...more})
  }
  // The clock was put back an hour while the words after "Saved." were typed.
  window.localStorage.setItem('ink:draft-silent', copy(clock, 'Base. Saved.', 1, {copy:3, when:now}))
  files.set('draft-silent', {when:now - 36e5, json:copy(clock, 'Base. Saved. New words.', 2, {copy:9, when:now - 36e5})})
  window.localStorage.setItem('ink:draft-offered', copy(older, 'Base. Before.', 1, {copy:4, when:now}))
  files.set('draft-offered', {when:now - 864e5, json:copy(older, 'Base. Before. After.', 1, {copy:5, when:now - 864e5})})
  // Another chapter was saved since, and this one with more words.
  const ids = [crypto.randomUUID(), crypto.randomUUID()] as const
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'Low Water', archived:false, revision:4, updatedAt:1,
    chapters:[{id:ids[0], title:'One', text:'Base.', written:0}, {id:ids[1], title:'Two', text:'Noon.', written:0}]}
  const draft = structuredClone({book, page:page(more, '', 1)}), [first] = draft.book.chapters
  assert.ok(first)
  recordManuscriptEdit(draft.page, draft.book, first, 'Base. One.', now, 'insertText')
  window.localStorage.setItem('ink:draft-saved', JSON.stringify({entry:draft.page, project:draft.book, editedChapter:ids[0], changed:[ids[0]], copy:2, when:now}))
  Object.assign(book, {revision:7})
  book.chapters[0]!.text = 'Base. One. Two. Three.'
  // Today's page was open in another window when it became an article.
  const left = {...blankEntry(today), revision:1}, article: Project = {...structuredClone(book), id:crypto.randomUUID(), title:'Rain', ...lookOf('article'), chapters:[{id:crypto.randomUUID(), title:'', text:''}]}
  recordEdit(left, 'Rain came in and stayed.', now - 6e5, 0, 'insertText')
  const open = structuredClone(left)
  recordEdit(open, open.text + ' All week.', now - 3e5, 0, 'insertText')
  window.localStorage.setItem('ink:draft-moved', JSON.stringify({entry:open, project:null, editedChapter:null, copy:6, when:now}))
  movePage(left, article, manuscriptLink('Rain', article.id) ?? '')
  left.revision = 2
  // Half of a file, as a failing disk could leave it.
  files.set('', {when:0, json:'{"key":"draft-x","json":"{\\"entry\\":{\\"text\\":\\"The last wo'})
  window.localStorage.setItem('ink:opened', JSON.stringify(today))
  const {days, books} = await openApp(t, [left, page(clock, 'Base. Saved.', 2), page(older, 'Base.', 1), page(more, '', 5)], [book, article])

  await t.test('newer words are offered, not deleted with an older copy', async () => {
    assert.ok(files.has('draft-silent'))
    await click('[data-action=show-drafts]')
    const shown = get('#modal').textContent ?? ''
    assert.match(shown, /Base\. Saved\. New words\./)
    assert.match(shown, /Base\. Before\. After\./)
    await click('[data-action=use-draft][data-key="ink:draft-offered"]')
    await tick(8)
    assert.equal(days.get(older)?.text, 'Base. Before. After.')
    await click('[data-action=show-drafts]')
    await click('[data-action=use-draft][data-key="ink:draft-silent"]')
    await tick(8)
    assert.equal(days.get(clock)?.text, 'Base. Saved. New words.')
    assert.deepEqual([...files.keys()], [''])
  })
  await t.test('words that are in an article by now aren’t charted twice', async () => {
    await click('[data-action=show-drafts]')
    await click('[data-action=use-draft][data-key="ink:draft-moved"]')
    await tick(8)
    const day = days.get(today)
    assert.equal(day?.text, 'Rain came in and stayed. All week.')
    assert.equal(day.timeline.at(-1)?.[1], 7)
  })
  await t.test('words that were saved since are not called unsaved', () => {
    assert.equal(document.querySelector('#unsaved'), null)
    assert.equal(books.get(book.id)?.chapters[0]?.text, 'Base. One. Two. Three.')
  })
  await t.test('a damaged file is mentioned in Settings, with a copy to save', async () => {
    await click('[data-go=settings]')
    const names: string[] = [], tap = window.HTMLAnchorElement.prototype.click, create = URL.createObjectURL
    let blob: Blob | undefined
    URL.createObjectURL = (file: Blob) => { blob = file; return 'blob:file' }
    window.HTMLAnchorElement.prototype.click = function(this: HTMLAnchorElement) { names.push(this.download) }
    await click('[data-action=save-unreadable]')
    window.HTMLAnchorElement.prototype.click = tap
    URL.createObjectURL = create
    assert.deepEqual(names, ['wordhoard-damaged-draft.txt'])
    assert.match(await blob?.text() ?? '', /The last wo/)
    await click('[data-go=today]')
    files.clear()
  })
  await t.test('copies are numbered, and a save counts as one', async () => {
    const latest = () => written().find(d => typeof d.copy === 'number' && JSON.stringify(d).includes('Rain')) as {copy: number, entry: {revision: number, text: string}} | undefined
    editor().focus()
    editor().setSelectionRange(editor().value.length)
    editor().insertText(' Wind.')
    const before = latest()
    assert.ok(before && before.copy > 9)
    // More is typed while the save is on its way.
    const request = globalThis.fetch
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    globalThis.fetch = async (url, init) => { if (init?.method === 'PUT') await gate; return request(url, init) }
    const saving = window.wordhoard?.flush()
    await tick()
    globalThis.fetch = async (url, init) => init?.method === 'PUT' ? new Promise(() => {}) : request(url, init)
    editor().insertText(' Hail.')
    release()
    await tick(4)
    const after = latest()
    assert.equal(after?.entry.text, 'Rain came in and stayed. All week. Wind. Hail.')
    assert.equal(after?.entry.revision, days.get(today)?.revision)
    assert.ok(after && after.copy > before.copy)
    void saving
  })
})
