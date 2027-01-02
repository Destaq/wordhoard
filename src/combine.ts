// Everything that arrived in one go, merged together. Single documents are
// not enough: a chapter list has to match its chapters, a joined chapter's
// words must not count twice, and a moved paragraph has one owner.
import { derivedId, hash } from './hash.ts'
import { migrateCredit, plainProject, syncEntry } from './journal.ts'
import { completeOrder, mergeBadges, mergeBook, mergeBookday, mergeChapter, mergeDay, resolveOwners, type Base, type Merged, type Note } from './merge.ts'
import { bookBody, chapterBody, dayBody, isBook, isChapter, isDay, kindOf, nameOf, same, type BadgesBody, type BookBody, type BookdayBody,
  type ChapterBody, type DayBody, type DeviceKind, type Kind, type SyncBody } from './records.ts'
import { chapterName } from './scenes.ts'

/** One waiting record. Without a base, no common version could be proved. */
export interface Arrival {
  name: string
  cloud: SyncBody
  base?: SyncBody
  here?: SyncBody
  // The writer was asked, and wants nothing here deleted.
  keep?: boolean
}
/** A deletion made elsewhere that is large enough to ask about first. */
export interface Removal { name: string, title: string, words: number, chapter: boolean }
export interface Combined {
  // What each document should be now. Includes some that didn't arrive.
  docs: Map<string, SyncBody>
  notes: Note[]
  removals: Removal[]
  // Manuscripts that list a chapter we don't have. Hold them and what came with them.
  incomplete: string[]
}

const oldPage = (body?: SyncBody): body is DayBody => !!body && isDay(body) && !body.origins && !!(body.text || body.legacy)
/** The same page in the current format, with its count frozen. */
export function modernDay(body: DayBody): DayBody {
  if (!oldPage(body)) return body
  const entry = syncEntry(body)
  migrateCredit(entry, [])
  return dayBody(entry, body.pairs)
}
const oldBook = (body?: SyncBody) => !!body && (isBook(body) || isChapter(body)) && !!body.legacy
export function modernBook(book: BookBody, chapters: readonly ChapterBody[]) {
  const project = plainProject(undefined, book, chapters)
  migrateCredit(undefined, [project])
  const now = new Map(project.chapters.map(c => [c.id, c]))
  return {
    book: { ...bookBody(project), order: book.order },
    chapters: chapters.map(body => {
      let chapter = now.get(body.id)
      if (!chapter && !body.legacy) return body
      if (!chapter) {
        // A deleted chapter has no share in the book's total any more.
        const { legacy: _, frozen: __, ...rest } = book
        const alone = plainProject(undefined, { ...rest, order: [body.id] }, [body])
        migrateCredit(undefined, [alone])
        chapter = alone.chapters[0]
      }
      return chapter ? { ...chapterBody(book.id, chapter, body.pairs), gone: body.gone, ...(body.after && { after: body.after }) } : body
    }),
  }
}

/** These couldn't be merged. The rest can go on without them. */
export class MergeFailure extends Error {
  readonly names: string[]
  constructor(names: string[], cause?: unknown) {
    super('These documents could not be combined: ' + names.join(', '), { cause })
    this.names = names
  }
}
/** Runs every step, and says at the end whose steps failed. */
export function attempts(arriving: readonly { name: string, cloud: SyncBody }[]) {
  const failed = new Set<string>()
  let cause: unknown
  const add = (names: Iterable<string>, error?: unknown) => { for (const name of names) failed.add(name); cause ??= error }
  return {
    try<Result>(names: Iterable<string>, step: () => Result) {
      try { return step() } catch (error) { add(names, error) }
    },
    add,
    // What arrived of one manuscript.
    book: (id: string) => arriving.filter(({ cloud }) => isBook(cloud) ? cloud.id === id : isChapter(cloud) && cloud.book === id).map(({ name }) => name),
    end() { if (failed.size) throw new MergeFailure([...failed], cause) },
  }
}

type Merge<Body> = (base: Base<Body>, cloud: Body, here: Body) => Merged<Body>
const changedBoth = ({ cloud, base, here, keep }: Arrival) =>
  !!here && !same(cloud, here) && !(base && (same(base, here) && !keep || same(base, cloud)))

