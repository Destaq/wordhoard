import assert from 'node:assert/strict'
import test from 'node:test'
import {files, installHost} from './ios-host.ts'
import {blankEntry, iso, recordManuscriptEdit, shift} from '../src/journal.ts'
import type {Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

// Drafts of a whole manuscript, opened after the journal has moved on.
test('an old manuscript draft only brings back the words it lost', async t => {
  installHost()
  const today = iso()
  const chapter = (title: string, text: string) => ({id:crypto.randomUUID(), title, text, written:0})
  const make = (title: string, ...chapters: ReturnType<typeof chapter>[]): Project =>
    ({id:crypto.randomUUID(), kind:'book', title, archived:false, revision:5, updatedAt:1, chapters})
  const page = {...blankEntry(today), text:'Rain.', revision:2}
  // Lost words in the first chapter. Both copies hold every chapter's old text.
  function lose(book: Project, key: string, changed: boolean) {
    const draft = structuredClone({book, page}), first = draft.book.chapters[0]
    assert.ok(first)
    recordManuscriptEdit(draft.page, draft.book, first, first.text + ' Lost.', Date.now(), 'insertText')
    const when = Date.now() - 60000
    const json = JSON.stringify({entry:draft.page, project:draft.book, editedChapter:first.id, when, ...(changed && {changed:[first.id]})})
    window.localStorage.setItem('ink:' + key, json)
    files.set(key, {json, when})
  }
  const book = make('Working Title', chapter('One', 'Alpha.'), chapter('Two', 'Beta.'), chapter('Three', 'Gamma.'))
  const plain = make('Older', chapter('First', 'Dawn.'), chapter('Second', 'Noon.'))
  lose(book, 'draft-known', true)
  lose(plain, 'draft-plain', false)
  // Then he wrote on: another chapter, a new one, new names and today's page.
  const later = 'Late words Beta edited later at length.'
  const [one, two] = book.chapters
  assert.ok(one && two)
  Object.assign(book, {title:'The Crossing', revision:9})
  one.title = 'Departure'
  two.text = later
  book.chapters.push(chapter('Four', 'Delta.'))
  plain.revision = 9
  plain.chapters[1]!.text = 'Much later.'
  const now = {...page, text:'Rain. And sun.', revision:7}
  window.localStorage.setItem('ink:opened', JSON.stringify(today))
  const {days, books, kept} = await openApp(t, [now, {...blankEntry(shift(today, -1)), text:'Sun.', revision:1}], [book, plain])
  const section = (key: string) => {
    const found = [...document.querySelectorAll<HTMLElement>('.unsaved-draft')].find(el => el.querySelector(`[data-key="ink:${key}"]`))
    assert.ok(found, key)
    return found
  }
  const use = async (key: string, part: string) => {
    get(`[data-action=use-draft][data-key="ink:${key}"][data-part="${part}"]`).click()
    await tick(8)
  }

  await t.test('later writing is not shown as lost, or replaced', async () => {
    await click('[data-action=show-drafts]')
    const shown = section('draft-known').textContent ?? ''
    assert.match(shown, /Not saved\s*Alpha\. Lost\./)
    assert.doesNotMatch(shown, /Beta|Gamma|Rain|Manuscript title/)
    assert.equal(section('draft-known').querySelectorAll('[data-action=use-draft]').length, 1)
    await use('draft-known', one.id)
    const saved = books.get(book.id)
    assert.deepEqual(saved?.chapters.map(c => c.text), ['Alpha. Lost.', later, 'Gamma.', 'Delta.'])
    assert.deepEqual(saved?.chapters.map(c => c.title), ['Departure', 'Two', 'Three', 'Four'])
    assert.equal(saved?.title, 'The Crossing')
    assert.equal(days.get(today)?.text, 'Rain. And sun.')
    assert.equal(editor().value, 'Alpha. Lost.')
    // The version it replaced has to outlive the next few autosaves.
    assert.deepEqual(kept, [book.id])
    assert.equal(files.has('draft-known'), false)
    assert.equal(window.localStorage.getItem('ink:draft-known'), null)
  })

  await t.test('a draft that doesn’t say what it changed offers each passage by itself', async () => {
    await click('[data-action=show-drafts]')
    const shown = section('draft-plain')
    assert.doesNotMatch(shown.textContent ?? '', /Not saved/)
    assert.match(shown.textContent ?? '', /may be older than your saved version/)
    assert.equal(shown.querySelectorAll('[data-action=use-draft]').length, 2)
    const [first, second] = plain.chapters
    assert.ok(first && second)
    await use('draft-plain', first.id)
    assert.deepEqual(books.get(plain.id)?.chapters.map(c => c.text), ['Dawn. Lost.', 'Much later.'])
    assert.equal(days.get(today)?.text, 'Rain. And sun.')
    // The rest stays, without the part that was used, even after more writing.
    assert.ok(files.has('draft-plain'))
    editor().setSelectionRange(0)
    kept.length = 0
    editor().insertText('New ')
    assert.equal(await window.wordhoard?.flush(), true)
    assert.deepEqual(kept, [])
    await click('[data-action=show-drafts]')
    const parts = [...section('draft-plain').querySelectorAll<HTMLElement>('[data-action=use-draft]')].map(el => el.dataset.part)
    assert.deepEqual(parts, [second.id])
    await click('[data-action=close]')
  })
})
