// What travels between devices, and how it is written down. The page, the
// website's store and the Swift store agree on every byte of this.
import { hash, hasLoneSurrogate } from './hash.ts'
import { validIds, validOrigins, validSources, validWordSet } from './origins.ts'
import { isCast, isIconName, isList, isProjectTarget, isRecord, isSceneMark, isSplit, projectLook, uuid, validDraftCounts, validLegacyOrigins } from './types.ts'
import type { CastEdit, Chapter, Credit, DayDraft, Earned, Entry, OriginRun, Project, ProjectTarget, RemovedChapter, RunId, TimelinePoint, WordSet } from './types.ts'

export type DeviceKind = 'iphone' | 'ipad' | 'mac' | 'web'
export interface Provenance {
  origins?: OriginRun[]
  ids?: Record<string, RunId>
  sources?: Record<string, string>
}
export interface Doc extends Provenance { text: string }

/** Two versions of one paragraph, both kept. a and b are hashes of the lines. */
export interface Pair { id: string, a: string, b: string, second: Provenance }

const legacyDay = ['typed', 'importRanges', 'floor', 'legacyCredit', 'pageWords', 'projectWords', 'manuscripts', 'projectDeficit',
  'journalBulk', 'entered', 'projectEntered', 'projectGrowth', 'projectEdits', 'journalEdits', 'nonWriting',
  'projectNonWriting', 'peakWords'] as const satisfies readonly (keyof Entry)[]
const legacyChapter = ['typed', 'writing', 'importRanges', 'written', 'credit'] as const satisfies readonly (keyof Chapter)[]
export type LegacyDay = Partial<Pick<Entry, typeof legacyDay[number]>>
export type LegacyChapter = Pick<Chapter, typeof legacyChapter[number]> & { origins?: string }
export interface LegacyBook { written?: number, credit?: Credit, removedChapters?: RemovedChapter[] }

export interface DayBody extends Doc { date: string, title?: string, goal: number, legacy?: LegacyDay, pairs?: Pair[] }
export interface ChapterBody extends Doc, Pick<Chapter, 'split' | 'joinedIds' | 'frozen' | 'firstPaste' | 'startedHere'> {
  id: string
  book: string
  title: string
  legacy?: LegacyChapter
  gone: boolean
  after?: string
  pairs?: Pair[]
}
export interface BookBody {
  id: string
  title: string
  kind: Project['kind']
  archived: boolean
  target?: ProjectTarget
  cast?: CastEdit[]
  sceneBreak?: string
  icon?: string
  order: string[]
  frozen?: number
  legacyFloors?: Record<string, Credit>
  legacy?: LegacyBook
}
export type DraftRow = Omit<DayDraft, 'date' | 'projectId' | 'chapterOrder'>
export interface BookdayBody { date: string, book: string, rows: DraftRow[], order?: string[] }

/** One device's account of one day. */
export interface Part {
  date: string
  writer: string
  closed: boolean
  page: WordSet
  books: Record<string, WordSet>
  other?: { words: WordSet, page: number, books: Record<string, number> }
  legacy?: { page: number, books: Record<string, number> }
  startedAt?: number
  activeMs: number
  breaks: number
  timeline: TimelinePoint[]
  sessionTimeline?: TimelinePoint[]
  peak: number
  badgeActiveMs?: number
  badgePeak?: number
  badgeTimeline?: TimelinePoint[]
  completedAt?: number
  breaksAtGoal?: number
  timeTo750Ms?: number
  removedOld: number
}
export interface LibraryBody { id: string, created: number }
export interface GoalBody { goal: number }
export interface BadgesBody { earned: Earned }
export interface GroupBody { total: number, open: boolean }
export interface CopyBody { id: string, of: string, title: string, at: number, reason: string, body?: SyncBody }

interface Bodies {
  library: LibraryBody
  day: DayBody
  part: Part
  book: BookBody
  chapter: ChapterBody
  bookday: BookdayBody
  goal: GoalBody
  badges: BadgesBody
  group: GroupBody
  copy: CopyBody
}
export type Kind = keyof Bodies
export type SyncBody = Bodies[Kind]

