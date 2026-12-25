import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { globSync, statSync } from 'node:fs'
import { copyFile, mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { test, type TestContext } from 'node:test'
import type { Editor } from '../src/editor.ts'
import { blankEntry, dailyCount, iso, shift } from '../src/journal.ts'
import { editorDOM } from './editor-dom.ts'

// Run the page's real commands and event listeners. Only the surrounding
// page, WK message handler and transport are stand-ins. Each GET reopens
// the disposable SQLite journal, including for the assertions.
const python = `import sys, json
from pathlib import Path
sys.path.insert(0, 'tests')
from test_native_store import Reference, server
journal = server.Journal(Path(sys.argv[1]))
print(json.dumps(Reference(journal).request(**json.load(sys.stdin))))`
function storeCommand(binary: string, sources: string[]) {
  // Match test_native_store.py. Older apps can open a window instead of answering --serve-stdio.
  const build = statSync(binary, {throwIfNoEntry: false})
  const native = build?.isFile() && sources.every(file => {
    const source = statSync(file, {throwIfNoEntry: false})
    return source && source.mtimeMs <= build.mtimeMs
  })
  return native ? {command: binary, args: ['--serve-stdio']} : {command: 'python3', args: ['-B', '-c', python]}
}
const store = storeCommand('desktop/build/Wordhoard.app/Contents/MacOS/Wordhoard', globSync(['desktop/Sources/*.swift']))

test('dictation uses Python when a Swift source is newer than the desktop build', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wordhoard-build-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  const app = join(dir, 'Wordhoard'), source = join(dir, 'main.swift')
  await copyFile('desktop/Sources/main.swift', source)
  assert.equal(storeCommand(app, [source]).command, 'python3')
  await copyFile(source, app)
  await utimes(app, 1, 1)
  assert.equal(storeCommand(app, [source]).command, 'python3')
  await utimes(source, 0, 0)
  assert.deepEqual(storeCommand(app, [source]), {command: app, args: ['--serve-stdio']})
})

let home = ''
const request: typeof fetch = async (path, options) => {
  assert.ok(home && typeof path === 'string' && path.startsWith('/api/'))
  const body: unknown = typeof options?.body === 'string' ? JSON.parse(options.body) : null
  const input = JSON.stringify({path, method: options?.method, body}) + '\n'
  const result = spawnSync(store.command, [...store.args, home],
    {input, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL', env: {...env, WORDS_HOME: home}})
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  const response: {body: unknown, status: number} = JSON.parse(result.stdout)
  return Response.json(response.body, {status: response.status})
}

const {doc, Control} = editorDOM()
const controls = new Map<string, InstanceType<typeof Control>>()
function control(key: string) {
  const found = controls.get(key)
  if (found) return found
  const el = new Control()
  controls.set(key, el)
  return el
}
const main = control('#main'), tools = control('#tools')
const modal = Object.assign(control('#modal'), {
  open: false,
  close() {
    if (!this.open) return
    this.open = false
    queueMicrotask(() => control('#modal').dispatchEvent(new Event('close')))
  },
  showModal() {
    this.open = true
    control('#change-status').textContent = ''
    control('#modal').dispatchEvent(new Event('focusin'))
  },
  querySelector(selector: string) {
    if (['.modal-body', '[data-action="close"]', '.chapters'].includes(selector)) return control(selector)
    return selector === '[data-action="retry"]' && control('#modal').innerHTML.includes('data-action="retry"') ? control('retry') : null
  },
})
Object.assign(Control.prototype, {
  insertAdjacentHTML() {}, querySelectorAll() { return [] }, select() {},
  closest(this: HTMLButtonElement, selector: string) {
    return selector === 'button' || this.dataset.action?.startsWith('tool-') ? this : null
  },
})
Object.assign(tools, {querySelector: control})
Object.assign(control('[data-action="tool-timer"]'), {querySelector: control})
Object.assign(doc, {
  documentElement: new Control(), fonts: {ready: Promise.resolve()}, querySelectorAll: () => [],
  querySelector(key: string) {
    if (key === '#editor') {
      const find = (el: InstanceType<typeof Control>): InstanceType<typeof Control> | undefined =>
        el.id === 'editor' ? el : el.children.map(find).find(Boolean)
      return find(main) ?? null
    }
    if (key === '.month-nav' && !main.innerHTML.includes('month-nav')) return null
    return control(key)
  },
})
const messages: Record<string, unknown>[] = []
const host = {async postMessage(message: Record<string, unknown>) {
  messages.push(message)
  return {lock: false, delay: 5, reminder: false, minutes: 1140, nudge: false, denied: false, dictation: true}
}}
const routes: {route: string}[] = []
const page = Object.assign(new EventTarget(), {
  webkit: {messageHandlers: {wordhoard: host}}, scrollTo() {},
  history: {
    replaceState(state: {route: string}) { routes.splice(-1, 1, state) },
    pushState(state: {route: string}) { routes.push(state) },
  },
})
Object.assign(globalThis, {window: page, HTMLFormElement: Control, fetch: request, location: new URL('wordhoard://app/'),
  innerWidth: 375, innerHeight: 700, scrollY: 0, scrollBy() {}, getComputedStyle: () => ({paddingBottom: '0'}), setInterval() {}, requestAnimationFrame() {},
  matchMedia: () => ({matches: true})})
const {api, loadAll, drafts, discardLocal, projects, entries, unsaved, problem, flush} = await import('../src/store.ts')
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
function dispatch(type: string, target: EventTarget) {
  const event = new Event(type, {cancelable: true})
  Object.defineProperty(event, 'target', {value: target})
  doc.dispatchEvent(event)
}
function click(action: string, data = {}) {
  dispatch('click', Object.assign(new Control('button'), {dataset: {action, ...data}}))
}
function pop(state?: {route: string}) {
  assert.ok(state)
  page.dispatchEvent(Object.assign(new Event('popstate'), {state}))
}
function name(kind: string) {
  Object.assign(control('#title'), {value: 'Next'})
  dispatch('submit', Object.assign(new Control('form'), {id: 'naming', dataset: {kind}}))
}
function editor() {
  const ed = document.querySelector<Editor>('#editor')
  assert.ok(ed, main.innerHTML + control('#toast').textContent)
  return ed
}
function mic() {
  const button = tools.children.find(el => el.id === 'dictate')
  assert.ok(button?.onclick)
  button.onclick()
}
function start() {
  messages.length = 0
  mic()
  const session = messages.find(m => m.action === 'start')?.session
  assert.ok(session)
  return (kind: string, text = '', id = session) =>
    page.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind, text, session: id}}))
}
const original = 'One two three four five', journal = 'Private journal'
const day = iso(), id = crypto.randomUUID(), chapter = crypto.randomUUID()
async function setup(t: TestContext, text = original, title = 'One', note = journal) {
  home = await mkdtemp(join(tmpdir(), 'wordhoard-speech-'))
  t.after(async () => {
    globalThis.fetch = request
    const session = messages.findLast(m => m.action === 'start')?.session
    page.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind: 'stopped', text: '', session}}))
    await settle()
    discardLocal()
    modal.close()
    await rm(home, {recursive: true, force: true})
    home = ''
  })
  await api(`entries/${day}`, 'PUT', {...blankEntry(day), text: note})
  await api(`projects/${id}`, 'PUT', {id, title: 'The book', kind: 'book', revision: 0, updatedAt: 0,
    archived: false, chapters: [{id: chapter, title, text},
      {id: crypto.randomUUID(), title: 'Two', text: 'Other chapter'}]})
  if (!window.wordhoard) await import('../src/app.ts')
  else await loadAll()
  await settle()
  click('open', {id, chapter, pos: String(text.length)})
  await settle()
  const ed = editor()
  assert.equal(ed.value, text.replace(/\r\n?/g, '\n'))
  return ed
}
async function checkSaved(text: string, credit = 1, note = journal) {
  const book = (await api('projects')).projects[0]
  const entry = (await api('entries')).entries.find(e => e.date === day)
  assert.ok(book && entry)
  assert.equal(book.chapters[0]?.text, text)
  assert.equal(entry.text, note)
  assert.equal(entry.projectWords, credit)
  assert.equal(book.credit?.words, credit)
  assert.equal(dailyCount(entry), credit + note.split(' ').length)
  return book
}

