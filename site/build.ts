import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exit } from 'node:process'
import { fileURLToPath } from 'node:url'

const site = fileURLToPath(new URL('.', import.meta.url))
const dist = join(site, 'dist')

function compile(config: string) {
  const tsc = join(site, '../node_modules/.bin/tsc')
  const {status, error} = spawnSync(tsc, ['-p', join(site, config)], {stdio: 'inherit'})
  if (error) throw error
  if (status !== 0) exit(status ?? 1)
}

compile('tsconfig.json')
await rm(dist, {recursive: true, force: true})
compile('tsconfig.build.json')

// Assets are cached for a long time, so they live under a folder named for
// their content: change an image and every page asks for the new one.
const assets = globSync([join(site, 'assets/**/*.*')]).map(file => file.slice(site.length)).sort()
const hash = createHash('sha256')
for (const file of assets) hash.update(file).update(await readFile(join(site, file)))
const versioned = 'assets/' + hash.digest('hex').slice(0, 10) + '/'

async function copy(file: string, target = file) {
  const path = join(dist, target)
  await mkdir(join(path, '..'), {recursive: true})
  await copyFile(join(site, file), path)
}
for (const file of ['index.html', 'guide.html', 'style.css', '_headers', 'favicon.ico', 'favicon-192.png', 'apple-touch-icon.png', 'og.png']) await copy(file)
for (const file of assets) await copy(file, file.replace('assets/', versioned))

const pages = ['index.html', 'guide.html', 'style.css', ...globSync([join(dist, 'js/*.js')]).map(file => file.slice(dist.length))]
for (const page of pages) {
  const path = join(dist, page)
  const text = (await readFile(path, 'utf8')).replaceAll('assets/', versioned)
  await writeFile(path, text)
  // Every fixed asset path must exist; paths built at run time end in a quote or +.
  for (const [ref] of text.matchAll(new RegExp(versioned.replaceAll('/', '\\/') + '[\\w./-]+\\.\\w+', 'g'))) {
    if (!existsSync(join(dist, ref))) {
      console.error(`${page} refers to a missing asset: ${ref}`)
      exit(1)
    }
  }
}
console.log('assets at', versioned)