export type TrailEntry = [n: number, body: string, text: string, batch: string, writer: string, day: string]
export interface Envelope<Body = SyncBody> {
  format: 1
  library: string
  line: string
  n: number
  trail: TrailEntry[]
  merged?: string[]
  root?: string
  batch: string
  group?: string
  writer: string
  from: DeviceKind
  at: number
  body: Body
}

// Strings are compared by code point, which is the order of their UTF-8
// bytes. Comparing UTF-16 units puts emoji before some rarer letters.
function byBytes(a: string, b: string) {
  for (let i = 0; i < a.length && i < b.length; i++) {
    const x = a.charCodeAt(i), y = b.charCodeAt(i)
    if (x === y) continue
    const high = (n: number) => n >= 0xD800 && n < 0xE000
    return high(x) === high(y) ? x - y : high(x) ? 1 : -1
  }
  return a.length - b.length
}
export function canonicalJSON(value: unknown): string {
  if (typeof value === 'string') {
    if (hasLoneSurrogate(value)) throw new RangeError('The text holds half of a letter.')
    return JSON.stringify(value)
  }
  if (typeof value === 'boolean') return String(value)
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new RangeError('Only whole numbers can be sent.')
    return String(value)
  }
  if (Array.isArray(value)) return '[' + Array.from(value, canonicalJSON).join(',') + ']'
  if (!isRecord(value)) throw new TypeError('This value can’t be sent.')
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort(byBytes)
  return '{' + keys.map(key => canonicalJSON(key) + ':' + canonicalJSON(value[key])).join(',') + '}'
}
/** The one way to write a body. Throws if it can't be stored on every device. */
export const canonical = (body: SyncBody) => canonicalJSON(body)

// Bodies are never changed once they are sent or compared.
const hashes = new WeakMap<object, string>()
export function bodyHash(body: SyncBody) {
  let known = hashes.get(body)
  if (!known) hashes.set(body, known = hash(canonical(body)))
  return known
}
export const textHash = (body: SyncBody) => 'text' in body ? hash(body.text) : ''
export function same(a: unknown, b: unknown) {
  return a === b || a !== undefined && b !== undefined && canonicalJSON(a) === canonicalJSON(b)
}

// Leave out what isn't there. Every store writes the same keys.
function filled<T extends object>(value: T): T {
  const result = { ...value }
  for (const key in result) if (result[key] === undefined) delete result[key]
  return result
}
const any = <T extends object>(value: T) => Object.keys(value).length ? value : undefined
function provenance({ origins, ids, sources }: { origins?: unknown, ids?: Provenance['ids'], sources?: Provenance['sources'] }): Provenance {
  if (!isList(origins)) return {}
  return filled<Provenance>({ origins: origins as OriginRun[], ids: ids && any(ids), sources: sources && any(sources) })
}
function choose<T extends object, K extends keyof T>(from: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const result: Partial<Pick<T, K>> = {}
  for (const key of keys) if (from[key] !== undefined) result[key] = from[key]
  return result
}

