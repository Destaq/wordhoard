import assert from 'node:assert/strict'
import test from 'node:test'
import { countWords as appWordCount } from '../../src/journal.ts'
import { countLabel, pageDate, wordCount } from '../src/writing.ts'

test('local dates have English ordinals without a year', () => {
  assert.equal(pageDate(new Date(2026,11,21)), 'Monday, December 21st')
  for (const [n, suffix] of [[1,'st'],[2,'nd'],[3,'rd'],[4,'th'],[11,'th'],[12,'th'],[13,'th'],[22,'nd'],[23,'rd'],[31,'st']] as const) {
    assert.ok(pageDate(new Date(2026,0,n)).endsWith(n + suffix))
  }
})

test('demo formats word counts', () => {
  assert.equal(countLabel(wordCount('  \n\t')), '0 words')
  assert.equal(countLabel(wordCount('word-hoard')), '1 word')
  assert.equal(countLabel(wordCount("It's   time.\nOne\tmore\u00a0…")), '4 words')
  assert.equal(countLabel(wordCount('page '.repeat(1000))), '1,000 words')
})

test('demo counts words like the app', () => {
  for (const [text, expected] of [
    ['Wait—what?', 2],
    ['… … … … …', 0],
    ["It's time. One more …", 4],
    ["don't rock 'n' roll", 4],
    ['“Don’t,” she said. ‘Wait…’', 4],
    ['42 １２ 3.14', 4],
    ['word-hoard in‐laws non‑fiction', 3],
    ['cafe\u0301—kůň', 2],
  ] as const) {
    assert.equal(wordCount(text), expected, text)
    assert.equal(wordCount(text), appWordCount(text), text)
  }
})