test('125 dictated words pass through editor input to the saved chapter and daily credit', async t => {
  await setup(t)
  const emit = start()
  emit('status', 'Downloading 50%')
  assert.equal(tools.children.find(el => el.id === 'dictation-status')?.textContent, 'Downloading 50%')
  emit('preview', 'Draft')
  emit('final', 'Wrong', 'stale session')
  assert.equal(editor().value, original)
  click('more')
  await settle()
  const premature = modal.open
  emit('final', 'Dictated '.repeat(125))
  emit('stopped')
  await settle()
  emit('final', 'Late')
  const book = await checkSaved(original + ' Dictated'.repeat(125), 125)
  assert.deepEqual(book.chapters[0]?.origins, [
    [0, original.length, 'legacy'], [original.length, original.length + 125 * ' Dictated'.length, 'dictated', day],
  ])
  assert.equal(premature, false)
  assert.ok(modal.open)
})

test('consecutive recognition results keep a possessive together as one word', async t => {
  const ed = await setup(t, '')
  const emit = start()
  emit('final', 'Simon')
  emit('final', "'s notebook")
  emit('stopped')
  await settle()
  assert.equal(ed.value, "Simon's notebook")
  await checkSaved(ed.value, 2)
})

test('a dictated possessive after italics adds only the new noun to the saved day', async t => {
  await setup(t, '*Simon*')
  const emit = start()
  emit('final', "'s notebook")
  emit('stopped')
  await settle()
  await checkSaved("*Simon*'s notebook", 1)
})

test('dictating over older words immediately counts and cancels the nudge', async t => {
  const ed = await setup(t, 'old '.repeat(20).trim(), 'One', '')
  ed.setSelectionRange(0, ed.value.length)
  const emit = start()
  emit('final', 'new '.repeat(20))
  assert.equal(ed.value, 'new '.repeat(20).trim())
  const progress = messages.find(m => m.action === 'progress')
  assert.equal(progress?.words, 20)
  assert.equal(progress?.wrote, true)
  emit('final', 'another')
  assert.equal(messages.findLast(m => m.action === 'progress')?.words, 21)
  emit('stopped')
  await settle()
})

