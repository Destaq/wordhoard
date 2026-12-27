// Devices for the sync tests: programs that take a journal, a clock file and
// a pretend iCloud, and answer one JSON request per line. The Swift one comes
// from desktop/build.sh --test. Nothing here depends on its language.
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { DeviceKind } from '../src/records.ts'
import { mergePage, type Reply, type Tamper } from './sync-page.ts'

export const program = env.SYNC_DEVICE ?? fileURLToPath(new URL('../desktop/build/tests', import.meta.url))
// Needs desktop/build.sh --test first, like tests/test_native_store.py.
export const skip = !existsSync(program)

// Some devices with an earlier version, from a checkout of it with node_modules
// and its own desktop/build.sh --test. By default the Mac is the old one:
//   SYNC_OLD=/full/path/to/it SYNC_OLD_ON=iphone,ipad SYNC_RUNS=100 node --test tests/sync-store-random.test.ts
export const older = env.SYNC_OLD
export const { mergePage: olderPage } = (older ? await import('file://' + older + '/tests/sync-page.ts') : { mergePage }) as { mergePage: typeof mergePage }
const isOlder = (kind: DeviceKind) => !!older && (env.SYNC_OLD_ON ?? 'mac').split(',').includes(kind)

/** A journal as it is now. Node 25 doesn't copy a folder's permissions, and the app opens only a private one. */
export function copyHome(from: string, to: string) {
  cpSync(from, to, { recursive: true })
  chmodSync(to, 0o700)
}

/** In one step. A device that reads meanwhile finds the old file or the new one, never half of it. */
export function replace(file: string, value: unknown) {
  writeFileSync(file + '.new', JSON.stringify(value))
  renameSync(file + '.new', file)
}

export function world(t: Pick<TestContext, 'after'>) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'wordhoard-sync-'))), devices: SyncDevice[] = []
  t.after(async () => {
    for (const device of devices) await device.stop()
    rmSync(folder, { recursive: true, force: true })
  })
  mkdirSync(join(folder, 'public'))
  const cloud = join(folder, 'cloud')
  mkdirSync(cloud)
  const write = (name: string, value: unknown) => replace(join(cloud, name + '.json'), value)
  write('cloud', { format: 1, seq: 0, account: 'a1', zone: null, records: {} })
  return {
    folder, cloud, write,
    keep(device: SyncDevice) { devices.push(device) },
    device(name: string, kind: DeviceKind, now: string, zone = 'UTC') {
      const device = new SyncDevice(folder, name, kind, now, zone)
      devices.push(device)
      return device
    },
  }
}

// node:readline would end a line at U+2028 as well.
async function* lines(output: AsyncIterable<Uint8Array | string>) {
  const decoder = new TextDecoder()
  let rest: string[] = []
  for await (const chunk of output) {
    const [first = '', ...more] = (typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })).split('\n')
    rest.push(first)
    for (const next of more) {
      yield rest.join('')
      rest = [next]
    }
  }
}

export class SyncDevice {
  child: ChildProcess | undefined
  lines: AsyncIterator<string> | undefined
  over: Promise<unknown> = Promise.resolve()
  merges = 0
  // Lets a test change or watch what the page is about to send.
  tamper: ((body: Tamper) => void) | undefined
  onMerge: (() => Promise<void> | void) | undefined
  readonly home: string
  readonly clock: string
  readonly folder: string
  readonly name: string
  readonly kind: DeviceKind
  readonly writer = crypto.randomUUID()
  // The program and what comes after the journal's folder. tests/icloud-trial.ts has its own.
  program = program
  combines = mergePage
  args: string[]
  zone: string
  now: number
  constructor(folder: string, name: string, kind: DeviceKind, now: string, zone: string) {
    this.folder = folder
    this.name = name
    this.kind = kind
    if (older && isOlder(kind)) {
      this.program = join(older, 'desktop/build/tests')
      this.combines = olderPage
    }
    this.home = join(folder, name)
    this.clock = join(folder, name + '.clock.json')
    this.args = ['--clock', this.clock, '--fake-cloud', join(folder, 'cloud'), '--device', name]
    this.zone = zone
    this.now = Date.parse(now)
    this.move(this.now)
  }
  move(now: number | string, zone = this.zone) {
    this.now = typeof now === 'string' ? Date.parse(now) : now
    this.zone = zone
    replace(this.clock, { now: this.now, zone })
  }
  start() {
    if (this.child) return
    const child = this.child = spawn(this.program, ['--serve-stdio', this.home, ...this.args],
      { env, stdio: ['pipe', 'pipe', 'inherit'] })
    child.stdin.on('error', () => {})
    this.lines = lines(child.stdout as unknown as AsyncIterable<Uint8Array>)
    this.over = once(child, 'close')
  }
  async stop() {
    this.child?.stdin.end()
    await this.over
    this.child = undefined
  }
  /** One answer, or undefined if the program ended on the way. */
  async exchange(request: unknown): Promise<Reply | undefined> {
    this.start()
    this.child?.stdin.write(JSON.stringify(request) + '\n')
    for (;;) {
      const line = await this.lines?.next()
      if (!line || line.done) {
        await this.over
        this.child = undefined
        return
      }
      const reply = JSON.parse(line.value) as Reply & { ask?: string }
      if (reply.ask !== 'merge') return reply
      this.merges++
      await this.onMerge?.()
      let answer: string
      try { ({ answer } = await this.combines(this.send, this.kind, this.tamper)) }
      catch (error) {
        if (!this.child) return
        throw error
      }
      if (!this.child) return
      this.child.stdin.write(JSON.stringify({ answer }) + '\n')
    }
  }
  send = async (method: string, path: string, body: unknown = null): Promise<Reply> => {
    const reply = await this.exchange({ method, path, body })
    if (!reply) throw Error(this.name + ' stopped')
    return reply
  }
  /** All the text of pages and chapters on this device, combined or still waiting. */
  holds() {
    const db = new DatabaseSync(join(this.home, 'journal.sqlite3')), found: string[] = []
    try {
      for (const sql of ['SELECT body AS json FROM entries', 'SELECT body AS json FROM projects',
        ...['sync_inbox', 'sync_import'].map(t => `SELECT envelope AS json FROM ${t} WHERE envelope<>'' AND (name LIKE 'day.%' OR name LIKE 'chapter.%')`)])
        for (const row of db.prepare(sql).all() as { json: string }[]) found.push(row.json)
    } finally { db.close() }
    return found.join('\n')
  }
  /** Something only the tests can ask for. */
  async ask(sync: string, more: object = {}) {
    const reply = await this.exchange({ sync, ...more })
    if (reply && reply.status !== 200) throw Error(`${this.name} ${sync}: ${JSON.stringify(reply.body)}`)
    return reply?.body as unknown
  }
  async turnOn() {
    await this.ask('turnOn', { writer: this.writer })
    await this.ask('place', { place: this.kind })
  }
  async run(reason = 'timer') { return await this.ask('run', { reason }) as { state: string, retry: number | null } | undefined }
}
