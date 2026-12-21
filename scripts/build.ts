import { spawnSync } from 'node:child_process'
import { exit } from 'node:process'
import { copyFile, mkdir } from 'node:fs/promises'

for (const args of [['--noEmit'], ['-p', 'tsconfig.build.json'], ['-p', 'desktop/tsconfig.json']]) {
  const {status, error} = spawnSync('node_modules/.bin/tsc', args, {stdio: 'inherit'})
  if (error) throw error
  if (status !== 0) exit(status ?? 1)
}

// Use the same module paths in the page and its workers. Replace the Node
// package re-exports with the standalone browser modules after tsc emits.
const vendor = 'public/js/vendor'
await mkdir(vendor, {recursive: true})
await copyFile('node_modules/marked/lib/marked.esm.js', vendor + '/marked.esm.js')
await copyFile('node_modules/dompurify/dist/purify.es.mjs', vendor + '/purify.es.mjs')

// The entity decoder uses the same tables in Node, the page and workers.
for (const dir of ['generated', 'internal']) await mkdir(vendor + '/entities/' + dir, {recursive:true})
for (const file of ['decode', 'decode-codepoint', 'generated/decode-data-html', 'generated/decode-data-xml',
  'internal/bin-trie-flags', 'internal/decode-shared']) {
  await copyFile('node_modules/entities/dist/esm/' + file + '.js', vendor + '/entities/' + file + '.js')
}
