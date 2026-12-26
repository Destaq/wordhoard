// How several devices share one day's words. Each device reports the words it
// was first to see, by address, so a word can be named twice and still count
// once. Only the device that wrote a part changes it.
import { badgeDuration, dailyCount, manuscriptGrowth } from './journal.ts'
import { hash } from './hash.ts'
import { projected } from './origins.ts'
import { bookDefinitions } from './references.ts'
import type { Part } from './records.ts'
import type { Entry, Project, TimelinePoint, WordSet } from './types.ts'

/** Where the eligible words of one day are now. */
export interface Places { page: WordSet, books: Record<string, WordSet> }
type Words = Map<string, Set<number>>
function gather(...sets: (WordSet | undefined)[]): Words {
  const result: Words = new Map()
  for (const set of sets) for (const [id, offsets] of Object.entries(set ?? {})) {
    let words = result.get(id)
    if (!words) result.set(id, words = new Set())
    for (const at of offsets) words.add(at)
  }
  return result
}
const has = (words: Words, id: string, at: number) => !!words.get(id)?.has(at)
function filter(set: WordSet, keep: (id: string, at: number) => boolean): WordSet {
  const result: WordSet = {}
  for (const [id, offsets] of Object.entries(set)) {
    const kept = offsets.filter(at => keep(id, at))
    if (kept.length) result[id] = kept
  }
  return result
}
export function unionWords(...sets: (WordSet | undefined)[]): WordSet {
  return Object.fromEntries([...gather(...sets)].map(([id, words]) => [id, [...words].sort((a, b) => a - b)]))
}
export const countSet = (set: WordSet) => Object.values(set).reduce((sum, offsets) => sum + offsets.length, 0)
const everyWord = (part: Pick<Part, 'page' | 'books' | 'other'>) => [part.page, ...Object.values(part.books), part.other?.words]
const nonEmpty = (books: Record<string, WordSet>) => Object.fromEntries(Object.entries(books).filter(([, set]) => Object.keys(set).length))
const filterPlaces = ({ page, books }: Places, keep: (id: string, at: number) => boolean): Places =>
  ({ page: filter(page, keep), books: nonEmpty(Object.fromEntries(Object.entries(books).map(([id, set]) => [id, filter(set, keep)]))) })
const joinPlaces = (a: Places, b: Places): Places => ({ page: unionWords(a.page, b.page),
  books: Object.fromEntries([...new Set([...Object.keys(a.books), ...Object.keys(b.books)])].map(id => [id, unionWords(a.books[id], b.books[id])])) })

/** The words of the day still open here, as the page has counted them. */
export function liveWords(entry: Entry, projects: Iterable<Project>): Places {
  const books: Record<string, WordSet> = {}
  for (const project of projects) for (const { credit } of project.chapters)
    if (credit?.date === entry.date && credit.live) books[project.id] = unionWords(books[project.id], credit.live)
  return { page: entry.live ?? {}, books: nonEmpty(books) }
}
/** The same for any day, read from the text. A word can have moved to another page since. */
export function placedWords(date: string, entries: Iterable<Entry>, projects: Iterable<Project>): Places {
  const holds = (doc: { origins?: unknown }) => Array.isArray(doc.origins) && doc.origins.some(run => run[3] === date)
  const page = unionWords(...[...entries].filter(holds).map(entry => projected(entry, date).starts)), books: Record<string, WordSet> = {}
  for (const project of projects) {
    const chapters = project.chapters.filter(holds)
    if (!chapters.length) continue
    const definitions = bookDefinitions(project.chapters)
    books[project.id] = unionWords(...chapters.map(c => projected({ ...c, origins: Array.isArray(c.origins) ? c.origins : undefined }, date, definitions).starts))
  }
  return { page, books: nonEmpty(books) }
}

