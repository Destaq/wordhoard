import assert from 'node:assert/strict'
import test from 'node:test'
import {dailyCount, iso, recordManuscriptEdit, shift} from '../src/journal.ts'
import type {Entry, Project} from '../src/types.ts'
import {stores} from './credit-stores.ts'

// The stores use the Mac's real date, so here the wrong clock is one that
// was ten days ahead when he wrote. A book banks an earlier day's words only
// from a closed day, so page and store must both close it.
test('page and store agree on a manuscript after a wrong clock is corrected', async t => {
  Object.assign(globalThis, {document:Object.assign(new EventTarget(), {querySelector:() => new EventTarget()}), window:new EventTarget()})
  const store = await import('../src/store.ts')
  const each = stores(t), today = iso(), ahead = shift(today, 10)
  t.after(store.discardLocal)
  const names = new Set<string>()
  for (const renameFirst of [false, true]) await each(async name => {
    names.add(name)
    const chapter = {id:crypto.randomUUID(), title:'One', text:''}
    const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:0, updatedAt:0, chapters:[chapter]}
    const save = async (day?: Entry) => {
      store.mark(book, day, day && chapter.id)
      assert.ok(await store.flush(), store.problem()?.message)
    }
    await store.loadAll()
    store.projects.set(book.id, book)
    const wrong = store.entryFor(ahead)
    recordManuscriptEdit(wrong, book, chapter, 'rain sky snow ', 1)
    await save(wrong)
    assert.equal(book.written, 3, name)

    if (renameFirst) {
      book.title = 'The Return'
      await save()
      assert.equal(book.written, 3, name + ': renamed')
    }
    const real = store.entryFor(today)
    recordManuscriptEdit(real, book, chapter, 'rain sky snow cloud ', 2)
    assert.equal(book.written, 4, name + ': page')
    const survivors = structuredClone(wrong.survivors)
    await save(real)
    assert.equal(book.written, 4, name + ': saved')

    // Read it all back, so only the store's own totals are left.
    await store.loadAll()
    const saved = store.projects.get(book.id), page = store.entries.get(ahead)
    assert.equal(saved?.written, 4, name + ': store')
    assert.equal(saved.chapters[0]?.text, 'rain sky snow cloud ')
    assert.deepEqual(saved.bank, book.bank)
    assert.ok(page?.survivors)
    assert.deepEqual(page.survivors, survivors)
    assert.equal(dailyCount(page), 3)
    assert.equal(dailyCount(store.entries.get(today)), 1)
  })
  t.diagnostic('stores: ' + [...names].join(', '))
})
