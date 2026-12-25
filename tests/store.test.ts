// Exercise the app's real ES modules and HTTP server, never the user's journal.
// Run with Node 24 and Python 3.9+ using node --test tests/store.test.ts
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import { env } from 'node:process'
import { fileURLToPath } from 'node:url'
import type { Chapter, Credit, Entry, Project } from '../src/types.ts'
import { badgeCount, blankEntry, chapterCredit, countWords, dailyCount, done, importProject, iso, joinChapters,
  recordEdit, recordManuscriptEdit, replaceChapters, restoreChapters, shift, splitChapter } from '../src/journal.ts'
import { splitScenes } from '../src/scenes.ts'
import { exportBackup, exportText, parseFile, parseImport, parseProjects } from '../src/transfer.ts'
import { badgeStats } from '../src/badges.ts'
import { statsLoader } from '../src/stats-loader.ts'

const serverFile = fileURLToPath(new URL('./stdio_server.py', import.meta.url))
const realFetch = globalThis.fetch
type Store = typeof import('../src/store.ts')
const openTabs = new WeakMap<TestContext, Store[]>()

// Storage keys must be enumerable for the recovery scanner in store.ts.
class MemoryStorage {
  [key: string]: unknown
  getItem(key: string) {
    const value = this[key]
    return typeof value === 'string' ? value : null
  }
  setItem(key: string, value: string) { this[key] = String(value) }
  removeItem(key: string) { delete this[key] }
}

function limitStorage(limit: number) {
  Object.defineProperty(localStorage, 'setItem', {value(key: string, value: string) {
    if (value.length > limit) throw new DOMException('Full', 'QuotaExceededError')
    MemoryStorage.prototype.setItem.call(this, key, value)
  }})
}

const servers = new WeakMap<TestContext, {home:string, stop:()=>Promise<void>}>()
async function startServer(t: TestContext, restart=false) {
  const previous = restart ? servers.get(t) : undefined
  await previous?.stop()
  const home = previous?.home ?? await mkdtemp(join(tmpdir(), 'writing-desk-'))
  const processHandle = spawn(env.PYTHON || 'python3', ['-B', serverFile, '--port', '0'], {
    env: { ...env, WORDS_HOME: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const closed = once(processHandle, 'close')
  async function stop() {
    processHandle.kill()
    await closed
  }
  servers.set(t, {home, stop})
  t.after(async () => {
    await stop()
    if (servers.get(t)?.home !== home || servers.get(t)?.stop === stop) await rm(home, { recursive: true, force: true })
  })
  const output = createInterface({input: processHandle.stdout})
  const [line] = await Promise.race([
    once(output, 'line', {signal: AbortSignal.timeout(8000)}),
    closed.then(() => { throw new Error('The isolated writing server exited before starting.') }),
  ])
  const lines = output[Symbol.asyncIterator]()
  const launch = line.match(/http:\/\/127\.0\.0\.1:\d+\/#key=[a-f0-9]{64}/)?.[0]
  assert.ok(launch, 'expected a launch URL from server.py')
  const location = new URL(launch), {origin, hash} = location
  // Restricted test environments use the same HTTP handler over pipes.
  async function send(url: string, options?: RequestInit) {
    if (!line.startsWith('stdio ')) return realFetch(url, options)
    const {method = 'GET', headers, body} = options ?? {}
    processHandle.stdin.write(JSON.stringify({method, path: url.slice(origin.length),
      headers: Object.fromEntries(new Headers(headers)), body}) + '\n')
    const response = await lines.next()
    assert.ok(!response.done)
    const reply: {status: number, headers: Record<string,string>, body: string} = JSON.parse(response.value)
    return new Response(reply.body, reply)
  }
  const fetch: typeof realFetch = (path, options) => {
    assert.ok(typeof path === 'string')
    assert.match(path, /^\/api\//)
    const headers = new Headers(options?.headers)
    assert.equal(location.href, origin + '/')
    assert.equal(options?.credentials, 'omit')
    assert.equal(options?.redirect, 'error')
    assert.equal(headers.get('X-Wordhoard-Key'), hash.slice(5))
    assert.equal(headers.has('Cookie'), false)
    headers.set('Origin', origin)
    headers.set('Sec-Fetch-Site', 'same-origin')
    return send(origin + path, {...options, headers})
  }
  const history = {replaceState(_state: unknown, _title: string, url: string) {
    location.href = new URL(url, location).href
  }}
  return {fetch, location, history, sessionStorage: new MemoryStorage()}
}

// A different module URL creates the independent in-memory state of a new tab.
// The two tabs still share the same disk journal and localStorage origin.
async function tab(t: TestContext) {
  const tabs = openTabs.get(t)
  assert.ok(tabs)
  const store: Store = await import('../src/store.ts?tab=' + crypto.randomUUID())
  tabs.push(store)
  await store.loadAll()
  return store
}

async function fixture(t: TestContext, request?: typeof fetch) {
  // Clear all pending save timers before restoring globals and stopping Python.
  const tabs: Store[] = []
  openTabs.set(t, tabs)
  t.after(() => tabs.forEach(store => store.discardLocal()))
  const modal = new EventTarget()
  const document = Object.assign(new EventTarget(), {querySelector: () => modal})
  const overrides = {
    document, window: new EventTarget(), localStorage: new MemoryStorage(), ...(request ? {fetch: request} : await startServer(t)),
  }
  for (const [key, value] of Object.entries(overrides)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {value, configurable: true, writable: true})
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  return tab(t)
}

test('the launch key leaves the address bar and survives reload only in session storage', async t => {
  const store = await fixture(t)
  assert.equal(location.hash, '')
  assert.match(sessionStorage.getItem('ink:launch') ?? '', /^[a-f0-9]{64}$/)
  assert.deepEqual(Object.keys(localStorage), [])
  await store.setGoal(300)
  assert.equal((await tab(t)).goal, 300)
})

test('a new launch fragment reauthenticates a live tab without losing its pending edit', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  recordEdit(entry, 'Unsent writing', Date.now())
  store.mark(null, entry)
  const original = sessionStorage.getItem('ink:launch')
  let launches = 0
  window.addEventListener('launchkey', () => launches++)
  location.hash = '#key=invalid'
  window.dispatchEvent(new Event('hashchange'))
  assert.equal(launches, 0)
  assert.equal(sessionStorage.getItem('ink:launch'), original)
  // Simulate the same path being served by a restarted process with a new key.
  const restarted = await startServer(t,true)
  const key = restarted.location.hash
  assert.notEqual(key.slice(5), original)
  globalThis.fetch = restarted.fetch
  restarted.location.hash = ''
  location.hash = key
  const verified = once(window,'launchkey',{signal:AbortSignal.timeout(2000)})
  window.dispatchEvent(new Event('hashchange'))
  await verified
  assert.equal(launches, 1)
  assert.equal(location.hash, '')
  assert.equal(sessionStorage.getItem('ink:launch'), key.slice(5))
  assert.equal(store.unsaved()?.entry, entry)
  assert.equal(await store.flush(), true)
  assert.deepEqual((await store.api('entries')).entries, [entry])
})

test('a replacement fragment from a different journal cannot write or expose a draft with a matching revision', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  recordEdit(day, 'Original', Date.now())
  store.mark(null, day)
  assert.ok(await store.flush())
  const key = sessionStorage.getItem('ink:launch'), send = fetch
  recordEdit(day, 'Original plus draft', Date.now())
  store.mark(null, day)
  await failSave(store)
  const other = await startServer(t)
  const fragment = other.location.hash
  other.location.hash = ''
  const otherDay = blankEntry(day.date)
  recordEdit(otherDay, 'Second journal', Date.now())
  const request = {headers:{'X-Wordhoard-Key':fragment.slice(5)}, credentials:'omit', redirect:'error'} as const
  assert.ok((await other.fetch('/api/entries/'+day.date, {...request, method:'PUT',
    headers:{...request.headers, 'Content-Type':'application/json'}, body:JSON.stringify(otherDay)})).ok)
  let writes=0
  globalThis.fetch = (path, init) => {
    if (init?.method === 'PUT') writes++
    return other.fetch(path, init)
  }
  const refused = once(window,'differentjournal',{signal:AbortSignal.timeout(2000)})
  location.hash = fragment
  window.dispatchEvent(new Event('hashchange'))
  await refused
  assert.equal(sessionStorage.getItem('ink:launch'),key)
  assert.equal(await store.flush(true),false)
  assert.equal(writes,0)
  assert.equal(store.unsaved()?.entry,day)
  location.hash = fragment
  const otherTab = await tab(t)
  assert.equal(otherTab.entryFor().text,otherDay.text)
  assert.deepEqual(otherTab.drafts(),[])
  globalThis.fetch = send
  assert.ok(await store.flush(true))
  assert.deepEqual((await store.api('entries')).entries,[day])
})

test('a pending retry checks identity even if the server still accepts the old key', async t => {
  const store = await fixture(t), entry = store.entryFor()
  recordEdit(entry, 'Keep me here', Date.now())
  store.mark(null, entry)
  await failSave(store)
  const send=fetch
  let writes=0
  globalThis.fetch = async (path,init) => {
    if (path==='/api/health') return Response.json({app:'wordhoard',journalId:crypto.randomUUID()})
    writes++
    return send(path,init)
  }
  assert.equal(await store.flush(true),false)
  assert.equal(writes,0)
  assert.equal(store.unsaved()?.entry,entry)
  assert.match(store.problem()?.message??'',/different journal/)
  globalThis.fetch=send
  assert.ok(await store.flush(true))
})

test('a delayed launch check cannot invalidate a newer verified key',async t=>{
  const store=await fixture(t), send=fetch
  const original=sessionStorage.getItem('ink:launch')
  assert.ok(original)
  const delayed=Promise.withResolvers<Response>()
  const stale='a'.repeat(64)
  globalThis.fetch=(path,init)=>new Headers(init?.headers).get('X-Wordhoard-Key')===stale?delayed.promise:send(path,init)
  location.hash='#key='+stale
  window.dispatchEvent(new Event('hashchange'))
  const accepted=once(window,'launchkey',{signal:AbortSignal.timeout(2000)})
  location.hash='#key='+original
  window.dispatchEvent(new Event('hashchange'))
  await accepted
  delayed.resolve(Response.json({app:'wordhoard',journalId:crypto.randomUUID()}))
  await new Promise(resolve=>setTimeout(resolve,0))
  assert.equal(store.differentJournal,false)
  assert.equal(sessionStorage.getItem('ink:launch'),original)
})

test('native recovery drafts belong to the journal that created them',async t=>{
  const identities=[crypto.randomUUID(),crypto.randomUUID()]
  let current=0
  const fetch: typeof realFetch=async path=>path==='/api/health'?
    Response.json({app:'wordhoard',journalId:identities[current]}):Response.json({entries:[],projects:[]})
  const previous=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'location',{value:new URL('wordhoard://app/'),configurable:true})
  t.after(()=>{
    if(previous)Object.defineProperty(globalThis,'location',previous)
    else Reflect.deleteProperty(globalThis,'location')
  })
  const store=await fixture(t,fetch)
  const day=store.entryFor()
  recordEdit(day,'Journal A',Date.now())
  store.mark(null,day)
  current=1
  const second=await tab(t)
  assert.equal(second.drafts().length,0)
  current=0
  assert.equal((await tab(t)).drafts()[0]?.entry?.text,day.text)
})

function manuscript(store: Store, entry: Entry, text: string) {
  const chapter = {id: crypto.randomUUID(), title: 'The walk', text: ''}
  const book: Project & {credit: Credit} = {
    id: crypto.randomUUID(), title: 'Červený dům', kind: 'book', archived: false,
    revision: 0, updatedAt: 0, chapters: [chapter],
    credit: {date: entry.date, words: 0},
  }
  store.projects.set(book.id, book)
  recordManuscriptEdit(entry, book, chapter, text, Date.now())
  return book
}

test('duplicate manuscript IDs never reach the editor, unrelated documents still open', async t => {
  const store = await fixture(t, async () => Response.json({entries: [], projects: []}))
  const page = store.entryFor(), book = manuscript(store, page, 'One')
  const other = manuscript(store, page, 'Unrelated')
  globalThis.fetch = async () => Response.json({entries: [page], projects: [book, other, {...book, title:'Duplicate'}]})
  await store.loadAll()
  assert.deepEqual([...store.projects.keys()], [other.id])
  assert.ok(store.entries.has(page.date))
})

test('invalid nested response data leaves the loaded journal intact', async t => {
  const empty = () => Response.json({entries: [], projects: []})
  const store = await fixture(t, async () => empty())
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'One chapter')
  const invalid = [
    ['/api/entries', {entries: [{...entry, timeline: [[Date.now(), 'two']]}]}],
    ['/api/entries', {entries: [{...entry, entered: -1}]}],
    ['/api/entries', {entries: [{...entry, importRanges: [0,1]}]}],
    ['/api/entries', {entries: [{...entry, projectGrowth: false}]}],
    ['/api/entries', {entries: [{...entry, origins: [[0,1,'typed',entry.date]]}]}],
    ['/api/entries', {entries: [{...entry, floor: -1}]}],
    ['/api/entries', {entries: [{...entry, manuscripts: {[book.id]:0}}]}],
    ['/api/projects', {projects: [{...book, credit: {...book.credit, growth: '12'}}]}],
    ['/api/projects', {projects: [{...book, removedChapters:[{id:book.chapters[0]?.id, written:1, credit:book.credit}]}]}],
    ['/api/projects', {projects: [{...book, removedChapters:[{id:crypto.randomUUID(), written:-1, credit:book.credit}]}]}],
    ['/api/projects', {projects: [{...book, credit: {...book.credit, pasted: false}}]}],
    ['/api/projects', {projects: [{...book, credit: {...book.credit, imported: -1}}]}],
    ['/api/projects', {projects: [{...book, credit: {...book.credit, remainingImport: -1}}]}],
    ['/api/projects', {projects: [{...book, chapters: book.chapters.map(c => ({...c, writing: [3]}))}]}],
    ['/api/projects', {projects: [{...book, frozen:-1}]}],
    ['/api/projects', {projects: [{...book, chapters: book.chapters.map(c => ({...c, origins:[[0,c.text.length,'typed']]}))}]}],
    ['/api/projects', {projects: [{...book, chapters: book.chapters.map(c => ({...c, sources:{1:c.id}}))}]}],
    ['/api/projects', {projects: [{...book, chapters: book.chapters.map(c => ({...c, importRanges: [2,1]}))}]}],
    ['/api/projects', {projects: [{...book, target: {mode: 'atMost', words: '400'}}]}],
    ['/api/projects', {projects: [{...book, chapters: book.chapters.map(c => ({...c, text: null}))}]}],
  ] as const
  for (const [path, body] of invalid) {
    globalThis.fetch = async url => url === path ? Response.json(body) : empty()
    await assert.rejects(store.loadAll(), /Invalid response/)
    assert.strictEqual(store.entries.get(entry.date), entry)
    assert.strictEqual(store.projects.get(book.id), book)
  }
})

test('a stale tab gets all three backup sections from disk in a single request', async t => {
  const stale = await fixture(t)
  const writer = await tab(t)
  const day = writer.entryFor()
  recordEdit(day, 'Journal from another window', Date.now())
  const book = manuscript(writer, day, 'A later chapter')
  book.removedChapters = [{id:crypto.randomUUID(), written:80,
    credit:{date:day.date, words:0, entered:50, growth:-80}}]
  const chapter = book.chapters[0]
  assert.ok(chapter)
  writer.mark(book, day, chapter.id)
  assert.equal(await writer.flush(), true)
  const send = fetch
  const paths: string[] = []
  globalThis.fetch = async (path, options) => {
    paths.push(String(path))
    return send(path, options)
  }
  const snapshot = await stale.api('backup')
  assert.deepEqual(paths, ['/api/backup'])
  assert.deepEqual(snapshot.entries, [day])
  assert.deepEqual(snapshot.projects, [book])
  assert.equal(snapshot.dayDrafts[0]?.text, chapter.text)
  assert.equal(stale.entries.size, 0)
  assert.equal(stale.projects.size, 0)
  for (const bad of [{dayDrafts: undefined}, {projects: [null]}, {entries: [{...day, projectEntered: -1}]},
    {version:1}, {goal:0}, {projectRevisions:[null]}, {revisions:undefined}]) {
    globalThis.fetch = async () => Response.json({...snapshot, ...bad})
    await assert.rejects(stale.api('backup'), /Invalid response/)
  }
})

test('a project save without the requested daily activity acknowledgement stays pending', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'A'.repeat(100000))
  const chapter = {id: crypto.randomUUID(), title: 'Ending', text: 'Before'}
  book.chapters.push(chapter)
  store.mark(book, entry)
  assert.equal(await store.flush(), true)

  // An incomplete response must never become the baseline for a compact draft.
  limitStorage(10000)
  chapter.text = 'After'
  const send = fetch
  globalThis.fetch = async () => Response.json({...book, revision: 2, updatedAt: Date.now()})
  store.mark(book, entry, chapter.id)
  assert.equal(await store.flush(), false)
  assert.equal(book.revision, 1)
  assert.equal(entry.revision, 1)
  assert.strictEqual(store.unsaved()?.project, book)
  assert.strictEqual(store.unsaved()?.entry, entry)
  globalThis.fetch = send
  assert.deepEqual((await tab(t)).drafts()[0]?.project, book)
  assert.equal(await store.flush(), true)
  assert.equal(book.revision, 2)
  assert.equal(entry.revision, 2)
})