/** An open day: what is live here, unless another device reported it first. */
export function openWords(live: Places, mine: Part | undefined, others: readonly Part[]): Places {
  const own = gather(...mine ? everyWord(mine) : []), taken = gather(...others.flatMap(everyWord))
  return filterPlaces(live, (id, at) => has(own, id, at) || !has(taken, id, at))
}
/**
 * A closed day only grows: a word that was live here at closing, is still in
 * the text and is in nobody's part any more would otherwise count nowhere.
 */
export function closedWords(mine: Part, closing: Places, now: Places, others: readonly Part[]): Places {
  const was = gather(closing.page, ...Object.values(closing.books)), taken = gather(...[mine, ...others].flatMap(everyWord))
  return joinPlaces(mine, filterPlaces(now, (id, at) => has(was, id, at) && !has(taken, id, at)))
}

/** A closed day from all its parts. One word belongs to one place. */
export function dayTotals(parts: readonly Part[], now: Places) {
  const onPage = gather(now.page), inBook = Object.keys(now.books).sort().map(id => [id, gather(now.books[id])] as const)
  const paged = gather(...parts.map(part => part.page)), booked = new Map<string, Words>()
  for (const id of new Set(parts.flatMap(part => Object.keys(part.books)))) booked.set(id, gather(...parts.map(part => part.books[id])))
  const survivors = unionWords(...parts.flatMap(everyWord)), books = new Map<string, number>()
  const order = [...booked].sort(([a], [b]) => a < b ? -1 : 1)
  let page = 0, left = 0
  const add = (id: string, n: number) => { if (n) books.set(id, (books.get(id) ?? 0) + n) }
  for (const [id, offsets] of Object.entries(survivors)) for (const at of offsets) {
    const book = (inBook.find(([, words]) => has(words, id, at)) ?? (has(paged, id, at) ? undefined : order.find(([, words]) => has(words, id, at))))?.[0]
    if (has(onPage, id, at)) page++
    else if (book) add(book, 1)
    else if (has(paged, id, at)) page++
    else left++
  }
  // Two devices can both have counted the same untraceable words.
  const most = (n: (part: Part) => number | undefined) => Math.max(0, ...parts.map(part => n(part) ?? 0))
  const fill = (wanted: number) => { const n = Math.min(wanted, left); left -= n; return n }
  page += fill(most(part => part.other?.page)) + most(part => part.legacy?.page)
  for (const id of [...new Set(parts.flatMap(part => Object.keys(part.other?.books ?? {})))].sort()) add(id, fill(most(part => part.other?.books[id])))
  for (const id of [...new Set(parts.flatMap(part => Object.keys(part.legacy?.books ?? {})))].sort()) add(id, most(part => part.legacy?.books[id]))
  const manuscripts = Object.fromEntries([...books].sort(([a], [b]) => a < b ? -1 : 1))
  return { survivors, pageWords: page, manuscripts, projectWords: [...books.values()].reduce((sum, n) => sum + n, 0) }
}

/** A day closed before this device could sync, for the shared part named "before". */
export function partBefore(entry: Entry, now: Places): Part {
  const part: Part = { date: entry.date, writer: 'before', closed: true, page: {}, books: {}, ...times(entry), removedOld: 0 }
  if (!entry.survivors) {
    const { legacy: _, ...books } = entry.manuscripts ?? {}
    // A page without word addresses has only numbers. The rest travels in the body.
    if (entry.origins && (entry.pageWords || Object.keys(books).length)) part.legacy = { page: entry.pageWords ?? 0, books }
    return part
  }
  const closing = gather(entry.survivors), traced = filterPlaces(now, (id, at) => has(closing, id, at))
  const found = gather(traced.page, ...Object.values(traced.books)), words = filter(entry.survivors, (id, at) => !has(found, id, at)), room = countSet(words)
  Object.assign(part, traced)
  if (!room) return part
  const books = Object.fromEntries(Object.entries(entry.manuscripts ?? {}).filter(([id]) => id !== 'legacy')
    .map(([id, n]) => [id, Math.max(0, n - countSet(traced.books[id] ?? {}))] as const).filter(([, n]) => n > 0))
  part.other = { words, page: Math.max(0, (entry.pageWords ?? 0) - countSet(traced.page)), books }
  return part
}
/** What this device still has to add to a day that others reported already. */
export function missingWords(mine: Part, others: readonly Part[]): Part | undefined {
  const taken = gather(...others.flatMap(everyWord)), free = (id: string, at: number) => !has(taken, id, at)
  const places = filterPlaces(mine, free), words = filter(mine.other?.words ?? {}, free)
  if (!countSet(places.page) && !Object.keys(places.books).length && !countSet(words)) return
  return { date: mine.date, writer: mine.writer, closed: true, ...places, ...(mine.other && countSet(words) && { other: { ...mine.other, words } }),
    activeMs: 0, breaks: 0, timeline: [], peak: 0, removedOld: 0 }
}

