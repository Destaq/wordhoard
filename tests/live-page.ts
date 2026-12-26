// The real page in a window of its own, on a clock the test moves. Several can
// be open in one program, and one can be killed like any other app. Needs
// node --experimental-vm-modules, so tests start it with live-run.ts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as vm from 'node:vm'
import * as decode from 'entities/decode'
import * as marked from 'marked'
import type { Editor } from '../src/editor.ts'
import type { DeviceKind } from '../src/records.ts'

// Its types would bring Node's globals into the page's code.
type Window = globalThis.Window & typeof globalThis
const { Window: Page } = await import('happy-dom' as string) as { Window: new (size: { width: number, height: number }) => Window }
const root = new URL('../', import.meta.url), sources = new Map<string, string>()
const index = readFileSync(new URL('public/index.html', root), 'utf8').split('<body>')[1]?.split('</body>')[0] ?? ''
const shared: Record<string, object> = { marked, 'entities/decode': decode }
/** A line of the app that a test takes out, to see whether anyone notices. */
export interface Patch { file: string, find: string, replace: string }
function source(url: string, patch?: Patch) {
  const mine = patch && url.endsWith('/src/' + patch.file) ? patch : undefined
  const known = mine ? undefined : sources.get(url)
  if (known !== undefined) return known
  let code = readFileSync(fileURLToPath(url), 'utf8')
  if (mine) {
    assert.equal(code.split(mine.find).length, 2, mine.find)
    code = code.replace(mine.find, () => mine.replace)
  }
  if (url.endsWith('.ts')) code = stripTypeScriptTypes(code)
  if (!mine) sources.set(url, code)
  return code
}

// Lets everything that is ready run, without the wait of a timer.
declare const setImmediate: (run: () => void) => void
export const turn = () => new Promise<void>(resolve => setImmediate(resolve))

export interface Request { method: string, path: string, body: unknown }
export interface Answer { status: number, body: unknown }
export interface Setup {
  kind: DeviceKind
  // Off for an app that knows nothing of other devices.
  sync?: boolean
  // Milliseconds, and never the computer's own time.
  now(): number
  ask(request: Request): Promise<Answer>
  storage?: Map<string, string>
  drafts?: Map<string, string>
  uuid?(): string
  patch?: Patch
  // Answers what the page asks the app about sync.
  app?(message: Record<string, unknown>): Promise<unknown>
  // The page has said that it can hear the app.
  opened?(): void
  // Holds back a file that the page asks for only when it needs it.
  load?(name: string): Promise<void> | undefined
  // Runs whenever the page may have changed something by itself.
  look?(): void
}
interface Timer { id: number, at: number, run: () => void, every?: number }

export class LivePage {
  readonly window: Window
  readonly setup: Setup
  // Problems the page reported by itself.
  readonly messages: string[] = []
  private timers = new Map<number, Timer>()
  private serial = 0
  private asked = new Set<Promise<unknown>>()
  private context: vm.Context
  private modules = new Map<string, vm.Module>()
  // When someone last did something to it.
  lastInput = 0
  dead = false

  constructor(setup: Setup) {
    this.setup = setup
    const page = this.window = new Page({ width: 1280, height: 800 })
    const node = page.Node.prototype
    if (!Reflect.get(node, 'nodeName', page.document.body)) {
      const names: Record<number, string> = { 3: '#text', 8: '#comment', 9: '#document', 11: '#document-fragment' }
      Object.defineProperty(node, 'nodeName', { get(this: { tagName?: string, nodeType: number }) { return this.tagName ?? names[this.nodeType] ?? '' } })
    }
    page.document.body.innerHTML = index
    const set = (name: string, value: unknown) => Object.defineProperty(page, name, { value, configurable: true, writable: true })
    const { kind, drafts = new Map<string, string>() } = setup, ios = kind === 'iphone' || kind === 'ipad'
    set('wordhoardHost', { platform: ios ? 'ios' : 'mac', idiom: kind === 'iphone' ? 'phone' : kind === 'ipad' ? 'pad' : 'desktop',
      can: { sync: setup.sync ?? true, dictation: false, print: false, sounds: false, settings: ios || !!setup.opened } })
    // What an app keeps outside the page.
    set('webkit', { messageHandlers: { wordhoard: { postMessage: async (message: Record<string, unknown>) => {
      if (this.dead) return new Promise(() => {})
      if (message.action === 'drafts') return [...drafts].map(([key, json]) => ({ key, json, when: 0 }))
      if (message.action === 'draft' && typeof message.key === 'string') {
        if (typeof message.json === 'string') drafts.set(message.key, message.json)
        else drafts.delete(message.key)
        return { saved: true }
      }
      if (message.action === 'sync' && setup.app) return JSON.parse(JSON.stringify(await setup.app(message)))
      if (message.action === 'settings') setup.opened?.()
      return { reminder: false, minutes: 1140, nudge: false, denied: false, lock: false, delay: 5, dictation: false }
    } } } })
    const storage = setup.storage ?? new Map<string, string>()
    set('localStorage', new Proxy({
      getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { if (!this.dead) storage.set(key, value) },
      removeItem: (key: string) => { if (!this.dead) storage.delete(key) },
    }, { ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }))
    set('scrollTo', () => {})
    set('scrollBy', () => {})
    Object.defineProperty(page.document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true })
    const input = () => { this.lastInput = setup.now() }
    for (const type of ['keydown', 'beforeinput', 'input', 'pointerdown', 'pointerup']) page.addEventListener(type, input, true)
    let focused = true
    page.document.hasFocus = () => focused
    page.addEventListener('blur', event => { if (event.target === page) focused = false })
    page.addEventListener('focus', event => { if (event.target === page) focused = true })

