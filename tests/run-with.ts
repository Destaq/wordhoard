import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'

// Run a program that reads all of its input. On macOS the pipe spawnSync makes for
// `input` sometimes never ends: about 1 in 100 programs waited forever. A file always ends.
export function runWith(input: string | Uint8Array, command: string, args: string[], more: Record<string, string> = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'wordhoard-input-')), path = join(folder, 'input')
  try {
    writeFileSync(path, input)
    const file = openSync(path, 'r')
    try {
      return spawnSync(command, args, {
        stdio: [file, 'pipe', 'pipe'], encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', env: {...env, ...more}
      })
    } finally { closeSync(file) }
  } finally { rmSync(folder, {recursive: true, force: true}) }
}
