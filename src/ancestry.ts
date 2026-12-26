// Which version do two devices have in common? A wrong answer here deletes
// text: with too old a base, a paragraph that was cut and put back looks as
// if it had been deleted. When it can't be proved, there is no base, and the
// merge keeps everything from both sides.
import { bodyHash, textHash, type Envelope, type SyncBody, type TrailEntry } from './records.ts'

const keepNewest = 64, keepWriters = 16, keepDays = 40
export const shortWriter = (writer: string) => writer.slice(0, 8)

/** The trail of a new version: the one before it, itself, and a choice of the rest. */
export function nextTrail(before: readonly TrailEntry[], entry: TrailEntry): TrailEntry[] {
  const all = [...before, entry], keep = new Set(all.slice(-keepNewest))
  if (all[0]) keep.add(all[0])
  const writers = new Set<string>(), days = new Set<string>()
  for (const step of all.toReversed()) {
    const [, , , , writer, day] = step
    if (!writers.has(writer) && writers.size < keepWriters) { writers.add(writer); keep.add(step) }
    if (day !== entry[5] && !days.has(day) && days.size < keepDays) { days.add(day); keep.add(step) }
  }
  return all.filter(step => keep.has(step))
}

interface Sender {
  library: string
  writer: string
  from: Envelope['from']
  at: number
  day: string
  batch: string
  newLine: () => string
}
/** The next version of a record, after the one last merged here. */
export function nextVersion(body: SyncBody, base: Envelope | undefined, unanswered: readonly Envelope[],
  { library, writer, from, at, day, batch, newLine }: Sender, more: Pick<Envelope, 'merged' | 'root' | 'group'> = {}): Envelope {
  const n = (base?.n ?? 0) + 1
  // A first upload that got no answer may have arrived. Stay on its line.
  const line = base?.line ?? unanswered.at(-1)?.line ?? newLine()
  const envelope: Envelope = { format: 1, library, line, n, batch, writer, from, at, body,
    trail: nextTrail(base?.trail ?? [], [n, bodyHash(body), textHash(body), batch, shortWriter(writer), day]) }
  const merged = more.merged ?? base?.merged, root = more.root ?? base?.root
  if (merged?.length) envelope.merged = merged.slice(-64)
  if (root) envelope.root = root
  if (more.group) envelope.group = more.group
  return envelope
}

export interface Mine {
  writer: string
  // The names this journal had before it was copied to this device, for as
  // long as it knows nothing newer than it did then.
  was?: readonly string[]
  library: string
  base?: Envelope
  // Every upload of this record that never got a clear answer.
  sent: readonly Envelope[]
  // Is the document here exactly as it was in the base?
  unchanged: boolean
}
export type Ancestry = {
  // otherLine: not versions of our record. The same text may still be known,
  // so textBase can look for it. After none it must not: an older match
  // would delete a paragraph that was put back.
  verdict: 'ignore' | 'otherLibrary' | 'base' | 'none' | 'otherLine'
  base?: Envelope
  // Uploads that may still arrive. All others are settled and can go.
  sent: readonly Envelope[]
}

const at = (trail: readonly TrailEntry[], n: number) => trail.find(step => step[0] === n)
export function ancestry(cloud: Envelope, mine: Mine): Ancestry {
  if (cloud.library !== mine.library) return { verdict: 'otherLibrary', sent: mine.sent }
  const sent = mine.sent.filter(row => row.line === cloud.line)
  let base = mine.base?.line === cloud.line ? mine.base : undefined
  if (!base && !sent.length) return { verdict: 'otherLine', sent: [] }
  if (base && cloud.n < base.n) return { verdict: 'ignore', sent: mine.sent }

  const { trail } = cloud, names = new Set([mine.writer, ...mine.was ?? [], ...sent.map(row => row.writer)].map(shortWriter))
  const own = new Map(trail.filter(step => names.has(step[4])).map(step => [step[4], step]))
  const waiting = sent.filter(row => row.n > cloud.n)
  const none: Ancestry = { verdict: 'none', sent: waiting }
  const isOurs = (step: TrailEntry) => sent.some(row => row.n === step[0] && bodyHash(row.body) === step[1])
  // We made a version that we can't remember, so this journal was put back
  // from an older copy, or copied to another device while the first one went
  // on. What was deleted or put back since is unknown here.
  if ([...own.values()].some(step => step[0] > (base?.n ?? 0) && !isOurs(step))) return base && mine.unchanged ? { verdict: 'base', base, sent: waiting } : none
  const known = base && at(trail, base.n)
  if (known && known[1] !== bodyHash(base?.body as SyncBody)) return none

  const writers = new Set(trail.map(step => step[4])).size
  let accepted: Envelope | undefined, unknown = false
  for (const row of sent) {
    if (row.n > cloud.n) continue
    const step = at(trail, row.n)
    if (step) {
      if (step[1] === bodyHash(row.body) && row.n > (accepted?.n ?? 0)) accepted = row
      continue
    }
    // The newest version of a device is always in the trail. If that isn't this
    // one, it never arrived, or a newer one that is known here did.
    if (!own.has(shortWriter(row.writer)) && writers >= keepWriters) unknown = true
  }
  if (unknown) return none
  if (accepted && accepted.n > (base?.n ?? 0)) base = accepted
  return base ? { verdict: 'base', base, sent: waiting } : none
}

/** True if the texts of these versions, the newest first, were here in another
    order. Something was put back there that was only cut here, or it isn't
    certain, and none of them may be the base. `places` says when a text was
    here, 0 for now: nothing if it never was, an empty list if nobody knows. */
export function reordered(texts: readonly string[], places: (hash: string) => readonly number[] | undefined) {
  let newest: { text: string, place: number | undefined } | undefined
  for (const text of texts) {
    const found = places(text)
    if (!found || text === newest?.text) continue
    if (!newest) newest = { text, place: found.length ? Math.min(...found) : undefined }
    else { const { place } = newest; if (place === undefined || !found.some(n => n > place)) return true }
  }
  return false
}

/** Another line of versions, or none we can follow: look for the same text. */
export function textBase(cloud: Pick<Envelope, 'trail' | 'root'>, find: (hash: string) => SyncBody | undefined) {
  for (const step of [...cloud.trail.toReversed().map(step => step[2]), cloud.root]) {
    const body = step && find(step)
    if (body && 'text' in body && body.text) return body
  }
}

/** iCloud took this upload. A late answer never moves the base backwards. */
export function acceptedBase(base: Envelope | undefined, sent: readonly Envelope[], upload: Pick<Envelope, 'line' | 'n' | 'batch'>) {
  const row = sent.find(row => row.line === upload.line && row.n === upload.n && row.batch === upload.batch)
  return row && (base?.line !== row.line || row.n > base.n) ? row : undefined
}