test('the final standalone number earns the goal and survives saving and reopening both writing surfaces', async t => {
  const store=await fixture(t)
  const day=store.entryFor()
  recordEdit(day,'word '.repeat(749)+'\n\n1984',Date.now())
  assert.equal(dailyCount(day),750)
  assert.ok(done(day))
  store.mark(null,day)
  assert.ok(await store.flush())
  const next=store.entryFor(shift(day.date,-1))
  const book=manuscript(store,next,'His name was Sam.\n\n1995')
  store.mark(book,next)
  assert.ok(await store.flush())
  const reopened=await tab(t)
  assert.equal(dailyCount(reopened.entryFor(day.date)),750)
  assert.ok(reopened.entryFor(day.date).completedAt)
  assert.equal(dailyCount(reopened.entryFor(next.date)),5)
  assert.equal(reopened.projects.get(book.id)?.chapters[0]?.written,5)
})

test('unfinished link destinations keep the same credit after saving, reloading and backup', async t => {
  const store=await fixture(t), day=store.entryFor()
  recordEdit(day,'[Source](https://example.org/path',1)
  const book=manuscript(store,day,'[Chapter](https://example.org/map')
  const [chapter]=book.chapters
  assert.ok(chapter)
  assert.equal(dailyCount(day),10)
  store.mark(book,day,chapter.id)
  assert.ok(await store.flush())
  const reopened=await tab(t)
  assert.equal(dailyCount(reopened.entryFor(day.date)),10)
  const snapshot=await reopened.api('backup')
  const raw=exportBackup(snapshot.entries,snapshot.projects,snapshot.dayDrafts)
  const {entries,projects,dayDrafts}=parseImport('links.json',raw,day.date)
  assert.ok(entries[0] && !('fragment' in entries[0]))
  assert.equal(projects[0]?.chapters[0]?.text,chapter.text)
  assert.equal(dayDrafts[0]?.text,chapter.text)
  assert.equal(dailyCount(entries[0]),10)
  const birds=badgeStats(entries,projects,day.date,dayDrafts)
  assert.equal(birds.badges.find(b=>b.key==='bowerbird')?.value,7)
})

test('debounce saves the latest edit without an explicit flush', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  for (const text of ['A', 'A little', 'A little later…']) {
    recordEdit(entry, text, Date.now())
    store.mark(null, entry)
  }
  assert.equal(store.dirty(), true)
  assert.equal(Object.keys(localStorage).length, 1)
  await once(window, 'savestate', {signal: AbortSignal.timeout(5000)})
  assert.equal(store.dirty(), false)
  assert.equal(entry.revision, 1)
  assert.equal(Object.keys(localStorage).length, 0)
  assert.deepEqual((await tab(t)).entryFor(entry.date), entry)
})

test('deep Markdown survives saving, listing and reopening a manuscript', async t => {
  const store = await fixture(t), entry = store.entryFor()
  const stars = '*'.repeat(5000), text = stars + 'Title' + stars
  const book = manuscript(store, entry, text)
  store.mark(book, entry)
  assert.equal(await store.flush(), true)
  const reopened = await tab(t)
  const draft = reopened.projects.get(book.id)
  assert.ok(draft)
  assert.equal(draft.chapters[0]?.text, text)
  assert.equal(draft.chapters.reduce((n, chapter) => n + countWords(chapter.text), 0), 1)
  assert.equal(dailyCount(reopened.entryFor(entry.date)), 1)
})

test('in-flight autosave serializes subsequent edits with the new revision', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const send = fetch
  const requests: [number, string][] = []
  const received = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  globalThis.fetch = async (path, options) => {
    const response = await send(path, options)
    if (options?.method === 'PUT') {
      assert.ok(typeof options.body === 'string')
      const {revision, text}: Entry = JSON.parse(options.body)
      requests.push([revision, text])
      if (requests.length === 1) {
        received.resolve()
        await release.promise
      }
    }
    return response
  }
  recordEdit(entry, 'Beginning', Date.now())
  store.mark(null, entry)
  const first = store.flush()
  await Promise.race([received.promise, first.then(() => assert.fail('save ended too early'))])
  recordEdit(entry, 'Beginning and middle', Date.now())
  store.mark(null, entry)
  recordEdit(entry, 'Beginning and middle and end', Date.now())
  store.mark(null, entry)
  const second = store.flush()
  release.resolve()
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  assert.deepEqual(requests, [
    [0, 'Beginning'], [1, 'Beginning and middle and end'],
  ])
  assert.equal(entry.revision, 2)
  assert.equal(store.problem(), null)
  assert.equal(store.dirty(), false)
  assert.deepEqual((await tab(t)).entryFor(entry.date), entry)
  const history = await store.api(`entries/${entry.date}/revisions`)
  assert.deepEqual(history.entries.map(e => e.text), ['Beginning'])
  const {versions} = await store.api(`entries/${entry.date}/revisions/list`)
  assert.deepEqual(versions, history.entries.map(({revision, updatedAt}) => ({revision, updatedAt})))
  assert.deepEqual(await store.api(`entries/${entry.date}/revisions/1`), history)
})

test('a project and daily credit commit together, with no partial write on a stale entry', async t => {
  const author = await fixture(t)
  const entry = author.entryFor()
  recordEdit(entry, 'Journal notes', Date.now())
  const book = manuscript(author, entry, 'Three manuscript words')
  author.mark(book, entry)
  book.title = 'Revised title'
  author.mark(book) // a rename while autosave is pending must retain the activity
  assert.equal(await author.flush(), true)
  assert.equal(dailyCount(entry), 5)
  assert.equal(book.revision, 1)
  assert.equal(entry.revision, 1)
  const other = await tab(t)
  const staleBook = other.projects.get(book.id)
  const staleEntry = other.entryFor(entry.date)
  assert.ok(staleBook?.chapters[0] && staleBook.credit)
  assert.deepEqual(staleBook, book)
  assert.deepEqual(staleEntry, entry)
  assert.equal('activity' in staleBook, false)

  recordEdit(entry, 'Journal notes from the first tab', Date.now())
  author.mark(book, entry)
  assert.equal(await author.flush(), true)
  recordManuscriptEdit(staleEntry, staleBook, staleBook.chapters[0], staleBook.chapters[0].text + ' more', Date.now())
  other.mark(staleBook, staleEntry)
  assert.equal(await other.flush(), false)
  assert.deepEqual(other.problem()?.conflict, {project: book, entry})
  assert.equal(other.dirty(), true)
  assert.equal(await other.flush(), false)
  recordEdit(entry, 'Another update from the first tab', Date.now())
  author.mark(null, entry)
  assert.equal(await author.flush(), true)
  assert.notEqual(other.problem()?.conflict?.entry?.revision, entry.revision)
  assert.equal(await other.flush(true), false)
  assert.deepEqual(other.problem()?.conflict?.entry, entry)
  const reopened = await tab(t)
  assert.deepEqual(reopened.projects.get(book.id), book)
  assert.deepEqual(reopened.entryFor(entry.date), entry)
  const [draft] = reopened.drafts()
  assert.ok(draft)
  assert.deepEqual(draft.project, staleBook)
  assert.deepEqual(draft.entry, staleEntry)
  assert.equal(other.unsaved()?.entry, staleEntry)
  other.discardLocal()
  assert.equal(other.dirty(), false)
  assert.deepEqual(reopened.drafts(), [])
})

test('a journal page, a goal and two books saved from separate windows never block each other', async t => {
  const novel = await fixture(t), entry = novel.entryFor(), book = manuscript(novel, entry, 'It began.'), [chapter] = book.chapters
  assert.ok(chapter)
  const save = (store: Store, book: Project | null, day: Entry) => (store.mark(book, day), store.flush())
  assert.ok(await save(novel, book, entry))
  const diary = await tab(t), page = diary.entryFor()
  await novel.setGoal(6)
  recordEdit(page, 'Dear diary.', Date.now())
  assert.ok(await save(diary, manuscript(diary, page, 'Other book.'), page))
  recordManuscriptEdit(entry, book, chapter, 'It began. More.', Date.now())
  assert.ok(await save(novel, book, entry))
  recordEdit(page, 'Dear diary. Bye.', Date.now())
  assert.ok(await save(diary, null, page))
  const day = (await tab(t)).entryFor()
  assert.deepEqual(day, page)
  assert.deepEqual([day.text, day.goal, dailyCount(day), day.peakWords, done(day)], ['Dear diary. Bye.', 6, 8, 8, true])
  // Two versions of the page itself still need the writer.
  recordEdit(entry, 'Dear diary. Hello.', Date.now())
  assert.equal(await save(novel, null, entry), false)
})

test('a lost success response and retry never double-count manuscript words', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'Five new words in all.')
  const send = fetch
  globalThis.fetch = async (...args) => {
    const response = await send(...args)
    assert.equal(response.status, 200)
    await response.arrayBuffer()
    throw new TypeError('Response lost after commit')
  }
  store.mark(book, entry)
  assert.equal(await store.flush(), false)
  assert.match(store.problem()?.message ?? '', /Response lost/)
  globalThis.fetch = send
  const next = await tab(t)
  assert.equal(dailyCount(next.entryFor(entry.date)), 5)
  assert.equal(next.projects.get(book.id)?.credit?.words, 5)
  // The server received the draft. Different revision stamps alone are immaterial.
  assert.deepEqual(next.drafts(), [])
  assert.equal(await store.flush(), true)
  assert.equal(store.problem(), null)
  assert.equal(store.dirty(), false)
  assert.equal(book.revision, 1)
  assert.equal(entry.revision, 1)
})

async function failSave(store: Store) {
  const send = fetch
  globalThis.fetch = async () => { throw new TypeError('Offline') }
  try {
    assert.equal(await store.flush(), false)
    assert.match(store.problem()?.message ?? '', /Offline/)
    assert.equal(store.dirty(), true)
  } finally {
    globalThis.fetch = send
  }
}

test('typing after a failed save keeps the failure on screen until a save succeeds', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  recordEdit(entry, 'Before the fault.', Date.now())
  store.mark(null, entry)
  await failSave(store)
  recordEdit(entry, 'Before the fault. More words.', Date.now())
  store.mark(null, entry)
  assert.match(store.problem()?.message ?? '', /Offline/)
  // The page says that saving works again, and must not find the old failure.
  const problems: unknown[] = []
  window.addEventListener('savedrevision', () => problems.push(store.problem()))
  assert.equal(await store.flush(), true)
  // The refused words are saved first, then the newer ones.
  assert.deepEqual(problems, [null, null])
  assert.equal(store.problem(), null)
  assert.equal((await tab(t)).entryFor().text, entry.text)
})

test('offline drafts remain available until a successful retry', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  recordEdit(entry, 'A draft with line breaks.\n\nOne more.', Date.now())
  store.mark(null, entry)
  await failSave(store)
  const reopened = await tab(t)
  assert.deepEqual(reopened.drafts()[0]?.entry, entry)
  assert.equal(await store.flush(), true)
  assert.equal(store.dirty(), false)
  assert.deepEqual(reopened.drafts(), [])
  await reopened.loadAll()
  assert.deepEqual(reopened.entryFor(entry.date), entry)
})

test('a changed daily title with identical body text remains recoverable', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  recordEdit(entry, 'Same body', Date.now())
  store.mark(null, entry)
  assert.equal(await store.flush(), true)
  entry.title = 'A different heading'
  store.mark(null, entry)
  await failSave(store)
  const reopened = await tab(t)
  assert.equal(reopened.drafts()[0]?.entry?.title, entry.title)
})

test('an offline manuscript rename is recoverable even when the chapters are unchanged', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'Already on disk.')
  store.mark(book, entry)
  assert.equal(await store.flush(), true)
  book.title = 'The new working title'
  store.mark(book)
  await failSave(store)
  const reopened = await tab(t)
  assert.equal(reopened.drafts()[0]?.project?.title, book.title)
})

