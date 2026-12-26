// The page's part in a sync, without the page: merge what waits with the
// writing that is open here, and fit in what was typed in the meantime.
import { attempts, combine, MergeFailure, type Arrival } from './combine.ts'
import { hash } from './hash.ts'
import { blankEntry, handOver, recordEdit, recordManuscriptEdit, syncEntry, syncProject, trackProjects } from './journal.ts'
import { commonLines, linesOf, mergeText, restoreSecond, type Note } from './merge.ts'
import { bookBody, bookdayDrafts, chapterBody, dayBody, isBook, isChapter, isDay, nameOf, type BookBody, type ChapterBody, type DeviceKind,
  type Envelope, type Pair, type SyncBody } from './records.ts'
import type { Chapter, DayDraft, Earned, Entry, Project } from './types.ts'

export interface WorkItem { name: string, cloud: Envelope, base?: SyncBody, ancestry: 'base' | 'none', local?: SyncBody, revision?: number, keep?: boolean }
/** What GET /api/sync/work answers. */
export interface Work { id: string, today: string, items: WorkItem[], more: boolean, pairs: Record<string, Pair[]>, gone: ChapterBody[], first?: boolean }
/** What PUT /api/sync/apply takes. */
export interface MergedWork {
  id: string, names: string[], entries: Entry[], projects: Project[], gone: ChapterBody[], dayDrafts: DayDraft[],
  pairs: Record<string, Pair[]>, notes: Note[], answers: Record<string, string>
}
/** What it takes instead when the page couldn't merge some of them. */
export interface FailedWork { id: string, names: string[], failed: string[] }
/** What it answers: every document that changed on the way, closed days too. */
export interface Applied { names: string[], entries: Entry[], projects: Project[], settings?: { goal: number, earned: Earned } }

/** Merges, or says which documents the store has to put aside so the others can go on. */
export function tryMerge(work: Work, ...rest: [entries: Iterable<Entry>, projects: Iterable<Project>, from: DeviceKind]): MergedWork | FailedWork {
  try { return mergeWork(work, ...rest) } catch (error) {
    // Without a name, the store finds it with smaller deliveries.
    return { id: work.id, names: work.items.map(item => item.name), failed: error instanceof MergeFailure ? error.names : [] }
  }
}

/** Nothing that is open here is touched, however the store answers. */
export function mergeWork(work: Work, entries: Iterable<Entry>, projects: Iterable<Project>, from: DeviceKind): MergedWork {
  const days = new Map([...entries].map(e => [e.date, e]))
  // Counting changes these. The text and its runs are only ever replaced.
  const books = new Map([...projects].map(p => [p.id, { ...p }])), open = days.get(work.today)
  const today = open ? { ...open, ...(open.manuscripts && { manuscripts: { ...open.manuscripts } }), timeline: open.timeline.slice() } : blankEntry(work.today)
  days.set(today.date, today)

  const library = new Map<string, SyncBody>()
  for (const e of days.values()) if (e !== today || open) library.set(nameOf.day(e), dayBody(e, work.pairs[nameOf.day(e)]))
  for (const p of books.values()) {
    library.set(nameOf.book(p), bookBody(p))
    for (const c of p.chapters) library.set(nameOf.chapter(c), chapterBody(p.id, c, work.pairs[nameOf.chapter(c)]))
  }
  for (const body of work.gone) library.set(nameOf.chapter(body), body)
  // A deleted chapter is compared with the version it was deleted from.
  for (const { name, local } of work.items) if (local && isChapter(local) && local.gone) library.set(name, local)

  const arrivals: Arrival[] = work.items.filter(item => !item.name.startsWith('part.')).map(item =>
    ({ name: item.name, cloud: item.cloud.body, base: item.base, here: item.local, keep: item.keep }))
  const { docs, notes, incomplete } = combine(arrivals, library, from)
  // A step for each document, so one that fails has a name.
  const steps = attempts(work.items.map(({ name, cloud }) => ({ name, cloud: cloud.body })))
  for (const name of incomplete) steps.add(steps.book(name.slice(5)), Error('Chapters are missing'))
  steps.end()

  const result: MergedWork = { id: work.id, names: work.items.map(item => item.name), entries: [], projects: [], gone: [], dayDrafts: [], pairs: {}, notes, answers: {} }
  const touched = new Set<string>()
  for (const [name, body] of docs) steps.try([name], () => {
    if (isDay(body)) {
      const entry = syncEntry(body, days.get(body.date))
      entry.revision ??= 0
      days.set(body.date, entry)
      result.entries.push(entry)
    } else if (isBook(body)) touched.add(body.id)
    else if (isChapter(body)) {
      touched.add(body.book)
      if (body.gone) result.gone.push(body)
    } else if ('rows' in body) result.dayDrafts.push(...bookdayDrafts(body))
    if ('pairs' in body && body.pairs) result.pairs[name] = body.pairs
  })
  steps.end()
  const current = days.get(work.today) ?? today
  trackProjects(current, books.values(), days)
  for (const id of touched) steps.try(steps.book(id), () => {
    const book = (docs.get('book.' + id) ?? library.get('book.' + id)) as BookBody, chapters = new Map<string, ChapterBody>()
    for (const [name, body] of [...library, ...docs]) if (isChapter(body) && body.book === id) chapters.set(name, body)
    result.projects.push(syncProject(current, books.get(id), book, [...chapters.values()]))
  })
  steps.end()
  return result
}