test('Stop then Select All keeps the preview range and the entire chapter', async t => {
  const ed = await setup(t)
  const emit = start()
  emit('preview', 'Draft')
  mic()
  ed.setSelectionRange(0, ed.value.length)
  doc.dispatchEvent(new Event('selectionchange'))
  assert.equal(doc.body.children.find(el => el.id === 'dictation-preview')?.textContent, 'Draft')
  emit('final', 'Six')
  emit('stopped')
  await settle()
  await checkSaved(original + ' Six')
})

test('a disposed editor delivers its last phrase to its own saved document', async t => {
  const ed = await setup(t)
  const emit = start()
  ed.dispose()
  ed.remove()
  emit('final', 'Six')
  emit('stopped')
  await settle()
  const book = await checkSaved(original + ' Six')
  assert.deepEqual(book.chapters[0]?.origins, [
    [0, original.length, 'legacy'], [original.length, original.length + 4, 'dictated', day],
  ])
})

for (const detached of [false, true]) {
  test('dictation uses normalized offsets in a restored CRLF chapter, detached=' + detached, async t => {
    const ed = await setup(t, 'First\r\nSecond')
    const emit = start()
    if (detached) { ed.dispose(); ed.remove() }
    emit('final', 'Third')
    emit('final', 'Fourth')
    emit('stopped')
    await settle()
    await checkSaved('First\nSecond Third Fourth', 2)
  })
}

test('quit flush waits for the last phrase even immediately after Stop', async t => {
  await setup(t)
  const emit = start()
  emit('preview', 'Last')
  mic()
  let done = false
  const saved = window.wordhoard?.flush().then(ok => { done = true; return ok })
  await settle()
  assert.equal(done, false)
  emit('final', 'Six')
  emit('stopped')
  assert.equal(await saved, true)
  await checkSaved(original + ' Six')
})

test('quit saves the pending preview on timeout without a native reply', async t => {
  await setup(t)
  const emit = start()
  emit('preview', 'Six')
  const pending = window.wordhoard?.flush()
  assert.equal(messages.at(-1)?.action, 'stop')
  assert.equal(await Promise.race([pending, new Promise(resolve => setTimeout(resolve, 4500))]), true)
  emit('final', 'Late')
  await checkSaved(original + ' Six')
})

test('navigation blocks a new recording throughout a delayed save', async t => {
  const ed = await setup(t)
  const hold = Promise.withResolvers<void>()
  globalThis.fetch = async (path, options) => { await hold.promise; return request(path, options) }
  ed.insertText(' Six')
  click('today')
  await settle()
  messages.length = 0
  mic()
  hold.resolve()
  await settle()
  assert.equal(messages.some(m => m.action === 'start'), false)
  assert.equal(editor().value, journal)
  await checkSaved(original + ' Six')
})

async function openReminder() {
  page.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind: 'today'}}))
  await settle()
}

async function editPrompts() {
  click('tool-warmup')
  await settle()
  click('tool-reading', {reading: 'mine'})
  const list = document.querySelector<HTMLTextAreaElement>('#tool-prompt-list')
  assert.ok(list?.oninput)
  list.value = 'A letter arrives\nA door opens'
  list.oninput(new InputEvent('input', {inputType: 'insertText'}))
  return list
}

test('a reminder leaves unfinished My prompts open on the original page', async t => {
  const ed = await setup(t)
  const list = await editPrompts()
  await openReminder()
  assert.ok(modal.open)
  assert.ok(document.activeElement === list)
  assert.equal(list.value, 'A letter arrives\nA door opens')
  assert.equal(editor(), ed)
})

test('a reminder opens today after saving, then keeps the selection and undo history', async t => {
  const chapterEditor = await setup(t)
  chapterEditor.insertText(' Six')
  await openReminder()
  const ed = editor()
  assert.equal(ed.value, journal)
  await checkSaved(original + ' Six')
  ed.insertText(' entry')
  ed.setSelectionRange(0, 7)
  await openReminder()
  assert.equal(editor().selectionStart, 0)
  assert.equal(editor().selectionEnd, 7)
  editor().undo()
  assert.equal(editor().value, journal)
  assert.equal(editor(), ed)
})

test('Back twice during a save opens the latest history destination', async t => {
  await setup(t)
  const first = routes.at(-1)
  click('today')
  await settle()
  const second = routes.at(-1)
  click('open', {id, chapter: projects.get(id)?.chapters[1]?.id})
  await settle()
  const ed = editor()
  assert.equal(ed.value, 'Other chapter')
  const hold = Promise.withResolvers<void>()
  globalThis.fetch = async (...args) => { await hold.promise; return request(...args) }
  ed.insertText('More ')
  pop(second)
  pop(first)
  await settle()
  assert.equal(editor(), ed)
  hold.resolve()
  await settle()
  assert.equal(editor().value, original)
  assert.equal((await api('projects')).projects[0]?.chapters[1]?.text, 'More Other chapter')
})

