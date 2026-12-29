import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import {env} from 'node:process'
import test, {type TestContext} from 'node:test'
import './dom.mjs'
import {blankEntry, dailyCount, iso, recordEdit, writingToday} from '../src/journal.ts'
import type {Entry, Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

function zoneFor(t: TestContext) {
  const zone = env.TZ
  t.after(() => { if (zone) env.TZ = zone; else delete env.TZ })
  return (name: string) => { env.TZ = name }
}
const page = (date: string, changes: Partial<Entry> = {text:'Rain.'}): Entry => ({...blankEntry(date), ...changes})
const journal = (...pages: Entry[]) => new Map(pages.map(e => [e.date, e]))

test('flying west keeps the page being written, both ways and twice', t => {
  const fly = zoneFor(t), entries = journal()
  const at = (time: string) => writingToday(entries, new Date(time))
  fly('Asia/Kolkata')
  assert.equal(at('2027-01-09T20:00Z'), '2027-01-10')
  entries.set('2027-01-10', page('2027-01-10'))
  fly('America/Los_Angeles')
  assert.equal(at('2027-01-10T06:00Z'), '2027-01-10')
  assert.equal(iso(new Date('2027-01-10T06:00Z')), '2027-01-09')
  assert.equal(at('2027-01-10T20:00Z'), '2027-01-10')
  assert.equal(at('2027-01-11T09:00Z'), '2027-01-11')
  fly('Asia/Kolkata')
  assert.equal(at('2027-01-11T20:00Z'), '2027-01-12')
  entries.set('2027-01-12', page('2027-01-12'))
  fly('America/Los_Angeles')
  assert.equal(at('2027-01-12T06:00Z'), '2027-01-12')
  assert.equal(at('2027-01-13T09:00Z'), '2027-01-13')
})

test('daylight saving never skips or repeats a writing day', t => {
  zoneFor(t)('America/New_York')
  // 14 March 2027 has 23 hours and 7 November 25.
  for (const [day, next] of [['2027-03-13','2027-03-14'], ['2027-03-14','2027-03-15'],
    ['2027-11-06','2027-11-07'], ['2027-11-07','2027-11-08']] as const) {
    for (const time of ['T00:00:01', 'T12:00:00', 'T23:59:59']) {
      const now = new Date(day + time)
      assert.equal(writingToday(journal(), now), day)
      assert.equal(writingToday(journal(page(next)), now), next)
    }
  }
})

test('only tomorrow’s page counts, and only with text, a title or manuscript words', () => {
  const now = new Date(2027, 0, 9, 22)
  for (const [changes, held] of [
    [{text:'Rain.'}, true], [{title:'Landing'}, true], [{projectWords:3}, true],
    [{}, false], [{goal:20, revision:4}, false], [{startedAt:1, revision:2}, false],
  ] as const) assert.equal(writingToday(journal(page('2027-01-10', changes)), now), held ? '2027-01-10' : '2027-01-09')
  assert.equal(writingToday(journal(page('2027-01-11'), page('2028-01-09')), now), '2027-01-09')
  assert.equal(writingToday(journal(page('2027-12-31')), new Date(2027, 11, 30)), '2027-12-31')
})

test('a clock a year ahead gives that date, then the real day once it is fixed', () => {
  const entries = journal(page('2027-01-09'))
  assert.equal(writingToday(entries, new Date(2028, 0, 9)), '2028-01-09')
  entries.set('2028-01-09', page('2028-01-09'))
  assert.equal(writingToday(entries, new Date(2027, 0, 9)), '2027-01-09')
  assert.equal(writingToday(entries, new Date(2027, 0, 10)), '2027-01-10')
})

test('the open page follows the writing day through a flight', async t => {
  const fly = zoneFor(t)
  fly('America/Los_Angeles')
  t.mock.timers.enable({apis:['Date'], now:new Date('2027-01-10T06:00Z')})
  const written = (date: string, text: string) => {
    const entry = blankEntry(date)
    entry.origins = []
    recordEdit(entry, text, 1, 0, 'insertText', text)
    return Object.assign(entry, {revision:1})
  }
  const chapter = {id:crypto.randomUUID(), title:'One', text:'Opening words.', written:0}
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:1, updatedAt:1,
    chapters:[chapter, {...chapter, id:crypto.randomUUID(), title:'Two'}]}
  // The page being written, an earlier open day and two from a wrong clock.
  const {days, books, closed} = await openApp(t, [written('2027-01-08','Snow.'), written('2027-01-10','Written in Delhi.'),
    written('2027-01-20','Stray.'), written('2028-01-09','Year ahead.')], [book])
  const {flush, entries} = await import('../src/store.ts')
  const arrive = async (time: string) => {
    t.mock.timers.setTime(Date.parse(time))
    window.dispatchEvent(new Event('focus'))
    await tick(6)
  }

  await t.test('opening on the earlier date keeps tomorrow’s page and closes only earlier days', () => {
    assert.equal(iso(), '2027-01-09')
    assert.equal(editor().dataset.date, '2027-01-10')
    assert.equal(editor().value, 'Written in Delhi.')
    assert.deepEqual(closed, ['2027-01-08'])
    assert.equal(get('#held-day').textContent, 'Still Sunday 10 January here. The next page starts on Monday.')
  })

  await t.test('typing after landing earns on the same page', async () => {
    editor().focus()
    editor().setSelectionRange(editor().value.length)
    editor().insertText(' Landed.')
    assert.ok(await flush())
    assert.equal(days.get('2027-01-10')?.text, 'Written in Delhi. Landed.')
    assert.equal(dailyCount(days.get('2027-01-10')), 4)
    assert.equal(days.has('2027-01-09'), false)
  })

  await t.test('a sprint counts words on the open page', async () => {
    await click('[data-action=tool-timer]')
    get('#tool-sprint').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    editor().insertText(' Two words.')
    await click('[data-action=tool-timer]')
    assert.equal(get('#tool-words').textContent, '2 words')
    await click('[data-action=tool-finish]')
    assert.match(get('.tool-recap').textContent ?? '', /2 words/)
    await click('[data-action=close]')
    assert.ok(await flush())
  })

  await t.test('renaming or writing a manuscript leaves the page open', async () => {
    await click('[data-go=library]')
    await click(`[data-action=open][data-id="${book.id}"]`)
    assert.ok(!document.querySelector('#held-day'))
    await click('[data-action=rename]')
    get<HTMLInputElement>('#naming #title').value = 'The Return'
    get('#naming').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    await tick(6)
    assert.equal(books.get(book.id)?.title, 'The Return')
    editor().focus()
    editor().insertText('Home. ')
    assert.ok(await flush())
    assert.equal(days.get('2027-01-10')?.projectWords, 1)
    assert.equal(days.get('2027-01-10')?.survivors, undefined)
    assert.deepEqual(closed, ['2027-01-08'])
    await click('[data-go=today]')
    assert.equal(editor().dataset.date, '2027-01-10')
  })

  await t.test('clearing the page keeps it open with its undo history', async () => {
    const text = editor().value
    const live = entries.get('2027-01-10')
    assert.ok(live)
    const words = live.projectWords
    live.projectWords = 0
    editor().focus()
    editor().setSelectionRange(0, text.length)
    editor().dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
    assert.equal(editor().value, '')
    window.dispatchEvent(new Event('focus'))
    await tick(6)
    assert.equal(editor().dataset.date, '2027-01-10')
    editor().undo()
    assert.equal(editor().value, text)
    live.projectWords = words
    assert.ok(await flush())
  })

  await t.test('the line goes at the next midnight and the page stays', async () => {
    await arrive('2027-01-10T08:00:05Z')
    assert.equal(iso(), '2027-01-10')
    assert.ok(!document.querySelector('#held-day'))
    assert.equal(editor().dataset.date, '2027-01-10')
    assert.deepEqual(closed, ['2027-01-08'])
  })

  await t.test('the day closes once the local date passes it', async () => {
    await arrive('2027-01-11T08:00:05Z')
    assert.equal(editor().dataset.date, '2027-01-11')
    assert.equal(editor().value, '')
    assert.deepEqual(closed, ['2027-01-08', '2027-01-10'])
    assert.ok(!document.querySelector('#held-day'))
  })

  await t.test('flying east then west again holds the new page without a reload', async () => {
    fly('Asia/Kolkata')
    await arrive('2027-01-12T20:00:00Z')
    assert.equal(editor().dataset.date, '2027-01-13')
    editor().focus()
    editor().insertText('Back.')
    assert.ok(await flush())
    fly('America/Los_Angeles')
    await arrive('2027-01-13T06:00:00Z')
    assert.equal(iso(), '2027-01-12')
    assert.equal(editor().dataset.date, '2027-01-13')
    assert.match(get('#held-day').textContent ?? '', /^Still Wednesday 13 January here\. The next page starts on Thursday\.$/)
    assert.equal(closed.includes('2027-01-13'), false)
  })

  await t.test('correcting a clock set far ahead leaves its page open and returns to the real day', async () => {
    await arrive('2027-06-01T20:00:00Z')
    editor().focus()
    editor().insertText('Wrong clock.')
    assert.ok(await flush())
    await arrive('2027-01-14T20:00:00Z')
    assert.equal(editor().dataset.date, '2027-01-14')
    assert.equal(days.get('2027-06-01')?.text, 'Wrong clock.')
    assert.equal(entries.get('2027-06-01')?.survivors, undefined)
    assert.equal(closed.includes('2027-06-01'), false)
    assert.equal(closed.includes('2028-01-09'), false)
  })

  await t.test('a manuscript keeps the words written under a wrong clock', async () => {
    const written = () => books.get(book.id)?.written
    const before = written() ?? 0
    await arrive('2027-07-01T20:00:00Z')
    await click('[data-go=library]')
    await click(`[data-action=open][data-id="${book.id}"]`)
    editor().focus()
    editor().insertText('Three more words. ')
    assert.ok(await flush())
    assert.equal(written(), before + 3)
    await arrive('2027-01-15T20:00:00Z')
    assert.equal(entries.get('2027-07-01')?.survivors, undefined)
    editor().focus()
    editor().insertText('Fixed. ')
    assert.ok(await flush())
    assert.equal(written(), before + 4)
    assert.equal(dailyCount(days.get('2027-07-01')), 3)
    assert.equal(dailyCount(days.get('2027-01-15')), 1)
  })
})

test('new code asks for the writing day, not the local date', async () => {
  // Calls with no date use the local calendar. Each of these means to.
  const allowed: Record<string, number> = {
    // Is tomorrow's page being held open?
    'app.ts': 3,
    // The one live caller passes the page's day.
    'insights.ts': 1,
    // Prompts change with the calendar.
    'tools.ts': 1,
  }
  const found: Record<string, number> = {}
  const folder = new URL('../src/', import.meta.url)
  for (const file of await readdir(folder)) {
    if (!file.endsWith('.ts')) continue
    const count = (await readFile(new URL(file, folder), 'utf8')).match(/\biso\(\s*(?:new Date\(\)|Date\.now\(\))?\s*\)/g)?.length
    if (count) found[file] = count
  }
  assert.deepEqual(found, allowed)
})
