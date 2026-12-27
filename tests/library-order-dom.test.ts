import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { blankEntry, iso } from '../src/journal.ts'
import type { Project, ProjectUpdate } from '../src/types.ts'

test('the Library lists manuscripts in the order the writer chose', async t => {
  const book = (title: string, updatedAt: number, archived = false): Project => ({id:crypto.randomUUID(), kind:'story', title, archived, revision:1, updatedAt,
    chapters:[{id:crypto.randomUUID(), title:'', text:'One.'}]})
  const at = (day: number) => Date.UTC(2026, 2, day, 12)
  const books = [book('Tern', at(9)), book('Älg', at(8)), book('Quail', at(7)), book('Boar', at(6)), book('Wren', at(5), true), book('Asp', at(4), true)]
  const entry = {...blankEntry(iso()), revision:1, text:'Two words'}
  document.body.innerHTML = `<header id="mast"><button data-action="switch"></button><nav><button data-go="library"></button></nav></header><main id="main" tabindex="-1"></main><div id="toast"></div><dialog id="modal"></dialog>
    <div id="dock"><div class="dock-inner"><button id="save" data-action="save"></button><button id="wordcount"></button><div id="tools"></div></div></div>`
  function stub(obj: object, key: string, value: unknown) {
    const original = Object.getOwnPropertyDescriptor(obj, key)
    Object.defineProperty(obj, key, {value, configurable:true})
    t.after(() => { if (original) Object.defineProperty(obj, key, original); else Reflect.deleteProperty(obj, key) })
  }
  const saved: ProjectUpdate[] = []
  stub(document, 'fonts', {ready:Promise.resolve()})
  stub(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (options.method !== 'PUT') return Response.json({entries:[entry], projects:books})
    const doc: ProjectUpdate = JSON.parse(String(options.body))
    saved.push(structuredClone(doc))
    Reflect.deleteProperty(doc, 'saveId')
    const {editedChapters, projectSize, activity, ...body} = doc
    return Response.json({...body, revision:body.revision + 1, updatedAt:at(20)})
  })
  stub(globalThis, 'setInterval', () => 0)
  stub(globalThis, 'requestAnimationFrame', () => 0)
  stub(navigator, 'languages', ['en-US'])
  for (const name of ['Event','matchMedia','getComputedStyle','localStorage','location','scrollY','innerHeight','HTMLFormElement','FormData'] as const) stub(globalThis, name, window[name])
  window.localStorage.setItem('ink:library-order', '"oldest"')
  await import('../src/app.ts')
  const timeout = setTimeout
  async function until<T>(find: () => T | undefined | null | false) {
    for (let i = 0; i < 400; i++) {
      const found = find()
      if (found) return found
      await new Promise(resolve => timeout(resolve, 5))
    }
    assert.fail(document.querySelector('#modal')?.textContent ?? 'No answer')
  }
  function get<T extends HTMLElement = HTMLElement>(selector: string) {
    const node = document.querySelector<T>(selector)
    assert.ok(node, selector)
    return node
  }
  const titles = () => [...document.querySelectorAll('.book-row strong')].map(el => el.textContent)
  const order = () => get<HTMLSelectElement>('#library-order')
  const closed = () => until(() => !get<HTMLDialogElement>('#modal').open)
  const shelf = async (name: string) => {
    const before = get('#results')
    get(`[data-shelf=${name}]`).click()
    await until(() => !before.isConnected && document.querySelector(`[data-shelf=${name}][aria-pressed=true]`))
  }
  async function choose(value: string) {
    order().focus()
    order().value = value
    order().dispatchEvent(new window.Event('change', {bubbles:true}))
  }
  await until(() => document.querySelector('#editor'))
  get('[data-go=library]').click()
  await until(() => document.querySelector('.book-row'))

  await t.test('the choice from last time comes back, and a new one is remembered on this device only', async () => {
    assert.equal(order().value, 'oldest')
    assert.deepEqual(titles(), ['Boar', 'Quail', 'Älg', 'Tern'])
    assert.equal(order().getAttribute('aria-label'), 'Sort by')
    assert.deepEqual([...order().options].map(option => option.text), ['Newest edits', 'Oldest edits', 'Title A to Z'])
    const control = order()
    await choose('recent')
    assert.deepEqual(titles(), ['Tern', 'Älg', 'Quail', 'Boar'])
    await choose('title')
    assert.deepEqual(titles(), ['Älg', 'Boar', 'Quail', 'Tern'])
    assert.ok(order() === control && document.activeElement === control, 'the menu keeps the focus')
    assert.equal(window.localStorage.getItem('ink:library-order'), '"title"')
    assert.deepEqual(saved, [])
  })
  await t.test('it covers archived manuscripts, and the Journal has none', async () => {
    await shelf('archived')
    assert.deepEqual(titles(), ['Asp', 'Wren'])
    assert.equal(order().value, 'title')
    await shelf('journal')
    assert.equal(order().hidden, true)
    await shelf('projects')
    assert.equal(order().hidden, false)
  })
  await t.test('a renamed manuscript stays under the pointer until the next visit', async () => {
    get('[aria-label="Options for Quail"]').click()
    get('[data-action=rename]').click()
    get<HTMLInputElement>('#title').value = 'Aardvark'
    get('#naming').dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    await until(() => saved.length)
    await closed()
    assert.equal(saved.at(-1)?.title, 'Aardvark')
    assert.deepEqual(titles(), ['Älg', 'Boar', 'Aardvark', 'Tern'])
    assert.match(get('.book-row:nth-child(3)').textContent, /20 Mar/, 'with the date it has now')
    // Search goes by the new title at once.
    const search = async (query: string) => {
      get<HTMLInputElement>('#find').value = query
      get('#find').dispatchEvent(new window.Event('input', {bubbles:true}))
      await until(() => !get('#search-summary').textContent.includes('Searching'))
      return [...document.querySelectorAll('#search-results h2 span')].map(el => el.textContent)
    }
    assert.deepEqual(await search('aardvark'), ['Aardvark · Scene 1'])
    assert.deepEqual(await search('quail'), [])
    await search('')
    await shelf('projects')
    assert.deepEqual(titles(), ['Aardvark', 'Älg', 'Boar', 'Tern'])
  })
  await t.test('an archived manuscript is found in the other list', async () => {
    get('[aria-label="Options for Tern"]').click()
    get('[data-action=archive]').click()
    await until(() => document.querySelector('[data-shelf=archived][aria-pressed=true]'))
    await closed()
    assert.deepEqual(titles(), ['Asp', 'Tern', 'Wren'])
    await until(() => document.activeElement === get('.book-row:nth-child(2) .row'))
    await shelf('projects')
    assert.deepEqual(titles(), ['Aardvark', 'Älg', 'Boar'])
  })
})
