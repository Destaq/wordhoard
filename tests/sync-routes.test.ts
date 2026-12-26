// The two versions behind “Read both”, and the page that waits for its day.
// Needs desktop/build.sh --test first, like tests/sync-store.test.ts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { skip } from './sync-devices.ts'
import { mergedWork } from './sync-page.ts'
import { bookID, pair, uuid } from './sync-writer.ts'

const ten = '2027-01-10', name = 'day.' + ten
type Body = { text?: string, title?: string } | undefined
interface Versions { name: string, here: Body, cloud: Body }

test('both versions can be read while they wait', { skip }, async t => {
  const { place, mac, phone } = await pair(t, async mac => {
    await mac.page(ten, () => 'The train was late.')
    await mac.addChapters(ten, ['The bus was late.'])
  })
  const read = async (name: string) => {
    const reply = await phone.device.send('GET', '/api/sync/versions/' + name)
    assert.equal(reply.status, 200)
    return reply.body as unknown as Versions
  }
  await mac.page(ten, () => 'The night train was late.')
  await phone.page(ten, () => 'The train never came.')
  await mac.sync()
  // Fetched, and refused by the check here. Neither side changes.
  const { records } = JSON.parse(readFileSync(join(place.cloud, 'cloud.json'), 'utf8')) as { records: Record<string, object> }
  await phone.device.ask('receive', { token: 'later', items: Object.entries(records).map(([name, record]) => ({ name, ...record })) })
  const body = await mergedWork(phone.device.send, 'iphone')
  for (const page of body.entries) Object.assign(page, { text: 'The night train was late.', origins: [[0, 25, 'pasted']], ids: undefined, tokens: '' })
  assert.equal((await phone.device.send('PUT', '/api/sync/apply', body)).status, 422)
  const both = await read(name)
  assert.deepEqual([both.here?.text, both.cloud?.text], ['The train never came.', 'The night train was late.'])
  // Nothing waits for the book, so there is only the one here.
  const book = await read('book.' + bookID)
  assert.ok(book.here && !book.cloud)
  assert.deepEqual(await read('chapter.' + uuid(99)), { name: 'chapter.' + uuid(99) })
  for (const wrong of ['day.2027', 'part.' + ten, 'day.' + ten + '/x', '', 'book.' + ten]) {
    assert.equal((await phone.device.send('GET', '/api/sync/versions/' + wrong)).status, 404, wrong)
  }
  // Reading changes nothing.
  assert.equal(await phone.text(ten), 'The train never came.')
})

test('a page that waits for its day is in the status', { skip }, async t => {
  const { mac, phone } = await pair(t, async mac => { await mac.page(ten, () => 'Rain.') })
  const far = '2027-12-24', status = async () => (await phone.device.send('GET', '/api/sync/status')).body
  mac.device.move(far + 'T10:00:00Z')
  await mac.page(far, () => 'From a wrong clock.')
  await mac.sync()
  await phone.device.run()
  assert.equal((await status()).later, undefined)
  assert.equal(((await status()).question as { date?: string } | undefined)?.date, far)
  await phone.device.send('PUT', '/api/sync/apply', { answers: { wait: far } })
  await phone.device.run()
  assert.equal((await status()).later, far)
  assert.equal((await status()).question, undefined)
})
