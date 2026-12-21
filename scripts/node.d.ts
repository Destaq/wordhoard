// The project has no dependency on @types/node. Only the Node built-ins used
// by the test harness and build script need declarations.
declare module 'node:test' {
  export interface TestContext {
    mock: { timers: { enable(options: {apis: ['Date'], now: Date}): void, tick(ms: number): void } }
    test(name: string, run: (t: TestContext) => void | Promise<void>): Promise<void>
    diagnostic(message: string): void
    after(cleanup: () => void | Promise<void>): void
  }
  export function test(name: string, run: (t: TestContext) => void | Promise<void>): void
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
  export function fileURLToPath(url: URL): string
}
declare module 'node:fs/promises' {
  export function readFile(path: URL, encoding: 'utf8'): Promise<string>
  export function mkdtemp(prefix: string): Promise<string>
  export function rm(path: string, options: {recursive: boolean, force: boolean}): Promise<void>
  export function mkdir(path: string, options: {recursive: true}): Promise<string | undefined>
  export function copyFile(from: string, to: string): Promise<void>
  export function utimes(path: string, atime: number, mtime: number): Promise<void>
}
declare module 'node:process' {
  export function exit(code: number): never
  export const env: Record<string, string | undefined>
}
declare module 'node:child_process' {
  export function spawnSync(command: string, args: string[], options: {
    input: string, encoding: 'utf8', timeout: number, killSignal: string, env: Record<string, string | undefined>
  }): {
    status: number | null, stdout: string, stderr: string, error?: Error
  }
  export function spawnSync(command: string, args: string[], options: {stdio: 'inherit'}): {
    status: number | null, error?: Error
  }
  export interface Readable { pause(): void }
  export interface ChildProcess { stdin: {write(line: string): boolean}, stdout: Readable, kill(): boolean }
  export function spawn(command: string, args: string[], options: {
    env: Record<string, string | undefined>
    stdio: ['pipe', 'pipe', 'inherit']
  }): ChildProcess
}
declare module 'node:readline' {
  export interface Interface extends AsyncIterable<string> { close(): void }
  export function createInterface(options: {input: import('node:child_process').Readable}): Interface
}
declare module 'node:events' {
  export function once(source: import('node:readline').Interface, event: 'line', options?: {signal: AbortSignal}): Promise<[string]>
  export function once(source: import('node:child_process').ChildProcess, event: 'close'): Promise<[number | null, string | null]>
  export function once(source: EventTarget, event: string, options?: {signal: AbortSignal}): Promise<[Event]>
}
declare module 'node:fs' {
  export function globSync(patterns: string[]): string[]
  export function statSync(path: string, options: {throwIfNoEntry: false}): {mtimeMs: number, isFile(): boolean} | undefined
}