const plain = (text: string) => text.replace(/\r\n?/g, '\n')
/** Where a place in one text is in another, by the paragraph it stands in. */
export function samePlace(from: string, to: string, at: number) {
  const old = linesOf({ text: from }).lines, now = linesOf({ text: to }).lines
  const own = Math.max(0, old.findLastIndex(line => line.start <= at)), line = old[own]
  if (!line || !now.length) return Math.min(at, to.length)
  const kept = new Map(commonLines(old.map(l => l.text), now.map(l => l.text))), same = now[kept.get(own) ?? -1]
  if (same) return Math.min(same.next, same.start + at - line.start)
  // Changed on another device. Look for it between its neighbours.
  let before = own - 1, after = own + 1
  while (before >= 0 && !kept.has(before)) before--
  while (after < old.length && !kept.has(after)) after++
  const previous = now[kept.get(before) ?? -1], offset = at - line.start
  let best = { at: previous?.end ?? now[0]?.start ?? 0, alike: 0 }
  for (const other of now.slice((kept.get(before) ?? -1) + 1, kept.get(after))) {
    const [a, b] = [line.text, other.text]
    let head = 0, tail = 0
    while (head < a.length && a[head] === b[head]) head++
    while (tail < Math.min(a.length, b.length) - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++
    if (head + tail <= best.alike) continue
    let place = offset <= head ? offset : offset - a.length + b.length
    if (offset > head && offset < a.length - tail) {
      // Something changed on both sides of it. Go by the words.
      const words = (text: string) => text.split(/(?<=\s)/), mine = words(a), theirs = words(b)
      let i = 0, start = 0
      while (start + (mine[i]?.length ?? Infinity) <= offset) start += mine[i++]?.length ?? 0
      const [x, y] = commonLines(mine, theirs).findLast(([x]) => x <= i) ?? [-1, -1]
      place = Math.max(head, theirs.slice(0, x === i ? y : y + 1).join('').length + (x === i ? offset - start : 0))
    }
    best = { alike: head + tail, at: other.start + place }
  }
  return best.at
}

/** The document someone was writing in while its new version was being stored. */
export interface Open { entry: Entry, project: Project | null, chapter: Chapter | null }
/**
 * `open` holds the new version by now. Write into it what was typed since
 * `before`, as if it had been typed there. Returns the text both make together.
 */
export function typedSince(open: Open, before: string, typed: string, now: number, lastInput: number) {
  const { entry, project, chapter } = open, doc = chapter ?? entry
  const text = plain(doc.text) === plain(before) ? typed : mergeText({ text: plain(before) }, { text: plain(doc.text) }, { text: plain(typed) }).text
  // One change for each paragraph, so nothing between two of them counts as
  // typed. From the end, so the places before it stay right.
  const old = plain(doc.text), was = old.split(/(?<=\n)/), will = text.split(/(?<=\n)/), changes: [number, number, string][] = []
  let i = 0, j = 0, at = 0
  for (const [x, y] of [...commonLines(was, will), [was.length, will.length] as const]) {
    const left = was.slice(i, x).join(''), right = will.slice(j, y).join('')
    let head = 0, tail = 0
    while (head < left.length && head < right.length && left[head] === right[head]) head++
    while (tail < left.length - head && tail < right.length - head && left.at(-1 - tail) === right.at(-1 - tail)) tail++
    if (left !== right) changes.push([at + head, at + left.length - tail, right.slice(head, right.length - tail)])
    at += left.length + (was[x]?.length ?? 0)
    i = x + 1
    j = y + 1
  }
  for (const [start, end, insert] of changes.reverse()) {
    const a = plain(doc.text), whole = a.slice(0, start) + insert + a.slice(end), type = insert ? 'insertText' : 'deleteContentBackward'
    if (project && chapter) recordManuscriptEdit(entry, project, chapter, whole, now, type, insert, lastInput, { start, end })
    else recordEdit(entry, whole, now, lastInput, type, insert, { start, end })
  }
  return text
}

// ---- Two versions of a paragraph

const named = (doc: Entry | Chapter) => 'date' in doc ? nameOf.day(doc) : nameOf.chapter(doc)
/**
 * Before a save. When the first of two kept versions is gone, the second one
 * gets its own word credit back. Returns the pairs that are left, by record,
 * for every document whose pairs changed.
 */
export function settlePairs(pairs: ReadonlyMap<string, Pair[]>, entry: Entry | null, project: Project | null) {
  const changed = new Map<string, Pair[]>()
  if (!pairs.size) return changed
  for (const doc of [...entry ? [entry] : [], ...project?.chapters ?? []]) {
    const name = named(doc), own = pairs.get(name)
    if (!own?.length) continue
    const { text, origins, ids } = doc, before = { text, pairs: own, ...(Array.isArray(origins) && { origins }), ...(ids && { ids }),
      ...('sources' in doc && doc.sources && { sources: doc.sources }) } as Parameters<typeof restoreSecond>[0]
    const next = restoreSecond(before)
    if (next === before) continue
    changed.set(name, next.pairs ?? [])
    if (entry && Array.isArray(origins) && next.origins) handOver(entry, 'date' in doc ? null : project, doc, next)
  }
  return changed
}

export type Choice = 'first' | 'second' | 'both'
/** The text with only the version that was chosen. */
export function chosenText(text: string, pair: Pair, choice: Choice) {
  if (choice === 'both') return text
  const { lines } = linesOf({ text }), other = lines.find(line => hash(line.text) === (choice === 'first' ? pair.b : pair.a))
  if (!other) return text
  // Its line break goes with it, or the one before it at the very end.
  const last = other === lines.at(-1), before = lines.at(-2)
  return last && before ? text.slice(0, before.end) + text.slice(other.end) : text.slice(0, other.start) + text.slice(other.next)
}
