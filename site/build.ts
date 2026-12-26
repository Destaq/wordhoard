import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { argv, exit } from 'node:process'
import { fileURLToPath } from 'node:url'
import { fillAddress, isAddress, supportAddress } from './address.ts'

const site = fileURLToPath(new URL('.', import.meta.url))
// A preview has a folder of its own, so dist only ever holds a site that may
// go live.
const preview = argv.includes('--preview')
const dist = join(site, preview ? 'dist-preview' : 'dist')

if (!isAddress(supportAddress)) {
  console.error(`The support address in site/address.ts is still “${supportAddress}”.`)
  if (!preview) {
    console.error('Put the real one there first. To look at the site without it, run node site/build.ts --preview.')
    exit(1)
  }
}

function compile(config: string, ...options: string[]) {
  const tsc = join(site, '../node_modules/.bin/tsc')
  const {status, error} = spawnSync(tsc, ['-p', join(site, config), ...options], {stdio: 'inherit'})
  if (error) throw error
  if (status !== 0) exit(status ?? 1)
}

compile('tsconfig.json')
await rm(dist, {recursive: true, force: true})
compile('tsconfig.build.json', '--outDir', join(dist, 'js'))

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
const documents = ['index.html', 'guide.html', 'support.html', 'privacy.html']
for (const file of [...documents, 'style.css', '_headers', 'favicon.ico', 'favicon-192.png', 'apple-touch-icon.png', 'og.png']) await copy(file)
for (const file of assets) await copy(file, file.replace('assets/', versioned))

const pages = [...documents, 'style.css', ...globSync([join(dist, 'js/*.js')]).map(file => file.slice(dist.length))]
for (const page of pages) {
  const path = join(dist, page)
  const text = fillAddress((await readFile(path, 'utf8')).replaceAll('assets/', versioned))
  await writeFile(path, text)
  // Every fixed asset path must exist; paths built at run time end in a quote or +.
  for (const [ref] of text.matchAll(new RegExp(versioned.replaceAll('/', '\\/') + '[\\w./-]+\\.\\w+', 'g'))) {
    if (!existsSync(join(dist, ref))) {
      console.error(`${page} refers to a missing asset: ${ref}`)
      exit(1)
    }
  }
}

// Cloudflare caches styles and scripts for hours at a fixed address. Without
// this, a new page can arrive with yesterday's stylesheet.
const code = createHash('sha256')
for (const file of pages.filter(page => !page.endsWith('.html')).sort()) code.update(file).update(await readFile(join(dist, file)))
const version = '?v=' + code.digest('hex').slice(0, 10)
for (const page of pages) {
  const path = join(dist, page)
  const text = await readFile(path, 'utf8')
  await writeFile(path, page.endsWith('.html') ? text.replace(/\b(href|src)="((?:\.\/|\/)?[\w./-]+\.(?:css|js))"/g, `$1="$2${version}"`)
    : text.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.[\w./-]+\.js)\2/g, `$1$2$3${version}$2`))
}
console.log('assets at', versioned, 'code at', version)