// Minutes. After a merge the day shows everybody's, so they can't be read
// back as this device's own, or each sync would add the others' again.
type Times = Pick<Part, 'startedAt' | 'activeMs' | 'breaks' | 'timeline' | 'sessionTimeline' | 'peak' | 'badgeActiveMs' | 'badgePeak' |
  'badgeTimeline' | 'completedAt' | 'breaksAtGoal' | 'timeTo750Ms'>
function times(entry: Entry): Times {
  const result: Times = { activeMs: entry.activeMs, breaks: entry.breaks, timeline: entry.timeline, peak: entry.peakWords }
  for (const key of ['startedAt', 'completedAt', 'timeTo750Ms', 'sessionTimeline', 'badgeActiveMs', 'badgePeak', 'badgeTimeline', 'breaksAtGoal'] as const) {
    const value = entry[key]
    if (value !== undefined && value !== null) Object.assign(result, { [key]: value })
  }
  if (!entry.origins && badgeDuration(entry) !== entry.activeMs) result.badgeActiveMs = badgeDuration(entry)
  return result
}
/** What the last merge showed for the day, and how much of it was ours. */
export interface Shown { all: Times, own: Times }
export const showing = (entry: Entry, own: Part): Shown => ({ all: structuredClone(times(entry)), own: structuredClone(only(own)) })
const only = ({ startedAt, activeMs, breaks, timeline, sessionTimeline, peak, badgeActiveMs, badgePeak, badgeTimeline, completedAt, breaksAtGoal, timeTo750Ms }: Times) => {
  const result: Times = { activeMs, breaks, timeline, peak }
  for (const [key, value] of Object.entries({ startedAt, sessionTimeline, badgeActiveMs, badgePeak, badgeTimeline, completedAt, breaksAtGoal, timeTo750Ms }))
    if (value !== undefined) Object.assign(result, { [key]: value })
  return result
}
function continued(own: TimelinePoint[] = [], shown: TimelinePoint[] = [], now: TimelinePoint[] = []) {
  const last = shown.at(-1), level = last?.[1] ?? 0, mine = own.at(-1)?.[1] ?? 0
  // The newest point of a minute is replaced, not followed by another.
  const point = now[shown.length - 1], from = last && point && (point[0] !== last[0] || point[1] !== last[1]) ? shown.length - 1 : shown.length
  return [...own, ...now.slice(from).map(([time, n]): TimelinePoint => [time, Math.max(0, mine + n - level)])]
}
export function ownTimes(entry: Entry, writer: string, shown?: Shown): Times {
  const now = times(entry)
  if (!shown) return now
  const { all, own } = shown, more = (a = 0, b = 0) => Math.max(0, a - b)
  const result: Times = { ...own, activeMs: own.activeMs + more(now.activeMs, all.activeMs), breaks: own.breaks + more(now.breaks, all.breaks),
    timeline: continued(own.timeline, all.timeline, now.timeline), peak: Math.max(own.peak, now.peak > all.peak ? now.peak : 0) }
  if (now.sessionTimeline) result.sessionTimeline = continued(own.sessionTimeline ?? own.timeline, all.sessionTimeline ?? all.timeline, now.sessionTimeline)
  if (now.badgeActiveMs !== undefined) result.badgeActiveMs = (own.badgeActiveMs ?? own.activeMs) + more(now.badgeActiveMs, all.badgeActiveMs ?? all.activeMs)
  // The day had begun elsewhere, so only the minute is known. Two devices can
  // begin in the same minute, and the same start would mean one copied session.
  const first = result.timeline[0]?.[0], within = first && first + parseInt(hash(writer).slice(0, 8), 16) % 60_000
  const started = own.startedAt ?? (all.startedAt === undefined ? now.startedAt : within)
  if (started !== undefined) result.startedAt = started
  if (now.completedAt !== undefined && all.completedAt === undefined) for (const key of ['completedAt', 'breaksAtGoal', 'timeTo750Ms'] as const)
    if (now[key] !== undefined) result[key] = now[key]
  return result
}
// Running totals become steps, in the order of time, and are added up again.
function addTimelines(lines: (TimelinePoint[] | undefined)[]): TimelinePoint[] {
  const used = lines.filter(line => line?.length)
  if (used.length < 2) return used[0] ?? []
  const steps = used.flatMap((line, i) => (line ?? []).map(([time, n], j) => [time, n - (line?.[j - 1]?.[1] ?? 0), i] as const))
    .sort((a, b) => a[0] - b[0] || a[2] - b[2])
  const result: TimelinePoint[] = []
  let total = 0
  for (const [time, n] of steps) {
    // After a clock was set back, a line can lose words before it gets them.
    // No point may be below zero, or the day can't be read again.
    total += n
    const point: TimelinePoint = [time, Math.max(0, total)]
    if (result.at(-1)?.[0] === time) result[result.length - 1] = point
    else result.push(point)
  }
  // Both stores take 5,000 points at most. Keep the first and last of each stretch.
  for (let every = 2; result.length > 5000; every *= 2) {
    const kept = result.filter((_, i) => i % every === 0 || i === result.length - 1)
    if (kept.length <= 5000) return kept
  }
  return result
}
/** Everybody's minutes. Two parts of one session, copied by a restore, count once. */
export function allTimes(parts: readonly Part[]): Times {
  const sessions = new Map<number | string, Times>()
  for (const part of parts) {
    const key = part.startedAt ?? 'part ' + part.writer, other = sessions.get(key)
    sessions.set(key, other ? longer(other, part) : only(part))
  }
  const each = [...sessions.values()].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)), sum = (n: (t: Times) => number) => each.reduce((total, t) => total + n(t), 0)
  const result: Times = { activeMs: sum(t => t.activeMs), breaks: sum(t => t.breaks), timeline: addTimelines(each.map(t => t.timeline)), peak: Math.max(0, ...each.map(t => t.peak)) }
  const started = each.flatMap(t => t.startedAt ?? []), first = each.filter(t => t.completedAt !== undefined).sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0))[0]
  if (started.length) result.startedAt = Math.min(...started)
  if (each.some(t => t.sessionTimeline)) result.sessionTimeline = addTimelines(each.map(t => t.sessionTimeline ?? t.timeline))
  if (each.some(t => t.badgeActiveMs !== undefined)) result.badgeActiveMs = sum(t => t.badgeActiveMs ?? t.activeMs)
  if (each.some(t => t.badgePeak !== undefined)) result.badgePeak = Math.max(...each.map(t => t.badgePeak ?? 0))
  if (each.some(t => t.badgeTimeline)) result.badgeTimeline = addTimelines(each.map(t => t.badgeTimeline))
  for (const key of ['completedAt', 'breaksAtGoal', 'timeTo750Ms'] as const) if (first?.[key] !== undefined) result[key] = first[key]
  return result
}
function longer(a: Times, b: Times): Times {
  // The same one on every device, whichever it had first.
  const size = (line: TimelinePoint[] = []) => [line.length, line.at(-1)?.[1] ?? 0, ...line.flat()]
  const line = (x?: TimelinePoint[], y?: TimelinePoint[]) => {
    const here = size(x), there = size(y), at = here.findIndex((n, i) => n !== there[i])
    return at >= 0 && here[at]! < there[at]! ? y : x
  }
  const most = (x?: number, y?: number) => x === undefined ? y : y === undefined ? x : Math.max(x, y)
  const early = b.completedAt !== undefined && (a.completedAt === undefined || b.completedAt < a.completedAt) ? b : a
  return only({ activeMs: Math.max(a.activeMs, b.activeMs), breaks: Math.max(a.breaks, b.breaks), peak: Math.max(a.peak, b.peak),
    timeline: line(a.timeline, b.timeline) ?? [], sessionTimeline: line(a.sessionTimeline, b.sessionTimeline), badgeTimeline: line(a.badgeTimeline, b.badgeTimeline),
    startedAt: a.startedAt === undefined ? b.startedAt : b.startedAt === undefined ? a.startedAt : Math.min(a.startedAt, b.startedAt),
    badgeActiveMs: a.badgeActiveMs === undefined && b.badgeActiveMs === undefined ? undefined : Math.max(a.badgeActiveMs ?? a.activeMs, b.badgeActiveMs ?? b.activeMs),
    badgePeak: most(a.badgePeak, b.badgePeak), completedAt: early.completedAt, breaksAtGoal: early.breaksAtGoal, timeTo750Ms: early.timeTo750Ms })
}