for (const action of ['add-chapter', 'split', 'archive', 'join', 'delete', 'import', 'more', 'tool-timer']) {
  test('delayed dictation is saved before ' + action, async t => {
    const ed = await setup(t, action === 'split' ? 'One\n\ntwo three four five' : original)
    if (action === 'split') ed.setSelectionRange('One\n\ntwo'.length)
    const emit = start()
    emit('preview', 'Draft')
    const first = action === 'archive' ? 'project-menu' : ['split', 'join', 'delete'].includes(action) ? 'chapters' : action
    click(first)
    await settle()
    const premature = modal.open
    // Submit as soon as the dialog is available, even if a regression
    // lets it open while the last phrase is still in flight.
    async function submit() {
      if (action === 'archive') click('archive')
      if (action === 'split') {
        click('split')
        await settle()
        assert.match(modal.innerHTML, /last paragraph break/)
        name(action)
      }
      if (action === 'join') click(action)
      if (action === 'delete') {
        click(action)
        await settle()
        assert.match(modal.innerHTML, new RegExp('confirm-' + action))
        click('confirm-' + action)
      }
      if (action === 'import') {
        const file = document.querySelector<HTMLInputElement>('#file')
        assert.ok(file?.onchange)
        Object.assign(file, {files: [new File(['Earlier'], shift(day, -1) + '.txt')]})
        await file.onchange(new Event('change'))
        click('do-import')
      }
    }
    if (premature) await submit()
    emit('final', 'Six')
    emit('stopped')
    await settle()
    if (action === 'add-chapter') {
      assert.equal(modal.open, false)
      assert.notEqual(editor(), ed)
    } else if (!premature) {
      assert.ok(modal.open)
      await submit()
      await settle()
    }
    const six = original + ' Six'
    const text = action === 'split' ? 'One\n\n' : action === 'join' ? six + '\n\nOther chapter' :
      action === 'delete' ? 'Other chapter' : six
    const saved = await checkSaved(text, action === 'delete' ? 0 : 1)
    assert.equal(premature, false, 'dialog opened before saving speech')
    if (action === 'add-chapter') assert.equal(saved.chapters[1]?.text, '')
    if (action === 'split') assert.equal(saved.chapters[1]?.text, 'two Six three four five')
    if (action === 'archive') {
      assert.equal(saved.archived, true)
      click('today')
      await settle()
      editor().insertText(' intact')
      assert.equal(await window.wordhoard?.flush(), true)
      await checkSaved(six, 1, journal + ' intact')
    }
    if (action === 'join' || action === 'delete') assert.equal(saved.chapters.length, 1)
    if (action === 'import') assert.equal((await api('entries')).entries.length, 2)
    const drafts = (await api(`entries/${day}/chapters`)).chapters
    if (action === 'split') {
      const tail = saved.chapters[1]?.id
      assert.ok(tail)
      const parts = [chapter, tail].map(id => drafts.find(c => c.chapterId === id)?.text)
      assert.deepEqual(parts, ['One\n\n', 'two Six three four five'])
      assert.equal(parts.join(''), 'One\n\ntwo Six three four five')
    } else if (action === 'join') {
      assert.deepEqual(drafts.map(d => [d.chapterId, d.text, d.chapterWords, d.projectWords]), [[chapter, text, 1, 1]])
      assert.deepEqual(drafts[0]?.origins, saved.chapters[0]?.origins)
    } else assert.equal(drafts.find(c => c.chapterId === chapter)?.text, six)
  })
}

test('chapter navigation waits for a delayed phrase and a successful save', async t => {
  const ed = await setup(t)
  const next = (await api('projects')).projects[0]?.chapters[1]
  assert.ok(next)
  const emit = start()
  emit('preview', 'Six')
  click('open', {id, chapter: next.id})
  const hold = Promise.withResolvers<void>()
  globalThis.fetch = async (path, options) => { await hold.promise; return request(path, options) }
  emit('final', 'Six')
  emit('stopped')
  await settle()
  assert.equal(editor(), ed)
  hold.resolve()
  await settle()
  assert.equal(editor().value, next.text)
  ed.value = 'Stale input'
  ed.dispatchEvent(new InputEvent('input', {inputType: 'insertText'}))
  await window.wordhoard?.flush()
  const saved = await checkSaved(original + ' Six')
  assert.equal(saved.chapters[1]?.text, next.text)
})

test('changing day after a speech error saves the last preview to the journal', async t => {
  await setup(t)
  click('today')
  await settle()
  const emit = start()
  emit('preview', 'First draft')
  emit('preview', 'Corrected')
  click('date', {day: shift(day, -1)})
  emit('error', 'Audio input changed')
  emit('stopped')
  await settle()
  const note = (await api('entries')).entries[0]
  assert.equal(note?.text, journal + ' Corrected')
  assert.equal(note?.projectWords, 0)
  assert.equal(dailyCount(note), 3)
  assert.equal((await api('projects')).projects[0]?.chapters[0]?.text, original)
})

test('failed speech save keeps the editor and blocks structural changes', async t => {
  const ed = await setup(t)
  const emit = start()
  globalThis.fetch = async () => Response.json({error: 'Offline'}, {status: 500})
  click('add-chapter')
  emit('final', 'Six')
  emit('stopped')
  await settle()
  assert.equal(editor(), ed)
  assert.match(control('#change-status').innerHTML, /Couldn’t save your writing/)
  assert.equal(await window.wordhoard?.flush(), false)
  globalThis.fetch = request
  click('retry')
  await settle()
  const saved = await checkSaved(original + ' Six')
  assert.equal(saved.chapters.length, 2)
})

test('a second command awaiting a failed speech save leaves the first tool visible', async t => {
  await setup(t)
  const emit = start()
  globalThis.fetch = async () => { throw Error('Offline') }
  click('tool-sounds')
  click('add-chapter')
  emit('final', 'Six')
  emit('stopped')
  await settle()
  assert.ok(problem())
  assert.ok(modal.open)
  assert.match(modal.innerHTML, /Ambient sounds/)
  assert.doesNotMatch(control('#change-status').innerHTML, /class="recovery"/)
})

