import assert from 'node:assert/strict'
import {env} from 'node:process'
import test from 'node:test'
import type {Controls} from './merge-devices.ts'
import {replay, trace, type Step} from './merge-replay.ts'

// A longer run: MERGE_RUNS=10000 MERGE_FROM=1 node --test tests/merge-random.test.ts
const from = Number(env.MERGE_FROM ?? 1), runs = Number(env.MERGE_RUNS ?? 500)
function fails(seed: number, devices: number, steps: Step[], controls: Controls = {}) {
  try { replay(seed, devices, steps, controls) } catch (error) { return error as Error }
}
// Leaves out every step that the failure doesn't need.
function shortest(seed: number, devices: number, steps: Step[]) {
  for (let size = Math.ceil(steps.length / 2); size; size = Math.floor(size / 2)) for (let at = 0; at < steps.length;) {
    const less = steps.toSpliced(at, size)
    if (fails(seed, devices, less)) steps = less
    else at += size
  }
  return steps
}
for (const [devices, share, length] of [[2, 1, 40], [3, 0.4, 70], [4, 0.2, 90]] as const) test(`${devices} devices end equal and lose nothing`, () => {
  for (let seed = from; seed < from + Math.ceil(runs * share); seed++) {
    const steps = trace(seed, devices, length)
    if (!fails(seed, devices, steps)) continue
    const least = shortest(seed, devices, steps)
    assert.fail(`seed ${seed}: ${JSON.stringify(least)}\n${fails(seed, devices, least)?.message ?? ''}`)
  }
})

// Without these, the test above would prove nothing.
const protections: [string, Controls, RegExp][] = [
  ['remembering uploads that got no answer', {forgetLost: true}, /lost w/],
  ['remembering uploads that were reported as refused', {forgetChanged: true}, /lost w/],
  ['checking late answers', {oldAnswers: true}, /lost w/],
  ['letting a closed day take in words nobody reports', {noGrowth: true}, /lost a word it had counted/],
]
for (const [what, controls, message] of protections) test('it fails without ' + what, () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const steps = trace(seed, 2, 40), error = fails(seed, 2, steps, controls)
    if (!error) continue
    assert.match(error.message, message)
    assert.equal(fails(seed, 2, steps), undefined)
    return
  }
  assert.fail('No run noticed.')
})
