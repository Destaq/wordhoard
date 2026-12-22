import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { zip } from '../src/zip.ts'

function unzip(input: Uint8Array): unknown {
  // zipfile checks each entry's CRC and local header when reading it.
  const result = spawnSync('python3', ['-c', `
import io, json, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    print(json.dumps({name: archive.read(name).decode('utf-8') for name in archive.namelist()}))
`], {input, encoding: 'utf8'})
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

test('Python reads stored ZIP entries with Unicode, empty data and 32-bit offsets', () => {
  const parts = {
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': '“Živá voda” 🌊\n'.repeat(5000),
    'část/見出し.xml': 'Москва',
    'empty': '',
  }
  assert.deepEqual(unzip(zip(parts)), parts)
  assert.deepEqual(unzip(zip({})), {})
})

test('ZIP name length is limited in UTF-8 bytes', () => {
  assert.throws(() => zip({['é'.repeat(32768)]: ''}), /file name/)
})
