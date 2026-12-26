// The real page over both real stores, through a flight west. The Swift store
// needs desktop/build.sh --test and is skipped without a current build.
import assert from 'node:assert/strict'
import {execFileSync, spawn, spawnSync} from 'node:child_process'
import {mkdtempSync, rmSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {argv, env, execPath, exit} from 'node:process'
import {createInterface} from 'node:readline'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import './dom.mjs'

// Always exactly one calendar day apart.
const east = 'Etc/GMT-12', west = 'Etc/GMT+12'
const helper = `import json, sys
from pathlib import Path
sys.path[:0] = ['.', 'tests']
import server
from test_native_store import Reference, StoreTestCase
name, home = sys.argv[1:]
case = StoreTestCase()
send = Reference(server.Journal(Path(home))).request if name == 'python' else case.launch(Path(home))
try:
    for line in sys.stdin:
        print(json.dumps(send(*json.loads(line))), flush=True)
finally:
    case.doCleanups()`
const built = `import sys
sys.path[:0] = ['.', 'tests']
from test_native_store import BINARY, current_build
sys.exit(not current_build(BINARY, 'Sources'))`
const bookId = '64f81d73-dff9-4442-8ab3-60913d25cb5d', chapterId = 'a35466c2-8db4-48ef-bcdb-c825017b8648'

// One launch of the app in one zone: check what is saved, write on the page, then in the book.
async function launch(name: string, home: string, words: number, expected: string) {
  const {tick, editor, click} = await import('./app-dom.ts')
  const child = spawn(env.PYTHON || 'python3', ['-B', '-c', helper, name, home], {env, stdio:['pipe','pipe','inherit']})
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let turn = Promise.resolve()
  const send = (method: string, path: string, body?: unknown): Promise<{status: number, body: any}> => {
    const reply = turn.then(async () => {
      child.stdin.write(JSON.stringify([method, path, body ?? null]) + '\n')
      const line = await lines.next()
      assert.ok(!line.done)
      return JSON.parse(line.value)
    })
    turn = reply.then(() => {}, () => {})
    return reply
  }
  if (!(await send('GET', '/api/projects')).body.projects.length) {
    const book = {id:bookId, title:'The Crossing', kind:'book', archived:false, revision:0, frozen:0, written:0,
      chapters:[{id:chapterId, title:'One', text:'', frozen:0, written:0, origins:[], tokens:''}]}
    assert.equal((await send('PUT', '/api/projects/' + bookId, book)).status, 200)
  }
  const index = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')
  document.body.innerHTML = index.split('<body>')[1]?.split('</body>')[0] ?? ''
  const stub = (obj: object, key: string, value: unknown) => Object.defineProperty(obj, key, {value, configurable:true})
  const timer = setTimeout
  stub(document, 'fonts', {ready:Promise.resolve()})
  stub(globalThis, 'setInterval', () => 0)
  stub(globalThis, 'requestAnimationFrame', () => 0)
  stub(globalThis, 'setTimeout', (fn: () => void, ms: number) => ms ? 0 : timer(fn, 0))
  for (const key of ['Event','CustomEvent','location','localStorage','matchMedia','getComputedStyle','scrollY','innerHeight','HTMLFormElement','FormData'] as const)
    stub(globalThis, key, window[key])
  stub(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    const reply = await send(init.method ?? 'GET', url, typeof init.body === 'string' ? JSON.parse(init.body) : null)
    return Response.json(reply.body, {status:reply.status})
  })
  await import('../src/app.ts')
  const {flush, entries} = await import('../src/store.ts')
  const settle = () => new Promise(resolve => timer(resolve, 300))
  await settle()
  assert.equal(editor().dataset.date, expected)
  const type = async (times: number) => {
    editor().focus()
    editor().setSelectionRange(editor().value.length)
    editor().insertText(' rain'.repeat(times))
    assert.ok(await flush())
    await tick()
  }
  await type(words)
  await click('[data-go=library]')
  await click(`[data-action=open][data-id="${bookId}"]`)
  await settle()
  await type(words + 1)
  await settle()
  assert.ok(entries.has(expected))
  const pages = (await send('GET', '/api/entries')).body.entries, [book] = (await send('GET', '/api/projects')).body.projects
  child.stdin.end()
  return {book:book.written, text:book.chapters[0].text.trim().split(/\s+/).length,
    pages:pages.map((e: any) => ({date:e.date, page:e.pageWords, book:e.projectWords, closed:'survivors' in e})).sort((a: any, b: any) => a.date < b.date ? -1 : 1)}
}

if (argv[2] === 'launch') {
  const result = await launch(argv[3]!, argv[4]!, Number(argv[5]), argv[6]!)
  console.log('RESULT ' + JSON.stringify(result))
  exit(0)
}

for (const name of ['python', 'swift']) test(`${name}: a flight west keeps both days and the book`, t => {
  if (name === 'swift' && spawnSync(env.PYTHON || 'python3', ['-B', '-c', built], {env, encoding:'utf8'}).status)
    return t.skip('Run desktop/build.sh --test first')
  const folder = mkdtempSync(join(tmpdir(), 'flight-'))
  t.after(() => rmSync(folder, {recursive:true, force:true}))
  const date = (TZ: string) => execFileSync('date', ['+%F'], {env:{...env, TZ}, encoding:'utf8'}).trim()
  const ninth = date(west), tenth = date(east)
  const open = (TZ: string, words: number, expected: string) => {
    const {stdout, stderr, status} = spawnSync(execPath, [fileURLToPath(import.meta.url), 'launch', name, join(folder, 'journal'),
      String(words), expected], {env:{...env, TZ}, encoding:'utf8'})
    const line = /^RESULT (.*)$/m.exec(stdout)?.[1]
    assert.ok(status === 0 && line, stdout + stderr)
    return JSON.parse(line)
  }
  assert.deepEqual(open(west, 1, ninth), {book:2, text:2, pages:[{date:ninth, page:1, book:2, closed:false}]})
  const before = {date:ninth, page:1, book:2, closed:true}
  assert.deepEqual(open(east, 3, tenth), {book:6, text:6, pages:[before, {date:tenth, page:3, book:4, closed:false}]})
  // Landed. The app reopens on the earlier date and stays on the page.
  assert.deepEqual(open(west, 2, tenth), {book:9, text:9, pages:[before, {date:tenth, page:5, book:7, closed:false}]})
  assert.deepEqual(open(east, 1, tenth), {book:11, text:11, pages:[before, {date:tenth, page:6, book:9, closed:false}]})
})
