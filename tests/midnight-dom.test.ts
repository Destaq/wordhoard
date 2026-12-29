import assert from 'node:assert/strict'
import {env} from 'node:process'
import test, {type TestContext} from 'node:test'
import './dom.mjs'
import {dailyCount} from '../src/journal.ts'
import {editor, get, openApp, tick} from './app-dom.ts'

const old = '2026-12-31', next = '2027-01-01'
async function open(t: TestContext) {
  const zone = env.TZ
  t.after(() => { if (zone) env.TZ = zone; else delete env.TZ })
  env.TZ = 'America/New_York'
  t.mock.timers.enable({apis:['Date'], now:new Date('2026-12-31T23:59:55-05:00')})
  const app = await openApp(t, [], [])
  const {flush} = await import('../src/store.ts')
  // The clock check runs every five seconds.
  const check = async () => { window.dispatchEvent(new Event('focus')); await tick(6) }
  const wait = async (ms: number) => { t.mock.timers.tick(ms); await check() }
  const type = async (text: string) => {
    for (const letter of text) { editor().insertText(letter); await wait(250) }
  }
  return {...app, flush, wait, type}
}

test('the page turns at midnight only when the writer rests or starts a paragraph', async t => {
  const {days, flush, wait, type} = await open(t)
  editor().focus()

  await t.test('a sentence begun before midnight stays whole', async () => {
    await type('As the clock struck, the fireworks began over the river.')
    assert.equal(editor().dataset.date, old)
    assert.equal(editor().value, 'As the clock struck, the fireworks began over the river.')
    await wait(10000)
    assert.equal(editor().dataset.date, next)
    assert.equal(editor().value, '')
    assert.match(get('#toast').textContent ?? '', /It’s a new day\./)
    await type('Morning.')
    assert.ok(await flush())
    assert.equal(days.get(old)?.text, 'As the clock struck, the fireworks began over the river.')
    assert.equal(dailyCount(days.get(old)), 10)
    assert.equal(days.get(next)?.text, 'Morning.')
    assert.equal(dailyCount(days.get(next)), 1)
  })

  await t.test('a new paragraph starts on the new page', async () => {
    t.mock.timers.setTime(Date.parse('2027-01-01T23:59:59-05:00'))
    editor().setSelectionRange(editor().value.length)
    await type(' One more line.')
    assert.equal(editor().dataset.date, next)
    editor().insertText('\n')
    editor().insertText('T')
    assert.equal(editor().dataset.date, '2027-01-02')
    assert.equal(editor().value, 'T')
    assert.ok(await flush())
    assert.equal(days.get(next)?.text.trimEnd(), 'Morning. One more line.')
  })

  await t.test('nobody stays on the old page for more than five minutes', async () => {
    t.mock.timers.setTime(Date.parse('2027-01-02T23:59:58-05:00'))
    for (let i = 0; i < 61; i++) { editor().insertText(' on'); await wait(5000) }
    assert.equal(editor().dataset.date, '2027-01-03')
  })

  await t.test('a day another device has closed takes no more words', async () => {
    t.mock.timers.setTime(Date.parse('2027-01-03T23:59:59-05:00'))
    editor().setSelectionRange(editor().value.length)
    editor().insertText(' Late')
    const {entries} = await import('../src/store.ts')
    const entry = entries.get('2027-01-03')
    assert.ok(entry && await flush())
    t.mock.timers.tick(2000)
    entry.survivors = {}
    editor().insertText('E')
    assert.equal(editor().dataset.date, '2027-01-04')
  })
})