function paste(text: string) {
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', text)
  editor().dispatchEvent(Object.assign(new Event('paste', {cancelable: true}), {clipboardData}))
}
async function deleteChapter() {
  click('delete')
  await settle()
  click('confirm-delete')
  await settle()
}

test('deleting and pasting a dictated chapter credits its words only once', async t => {
  const ed = await setup(t, '')
  const emit = start()
  emit('final', 'Word '.repeat(50))
  emit('stopped')
  await settle()
  const copy = ed.value
  const before = await checkSaved(copy, 50)
  await deleteChapter()
  const deleted = await checkSaved('Other chapter', 0)
  assert.equal(deleted.written, 0)
  assert.equal(deleted.revision, before.revision + 1)
  assert.equal((await api(`entries/${day}/chapters`)).chapters[0]?.text, copy)
  paste(copy + ' ')
  assert.equal(await window.wordhoard?.flush(), true)
  const moved = await checkSaved(copy + ' Other chapter', 50)
  assert.equal(moved.written, 50)
  assert.equal(entries.get(day)?.peakWords, 52)
})

test('deleting an older chapter after a bulk paste leaves no writing deficit', async t => {
  await setup(t)
  paste(' pasted'.repeat(100))
  await deleteChapter()
  const book = await checkSaved('Other chapter', 0)
  assert.deepEqual(book.credit, {date: day, words: 0})
  editor().insertText('New ')
  assert.equal(await window.wordhoard?.flush(), true)
  await checkSaved('New Other chapter', 1)
})

test('a stale daily entry blocks chapter deletion without changing either live document', async t => {
  const ed = await setup(t)
  ed.insertText(' Six')
  assert.equal(await window.wordhoard?.flush(), true)
  const entry = entries.get(day)
  assert.ok(entry)
  await api(`entries/${day}`, 'PUT', {...entry, text: 'Another tab', origins:[[0, 'Another tab'.length, 'legacy']]})
  const hold = Promise.withResolvers<void>()
  globalThis.fetch = async (...args) => { await hold.promise; return request(...args) }
  await deleteChapter()
  assert.equal(unsaved()?.project?.chapters.length, 1)
  assert.equal(unsaved()?.entry?.projectWords, 0)
  hold.resolve()
  await settle()
  assert.match(control('#change-status').innerHTML, /different version was saved on this Mac/i)
  assert.equal(unsaved(), null)
  assert.equal(await window.wordhoard?.flush(), true)
  assert.equal(entry.projectWords, 1)
  assert.equal(projects.get(id)?.chapters.length, 2)
  assert.equal(editor(), ed)
  const book = await checkSaved(original + ' Six', 1, 'Another tab')
  assert.equal(book.chapters.length, 2)

  // A conflict with actual writing still needs recovery.
  click('close')
  ed.insertText(' Seven')
  assert.equal(ed.value, original + ' Six Seven')
  assert.equal(await window.wordhoard?.flush(), false)
  assert.ok(problem()?.conflict)
  assert.equal(unsaved()?.project?.chapters[0]?.text, ed.value)
})

test('Split uses the editor offset after CRLF and a whole emoji', async t => {
  const ed = await setup(t, 'A\r\n😀\r\n\r\nB')
  ed.setSelectionRange('A\n😀\n\n'.length)
  click('chapters')
  await settle()
  click('split')
  await settle()
  assert.match(modal.innerHTML, /id="naming"/)
  assert.doesNotMatch(modal.innerHTML, /last paragraph break/)
  name('split')
  await settle()
  assert.deepEqual((await api('projects')).projects[0]?.chapters.map(c => c.text), ['A\n😀\n\n', 'B', 'Other chapter'])
  assert.equal(editor().value, 'B')
  assert.equal(await window.wordhoard?.flush(), true)
})

for (const limit of ['10,000', '16 MiB']) {
  test('chapter operations stop before staging a manuscript beyond ' + limit, async t => {
    const ed = await setup(t, 'AB')
    const book = projects.get(id)
    assert.ok(book?.chapters[1])
    let requests = 0
    globalThis.fetch = async () => { requests++; return Response.json({error: 'Too large'}, {status: 400}) }
    if (limit === '10,000') {
      while (book.chapters.length < 10_000) book.chapters.push({id: crypto.randomUUID(), title: '', text: ''})
      click('add-chapter')
    } else {
      // Exactly 16 MiB in UTF-8 until Join adds two line breaks.
      click('chapters')
      await settle()
      book.chapters[1].text = 'é'.repeat(8 * 1024 ** 2 - 1)
      click('join')
    }
    await settle()
    assert.equal(requests, 0)
    assert.ok(modal.open)
    assert.match(control('#change-status').innerHTML, new RegExp(limit))
    assert.equal(unsaved(), null)
    assert.equal(await window.wordhoard?.flush(), true)
    click('close')
    ed.setSelectionRange(1, 2)
    ed.insertText('C')
    assert.equal(ed.value, 'AC')
  })
}

