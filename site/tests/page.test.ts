import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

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
