import assert from 'node:assert/strict'
import test from 'node:test'
import { plan, type Perch, type Step } from '../src/robin.ts'

// A small seeded generator, so each run plans the same bursts.
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function run(min: number, bursts: number, seed = 1) {
  const random = seeded(seed)
  let perch: Perch = {x: 0, facing: 1}
  const all: Step[][] = []
  for (let i = 0; i < bursts; i++) {
    const next = plan(perch, min, 100, random)
    all.push(next.steps)
    perch = next.perch
  }
  return {all, perch}
}

test('the robin never leaves the edge of the sheet', () => {
  for (const step of run(-400, 500).all.flat()) {
    if (step.kind === 'hop') assert.ok(step.x <= 0 && step.x >= -400, `landed at ${step.x}`)
  }
})

test('the robin hops both ways, turns, glances and pecks', () => {
  const steps = run(-400, 300).all.flat()
  const hops = steps.filter(step => step.kind === 'hop')
  assert.ok(steps.some(step => step.kind === 'turn' && step.facing === -1))
  assert.ok(steps.some(step => step.kind === 'turn' && step.facing === 1))
  assert.ok(steps.some(step => step.kind === 'peck'))
  assert.ok(new Set(hops.map(step => Math.round(step.lift))).size > 10, 'hop heights vary')
})

test('runs of hops vary in length', () => {
  const counts = new Set(run(-400, 300).all.map(steps => steps.filter(step => step.kind === 'hop').length))
  for (const n of [0, 1, 2, 3]) assert.ok(counts.has(n), `no burst with ${n} hops`)
})

test('the plan ends where its last step leaves the robin', () => {
  const random = seeded(7)
  let perch: Perch = {x: 0, facing: 1}
  for (let i = 0; i < 200; i++) {
    const next = plan(perch, -300, 100, random)
    let {x, facing} = perch
    for (const step of next.steps) {
      if (step.kind === 'hop') x = step.x
      if (step.kind === 'turn') facing = step.facing
    }
    assert.deepEqual(next.perch, {x, facing})
    perch = next.perch
  }
})

test('with no room to travel it hops on the spot', () => {
  for (const step of run(0, 100).all.flat()) if (step.kind === 'hop') assert.equal(step.x, 0)
})
