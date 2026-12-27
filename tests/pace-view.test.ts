// The labels and the reading of the Writing pace chart. What they look like is
// checked by stats-browser.mjs, and a finger on the chart by touch-browser.mjs.
import './dom.mjs'
import assert from 'node:assert/strict'
import {env} from 'node:process'
import test from 'node:test'
import {blankEntry} from '../src/journal.ts'
import {daily, paceReading, timelineSamples} from '../src/insights.ts'
import {bindPace, fitBreaks, spread} from '../src/pace-view.ts'
import type {TimelinePoint} from '../src/types.ts'

const today = '2026-12-20'
// Sittings of so many minutes at these times of day, ten words a minute.
function sat(...sittings: [time: string, minutes: number][]) {
  let words = 0
  return sittings.flatMap(([time, minutes]) => Array.from({length:minutes + 1}, (_, i): TimelinePoint =>
    [Date.parse((time.includes('T') ? time : today + 'T' + time) + ':00') + i * 60000, words += i ? 10 : 0]))
}
const two: [string, number][] = [['09:40', 25], ['17:23', 30], ['21:05', 20]]
function page(timeline: TimelinePoint[], earlier = 0) {
  const first = timeline[0]?.[0] ?? Date.parse(today + 'T09:40:00')
  const entry = {...blankEntry(today), text:'The boats lay still.', timeline, startedAt:first + earlier * 60000}
  return daily({entries:new Map([[today, entry]]), projects:new Map(), today, day:today, month:'2026-12',
    sources:[], source:'day', chapter:'', tab:'daily', reports:new Map(), summaries:new Map(), request:null})
}
// U+202F separates the time from am and pm.
const plain = (text: string | null | undefined) => (text ?? '').replaceAll('\u202f', ' ')

test('the description of the chart names every break with its times', () => {
  document.body.innerHTML = page(sat(...two))
  assert.equal(plain(document.querySelector('.ins-pace')?.getAttribute('aria-label')),
    'Word count from 9:40 am until 9:25 pm, with 2 long breaks shortened. Started at 0 and finished at 750 words. ' +
    'Breaks: 10:05 am to 5:23 pm, 7 hr 18 min; 5:53 pm to 9:05 pm, 3 hr 12 min.')
  assert.deepEqual([...document.querySelectorAll('.ins-gap small')].map(el => plain(el.textContent)),
    ['7 hr 18 min break10:05 am to 5:23 pm', '3 hr 12 min break5:53 pm to 9:05 pm'])
  // The late tooltip of the browser would only repeat the reading.
  assert.equal(document.querySelectorAll('.ins-plot [title]').length, 0)
  // The chart already begins with the time of the first edit.
  assert.doesNotMatch(document.body.textContent, /First edit/)
  document.body.innerHTML = page(sat(...two), -5)
  assert.match(plain(document.body.textContent), /First edit at 9:35 am\./)
  document.body.innerHTML = page([])
  assert.match(plain(document.body.textContent), /First edit at 9:40 am\./)
  document.body.innerHTML = page(sat(['09:40', 25]))
  assert.doesNotMatch(document.querySelector('.ins-pace')?.getAttribute('aria-label') ?? '', /[Bb]reak/)
})

test('a break past midnight, twelve breaks and one edit at the end', () => {
  const late = paceReading(sat(['23:10', 30], ['2026-12-21T00:20', 10]))
  assert.deepEqual(late.breaks.map(b => plain(b.text)), ['11:40 pm to 12:20 am, 40 min break'])
  assert.equal(plain(late.text(0)), '11:10 pm, 0 words')
  const many = paceReading(sat(...Array.from({length:13}, (_, i): [string, number] => [String(i + 6).padStart(2, '0') + ':00', 5])))
  assert.equal(many.breaks.length, 12)
  assert.ok(many.breaks.every(({from, to}, i, all) => from > (all[i - 1]?.to ?? 0) && to > from && to < 1))
  const end = paceReading(sat(['09:00', 20], ['21:00', 0]))
  assert.equal(end.breaks[0]?.to, 1)
  assert.equal(plain(end.text(end.points.length - 1)), '9:00 pm, 200 words')
})