export function dayBody(entry: Entry & Pick<Provenance, 'sources'>, pairs?: Pair[]): DayBody {
  const old = choose(entry, entry.origins ? ['floor'] : legacyDay)
  // These are 0 on every empty page. An entered of 0 does mean something.
  for (const key of ['projectWords', 'pageWords', 'peakWords', 'floor'] as const) if (!old[key]) delete old[key]
  if (entry.origins && entry.manuscripts?.legacy) old.manuscripts = { legacy: entry.manuscripts.legacy }
  const legacy = any(old)
  // A page that was only opened gets its empty list of origins at some point.
  return filled<DayBody>({ date: entry.date, title: entry.title, text: entry.text, goal: entry.goal, ...provenance(entry),
    ...(!entry.origins && !entry.text && !legacy && { origins: [] }), legacy, pairs: pairs?.length ? pairs : undefined })
}
export function chapterBody(book: string, chapter: Chapter, pairs?: Pair[]): ChapterBody {
  const { id, title, text, split, joinedIds, frozen, firstPaste, startedHere, origins } = chapter
  const old: LegacyChapter = isList(origins) ? {} : { ...choose(chapter, legacyChapter), ...(origins !== undefined && { origins }) }
  return filled<ChapterBody>({ id, book, title, text, ...provenance(chapter), split, joinedIds: joinedIds?.length ? joinedIds : undefined,
    frozen: frozen || undefined, firstPaste, startedHere, legacy: any(old), gone: false, pairs: pairs?.length ? pairs : undefined })
}
/** A deleted chapter keeps its last text in its own record. */
export function goneBody(last: ChapterBody, after?: string): ChapterBody {
  return last.gone ? last : filled<ChapterBody>({ ...last, gone: true, after })
}
export function bookBody(project: Project): BookBody {
  const { id, title, kind, archived, target, cast, frozen, legacyFloors, written, credit, removedChapters } = project
  const old = frozen === undefined ? filled<LegacyBook>({ written, credit, removedChapters }) : {}
  return filled<BookBody>({ id, title, kind, archived, target, cast: cast?.length ? cast : undefined, ...projectLook(project),
    order: project.chapters.map(c => c.id), frozen,
    legacyFloors: legacyFloors && any(legacyFloors), legacy: any(old) })
}
/** One record per book and date. The order travels once, not on a row. */
export function bookdayBodies(drafts: Iterable<DayDraft>): BookdayBody[] {
  const found = new Map<string, BookdayBody>()
  for (const { date, projectId, chapterOrder, ...row } of drafts) {
    const key = date + '.' + projectId
    let body = found.get(key)
    if (!body) found.set(key, body = { date, book: projectId, rows: [] })
    body.rows.push(filled(row))
    if (chapterOrder) body.order = chapterOrder
  }
  for (const body of found.values()) body.rows.sort((a, b) => byBytes(a.chapterId, b.chapterId))
  return [...found.values()]
}
export function bookdayDrafts({ date, book, rows, order }: BookdayBody): DayDraft[] {
  return rows.map((row, i) => ({ date, projectId: book, ...row, ...(!i && order && { chapterOrder: order }) }))
}

export const nameOf = {
  day: (body: Pick<DayBody, 'date'>) => 'day.' + body.date,
  part: (body: Pick<Part, 'date' | 'writer'>) => 'part.' + body.date + '.' + body.writer,
  book: (body: Pick<BookBody, 'id'>) => 'book.' + body.id,
  chapter: (body: Pick<ChapterBody, 'id'>) => 'chapter.' + body.id,
  bookday: (body: Pick<BookdayBody, 'date' | 'book'>) => 'bookday.' + body.date + '.' + body.book,
}
export const isDay = (body: SyncBody): body is DayBody => 'text' in body && 'date' in body
export const isChapter = (body: SyncBody): body is ChapterBody => 'text' in body && 'book' in body
export const isBook = (body: SyncBody): body is BookBody => 'order' in body && 'id' in body

