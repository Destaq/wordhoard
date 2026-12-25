import test from 'node:test'
import assert from 'node:assert/strict'
import { count, csvLine, lastSaved, report, type Release } from '../scripts/downloads.ts'

const release = (tag_name: string, ...files: [string, number, string?][]): Release =>
  ({tag_name, assets: files.map(([name, download_count, digest = 'sha256:a']) => ({name, download_count, digest}))})
const counts = [
  release('v1.0.9', ['Wordhoard-update.dmg', 7], ['Wordhoard.dmg', 5]),
  release('v1.0.8', ['Wordhoard.dmg', 20], ['Wordhoard-update.dmg', 1]),
  release('v1.0.6', ['Wordhoard.dmg', 11]),
  release('v1.0.0', ['Wordhoard.zip', 3]),
].map(count)

test('counts new downloads and updates apart', () => {
  assert.deepEqual(counts.map(item => [item.fresh, item.updates]), [[5, 7], [20, 1], [11, null], [3, null]])
  assert.deepEqual(count(release('v2')), {tag: 'v2', fresh: 0, updates: null, same: true})
  const lines = report(counts).split('\n')
  assert.match(lines[1]!, /^v1\.0\.9 +5 +7 +12$/)
  assert.match(lines[3]!, /^v1\.0\.6 +11 +- +11$/)
  assert.match(lines[5]!, /^All +39 +8 +47$/)
  assert.match(report(counts), /New for v1\.0\.8 includes updates/)
  assert.doesNotMatch(report(counts.slice(2)), /New for/)
  assert.match(report(counts.slice(2)), /^All +14 +- +14$/m)
})

test('compares with the last saved line', () => {
  const visits = {stars: 3, views: {count: 9, uniques: 4},
    referrers: [{referrer: 'a.example', uniques: 2}, {referrer: 'say "hi", b', uniques: 1}]}
  const line = csvLine('2026-12-24', counts.slice(1), visits)
  assert.equal(line, '2026-12-24,34,1,3,9,4,v1.0.8:20+1 v1.0.6:11 v1.0.0:3,"a.example:2; say ""hi"", b:1"\n')
  assert.equal(csvLine('2026-12-24', counts.slice(2), {}), '2026-12-24,14,0,,,,v1.0.6:11 v1.0.0:3,""\n')

  const saved = lastSaved('date,new\n2026-12-23,1,0,,,,v1.0.6:1,""\n' + line)
  assert.deepEqual(saved, {date: '2026-12-24', files: new Map([['v1.0.8', [20, 1]], ['v1.0.6', [11]], ['v1.0.0', [3]]])})
  const lines = report(counts, saved).split('\n')
  assert.match(lines[0]!, /Since 2026-12-24$/)
  assert.match(lines[1]!, /\+12$/)
  assert.match(lines[2]!, /\+0$/)
  assert.match(lines[5]!, /\+12$/)
  assert.equal(lastSaved(''), undefined)
  assert.equal(lastSaved('date,new,updates\n'), undefined)
})

test('counts new downloads after a release is removed or a file is replaced', () => {
  const saved = lastSaved(csvLine('2026-12-24', counts, {}))
  const now = [
    release('v1.0.9', ['Wordhoard-update.dmg', 9], ['Wordhoard.dmg', 2]),
    release('v1.0.6', ['Wordhoard.dmg', 12]),
    release('v1.0.0', ['Wordhoard.zip', 3]),
  ].map(count)
  const lines = report(now, saved).split('\n')
  assert.match(lines[1]!, /\+4$/)
  assert.match(lines[2]!, /\+1$/)
  assert.match(lines[3]!, /\+0$/)
  assert.match(lines[4]!, /^All +17 +9 +26 +\+5$/)
  assert.match(lines.join('\n'), /no longer counts 26 earlier downloads/)
  assert.doesNotMatch(report(counts, saved), /no longer counts/)
})

test('warns when the two files of a release differ', () => {
  assert.doesNotMatch(report(counts), /WARNING/)
  const wrong = count(release('v1.0.9', ['Wordhoard.dmg', 1], ['Wordhoard-update.dmg', 1, 'sha256:b']))
  assert.match(report([wrong]), /WARNING: the two files of v1\.0\.9/)
  assert.ok(!count(release('v1.0.9', ['Wordhoard-update.dmg', 1])).same)
})
