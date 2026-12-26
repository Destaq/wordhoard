// Whole days on an iPhone and a Mac, each with the real page, the real store and
// the app's own timing. Only iCloud is a folder. The surprises nobody planned:
//   DAYS_RUNS=200 DAYS_FROM=1 node --test tests/days.test.ts
import assert from 'node:assert/strict'
import { env } from 'node:process'
import test from 'node:test'
import { all } from './day-run.ts'
import { program } from './live-program.ts'
import { skip } from './sync-devices.ts'

const from = Number(env.DAYS_FROM ?? 1), runs = Number(env.DAYS_RUNS ?? 8)
async function play(names: string[]) {
  const { output, errors } = await program('day-run.ts', JSON.stringify(names)), last = output.trim().split('\n').at(-1) ?? ''
  assert.ok(last.startsWith('{'), errors || 'It stopped on the way.')
  assert.deepEqual((JSON.parse(last) as { failed: string[] }).failed, [], errors)
}

for (const name of Object.keys(all)) test(name, { skip }, () => play([name]))

for (const devices of [2, 3]) test(`days that nobody planned, on ${devices} devices`, { skip }, async () => {
  // Windows are never quite given back, so no program opens too many of them.
  for (let seed = from, end = from + Math.ceil(runs / (devices - 1)); seed < end; seed += 8)
    await play(Array.from({ length: Math.min(8, end - seed) }, (_, i) => `surprise ${seed + i} ${devices}`))
})
