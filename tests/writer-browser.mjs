// After npm run build, run node tests/writer-browser.mjs with local Playwright,
// Chromium and pdftotext. Intercept every request, including worker reads.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import test, {after} from 'node:test'
import {fileURLToPath} from 'node:url'
import {blankEntry, iso} from '../src/journal.ts'

const {chromium} = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({executablePath:process.env.CHROMIUM, args:process.argv.slice(2)})
after(() => browser.close())
const page = await browser.newPage()
const entry = blankEntry(iso())
const book = {id:'book', kind:'book', title:'Voyage', revision:1, updatedAt:1, archived:false, chapters:[]}
const api = {
  '/api/health':{app:'wordhoard', journalId:crypto.randomUUID()}, '/api/settings':{},
  '/api/entries':{entries:[entry]}, '/api/projects':{projects:[book]}, '/api/day-drafts':{dayDrafts:[]},
}
await page.route('**/*', route => {
  const path = new URL(route.request().url()).pathname
  if (path.startsWith('/api/')) return route.fulfill({json:api[path] ?? {}})
  const file = new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url)
  return route.fulfill({path:fileURLToPath(file)})
})
await page.emulateMedia({reducedMotion:'reduce'})
async function open() {
  await page.goto('http://127.0.0.1:7590/')
  await page.waitForSelector('#editor')
}

for (const count of [3, 50, 360]) test('Export prints all ' + count + ' paragraphs on A4', async () => {
  const passages = Array.from({length:count}, (_, i) => 'Passage ' + (i + 1) + ' ends here.')
  const manuscript = count === 360
  entry.text = manuscript ? '' : passages.join('\n\n')
  book.chapters = Array.from({length:3}, (_, i) => ({
    id:'c' + i, title:'Part ' + (i + 1), text:passages.slice(i * 120, (i + 1) * 120).join('\n\n'),
  }))
  await open()
  if (manuscript) {
    await page.click('[data-go=library]')
    await page.click('.book-row [data-action=open]')
    await page.click('[data-action=project-menu]')
    await page.click('[data-action=book-export]')
  } else {
    await page.click('#writer-more')
    await page.click('[data-action=export-one]')
  }
  await page.evaluate(() => { window.print = () => {} })
  await page.click('#modal [data-action=print]')
  await page.waitForSelector('#print-copy', {state:'attached'})
  await page.evaluate(() => document.fonts.ready)
  const pdf = await page.pdf({format:'A4'})
  const text = execFileSync('pdftotext', ['-', '-'], {input:pdf, encoding:'utf8'})
  const printed = text.match(/Passage \d+ ends here\./g) ?? []
  assert.equal(printed.length, count, 'First printed paragraph was ' + printed[0])
  assert.deepEqual(printed, passages)
})

test('a pinned prompt leaves the dismiss button visible at 375px', async () => {
  await page.setViewportSize({width:375, height:812})
  await open()
  const prompt = 'https://example.org/archive/writing-prompts/about-the-vanishing-library' + 'x'.repeat(100)
  await page.click('[data-action=tool-warmup]')
  await page.click('[data-reading=mine]')
  await page.fill('#tool-prompt-list', prompt)
  await page.click('[data-action=tool-saveList]')
  await page.click('[data-action=tool-pin]')
  assert.equal(await page.textContent('.pin span'), prompt)
  assert.ok(await page.locator('[data-action=unpin]').evaluate(button =>
    button.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth))
})

test('save errors, alerts and placeholders have AA contrast against their rendered backgrounds', async t => {
  entry.text = ''
  await open()
  await page.click('[data-action=name-day]')
  await page.evaluate(() => {
    document.querySelector('#save').classList.add('error')
    document.querySelector('#change-status').innerHTML = '<p role="alert">Save failed</p>'
  })
  const failures = []
  // Sample sRGB pixels to handle color-mix() as well as plain RGB values.
  for (const [theme, scheme] of [['day','light'], ['cream','light'], ['night','dark'], ['auto','light'], ['auto','dark']]) {
    await page.emulateMedia({colorScheme:scheme, reducedMotion:'reduce'})
    const ratios = await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme
      const ctx = document.createElement('canvas').getContext('2d')
      function contrast(selector, pseudo) {
        const node = document.querySelector(selector)
        const style = getComputedStyle(node, pseudo)
        let parent = node
        while (getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement
        function paint(color, opacity = 1) {
          ctx.fillStyle = color
          ctx.globalAlpha = opacity
          ctx.fillRect(0, 0, 1, 1)
          const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, n => n / 255)
            .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
          return .2126 * r + .7152 * g + .0722 * b + .05
        }
        const bg = paint(getComputedStyle(parent).backgroundColor)
        const fg = paint(style.color, style.opacity)
        return Math.max(bg / fg, fg / bg)
      }
      return {save:contrast('#save.error'), alert:contrast('#change-status [role=alert]'),
        editor:contrast('#editor.blank', '::before'), input:contrast('#title', '::placeholder')}
    }, theme)
    t.diagnostic(theme + ' ' + scheme + ' ' + JSON.stringify(ratios))
    for (const [name, ratio] of Object.entries(ratios)) {
      if (ratio < 4.5) failures.push(theme + ' ' + scheme + ' ' + name + ' ' + ratio)
    }
  }
  assert.deepEqual(failures, [])
})

test('each choice in a new project stays on one line at every width and text size', async t => {
  t.after(async () => {
    await page.setViewportSize({width:1280, height:720})
    await page.evaluate(() => { document.documentElement.style.fontSize = '' })
  })
  await open()
  await page.click('[data-go=library]')
  await page.click('[data-action=new]')
  await page.waitForSelector('.choose')
  const failures = []
  for (const size of [12, 16, 20, 24, 28]) for (const width of [320, 375, 480, 600, 601, 700, 900, 1280]) {
    await page.setViewportSize({width, height:900})
    const bad = await page.evaluate(size => {
      document.documentElement.style.fontSize = size + 'px'
      const labels = [...document.querySelectorAll('.choose label')]
      const right = document.querySelector('.choose').getBoundingClientRect().right
      const wraps = labels.some(label => {
        const range = document.createRange()
        range.selectNodeContents(label.lastChild)
        return range.getClientRects().length > 1
      })
      const rows = new Set(labels.map(label => Math.round(label.getBoundingClientRect().top))).size
      return wraps || rows === 2 || labels.some(label => label.scrollWidth > label.clientWidth + 1 ||
        label.getBoundingClientRect().right > right + 1)
    }, size)
    if (bad) failures.push(size + 'px at ' + width)
  }
  assert.deepEqual(failures, [])
})