for (const action of ['add-chapter', 'name-chapter', 'move-down', 'delete']) {
  test('a rejected ' + action + ' leaves the original editor, navigation and Quit usable', async t => {
    const ed = await setup(t)
    ed.insertText(' Six')
    click('chapters')
    await settle()
    const book = projects.get(id)
    const before = structuredClone(book)
    const entry = structuredClone(entries.get(day))
    globalThis.fetch = async () => Response.json({error: 'Invalid request'}, {status: 400})
    if (action === 'delete') await deleteChapter()
    else {
      click(action, {i: '0'})
      await settle()
      if (action === 'name-chapter') name(action)
      await settle()
    }
    assert.equal(projects.get(id), book)
    assert.deepEqual(book, before)
    assert.deepEqual(entries.get(day), entry)
    assert.equal(editor(), ed)
    assert.ok(modal.open)
    assert.match(control('#change-status').innerHTML, /Invalid request/)
    assert.doesNotMatch(control('#change-status').innerHTML, /data-action="retry"/)
    assert.equal(unsaved(), null)
    assert.equal(problem(), null)
    assert.equal(await window.wordhoard?.flush(), true)
    click('close')
    globalThis.fetch = request
    ed.undo()
    assert.equal(ed.value, original)
    ed.insertText(' Seven')
    click('today')
    await settle()
    assert.equal(editor().value, journal)
    assert.equal((await api('projects')).projects[0]?.chapters[0]?.text, original + ' Seven')
  })
}

async function unconfirmedAddition(t: TestContext) {
  const ed = await setup(t)
  globalThis.fetch = async () => { throw Error('Offline') }
  click('add-chapter')
  await settle()
  const staged = unsaved()?.project?.chapters[1]
  assert.ok(staged)
  click('close')
  await settle()
  assert.equal(ed.readOnly, true)
  return staged.id
}

test('a second Add chapter reopens recovery and retries the original addition', async t => {
  const staged = await unconfirmedAddition(t)
  click('add-chapter')
  await settle()
  assert.ok(modal.open)
  assert.match(control('#change-status').innerHTML, /data-action="retry"/)
  globalThis.fetch = request
  click('retry')
  await settle()
  assert.equal(modal.open, false)
  assert.equal(unsaved(), null)
  assert.equal(editor().dataset.chapter, staged)
  const saved = (await api('projects')).projects[0]
  assert.equal(saved?.chapters.length, 3)
  assert.equal(saved?.chapters[1]?.id, staged)
})

test('dictation after midnight cannot bypass an unconfirmed chapter change', async t => {
  const staged = await unconfirmedAddition(t)
  t.mock.timers.enable({apis: ['Date'], now: new Date(shift(day, 1) + 'T00:01:00')})
  messages.length = 0
  mic()
  assert.equal(messages.some(m => m.action === 'start'), false)
  assert.equal(unsaved()?.project?.chapters[1]?.id, staged)
  assert.equal(editor().readOnly, true)
})

for (const rejected of [false, true]) {
  test('a background chapter retry leaves My prompts intact until close, rejected=' + rejected, async t => {
    const ed = await setup(t)
    globalThis.fetch = async () => Response.json({error: 'Offline'}, {status: 500})
    click('add-chapter')
    await settle()
    assert.match(control('#change-status').innerHTML, /data-action="retry"/)
    click('close')
    const list = await editPrompts()
    const dialog = modal.firstChild
    globalThis.fetch = rejected ? async () => Response.json({error: 'Request too large.'}, {status: 413}) : request
    // Run the same flush as the store's six-second timer.
    assert.equal(await flush(), !rejected)
    assert.equal(unsaved(), null)
    assert.equal(projects.get(id)?.chapters.length, rejected ? 2 : 3)
    assert.equal(editor(), ed)
    assert.ok(modal.open)
    assert.equal(modal.firstChild, dialog)
    assert.ok(document.activeElement === list)
    assert.equal(list.value, 'A letter arrives\nA door opens')
    click('close')
    await settle()
    assert.equal(modal.open, rejected)
    if (rejected) {
      assert.match(control('#change-status').innerHTML, /Request too large/)
      assert.equal(editor(), ed)
    } else {
      assert.equal(editor().value, '')
      assert.equal(editor().dataset.chapter, projects.get(id)?.chapters[1]?.id)
    }
  })
}

test('a chapter rejection when Quit retries a save unlocks the original editor', async t => {
  const ed = await setup(t)
  globalThis.fetch = async () => { throw Error('Offline') }
  click('add-chapter')
  await settle()
  assert.match(control('#change-status').innerHTML, /data-action="retry"/)
  globalThis.fetch = async () => Response.json({error: 'Request too large.'}, {status: 413})
  assert.equal(await window.wordhoard?.flush(), true)
  assert.ok(modal.open)
  assert.match(control('#change-status').innerHTML, /Request too large/)
  assert.equal(await window.wordhoard?.flush(), true)
  click('close')
  ed.insertText(' Six')
  assert.equal(editor().value, original + ' Six')
})

test('a retried move updates the current chapter number and its place in the book', async t => {
  const ed = await setup(t, original, '')
  const other = projects.get(id)?.chapters[1]
  assert.ok(other)
  click('chapters')
  await settle()
  globalThis.fetch = async () => Response.json({error: 'Offline'}, {status: 500})
  click('move-down', {i: '0'})
  await settle()
  assert.match(control('#change-status').innerHTML, /data-action="retry"/)
  globalThis.fetch = request
  click('retry')
  await settle()
  assert.deepEqual((await api('projects')).projects[0]?.chapters.map(c => c.id), [other.id, chapter])
  assert.match(control('.project-top [data-action=chapters]').innerHTML, /Chapter 2/)
  assert.equal(ed.parentElement?.previousElementSibling?.children.length, 2)
  assert.equal(editor(), ed)
  ed.insertText(' Six')
  assert.equal(await window.wordhoard?.flush(), true)
  assert.equal((await api('projects')).projects[0]?.chapters[1]?.text, original + ' Six')
})