    const globals: Record<string, unknown> = {
      window: page, self: page, fetch: this.fetch, console, structuredClone, TextEncoder, TextDecoder, Response, URL, Blob, Headers,
      crypto: { subtle: crypto.subtle, randomUUID: () => setup.uuid?.() ?? crypto.randomUUID(), getRandomValues: <T extends Uint8Array<ArrayBuffer>>(list: T) => crypto.getRandomValues(list) },
      performance: { now: () => setup.now() }, AbortSignal: { timeout: () => undefined }, queueMicrotask, hostNow: () => setup.now(),
      setTimeout: (run: () => void, ms = 0) => this.wait(run, ms), clearTimeout: (id?: number) => { if (id) this.timers.delete(id) },
      setInterval: (run: () => void, ms: number) => this.wait(run, ms, ms), clearInterval: (id?: number) => { if (id) this.timers.delete(id) },
      requestAnimationFrame: (run: (now: number) => void) => this.wait(() => run(setup.now()), 16),
    }
    for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'fetch']) set(name, globals[name])
    for (const name of ['document', 'location', 'navigator', 'localStorage', 'sessionStorage', 'getComputedStyle', 'matchMedia', 'innerHeight', 'innerWidth', 'scrollX', 'scrollY',
      'scrollTo', 'scrollBy', 'devicePixelRatio', 'history', 'NodeFilter', 'Node', 'Element', 'HTMLElement', 'Text', 'Event', 'CustomEvent', 'EventTarget', 'InputEvent',
      'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'ClipboardEvent', 'CompositionEvent', 'DataTransfer', 'DOMParser', 'FormData', 'Range', 'HTMLFormElement',
      'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLDialogElement', 'HTMLAnchorElement', 'HTMLTemplateElement', 'DocumentFragment', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver']) {
      const value: unknown = Reflect.get(page, name)
      if (value !== undefined) globals[name] = typeof value === 'function' && !value.prototype ? value.bind(page) : value
    }
    this.context = vm.createContext(globals)
    vm.runInContext('{ const Real = Date; globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(hostNow()) } static now() { return hostNow() } } }', this.context)
  }

  private fetch = async (url: string, init: { method?: string, body?: unknown } = {}) => {
    if (this.dead) return new Promise(() => {})
    const answer = this.setup.ask({ method: init.method ?? 'GET', path: url, body: typeof init.body === 'string' ? JSON.parse(init.body) as unknown : null })
    const settled = answer.catch(() => {})
    this.asked.add(settled)
    try {
      const { status, body } = await answer
      if (!this.dead) return Response.json(body, { status })
    } catch (error) {
      if (!this.dead) throw error
    } finally { this.asked.delete(settled) }
    return new Promise(() => {})
  }
  private wait(run: () => void, ms: number, every?: number) {
    const id = ++this.serial
    this.timers.set(id, { id, at: this.setup.now() + Math.max(0, ms || 0), run, every })
    return id
  }
  /** Runs what is due, and waits until the page has nothing more to do now. */
  async due() {
    for (let quiet = 0; quiet < 3 && !this.dead;) {
      const [next] = [...this.timers.values()].filter(t => t.at <= this.setup.now()).sort((a, b) => a.at - b.at || a.id - b.id)
      if (next) {
        if (next.every) next.at = this.setup.now() + next.every
        else this.timers.delete(next.id)
        next.run()
        quiet = 0
      } else if (this.asked.size) {
        await Promise.race(this.asked)
        quiet = 0
      } else quiet++
      await turn()
      if (!this.dead) this.setup.look?.()
    }
  }
  /** Goes on until this is done, however long its own timers take. */
  async until<Result>(result: Promise<Result>, wait: (to: number) => void) {
    let over = false
    const end = result.finally(() => { over = true })
    end.catch(() => {})
    for (;;) {
      await this.due()
      if (over) return end
      if (this.dead) throw Error('killed')
      wait(this.next)
    }
  }
  /** The time at which something is planned next. */
  get next() { return Math.min(...[...this.timers.values()].map(t => t.at)) }

  private async load(url: string): Promise<vm.Module> {
    const known = this.modules.get(url)
    if (known) return known
    let module: vm.Module
    const outside = shared[url]
    if (outside) {
      const names = Object.keys(outside)
      module = new vm.SyntheticModule(names, function () { for (const name of names) this.setExport(name, Reflect.get(outside, name)) }, { context: this.context, identifier: url })
    } else module = new vm.SourceTextModule(source(url, this.setup.patch), { context: this.context, identifier: url, initializeImportMeta: meta => { meta.url = url },
      importModuleDynamically: async name => { await this.setup.load?.(name); const found = await this.load(this.address(name, url)); await this.start(found); return found } })
    this.modules.set(url, module)
    return module
  }
  private address(name: string, from: string) {
    if (name === 'dompurify') return new URL('node_modules/dompurify/dist/purify.es.mjs', root).href
    return name.startsWith('.') ? new URL(name, from).href : name
  }
  private async start(module: vm.Module) {
    if (module.status === 'unlinked') await module.link((name, from) => this.load(this.address(name, from.identifier)))
    if (module.status === 'linked') await module.evaluate()
  }
  async open() {
    await this.start(await this.load(new URL('src/app.ts', root).href))
    await this.due()
    assert.ok(this.document.querySelector('main')?.childElementCount && !this.find('#modal [role=alert]'), 'opened: ' + this.document.body.textContent.slice(0, 300))
  }
  /** The page's own copy of one of its files. */
  part<Module>(name: string) {
    const module = this.modules.get(new URL(`src/${name}.ts`, root).href)
    assert.ok(module, name)
    return module.namespace as Module
  }
  kill() {
    this.dead = true
    this.timers.clear()
  }

  // ---- What a person can do
  get document() { return this.window.document }
  get editor() { return this.document.querySelector<Editor>('#editor') ?? undefined }
  find(selector: string) { return this.document.querySelector<HTMLElement>(selector) }
  get dialog() { return this.document.querySelector<HTMLDialogElement>('#modal')?.open ? this.document.querySelector<HTMLDialogElement>('#modal') ?? undefined : undefined }
  get toast() { return this.find('#toast.visible')?.textContent ?? '' }
  async click(target: string | HTMLElement) {
    const el = typeof target === 'string' ? this.find(target) : target
    assert.ok(el, `${String(target)} in ${this.dialog?.textContent.slice(0, 300) ?? this.document.querySelector('main')?.textContent.slice(0, 200)}`)
    this.press(el)
    el.dispatchEvent(new this.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    await this.due()
  }
  private press(el: HTMLElement) {
    for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new this.window.PointerEvent(type, { bubbles: true, pointerType: 'mouse', button: 0 }))
  }
  /** A button that may be anywhere in the app. */
  async act(action: string, data: Record<string, string> = {}) {
    const button = this.document.createElement('button')
    Object.assign(button.dataset, data.go ? data : { action, ...data })
    this.document.body.append(button)
    try { await this.click(button) } finally { button.remove() }
  }
  async submit(form: string, fields: Record<string, string>) {
    for (const [name, value] of Object.entries(fields)) {
      const input = this.document.querySelector<HTMLInputElement>(name)
      assert.ok(input, name)
      input.value = value
    }
    this.find(form)?.dispatchEvent(new this.window.Event('submit', { bubbles: true, cancelable: true }))
    await this.due()
  }
  transfer(action: 'cut' | 'copy' | 'paste', clipboardData = new this.window.DataTransfer()) {
    this.editor?.dispatchEvent(new this.window.ClipboardEvent(action, { clipboardData, bubbles: true, cancelable: true }))
    return clipboardData
  }
  /** Puts the cursor there first, like a click. */
  at(start: number, end = start) {
    if (this.editor) this.press(this.editor)
    this.editor?.focus()
    this.editor?.setSelectionRange(start, end)
  }
  /** What a browser would put into the page for these keys. */
  type(text: string) {
    for (const part of text.split(/(\n)/)) if (part === '\n') this.input('insertParagraph')
    else if (part) this.editor?.insertText(part)
  }
  input(inputType: string, data: string | null = null) {
    const ed = this.editor
    if (!ed) return
    if (this.document.activeElement !== ed) ed.focus()
    ed.dispatchEvent(new this.window.InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true }))
  }
  key(key: string, more: object = {}) {
    (this.document.activeElement ?? this.document.body).dispatchEvent(new this.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
  }
  native(detail: Record<string, string>) { this.window.dispatchEvent(new this.window.CustomEvent('wordhoard-native', { detail })) }
  /** Goes to another app, or comes back. */
  leave() { this.window.dispatchEvent(new this.window.Event('blur')) }
  return() { this.window.dispatchEvent(new this.window.Event('focus')) }
  app<Result>(name: string, ...args: unknown[]) {
    const app = Reflect.get(this.window, 'wordhoard') as unknown as Record<string, (...args: unknown[]) => Result>
    return app[name]?.(...args)
  }
}