test('archive and credit changes survive recovery even with unchanged titles and text', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'Already on disk.')
  store.mark(book, entry)
  assert.equal(await store.flush(), true)
  const reopened = await tab(t)
  book.archived = true
  store.mark(book)
  await failSave(store)
  assert.deepEqual(reopened.drafts()[0]?.project, book)
  book.archived = false
  book.credit.words = 1
  store.mark(book)
  await failSave(store)
  assert.deepEqual(reopened.drafts()[0]?.project, book)
  store.discardLocal()
  entry.projectWords = 1
  store.mark(null, entry)
  await failSave(store)
  assert.deepEqual(reopened.drafts()[0]?.entry, entry)
})

test('a conflicting daily title cannot be dismissed because the body matches', async t => {
  const first = await fixture(t)
  const entry = first.entryFor()
  recordEdit(entry, 'Body', Date.now())
  first.mark(null, entry)
  await first.flush()
  const other = await tab(t)
  entry.title = 'First title'
  first.mark(null, entry)
  await first.flush()
  const stale = other.entryFor(entry.date)
  stale.title = 'Competing title'
  other.mark(null, stale)
  assert.equal(await other.flush(), false)
  assert.deepEqual(other.problem()?.conflict, {entry})
  assert.equal(other.unsaved()?.entry?.title, 'Competing title')
  assert.deepEqual((await tab(t)).drafts()[0]?.entry, stale)
})

test('a tab without Web Locks still protects its draft while it is open',async t=>{
  const author=await fixture(t), other=await tab(t)
  const previous=Object.getOwnPropertyDescriptor(navigator,'locks')
  Object.defineProperty(navigator,'locks',{value:undefined,configurable:true})
  t.after(()=>{
    if(previous)Object.defineProperty(navigator,'locks',previous)
    else Reflect.deleteProperty(navigator,'locks')
  })
  const channels:BroadcastChannel[]=[]
  Object.assign(window,{BroadcastChannel:class extends BroadcastChannel {
    constructor(name:string){super(name);channels.push(this)}
  }})
  const day=author.entryFor()
  recordEdit(day,'Private draft',Date.now())
  author.mark(null,day)
  await failSave(author)
  const draft=other.drafts()[0]
  assert.ok(draft)
  assert.equal(await other.discardDraft(draft.key),false)
  assert.equal(other.drafts()[0]?.entry?.text,day.text)
  channels.forEach(channel=>channel.close())
  assert.equal(await other.discardDraft(draft.key),true)
  assert.deepEqual(other.drafts(),[])
})

test('only a closed tab’s abandoned conflict can be discarded from a second tab', async t => {
  // Web Locks are released by the browser when a tab closes, even after a crash.
  const held = new Set<string>()
  const locks = {
    async request(name:string, options:object, callback?:(lock:object|null)=>unknown){
      if(typeof options==='function'){
        held.add(name)
        await options({})
        held.delete(name)
      }else return callback?.(held.has(name)?null:{})
    },
  }
  const previous=Object.getOwnPropertyDescriptor(navigator,'locks')
  Object.defineProperty(navigator,'locks',{value:locks,configurable:true})
  t.after(()=>{
    if(previous)Object.defineProperty(navigator,'locks',previous)
    else Reflect.deleteProperty(navigator,'locks')
  })
  const author=await fixture(t), other=await tab(t)
  const day=author.entryFor(), changed=other.entryFor()
  recordEdit(changed,'Saved elsewhere',Date.now())
  other.mark(null,changed)
  assert.ok(await other.flush())
  recordEdit(day,'Keep this draft',Date.now())
  author.mark(null,day)
  assert.equal(await author.flush(),false)
  assert.ok(author.problem()?.conflict)
  const draft=other.drafts()[0]
  assert.ok(draft && !draft.retained)
  await other.discardDraft(draft.key)
  assert.equal(other.drafts()[0]?.entry?.text,day.text)
  held.clear()
  await other.discardDraft(draft.key)
  assert.deepEqual(other.drafts(),[])
  assert.equal((await other.api('entries')).entries[0]?.text,changed.text)
})

test('a stale tab never deletes a newer draft that happens to match its old copy', async t => {
  const author = await fixture(t)
  const entry = author.entryFor()
  entry.title = 'First title'
  recordEdit(entry, 'Body', Date.now())
  author.mark(null, entry)
  await author.flush()
  const stale = await tab(t)
  entry.title = 'Second title'
  author.mark(null, entry)
  await author.flush()
  entry.title = 'First title'
  author.mark(null, entry)
  await failSave(author)
  stale.drafts()
  const reopened = await tab(t)
  assert.equal(reopened.entryFor(entry.date).title, 'Second title')
  assert.deepEqual(reopened.drafts()[0]?.entry, entry)
})

test('a new goal applies to the current and next writing days and leaves yesterday untouched', async t => {
  const store = await fixture(t)
  const today = iso()
  const yesterday = store.entryFor(shift(today, -1))
  recordEdit(yesterday, 'A separate entry', Date.now())
  store.mark(null, yesterday)
  await store.flush()
  await store.setGoal(3)
  const entry = store.entryFor(today)
  assert.equal(entry.goal, 3)
  recordEdit(entry, 'One two three', Date.now())
  store.mark(null, entry)
  await store.flush()
  assert.equal(done(entry), true)
  await store.setGoal(9)
  assert.equal(done(entry), false)
  assert.equal(entry.completedAt, null)
  const reopened = await tab(t)
  assert.equal(reopened.goal, 9)
  assert.equal(reopened.entryFor(today).goal, 9)
  assert.equal(reopened.entryFor(shift(today, 1)).goal, 9)
  assert.deepEqual(reopened.entryFor(yesterday.date), {...yesterday,survivors:yesterday.live})
  assert.equal(yesterday.goal, 750)
  await assert.rejects(reopened.setGoal(0))
  assert.equal((await store.api('settings')).goal, 9)
})

test('a stale goal change leaves both the saved day and global setting unchanged', async t => {
  const writer = await fixture(t)
  await writer.setGoal(750)
  const day = writer.entryFor()
  recordEdit(day, 'First words', Date.now())
  writer.mark(null, day)
  assert.equal(await writer.flush(), true)
  const stale = await tab(t)
  const original = structuredClone(stale.entryFor())
  recordEdit(day, 'More recent words', Date.now())
  writer.mark(null, day)
  assert.equal(await writer.flush(), true)
  await assert.rejects(stale.setGoal(300), /different version/)
  assert.deepEqual(stale.entryFor(), original)
  assert.equal(stale.goal, 750)
  assert.equal(stale.dirty(), false)
  const reopened = await tab(t)
  assert.equal(reopened.goal, 750)
  assert.deepEqual(reopened.entryFor(), day)
  assert.equal(reopened.entryFor().goal, 750)
})

test('the first journal save adopts a goal changed on a blank day and retains edits made during the check', async t => {
  const stale = await fixture(t)
  const day = stale.entryFor()
  await (await tab(t)).setGoal(50)
  let updates = 0
  window.addEventListener('goalupdated', () => updates++)
  const send = fetch, received = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const requests: [number, number, boolean | undefined, number][] = []
  globalThis.fetch = async (path, init) => {
    const response = await send(path, init)
    if (init?.method === 'PUT') {
      const {revision,goal,checkGoal} = JSON.parse(String(init.body))
      requests.push([revision, goal, checkGoal, response.status])
      if (requests.length === 1) {
        received.resolve()
        await release.promise
      }
    }
    return response
  }
  recordEdit(day, 'word '.repeat(40), Date.now())
  stale.mark(null, day)
  const saving = stale.flush()
  await received.promise
  recordEdit(day, 'word '.repeat(60), Date.now())
  stale.mark(null, day)
  release.resolve()
  assert.equal(await saving, true)
  assert.equal(stale.goal, 50)
  assert.equal(day.goal, 50)
  assert.equal(updates, 1)
  assert.ok(done(day))
  assert.equal((await tab(t)).entryFor().text, 'word '.repeat(60))
  recordEdit(day, day.text + 'more', Date.now())
  stale.mark(null, day)
  assert.equal(await stale.flush(), true)
  assert.deepEqual(requests, [[0,750,true,412], [0,50,true,200], [1,50,undefined,200]])
  assert.deepEqual((await tab(t)).entryFor(), day)
})

test('a first staged manuscript save corrects stale completion timing and survives a lost retry reply', async t => {
  const stale = await fixture(t)
  await stale.setGoal(50)
  const original = stale.entryFor(), day = structuredClone(original)
  await (await tab(t)).setGoal(750)
  const project = manuscript(stale, day, 'word '.repeat(60))
  const chapter = project.chapters[0]
  assert.ok(chapter && day.completedAt)
  stale.stage(project, day, [chapter.id])
  const send = fetch, replies: number[] = []
  globalThis.fetch = async (path, init) => {
    const response = await send(path, init)
    if (init?.method === 'PUT') {
      replies.push(response.status)
      if (response.ok && replies.length===2) {
        await response.arrayBuffer()
        throw Error('Lost reply')
      }
    }
    return response
  }
  assert.equal(await stale.flush(), false)
  assert.deepEqual(replies, [412,200])
  assert.equal(stale.goal, 750)
  assert.equal(original.goal, 750)
  assert.equal(day.completedAt, null)
  assert.equal(day.breaksAtGoal, undefined)
  assert.equal(done(day), false)
  assert.equal(await stale.flush(), true)
  assert.deepEqual(replies, [412,200,200])
  const saved = await stale.api('backup')
  assert.deepEqual(saved.entries, [day])
  assert.deepEqual(saved.projects, [project])
  assert.equal(saved.dayDrafts[0]?.text, chapter.text)
})

test('an existing day takes precedence over a changed goal on a stale first save', async t => {
  const stale = await fixture(t), writer = await tab(t)
  const day = stale.entryFor()
  await writer.setGoal(50)
  const saved = writer.entryFor()
  recordEdit(saved, 'In the first window', Date.now())
  writer.mark(null, saved)
  assert.equal(await writer.flush(), true)
  recordEdit(day, 'In the second window', Date.now())
  stale.mark(null, day)
  assert.equal(await stale.flush(), false)
  assert.deepEqual(stale.problem()?.conflict?.entry, saved)
  assert.equal(day.goal, 750)
  assert.equal(day.text, 'In the second window')
  assert.deepEqual((await tab(t)).entryFor(), saved)
})

test('malformed goal replies do not change the draft and repeated changes get only one immediate retry', async t => {
  const store = await fixture(t), day = store.entryFor()
  recordEdit(day, 'Keep this draft', Date.now())
  store.mark(null, day)
  const send=fetch
  for (const goal of [undefined, '50', -1, 0, 100001, 750]) {
    globalThis.fetch = async (path,init) => path==='/api/health' ? send(path,init) : Response.json({goal}, {status:412})
    assert.equal(await store.flush(), false)
    assert.equal(day.goal, 750)
    assert.equal(store.goal, 750)
  }
  let attempts = 0
  globalThis.fetch = async (path,init) => path==='/api/health' ? send(path,init) : Response.json({goal:++attempts * 50}, {status:412})
  assert.equal(await store.flush(), false)
  assert.equal(attempts, 2)
  assert.equal(day.text, 'Keep this draft')
  assert.equal(store.unsaved()?.entry, day)
})

test('retry after a lost goal reply confirms both changes without rewriting the entry', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  recordEdit(day, 'First words', Date.now())
  store.mark(null, day)
  assert.equal(await store.flush(), true)
  const send = fetch
  globalThis.fetch = async (...args) => {
    await (await send(...args)).arrayBuffer()
    throw Error('Lost reply')
  }
  await assert.rejects(store.setGoal(300), /Lost reply/)
  assert.equal(store.goal, 750)
  assert.equal(day.goal, 750)
  globalThis.fetch = send
  await store.setGoal(300)
  assert.equal(day.revision, 2)
  assert.equal(day.goal, 300)
  const reopened = await tab(t)
  assert.equal(reopened.goal, 300)
  assert.deepEqual(reopened.entryFor(), day)
})

test('a settings acknowledgement must include the matching saved day before either local goal changes', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  store.mark(null, day)
  assert.equal(await store.flush(), true)
  const saved = {...day, goal:300, revision:2}
  for (const entry of [null, undefined, {...saved, date:shift(day.date, -1)}, {...saved, revision:1}, {...saved, goal:750}]) {
    globalThis.fetch = async () => Response.json({goal:300, entry})
    await assert.rejects(store.setGoal(300), /confirm/)
    assert.equal(day.goal, 750)
    assert.equal(day.revision, 1)
    assert.equal(store.goal, 750)
  }
})

test('backup transfer restores a custom heading and manuscript credit to an empty journal', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  entry.title = 'A morning in Prague 📝'
  recordEdit(entry, 'Ráno.\n\nЗаедно.', Date.now())
  const book = manuscript(store, entry, 'A short chapter.')
  book.target = {mode: 'atLeast', words: 120000, deadline: '2032-02-29'}
  const chapter = book.chapters[0]
  assert.ok(chapter)
  book.written = 302
  chapter.written = 280
  book.credit.pasted = 425
  store.mark(book, entry)
  assert.equal(await store.flush(), true)
  const backup = exportBackup([...store.entries.values()], [...store.projects.values()])
  const entries = parseFile('backup.json', backup)
  const projects = parseProjects('backup.json', backup)
  assert.deepEqual(entries, [entry])
  assert.deepEqual(projects, [book])
  const [asText] = parseFile('journal.txt', exportText(entries))
  assert.ok(asText)
  assert.equal(asText.title, entry.title)
  assert.equal(asText.text, entry.text)

  Object.assign(globalThis, await startServer(t))
  const restored = await tab(t)
  assert.equal(restored.entries.size, 0)
  assert.equal(restored.projects.size, 0)
  assert.deepEqual(await restored.api('import', 'POST', {entries, projects}), {
    imported: 1, skipped: 0, projectsImported: 1, projectsSkipped: 0,
  })
  await restored.loadAll()
  assert.deepEqual(restored.entryFor(entry.date), entry)
  assert.deepEqual(restored.projects.get(book.id), book)
  assert.equal(dailyCount(restored.entryFor(entry.date)), 5)
  assert.deepEqual(await restored.api('import', 'POST', {entries, projects}), {
    imported: 0, skipped: 1, projectsImported: 0, projectsSkipped: 1,
  })
})

