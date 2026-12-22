// Endless ambience from a few short recordings.
//
// Each recording is a take of 30 s or more. Playing one on a loop is easy to
// hear, so the player keeps cutting overlapping passages of random length
// from random points in random takes and joins them with slow equal-power
// crossfades. The result has no audible loop point and never repeats.

const FADE = 4            // seconds of crossfade between passages
const SHORTEST = 13       // seconds, passage length range
const LONGEST = 24
const AHEAD = 30          // seconds of audio kept scheduled, so a throttled timer can't cause a gap

const curve = (shape: (x: number) => number) => Float32Array.from({length: 64}, (_, i) => shape(i / 63 * Math.PI / 2))
const FADE_IN = curve(Math.sin), FADE_OUT = curve(Math.cos)
// Replaying a sound reuses its encoded bytes.
const cache = new Map<string, Promise<ArrayBuffer>>()

async function decode(ctx: AudioContext, url: string) {
  let bytes = cache.get(url)
  if (!bytes) {
    bytes = fetch(url).then(r => {
      if (!r.ok) throw new Error('Could not load ' + url)
      return r.arrayBuffer()
    })
    cache.set(url, bytes)
  }
  try {
    // decodeAudioData detaches its buffer, so give it a copy.
    return await ctx.decodeAudioData((await bytes).slice(0))
  } catch (error) {
    cache.delete(url)
    throw error
  }
}

// Slider position (0–1) to gain, roughly even in loudness across the range.
export const level = (v: number) => Math.pow(Math.max(0, Math.min(1, v)), 1.7) * 1.6

export interface Player {
  start(): void | Promise<void>
  stop(): void
  setVolume(value: number): void
}

export function createRecording(urls: string[]): (ctx: AudioContext) => Player {
  return ctx => {
    const out = ctx.createGain()
    out.gain.value = 0
    out.connect(ctx.destination)
    const playing = new Set<AudioBufferSourceNode>()
    let buffers: AudioBuffer[] = [], ready: Promise<AudioBuffer[]> | null = null
    let timer = 0, at = 0, last = -1, stopped = false, volume = 0.3

    function passage() {
      let k = Math.floor(Math.random() * buffers.length)
      if (buffers.length > 1 && k === last) k = (k + 1 + Math.floor(Math.random() * (buffers.length - 1))) % buffers.length
      last = k
      const buffer = buffers[k]
      if (!buffer) throw new Error('No recording available')
      const length = Math.min(buffer.duration, SHORTEST + Math.random() * (LONGEST - SHORTEST))
      const offset = Math.random() * Math.max(0, buffer.duration - length)
      const source = ctx.createBufferSource()
      const gain = ctx.createGain()
      source.buffer = buffer
      gain.gain.value = 0
      source.connect(gain).connect(out)
      gain.gain.setValueCurveAtTime(FADE_IN, at, FADE)
      gain.gain.setValueCurveAtTime(FADE_OUT, at + length - FADE, FADE)
      source.start(at, offset, length)
      source.onended = () => { playing.delete(source); gain.disconnect() }
      playing.add(source)
      at += length - FADE
    }
    function schedule() {
      if (stopped) return
      if (at < ctx.currentTime) at = ctx.currentTime + 0.05
      while (at < ctx.currentTime + AHEAD) passage()
    }

    return {
      async start() {
        ready ??= Promise.all(urls.map(url => decode(ctx, url)))
        buffers = (await ready).filter(b => b.duration > 2 * FADE + 1)
        if (stopped || !buffers.length) return
        at = ctx.currentTime + 0.05
        schedule()
        timer = setInterval(schedule, 5000)
        out.gain.setTargetAtTime(level(volume), ctx.currentTime, 0.8)
      },
      stop() {
        stopped = true
        clearInterval(timer)
        for (const source of playing) try { source.stop() } catch {}
        playing.clear()
        out.disconnect()
      },
      setVolume(v) {
        volume = v
        if (buffers.length) out.gain.setTargetAtTime(level(v), ctx.currentTime, 0.15)
      },
    }
  }
}

// Long music tracks stream from disk instead of being decoded into memory
// (six minutes of audio would take about 125 MB). Tracks play whole, in a
// shuffled order, with a slow crossfade from each into the next.
const MUSIC_FADE = 8

export function createPlaylist(urls: string[]): (ctx: AudioContext, onFailure: () => void) => Player {
  return (ctx, onFailure) => {
    const out = ctx.createGain()
    out.gain.value = 0
    out.connect(ctx.destination)
    const playing = new Set<{audio: HTMLAudioElement, gain: GainNode}>()
    let volume = 0.3, stopped = false, order: string[] = [], next = 0

    function pick() {
      if (next >= order.length) {
        const last = order.at(-1)
        order = [...urls].sort(() => Math.random() - 0.5)
        if (order.length > 1 && order[0] === last) order.push(...order.splice(0, 1))
        next = 0
      }
      return order[next++]
    }
    async function play(fade: number) {
      if (stopped) return
      const audio = new Audio(pick())
      audio.preload = 'auto'
      const gain = ctx.createGain()
      gain.gain.value = 0
      ctx.createMediaElementSource(audio).connect(gain).connect(out)
      const track = {audio, gain, handedOff: false}
      playing.add(track)
      audio.addEventListener('timeupdate', () => {
        if (stopped || track.handedOff || !(audio.duration - audio.currentTime < MUSIC_FADE)) return
        track.handedOff = true
        const now = ctx.currentTime
        gain.gain.setValueAtTime(gain.gain.value, now)
        gain.gain.linearRampToValueAtTime(0, now + MUSIC_FADE)
        play(MUSIC_FADE).catch(onFailure)
      })
      audio.addEventListener('ended', () => { audio.pause(); gain.disconnect(); playing.delete(track) })
      await audio.play()
      if (stopped) return
      // A stream can fail after play() resolves. Ignore a retiring track
      // once its successor has taken over.
      audio.addEventListener('error', () => {
        if (!track.handedOff && playing.has(track)) onFailure()
      })
      const now = ctx.currentTime
      gain.gain.setValueAtTime(0, now)
      gain.gain.linearRampToValueAtTime(1, now + fade)
    }

    return {
      async start() {
        out.gain.setTargetAtTime(level(volume), ctx.currentTime, 0.8)
        await play(2)
      },
      stop() {
        stopped = true
        for (const {audio, gain} of playing) { audio.pause(); audio.removeAttribute('src'); audio.load(); gain.disconnect() }
        playing.clear()
        out.disconnect()
      },
      setVolume(v) {
        volume = v
        out.gain.setTargetAtTime(level(v), ctx.currentTime, 0.15)
      },
    }
  }
}
