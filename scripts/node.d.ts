// The project has no dependency on @types/node. Only the Node built-ins used
// by the test harness and build script need declarations.
declare module 'node:test' {
  export interface TestContext {
    mock: { timers: { enable(options: {apis: ['Date'], now: Date} | {apis: ['setTimeout']}): void, tick(ms: number): void, setTime(ms: number): void, reset(): void } }
    test(name: string, run: (t: TestContext) => void | Promise<void>): Promise<void>
    test(name: string, options: {todo?: string}, run: (t: TestContext) => void | Promise<void>): Promise<void>
    diagnostic(message: string): void
    skip(message: string): void
    after(cleanup: () => void | Promise<void>): void
  }
  export function test(name: string, run: (t: TestContext) => void | Promise<void>): void
  export function test(name: string, options: {skip: boolean}, run: (t: TestContext) => void | Promise<void>): void
  export default test
}

declare module 'node:assert/strict' {
  interface Assert {
    ok(value: unknown, message?: string): asserts value
    equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T
    strictEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T
    notEqual(actual: unknown, expected: unknown, message?: string): void
    deepEqual(actual: unknown, expected: unknown, message?: string): void
    match(value: string, expected: RegExp, message?: string): void
    doesNotMatch(value: string, expected: RegExp, message?: string): void
    throws(run: () => unknown, expected?: RegExp, message?: string): void
    rejects(promise: Promise<unknown>, expected?: RegExp): Promise<void>
    fail(message: string): never
  }
  const assert: Assert
  export default assert
}