test('chapter IDs travel only with activity and preserve both chapters on the same day', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  const book = manuscript(store, day, 'Chapter one.')
  const [first] = book.chapters
  assert.ok(first)
  const second: Chapter = {id: crypto.randomUUID(), title: 'After dark', text: 'Chapter two.',
    origins:[[0,12,'imported']], frozen:0}
  book.chapters.push(second)
  assert.throws(() => store.mark(book, null, first.id))
  assert.throws(() => store.mark(book, day, crypto.randomUUID()))
  store.mark(book, day, first.id)
  book.title = 'Revised title'
  store.mark(book)
  assert.throws(() => store.mark(book, day, second.id), /before switching/)
  assert.equal(await store.flush(), true)
  store.mark(book, day, second.id)
  assert.equal(await store.flush(), true)
  const {chapters} = await store.api(`entries/${day.date}/chapters`)
  assert.deepEqual(chapters.map(c => c.chapterId).sort(), [first.id, second.id].sort())
  for (const chapter of chapters) {
    assert.equal(chapter.projectTitle, book.title)
    assert.equal(chapter.text, book.chapters.find(c => c.id === chapter.chapterId)?.text)
  }
  const snapshots = await store.api('day-drafts')
  assert.equal(snapshots.dayDrafts.every(c => c.date === day.date), true)
  assert.equal('editedChapter' in book, false)
  const reopened = await tab(t)
  assert.deepEqual(reopened.projects.get(book.id), book)
  assert.equal(reopened.entryFor(day.date).projectWords, 2)
  assert.equal('chapters' in reopened.entryFor(day.date), false)
  const loader = statsLoader(reopened.entries, reopened.projects, day.date, reopened.journalHeaders)
  const send = fetch
  globalThis.fetch = (path, options) => {
    assert.equal(path, '/api/day-drafts')
    assert.ok(new Headers(options?.headers).get('X-Wordhoard-Journal'))
    return send(path, options)
  }
  const report = await loader.book(book)
  assert.equal(report.historyUnavailable, undefined)
  assert.equal(report.days[0]?.total, 4)
})

test('Book reads frozen daily credit after a later restore and a full backup round trip', async t => {
  const store = await fixture(t)
  const first = store.entryFor('2026-01-01')
  const book = manuscript(store, first, '')
  const c = book.chapters[0]
  assert.ok(c)
  const empty = structuredClone(book.chapters)
  store.mark(book, first, c.id)
  assert.equal(await store.flush(), true)

  const day = store.entryFor('2026-03-01')
  const pasted = 'rain '.repeat(500)
  recordManuscriptEdit(day, book, c, '\n', 1, 'insertParagraph')
  recordManuscriptEdit(day, book, c, pasted, 2, 'insertFromPaste')
  recordManuscriptEdit(day, book, c, pasted.slice(1000), 3, 'deleteByCut')
  recordManuscriptEdit(day, book, c, pasted, 4, 'historyUndo')
  store.mark(book, day, c.id)
  assert.equal(await store.flush(), true)
  const report = () => statsLoader(store.entries,store.projects,day.date,store.journalHeaders).book(book)
  assert.equal((await report()).days.at(-1)?.added, 0)
  recordManuscriptEdit(day, book, c, pasted + "**Simon**'s house[^1].\n\n[^1]: Excluded words", 5)
  store.mark(book, day, c.id)
  assert.equal(await store.flush(), true)
  const before = await report()
  assert.equal(before.change30, 2)
  assert.equal(dailyCount(day), 2)

  const later = store.entryFor(shift(day.date, 1))
  restoreChapters(later, book, empty)
  store.stage(book, later, [c.id])
  assert.equal(await store.flush(), true)
  const reopened = await tab(t)
  const current = reopened.projects.get(book.id)
  assert.ok(current)
  const after = await statsLoader(reopened.entries,reopened.projects,later.date,reopened.journalHeaders).book(current)
  assert.deepEqual(after.days.slice(0,2), before.days)
  assert.deepEqual(after.days.at(-1), {date:later.date,total:0,added:0,removed:502,baseline:0})
  assert.equal(after.change30, -500)
  assert.equal(after.size, 0)
  const {entries,projects,dayDrafts} = await store.api('backup')
  assert.deepEqual(dayDrafts.map(d=>[d.chapterWords,d.projectWords,d.projectSize]), [[0,0,0],[2,2,502],[0,0,0]])
  assert.deepEqual(dayDrafts[1]?.origins, c.origins)
  const backup = parseImport('book.json',exportBackup(entries,projects,dayDrafts),later.date)
  Object.assign(globalThis,await startServer(t))
  const restored = await tab(t)
  await restored.importWriting(backup,()=>{})
  await restored.loadAll()
  const copy = restored.projects.get(book.id)
  assert.ok(copy)
  const loader = statsLoader(restored.entries,restored.projects,later.date,restored.journalHeaders)
  const data = await loader.book(copy)
  assert.deepEqual(data.days,after.days)
  assert.equal(data.change30,after.change30)
  const draft = backup.dayDrafts[1]
  assert.ok(draft)
  draft.chapterWords = 3
  assert.equal((await restored.checkImport(backup)).conflicts.length,1)
})

for (const typed of [false,true]) for (const half of [0,1]) {
  test('a saved restore after editing half '+(half+1)+' of a '+(typed?'new':'prior')+' split restores the original credit', async t => {
    const store = await fixture(t), first = store.entryFor('2026-01-01'), day = store.entryFor('2026-03-01')
    const text = 'word '.repeat(typed?200:198)
    const book = manuscript(store,first,typed?'':text)
    const [left] = book.chapters
    assert.ok(left)
    store.mark(book,first,left.id)
    assert.ok(await store.flush())
    if (typed) {
      recordManuscriptEdit(day,book,left,text,1)
      store.mark(book,day,left.id)
      assert.ok(await store.flush())
    }
    const revision = book.revision
    const right = {id:crypto.randomUUID(),title:'',text:''}
    splitChapter(left,right,text.length/2,book,day)
    book.chapters.push(right)
    store.stage(book,day,[left.id,right.id])
    assert.ok(await store.flush())
    const writer = await tab(t)
    const split = writer.projects.get(book.id), part = split?.chapters[half], activity = writer.entryFor(day.date)
    assert.ok(split && part)
    recordManuscriptEdit(activity,split,part,part.text+'fresh',2)
    writer.mark(split,activity,part.id)
    assert.ok(await writer.flush())
    const [version] = (await writer.api(`projects/${book.id}/revisions/${revision}`)).projects
    assert.ok(version)
    restoreChapters(activity,split,version.chapters,3)
    writer.stage(split,activity,[left.id])
    assert.ok(await writer.flush())
    const reopened = await tab(t), restored = reopened.projects.get(book.id)
    assert.ok(restored)
    const {chapters} = await reopened.api(`entries/${day.date}/chapters`)
    assert.deepEqual(chapters.map(c=>[c.chapterId,c.text,c.chapterWords]),[[left.id,text,typed?200:0]])
    assert.deepEqual(chapters[0]?.origins,version.chapters[0]?.origins)
    const stats = await statsLoader(reopened.entries,reopened.projects,day.date,reopened.journalHeaders).book(restored)
    assert.deepEqual([dailyCount(reopened.entryFor(day.date)),stats.change30,stats.days.at(-1)?.added],
      typed?[200,200,200]:[0,0,0])
  })
}

for (const cut of [true,false]) test('a join preserves the origins of '+(cut?'cuts and new writing':'rewrites and pasted words'),async t=>{
  const store = await fixture(t), first = store.entryFor('2026-01-01'), day = store.entryFor('2026-03-01')
  const book = manuscript(store,first,'one two three'), left = book.chapters[0]
  const right = {id:crypto.randomUUID(),title:'',text:''}
  assert.ok(left)
  book.chapters.push(right)
  store.mark(book,first,left.id)
  assert.ok(await store.flush())
  recordManuscriptEdit(day,book,left,'',1,'deleteByCut')
  if (!cut) recordManuscriptEdit(day,book,left,'new words now',2)
  store.mark(book,day,left.id)
  assert.ok(await store.flush())
  recordManuscriptEdit(day,book,right,cut?'four five six seven eight':'paste '.repeat(100),3,cut?'insertText':'insertFromPaste')
  store.mark(book,day,right.id)
  assert.ok(await store.flush())
  const report = async () => (await statsLoader(store.entries,store.projects,day.date,store.journalHeaders).book(book)).days.at(-1)
  const before = await report()
  assert.ok(before)
  assert.equal(before.added,cut?5:3)
  joinChapters(left,right,day.date)
  book.chapters.pop()
  store.stage(book,day,[left.id],{finish(){},deleting:false,joinedChapter:right.id})
  assert.ok(await store.flush())
  assert.deepEqual(await report(),before)
  recordManuscriptEdit(day,book,left,left.text+' fresh',4)
  store.mark(book,day,left.id)
  assert.ok(await store.flush())
  assert.deepEqual(await report(),{...before,added:before.added+1,total:before.total+1})
  const {entries,projects,dayDrafts} = await store.api('backup')
  const backup = parseImport('joined.json',exportBackup(entries,projects,dayDrafts),day.date)
  assert.deepEqual(backup.dayDrafts,dayDrafts)
  assert.deepEqual(backup.projects,projects)
  const tail = {id:crypto.randomUUID(),title:'',text:''}
  splitChapter(left,tail,left.text.indexOf(' ')+1,book,day)
  book.chapters.push(tail)
  store.stage(book,day,[left.id,tail.id])
  assert.ok(await store.flush())
  assert.deepEqual(await report(),{...before,added:before.added+1,total:before.total+1})
})

test('restoring the chapters of a saved join after revising the second half recovers both origins',async t=>{
  const store = await fixture(t), day = store.entryFor('2026-03-01')
  const book = manuscript(store,day,'north '.repeat(100)), left = book.chapters[0]
  const right = {id:crypto.randomUUID(),title:'',text:''}
  assert.ok(left)
  book.chapters.push(right)
  store.mark(book,day,left.id)
  assert.ok(await store.flush())
  recordManuscriptEdit(day,book,right,'south '.repeat(100),2)
  store.mark(book,day,right.id)
  assert.ok(await store.flush())
  const original = structuredClone(book.chapters)
  joinChapters(left,right,day.date)
  book.chapters.pop()
  store.stage(book,day,[left.id],{finish(){},deleting:false,joinedChapter:right.id})
  assert.ok(await store.flush())
  recordManuscriptEdit(day,book,left,left.text.replace('south','east'),3)
  store.mark(book,day,left.id)
  assert.ok(await store.flush())
  const reopened = await tab(t), joined = reopened.projects.get(book.id), activity = reopened.entryFor(day.date)
  assert.ok(joined)
  restoreChapters(activity,joined,original,4)
  reopened.stage(joined,activity,[left.id,right.id])
  assert.ok(await reopened.flush())
  const {chapters} = await reopened.api(`entries/${day.date}/chapters`)
  assert.deepEqual(chapters.map(c=>[c.chapterWords,c.projectWords,c.projectSize]),[[100,200,200],[100,200,200]])
  assert.deepEqual(chapters.map(c=>c.origins),original.map(c=>c.origins))
  assert.equal(dailyCount(activity),200)
})

test('deleting an untouched chapter measures the final size and the entire cut after reloading a backup',async t=>{
  const store = await fixture(t), first = store.entryFor('2026-01-01'), day = store.entryFor('2026-03-01')
  const book = manuscript(store,first,'word '.repeat(1000)), old = book.chapters[0]
  const newChapter = {id:crypto.randomUUID(),title:'',text:''}
  assert.ok(old)
  book.chapters.push(newChapter)
  store.mark(book,first,old.id)
  assert.ok(await store.flush())
  recordManuscriptEdit(day,book,newChapter,'one two three four five',1)
  store.mark(book,day,newChapter.id)
  assert.ok(await store.flush())
  restoreChapters(day,book,[newChapter],2)
  store.stage(book,day)
  assert.ok(await store.flush())
  const {entries,projects,dayDrafts} = await store.api('backup')
  const backup = parseImport('deleted.json',exportBackup(entries,projects,dayDrafts),day.date)
  Object.assign(globalThis,await startServer(t))
  const restored = await tab(t)
  await restored.importWriting(backup,()=>{})
  await restored.loadAll()
  const copy = restored.projects.get(book.id)
  assert.ok(copy)
  const data = await statsLoader(restored.entries,restored.projects,day.date,restored.journalHeaders).book(copy)
  assert.deepEqual(data.days.at(-1),{date:day.date,total:5,added:5,removed:1000,baseline:0})
  assert.equal(data.change30,-995)
  const {chapters} = await restored.api(`entries/${day.date}/chapters`)
  assert.deepEqual(chapters.map(c=>c.chapterId),[newChapter.id])
})

test('an older manuscript import cannot hide the first journal use of its words from Bowerbird', async t => {
  const store = await fixture(t), date = '2026-01-01', today = '2026-01-02'
  const text = Array.from({length:100}, (_,i)=>'word'+i).join(' ')
  const credit = {date, words:0, entered:0, growth:100}
  const chapter = {id:crypto.randomUUID(), title:'', text, written:0, credit}
  const book: Project = {id:crypto.randomUUID(), title:'Old', kind:'book', archived:false, revision:1,
    updatedAt:1, chapters:[chapter], written:0, credit:{...credit, imported:100}}
  // The old dated copy has just a final balance, without the input counters.
  const draft = {date, projectId:book.id, chapterId:chapter.id, projectTitle:book.title, title:'', text,
    updatedAt:1, chapterWords:0, projectWords:0}
  await store.importWriting({entries:[], projects:[book], dayDrafts:[draft]}, ()=>{})
  const writer = await tab(t), day = writer.entryFor(today)
  const saved = writer.projects.get(book.id), first = saved?.chapters[0]
  assert.ok(saved && first)
  assert.deepEqual(await writer.badgeDrafts(today), [draft])
  recordManuscriptEdit(day, saved, first, text+'.', 2)
  writer.mark(saved, day, first.id)
  assert.ok(await writer.flush())
  recordEdit(day, text, 3)
  writer.mark(null, day)
  assert.ok(await writer.flush())
  const drafts = await writer.badgeDrafts(today)
  const {badges} = badgeStats(writer.entries, writer.projects, today, drafts)
  assert.equal(badges.find(b=>b.key==='bowerbird')?.value, 100)
  assert.deepEqual(drafts[0], {...draft, typed:[]})
})