test('a lost chapter acknowledgement is retried without duplicating the addition or losing later edits', async t => {
  const ed = await setup(t)
  globalThis.fetch = async (...args) => {
    await request(...args)
    throw Error('Lost after commit')
  }
  click('add-chapter')
  await settle()
  globalThis.fetch = async () => { throw Error('Offline') }
  assert.equal(await window.wordhoard?.flush(), false)
  assert.equal(projects.get(id)?.chapters.length, 2)
  assert.equal(unsaved()?.project?.chapters.length, 3)
  assert.match(control('#change-status').innerHTML, /data-action="retry"/)
  click('close')
  ed.insertText(' Stale')
  assert.equal(ed.value, original)
  globalThis.fetch = request
  assert.equal(await window.wordhoard?.flush(), true)
  assert.equal(editor().value, '')
  assert.equal(problem(), null)
  editor().insertText('New')
  assert.equal(await window.wordhoard?.flush(), true)
  const book = await checkSaved(original)
  assert.equal(book.chapters.length, 3)
  assert.equal(book.chapters[1]?.text, 'New')
  assert.equal(book.revision, 3)
})

test('ambient sound controls stay accessible during a save conflict', async t => {
  const ed = await setup(t)
  const book = projects.get(id)
  assert.ok(book)
  await api(`projects/${id}`, 'PUT', {...book, title: 'Another tab'})
  ed.insertText(' Six')
  click('tool-sounds')
  await settle()
  assert.match(modal.innerHTML, /Ambient sounds/)
  click('close')
  assert.equal(await window.wordhoard?.flush(), false)
  click('tool-sounds')
  await settle()
  assert.match(modal.innerHTML, /Ambient sounds/)
  assert.match(modal.innerHTML, /tool-track/)
  assert.equal(editor(), ed)
  assert.ok(problem()?.conflict)
})

async function delayedAddition(t: TestContext, backAndForward: boolean) {
  const ed = await setup(t)
  const hold = Promise.withResolvers<void>()
  globalThis.fetch = async (path, options) => { await hold.promise; return request(path, options) }
  click('add-chapter')
  await settle()
  click('close')
  await settle()
  if (backAndForward) {
    pop(routes.at(-2))
    pop(routes.at(-1))
  }
  ed.insertText(' Orphan')
  hold.resolve()
  await settle()
  assert.equal(ed.value, original)
  assert.equal(await window.wordhoard?.flush(), true)
  assert.notEqual(editor(), ed)
  assert.equal(projects.get(id)?.chapters.length, 3)
  assert.equal(editor().value, backAndForward ? original : '')
  editor().insertText('Six')
  assert.match(editor().value, /Six/)
}
test('the old editor refuses stale text during an instant chapter save', t => delayedAddition(t, false))
test('Back then Forward during a chapter save opens the confirmed version', t => delayedAddition(t, true))

test('a tall preview uses the larger gap and regains its height after resize', async t => {
  await setup(t)
  const preview = doc.body.children.find(el => el.id === 'dictation-preview')
  assert.ok(preview)
  const dock = control('#dock'), rect = dock.getBoundingClientRect, range = doc.createRange
  const height = preview.offsetHeight, viewport = innerHeight
  t.after(() => {
    preview.offsetHeight = height
    doc.createRange = range
    dock.getBoundingClientRect = rect
    Object.assign(globalThis, {innerHeight: viewport})
  })
  Object.assign(globalThis, {innerHeight: 250})
  dock.getBoundingClientRect = () => ({top: innerHeight - 64, bottom: innerHeight, left: 0})
  let top = 85
  doc.createRange = () => ({...range(), getClientRects: () => [{top, bottom: top + 20, left: 365}]})
  preview.offsetHeight = 150
  const emit = start()
  emit('status')
  emit('preview', 'A long phrase '.repeat(20))
  assert.equal(preview.hidden, false)
  assert.equal(preview.style.top, '0px')
  assert.equal(preview.style.height, '82px')
  assert.equal(preview.style.left, '295px')
  top = 60
  page.dispatchEvent(new Event('scroll'))
  assert.equal(preview.style.top, '83px')
  assert.equal(preview.style.height, '103px')
  Object.assign(globalThis, {innerHeight: 500})
  page.dispatchEvent(new Event('resize'))
  assert.equal(preview.style.height, '')
  emit('preview')
  emit('stopped')
  await settle()
})

test('the next preview follows the last phrase even if the selection moves', async t => {
  const ed = await setup(t)
  ed.insertText(' “*bad*”')
  const pos = ed.value.indexOf('bad')
  ed.setSelectionRange(pos, pos + 3)
  const emit = start()
  emit('final', 'very')
  const anchor = ed.caretRect(pos + 'very'.length)
  ed.setSelectionRange(0, ed.value.length)
  emit('preview', 'great')
  doc.dispatchEvent(new Event('selectionchange'))
  const preview = doc.body.children.find(el => el.id === 'dictation-preview')
  assert.ok(preview)
  assert.equal(preview.textContent, 'great')
  assert.equal(preview.hidden, false)
  assert.notEqual(ed.caretRect().left, anchor.left)
  assert.equal(preview.style.left, anchor.left + 'px')
  assert.equal(preview.style.top, anchor.bottom + 3 + 'px')
  mic()
  emit('final', 'good')
  emit('stopped')
  await settle()
  await checkSaved(original + ' “*very good*”', 2)
})

