import test from 'node:test'
import assert from 'node:assert/strict'
import {spliceRange} from '../src/origins.ts'
import {sameEnds} from '../src/same-ends.ts'

test('two versions of a long text are compared exactly, wherever the slices end', () => {
  // Compare every character, as before.
  function byCharacter(old: string, text: string) {
    let head = 0, tail = 0
    const limit = Math.min(old.length, text.length)
    while (head < limit && old[head] === text[head]) head++
    while (tail < limit - head && old[old.length - 1 - tail] === text[text.length - 1 - tail]) tail++
    return {head, tail}
  }
  // The same letter everywhere makes the ends overlap. In the other text
  // every part differs, with letters that take two characters.
  const same = 'a'.repeat(20_000), prose = Array.from({length:2500}, (_, i) => 'Rain ' + i + '🌙').join(' ')
  for (const old of [same, prose]) for (const size of [0, 1, 4095, 4096, 4097, 8191, 8192, 8193, 12_288, 16_385]) {
    const base = old.slice(0, size)
    for (const at of [0, 1, 4095, 4096, 4097, 8192, size - 4096, size - 1, size]) for (const cut of [0, 1, 2, 4096]) for (const typed of ['', 'a', '🐑', '\n\n', same]) {
      if (at < 0 || at > size) continue
      const text = base.slice(0, at) + typed + base.slice(at + cut)
      const expected = byCharacter(base, text), result = sameEnds(base, text)
      assert.ok(result.head === expected.head && result.tail === expected.tail, [size, at, cut, typed.length].join())
    }
  }
  assert.deepEqual(spliceRange('🌙', '🌚'), {start:0, end:2, after:2})
})