test('restoring just the manuscript title leaves a quiet chapter eligible for Salmon', async t => {
  const store = await fixture(t), first = store.entryFor('2026-01-01')
  const book = manuscript(store, first, 'Opening line.')
  const opening = book.chapters[0]
  assert.ok(opening)
  store.mark(book, first, opening.id)
  assert.ok(await store.flush())
  book.title = 'Revised title'
  store.mark(book)
  assert.ok(await store.flush())

  const [old] = (await store.api(`projects/${book.id}/revisions/1`)).projects
  assert.ok(old)
  const day = store.entryFor(shift(first.date, 60))
  book.title = old.title
  restoreChapters(day, book, old.chapters)
  store.stage(book, day, [opening.id])
  assert.ok(await store.flush())

  const later = store.entryFor(shift(day.date, 1)), chapter = book.chapters[0]
  assert.ok(chapter)
  recordManuscriptEdit(later, book, chapter, chapter.text+' rain'.repeat(500), 1)
  store.mark(book, later, chapter.id)
  assert.ok(await store.flush())
  const {entries, projects, dayDrafts} = await store.api('backup')
  const salmon = badgeStats(entries, projects, later.date, dayDrafts).badges.find(b=>b.key==='salmon')
  assert.equal(salmon?.earnedOn, later.date)
})

test('undoing a pure split leaves the inactivity period intact in Salmon and Book Stats', async t => {
  const store = await fixture(t), first = store.entryFor('2026-01-01')
  const book = manuscript(store,first,'First paragraph.\n\nSecond paragraph.')
  const [opening] = book.chapters
  assert.ok(opening)
  store.mark(book,first,opening.id)
  assert.ok(await store.flush())
  const quiet = store.entryFor(shift(first.date,59))
  const second = {id:crypto.randomUUID(),title:'',text:''}
  splitChapter(opening,second,opening.text.indexOf('Second'),book,quiet)
  book.chapters.push(second)
  store.stage(book,quiet,[opening.id,second.id])
  assert.ok(await store.flush())
  const [version] = (await store.api(`projects/${book.id}/revisions/1`)).projects
  assert.ok(version)
  restoreChapters(quiet,book,version.chapters)
  store.stage(book,quiet,[opening.id])
  assert.ok(await store.flush())

  const reopened = await tab(t), day = reopened.entryFor(shift(quiet.date,1))
  const restored = reopened.projects.get(book.id), chapter = restored?.chapters[0]
  assert.ok(restored && chapter)
  recordManuscriptEdit(day,restored,chapter,chapter.text+' rain'.repeat(500),1)
  reopened.mark(restored,day,chapter.id)
  assert.ok(await reopened.flush())
  const {entries,projects,dayDrafts} = await reopened.api('backup')
  const salmon = badgeStats(entries,projects,day.date,dayDrafts).badges.find(b=>b.key==='salmon')
  assert.equal(salmon?.earnedOn,day.date)
  const report = await statsLoader(reopened.entries,reopened.projects,day.date,reopened.journalHeaders).book(restored)
  assert.equal(report.chapters[0]?.days,2)
})

test('a legacy monthly import keeps its hour in Stats without earning Deep focus on reload', async t => {
  const store = await fixture(t), date = '2026-01-01'
  const legacy = {...blankEntry(date), revision:1, text:'import '.repeat(150), entered:0, activeMs:3600000}
  await store.importWriting(parseImport('legacy.json', exportBackup([legacy]), date), ()=>{})
  const writer = await tab(t), day = writer.entryFor(date)
  const minutes = (entry: Entry) => badgeStats([entry], [], date).badges.find(b=>b.key==='deep-focus')?.value
  assert.equal(minutes(day), 0)
  recordEdit(day, day.text+'Rain', 1000)
  recordEdit(day, day.text+' falls', 61000, 1000)
  writer.mark(null, day)
  assert.ok(await writer.flush())
  const saved = (await tab(t)).entryFor(date)
  assert.equal(saved.activeMs, 61*60000)
  assert.equal(minutes(saved), 1)
})

test('deleting today’s writing keeps the dated prose but updates its credit and size', async t => {
  const store = await fixture(t)
  const first = store.entryFor('2026-01-01')
  const book = manuscript(store, first, 'Opening line')
  const opening = book.chapters[0]
  assert.ok(opening)
  store.mark(book, first, opening.id)
  assert.equal(await store.flush(), true)
  const day = store.entryFor('2026-03-01')
  const c: Chapter = {id:crypto.randomUUID(), title:'Later', text:''}
  book.chapters.push(c)
  recordManuscriptEdit(day, book, c, 'written '.repeat(100), 1)
  store.mark(book, day, c.id)
  assert.equal(await store.flush(), true)
  assert.equal(dailyCount(day), 100)
  restoreChapters(day, book, [opening], 2)
  store.stage(book, day)
  assert.equal(await store.flush(), true)
  assert.equal(dailyCount(day), 0)
  const {chapters} = await store.api(`entries/${day.date}/chapters`)
  assert.deepEqual(chapters.map(row=>[row.text,row.origins,row.chapterWords,row.projectSize]), [[c.text,c.origins,0,2]])

  const later = store.entryFor(shift(day.date, 1))
  restoreChapters(later, book, [{...opening, title:'New title'}], 3)
  store.stage(book, later, [opening.id])
  assert.equal(await store.flush(), true)
  const report = await statsLoader(store.entries,store.projects,later.date,store.journalHeaders).book(book)
  assert.deepEqual(report.days.map(d=>[d.total,d.added]), [[2,2],[2,0],[2,0]])
  assert.equal(report.change30, 0)
})

test('a scene split and manuscript replacement preserve the saved writing history', async t => {
  const store = await fixture(t), first = store.entryFor('2026-01-01'), day = store.entryFor('2026-03-01')
  const book = manuscript(store, first, 'One day.\n***\nThe rain.\n## Night\nMore rain.')
  const original = book.chapters[0]
  assert.ok(original)
  store.mark(book, first, original.id)
  assert.ok(await store.flush())
  const parts = splitScenes(book, original, day)
  assert.equal(parts.length, 3)
  store.stage(book, day, parts.map(c => c.id))
  assert.ok(await store.flush())
  const report = () => statsLoader(store.entries, store.projects, day.date, store.journalHeaders).book(book)
  const split = await report()
  assert.deepEqual(split.chapters.map(c => [c.size, c.days, c.last]), [[2,1,first.date], [2,0,undefined], [3,0,undefined]])
  assert.deepEqual(split.days.at(-1), {date:day.date,total:7,added:0,removed:0,baseline:0})

  const edited = replaceChapters(day, book, new Map(parts.map(c => [c.id, c.text.replace('rain','cold rain')])))
  assert.equal(edited.length, 2)
  store.stage(book, day, edited)
  assert.ok(await store.flush())
  const replaced = await report()
  assert.deepEqual(replaced.days[0], split.days[0])
  assert.deepEqual(replaced.days.at(-1), {date:day.date,total:9,added:0,removed:0,baseline:2})
  const reopened = await tab(t)
  assert.deepEqual(reopened.projects.get(book.id), book)
  assert.deepEqual(reopened.entryFor(first.date), first)
  assert.equal(dailyCount(reopened.entryFor(day.date)), 0)
})

for (const retry of [false,true]) test(retry ?
  'a failed split records both chapters together on retry' :
  'splitting records both chapters together without creating a day of writing', async t => {
  const store = await fixture(t)
  const day = store.entryFor('2026-01-01')
  const book = manuscript(store, day, 'The walk ended.')
  const [first] = book.chapters
  assert.ok(first)
  store.mark(book, day, first.id)
  assert.equal(await store.flush(), true)
  const activity = store.entryFor('2026-03-01')
  const second = {id:crypto.randomUUID(), title:'', text:''}
  splitChapter(first, second, 'The walk '.length, book, activity)
  book.chapters.push(second)
  store.stage(book, activity, [first.id, second.id])
  if (retry) {
    const send = fetch
    globalThis.fetch = async () => Response.json({error:'Offline'}, {status:503})
    assert.equal(await store.flush(), false)
    globalThis.fetch = send
  }
  assert.equal(await store.flush(), true)
  assert.equal('editedChapters' in book, false)
  const reopened = await tab(t)
  assert.deepEqual(reopened.projects.get(book.id), book)
  assert.deepEqual(reopened.entryFor(day.date), day)
  assert.deepEqual(reopened.entryFor(activity.date), activity)
  assert.equal(dailyCount(activity), 0)
  assert.equal(activity.startedAt, null)
  const {chapters} = await reopened.api(`entries/${activity.date}/chapters`)
  assert.deepEqual(chapters.map(c => c.text).sort(), [first.text, second.text].sort())
})

test('large manuscripts throttle writes but checkpoint immediately when leaving the page', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'x'.repeat(100000))
  const chapter = book.chapters[0]
  assert.ok(chapter)
  const writes: string[] = []
  Object.defineProperty(localStorage, 'setItem', {value(key: string, value: string) {
    const draft: {project: Project} = JSON.parse(value)
    const [first] = draft.project.chapters
    assert.ok(first)
    writes.push(first.text)
    MemoryStorage.prototype.setItem.call(this, key, value)
  }})
  const edit = (text: string) => {
    recordManuscriptEdit(entry,book,chapter,chapter.text+text,Date.now())
    store.mark(book, entry, chapter.id)
  }
  for (const letter of 'many keyboard events') edit(letter)
  assert.equal(writes.length, 1)
  assert.notEqual(writes.at(-1), chapter.text)

  const send = fetch
  const wait = Promise.withResolvers<void>()
  globalThis.fetch = async (...args) => { await wait.promise; return send(...args) }
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(writes.at(-1), chapter.text)
  edit(' hidden')
  Object.defineProperty(document, 'hidden', {value: true})
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(writes.at(-1), chapter.text)
  edit(' before closing')
  const unload = new Event('beforeunload', {cancelable: true})
  Object.defineProperty(unload, 'returnValue', {writable: true})
  window.dispatchEvent(unload)
  assert.equal(unload.defaultPrevented, true)
  assert.equal(writes.at(-1), chapter.text)
  assert.equal(writes.length, 4)
  wait.resolve()
  assert.equal(await store.flush(), true)
  assert.equal(Object.keys(localStorage).length, 0)
  assert.deepEqual((await tab(t)).projects.get(book.id), book)
})

test('a failed large save caches the latest change even under browser quota pressure', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'A'.repeat(100000))
  const unchanged = book.chapters[0]
  assert.ok(unchanged)
  unchanged.written = 1
  const edited = {id: crypto.randomUUID(), title: 'Small chapter', text: 'First draft'}
  book.chapters.push(edited)
  store.mark(book, entry, edited.id)
  assert.equal(await store.flush(), true)
  limitStorage(10000)
  for (const text of ['First change', 'Last edit before network failure']) {
    edited.text = text
    store.mark(book, entry, edited.id)
  }
  await failSave(store)
  assert.equal(Object.keys(localStorage).length, 1)
  const [key] = Object.keys(localStorage)
  assert.ok(key)
  const cached = localStorage.getItem(key)
  assert.ok(cached && cached.length < 10000)
  const reopened = await tab(t)
  const [draft] = reopened.drafts()
  assert.ok(draft)
  assert.equal(draft.editedChapter, edited.id)
  assert.deepEqual(draft.project, book)
  assert.deepEqual(draft.entry, entry)
  assert.equal(await store.flush(), true)
  assert.deepEqual(reopened.drafts(), [])
})

for (const format of ['compact', 'prose-only']) test(format+' recovery keeps an undo across a committed save with a lost reply', async t => {
  const store = await fixture(t), entry = store.entryFor()
  const original = 'Original paragraph. This is the ending I want back.'
  const book = manuscript(store, entry, '')
  book.target = {mode:'atLeast', words:80000, deadline:'2030-05-01'}
  const first = book.chapters[0]
  assert.ok(first)
  book.chapters.push({id:crypto.randomUUID(), title:'Two', text:'text '.repeat(20000)})
  recordManuscriptEdit(entry, book, first, original, Date.now())
  store.mark(book, entry, first.id)
  assert.ok(await store.flush())
  limitStorage(format==='compact' ? 10000 : 1000)
  const before = structuredClone(first), shorter = 'Original paragraph.'
  recordManuscriptEdit(entry, book, first, shorter, Date.now(), 'deleteContentBackward')
  store.mark(book, entry, first.id)
  const send = fetch, committed = Promise.withResolvers<Response>(), drop = Promise.withResolvers<void>()
  globalThis.fetch = async (...args) => {
    committed.resolve(send(...args))
    await drop.promise
    throw new Error('Lost reply')
  }
  const saving = store.flush()
  assert.equal((await committed.promise).status, 200)
  recordManuscriptEdit(entry, book, first, original, Date.now(), 'historyUndo', null, 0,
    {start:shorter.length, end:shorter.length, restore:before})
  assert.deepEqual(first, before)
  store.mark(book, entry, first.id)
  window.dispatchEvent(new Event('pagehide'))
  const [key] = Object.keys(localStorage)
  assert.ok(key)
  const cached = JSON.parse(localStorage.getItem(key) ?? '{}')
  assert.ok(cached.compact)
  const expected = format==='compact' ? before : {id:first.id, title:first.title, text:original}
  assert.deepEqual(cached.project.chapters[0], expected)
  assert.equal(cached.project.chapters[1].text, undefined)
  drop.resolve()
  assert.equal(await saving, false)
  globalThis.fetch = send
  const reopened = await tab(t)
  assert.equal(reopened.projects.get(book.id)?.chapters[0]?.text, shorter)
  assert.deepEqual(reopened.drafts()[0]?.project?.chapters[0], expected)
  assert.deepEqual(reopened.drafts()[0]?.project?.target, book.target)
})

test('prose takes priority when even the target would exceed recovery space', async t => {
  const store = await fixture(t), entry = store.entryFor()
  const book = manuscript(store, entry, 'A new chapter. '.repeat(100))
  book.target = {mode:'atLeast', words:80000}
  Object.defineProperty(localStorage, 'setItem', {value(key:string, value:string) {
    if (value.includes('"target"')) throw new DOMException('Full', 'QuotaExceededError')
    MemoryStorage.prototype.setItem.call(this, key, value)
  }})
  store.mark(book, entry)
  const recovered = (await tab(t)).drafts()[0]?.project
  assert.equal(recovered?.chapters[0]?.text, book.chapters[0]?.text)
  assert.equal(recovered?.target, undefined)
})

test('recovery keeps the look of a manuscript and leaves out a damaged one', async t => {
  const store = await fixture(t), entry = store.entryFor()
  const book = manuscript(store, entry, 'A new chapter. '.repeat(100))
  Object.assign(book, {sceneBreak:'🐑', icon:'sheep'})
  limitStorage(2500)
  store.mark(book, entry)
  const [key] = Object.keys(localStorage)
  assert.ok(key)
  const cached = JSON.parse(localStorage.getItem(key) ?? '{}')
  assert.ok(cached.compact)
  const reopened = await tab(t), look = () => {
    const project = reopened.drafts()[0]?.project
    assert.equal(project?.chapters[0]?.text, book.chapters[0]?.text)
    return [project?.sceneBreak, project?.icon]
  }
  assert.deepEqual(look(), ['🐑', 'sheep'])
  Object.assign(cached.project, {sceneBreak:'a\nb', icon:7})
  localStorage.setItem(key, JSON.stringify(cached))
  assert.deepEqual(look(), [undefined, undefined])
})

