import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost, messages, native} from './ios-host.ts'
import {blankEntry, iso, shift} from '../src/journal.ts'
import {isRecord, type Entry, type Project} from '../src/types.ts'
import {PROMPTS} from '../src/prompts.ts'
import {click, editor, openApp, tick} from './app-dom.ts'

const met = (date: string): Entry => ({...blankEntry(date), completedAt:1, revision:1, text:'Secret tide'})

test('the widgets hear about the day, the whole streak and five weeks, the latest manuscript and no writing', async t => {
  installHost()
  const today = iso()
  const book = (title: string, archived = false): Project => ({id:crypto.randomUUID(), kind:'book', title, archived, revision:1, updatedAt:archived ? 9 : 1,
    chapters:[{id:crypto.randomUUID(), title:'One', text:title + ' begins.', written:0}]})
  const crossing = book('The Crossing'), old = book('Put away', true)
  // 40 days in a row, one with some words, and nothing before.
  const days = Array.from({length:40}, (_, i) => met(shift(today, -i - 1)))
  const some = {...blankEntry(shift(today, -41)), text:'Three words here', revision:1}
  await openApp(t, [...days, some, {...blankEntry(today), text:'Rain on slate.', goal:200, revision:1}], [crossing, old])
  const last = () => messages.findLast(m => m.action === 'widget')
  const short = () => { const {year, badges, ...rest} = last() ?? {}; return rest }
  const leave = async () => { await window.wordhoard?.flush(); await tick(2); return last() }
  await leave()
  assert.deepEqual(short(), {action:'widget', day:today, words:3, goal:200, next:750, met:false, streak:40, days:'2'.repeat(34), book:{title:'The Crossing', words:3}})
  assert.deepEqual(last()?.year, [...Array(329).fill(0), 3, ...Array(40).fill(2)])
  assert.doesNotMatch(JSON.stringify(messages.filter(m => m.action === 'widget')), /Secret|Rain|begins|Put away/)

  // The badges come as soon as they have been measured.
  for (let i = 0; i < 100 && !last()?.badges; i++) await tick(2)
  const badges = last()?.badges
  assert.ok(isRecord(badges) && Array.isArray(badges.earned) && isRecord(badges.next))
  assert.equal(badges.total, 68)
  assert.ok(badges.earned.length <= 9 && Number(badges.count) >= badges.earned.length)
  assert.ok(Number(badges.progress) < 1)
  assert.match(String(badges.left), /^[\d,]+ of [\d,]+ \w+$/)

  // Leaving again without a change sends nothing.
  const sent = messages.length
  await leave()
  assert.equal(messages.slice(sent).filter(m => m.action === 'widget').length, 0)

  await t.test('a tap can open the manuscript, or today’s page', async () => {
    native({kind:'manuscript'})
    await tick(8)
    assert.equal(editor().value, 'The Crossing begins.')
    await click('[data-go=library]')
    native({kind:'today'})
    await tick(8)
    assert.equal(editor().value, 'Rain on slate.')
  })

  await t.test('a tap can open the stats, the badges, or today’s page with an idea', async () => {
    for (const kind of ['stats', 'badges']) {
      native({kind})
      await tick(8)
      assert.equal(document.querySelector('nav [aria-current]')?.getAttribute('data-go'), kind)
    }
    native({kind:'idea', id:'12'})
    await tick(8)
    assert.equal(editor().value, 'Rain on slate.')
    assert.equal(document.querySelector('#pinned span')?.textContent, PROMPTS.find(p => p.id === 12)?.text)
    native({kind:'idea', id:'nothing'})
    await tick(8)
    assert.equal(document.querySelector('#pinned span')?.textContent, PROMPTS.find(p => p.id === 12)?.text)
    await click('[data-action=unpin]')
  })

  await t.test('a tap opens a page ready to write, also when it was left in reading mode', async () => {
    for (const [kind, text] of [['manuscript', 'The Crossing begins.'], ['today', 'Rain on slate.']] as const) {
      native({kind})
      await tick(8)
      await click('#writer-more')
      await click('#modal [data-action=reading]')
      await tick(6)
      assert.ok(editor().readOnly)
      native({kind})
      await tick(8)
      assert.equal(editor().value, text)
      assert.ok(!editor().readOnly && !document.body.classList.contains('reading'))
    }
  })

  await t.test('the goal is met once the writer leaves, also in an unfinished paragraph', async () => {
    const ed = editor()
    ed.focus()
    ed.setSelectionRange(ed.value.length)
    ed.insertText(' tide'.repeat(200))
    const message = await leave()
    assert.deepEqual([message?.words, message?.met, message?.streak], [203, true, 40])
  })

  await t.test('the first tap of a new day still opens the manuscript', async () => {
    t.mock.timers.enable({apis:['Date'], now:new Date(Date.now() + 864e5)})
    native({kind:'manuscript'})
    document.dispatchEvent(new window.Event('visibilitychange'))
    await tick(12)
    assert.equal(editor().value, 'The Crossing begins.')
    const message = await leave()
    assert.deepEqual([message?.day, message?.words, message?.streak, message?.goal], [shift(today, 1), 0, 41, 750])
    t.mock.timers.reset()
  })
})

