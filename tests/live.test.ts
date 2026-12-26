// People writing on two and three devices at once, each with the real page and
// a real store. A longer run:
//   LIVE_RUNS=200 LIVE_FROM=1 node --test tests/live.test.ts
import assert from 'node:assert/strict'
import { env } from 'node:process'
import test from 'node:test'
import { program } from './live-program.ts'
import type { Job } from './live-run.ts'
import { skip } from './sync-devices.ts'

const from = Number(env.LIVE_FROM ?? 1), runs = Number(env.LIVE_RUNS ?? 12)
async function live(job: Job) {
  const { output, errors } = await program('live-run.ts', JSON.stringify(job)), last = output.trim().split('\n').at(-1) ?? ''
  assert.ok(last.startsWith('{'), errors || 'It stopped on the way.')
  return { ...JSON.parse(last) as { done: number, failed: number, noticed?: string }, errors }
}

// Each was the shortest way to something that went wrong once.
const examples: [what: string, job: Job][] = [
  ['the answer to a merge is lost, and the goal was in it', { devices: 2, seed: 9, steps: [[1, 'sync', 321, 0, 180], [0, 'goal', 956, 58, 537]] }],
  ['the answer to a merge is lost, and only counts changed', { devices: 2, seed: 48, steps: [[0, 'append', 107, 198, 191], [1, 'sync', 923, 770, 377]] }],
  ['a word was replaced on one device before both closed the day', { devices: 2, seed: 38, steps: [[1, 'edit', 648, 815, 332], [0, 'midnight', 409, 365, 85]] }],
  ['a paragraph was deleted on one device before both closed the day', { devices: 2, seed: 58, steps: [[1, 'remove', 504, 80, 352], [0, 'midnight', 662, 835, 750]] }],
  ['dictated on one device, archived on the other, then midnight', { devices: 2, seed: 71, steps: [[0, 'archive', 484, 179, 30], [1, 'burst', 509, 145, 456], [0, 'midnight', 121, 817, 786]] }],
  ['archived while the answer to a merge is lost', { devices: 2, seed: 212, steps: [[1, 'sync', 18, 869, 191], [1, 'archive', 317, 766, 255], [0, 'remove', 427, 740, 423], [0, 'sync', 926, 187, 123]] }],
  ['a chapter is deleted and pasted into while the answer to a merge is lost', { devices: 2, seed: 320,
    steps: [[1, 'chapter', 918, 151, 11], [1, 'delete', 723, 457, 151], [1, 'sync', 452, 44, 309], [1, 'paste', 648, 811, 149], [0, 'sync', 278, 71, 167]] }],
  ['the app is closed right after a choice, and the day ends before it opens again', { devices: 2, seed: 16,
    steps: [[1, 'clash', 319, 539, 724], [1, 'chapter', 776, 811, 821], [1, 'weeks', 920, 346, 826], [1, 'sync', 278, 443, 132], [1, 'choose', 869, 842, 74], [1, 'kill', 746, 196, 418]] }],
]
test('what went wrong once', { skip }, async t => {
  for (const [what, job] of examples) await t.test(what, async () => { assert.equal((await live(job)).failed, 0) })
})

for (const [devices, share, length] of [[2, 1, 60], [3, 0.5, 60]] as const) test(`people write on ${devices} devices at once`, { skip }, async () => {
  // Windows are never quite given back, so no program opens too many of them.
  for (let seed = from, end = from + Math.ceil(runs * share); seed < end; seed += 25) {
    const { failed, errors } = await live({ from: seed, runs: Math.min(25, end - seed), devices, length })
    assert.equal(failed, 0, errors)
  }
})

// Without these, the runs above would prove nothing.
const protections: [string, Partial<Job>][] = [
  ['waiting while someone is writing', {}],
  ['the pause after the last key', {}],
  ['keeping what is typed while a merge is stored', {}],
  ['reading the store again after a lost answer', {}],
  ['the store’s own count of a closed day', { seed: 38, steps: [[1, 'edit', 648, 815, 332], [0, 'midnight', 409, 365, 85]] }],
]
test('the runs notice a page without', { skip }, async t => {
  for (const [without, how] of protections) await t.test(without, async () => {
    const { noticed, errors } = await live({ from: 1, runs: 40, devices: 2, length: 60, ...how, without })
    assert.ok(noticed, 'No run noticed. ' + errors)
  })
})