test('the length of a break is the time between the two times shown with it', () => {
  // Stopping at 10:05:50 and starting again at 5:23:10 is 7 hr 17 min 20 sec.
  const timeline = sat(...two).map(([time, words]): TimelinePoint => [time + (time < Date.parse(today + 'T12:00:00') ? 50 : 10) * 1000, words])
  assert.equal(plain(paceReading(timeline).breaks[0]?.text), '10:05 am to 5:23 pm, 7 hr 18 min break')
  document.body.innerHTML = page(timeline)
  assert.match(plain(document.querySelector('.ins-pace')?.getAttribute('aria-label')), /10:05 am to 5:23 pm, 7 hr 18 min;/)
  assert.equal(document.querySelector('.ins-long')?.textContent, '7 hr 18 min break')
})

test('times name their offset from UTC when the clocks changed during the day', () => {
  const zone = env.TZ
  env.TZ = 'America/New_York'
  try {
    // 1:30 comes twice on this day. These sittings are an hour apart.
    const first = Date.UTC(2026, 10, 1, 5, 20)
    const {breaks} = paceReading([[first, 0], [first + 6e5, 100], [first + 42e5, 100], [first + 48e5, 180]])
    assert.deepEqual(breaks.map(b => plain(b.text)), ['1:30 am UTC-4 to 1:30 am UTC-5, 1 hr 0 min break'])
  } finally {
    if (zone === undefined) delete env.TZ
    else env.TZ = zone
  }
})

test('labels move apart, stay in the chart and never touch', () => {
  assert.deepEqual(spread([{at:100, width:60}], 400), [70])
  assert.deepEqual(spread([{at:5, width:60}, {at:398, width:60}], 400), [0, 340])
  // Both give way by the same amount.
  assert.deepEqual(spread([{at:100, width:60}, {at:140, width:60}], 400), [55, 125])
  // At the edge only the other one can.
  assert.deepEqual(spread([{at:10, width:60}, {at:90, width:60}], 400), [0, 70])
  assert.deepEqual(spread([{at:310, width:60}, {at:390, width:60}], 400), [270, 340])
  // Too far from their strips, or no room at all.
  assert.equal(spread([{at:100, width:60}, {at:136, width:60}], 400), null)
  assert.equal(spread([{at:20, width:60}], 50), null)
  // The end of the chart would move it over the next strip.
  assert.deepEqual(spread([{at:20, width:120}], 400, [20, 120]), [0])
  assert.equal(spread([{at:20, width:120}], 400, [20, 80]), null)
})

test('lengths come before times and the longest break before the others', () => {
  const size = (at: number, ms: number) => ({at, ms, long:110, short:70, times:130})
  const show = (room: number, ...sizes: ReturnType<typeof size>[]) => {
    const {brief, labels} = fitBreaks(sizes, room)
    let edge = -10
    for (const label of labels) if (label) {
      assert.ok(label.start >= edge + 10 - .001 && label.start + label.width <= room, JSON.stringify(labels))
      edge = label.start + label.width
    }
    return (brief ? 'brief ' : '') + labels.map(label => label ? label.times ? 'times' : 'length' : '-').join(' ')
  }
  assert.equal(show(330, size(60, 1)), 'times')
  assert.equal(show(700, size(200, 9), size(500, 2)), 'times times')
  assert.equal(show(330, size(100, 1), size(230, 2)), 'times times')
  assert.equal(show(330, size(60, 1), size(140, 3), size(280, 2)), 'brief length times length')
  // The longest break has no room for its times, so none are shown.
  assert.equal(show(700, size(100, 1), size(400, 8), size(450, 9)), 'brief length length length')
  assert.equal(show(200, ...[20, 60, 100, 140, 180].map((at, i) => size(at, i === 3 ? 9 : i))), 'brief - length - length -')
  for (let n = 1; n <= 12; n++) for (const room of [280, 330, 700, 1000]) {
    const sizes = Array.from({length:n}, (_, i) => size((i + 1) * room / (n + 1), (i * 7) % 12 + 1))
    show(room, ...sizes)
    const longest = sizes.findIndex(({ms}) => ms === Math.max(...sizes.map(s => s.ms)))
    assert.ok(fitBreaks(sizes, room).labels[longest], n + ' breaks in ' + room)
  }
})

