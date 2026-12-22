import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'

document.body.innerHTML = '<div id="tools"></div><dialog id="modal"></dialog><div id="toast"></div>'
const { $, modal } = await import('../src/ui.ts')
const { setupTools } = await import('../src/tools.ts')

class Context {
  currentTime = 0
  async resume() {}
  async close() {}
  createGain() {
    return {gain:{setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {}}, connect() {}, disconnect() {}}
  }
  createMediaElementSource() { return {connect: (node: GainNode) => node} }
}

const recordings: Recording[] = []
class Recording extends EventTarget {
  duration = 360
  currentTime = 353
  paused = false
  ready = Promise.withResolvers<void>()
  play() {
    recordings.push(this)
    return recordings.length === 2 ? this.ready.promise : Promise.resolve()
  }
  pause() { this.paused = true }
  removeAttribute() {}
  load() {}
}
Object.defineProperty(window, 'AudioContext', {value:Context})
Object.defineProperty(globalThis, 'Audio', {value:Recording})
const dispatch = setupTools({getTotal: () => 0, setPrompt() {}})
const sounds = $<HTMLButtonElement>('[data-action="tool-sounds"]')

async function crossfade() {
  window.dispatchEvent(new window.Event('pagehide'))
  recordings.length = 0
  dispatch('tool-sounds', sounds)
  const piano = $<HTMLButtonElement>('[title="Play Piano"]')
  await dispatch('tool-track', piano)
  assert.equal(sounds.getAttribute('aria-label'), 'Ambient sounds, playing Piano')
  const first = recordings[0]
  assert.ok(first)
  first.dispatchEvent(new Event('timeupdate'))
  const next = recordings[1]
  assert.ok(next)
  return {piano, next}
}

test('an unavailable next recording stops the music and clears the playing indicators', async () => {
  const {piano, next} = await crossfade()
  next.ready.reject(new Error('404'))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(sounds.getAttribute('aria-label'), 'Ambient sounds')
  assert.equal(sounds.classList.contains('tool-active'), false)
  assert.equal(piano.getAttribute('aria-pressed'), 'false')
  assert.ok(recordings.every(track => track.paused))
  assert.match($('#tool-audio-error').textContent, /Piano/)
})

test('a late failure leaves a newer selection alone, which can report its own streaming failure', async t => {
  const {next} = await crossfade()
  await dispatch('tool-track', $<HTMLButtonElement>('[title="Play Lo-fi"]'))
  next.ready.reject(new Error('aborted'))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(sounds.getAttribute('aria-label'), 'Ambient sounds, playing Lo-fi')
  assert.equal($('#tool-audio-error').textContent, '')
  modal.close()
  t.mock.timers.enable({apis:['setTimeout']})
  const current = recordings[2]
  assert.ok(current)
  current.dispatchEvent(new Event('error'))
  assert.equal(sounds.getAttribute('aria-label'), 'Ambient sounds')
  assert.match($('#toast').textContent, /Lo-fi/)
})
