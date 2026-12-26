// Windows of their own need a flag of Node's, so such tests run in a program.
import { spawn } from 'node:child_process'
import { env, execPath } from 'node:process'
import { fileURLToPath } from 'node:url'

export async function program(file: string, input = '') {
  const child = spawn(execPath, ['--no-warnings', '--experimental-vm-modules', fileURLToPath(new URL(file, import.meta.url)), input], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const read = async (stream: AsyncIterable<Uint8Array>) => {
    let text = ''
    const decoder = new TextDecoder()
    for await (const chunk of stream) text += decoder.decode(chunk, { stream: true })
    return text
  }
  const [output, errors] = await Promise.all([read(child.stdout), read(child.stderr)])
  return { output, errors }
}