test('a missed day ends the streak, and a day with a few words shows', async t => {
  const {widgetProgress} = await import('../src/widgets.ts'), {entries} = await import('../src/store.ts')
  const day = '2026-03-29' // Summer time began.
  t.mock.timers.enable({apis:['Date'], now:new Date(2026, 2, 29, 12)})
  entries.clear()
  for (const back of [1, 2, 4]) entries.set(shift(day, -back), met(shift(day, -back)))
  entries.set(shift(day, -3), {...blankEntry(shift(day, -3)), text:'Three words here'})
  widgetProgress()
  const message = messages.findLast(m => m.action === 'widget')
  assert.equal(message?.day, day)
  assert.equal(message?.streak, 2)
  assert.equal(message?.days, '0'.repeat(30) + '2122')

  // The writer is still on yesterday's page after midnight, and reaches the goal there.
  const late = {...blankEntry(shift(day, -1)), text:'Three words here'}
  entries.set(late.date, late)
  widgetProgress()
  assert.equal(messages.findLast(m => m.action === 'widget')?.streak, 0)
  late.completedAt = 1
  widgetProgress()
  assert.equal(messages.findLast(m => m.action === 'widget')?.streak, 2)
  const {writingDays} = await import('../src/browse.ts')
  assert.equal(writingDays(entries, day).streak, 2)
})

test('the app hears the day again if it couldn’t keep it', async () => {
  const {widgetProgress} = await import('../src/widgets.ts'), {entries} = await import('../src/store.ts')
  const app = window.webkit?.messageHandlers?.wordhoard, count = () => messages.filter(m => m.action === 'widget').length
  assert.ok(app)
  const post = app.postMessage, before = count()
  entries.set(iso(), {...blankEntry(iso()), text:'One more line'})
  app.postMessage = async message => { await post(message); throw Error('The disk is full') }
  widgetProgress()
  await tick()
  app.postMessage = post
  widgetProgress()
  await tick()
  widgetProgress()
  assert.equal(count(), before + 2)
  assert.deepEqual(messages.at(-1), messages.at(-2))
})

test('the badge that is closest comes first, and a story is not a storys', async () => {
  const {widgetBadges} = await import('../src/widgets.ts')
  const badge = (id: number, value: number, limit: number, unit = 'word', earnedOn: string | null = null) =>
    ({id, key:String(id), name:'Badge ' + id, desc:'', group:'', earned:value >= limit, value, limit, unit, earnedOn})
  const sent = () => messages.findLast(m => m.action === 'widget')?.badges
  widgetBadges([badge(0, 1, 1, 'word', '2026-01-02'), badge(1, 2, 2, 'goal', '2026-03-01'), badge(5, 1, 1, 'word', '2026-03-01'), badge(2, 1_500, 10_000), badge(3, 2, 4, 'story'), badge(4, 1, 2, 'day')])
  assert.deepEqual(sent(), {earned:[{id:5, name:'Badge 5'}, {id:1, name:'Badge 1'}, {id:0, name:'Badge 0'}], count:3, total:6, next:{id:4, name:'Badge 4'}, progress:.5, left:'1 of 2 days'})
  widgetBadges([badge(3, 2, 4, 'story')])
  assert.deepEqual(sent(), {earned:[], count:0, total:1, next:{id:3, name:'Badge 3'}, progress:.5, left:'2 of 4 stories'})
  widgetBadges([badge(0, 1, 1, 'word', '2026-01-02')])
  assert.deepEqual(sent(), {earned:[{id:0, name:'Badge 0'}], count:1, total:1})
})
