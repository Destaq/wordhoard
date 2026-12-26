import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { execPath } from 'node:process'
import { fileURLToPath } from 'node:url'
import { isAddress, supportAddress } from '../address.ts'

test('every sound listed on the page can be previewed', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8')
  const block = html.slice(html.indexOf('<div class="sounds">'), html.indexOf('</div>', html.indexOf('<div class="sounds">')))
  const sounds = [...block.matchAll(/data-sound="([\w-]+)"/g)].map(match => match[1] ?? '')
  assert.equal(sounds.length, 10)
  assert.doesNotMatch(block, /<span>/, 'a sound without a preview looks disabled')
  for (const name of sounds) {
    assert.ok(existsSync(fileURLToPath(new URL(`../assets/sounds/${name}.mp3`, import.meta.url))), `missing preview: ${name}`)
  }
})

const pages = ['index.html', 'guide.html', 'support.html', 'privacy.html']
const read = (page: string) => readFile(new URL('../' + page, import.meta.url), 'utf8')

test('every page links to Support and Privacy from the footer, and every link on the site leads somewhere', async () => {
  const ids = new Map<string, Set<string>>()
  for (const page of pages) {
    const found = [...(await read(page)).matchAll(/\bid="([^"]+)"/g)].map(match => match[1] ?? '')
    assert.equal(new Set(found).size, found.length, `${page} uses an id twice`)
    ids.set(page.replace('.html', ''), new Set(found))
  }
  for (const page of pages) {
    const html = await read(page), footer = html.slice(html.indexOf('<footer'))
    for (const name of ['support', 'privacy']) assert.match(footer, new RegExp(`<a href="${name}"`), page)
    for (const [, href = ''] of html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)) {
      if (/^https:\/\//.test(href) || href === './' || href === 'mailto:{{support}}') continue
      const [name = '', id = ''] = href.split('#'), target = ids.get(name || page.replace('.html', ''))
      assert.ok(target && (!id || target.has(id)), `${page} links to ${href}`)
    }
  }
})

test('the site has the app’s renamed fonts, and their notes', async () => {
  const css = await read('style.css'), files = [...css.matchAll(/url\("(assets\/fonts\/[\w-]+\.woff2)"\)/g)].map(match => match[1] ?? '')
  assert.doesNotMatch(css, /"Source/) // Adobe keeps that name for its own files.
  assert.equal(files.length, 3)
  const licenses = new Set(files.map(file => file.replace(/-latin-.*/, '-LICENSE.txt')))
  // The app's tests read the names inside its files, so equal files are enough.
  for (const file of [...files, ...licenses]) assert.deepEqual(await readFile(new URL('../' + file, import.meta.url)),
    await readFile(new URL('../../public/' + file.slice(7), import.meta.url)), file)
})

test('the support address is written in one place, and a site without one can’t go live', async () => {
  for (const page of ['support.html', 'privacy.html']) assert.match(await read(page), /<a class="address" href="mailto:\{\{support\}\}">\{\{support\}\}<\/a>/)
  for (const page of pages) assert.doesNotMatch((await read(page)).replaceAll('{{support}}', ''), /mailto:[^"]|[\w.+-]+@[\w-]+\.\w/, page)
  for (const text of ['', 'SUPPORT-ADDRESS-NOT-DECIDED', 'help', 'help@', 'help@wordhoard', 'help@example.com', 'help@site.invalid', 'a b@site.com', 'help@site..com'])
    assert.ok(!isAddress(text), text)
  assert.ok(isAddress('some.one+app@mail.simonilincev.com'))
  if (isAddress(supportAddress)) return
  const {status, stderr} = spawnSync(execPath, [fileURLToPath(new URL('../build.ts', import.meta.url))], {encoding:'utf8'})
  assert.equal(status, 1)
  assert.match(String(stderr), /support address in site\/address\.ts/)
})
