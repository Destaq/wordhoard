// After node site/build.ts --preview, run node site/tests/celebrate-browser.mjs with
// Playwright and Chromium installed locally. All requests use the built site.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const {chromium} = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({executablePath:process.env.CHROMIUM, args:process.argv.slice(2)})
try {
  const page = await browser.newPage({reducedMotion:'reduce'})
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    const file = new URL('../dist-preview' + (path === '/' ? '/index.html' : path), import.meta.url)
    return route.fulfill({path:fileURLToPath(file)})
  })
  const session = await page.context().newCDPSession(page)

  async function checkFocus(selector) {
    const focus = await page.evaluate(selector => {
      const el = document.activeElement
      const {left, right, top, bottom} = el.getBoundingClientRect()
      const center = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      return {left, right, top, bottom, focused:el.matches(selector), uncovered:el.contains(center)}
    }, selector)
    const {width, height} = page.viewportSize()
    assert.ok(focus.focused && focus.uncovered &&
      focus.left >= 0 && focus.top >= 0 && focus.right <= width && focus.bottom <= height,
      `${selector} at ${width}×${height} ${JSON.stringify(focus)}`)
  }

  for (const [width, height, standard] of [[375, 500, 32], [375, 667, 16], [1280, 800, 16]]) {
    await page.setViewportSize({width, height})
    await session.send('Page.setFontSizes', {fontSizes:{standard}})
    await page.goto('https://wordhoard.test/')
    await page.evaluate(() => document.fonts.ready)
    for (const selector of ['#show', '#editor']) {
      await page.locator(selector).evaluate(el => {
        el.focus()
        el.scrollIntoView({block:'center'})
        scrollBy(0, -15)
      })
      if (selector === '#show') await page.keyboard.press('Enter')
      else await page.keyboard.insertText('One two three four five')
      await checkFocus(selector)
      await page.keyboard.press('Tab')
      await checkFocus('.earned-card a')
      await page.keyboard.press('Tab')
      await checkFocus('.earned-card button')
      await page.keyboard.press('Shift+Tab')
      await checkFocus('.earned-card a')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Escape')
      await checkFocus(selector)
    }
    await page.locator('#show').evaluate(el => {
      el.focus()
      scrollBy(0, el.getBoundingClientRect().top - 150)
    })
    for (const key of ['Enter', 'Tab', 'Tab', 'Tab']) await page.keyboard.press(key)
    await checkFocus('[data-sound="rain"]')
  }
} finally { await browser.close() }