test('compact recovery keeps unsaved prose when another window shortens a different chapter', async t => {
  const store = await fixture(t), entry = store.entryFor()
  const book = manuscript(store, entry, 'long ')
  const first = book.chapters[0]
  assert.ok(first)
  recordManuscriptEdit(entry,book,first,'long '.repeat(20000),Date.now(),'insertFromPaste')
  first.sources = {0:first.id}
  const second: Chapter = {id:crypto.randomUUID(), title:'Two', text:'Start', origins:[[0,5,'legacy']], frozen:0}
  book.chapters.push(second)
  store.mark(book, entry, first.id)
  assert.ok(await store.flush())
  limitStorage(10000)
  recordManuscriptEdit(entry, book, second, 'Start with unsaved prose', Date.now())
  store.mark(book, entry, second.id)
  await failSave(store)
  const [key] = Object.keys(localStorage)
  assert.ok(key)
  const cached = JSON.parse(localStorage.getItem(key) ?? '{}')
  assert.equal(cached.project.chapters[0].text, undefined)
  assert.equal(cached.project.chapters[0].origins, undefined)
  assert.equal(cached.project.chapters[0].sources, undefined)
  const other = await tab(t), copy = other.projects.get(book.id)
  assert.ok(copy?.chapters[0])
  recordManuscriptEdit(other.entryFor(),copy,copy.chapters[0],'New',Date.now())
  other.mark(copy)
  assert.ok(await other.flush())
  const reopened = await tab(t)
  function check() {
    const [draft] = reopened.drafts()
    assert.deepEqual(draft?.project?.chapters[1], second)
    assert.deepEqual(draft?.project?.chapters[0], copy?.chapters[0])
  }
  check()
  assert.equal(cached.project.chapters[0].typed, undefined)
  assert.equal(cached.project.chapters[0].writing, undefined)
  assert.equal(cached.project.chapters[0].importRanges, undefined)
  // A draft made before this fix may still contain the original ranges.
  cached.project.chapters[0].typed = [5,first.text.length]
  cached.project.chapters[0].writing = [4,first.text.length]
  cached.project.chapters[0].importRanges = [0,4]
  cached.project.chapters[0].origins = 'bb'
  localStorage.setItem(key, JSON.stringify(cached))
  check()
})

test('compact recovery retains changed ranges even when the prose is identical', async t => {
  const store = await fixture(t), entry = store.entryFor()
  const book = manuscript(store, entry, 'long '.repeat(20000))
  const spoken: Chapter = {id:crypto.randomUUID(), title:'Two', text:'Rain', typed:[], writing:[]}
  const imported: Chapter = {id:crypto.randomUUID(), title:'Three', text:'Snow', typed:[], importRanges:[0,4]}
  const split: Chapter = {id:crypto.randomUUID(), title:'Four', text:'Red sun', origins:'bt'}
  const moved: Chapter = {id:crypto.randomUUID(), title:'Five', text:'Road', origins:[[0,4,'typed',entry.date]]}
  const replaced: Chapter = {id:crypto.randomUUID(), title:'Six', text:'Lantern', origins:[[0,7,'typed',entry.date]]}
  const unfinished: Chapter = {id:crypto.randomUUID(), title:'Seven', text:'[A', origins:[[0,2,'typed',entry.date]]}
  book.chapters.push(spoken, imported, split, moved, replaced, unfinished)
  store.mark(book, entry)
  assert.ok(await store.flush())
  limitStorage(10000)
  spoken.writing = [0,4]
  imported.importRanges = []
  split.origins = 'tb'
  moved.sources = {0:spoken.id}
  replaced.origins = [[0,7,'pasted']]
  unfinished.tokens = '1,1'
  store.mark(book, entry)
  await failSave(store)
  const [key] = Object.keys(localStorage)
  assert.ok(key)
  const cached = JSON.parse(localStorage.getItem(key) ?? '{}')
  assert.deepEqual(cached.project.chapters.slice(1), [spoken, imported, split, moved, replaced, unfinished])
  const [draft] = (await tab(t)).drafts()
  assert.deepEqual(draft?.project?.chapters.slice(1), [spoken, imported, split, moved, replaced, unfinished])
})

for(const project of [false,true])test('recovery keeps prose when word offsets exceed quota in '+(project?'a new manuscript':'a journal page'),async t=>{
  const store=await fixture(t),entry=store.entryFor()
  limitStorage(3000)
  recordEdit(entry,'I '.repeat(600),1)
  const book=project?manuscript(store,entry,'A '.repeat(500)):null
  store.mark(book,entry,book?.chapters[0]?.id)
  await failSave(store)
  const [draft]= (await tab(t)).drafts()
  assert.equal(draft?.entry?.text,entry.text)
  if(book)assert.equal(draft?.project?.chapters[0]?.text,book.chapters[0]?.text)
  assert.ok(await store.flush())
})

test('storage denial leaves full writing available in memory and allows a server retry', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'Original')
  const chapter = book.chapters[0]
  assert.ok(chapter)
  Object.defineProperty(localStorage, 'setItem', {value() {
    throw new DOMException('Blocked', 'SecurityError')
  }})
  recordManuscriptEdit(entry,book,chapter,'Several pages. '.repeat(10000),Date.now())
  store.mark(book, entry, chapter.id)
  await failSave(store)
  assert.equal(store.unsaved()?.project?.chapters[0]?.text, chapter.text)
  assert.equal(await store.flush(), true)
  assert.deepEqual((await tab(t)).projects.get(book.id), book)
})

test('retained recovery copies fit without the offsets and cannot turn old prose into credit', async t => {
  const store=await fixture(t),entry=store.entryFor()
  limitStorage(3000)
  recordEdit(entry,'I '.repeat(600),1)
  const book=manuscript(store,entry,'A '.repeat(500))
  book.target={mode:'atLeast',words:80000}
  store.mark(book,entry)
  assert.ok(await store.reopenSaved())
  const [draft]=store.drafts()
  assert.ok(draft?.retained)
  assert.equal(draft.entry?.text,entry.text)
  assert.equal(dailyCount(draft.entry ?? undefined),0)
  assert.equal(draft.project?.chapters[0]?.text,book.chapters[0]?.text)
  assert.deepEqual(draft.project?.target,book.target)
})

test('changing a goal discards timing from the old target and waits for a new crossing', async t => {
  const store = await fixture(t)
  await store.setGoal(3)
  const entry = store.entryFor()
  const start = Date.now() - 15000
  recordEdit(entry, 'One', start)
  recordEdit(entry, 'One two three four', start + 5000, start)
  store.mark(null, entry)
  await store.flush()
  assert.equal(entry.timeTo750Ms, 5000)
  assert.equal(entry.breaksAtGoal, 0)
  await store.setGoal(3)
  assert.equal(entry.timeTo750Ms, 5000)
  await store.setGoal(2)
  assert.equal(done(entry), true)
  assert.equal(entry.timeTo750Ms, null)
  assert.equal(entry.breaksAtGoal, undefined)
  assert.equal(entry.completedAt, null)
  recordEdit(entry, 'One two three four.', start + 6000, start + 5000)
  assert.equal(entry.timeTo750Ms, null)
  await store.setGoal(5)
  assert.equal(done(entry), false)
  recordEdit(entry, 'One two three four five.', start + 8000, start + 6000)
  assert.equal(entry.timeTo750Ms, 8000)
  assert.equal(entry.breaksAtGoal, 0)
  store.mark(null, entry)
  await store.flush()
  assert.deepEqual((await tab(t)).entryFor(entry.date), entry)
})

for (const kind of ['journal', 'manuscript']) {
  test('typing after a lost '+kind+' save continues at the committed revision', async t => {
    const store = await fixture(t)
    const entry = store.entryFor()
    const book = kind === 'manuscript' ? manuscript(store, entry, 'One') : null
    const chapter = book?.chapters[0]
    const send = fetch
    globalThis.fetch = async (...args) => {
      const response = await send(...args)
      assert.equal(response.status, 200)
      await response.arrayBuffer()
      throw Error('Lost acknowledgement')
    }
    recordEdit(entry, 'First draft', Date.now())
    store.mark(book, entry, chapter?.id)
    assert.equal(await store.flush(), false)
    recordEdit(entry, 'More writing', Date.now())
    if (chapter && book) recordManuscriptEdit(entry,book,chapter,chapter.text+' more',Date.now())
    store.mark(book, entry, chapter?.id)
    globalThis.fetch = send
    assert.equal(await store.flush(), true)
    assert.equal(entry.revision, 2)
    const reopened = await tab(t)
    assert.deepEqual(reopened.entryFor(entry.date), entry)
    if (book) {
      assert.equal(book.revision, 2)
      assert.deepEqual(reopened.projects.get(book.id), book)
      assert.equal((await reopened.api('day-drafts')).dayDrafts[0]?.text, 'One more')
    }
  })
}

test('an unlabelled API failure does not blame another tab', async t => {
  const store = await fixture(t)
  globalThis.fetch = async () => Response.json({}, {status: 500})
  await assert.rejects(store.api('settings'), /Wordhoard/)
})

test('backups over 64 MiB stage UTF-8 sized batches and publish exactly once on retry', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'Opening line')
  const dayDrafts = Array.from({length: 17}, () => ({
    date: entry.date, projectId: book.id, projectTitle: book.title, chapterId: crypto.randomUUID(),
    title: 'Draft', text: 'č"'.repeat(1024 ** 2), updatedAt: 1,
  }))
  const data = parseImport('backup.json', exportBackup([entry], [book], dayDrafts), entry.date)
  const send = fetch
  let sent = 0
  globalThis.fetch = async (path, init) => {
    if (path !== '/api/import') return send(path, init)
    assert.ok(typeof init?.body === 'string')
    assert.ok(new TextEncoder().encode(init.body).length <= 8 * 1024 ** 2)
    if (++sent === 2) throw Error('Interrupted')
    return send(path, init)
  }
  await assert.rejects(store.importWriting(data,()=>{}), /Interrupted/)
  assert.deepEqual((await store.api('entries')).entries, [])
  assert.deepEqual((await store.api('projects')).projects, [])
  assert.deepEqual((await store.api('day-drafts')).dayDrafts, [])
  const progress: number[][] = []
  const result = await store.importWriting(data,(i,n)=>progress.push([i,n]))
  assert.deepEqual(result, {imported:1, skipped:0, projectsImported:1, projectsSkipped:0,
    dayDraftsImported:17, dayDraftsSkipped:0})
  const verified = await store.checkImport(data)
  assert.equal(verified.matching.length,19)
  assert.deepEqual(verified.conflicts,[])
  assert.deepEqual(verified.missing,[])
  assert.deepEqual(progress, Array.from({length:17},(_,i)=>[i+1,17]))
})

test('a slow goal change does not detach a manuscript edit made before the reply', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store,entry,'Beginning')
  const chapter = book.chapters[0]
  assert.ok(chapter)
  const send = fetch
  const release = Promise.withResolvers<void>()
  globalThis.fetch = async (path, options) => {
    if (path === '/api/settings') await release.promise
    return send(path,options)
  }
  const change = store.setGoal(300)
  recordManuscriptEdit(entry,book,chapter,chapter.text+'!',Date.now())
  store.mark(book,entry,chapter.id)
  release.resolve()
  await change
  assert.equal(await store.flush(),true)
  const reopened = await tab(t)
  assert.deepEqual(reopened.projects.get(book.id),book)
  assert.equal(reopened.entryFor().goal,300)
  assert.equal((await reopened.api('day-drafts')).dayDrafts[0]?.text,chapter.text)
})

test('a well-formed reply for another entry cannot acknowledge or discard my text', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const send = fetch
  recordEdit(entry,'New writing',Date.now())
  store.mark(null,entry)
  globalThis.fetch = async () => Response.json({...entry, revision:1, date:shift(entry.date,-1)})
  assert.equal(await store.flush(),false)
  assert.equal(entry.revision,0)
  assert.equal(store.unsaved()?.entry,entry)
  globalThis.fetch = send
  assert.equal(await store.flush(),true)
  assert.deepEqual((await tab(t)).entryFor(),entry)
})

test('a rejected retry does not forget a previous lost acknowledgement', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const send = fetch
  globalThis.fetch = async (...args) => {
    await (await send(...args)).arrayBuffer()
    throw Error('Lost reply')
  }
  recordEdit(entry,'First',Date.now())
  store.mark(null,entry)
  assert.equal(await store.flush(),false)
  recordEdit(entry,'First and second',Date.now())
  store.mark(null,entry)
  globalThis.fetch = async () => Response.json({}, {status:403})
  assert.equal(await store.flush(),false)
  globalThis.fetch = send
  assert.equal(await store.flush(),true)
  assert.equal(entry.revision,2)
  assert.deepEqual((await tab(t)).entryFor(),entry)
})

test('typing during the goal entry save queues the manuscript at the acknowledged revision', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  const book = manuscript(store, day, 'One')
  const chapter = book.chapters[0]
  assert.ok(chapter)
  store.mark(book, day, chapter.id)
  assert.equal(await store.flush(), true)
  const send = fetch
  const saving = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const revisions: number[] = []
  globalThis.fetch = async (path, init) => {
    if (path === '/api/projects/' + book.id) revisions.push(JSON.parse(String(init?.body)).activity.revision)
    const response = await send(path, init)
    if (path === '/api/settings' && init?.method === 'PUT') {
      saving.resolve()
      await release.promise
    }
    return response
  }
  const change = store.setGoal(300)
  await saving.promise
  recordManuscriptEdit(day,book,chapter,chapter.text+' more',Date.now())
  store.mark(book, day, chapter.id)
  const savingEdit = store.flush()
  assert.deepEqual(revisions, [])
  release.resolve()
  await change
  assert.equal(await savingEdit, true)
  assert.deepEqual(revisions, [2])
  const reopened = await tab(t)
  assert.equal(reopened.entryFor().goal, 300)
  assert.equal(reopened.entryFor().revision, 3)
  assert.equal(reopened.projects.get(book.id)?.chapters[0]?.text, chapter.text)
  assert.equal((await reopened.api('day-drafts')).dayDrafts[0]?.text, chapter.text)
})

