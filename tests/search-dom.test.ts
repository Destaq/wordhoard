import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { blankEntry } from '../src/journal.ts'
import type { SearchState } from '../src/library-search.ts'
import { buildIndex, searchIndex, type SearchDocument } from '../src/search.ts'
import type { Project } from '../src/types.ts'

test('library groups use safe, highlighted buttons and retain both filters on return', async () => {
  document.body.innerHTML = '<dialog id="modal"></dialog>'
  const {mountSearch} = await import('../src/library-search.ts')
  const root = document.createElement('div'), browse = document.createElement('div')
  document.body.append(root, browse)
  const day = {...blankEntry('2024-10-29'), title:'<img src=x>', text:'A **letter**. <!-- letter -->'}
  const book: Project = {
    id:'book', title:'Stories', revision:1, updatedAt:new Date(2025, 7, 1).getTime(), archived:true, kind:'story',
    chapters:[{id:'a', title:'Eight', text:'Letter to a friend.'}],
  }
  let search: SearchState | undefined
  const mount = () => mountSearch(root, browse, {
    entries:new Map([[day.date, day]]), projects:new Map([[book.id, book]]),
    chapterName:(_, c) => c.title, search, onSearch:value => { search = value },
  })
  function field(id: string) {
    const node = root.querySelector<HTMLInputElement|HTMLSelectElement>('#' + id)
    assert.ok(node)
    return node
  }
  const dispose = mount()
  const input = field('find')
  input.value = 'letter'
  input.dispatchEvent(new InputEvent('input'))
  assert.ok(browse.hidden)
  assert.equal(root.querySelectorAll('.passages').length, 2)
  assert.equal(root.querySelectorAll('.passage mark').length, 3)
  assert.ok(!root.querySelector('img'))
  assert.equal(root.querySelector<HTMLButtonElement>('.passage[data-action=date]')?.dataset.pos, '4')
  assert.equal(root.querySelector<HTMLButtonElement>('.passage[data-action=open]')?.dataset.end, '6')
  const scope = field('search-scope'), year = field('search-year')
  scope.value = 'journal'
  year.value = '2024'
  year.dispatchEvent(new window.Event('change'))
  assert.equal(root.querySelectorAll('.passages').length, 1)
  assert.deepEqual(search, {query:'letter', scope:'journal', year:'2024', limit:30})
  dispose()
  const stop = mount()
  assert.equal(field('find').value, 'letter')
  assert.equal(field('search-scope').value, 'journal')
  assert.equal(field('search-year').value, '2024')
  root.querySelector<HTMLButtonElement>('#search-summary button')?.click()
  assert.equal(browse.hidden, false)
  assert.ok(!root.querySelector('.passages'))
  assert.ok(document.activeElement === field('find'))
  stop()
})

test('Back restores pagination and scroll after worker results arrive unless the writer starts a new search', async t => {
  document.body.innerHTML = '<dialog id="modal"></dialog>'
  const {mountSearch} = await import('../src/library-search.ts')
  const root = document.createElement('div'), browse = document.createElement('div')
  document.body.append(root, browse)
  const book: Project = {
    id:'book', title:'Novel', revision:2, updatedAt:new Date(2026, 5, 1).getTime(), archived:false, kind:'book',
    chapters:Array.from({length:45}, (_, i) => ({id:String(i), title:'Part ' + i, text:'The sea.'})),
  }
  let search: SearchState = {query:'sea', scope:'manuscripts', year:'2026', limit:30}
  const mount = (scroll?: number) => mountSearch(root, browse, {
    entries:new Map(), projects:new Map([[book.id, book]]), chapterName:(_, c) => c.title,
    search, scroll, onSearch:value => { search = value },
  })
  const dispose = mount()
  root.querySelector<HTMLButtonElement>('.more-results')?.click()
  assert.equal(search.limit, 60)
  assert.equal(root.querySelectorAll('.passages').length, 45)
  dispose()

  const scrolls: number[] = []
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker'), scrollTo = window.scrollTo
  t.after(() => {
    window.scrollTo = scrollTo
    if (original) Object.defineProperty(globalThis, 'Worker', original)
    else Reflect.deleteProperty(globalThis, 'Worker')
  })
  window.scrollTo = (_, y?:number) => { if (y) scrolls.push(y) }
  let ready = () => {}
  class FakeWorker {
    onmessage?: (event: {data: unknown}) => void
    index = buildIndex([])
    postMessage(data: SearchDocument[] | {id:number, query:string, limit:number}) {
      if (Array.isArray(data)) {
        this.index = buildIndex(data)
        ready = () => this.onmessage?.({data:null})
      } else this.onmessage?.({data:{id:data.id, page:searchIndex(this.index, data.query, data.limit)}})
    }
    terminate() {}
  }
  Object.defineProperty(globalThis, 'Worker', {value:FakeWorker, configurable:true})
  const stop = mount(1200)
  assert.deepEqual(scrolls, [])
  ready()
  assert.equal(root.querySelectorAll('.passages').length, 45)
  assert.deepEqual(scrolls, [1200])
  stop()
  const close = mount(1200)
  const input = root.querySelector<HTMLInputElement>('#find')
  assert.ok(input)
  input.value = 'new query'
  input.dispatchEvent(new InputEvent('input'))
  ready()
  assert.equal(search.limit, 30)
  assert.ok(!root.querySelector('.passages'))
  assert.deepEqual(scrolls, [1200])
  close()
})

test('a chapter with the name of its book is named once', async () => {
  document.body.innerHTML = '<dialog id="modal"></dialog>'
  const {mountSearch} = await import('../src/library-search.ts')
  const root = document.createElement('div'), browse = document.createElement('div')
  const book: Project = {id:'book', title:'Low water', revision:1, updatedAt:1, archived:false, kind:'story',
    chapters:[{id:'a', title:'Low water', text:'Fog.'}, {id:'b', title:'Two', text:'More fog.'}]}
  mountSearch(root, browse, {entries:new Map(), projects:new Map([[book.id, book]]), chapterName:(_, c) => c.title,
    search:{query:'fog', scope:'', year:'', limit:30}, onSearch() {}})()
  const names = [...root.querySelectorAll('.passages h2 span')].map(name => name.textContent)
  assert.deepEqual(names.sort(), ['Low water', 'Low water · Two'])
})