// Reading a record. A field we don't know belongs to a newer version of the
// app. The record is then put aside whole, because writing it back without
// the field would lose it, and two versions would keep correcting each other.
type Check = (value: unknown, body: Record<string, unknown>) => boolean
const text: Check = v => typeof v === 'string' && !hasLoneSurrogate(v)
const flag: Check = v => typeof v === 'boolean'
const count: Check = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const whole: Check = v => typeof v === 'number' && Number.isSafeInteger(v)
const id: Check = v => typeof v === 'string' && uuid.test(v)
const list = (check: Check): Check => v => isList(v) && v.every(item => check(item, {}))
const byId = (check: Check): Check => v => isRecord(v) && Object.entries(v).every(([key, item]) => uuid.test(key) && check(item, {}))
const day: Check = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v))
const set: Check = v => validWordSet(v)
const samples: Check = v => isList(v) && v.every(p => isList(p) && p.length === 2 && p.every(n => count(n, {})))
const ranges: Check = v => list(count)(v, {})
interface Shape { must: Record<string, Check>, may: Record<string, Check> }
// Thrown to tell an unknown field from a damaged one.
class NewerField extends Error {}
function shaped({ must, may }: Shape): Check {
  return v => {
    if (!isRecord(v)) return false
    if (Object.keys(v).some(key => !Object.hasOwn(must, key) && !Object.hasOwn(may, key))) throw new NewerField()
    return Object.entries(must).every(([key, check]) => check(v[key], v)) &&
      Object.entries(may).every(([key, check]) => v[key] === undefined || check(v[key], v))
  }
}
const documentFields: Record<string, Check> = {
  origins: (v, b) => typeof b.text === 'string' && validOrigins(v, b.text),
  ids: (v, b) => validIds(v, b.origins), sources: (v, b) => validSources(v, b.origins),
}
const looseProvenance = shaped({ must: {}, may: {
  origins: v => isList(v) && validOrigins(v, ' '.repeat(Number((v.at(-1) as unknown[] | undefined)?.[1] ?? 0))),
  ids: (v, b) => validIds(v, b.origins), sources: (v, b) => validSources(v, b.origins) } })
const pairs = list(shaped({ must: { id, a: text, b: text, second: looseProvenance }, may: {} }))
const credit = shaped({ must: { date: day, words: count }, may: {
  live: set, base: count, activity: count, baseActivity: count, imported: count, pastNonWriting: count, chapterEntered: count,
  chapterGrowth: whole, removed: count, marks: text, clipboard: text, pasted: count, cut: count, editGrowth: whole, entered: count,
  growth: whole, remainingImport: count, nonWriting: count, joinedCuts: count, joinedRewrites: count, movedEntered: whole, movedGrowth: whole } })
const removed = list(shaped({ must: { id, written: count, credit }, may: {} }))
const split: Check = v => isSplit(v) && shaped({ must: { from: id, date: day, at: count, before: count, words: count }, may: { midWord: flag } })(v, {})
const totals = (v: unknown) => isRecord(v) && Object.entries(v).every(([key, n]) => (key === 'legacy' || uuid.test(key)) && count(n, {}))
const shares = shaped({ must: { page: count, books: byId(count) }, may: {} })
const row = shaped({ must: { chapterId: v => v === '' || id(v, {}), projectTitle: text, title: text, text, updatedAt: count }, may: {
  ...documentFields, typed: ranges, activity: count, chapterWords: count, projectWords: count, split, splitIds: list(id), joinedIds: list(id),
  projectSize: count, kind: v => v === 'structure' || v === 'removal', editGrowth: whole, entered: count, growth: whole,
  remainingImport: count, nonWriting: count, joinedCuts: count, joinedRewrites: count, movedEntered: whole, movedGrowth: whole } })
