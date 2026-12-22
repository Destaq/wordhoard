import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProjects } from '../src/transfer.ts'

function readTarget(target: unknown) {
  const project = {
    id: 'b6f74076-cc30-45ae-8d35-6c524547faef', title: 'The orchard', kind: 'story',
    archived: false, revision: 1, updatedAt: 0, chapters: [], target,
  }
  return parseProjects('backup.json', JSON.stringify({entries: [], projects: [project]}))[0]?.target
}

test('backup import preserves optional targets and real calendar dates', () => {
  assert.equal(readTarget(undefined), undefined)
  const short = {words: 1, mode: 'atLeast'}
  assert.deepEqual(readTarget(short), short)
  for (const deadline of ['0001-01-01', '2024-02-29', '9999-12-31']) {
    const target = {words: 10_000_000, mode: 'atMost', deadline}
    assert.deepEqual(readTarget({...target, unused: 'ignored'}), target)
  }
})

test('bad targets abort import before the project reaches either store', () => {
  const goal = {words: 120000, mode: 'atLeast'}
  for (const target of [
    null, [], {}, {words: 200}, {mode: 'atMost'}, {...goal, mode: 'exact'},
    ...[0, -1, 1.5, 10_000_001, '100', true, null].map(words => ({...goal, words})),
    ...['', '2025-02-29', '0000-01-01', '2025-1-1', '2025-13-01', null, 1].map(deadline => ({...goal, deadline})),
  ]) assert.throws(() => readTarget(target), /target/i)
})
