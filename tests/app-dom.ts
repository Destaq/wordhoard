// Open app.ts in Happy DOM with an in-memory store and a movable clock.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import type {TestContext} from 'node:test'
import type {Editor} from '../src/editor.ts'
import type {Entry, Project, ProjectUpdate} from '../src/types.ts'

export function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector)
  assert.ok(node, selector)
  return node
}
export const editor = () => get<Editor>('#editor')
export async function tick(times = 3) {
  for (let i = 0; i < times; i++) await new Promise(resolve => setTimeout(resolve, 0))
}
export async function click(selector: string) {
  get(selector).click()
  await tick()
}

export async function openApp(t: TestContext, entries: Entry[], projects: Project[], frame: (run: () => void) => number = () => 0) {
  const index = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')
  document.body.innerHTML = index.split('<body>')[1]?.split('</body>')[0] ?? ''
  function stub(obj: object, name: string, value: unknown) {
    const original = Object.getOwnPropertyDescriptor(obj, name)
    Object.defineProperty(obj, name, {value, configurable:true})
    t.after(() => {
      if (original) Object.defineProperty(obj, name, original)
      else Reflect.deleteProperty(obj, name)
    })
  }
  const days = new Map(entries.map(e => [e.date, e])), books = new Map(projects.map(p => [p.id, p]))
  const closed: string[] = [], kept: string[] = []
  stub(document, 'fonts', {ready:Promise.resolve()})
  stub(globalThis, 'setInterval', () => 0)
  stub(globalThis, 'requestAnimationFrame', frame)
  const timer = setTimeout
  stub(globalThis, 'setTimeout', (fn: () => void, ms: number) => ms ? 0 : timer(fn, 0))
  for (const name of ['Event','CustomEvent','location','localStorage','matchMedia','getComputedStyle','scrollY','innerHeight','HTMLFormElement','FormData'] as const)
    stub(globalThis, name, window[name])
  stub(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const close = /entries\/([\d-]+)\/close$/.exec(url)?.[1]
    if (close) {
      closed.push(close)
      return Response.json({survivors:{}})
    }
    if (url.endsWith('/badges')) return Response.json(JSON.parse(String(init.body)))
    if (init.method === 'PUT' && url.includes('/projects/')) {
      const {saveId, editedChapters, editedChapter, joinedChapter, projectSize, activity, keepPrevious, ...book}:
        ProjectUpdate & {saveId?: string} = JSON.parse(String(init.body))
      if (keepPrevious) kept.push(book.id)
      book.revision++
      books.set(book.id, book)
      if (activity) {
        activity.revision++
        days.set(activity.date, activity)
      }
      return Response.json({...book, activity})
    }
    if (init.method === 'PUT') {
      const {saveId, keepPrevious, ...entry}: Entry & {saveId?: string, keepPrevious?: boolean} = JSON.parse(String(init.body))
      if (keepPrevious) kept.push(entry.date)
      entry.revision++
      days.set(entry.date, entry)
      return Response.json(entry)
    }
    return Response.json({entries:[...days.values()], projects:[...books.values()], dayDrafts:[], chapters:[], goal:750, earned:{}})
  })
  await import('../src/app.ts')
  await tick(6)
  return {days, books, closed, kept}
}
