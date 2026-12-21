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
import type { Credit, Entry, Project } from '../src/types.ts'
import { countWords, dailyCount, done, iso, recordEdit, recordManuscriptEdit, shift } from '../src/journal.ts'
import { exportBackup, exportText, parseFile, parseImport, parseProjects } from '../src/transfer.ts'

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

test('a successful load passes the move notice to the app only when confirmed', async t => {
  let moved: unknown = true
  const store = await fixture(t, async path => {
    if (path === '/api/entries') return Response.json({entries: []})
    if (path === '/api/projects') return Response.json({projects: []})
    assert.equal(path, '/api/settings')
    return Response.json({goal: 400, moved})
  })
  assert.deepEqual(await store.loadAll(), {goal: 400, moved: true})
  for (const value of [false, 'true', undefined]) {
    moved = value
    assert.deepEqual(await store.loadAll(), {goal: 400})
  }
})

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
  const otherDay = {...day, text:'Second journal', revision:0}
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

test('invalid nested response data leaves the loaded journal intact', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'One chapter')
  const send = fetch
  const invalid = [
    ['/api/entries', {entries: [{...entry, timeline: [[Date.now(), 'two']]}]}],
    ['/api/entries', {entries: [{...entry, entered: -1}]}],
    ['/api/entries', {entries: [{...entry, projectGrowth: false}]}],
    ['/api/projects', {projects: [{...book, credit: {...book.credit, growth: '12'}}]}],
    ['/api/projects', {projects: [{...book, removedChapters:[{id:book.chapters[0]?.id, written:1, credit:book.credit}]}]}],
    ['/api/projects', {projects: [{...book, removedChapters:[{id:crypto.randomUUID(), written:-1, credit:book.credit}]}]}],
    ['/api/projects', {projects: [{...book, credit: {...book.credit, pasted: false}}]}],
    ['/api/projects', {projects: [{...book, chapters: book.chapters.map(c => ({...c, text: null}))}]}],
  ] as const
  for (const [path, body] of invalid) {
    globalThis.fetch = async (url, options) => url === path ? Response.json(body) : send(url, options)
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
  for (const bad of [{dayDrafts: undefined}, {projects: [null]}, {entries: [{...day, projectEntered: -1}]}]) {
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
  author.mark(null, entry)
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
  assert.deepEqual(reopened.entryFor(yesterday.date), yesterday)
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
      if (response.ok) {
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
  assert.deepEqual(replies, [412,200,409])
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
  const second = {id: crypto.randomUUID(), title: 'After dark', text: 'Chapter two.'}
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
    chapter.text += text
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

test('storage denial leaves full writing available in memory and allows a server retry', async t => {
  const store = await fixture(t)
  const entry = store.entryFor()
  const book = manuscript(store, entry, 'Original')
  const chapter = book.chapters[0]
  assert.ok(chapter)
  Object.defineProperty(localStorage, 'setItem', {value() {
    throw new DOMException('Blocked', 'SecurityError')
  }})
  chapter.text = 'Several pages. '.repeat(10000)
  store.mark(book, entry, chapter.id)
  await failSave(store)
  assert.equal(store.unsaved()?.project?.chapters[0]?.text, chapter.text)
  assert.equal(await store.flush(), true)
  assert.deepEqual((await tab(t)).projects.get(book.id), book)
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
    if (chapter) chapter.text += ' more'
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
  chapter.text += '!'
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
  chapter.text += ' more'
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
  chapter.text += ' line'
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
  chapter.text = 'Different writing'
  draft.text = 'Different draft'
  day.title = 'Different title'
  const receipt = await store.importWriting(data,()=>{})
  assert.deepEqual([receipt.skipped,receipt.projectsSkipped,receipt.dayDraftsSkipped],[1,1,1])
  assert.deepEqual(await store.checkImport(data),{matching:[],conflicts:labels,missing:[]})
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
  assert.equal(saved.breaksAtGoal, 0)
  assert.equal(done(saved), true)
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

test('manuscript-only activity is missing until it replaces a blank placeholder', async t => {
  const store = await fixture(t)
  const day = store.entryFor()
  store.mark(null, day)
  assert.equal(await store.flush(), true)
  const restored = structuredClone(day)
  restored.goal = 500
  const book = manuscript(store, restored, 'word '.repeat(750))
  assert.ok(restored.completedAt)
  const upload = parseImport('backup.json', exportBackup([restored], [book]), day.date)
  assert.deepEqual((await store.checkImport(upload)).missing, [day.date, book.title])
  assert.equal((await store.importWriting(upload, () => {})).imported, 1)
  assert.deepEqual(await store.checkImport(upload), {matching:[day.date,book.title], conflicts:[], missing:[]})
  assert.equal(store.entryFor().text, '')
  assert.equal(store.entryFor().goal, 500)
  assert.equal(store.goal, 750)
  assert.equal(dailyCount(store.entryFor()), 750)
  assert.equal(done(store.entryFor()), true)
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

test('opening a legacy journal seeds all manuscripts before a journal-only edit and keeps the floor on reload', async t => {
  const store = await fixture(t)
  const old = {...store.entryFor(), text:'Old notes', startedAt:1, projectWords:60}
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
  assert.deepEqual([day.entered, day.projectGrowth, dailyCount(day)], [62, -140, 62])
  recordEdit(day, '', 2, 1, 'deleteContentBackward')
  store.mark(null, day)
  assert.equal(await store.flush(), true)
  const saved = (await tab(t)).entryFor()
  assert.deepEqual([saved.legacyCredit, saved.projectGrowth, dailyCount(saved)], [62, -140, 62])
  recordEdit(saved, 'word '.repeat(300), 3)
  assert.equal(dailyCount(saved), 160)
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
