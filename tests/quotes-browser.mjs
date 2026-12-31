// npm run build, then node tests/quotes-browser.mjs with local Playwright and WebKit.
// Type the same random text with straight and with curly quotes, on an empty page
// and in paragraphs that have both kinds. Apart from the marks, nothing may differ: not the text, the caret, the words or today's credit.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {after, test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {blankEntry, countWords, dailyCount, iso, vocabularyWords} from '../src/journal.ts'
import {straighten} from '../src/quotes.ts'

const {webkit} = createRequire(import.meta.url)('playwright')
const browser = await webkit.launch()
after(() => browser.close())
const errors = [], journalId = crypto.randomUUID()

async function open(text = '') {
  const page = await browser.newPage({reducedMotion:'reduce'})
  const entry = {...blankEntry(iso()), text, revision:text ? 1 : 0}
  page.on('pageerror', error => errors.push(error.stack))
  page.setDefaultTimeout(10000)
  await page.route('**/*', route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (!path.startsWith('/api/')) {
      const file = new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url)
      return route.fulfill({path:fileURLToPath(file)})
    }
    if (request.method() === 'PUT') {
      const draft = request.postDataJSON()
      draft.revision++
      return route.fulfill({json:draft})
    }
    const api = {'/api/health':{app:'wordhoard', journalId}, '/api/entries':{entries:text ? [entry] : []},
      '/api/projects':{projects:[]}, '/api/day-drafts':{dayDrafts:[]}}
    return route.fulfill({json:api[path] ?? {}})
  })
  await page.goto('http://127.0.0.1:7590/')
  await page.waitForSelector('#editor').catch(async () => assert.fail(errors.join('\n') || await page.content()))
  await page.focus('#editor')
  return {page,
    read:() => page.locator('#editor').evaluate(ed => ({text:ed.value, caret:ed.selectionEnd})),
    entry:() => page.evaluate(async () => [...(await import('/js/store.js')).entries.values()].at(-1))}
}

function random(seed) {
  return n => {
    seed = seed + 0x6d2b79f5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) % n
  }
}
const words = ['"', "'", '"Go,"', "'no'", "can't", "Anna's", "dogs'", "'tis", "'90s", `6'2"`, '1990\'s', 'rain', 'the', 'gate.', '"Why?"', '—', '"', "rock 'n' roll", '**"loud"**', "`it's`"]
const steps = seed => {
  const next = random(seed)
  return Array.from({length:45}, () => {
    const n = next(20)
    if (n < 12) return ['type', words[next(words.length)] + (next(4) ? ' ' : '')]
    if (n < 13) return ['press', 'Enter']
    if (n < 15) return ['press', 'Backspace']
    if (n < 16) return ['move', next(1000) / 1000]
    if (n < 17) return ['wait', 3000]
    return [n < 19 ? 'undo' : 'redo']
  })
}

// The paragraphs the writer works in are changed, so both runs change them.
const mixed = `"Can't," she said. “Can’t what?” 'No,' said Ivo. He was 6'2" tall.\n\n[Anna's](http://a.org/it's) “boat” \`it's\` **"red"**\n\n> 'Tis “late.”`
for (const seed of (process.env.SEEDS ?? '1,2,3,4,5,6').split(',').map(Number)) test('random typing with undo, seed ' + seed, async () => {
  const runs = [], start = seed % 2 ? '' : mixed
  for (const on of [false, true]) {
    const run = await open(start), {page} = run
    await page.evaluate(async on => {
      const {useQuotes} = await import('/js/quotes.js')
      useQuotes({on})
      // Undo groups typing by time, which has to be the same in both runs.
      const start = Date.now()
      let time = start
      Date.now = () => time
      window.later = ms => { time += ms }
    }, on)
    const seen = []
    for (const [step, value] of steps(seed)) {
      if (step === 'type') await page.keyboard.type(value)
      else if (step === 'press') await page.keyboard.press(value)
      else if (step === 'wait') await page.evaluate(ms => window.later(ms), value)
      else if (step === 'move') await page.locator('#editor').evaluate((ed, part) => {
        // Settle on a place both texts have, never inside a surrogate or a mark.
        ed.setSelectionRange(Math.round(part * ed.value.length))
      }, value)
      else for (let i = 0; i < 9; i++) {
        const before = await run.read()
        await page.locator('#editor').evaluate((ed, step) => ed[step](), step)
        const now = await run.read()
        // The extra step that brings the straight mark back.
        if (now.text === before.text || straighten(now.text) !== straighten(before.text)) break
      }
      seen.push({step, value, ...await run.read()})
    }
    runs.push({seen, entry:await run.entry()})
    await page.close()
  }
  const [straight, curly] = runs
  for (const [i, a] of straight.seen.entries()) {
    const b = curly.seen[i], at = JSON.stringify(straight.seen.slice(Math.max(0, i - 6), i + 1).map(s => [s.step, s.value])) + '\n' + b.text
    assert.equal(straighten(b.text), straighten(a.text), at)
    assert.equal(b.caret, a.caret, at)
    assert.equal(countWords(b.text), countWords(a.text), at)
  }
  assert.equal(curly.entry.text, curly.seen.at(-1).text)
  assert.ok(curly.seen.some(s => /[“”‘’]/.test(s.text)))
  assert.equal(dailyCount(curly.entry), dailyCount(straight.entry))
  assert.deepEqual(vocabularyWords(curly.entry).map(straighten), vocabularyWords(straight.entry).map(straighten))
  assert.deepEqual(errors, [])
})

test('a quote among 60,000 words of dialogue is typed about as fast as a letter', async () => {
  // Thousands of short paragraphs, which WebKit takes long to lay out.
  const run = await open('“Wait by the gate,” she said.\n\n'.repeat(10000)), {page} = run
  await page.evaluate(() => {
    window.times = []
    addEventListener('keydown', () => {
      const start = performance.now()
      setTimeout(() => window.times.push(performance.now() - start))
    }, true)
  })
  const median = async keys => {
    await page.evaluate(() => { window.times.length = 0 })
    for (const key of keys) { await page.keyboard.type(key); await page.waitForTimeout(40) }
    const times = await page.evaluate(() => window.times)
    return times.sort((a, b) => a - b)[times.length >> 1]
  }
  await median('Warm up. ')
  const letters = await median('rainrainrainrain'), marks = await median(`"'"'"'"'"'"'"'"'`)
  console.log(`# median key: ${letters.toFixed(1)} ms for a letter, ${marks.toFixed(1)} ms for a quote`)
  assert.ok(marks < Math.max(30, letters * 3))
})