/** Two versions of one part, after a journal was put back from an older copy. */
export function mergeParts(a: Part, b: Part): Part {
  const other = a.other || b.other ? { words: unionWords(a.other?.words, b.other?.words), page: Math.max(a.other?.page ?? 0, b.other?.page ?? 0),
    books: greatest(a.other?.books, b.other?.books) } : undefined
  const legacy = a.legacy || b.legacy ? { page: Math.max(a.legacy?.page ?? 0, b.legacy?.page ?? 0), books: greatest(a.legacy?.books, b.legacy?.books) } : undefined
  return { date: a.date, writer: a.writer, closed: a.closed || b.closed, ...joinPlaces(a, b), ...(other && { other }), ...(legacy && { legacy }),
    ...longer(a, b), removedOld: Math.max(a.removedOld, b.removedOld) }
}
function greatest(a: Record<string, number> = {}, b: Record<string, number> = {}) {
  const result = { ...a }
  for (const [id, n] of Object.entries(b)) result[id] = Math.max(result[id] ?? 0, n)
  return result
}

/** This device's part for a day, ready to send with the text that holds its words. */
export function ownPart(entry: Entry, writer: string, words: Places, closed: boolean, shown?: Shown, removedOld = 0): Part {
  return { date: entry.date, writer, closed, page: words.page, books: nonEmpty(words.books), ...ownTimes(entry, writer, shown), removedOld }
}
/** Writes everybody's minutes into the day, and into a closed day its words as well. */
export function applyParts(entry: Entry, parts: readonly Part[], now: Places): Entry {
  const { peak, ...time } = allTimes(parts)
  const next: Entry = { ...entry, startedAt: null, completedAt: null, timeTo750Ms: null, ...time }
  for (const key of ['badgeActiveMs', 'sessionTimeline', 'breaksAtGoal', 'badgePeak', 'badgeTimeline'] as const) if (time[key] === undefined) delete next[key]
  if (entry.survivors) {
    const { manuscripts: { legacy = 0 } = {} } = entry, day = dayTotals(parts, now)
    Object.assign(next, { survivors: day.survivors, pageWords: day.pageWords, manuscripts: { ...day.manuscripts, ...(legacy && { legacy }) } })
    next.projectWords = manuscriptGrowth(next)
  }
  next.peakWords = Math.max(peak, dailyCount(next))
  return next
}