export function combine(incoming: readonly Arrival[], library: ReadonlyMap<string, SyncBody>, from: DeviceKind): Combined {
  const docs = new Map<string, SyncBody>(), notes: Note[] = [], incomplete: string[] = []
  const steps = attempts(incoming), { arrivals, converted } = modernize(incoming, library, steps)
  for (const [name, body] of converted) docs.set(name, body)
  const here = new Map([...library, ...converted])

  function settle<Body extends SyncBody>(arrival: Arrival, merge: Merge<Body>): Body {
    const { cloud, base, here } = arrival as Arrival & { cloud: Body, base?: Body, here?: Body }
    if (!here || !changedBoth(arrival)) return here && base && same(base, cloud) ? here : cloud
    const merged = merge(base ? { kind: 'base', body: base } : { kind: 'none' }, cloud, here)
    notes.push(...merged.notes)
    return merged.body
  }

  const arriving = new Set(arrivals.map(arrival => arrival.name))
  const touched = new Set<string>(), returned = new Map<string, ChapterBody>(), books = new Map<string, Arrival>()
  for (const arrival of arrivals) steps.try([arrival.name], () => {
    const { name, cloud } = arrival
    if (isDay(cloud)) docs.set(name, settle<DayBody>(arrival, (...sides) => mergeDay(...sides, arrival.keep)))
    else if (isChapter(cloud)) {
      touched.add(cloud.book)
      const mine = arrival.here as ChapterBody | undefined
      const body = settle<ChapterBody>(arrival, (base, theirs, ours) => {
        const merged = mergeChapter(base, theirs, ours, { from, keep: arrival.keep, shown: shownName(here, ours) })
        if (merged.extra) {
          // The same old text may have been put back before. The chapter kept
          // then can hold newer writing, so this one gets a place of its own.
          let extra = merged.extra
          while (arriving.has(nameOf.chapter(extra)) || here.has(nameOf.chapter(extra))) extra = { ...extra, id: derivedId('beside again', extra.id) }
          docs.set(nameOf.chapter(extra), extra)
        }
        return merged
      })
      docs.set(name, body)
      if (!body.gone && mine && cloud.gone !== mine.gone) returned.set(name, body)
    } else if (isBook(cloud)) {
      touched.add(cloud.id)
      books.set(cloud.id, arrival)
    } else {
      const kind: Kind | undefined = kindOf(name)
      if (kind === 'bookday') docs.set(name, settle<BookdayBody>(arrival, (...sides) => mergeBookday(...sides, arrival.keep)))
      else if (kind === 'badges') docs.set(name, arrival.here ? mergeBadges(cloud as BadgesBody, arrival.here as BadgesBody) : cloud)
      // The daily goal is one number. When both changed it, the cloud's stays.
      else if (kind === 'goal') docs.set(name, settle(arrival, (_, theirs) => ({ body: theirs, notes: [], removed: 0 })))
    }
  })
  steps.end()

  const chapters = new Map<string, Map<string, ChapterBody>>()
  for (const body of [...here.values(), ...docs.values()]) if (isChapter(body)) {
    const list = chapters.get(body.book) ?? new Map<string, ChapterBody>()
    chapters.set(body.book, list.set(body.id, body))
  }
  for (const id of touched) steps.try(steps.book(id), () => {
    const arrival = books.get(id), name = 'book.' + id, mine = here.get(name) as BookBody | undefined
    const own = chapters.get(id) ?? new Map<string, ChapterBody>(), cloud = arrival?.cloud as BookBody | undefined
    if (!cloud && !mine || cloud?.order.some(key => !own.has(key))) { incomplete.push(name); return }
    settleChapters(own, mine)
    const list = [...own.values()]
    let book = arrival ? settle<BookBody>(arrival, (...sides) => mergeBook(...sides, list)) : mine
    if (!book) return
    const order = completeOrder(book.order, list, [mine?.order, cloud?.order, (arrival?.base as BookBody | undefined)?.order])
    if (!same(order, book.order)) book = { ...book, order }
    docs.set(name, book)
    // The place to come back to has served its purpose.
    for (const body of list) if (!body.gone && body.after) {
      const { after: _, ...rest } = body
      docs.set(nameOf.chapter(body), rest)
    }
  })
  steps.end()

  function settleChapters(own: Map<string, ChapterBody>, mine: BookBody | undefined) {
    const put = (body: ChapterBody) => { own.set(body.id, body); docs.set(nameOf.chapter(body), body) }
    if (own.size && ![...own.values()].some(body => !body.gone)) {
      // Each device deleted a different one of the last chapters.
      const last = mine?.order.toReversed().map(key => own.get(key)).find(body => body && !(here.get(nameOf.chapter(body)) as ChapterBody | undefined)?.gone)
      if (last) {
        const back = { ...last, gone: false }
        put(back)
        notes.push({ id: derivedId('last chapter', back.id, hash(back.text)), of: nameOf.chapter(back), kind: 'lastChapter' })
        returned.set(nameOf.chapter(back), back)
      }
    }
    const live = [...own.values()].filter(body => !body.gone), joined = new Set(live.flatMap(body => body.joinedIds ?? []))
    for (let body of live) {
      const before = body
      // Its older words were counted into the chapter that took its text.
      if (returned.has(nameOf.chapter(body)) && joined.has(body.id) && body.frozen) body = without(body, 'frozen')
      if (body.split && !live.some(other => other.id === body.split?.from)) body = without(body, 'split')
      if (body !== before) put(body)
    }
  }

  const names = [...new Set([...here.keys(), ...docs.keys()])], bodies = names.map(name => (docs.get(name) ?? here.get(name)) as SyncBody)
  resolveOwners(bodies, docs.values())
  names.forEach((name, i) => {
    const body = bodies[i]
    if (body && body !== (docs.get(name) ?? here.get(name))) docs.set(name, body)
  })
  return { docs, notes, removals: removalsIn(docs, library), incomplete }
}
function without<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> & T {
  const result = { ...value }
  delete result[key]
  return result
}
function shownName(library: ReadonlyMap<string, SyncBody>, chapter: ChapterBody) {
  const book = library.get('book.' + chapter.book) as BookBody | undefined
  const chapters = (book?.order ?? []).map(id => id === chapter.id ? chapter : library.get('chapter.' + id) as ChapterBody)
  return book && chapters.includes(chapter) ? chapterName({ kind: book.kind, icon: book.icon, title: book.title, chapters }, chapter) : 'Chapter'
}