test('a truncated 409 keeps the original transaction retryable', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  const book = manuscript(store, day, 'Opening')
  const chapter = book.chapters[0]
  assert.ok(chapter)
  const send = fetch
  const requests: string[] = []
  globalThis.fetch = async (path, init) => {
    if(path==='/api/health')return send(path,init)
    requests.push(String(init?.body))
    const response = await send(path, init)
    if (requests.length === 1) {
      await response.arrayBuffer()
      throw Error('Lost reply')
    }
    if (requests.length === 2) return new Response('{"project":', {status: 409})
    if (requests.length === 3) return Response.json({}, {status: 409})
    if (requests.length === 4) return Response.json({project: (await response.json()).project}, {status: 409})
    if (requests.length === 5) return Response.json({project: null, entry: null}, {status: 409})
    return response
  }
  store.mark(book, day, chapter.id)
  assert.equal(await store.flush(), false)
  recordManuscriptEdit(day,book,chapter,chapter.text+' line',Date.now())
  store.mark(book, day, chapter.id)
  for (let i = 0; i < 4; i++) {
    assert.equal(await store.flush(), false)
    assert.equal(!!store.problem()?.conflict, false)
  }
  assert.equal(await store.flush(), true)
  assert.equal(requests.length, 7)
  assert.equal(new Set(requests.slice(0, 6)).size, 1)
  assert.equal(day.revision, 2)
  assert.equal(book.revision, 2)
  globalThis.fetch = send
  assert.deepEqual((await tab(t)).projects.get(book.id), book)
})

test('a two-book restore stages both batches before publishing either book', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  const books = ['A','B'].map(letter => manuscript(store, day, letter.repeat(5 * 1024 ** 2)))
  const send = fetch
  let requests = 0
  globalThis.fetch = async (path, init) => {
    if (++requests === 2) throw Error('Interrupted')
    return send(path, init)
  }
  const data = {entries: [], projects: books}
  await assert.rejects(store.importWriting(data, () => {}), /confirm the import/)
  globalThis.fetch = send
  assert.equal((await store.api('projects')).projects.length, 0)
  assert.equal((await store.importWriting(data, () => {})).projectsImported, 2)
  assert.equal((await store.api('projects')).projects.length, 2)
})

test('import verification checks manuscript text, metadata and dated drafts even when IDs match', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  const project = manuscript(store,day,'Original writing')
  const chapter = project.chapters[0]
  assert.ok(chapter)
  const draft = {date:day.date,projectId:project.id,projectTitle:project.title,chapterId:chapter.id,
    title:chapter.title,text:chapter.text,updatedAt:1}
  const data = {entries:[day],projects:[project],dayDrafts:[draft]}
  await store.importWriting(data,()=>{})
  const labels = [day.date,project.title,[day.date,project.title,chapter.title].join(' · ')]
  assert.deepEqual(await store.checkImport(data),{matching:labels,conflicts:[],missing:[]})
  recordManuscriptEdit(day,project,chapter,'Different writing',Date.now())
  draft.text = 'Different draft'
  day.title = 'Different title'
  const receipt = await store.importWriting(data,()=>{})
  assert.deepEqual([receipt.skipped,receipt.projectsSkipped,receipt.dayDraftsSkipped],[1,1,1])
  assert.deepEqual(await store.checkImport(data),{matching:[],conflicts:labels,missing:[]})
})

test('an imported manuscript retains its origins on disk through cuts and new writing', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  recordEdit(day, 'One two three', 1)
  recordEdit(day, 'One two', 2, 1, 'deleteByCut')
  const chapter = {id:crypto.randomUUID(),title:'',text:'From a file'}
  const book: Project = {id:crypto.randomUUID(),title:'Copy',kind:'story',archived:false,
    revision:0,updatedAt:0,chapters:[chapter]}
  importProject(day, book)
  store.stage(book, day, [chapter.id])
  assert.ok(await store.flush())
  const reopened = await tab(t)
  const entry = reopened.entryFor(), saved = reopened.projects.get(book.id), first = saved?.chapters[0]
  assert.ok(saved && first)
  assert.deepEqual(first.origins, [[0,first.text.length,'imported']])
  assert.equal(dailyCount(entry), 2)
  recordManuscriptEdit(entry, saved, first, '', 3, 'deleteByCut')
  assert.equal(dailyCount(entry), 2)
  recordManuscriptEdit(entry, saved, first, 'New', 4)
  reopened.mark(saved, entry, first.id)
  assert.ok(await reopened.flush())
  const backup = await reopened.api('backup')
  assert.equal(dailyCount(backup.entries[0]), 3)
  assert.deepEqual(backup.projects[0]?.chapters[0]?.origins, [[0,3,'typed',day.date]])
  assert.deepEqual(backup.dayDrafts.map(d => [d.chapterWords,d.projectWords,d.projectSize]), [[1,1,1]])
})

test('backup and reload keep dictated writing separate from imported prose through a split and cut', async t => {
  const store = await fixture(t), date = iso(), original = 'rain '.repeat(200)
  await store.importWriting(parseImport('page.md', original, date), ()=>{})
  await store.loadAll()
  const day = store.entryFor(date)
  const chapter = {id:crypto.randomUUID(), title:'', text:original}
  const book: Project = {id:crypto.randomUUID(), title:'Weather', kind:'book', chapters:[chapter],
    archived:false, revision:0, updatedAt:0}
  importProject(day, book)
  store.stage(book, day, [chapter.id])
  assert.ok(await store.flush())
  recordManuscriptEdit(day, book, chapter, original+'snow '.repeat(200), 1, 'insertFromDictation')
  store.mark(book, day, chapter.id)
  assert.ok(await store.flush())
  const {entries, projects, dayDrafts} = await store.api('backup')
  const backup = parseImport('weather.json', exportBackup(entries, projects, dayDrafts), date)

  Object.assign(globalThis, await startServer(t))
  const restored = await tab(t)
  await restored.importWriting(backup, ()=>{})
  assert.deepEqual((await restored.checkImport(backup)).conflicts, [])
  const copy = restored.projects.get(book.id), left = copy?.chapters[0], activity = restored.entryFor(date)
  assert.ok(copy && left)
  const right: Chapter = {id:crypto.randomUUID(), title:'', text:''}
  splitChapter(left, right, original.length, copy, activity)
  copy.chapters.push(right)
  restored.stage(copy, activity, [left.id, right.id])
  assert.ok(await restored.flush())
  assert.deepEqual([left.written, right.written, dailyCount(activity)], [0, 200, 200])
  recordManuscriptEdit(activity, copy, right, '', 2, 'deleteByCut')
  restored.mark(copy, activity, right.id)
  assert.ok(await restored.flush())
  const saved = await restored.api('backup')
  assert.equal(dailyCount(saved.entries[0]), 0)
  assert.equal(saved.projects[0]?.credit?.words, 0)
  assert.deepEqual(saved.dayDrafts.map(d=>[d.chapterWords,d.projectWords,d.origins]),
    [[0,0,[[0,original.length,'imported']]],[0,0,[]]])
})

test('a blank day keeps its custom goal when a plain journal import reaches it', async t => {
  const store = await fixture(t)
  await store.setGoal(50)
  const day = store.entryFor()
  store.mark(null, day)
  assert.equal(await store.flush(), true)
  const upload = parseImport('draft.md', 'word '.repeat(60), day.date, store.goal, store.entries)
  const result = await store.importWriting(upload, () => {})
  assert.equal(result.imported, 1)
  assert.deepEqual(await store.checkImport(upload), {matching:[day.date], conflicts:[], missing:[]})
  const saved = store.entryFor()
  assert.equal(saved.revision, 2)
  assert.equal(saved.goal, 50)
  assert.equal(saved.breaksAtGoal, undefined)
  assert.equal(done(saved), false)
  assert.equal(dailyCount(saved), 0)
  assert.equal('plainText' in saved, false)
})

test('a goal change between preview and import cannot store incorrect completion times', async t => {
  const stale = await fixture(t)
  const upload = parseImport('draft.md', 'word '.repeat(60), iso(), stale.goal, stale.entries)
  const writer = await tab(t)
  await writer.setGoal(50)
  await assert.rejects(stale.importWriting(upload, () => {}), /goal changed/)
  await stale.loadAll()
  assert.equal(stale.goal, 50)
  assert.equal(stale.entries.size, 0)
})

test('a full backup restores verifiable versions and leaves later edits, versions and goal intact', async t => {
  const store = await fixture(t)
  await store.setGoal(1234)
  const entry = store.entryFor(), book = manuscript(store, entry, 'Arrival')
  for (const text of ['Beginning','Middle','End']) {
    recordEdit(entry,text,Date.now())
    book.title = text
    store.mark(book,entry)
    assert.ok(await store.flush())
  }
  const snapshot = await store.api('backup')
  assert.equal(snapshot.goal,1234)
  assert.deepEqual(snapshot.revisions.map(e=>e.text),['Beginning','Middle'])
  assert.deepEqual(snapshot.projectRevisions.map(p=>p.title),['Beginning','Middle'])
  const upload = parseImport('full.json',exportBackup(snapshot),entry.date)
  Object.assign(globalThis, await startServer(t))
  const restored = await tab(t)
  await restored.importWriting(upload,()=>{})
  const verified = await restored.checkImport(upload)
  assert.deepEqual(verified.missing,[])
  assert.deepEqual(verified.conflicts,[])
  assert.equal(verified.matching.length,7)
  assert.deepEqual(await restored.api('backup'),snapshot)
  await restored.setGoal(500)
  const next = restored.entryFor()
  recordEdit(next,'New ending',Date.now())
  restored.mark(null,next)
  assert.ok(await restored.flush())
  const newer = await restored.api('backup')
  await restored.importWriting(upload,()=>{})
  assert.deepEqual(await restored.api('backup'),newer)
  const check = await restored.checkImport(upload)
  assert.equal(check.keptGoal,500)
  assert.deepEqual(check.conflicts,[entry.date])
})

test('an older backup can fill a blank placeholder with manuscript activity', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  store.mark(null, day)
  assert.equal(await store.flush(), true)
  const restored = structuredClone(day)
  restored.goal = 500
  const book = manuscript(store, restored, 'word '.repeat(750))
  assert.ok(restored.completedAt)
  const upload = parseImport('backup.json', JSON.stringify({version:1,entries:[restored],projects:[book]}), day.date)
  assert.deepEqual((await store.checkImport(upload)).missing, [day.date, book.title])
  assert.equal((await store.importWriting(upload, () => {})).imported, 1)
  assert.deepEqual(await store.checkImport(upload), {matching:[day.date,book.title], conflicts:[], missing:[]})
  assert.equal(store.entryFor().text, '')
  assert.equal(store.entryFor().goal, 500)
  assert.equal(store.goal, 750)
  assert.equal(dailyCount(store.entryFor()), 750)
  assert.equal(done(store.entryFor()), true)
})

test('a full backup reports a saved blank page as a conflict instead of a missing write', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  store.mark(null,day)
  assert.ok(await store.flush())
  const doc = {...blankEntry(day.date),text:'Older text',revision:2}
  const upload = parseImport('full.json',exportBackup([doc]),day.date)
  assert.equal((await store.importWriting(upload,()=>{})).skipped,1)
  const verified = await store.checkImport(upload)
  assert.equal(store.entryFor().text,'')
  assert.deepEqual(verified.conflicts,[day.date])
  assert.deepEqual(verified.missing,[])
})

test('legacy Mac draft counters do not mask genuine differences in dated text', async t => {
  const store = await fixture(t)
  const draft = {date:iso(), projectId:crypto.randomUUID(), chapterId:crypto.randomUUID(),
    projectTitle:'The road', title:'First day', text:'Morning', updatedAt:5}
  const saved = {...draft, written:123}
  const send = fetch
  globalThis.fetch = async (path, options) => path === '/api/day-drafts' ?
    Response.json({dayDrafts:[saved]}) : send(path, options)
  const upload = parseImport('backup.json', exportBackup([], [], [saved]), draft.date)
  assert.deepEqual(upload.dayDrafts, [draft])
  const label = [draft.date, draft.projectTitle, draft.title].join(' · ')
  assert.deepEqual(await store.checkImport(upload), {matching:[label], conflicts:[], missing:[]})
  saved.text += '.'
  assert.deepEqual(await store.checkImport(upload), {matching:[], conflicts:[label], missing:[]})
})

test('a journal saved by main reopens with its target, joined chapter ledger and daily credit', async t => {
  const store = await fixture(t), date = '2026-03-01'
  const entry = {...blankEntry(date), revision: 1, entered: 4, projectEntered: 4, projectGrowth: 3, projectWords: 3,
    peakWords: 3, startedAt: 1, timeline: [[1,3]]}
  const credit = {date, words: 3, entered: 4, growth: 3}
  const chapter = {id: crypto.randomUUID(), title: 'One', text: 'That day the snow came at dawn',
    written: 7, credit: {...credit, joinedCuts: 1}, joinedIds: [crypto.randomUUID()]}
  const book = {id: crypto.randomUUID(), title: 'Winter', kind: 'book', archived: false, revision: 1, updatedAt: 2,
    target: {words: 50000, mode: 'atLeast'}, chapters: [chapter], credit, written: 7}
  const draft = {date, projectId: book.id, projectTitle: book.title, chapterId: chapter.id, title: chapter.title,
    text: chapter.text, updatedAt: 2, entered: 4, growth: 3, joinedCuts: 1, projectSize: 7}
  const snapshot = {entries: [entry], projects: [book], dayDrafts: [draft]}
  await store.importWriting(parseImport('main.json', JSON.stringify(snapshot), date), () => {})
  const reopened = await tab(t), saved = reopened.projects.get(book.id)
  assert.deepEqual(await reopened.api('backup'), {...snapshot, version:2, revisions:[], projectRevisions:[]})
  assert.ok(saved)
  assert.equal(dailyCount(reopened.entryFor(date)), 3)
  assert.equal(badgeCount(reopened.entryFor(date)), 3)
  const report = await statsLoader(reopened.entries, reopened.projects, date, reopened.journalHeaders).book(saved)
  assert.deepEqual(report.days.map(d => [d.total, d.added, d.removed]), [[7,4,1]])
})

