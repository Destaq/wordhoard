import assert from 'node:assert/strict'
import test from 'node:test'
import { blankEntry, shift } from '../src/journal.ts'
import { editorDOM } from './editor-dom.ts'

// Minimal page and WKScriptMessageHandlerWithReply stand-ins. Never request
// permission, use a microphone, load a journal or write to a real store.
const messages: Record<string, unknown>[] = []
const settings = {lock: false, delay: 5, reminder: false, minutes: 1140, nudge: false, denied: false, dictation: true}
const host = {
  async postMessage(message: Record<string, unknown>) {
    messages.push(message)
    if (message.action === 'reminders') return {...settings, ...message, denied: true}
    if (message.action === 'lock') return {...settings, ...message}
    return message.action === 'settings' ? settings : true
  },
}
const page = Object.assign(new EventTarget(), {webkit: {messageHandlers: {wordhoard: host}}})
const {doc, Control} = editorDOM()
const tools = new Control()
Object.assign(doc, {querySelector: (selector: string) => selector === '#tools' ? tools : new Control()})
Object.assign(globalThis, {window: page})
const {nativeProgress, setupNative, showNativeSettings} = await import('../src/native.ts')
const {entries, projects} = await import('../src/store.ts')
const {quoteStyle, useQuotes} = await import('../src/quotes.ts')

test('progress deduplicates counts, preserves completed goals, and never sends prose', () => {
  const day = '2026-03-29'
  const entry = {...blankEntry(day), text: 'Private text', goal: 10, projectWords: 2, peakWords: 12}
  entries.set(day, entry)
  for (let i = 1; i <= 4; i++) {
    const date = shift(day, -i)
    entries.set(date, {...blankEntry(date), completedAt: 1})
  }
  nativeProgress(day)
  nativeProgress(day)
  assert.deepEqual(messages.splice(0), [{action: 'progress', day, words: 4, goal: 10, streak: 3, met: true, wrote: true}])
  entry.goal = 20
  nativeProgress(day)
  assert.equal(messages.pop()?.met, false)
  nativeProgress(shift(day, 1))
  assert.deepEqual(messages.pop(), {action: 'progress', day: '2026-03-30', words: 0,
    goal: 750, streak: 0, met: false, wrote: false})
})

test('a streak nudge follows today’s journal or manuscript credit, even at zero net progress', t => {
  const day = '2026-05-11', entry = blankEntry(day)
  const credit = {date: shift(day, -1), words: 20}
  entries.set(day, entry)
  projects.set('book', {id: 'book', title: 'Private', kind: 'book', archived: false, revision: 1, updatedAt: 1,
    chapters: [{id: 'one', title: '', text: 'Long chapter '.repeat(500)}], credit})
  t.after(() => { entries.delete(day); projects.delete('book') })
  entry.startedAt = 1
  nativeProgress(day)
  assert.equal(messages.pop()?.wrote, false)
  Object.assign(credit, {date: day, words: 0, pasted: 100})
  nativeProgress(day)
  assert.equal(messages.length, 0)
  credit.words = 1
  nativeProgress(day)
  assert.deepEqual(messages.pop(), {action: 'progress', day, words: 0, goal: 750, streak: 0, met: false, wrote: true})
  credit.words = 0
  entry.projectWords = 1
  nativeProgress(day)
  assert.equal(messages.pop()?.wrote, true)
  entry.projectWords = 0
  entry.text = 'Journal words'
  nativeProgress(day)
  assert.equal(messages.pop()?.wrote, true)
  entry.peakWords = 2
  entry.text = ''
  nativeProgress(day)
  assert.equal(messages.pop()?.wrote, true)
})

test('browser and older macOS expose no custom dictation control', async () => {
  for (const native of [false, true]) {
    settings.dictation = false
    Object.assign(page, {webkit: native ? {messageHandlers: {wordhoard: host}} : undefined})
    const module = await import('../src/native.ts?native=' + native)
    useQuotes(undefined)
    module.setupNative(() => {}, () => undefined, () => {})
    // Not even before the app has answered.
    assert.equal(quoteStyle(), native ? 'keyboard' : 'curly')
    module.nativeProgress()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(tools.children.length, 0)
    assert.deepEqual(messages.splice(0).map(m => m.action), native ? ['settings', 'progress'] : [])
    // A keyboard that has its own setting for quotes says nothing about them.
    assert.equal(quoteStyle(), native ? 'keyboard' : 'curly')
  }
  settings.dictation = true
})

test('native events open today and Settings, and dictation requires a writing target', async () => {
  const opened: string[] = []
  setupNative(() => opened.push('today'), () => undefined, () => opened.push('settings'),
    kind => opened.push(kind))
  await new Promise(resolve => setTimeout(resolve, 0))
  const button = tools.children.find(control => control.id === 'dictate')
  assert.ok(button?.onclick)
  button.onclick()
  assert.deepEqual(messages.splice(0), [{action: 'settings'}])
  page.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind: 'today'}}))
  page.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind: 'settings'}}))
  page.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind: 'search-all'}}))
  assert.deepEqual(opened, ['today', 'settings', 'search-all'])
})

test('quotes follow the Mac’s own setting, also when it changes', async () => {
  for (const [quotes, style] of [[{on: true, marks: {}}, 'curly'], [{on: false, marks: {}}, 'straight'], [undefined, 'keyboard']] as const) {
    Object.assign(settings, {quotes})
    page.dispatchEvent(new CustomEvent('wordhoard-native', {detail: {kind: 'quotes'}}))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(quoteStyle(), style)
    messages.length = 0
  }
})

test('settings use native defaults, send only the changed group and show permission guidance', async t => {
  function input() {
    return {value: '', checked: false, hidden: true, validity: {valid: true}, valueAsNumber: 1140 * 60000}
  }
  const reminder = input(), time = input(), lock = input(), delay = input(), permission = input()
  const fields: Record<string, ReturnType<typeof input>> = {
    '#reminder': reminder, '#reminder-time': time, '#lock': lock, '#lock-delay': delay, '#permission': permission,
  }
  const section: {
    isConnected: boolean
    querySelector(id: string): ReturnType<typeof input>
    onchange?(event: {target: ReturnType<typeof input>}): Promise<void>
  } = {isConnected: true, querySelector: id => fields[id] ?? input()}
  const main = document.createElement('main')
  Object.assign(main, {querySelector: () => ({after() {}, insertAdjacentHTML() {}})})
  const create = doc.createElement
  Object.assign(doc, {createElement: () => section})
  t.after(() => { doc.createElement = create })
  showNativeSettings(main)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(time.value, '19:00')
  assert.equal(delay.value, '5')
  assert.equal(reminder.checked, false)
  assert.equal(lock.checked, false)
  assert.equal(permission.hidden, true)
  assert.ok(section.onchange)
  reminder.checked = true
  await section.onchange({target: reminder})
  assert.deepEqual(messages.pop(), {action: 'reminders', reminder: true, minutes: 1140, nudge: false})
  assert.equal(permission.hidden, false)
  lock.checked = true
  delay.value = '15'
  await section.onchange({target: delay})
  assert.deepEqual(messages.pop(), {action: 'lock', lock: true, delay: 15})
})
