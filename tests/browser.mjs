// A page of the built app for browser tests, with every request answered here.
// It uses WebKit, the engine of the Mac app. Set ENGINE to chromium for the
// other one, and BROWSER to use a browser outside Playwright's own folder.
import {createRequire} from 'node:module'
import {after} from 'node:test'
import {fileURLToPath} from 'node:url'
import {blankEntry, iso, shift} from '../src/journal.ts'

export const engine = process.env.ENGINE ?? 'webkit'
const playwright = createRequire(import.meta.url)('playwright')
const browser = await playwright[engine].launch({executablePath:process.env.BROWSER})
after(() => browser.close())

export const today = iso()
export const day = (back, text, more = {}) => ({...blankEntry(shift(today, -back)), text, revision:1, ...more})
export const project = (title, chapters, kind = 'book', more = {}) => ({id:crypto.randomUUID(), title, kind,
  revision:1, updatedAt:1, archived:false, chapters:chapters.map(([title, text], i) => ({id:kind + i, title, text})), ...more})

// server.fail refuses saves, all or those it returns true or a reply for, and server.delay slows them down. server.api
// holds extra replies by path. Saved documents land in entries and projects.
// The page is ready once it matches settled.
export async function start({entries = [], projects = [], api = {}, init, settled = '#mast:not([hidden])', ...context} = {}) {
  const page = await (await browser.newContext({viewport:{width:1280, height:900}, reducedMotion:'reduce', ...context})).newPage()
  const server = {entries, projects, api, fail:false, delay:0, errors:[]}
  page.setDefaultTimeout(6000)
  page.on('pageerror', error => server.errors.push(error.stack || String(error)))
  const health = {app:'wordhoard', journalId:crypto.randomUUID()}
  await page.route('**/*', async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (!path.startsWith('/api/')) return route.fulfill({path:fileURLToPath(new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url))})
    if (path in server.api) return route.fulfill(typeof server.api[path] === 'function' ? server.api[path](request) : {json:server.api[path]})
    if (request.method() === 'PUT') {
      if (server.delay) await new Promise(done => setTimeout(done, server.delay))
      const refused = typeof server.fail === 'function' ? server.fail(request) : server.fail
      if (refused) return route.fulfill(refused === true ? {status:500, json:{error:'The disk is full.'}} : refused)
      const {saveId, checkGoal, editedChapter, editedChapters, joinedChapter, projectSize, ...saved} = request.postDataJSON()
      const list = path.split('/')[2]
      if (list !== 'entries' && list !== 'projects') return route.fulfill({json:saved})
      const key = list === 'entries' ? 'date' : 'id'
      for (const part of [saved, saved.activity]) if (part) { part.revision++; part.updatedAt = Date.now() }
      server[list] = [...server[list].filter(old => old[key] !== saved[key]), saved]
      return route.fulfill({json:saved})
    }
    const replies = {'/api/health':health, '/api/entries':{entries:server.entries}, '/api/projects':{projects:server.projects}, '/api/day-drafts':{dayDrafts:[]}}
    return route.fulfill({json:replies[path] ?? {}})
  })
  // Keep every text a live region shows, in order. Repeats count.
  await page.addInitScript(() => {
    window.said = []
    const live = '[role=status],[role=alert],[aria-live=polite],[aria-live=assertive],output:not([aria-live])'
    document.addEventListener('DOMContentLoaded', () => new MutationObserver(changes => {
      const regions = new Set(changes.flatMap(({target, addedNodes}) => [(target.closest ? target : target.parentElement)?.closest(live),
        ...[...addedNodes].flatMap(node => node.matches ? [node.matches(live) && node, ...node.querySelectorAll(live)] : [])]))
      for (const region of regions) if (region?.isConnected && region.innerText.trim()) window.said.push(region.innerText.trim().replace(/\s+/g, ' '))
    }).observe(document.body, {subtree:true, childList:true, characterData:true}))
  })
  if (init) await page.addInitScript(init)
  await page.goto('http://127.0.0.1:7590/')
  await page.waitForSelector(settled)
  return {page, server, key:name => page.keyboard.press(name), type:(text, delay = 0) => page.keyboard.type(text, {delay}),
    text:() => page.evaluate(() => document.querySelector('#editor')?.value),
    said:() => page.evaluate(() => window.said.splice(0)),
    // The accessible label of the focused control, or main, editor or nothing.
    focus:() => page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body) return 'nothing'
      return el.id === 'main' || el.id === 'editor' ? el.id : (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.innerText || el.id).trim().replace(/\s+/g, ' ')
    }),
    async tabs(name, target, limit = 60) {
      for (let n = 1; n <= limit; n++) {
        await page.keyboard.press(name)
        if (await page.evaluate(selector => !!document.activeElement?.matches(selector), target)) return n
      }
      return Infinity
    },
    async close() { await page.context().close() },
  }
}