test('a badges journal keeps frozen credit, original activity and permanent awards on migration', async t => {
  const store = await fixture(t), date = '2026-03-01'
  const entry = {...blankEntry(date), revision: 1, entered: 6, projectEntered: 6, projectGrowth: 6, projectWords: 6,
    peakWords: 6, startedAt: 1, timeline: [[1,6]], nonWriting: 2, projectNonWriting: 2, badgePeak: 4,
    badgeTimeline: [[1,4]], sessionTimeline: [[1,4]]}
  const credit = {date, words: 6, entered: 6, growth: 6, nonWriting: 2}
  // Two of the four typed words arrived from a second chapter at a join.
  const chapter = {id: crypto.randomUUID(), title: 'One', text: 'Rain falls. Light fades. First day.', typed: [0,24],
    written: 6, credit: {...credit, chapterEntered: 2, chapterGrowth: 4}}
  const book = {id: crypto.randomUUID(), title: 'Winter', kind: 'book', archived: false, revision: 1, updatedAt: 2,
    chapters: [chapter], credit, written: 6}
  const draft = {date, projectId: book.id, projectTitle: book.title, chapterId: chapter.id, title: chapter.title,
    text: chapter.text, typed: chapter.typed, updatedAt: 2, chapterWords: 2, projectWords: 4}
  const earned = {rowan: '2025-01-01'}
  const snapshot = {entries: [entry], projects: [book], dayDrafts: [draft], earned}
  await store.importWriting(parseImport('badges.json', JSON.stringify(snapshot), date), () => {})
  const reopened = await tab(t), saved = reopened.projects.get(book.id), first = saved?.chapters[0]
  assert.deepEqual(await reopened.api('backup'), {...snapshot, version:2, revisions:[], projectRevisions:[]})
  assert.deepEqual(reopened.earned, earned)
  assert.ok(saved && first?.credit)
  assert.equal(chapterCredit(first.credit), 2)
  const day = reopened.entryFor(date)
  assert.equal(dailyCount(day), 6)
  assert.equal(badgeCount(day), 6)
  assert.equal(day.floor, 6)
  assert.ok(Array.isArray(first.origins) && first.origins.every(run=>run[2]==='legacy'))
  recordManuscriptEdit(day, saved, first, first.text + ' Tomorrow.', 3)
  reopened.mark(saved, day, first.id)
  assert.ok(await reopened.flush())
  const next = await tab(t)
  assert.deepEqual(next.earned, earned)
  assert.equal(dailyCount(next.entryFor(date)), 7)
  assert.equal(badgeCount(next.entryFor(date)), 7)
  const changed = next.projects.get(book.id)?.chapters[0]?.credit
  assert.ok(changed)
  assert.equal(chapterCredit(changed), 3)
  assert.equal(next.projects.get(book.id)?.written, 7)
  assert.deepEqual([changed.date,changed.words,changed.base],[date,7,6])
  const [row] = await next.badgeDrafts(date)
  assert.ok(row)
  for(const key of ['entered','growth','nonWriting','movedEntered','movedGrowth'])assert.ok(!(key in row))
  assert.equal(row.chapterWords, 7)
  assert.equal(row.projectWords, 7)
  assert.equal(row.activity, 3)
  assert.deepEqual(row.origins, first.origins)
})

test('opening a legacy journal seeds all manuscripts before a journal-only edit and keeps the floor on reload', async t => {
  const store = await fixture(t)
  const old = {...blankEntry(iso()), text:'Old notes', startedAt:1, projectWords:60}
  const book = (credit: Credit, text: string): Project => ({
    id:crypto.randomUUID(), title:'Book', kind:'book', archived:false, revision:0, updatedAt:1, credit,
    chapters:[{id:crypto.randomUUID(), title:'Chapter', text}],
  })
  const projects = [
    book({date:old.date, words:60, pasted:500}, 'word '.repeat(560)),
    book({date:old.date, words:0, removed:700}, ''),
  ]
  const upload = {entries:[old], projects}
  await store.importWriting(upload, () => {})
  assert.deepEqual((await store.checkImport(upload)).conflicts, [])
  const day = store.entryFor()
  assert.deepEqual([day.floor,day.manuscripts,dailyCount(day)], [62,{legacy:60},62])
  assert.deepEqual(day.origins, [[0,old.text.length,'legacy']])
  recordEdit(day, '', 2, 1, 'deleteContentBackward')
  store.mark(null, day)
  assert.equal(await store.flush(), true)
  const saved = (await tab(t)).entryFor()
  assert.deepEqual([saved.floor,saved.origins,dailyCount(saved)], [62,[],62])
  recordEdit(saved, 'word '.repeat(300), 3)
  assert.equal(dailyCount(saved), 362)
})

test('a launcher in a second tab reauthenticates the unsaved tab over BroadcastChannel', async t => {
  const original = await fixture(t)
  const day = original.entryFor()
  recordEdit(day, 'Recovery in place', Date.now())
  original.mark(null, day)
  globalThis.fetch = async () => Response.json({error:'New key required'}, {status:403})
  assert.equal(await original.flush(), false)
  const restarted = await startServer(t,true)
  const prefix = crypto.randomUUID()
  // Use real channels and two independent module instances. The prefix
  // isolates this simulated origin from concurrent server fixtures.
  Object.assign(window, {BroadcastChannel:class extends BroadcastChannel {
    constructor(name:string){
      super(prefix + name)
      t.after(()=>this.close())
    }
  }})
  original.listenForLaunch(() => !!original.problem(), () => assert.fail('Unexpected handoff'))
  const accepted = Promise.withResolvers<void>()
  location.hash = restarted.location.hash
  restarted.location.hash = ''
  globalThis.fetch = restarted.fetch
  const launcher:Store = await import('../src/store.ts?tab='+crypto.randomUUID())
  launcher.listenForLaunch(() => false, accepted.resolve)
  await Promise.race([accepted.promise, once(AbortSignal.timeout(1500), 'abort').then(() => assert.fail('No handoff'))])
  assert.equal(location.hash, '')
  assert.equal(original.unsaved()?.entry, day)
  assert.equal(await original.flush(), true)
  assert.deepEqual((await launcher.api('entries')).entries, [day])
  assert.deepEqual(Object.keys(localStorage), [])
})

test('a manuscript-only total is valid in history but never as a chapter',async t=>{
  const total={date:iso(),projectId:crypto.randomUUID(),projectTitle:'Old',projectWords:100,
    chapterId:'',title:'',text:'',updatedAt:1}
  let text=''
  const store=await fixture(t,async path=>{
    if(path==='/api/settings')return Response.json({})
    if(path==='/api/projects')return Response.json({projects:[]})
    if(path==='/api/entries')return Response.json({entries:[]})
    if(path==='/api/day-drafts')return Response.json({dayDrafts:[{...total,text}]})
    return Response.json({chapters:[total]})
  })
  assert.deepEqual((await store.api('day-drafts')).dayDrafts,[total])
  await assert.rejects(store.api(`entries/${total.date}/chapters`),/Invalid response/)
  text='Prose must have a chapter ID'
  await assert.rejects(store.api('day-drafts'),/Invalid response/)
})

test('a backfill during ordinary typing refreshes the cached draft history', async t=>{
  const day=iso(),entry=blankEntry(day)
  const chapter={id:'chapter',title:'',text:'first'}
  const book:Project={id:crypto.randomUUID(),kind:'book',title:'',revision:1,updatedAt:1,archived:false,chapters:[chapter]}
  let migrated=false
  const store=await fixture(t,async path=>{
    if(path==='/api/settings')return Response.json({})
    if(path==='/api/projects')return Response.json({projects:[book]})
    if(path==='/api/entries')return Response.json({entries:[]})
    if(path==='/api/day-drafts')return Response.json({dayDrafts:[{
      date:shift(day,-1),chapterId:chapter.id,projectId:book.id,projectTitle:'',title:'',text:'first',updatedAt:1,
      projectWords:migrated?100:undefined
    }]})
    migrated=true
    return Response.json({...book,revision:2,activity:{...entry,revision:1},backfilled:true})
  })
  assert.equal((await store.badgeDrafts(day))[0]?.projectWords,undefined)
  recordManuscriptEdit(entry,book,chapter,'first second',2)
  store.mark(book,entry,chapter.id)
  assert.equal(await store.flush(),true)
  assert.equal((await store.badgeDrafts(day))[0]?.projectWords,100)
})

test('earned dates persist through a new tab, a competing write and a full backup merge', async t=>{
  const store=await fixture(t)
  const date='2025-02-01'
  await store.saveEarned({rowan:date})
  const reopened=await tab(t)
  assert.deepEqual(reopened.earned,{rowan:date})
  await reopened.saveEarned({rowan:'2026-01-01',robin:date})
  const snapshot=await store.api('backup')
  assert.deepEqual(snapshot.earned,{rowan:date,robin:date})
  const data=exportBackup(snapshot.entries,snapshot.projects,snapshot.dayDrafts,{
    ...snapshot.earned,rowan:'2024-11-30',hummingbird:date
  })
  const request=parseImport('backup.json',data,iso())
  const report=await store.importWriting(request,()=>{})
  assert.equal(report.badgesImported,1)
  const check=await store.checkImport(request,undefined,report.badgesImported)
  assert.deepEqual(check.badges,{restored:1,retained:2})
  assert.deepEqual(check.missing,[])
  assert.equal(check.matching.length,3)
  assert.deepEqual(store.earned,{rowan:date,robin:date,hummingbird:date})
})

test('an idle tab flushes another tab’s pending first badge date before backup and import', async t=>{
  const writer=await fixture(t), idle=await tab(t)
  // The two badge queues have separate in-memory state and share the
  // journal transport. Open both before the failed award.
  const transport=await import('../src/store.ts')
  await transport.loadAll()
  const first:typeof import('../src/badge-records.ts')=await import('../src/badge-records.ts?tab='+crypto.randomUUID())
  const second:typeof import('../src/badge-records.ts')=await import('../src/badge-records.ts?tab='+crypto.randomUUID())
  const yesterday='2026-12-19', today=shift(yesterday,1)
  const flush=second.watchRevisions(()=>({entries:idle.entries,projects:idle.projects,today}),()=>{})
  await flush()
  const day=writer.entryFor(yesterday)
  recordEdit(day,'rain '.repeat(1000),1)
  const send=fetch
  globalThis.fetch=(path,init)=>path==='/api/badges'?Promise.reject(Error('Offline')):send(path,init)
  const stats=badgeStats(writer.entries,writer.projects,yesterday)
  await assert.rejects(first.permanentBadges(stats),/Offline/)
  const pending='ink:badge-pending:'+writer.journalId+':mushroom'
  assert.equal(localStorage.getItem(pending),JSON.stringify(yesterday))
  const other='ink:badge-pending:'+crypto.randomUUID()+':rowan'
  localStorage.setItem(other,JSON.stringify(yesterday))
  globalThis.fetch=send
  // No edits or journal reload wake the idle tab before its export.
  await flush()
  const backup=await idle.api('backup')
  assert.equal(backup.earned?.mushroom,yesterday)
  assert.equal(backup.earned?.rowan,undefined)
  assert.equal(localStorage.getItem(other),JSON.stringify(yesterday))
  assert.equal(localStorage.getItem(pending),null)
  const request=parseImport('badges.json',exportBackup([],[],[],{mushroom:today}),today)
  await idle.importWriting(request,()=>{})
  await first.permanentBadges(stats)
  assert.equal((await writer.api('backup')).earned?.mushroom,yesterday)
})

test('a midnight retry freezes the size with the text and its cross-chapter definitions', async t => {
  const store=await fixture(t)
  const first=store.entryFor('2026-03-01'), second=store.entryFor('2026-03-02')
  const book=manuscript(store,first,'**See** [the map][city map].')
  const defs={id:crypto.randomUUID(),title:'Links',text:''}
  book.chapters.push(defs)
  recordManuscriptEdit(first,book,defs,'[city map]: https://example.org',Date.now())
  store.mark(book,first,defs.id)
  store.endWritingDay()
  recordManuscriptEdit(second,book,defs,'<!-- New day -->',Date.now())
  store.mark(book,second,defs.id)
  await failSave(store)
  assert.ok(await store.flush(),store.problem()?.message)
  const saved=await tab(t)
  const drafts=(await saved.api('day-drafts')).dayDrafts.filter(d=>d.chapterId===defs.id)
  assert.deepEqual(drafts.map(d=>[d.date,d.text,d.projectSize]),[
    [first.date,'[city map]: https://example.org',3],
    [second.date,'<!-- New day -->',7],
  ])
})

test('a stale tab adopts the settled manuscript and sends the confirmed credit to badges', async t => {
  const author=await fixture(t), day=author.entryFor(shift(iso(),-2))
  const book=manuscript(author,day,'rain '.repeat(100)), chapter=book.chapters[0]
  assert.ok(chapter)
  const original=structuredClone(book.chapters)
  author.mark(book,day,chapter.id)
  assert.ok(await author.flush())
  const next=author.entryFor(shift(day.date,1))
  recordManuscriptEdit(next,book,chapter,'',2,'deleteByCut')
  author.mark(book,next,chapter.id)
  assert.ok(await author.flush())
  const stale=await tab(t), old=stale.projects.get(book.id)
  assert.ok(old)
  const target=manuscript(author,next,''), destination=target.chapters[0], source=original[0]
  assert.ok(destination && source && Array.isArray(source.origins))
  recordManuscriptEdit(next,target,destination,source.text,3,'insertFromPaste',source.text,0,
    {start:0,end:0,internal:true,origins:source.origins,ids:source.ids})
  author.mark(target,next,destination.id)
  assert.ok(await author.flush())
  const today=stale.entryFor(iso())
  restoreChapters(today,old,original)
  const seen:number[]=[]
  window.addEventListener('savedrevision',event=>{
    if(event instanceof stale.SavedRevision)seen.push(event.project?.written??-1)
  })
  stale.stage(old,today,[chapter.id])
  assert.ok(await stale.flush(),stale.problem()?.message)
  assert.deepEqual(seen,[0])
  assert.deepEqual([old.written,old.chapters[0]?.text,old.chapters[0]?.origins],
    [0,source.text,[[0,source.text.length,'pasted']]])
  assert.equal((await tab(t)).projects.get(target.id)?.written,100)
})

test('restoring the last open day after midnight verifies its newly banked manuscript',async t=>{
  const store=await fixture(t), day=store.entryFor(shift(iso(),-1))
  const project=manuscript(store,day,'rain sky ')
  const upload=parseImport('last.json',exportBackup([day],[project]),iso())
  await store.importWriting(upload,()=>{})
  assert.deepEqual((await store.checkImport(upload)).conflicts,[])
  assert.deepEqual(store.entries.get(day.date)?.survivors,project.chapters[0]?.credit?.live)
  assert.deepEqual(store.projects.get(project.id)?.bank,project.chapters[0]?.credit?.live)
})

test('closing an idle day persists its survivors and a later goal change leaves that date alone',async t=>{
  const store=await fixture(t), day=store.entryFor()
  recordEdit(day,'rain ',1)
  store.mark(null,day)
  assert.ok(await store.flush())
  await store.finishDay(day)
  const other=await tab(t), reopened=other.entryFor()
  assert.deepEqual(reopened.survivors,day.live)
  await other.setGoal(1)
  assert.equal(other.goal,1)
  assert.equal(reopened.goal,750)
  assert.equal(done(reopened),false)
  assert.deepEqual((await tab(t)).entryFor(),reopened)
})