// Books from before word addresses hold one total for all their chapters.
// Convert a book whole, or its share of deleted chapters would be lost.
function modernize(arrivals: readonly Arrival[], library: ReadonlyMap<string, SyncBody>, steps: ReturnType<typeof attempts>) {
  const converted = new Map<string, SyncBody>(), books = new Set<string>()
  const result = arrivals.map(arrival => steps.try([arrival.name], () => {
    if (!changedBoth(arrival)) return arrival
    const sides = [arrival.cloud, arrival.here, arrival.base]
    if (sides.some(oldBook)) books.add(isChapter(arrival.cloud) ? arrival.cloud.book : (arrival.cloud as BookBody).id)
    if (!sides.some(oldPage)) return arrival
    const modern = (body?: SyncBody) => body && isDay(body) ? modernDay(body) : body
    return { ...arrival, cloud: modern(arrival.cloud) ?? arrival.cloud, base: modern(arrival.base), here: modern(arrival.here) }
  }) ?? arrival)
  for (const id of books) steps.try(steps.book(id), () => {
    const own = [...library].filter(([, body]) => isBook(body) ? body.id === id : isChapter(body) && body.book === id)
    const view = (side: (arrival: Arrival) => SyncBody | undefined) => {
      const bodies = new Map(own)
      for (const arrival of result) {
        const body = side(arrival)
        if (body && (isBook(body) ? body.id === id : isChapter(body) && body.book === id)) bodies.set(arrival.name, body)
      }
      const book = [...bodies.values()].find(isBook)
      if (!book) return new Map<string, SyncBody>()
      const modern = modernBook(book, [...bodies.values()].filter(isChapter))
      return new Map<string, SyncBody>([[nameOf.book(book), modern.book], ...modern.chapters.map(c => [nameOf.chapter(c), c] as const)])
    }
    const cloud = view(a => a.cloud), base = view(a => a.base), here = view(() => undefined)
    for (const [name, body] of here) if (!same(body, library.get(name))) converted.set(name, body)
    for (const [i, arrival] of result.entries()) {
      const now = cloud.get(arrival.name)
      if (now) result[i] = { ...arrival, cloud: now, base: arrival.base && base.get(arrival.name), here: arrival.here && here.get(arrival.name) }
    }
  })
  steps.end()
  return { arrivals: result, converted }
}

// Words that disappear here, unless the same delivery brings them elsewhere.
function tally(text: string) {
  const result = new Map<string, number>()
  for (const word of text.match(/[\p{L}\p{N}]+/gu) ?? []) result.set(word, (result.get(word) ?? 0) + 1)
  return result
}
function removalsIn(docs: ReadonlyMap<string, SyncBody>, library: ReadonlyMap<string, SyncBody>) {
  const added = new Map<string, number>(), removals: Removal[] = [], cuts: [Removal, Map<string, number>][] = []
  const joined = new Set([...docs.values()].flatMap(body => isChapter(body) && !body.gone ? body.joinedIds ?? [] : []))
  for (const [name, body] of docs) {
    const mine = library.get(name)
    if (!isDay(body) && !isChapter(body)) continue
    const before = mine && 'text' in mine && !(isChapter(mine) && mine.gone) ? tally(mine.text) : new Map<string, number>()
    const chapter = isChapter(body) && body.gone, after = chapter ? new Map<string, number>() : tally(body.text), lost = new Map<string, number>()
    for (const [word, n] of after) if (n > (before.get(word) ?? 0)) added.set(word, (added.get(word) ?? 0) + n - (before.get(word) ?? 0))
    for (const [word, n] of before) if (n > (after.get(word) ?? 0)) lost.set(word, n - (after.get(word) ?? 0))
    const words = [...before.values()].reduce((sum, n) => sum + n, 0)
    if (!lost.size || words <= 200 || chapter && joined.has(body.id)) continue
    cuts.push([{ name, title: body.title || (isChapter(body) ? shownName(library, mine as ChapterBody) : body.date), words, chapter }, lost])
  }
  for (const [removal, lost] of cuts) {
    let gone = 0
    for (const [word, n] of lost) gone += Math.max(0, n - (added.get(word) ?? 0))
    if (removal.chapter ? gone > 200 : gone > removal.words * 0.3) removals.push({ ...removal, words: gone })
  }
  return removals
}
