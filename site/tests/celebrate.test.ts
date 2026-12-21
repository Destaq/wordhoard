import assert from 'node:assert/strict'
import test from 'node:test'

test('both badge images load before anyone types or clicks', async t => {
  const requests: string[] = []
  class Image {
    set src(url: string) { requests.push(url) }
  }
  Object.defineProperty(globalThis, 'Image', {value: Image, configurable: true})
  t.after(() => { Reflect.deleteProperty(globalThis, 'Image') })

  await import('../src/celebrate.ts')
  assert.deepEqual(requests.sort(), ['assets/badges/nest.webp', 'assets/badges/robin.webp'])
})
