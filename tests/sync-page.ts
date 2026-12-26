// The page's part in a sync, without a page: fetch what waits, merge it with
// the app's own code, and hand the result to the store.
import { MergeFailure } from '../src/combine.ts'
import type { DeviceKind } from '../src/records.ts'
import { mergeWork, tryMerge, type Applied, type Work } from '../src/sync-work.ts'
import type { Entry, Project } from '../src/types.ts'

export type { Applied, Work }

export interface Reply<Body = Record<string, unknown>> { status: number, body: Body }
export type Send = (method: string, path: string, body?: unknown) => Promise<Reply>
export async function readAll(send: Send) {
  const [entries, projects] = [await send('GET', '/api/entries'), await send('GET', '/api/projects')]
  return { entries: entries.body.entries as Entry[], projects: projects.body.projects as Project[] }
}

export interface Tamper { entries: Entry[], projects: Project[] }
/** What the page would send for the work it was given. */
export async function mergedWork(send: Send, from: DeviceKind, change?: (body: Tamper) => void) {
  const work = (await send('GET', '/api/sync/work')).body as unknown as Work, { entries, projects } = await readAll(send)
  const result = mergeWork(work, entries, projects, from)
  change?.(result)
  return result
}

/** `change` can throw, like code of the page that can't cope with a document. */
export async function mergePage(send: Send, from: DeviceKind, change?: (body: Tamper) => void) {
  const work = (await send('GET', '/api/sync/work')).body as unknown as Work, { entries, projects } = await readAll(send)
  let body = tryMerge(work, entries, projects, from)
  if (!('failed' in body)) try { change?.(body) } catch (error) {
    body = { id: work.id, names: body.names, failed: error instanceof MergeFailure ? error.names : [] }
  }
  if (!body.names.length) return { answer: 'busy', body, reply: undefined }
  const reply = await send('PUT', '/api/sync/apply', body)
  return { answer: reply.status === 200 ? 'applied' : reply.status === 422 ? String(reply.body.reason) : 'busy', body, reply }
}
