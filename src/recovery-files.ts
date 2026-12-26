import { host, tellHost } from './host.ts'
import { isList, isRecord } from './types.ts'

// iOS can clear a page's storage and kill the page at any moment, so its app
// also keeps each draft as a file. The host must handle these messages in the
// order they arrive: a removal always follows the write it cancels.
// Leave time to write the file, so words are safe within a second.
const INTERVAL = 800
interface File { last: number, timer?: ReturnType<typeof setTimeout> }
const files = new Map<string, File>()
export const hasFiles = host.platform === 'ios'

// build() runs when the file is written, so a delayed write is never stale.
export function keepFile(key: string, build: () => string | undefined, now = false) {
  if (!hasFiles) return
  let file = files.get(key)
  if (!file) files.set(key, file = {last: -Infinity})
  const current = file
  const send = () => {
    clearTimeout(current.timer)
    current.timer = undefined
    const json = build()
    if (json === undefined) return
    current.last = performance.now()
    // Typing carries on whatever happens here. The next edit tries again.
    tellHost({action: 'draft', key, json})?.catch(() => {})
  }
  const wait = current.last + INTERVAL - performance.now()
  if (now || wait <= 0) send()
  else current.timer ??= setTimeout(send, wait)
}
export function removeFile(key: string) {
  const file = files.get(key)
  if (!file) return
  clearTimeout(file.timer)
  files.delete(key)
  tellHost({action: 'draft', key, json: null})?.catch(() => {})
}

// What is left of damaged drafts. They stay on the device.
export const unreadable: string[] = []
// Drafts left by an earlier page. A damaged one never hides the others.
export async function readFiles() {
  const found = new Map<string, Record<string, unknown>>()
  const list = await tellHost({action: 'drafts'})
  if (!isList(list)) return found
  for (const row of list) {
    if (!isRecord(row) || typeof row.key !== 'string' || typeof row.json !== 'string') continue
    let draft: unknown
    try { draft = JSON.parse(row.json) } catch { /* Damaged. */ }
    if (!isRecord(draft) || !row.key.startsWith('draft-')) {
      if (row.json) unreadable.push(row.json)
      continue
    }
    found.set(row.key, draft)
    if (!files.has(row.key)) files.set(row.key, {last: -Infinity})
  }
  return found
}