function chart(width = 1000) {
  const timeline = sat(...two)
  document.body.innerHTML = page(timeline)
  const figure = document.querySelector<HTMLElement>('.ins-pace')!, plot = figure.querySelector<HTMLElement>('.ins-plot')!
  Object.defineProperty(plot, 'clientWidth', {value:width})
  plot.getBoundingClientRect = () => new window.DOMRect(50, 100, width, 100)
  const pace = paceReading(timelineSamples({...blankEntry(today), timeline}))
  bindPace(document.body, pace)
  const point = (type: string, x: number, y = 150, pointerType = 'mouse') =>
    figure.dispatchEvent(new window.PointerEvent(type, {clientX:50 + x * width, clientY:y, pointerType, bubbles:true}))
  const reading = () => { const el = figure.querySelector<HTMLElement>('.ins-reading')!; return el.hidden ? null : plain(el.textContent) }
  return {figure, pace, point, reading, rule:() => figure.querySelector<HTMLElement>('.ins-rule')!,
    picked:() => figure.querySelectorAll('.picked').length, said:() => plain(document.querySelector('.ins-pace + [role=status]')?.textContent),
    key:(key: string, more = {}) => { const event = new window.KeyboardEvent('keydown', {key, bubbles:true, cancelable:true, ...more}); figure.dispatchEvent(event); return event.defaultPrevented }}
}

test('the pointer reads the time and the words so far, or the whole break', () => {
  const {pace, point, reading, rule, picked, said} = chart()
  assert.equal(reading(), null)
  point('pointermove', pace.points[10]!)
  assert.equal(reading(), '9:50 am, 100 words')
  assert.equal(rule().hidden, false)
  assert.equal(rule().style.left, pace.points[10]! * 100 + '%')
  const [first, second] = pace.breaks
  point('pointermove', first!.from + .005)
  assert.equal(reading(), '10:05 am to 5:23 pm, 7 hr 18 min break')
  assert.equal(rule().hidden, true)
  assert.equal(picked(), 1)
  point('pointermove', second!.to - .005)
  assert.equal(reading(), '5:53 pm to 9:05 pm, 3 hr 12 min break')
  point('pointermove', 1)
  assert.equal(reading(), '9:25 pm, 750 words')
  assert.equal(picked(), 0)
  assert.equal(said(), '', 'a moving pointer says nothing aloud')
  point('pointerleave', 1)
  assert.equal(reading(), null)
})

test('a tap or a sideways drag reads the chart and a scroll does not', () => {
  const {pace, point, reading} = chart(300), finger = (type: string, x: number, y = 150) => point(type, x, y, 'touch')
  finger('pointerdown', .1)
  finger('pointermove', .11, 170)
  finger('pointermove', .12, 210)
  finger('pointercancel', .12, 210)
  assert.equal(reading(), null, 'scrolling the page')
  finger('pointerdown', .1)
  finger('pointermove', .15)
  assert.match(reading()!, /^9:\d\d am, \d+ words$/)
  // A fingertip just beside a narrow strip still means the strip.
  finger('pointermove', pace.breaks[0]!.from - .005)
  finger('pointerup', pace.breaks[0]!.from - .005)
  finger('pointerleave', .2)
  assert.equal(reading(), '10:05 am to 5:23 pm, 7 hr 18 min break', 'stays after the finger lifts')
  finger('pointermove', .9)
  assert.doesNotMatch(reading()!, /pm, \d+ words/, 'a lifted finger')
  point('click', .9, 150, 'touch')
  assert.match(reading()!, /^9:\d\d pm, \d+ words$/)
})

test('the arrow keys go from the start through the breaks to the end', () => {
  const {figure, key, reading, said} = chart()
  assert.equal(figure.tabIndex, 0)
  assert.equal(document.querySelectorAll('.ins-chart [tabindex], .ins-chart button').length, 0, 'one stop for Tab')
  figure.focus()
  const seen = ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'Home', 'ArrowLeft', 'End'].map(name => {
    assert.ok(key(name))
    assert.equal(said(), reading())
    return reading()
  })
  const [start, first, second, end] = ['9:40 am, 0 words', '10:05 am to 5:23 pm, 7 hr 18 min break', '5:53 pm to 9:05 pm, 3 hr 12 min break', '9:25 pm, 750 words']
  assert.deepEqual(seen, [start, first, second, end, end, second, start, start, end])
  for (const [name, more] of [['ArrowDown', {}], ['a', {}], ['ArrowLeft', {metaKey:true}]] as const) assert.equal(key(name, more), false)
  figure.blur()
  assert.equal(reading(), null)
})
