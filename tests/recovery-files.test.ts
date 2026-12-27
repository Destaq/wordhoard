import assert from 'node:assert/strict'
import test from 'node:test'
import {files, host, installHost, messages, written} from './ios-host.ts'
import type {Entry, Project} from '../src/types.ts'

// The store reads the host once, so it has to exist before the import.
installHost()
for (const name of ['Event', 'CustomEvent', 'localStorage'] as const)
  Object.defineProperty(globalThis, name, {value: window[name], configurable: true})
// Newer Node versions have these locks. A killed page would release them, but the pages here share one process.
if (navigator.locks) Object.defineProperty(navigator, 'locks', {value: undefined, configurable: true})
Object.defineProperty(document, 'querySelector', {value: () => document.createElement('dialog'), configurable: true})
type Store = typeof import('../src/store.ts')
const {blankEntry, dailyCount, iso, recordEdit, recordManuscriptEdit, shift} = await import('../src/journal.ts')

const id = crypto.randomUUID(), other = crypto.randomUUID(), today = iso()
const disk = {days: new Map<string, Entry>(), books: new Map<string, Project>(), offline: false}
globalThis.fetch = async (_url, init) => {
  if (disk.offline) throw new TypeError('Offline')
  if (init?.method === 'PUT') {
    const {saveId, editedChapter, editedChapters, projectSize, checkGoal, activity, ...body} = JSON.parse(String(init.body))
    body.revision++
    if (!body.chapters) { disk.days.set(body.date, body); return Response.json(body) }
    activity.revision++
    disk.days.set(activity.date, activity)
    disk.books.set(body.id, body)
    return Response.json({...body, activity})
  }
  return Response.json({entries:[...disk.days.values()], projects:[...disk.books.values()], goal:750, earned:{}})
}
async function open() {
  const store: Store = await import('../src/store.ts?page=' + crypto.randomUUID())
  await store.loadAll()
  await store.findDraftFiles()
  return store
}
function reset() {
  disk.offline = false
  disk.days.clear(); disk.books.clear(); files.clear(); messages.length = 0
  window.localStorage.clear()
}
function type(store: Store, text: string) {
  const entry = store.entryFor(today)
  recordEdit(entry, text, Date.now(), 0, 'insertText')
  store.mark(null, entry)
  return entry
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

test('typing is in a file within a second, without a write for every key, and a save removes it', async t => {
  reset()
  const store = await open()
  disk.offline = true
  t.after(() => store.discardLocal())
  type(store, 'First.')
  assert.equal(files.size, 1)
  for (const text of ['First. S', 'First. Se', 'First. Sec']) type(store, text)
  assert.equal(messages.filter(m => m.action === 'draft').length, 1)
  await wait(950)
  assert.equal(messages.filter(m => m.action === 'draft').length, 2)
  assert.equal((written()[0]?.entry as Entry).text, 'First. Sec')
  type(store, 'First. Second.')
  store.keepDraftNow()
  assert.equal((written()[0]?.entry as Entry).text, 'First. Second.')
  // A failed save never removes it.
  assert.equal(await store.flush(), false)
  assert.equal(files.size, 1)
  disk.offline = false
  assert.equal(await store.flush(), true)
  assert.equal(files.size, 0)
  assert.equal(disk.days.get(today)?.text, 'First. Second.')
  await wait(1100)
  assert.equal(files.size, 0)
})

test('a save that the page never hears of leaves no older words behind', async t => {
  reset()
  const store = await open(), real = globalThis.fetch
  t.after(() => { globalThis.fetch = real; store.discardLocal() })
  type(store, 'The boat')
  type(store, 'The boat left')
  assert.equal((written()[0]?.entry as Entry).text, 'The boat', 'The file still waits for its turn.')
  const saved = new Promise<void>(resolve => {
    globalThis.fetch = async (url, init) => {
      if (init?.method !== 'PUT') return real(url, init)
      await real(url, init)
      resolve()
      return new Promise<Response>(() => {}) // The app is killed here.
    }
  })
  void store.flush()
  await saved
  assert.equal(disk.days.get(today)?.text, 'The boat left')
  assert.equal((written()[0]?.entry as Entry).text, 'The boat left')
})

test('words typed during a save keep their file', async t => {
  reset()
  const store = await open(), request = globalThis.fetch
  t.after(() => { store.discardLocal(); globalThis.fetch = request })
  type(store, 'One.')
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  let first = true
  globalThis.fetch = async (url, init) => {
    if (init?.method === 'PUT' && first) { first = false; await held; return request(url, init) }
    if (init?.method === 'PUT') throw new TypeError('Offline')
    return request(url, init)
  }
  const saving = store.flush()
  type(store, 'One. Two.')
  release()
  assert.equal(await saving, false)
  store.keepDraftNow()
  assert.equal((written()[0]?.entry as Entry).text, 'One. Two.')
})

test('a manuscript draft holds the page and the changed chapter, and reopens whole', async t => {
  reset()
  const store = await open()
  const book: Project = {id, title:'Harbour', kind:'book', archived:false, revision:0, updatedAt:1, cast:[['Carver', 'Old Man Carver']],
    chapters:[{id:other, title:'Long', text:'Unchanged '.repeat(500).trim()}, {id:crypto.randomUUID(), title:'Two', text:''}]}
  const entry = store.entryFor(today), chapter = book.chapters[1]
  assert.ok(chapter)
  store.projects.set(id, book)
  recordManuscriptEdit(entry, book, chapter, 'Began.', Date.now(), 'insertText')
  store.mark(book, entry, chapter.id)
  assert.ok(await store.flush())
  disk.offline = true
  recordManuscriptEdit(entry, book, chapter, 'Began. And went on.', Date.now(), 'insertText')
  store.mark(book, entry, chapter.id)
  store.keepDraftNow()
  const [draft] = written()
  const saved = draft?.project as Project
  assert.equal((draft?.entry as Entry).date, today)
  assert.equal(saved.chapters[0]?.text, undefined)
  assert.equal(saved.chapters[1]?.text, 'Began. And went on.')
  assert.equal(JSON.stringify(draft).includes('Unchanged Unchanged'), false)
  // iOS emptied the page's own storage and killed it.
  window.localStorage.clear()
  disk.offline = false
  const reopened = await open()
  t.after(() => store.discardLocal())
  const [found] = reopened.drafts()
  assert.deepEqual(found?.changed, [chapter.id])
  assert.deepEqual(found?.project, JSON.parse(JSON.stringify(book)))
  assert.equal(dailyCount(found?.entry ?? undefined), dailyCount(entry))
  assert.ok(found)
  assert.equal(await reopened.discardDraft(found.key), true)
  assert.equal(files.size, 0)
  assert.deepEqual(reopened.drafts(), [])
})

test('a draft says which parts of the manuscript it changed', async t => {
  reset()
  const store = await open()
  const one = {id:other, title:'One', text:'Alpha.'}, two = {id:crypto.randomUUID(), title:'Two', text:'Beta.'}
  const book: Project = {id, title:'Harbour', kind:'book', archived:false, revision:0, updatedAt:1, chapters:[one, two]}
  const local = () => Object.keys(window.localStorage).map(key => JSON.parse(window.localStorage.getItem(key) ?? '{}'))
  store.stage(book, store.entryFor(today))
  assert.deepEqual(written()[0]?.changed, [one.id, two.id])
  assert.ok(await store.flush())
  disk.offline = true
  t.after(() => store.discardLocal())
  const change = async (edit: (copy: Project) => void, expected: string[]) => {
    const copy = structuredClone(store.projects.get(id)!)
    edit(copy)
    store.stage(copy)
    assert.deepEqual(written()[0]?.changed, expected)
    // The browser's copy holds every chapter, so it needs the list too.
    assert.deepEqual(local()[0].changed, expected)
    assert.equal(local()[0].project.chapters.every((c: {text?: string}) => c.text !== undefined), true)
    store.discardLocal()
  }
  await change(copy => { copy.title = 'Port' }, ['title'])
  await change(copy => { copy.chapters[1]!.title = 'Second' }, ['title:' + two.id])
  await change(copy => { copy.chapters.reverse() }, ['order'])
  await change(copy => { copy.chapters[0]!.text = 'Alph'; copy.chapters.splice(1, 0, {id:'new', title:'', text:'a.'}) }, [one.id, 'new', 'order'])
})

test('of two copies of a draft the newer one wins, and either alone is enough', async () => {
  const draft = (text: string, when: number, journalId?: string) =>
    JSON.stringify({entry:{...blankEntry(shift(today, -1)), text}, project:null, editedChapter:null, when, journalId})
  for (const [local, file, expected] of [[2, 1, 'Page'], [1, 2, 'File'], [2, 2, 'Page'], [0, 2, 'File'], [2, 0, 'Page']] as const) {
    reset()
    const key = 'draft-' + crypto.randomUUID()
    window.localStorage.setItem('ink:' + key, local ? draft('Page', local) : '{"entry":')
    files.set(key, {json:file ? draft('File', file) : '{"entry":', when:9})
    const store = await open()
    assert.deepEqual(store.drafts().map(d => d.entry?.text), [expected])
  }
})

test('damaged files and files from another journal are left out and left alone', async () => {
  reset()
  const entry = {...blankEntry(shift(today, -1)), text:'Good words'}
  files.set('draft-damaged', {json:'{"entry":{"te', when:3})
  files.set('draft-list', {json:'[1]', when:3})
  files.set('draft-other', {json:JSON.stringify({entry, project:null, editedChapter:null, when:3, journalId:crypto.randomUUID()}), when:3})
  files.set('draft-good', {json:JSON.stringify({entry, project:null, editedChapter:null, when:2}), when:2})
  const store = await open()
  assert.deepEqual(store.drafts().map(d => d.key), ['ink:draft-good'])
  assert.equal(files.size, 4)
})

test('a host that cannot write files never holds up typing or saving', async () => {
  reset()
  host.refuse = true
  const store = await open()
  type(store, 'Still here.')
  assert.equal(files.size, 0)
  assert.ok(await store.flush())
  assert.equal(disk.days.get(today)?.text, 'Still here.')
  host.refuse = false
})

test('held words are a draft at once, and are only offered after the page has gone', async () => {
  reset()
  const store = await open()
  store.keepHeld('Typed bet', today, 'Two')
  store.keepHeld('Typed between', today, 'Two')
  assert.equal(files.size, 1)
  assert.deepEqual(store.drafts(), [])
  const next = await open()
  const [draft] = next.drafts()
  assert.equal(draft?.loose, true)
  assert.equal(draft?.entry?.text, 'Typed between')
  store.keepHeld('', today, 'Two')
  assert.equal(files.size, 0)
  assert.equal(window.localStorage.length, 0)
})

test('a word still being composed is a draft at once, and only until the page has it', async () => {
  reset()
  const store = await open()
  store.keepComposed('नम', today, '')
  store.keepComposed('नमस्ते', today, '')
  store.keepHeld('Elsewhere', today, 'Two')
  assert.equal(files.size, 2)
  assert.deepEqual(store.drafts(), [])
  store.keepComposed('', today, '')
  assert.deepEqual(written().map(d => (d.entry as Entry).text), ['Elsewhere'])
  store.keepComposed('अगला', today, '')
  const next = await open()
  assert.deepEqual(next.drafts().map(d => [d.loose, d.entry?.text]), [[true, 'Elsewhere'], [true, 'अगला']])
})
