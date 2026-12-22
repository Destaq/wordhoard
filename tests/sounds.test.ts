import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const file = (name: string) => fileURLToPath(new URL(`../public/sounds/${name}`, import.meta.url))

test('every sound the app offers has its files', async () => {
  const source = await readFile(new URL('../src/tools.ts', import.meta.url), 'utf8')
  const takes = [...source.matchAll(/takes\('([\w-]+)'\)/g)].map(match => match[1] ?? '')
  const pieces = [...source.matchAll(/pieces\('([\w-]+)'\)/g)].map(match => match[1] ?? '')
  assert.deepEqual(takes, ['rain', 'fire', 'ocean', 'forest', 'night', 'cafe'])
  assert.deepEqual(pieces, ['piano', 'ambient', 'lofi'])
  for (const name of takes) for (const n of [1, 2]) assert.ok(existsSync(file(`${name}-${n}.mp3`)), `${name}-${n}.mp3`)
  for (const name of pieces) for (const n of [1, 2, 3, 4]) assert.ok(existsSync(file(`${name}-${n}.mp3`)), `${name}-${n}.mp3`)
})