const shapes: Record<Exclude<Kind, 'copy'>, Shape> = {
  library: { must: { id, created: count }, may: {} },
  day: { must: { date: day, text, goal: v => count(v, {}) && v !== 0 }, may: { title: text, ...documentFields, pairs, legacy: shaped({ must: {}, may: {
    typed: ranges, importRanges: ranges, manuscripts: totals, projectGrowth: whole, projectEdits: whole, journalEdits: whole,
    ...Object.fromEntries(['floor', 'legacyCredit', 'pageWords', 'projectWords', 'projectDeficit', 'journalBulk', 'entered',
      'projectEntered', 'nonWriting', 'projectNonWriting', 'peakWords'].map(key => [key, count])) } }) } },
  part: { must: { date: day, writer: v => v === 'before' || id(v, {}), closed: flag, page: set, books: byId(set), activeMs: count,
    breaks: count, timeline: samples, peak: count, removedOld: count }, may: {
    other: shaped({ must: { words: set, page: count, books: byId(count) }, may: {} }), legacy: shares, startedAt: count,
    sessionTimeline: samples, badgeActiveMs: count, badgePeak: count, badgeTimeline: samples, completedAt: count, breaksAtGoal: count, timeTo750Ms: count } },
  book: { must: { id, title: text, kind: v => v === 'book' || v === 'story' || v === 'script', archived: flag,
    order: v => isList(v) && list(id)(v, {}) && new Set(v).size === v.length }, may: {
    target: isProjectTarget, cast: isCast, sceneBreak: isSceneMark, icon: isIconName, frozen: count, legacyFloors: byId(credit),
    legacy: shaped({ must: {}, may: { written: whole, credit, removedChapters: removed } }) } },
  chapter: { must: { id, book: id, title: text, text, gone: flag }, may: { ...documentFields, split, joinedIds: list(id), frozen: count, pairs,
    firstPaste: shaped({ must: { date: day, words: count }, may: {} }), startedHere: flag, after: id,
    legacy: shaped({ must: {}, may: { typed: ranges, writing: ranges, importRanges: ranges, written: whole, credit, origins: validLegacyOrigins } }) } },
  bookday: { must: { date: day, book: id, rows: v => list(row)(v, {}) && isList(v) && v.every(r => isRecord(r) && validDraftCounts(r)) },
    may: { order: list(id) } },
  goal: { must: { goal: v => count(v, {}) && v !== 0 }, may: {} },
  badges: { must: { earned: v => isRecord(v) && Object.values(v).every(date => day(date, {})) }, may: {} },
  group: { must: { total: count, open: flag }, may: {} },
}
function readBody(kind: Kind, value: unknown): boolean {
  if (kind !== 'copy') return shaped(shapes[kind])(value, {})
  return shaped({ must: { id, of: text, title: text, at: count, reason: text }, may: { body: (v, b) => {
    const of = kindOf(String(b.of))
    return !!of && of !== 'copy' && readBody(of, v)
  } } })(value, {})
}
const kinds = [...Object.keys(shapes), 'copy']
export function kindOf(name: string): Kind | undefined {
  const kind = name.split('.', 1)[0] ?? ''
  return kinds.includes(kind) ? kind as Kind : undefined
}
const nameFrom = (kind: Kind, body: SyncBody) => {
  if (kind === 'library' || kind === 'goal' || kind === 'badges') return kind
  if (kind === 'group') return undefined
  return kind === 'copy' ? 'copy.' + (body as CopyBody).id : nameOf[kind](body as never)
}
const step: Check = v => isList(v) && v.length === 6 && whole(v[0], {}) && Number(v[0]) >= 1 && v.slice(1).every(part => typeof part === 'string')
const envelope: Shape = { must: { format: v => v === 1, library: text, line: id, n: v => count(v, {}) && v !== 0, batch: id, writer: text,
  trail: v => isList(v) && list(step)(v, {}) && v.every((e, i) => !i || Number((e as TrailEntry)[0]) > Number((v[i - 1] as TrailEntry)[0])),
  from: v => v === 'iphone' || v === 'ipad' || v === 'mac' || v === 'web', at: count, body: isRecord },
  may: { merged: list(id), root: text, group: id } }

/** Reads one record, or says why it has to wait: made by a newer app, or damaged. */
export function readEnvelope(name: string, value: unknown): Envelope | 'format' | 'damaged' {
  if (!isRecord(value)) return 'damaged'
  if (typeof value.format === 'number' && value.format > 1) return 'format'
  const kind = kindOf(name)
  if (!kind) return 'format'
  try {
    if (!shaped(envelope)(value, {}) || !readBody(kind, value.body)) return 'damaged'
  } catch (error) {
    return error instanceof NewerField ? 'format' : 'damaged'
  }
  const known = value as unknown as Envelope, last = known.trail.at(-1), is = nameFrom(kind, known.body)
  if (is !== undefined && is !== name) return 'damaged'
  // The last step of the trail is this version, or the record can't be trusted.
  return last?.[0] === known.n && last[1] === bodyHash(known.body) && last[2] === textHash(known.body) ? known : 'damaged'
}
