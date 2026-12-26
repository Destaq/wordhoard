// One stretch of random writing on the live page:
//   node --experimental-vm-modules tests/live-run.ts '{"from":1,"runs":5,"devices":2,"length":60}'
// or one written down: '{"devices":2,"seed":7,"steps":[[0,"type",1,2,3]]}'
import { argv, env, exit } from 'node:process'
import { People, protections, trace, type Step } from './live-devices.ts'
import { world } from './sync-devices.ts'

export interface Job {
  from?: number, runs?: number, devices: number, length?: number, seed?: number, steps?: Step[], shrink?: boolean, seconds?: number
  // Take out one of the protections, and stop at the first run that notices.
  without?: string
}

async function play(job: Job, seed: number, steps: readonly Step[]) {
  const ends: (() => void | Promise<void>)[] = [], people = new People(world({ after: end => { ends.push(end) } }), seed, job.devices, protections[job.without ?? '']?.patch)
  let bell: number | undefined
  try {
    // One step that waits for ever must not hold up the others.
    const late = new Promise<never>((_, reject) => { bell = setTimeout(() => reject(Error('never ended\n' + people.log.slice(-20).join(', '))), Number(env.LIVE_BELL ?? 120) * 1000) })
    await Promise.race([people.start().then(() => people.play(steps)), late])
    if (env.LIVE_LOG) console.error(people.log.join(', '), people.counts, people.oracle.serial)
  } finally {
    clearTimeout(bell)
    for (const device of people.devices) await device.kill()
    for (const end of ends) await end()
  }
}
async function failure(job: Job, seed: number, steps: readonly Step[]) {
  try { await play(job, seed, steps) } catch (error) { return error instanceof Error ? error : Error(String(error)) }
}

// Another fault on the way would lead somewhere else.
const kind = ({ message }: Error) => (message.split('\n')[0] ?? '').replace(/w?\d+|\[.*/g, '')

async function run(job: Job) {
  const { devices, from = 1, runs = 1, length = 60, seconds = Infinity } = job, began = performance.now()
  const noticed = ({ message }: Error) => protections[job.without ?? '']?.message.test(message) ? message.split('\n')[0]?.slice(0, 200) : undefined
  if (job.steps) {
    const error = await failure(job, job.seed ?? 1, job.steps)
    if (error && noticed(error)) return { devices, done: 1, failed: 1, noticed: noticed(error) }
    if (error) console.error(error)
    return { devices, done: 1, failed: error ? 1 : 0 }
  }
  let done = 0, failed = 0
  for (let seed = from; seed < from + runs && performance.now() - began < seconds * 1000; seed++) {
    let steps = trace(seed, devices, length), error = await failure(job, seed, steps)
    done++
    if (!error) continue
    if (job.without) {
      if (noticed(error)) return { devices, from, done, failed: 1, noticed: noticed(error) }
      continue
    }
    failed++
    console.error(`seed ${seed}, ${devices} devices: ${error.message}\n${String(error.cause instanceof Error ? error.cause.stack : '').split('\n').filter(l => l.includes('/tests/') || l.includes('/src/')).slice(0, 8).join('\n')}`)
    if (job.shrink === false) continue
    // Drop pieces, then single steps, for as long as something still goes wrong.
    for (let n = Math.ceil(steps.length / 2); n; n = Math.floor(n / 2)) for (let i = 0; i < steps.length;) {
      const less = steps.toSpliced(i, n), next = await failure(job, seed, less)
      if (next && kind(next) === kind(error)) { steps = less; error = next } else i += n
    }
    console.error(`shrunk: ${JSON.stringify({ devices, seed, steps })}\n${error.message}`)
  }
  return { devices, from, done, failed }
}

if (argv[1]?.endsWith('live-run.ts')) {
  const result = await run(JSON.parse(argv[2] ?? '{"devices":2}') as Job)
  console.log(JSON.stringify(result))
  exit(result.failed && !result.noticed ? 1 : 0)
}