declare module 'node:os' {
  export function tmpdir(): string
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
declare module 'node:url' {
  export function fileURLToPath(url: URL | string): string
}
declare module 'node:fs/promises' {
  export function readFile(path: URL | string, encoding: 'utf8'): Promise<string>
  export function readFile(path: URL | string): Promise<Uint8Array<ArrayBuffer>>
  export function readdir(path: URL | string): Promise<string[]>
  export function writeFile(path: string, data: string): Promise<void>
  export function appendFile(path: string, data: string): Promise<void>
  export function mkdtemp(prefix: string): Promise<string>
  export function rm(path: string, options: {recursive: boolean, force: boolean}): Promise<void>
  export function mkdir(path: string, options: {recursive: true}): Promise<string | undefined>
  export function copyFile(from: string, to: string): Promise<void>
  export function symlink(target: string, path: string, type: 'dir'): Promise<void>
  export function utimes(path: string, atime: number, mtime: number): Promise<void>
}
declare module 'node:process' {
  export const argv: string[]
  export function exit(code: number): never
  export function threadCpuUsage(previous?: {user:number,system:number}): {user:number,system:number}
  export const env: Record<string, string | undefined>
  export const argv: string[]
  export const execPath: string
  export function memoryUsage(): {heapUsed: number}
}
declare module 'node:v8' {
  export function setFlagsFromString(flags: string): void
}
declare module 'node:vm' {
  export function runInNewContext(code: 'gc'): () => void
}
declare module 'node:child_process' {
  export function execFileSync(command: string, args: string[], options: {env?: Record<string, string | undefined>, encoding: 'utf8'}): string
  export function spawnSync(command: string, args: string[], options: {
    env?: Record<string, string | undefined>, encoding: 'utf8'
  }): {
    status: number | null, error?: Error, stdout: string, stderr: string
  }
  export function spawnSync(command: string, args: string[], options: {
    stdio: [number, 'pipe', 'pipe'], encoding: 'utf8', timeout: number, killSignal: string, env: Record<string, string | undefined>
  }): {
    status: number | null, stdout: string, stderr: string, error?: Error
  }
  export function spawnSync(command: string, args: string[], options: {stdio: 'inherit'}): {
    status: number | null, error?: Error
  }
  export interface Readable { pause(): void }
  export interface ChildProcess { stdin: {write(line: string): boolean, end(): void, on(event: 'error', listener: () => void): void}, stdout: Readable, kill(signal?: 'SIGKILL'): boolean }
  export function spawn(command: string, args: string[], options: {
    env: Record<string, string | undefined>
    stdio: ['pipe', 'pipe', 'inherit']
  }): ChildProcess
  export function spawn(command: string, args: string[], options: {
    env: Record<string, string | undefined>
    stdio: ['ignore', 'pipe', 'pipe']
  }): {stdout: AsyncIterable<Uint8Array>, stderr: AsyncIterable<Uint8Array>}
}
declare module 'node:readline' {
  export interface Interface extends AsyncIterable<string> { close(): void }
  export function createInterface(options: {input: import('node:child_process').Readable}): Interface
}
declare module 'node:worker_threads' {
  export class Worker {
    constructor(url: URL)
    postMessage(data: unknown): void
    terminate(): Promise<number>
  }
  export const parentPort: {
    once<T>(event: 'message', listener: (data: T) => void): void
    on<T>(event: 'message', listener: (data: T) => void): void
    postMessage(data: unknown): void
  } | null
}
declare module 'node:events' {
  export function once<T>(source: import('node:worker_threads').Worker, event: 'message'): Promise<[T]>
  export function once(source: import('node:readline').Interface, event: 'line', options?: {signal: AbortSignal}): Promise<[string]>
  export function once(source: import('node:child_process').ChildProcess, event: 'close'): Promise<[number | null, string | null]>
  export function once(source: EventTarget, event: string, options?: {signal: AbortSignal}): Promise<[Event]>
}
declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string)
    exec(sql: string): void
    prepare(sql: string): { all(...values: string[]): object[] }
    close(): void
  }
}
declare module 'node:fs' {
  export function mkdtempSync(prefix: string): string
  export function mkdirSync(path: string, options?: {recursive: true}): void
  export function appendFileSync(path: string, data: string): void
  export function realpathSync(path: string): string
  export function readFileSync(path: URL | string, encoding: 'utf8'): string
  export function readFileSync(path: URL | string): Uint8Array<ArrayBuffer>
  export function writeFileSync(path: string, data: string | Uint8Array): void
  export function openSync(path: string, flags: 'r'): number
  export function closeSync(file: number): void
  export function chmodSync(path: string, mode: number): void
  export function copyFileSync(from: string, to: string): void
  export function cpSync(from: string, to: string, options: {recursive: true}): void
  export function renameSync(from: string, to: string): void
  export function rmSync(path: string, options: {recursive: true, force: true}): void
  export function globSync(patterns: string[]): string[]
  export function existsSync(path: string): boolean
  export function statSync(path: string, options: {throwIfNoEntry: false}): {mtimeMs: number, mode: number, isFile(): boolean} | undefined
}
declare module 'node:zlib' {
  export function gzipSync(data: string | Uint8Array): Uint8Array<ArrayBuffer>
  export function gunzipSync(data: Uint8Array): Uint8Array
  export function inflateSync(data: Uint8Array): Uint8Array
  export function inflateRawSync(data: Uint8Array): Uint8Array
  export function brotliDecompressSync(data: Uint8Array): Uint8Array
}
declare module 'node:crypto' {
  export interface Hash { update(data: string | Uint8Array): Hash, digest(encoding: 'hex'): string }
  export function createHash(algorithm: 'sha256'): Hash
}
declare module 'node:module' {
  export function stripTypeScriptTypes(code: string): string
}
declare module 'node:vm' {
  export type Context = object
  export function createContext(globals: object): Context
  export function runInContext(code: string, context: Context): unknown
  export class Module {
    readonly status: string
    readonly identifier: string
    readonly namespace: object
    link(linker: (name: string, from: Module) => Promise<Module>): Promise<void>
    evaluate(): Promise<void>
  }
  export class SyntheticModule extends Module {
    constructor(names: string[], evaluate: (this: SyntheticModule) => void, options: {context: Context, identifier: string})
    setExport(name: string, value: unknown): void
  }
  export class SourceTextModule extends Module {
    constructor(code: string, options: {context: Context, identifier: string, initializeImportMeta(meta: {url?: string}): void,
      importModuleDynamically(name: string): Promise<Module>})
  }
}
