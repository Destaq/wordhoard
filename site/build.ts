import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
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

const files = ['index.html', 'style.css', '_headers', 'favicon.ico', 'favicon-192.png', 'apple-touch-icon.png', 'og.png']
for (const asset of globSync([join(site, 'assets/**/*.*')])) files.push(asset.slice(site.length))
for (const file of files) {
  const target = join(dist, file)
  await mkdir(join(target, '..'), {recursive: true})
  await copyFile(join(site, file), target)
}