test('midnight waits for journal composition to commit and saves it once to its starting day', async t => {
  await setup(t, original, 'One', 'Start ')
  click('today')
  await settle()
  const ed = editor()
  ed.focus()
  ed.setSelectionRange(ed.value.length)
  ed.dispatchEvent(new Event('compositionstart'))
  const line = ed.children[0]
  assert.ok(line)
  line.textContent = 'Start 夜'
  ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:'夜', isComposing:true}))
  const realDate = Date, tomorrow = shift(day, 1)
  globalThis.Date = new Proxy(realDate, {
    construct(target, args) { return args.length ? Reflect.construct(target, args) : new realDate(tomorrow + 'T00:01:00') },
  })
  try {
    page.dispatchEvent(new Event('focus'))
    await settle()
    assert.equal(ed.disposed, false)
    ed.dispatchEvent(Object.assign(new Event('compositionend'), {data:'夜'}))
    await settle()
    assert.equal(editor().value, '')
    editor().insertText('Morning')
    assert.equal(await window.wordhoard?.flush(), true)
    const saved = (await api('entries')).entries
    const prior = saved.find(e => e.date === day), next = saved.find(e => e.date === tomorrow)
    assert.equal(prior?.text, 'Start 夜')
    // The saved legacy word is a floor. Only 夜 carries today's typed origin.
    assert.equal(dailyCount(prior), 2)
    assert.deepEqual(prior?.origins, [[0, 6, 'legacy'], [6, 7, 'typed', day]])
    assert.equal(prior?.revision, 2)
    assert.equal(next?.text, 'Morning')
    assert.equal(dailyCount(next), 1)
  } finally {
    globalThis.Date = realDate
    page.dispatchEvent(new Event('focus'))
    await settle()
  }
})

test('midnight credits pending speech to the old day and new input to the new day', async t => {
  const ed = await setup(t)
  const emit = start()
  emit('preview', 'Six')
  const realDate = Date, tomorrow = shift(day, 1)
  globalThis.Date = new Proxy(realDate, {
    construct(target, args) { return args.length ? Reflect.construct(target, args) : new realDate(tomorrow + 'T00:01:00') },
  })
  try {
    page.dispatchEvent(new Event('focus'))
    await settle()
    emit('final', 'Six')
    emit('stopped')
    await settle()
    await checkSaved(original + ' Six')
    ed.insertText(' Seven')
    assert.equal(await window.wordhoard?.flush(), true)
    const next = (await api('entries')).entries.find(e => e.date === tomorrow)
    assert.equal(next?.text, '')
    assert.equal(next?.projectWords, 1)
  } finally {
    globalThis.Date = realDate
    page.dispatchEvent(new Event('focus'))
    await settle()
  }
})

test('reloaded documents with matching IDs never receive an old session’s words', async t => {
  const ed = await setup(t)
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const memory: Record<string, string> = {}
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: Object.assign(memory, {
    setItem(key: string, value: string) { memory[key] = value },
    getItem(key: string) { return memory[key] ?? null },
  })})
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const emit = start()
  await loadAll()
  emit('final', 'Recover me')
  emit('stopped')
  await settle()
  assert.equal(ed.value, original)
  assert.equal((await api('projects')).projects[0]?.chapters[0]?.text, original)
  assert.equal((await api('entries')).entries[0]?.text, journal)
  assert.equal(drafts()[0]?.entry?.text, 'Recover me')
  assert.match(control('#toast').textContent, /Unsaved drafts/)
})

test('an interrupted session saves only the unfinalized suffix after a partial final', async t => {
  await setup(t)
  const emit = start()
  emit('preview', 'Six Seven')
  const session = messages.find(m => m.action === 'start')?.session
  page.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind: 'final', text: 'Six', preview: ' Seven', session}}))
  emit('stopping')
  emit('error', 'Microphone disconnected')
  emit('stopped')
  await settle()
  await checkSaved(original + ' Six Seven', 2)
})

test('active composition guards browser reload and holds quit and navigation until saved', async t => {
  const ed = await setup(t)
  ed.focus()
  ed.setSelectionRange(ed.value.length)
  await window.wordhoard?.flush()
  const unload = () => page.dispatchEvent(new Event('beforeunload', {cancelable:true}))
  assert.ok(unload())
  ed.dispatchEvent(new Event('compositionstart'))
  const line = ed.children[0]
  assert.ok(line)
  line.textContent = original + ' 夜'
  ed.dispatchEvent(new InputEvent('input', {inputType:'insertCompositionText', data:' 夜', isComposing:true}))
  const allowed = unload()
  let finished = false
  const saved = window.wordhoard?.flush().then(ok => { finished = true; return ok })
  click('today')
  await settle()
  assert.equal(finished, false)
  assert.equal(ed.disposed, false)
  ed.dispatchEvent(Object.assign(new Event('compositionend'), {data:' 夜'}))
  assert.equal(await saved, true)
  await settle()
  assert.ok(ed.disposed)
  await checkSaved(original + ' 夜')
  assert.ok(unload())
  assert.equal(allowed, false)
})
