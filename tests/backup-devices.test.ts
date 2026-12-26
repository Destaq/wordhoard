// A backup moves between the Mac and the iPhone without changing a document.
// ios/Tests/mac-backup.json was exported by the Mac app 1.0.7, and
// iphone-backup.json by the iPhone app from writing done in it. The writing is
// invented. ios/Tests/BackupTests.swift does the same on the iPhone.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {iso} from '../src/journal.ts'
import {exportBackup, importBatches, previewImport} from '../src/transfer.ts'
import {isList, isRecord} from '../src/types.ts'
import {stores} from './credit-stores.ts'

const sections = {entries:['date'], projects:['id'], dayDrafts:['date', 'projectId', 'chapterId'],
  revisions:['date', 'revision'], projectRevisions:['id', 'revision']} as const

// Every document under its own name, so a difference says which one.
function documents(json: string) {
  const backup: unknown = JSON.parse(json)
  assert.ok(isRecord(backup))
  const {entries, projects, dayDrafts, revisions, projectRevisions, ...settings} = backup, found = new Map<string, unknown>([['settings', settings]])
  for (const [name, rows] of Object.entries({entries, projects, dayDrafts, revisions, projectRevisions})) {
    assert.ok(isList(rows))
    for (const row of rows) {
      assert.ok(isRecord(row))
      const key = [name, ...sections[name as keyof typeof sections].map(field => row[field])].join(' ')
      assert.ok(!found.has(key), key)
      found.set(key, row)
    }
  }
  return found
}

test('a backup from either device comes back the same from both stores', async t => {
  const each = stores(t)
  for (const [file, least] of [['mac-backup.json', 30], ['iphone-backup.json', 34]] as const) {
    const source = await readFile(new URL('../ios/Tests/' + file, import.meta.url), 'utf8'), before = documents(source)
    assert.ok(before.size >= least, `${file}: ${before.size}`)
    await each(async name => {
      for (const batch of importBatches(previewImport(file, source, iso()).submit({today:iso(), goal:750}))) {
        const response = await fetch('/api/import', {method:'POST', body:JSON.stringify(batch)})
        assert.equal(response.status, 200, await response.text())
      }
      const after = documents(exportBackup(await (await fetch('/api/backup', {method:'GET'})).json()))
      assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), name)
      for (const [key, document] of before) assert.deepEqual(after.get(key), document, `${name}, ${file}: ${key}`)
    })
  }
})
