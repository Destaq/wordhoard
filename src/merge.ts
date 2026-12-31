// Combines two versions of the same writing. Nothing here reads a clock, a
// page or a store, so every device gets the same result from the same input.
// The rule behind all of it: a line disappears only when one side removed it
// from a version the other side had left alone. Everything else is kept.
import { derivedId, hash } from './hash.ts'
import { madeOn } from './host.ts'
import { addressedLetters, combined, firstOwners, sliceDocument, uniform, uniqueSource } from './origins.ts'
import { isChapter, isDay, same, type BadgesBody, type BookBody, type BookdayBody, type ChapterBody, type DayBody, type DeviceKind,
  type Doc, type DraftRow, type LegacyDay, type Pair, type Provenance, type SyncBody } from './records.ts'
import { straighten } from './quotes.ts'
import { castLimit, isRecord, type CastEdit, type Chapter } from './types.ts'

export { canonical } from './records.ts'
export type Base<Body = SyncBody> = { kind: 'base', body: Body } | { kind: 'none' }
/** Something to tell the writer. cloud and here hold both full originals. */
export interface Note {
  id: string
  of: string
  kind: 'pair' | 'title' | 'returned' | 'beside' | 'lastChapter' | 'cast' | 'row'
  pair?: string
  cloud?: string
  here?: string
}
export interface Merged<Body = SyncBody> {
  body: Body
  notes: Note[]
  // Words here that are not in the result.
  removed: number
}
export interface MergedDoc extends Doc {
  made: Pair[]
  returned: Pair[]
}

// A line is a paragraph in the editor. Its break can be LF or CRLF. Blank
// lines belong to the paragraph below them and are never compared.
interface Line { text: string, above: number, start: number, end: number, next: number }
interface Lines { doc: Doc, lines: Line[], end: number }
export function linesOf(doc: Doc): Lines {
  const lines: Line[] = []
  let above = 0, start = 0, end = 0
  for (const { index, 0: mark } of doc.text.matchAll(/\r?\n|$/g)) {
    const text = doc.text.slice(start, index), next = index + mark.length
    if (text.trim()) {
      lines.push({ text, above, start, end: index, next })
      above = next
      end = index
    }
    start = next
    if (!mark) break
  }
  return { doc, lines, end }
}

/** The longest list of lines two texts have in common, as pairs of positions. */
export function commonLines(a: readonly string[], b: readonly string[]): [number, number][] {
  let first = 0, last = 0
  while (first < a.length && first < b.length && a[first] === b[first]) first++
  while (last < a.length - first && last < b.length - first && a[a.length - 1 - last] === b[b.length - 1 - last]) last++
  const result: [number, number][] = []
  for (let i = 0; i < first; i++) result.push([i, i])
  const left = a.slice(first, a.length - last), right = b.slice(first, b.length - last)
  for (const [i, j] of middle(left, right)) result.push([first + i, first + j])
  for (let i = last; i > 0; i--) result.push([a.length - i, b.length - i])
  return result
}
function middle(a: string[], b: string[]): [number, number][] {
  const n = a.length, m = b.length, result: [number, number][] = []
  if (!n || !m) return result
  if (n * m > 4_000_000) return anchored(a, b)
  const width = m + 1, best = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    best[i * width + j] = a[i] === b[j] ? (best[(i + 1) * width + j + 1] ?? 0) + 1 :
      Math.max(best[(i + 1) * width + j] ?? 0, best[i * width + j + 1] ?? 0)
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) result.push([i++, j++])
    else if ((best[(i + 1) * width + j] ?? 0) >= (best[i * width + j + 1] ?? 0)) i++
    else j++
  }
  return result
}
// Two very long texts with changes far apart. Lines found once on both sides
// split them into short stretches.
function anchored(a: string[], b: string[]): [number, number][] {
  const once = (lines: string[]) => {
    const at = new Map<string, number>()
    lines.forEach((line, i) => at.set(line, at.has(line) ? -1 : i))
    return at
  }
  const left = once(a), right = once(b), tails: { i: number, j: number, before?: typeof tails[number] }[] = []
  for (const [line, i] of left) {
    const j = right.get(line) ?? -1
    if (i < 0 || j < 0) continue
    let low = 0, high = tails.length
    while (low < high) {
      const mid = low + high >>> 1
      if ((tails[mid]?.j ?? 0) < j) low = mid + 1
      else high = mid
    }
    tails[low] = { i, j, before: tails[low - 1] }
  }
  const anchors: [number, number][] = []
  for (let step = tails.at(-1); step; step = step.before) anchors.push([step.i, step.j])
  anchors.reverse()
  const result: [number, number][] = []
  if (!anchors.length) {
    // Nothing but repeated lines. Any common order will do.
    for (let i = 0, j = 0; i < a.length; i++) {
      const k = b.indexOf(a[i] ?? '', j)
      if (k >= 0) { result.push([i, k]); j = k + 1 }
    }
    return result
  }
  let i = 0, j = 0
  for (const [x, y] of [...anchors, [a.length, b.length] as const]) {
    for (const [p, q] of commonLines(a.slice(i, x), b.slice(j, y))) result.push([i + p, j + q])
    if (x < a.length) result.push([x, y])
    i = x + 1
    j = y + 1
  }
  return result
}

// Where one side stands against the base: the lines it kept, and the new
// ones it put before a base line or in place of one.
interface Side extends Lines { kept: (number | undefined)[], before: number[][], instead: number[][] }
function side(base: Lines, doc: Doc): Side {
  const own = linesOf(doc), size = base.lines.length
  const kept = Array<number | undefined>(size).fill(undefined)
  const before = Array.from({ length: size + 1 }, (): number[] => []), instead = Array.from({ length: size }, (): number[] => [])
  let from = 0, at = 0
  for (const [i, j] of [...commonLines(base.lines.map(l => l.text), own.lines.map(l => l.text)), [size, own.lines.length] as const]) {
    for (let line = at; line < j; line++) {
      const place = i > from ? instead[Math.min(from + line - at, i - 1)] : before[i]
      place?.push(line)
    }
    if (i < size) kept[i] = j
    from = i + 1
    at = j + 1
  }
  return { ...own, kept, before, instead }
}

interface Piece { doc: Doc, start: number, end: number }
interface Item { cloud?: Line, here?: Line, base?: Line, head?: Piece, tail?: Piece }
const literal = (text: string): Piece => ({ doc: { text, origins: uniform(text, 'pasted') }, start: 0, end: text.length })
const cut = ({ doc, start, end }: Piece) => doc.text.slice(start, end)
// One side changed it: that side. Both did, or there is nothing to compare: the cloud's.
const pick = <T>(base: T | undefined, cloud: T, here: T, known = true) => known && same(base, cloud) ? here : cloud

export function mergeText(base: Doc | undefined, cloud: Doc, here: Doc, pairs: readonly Pair[] = [], keep = false): MergedDoc {
  const old = linesOf(base ?? { text: '' }), theirs = side(old, cloud), ours = side(old, here)
  const items: Item[] = [], made: Pair[] = [], returned: Pair[] = []

  // Opposite choices between two versions of a paragraph: neither goes.
  const guarded = new Set<number>()
  for (const pair of pairs) {
    const of = (key: string) => old.lines.flatMap((line, i) => hash(line.text) === key ? [i] : [])
    const seconds = of(pair.b)
    for (const i of of(pair.a)) {
      const j = seconds.find(j => (theirs.kept[i] === undefined) !== (ours.kept[i] === undefined) &&
        (theirs.kept[j] === undefined) === (ours.kept[i] === undefined) && (ours.kept[j] === undefined) === (theirs.kept[i] === undefined))
      if (j === undefined) continue
      guarded.add(i).add(j)
      returned.push(pair)
      break
    }
  }

  function place(left: readonly number[], right: readonly number[], replaced?: Line) {
    const a = left.flatMap(i => theirs.lines[i] ?? []), b = right.flatMap(i => ours.lines[i] ?? [])
    const only = a[0], own = b[0]
    if (replaced && only && own && a.length === 1 && b.length === 1) {
      const joined = addedAtEnd(replaced.text, only, own, cloud, here)
      if (joined) return void items.push(joined)
    }
    const shared = commonLines(a.map(l => l.text), b.map(l => l.text))
    let i = 0, j = 0
    for (const [x, y] of [...shared, [a.length, b.length] as const]) {
      for (; i < x; i++) items.push({ cloud: a[i] })
      for (; j < y; j++) items.push({ here: b[j] })
      if (x < a.length) items.push({ cloud: a[i++], here: b[j++] })
    }
    if (!replaced) return
    const first = a.find((_, i) => !shared.some(([x]) => x === i)), second = b.find((_, j) => !shared.some(([, y]) => y === j))
    if (!first || !second) return
    const { origins, ids, sources } = sliceDocument(here, second.start, second.end)
    const keys = [hash(first.text), hash(second.text)] as const
    made.push({ id: derivedId('pair', ...keys, String(made.length)), a: keys[0], b: keys[1],
      second: { origins, ...(ids && { ids }), ...(sources && { sources }) } })
  }
  function arrange() {
    items.length = made.length = 0
    for (let i = 0; i <= old.lines.length; i++) {
      place(theirs.before[i] ?? [], ours.before[i] ?? [])
      const line = old.lines[i]
      if (!line) continue
      const left = theirs.lines[theirs.kept[i] ?? -1], right = ours.lines[ours.kept[i] ?? -1]
      // Asked not to delete anything: a line the cloud rewrote is an edit, a line it dropped stays.
      const stays = keep && right && !left && !(theirs.instead[i] ?? []).some(j => rewritten(line.text, theirs.lines[j]?.text ?? ''))
      if (left && right || (left || right) && (guarded.has(i) || stays)) items.push({ cloud: left, here: right, base: line })
      place(theirs.instead[i] ?? [], ours.instead[i] ?? [], line)
    }
  }
  arrange()
  // A line stood twice, and each side took out another one. Both still have it
  // once, so it isn't deleted. It stays where the cloud has it.
  const there = new Set(items.flatMap(({ cloud, here, tail }) => tail ? [] : [cloud, here].flatMap(line => line?.text ?? [])))
  const mine = new Set(ours.lines.map(line => line.text)), known = guarded.size
  for (const [i, { text }] of old.lines.entries()) if (theirs.kept[i] !== undefined && mine.has(text) && !there.has(text)) { guarded.add(i); there.add(text) }
  if (guarded.size > known) arrange()

  const text = compose(eachTime(items, old, theirs, ours), base ? old : undefined, theirs, ours)
  return { ...text, made, returned }
}

// A line such as *** can stand in a text many times. When one side moved a
// copy and the other added one, both can look like the same new line. Write
// it twice then, so that each side finds as many as it can expect.
function eachTime(items: Item[], old: Lines, theirs: Lines, ours: Lines) {
  const shared = new Set(items.flatMap(({ cloud, here, base }) => cloud && here && !base ? [cloud.text] : []))
  if (!shared.size) return items
  const count = ({ lines }: { lines: readonly { text: string }[] }) => {
    const result = new Map<string, number>()
    for (const { text } of lines) if (shared.has(text)) result.set(text, (result.get(text) ?? 0) + 1)
    return (text: string) => result.get(text) ?? 0
  }
  const was = count(old), a = count(theirs), b = count(ours)
  const now = count({ lines: items.flatMap(({ cloud, here, tail }) => tail ? [] : cloud ?? here ?? []) })
  const short = new Map([...shared].map(text => [text, Math.max(a(text) - Math.max(0, was(text) - b(text)), b(text) - Math.max(0, was(text) - a(text))) - now(text)]))
  return items.flatMap((item): Item[] => {
    const { cloud, here, base } = item, missing = cloud && here && !base ? short.get(cloud.text) ?? 0 : 0
    if (!cloud || missing <= 0) return [item]
    short.set(cloud.text, missing - 1)
    return [{ cloud }, { here }]
  })
}

const wordsIn = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}’'-]*/gu) ?? []
function rewritten(old: string, now: string) {
  const left = new Set(wordsIn(now)), words = wordsIn(old)
  return words.length > 0 && words.filter(word => left.has(word)).length * 2 >= words.length
}

// Text added after the same line on both sides, or on one side while the
// other changed its beginning. The only merge inside a paragraph. A device also
// evens out the quotes of a paragraph that is worked on. Its words are still the
// same then, letter for letter, and the curly ones stay.
function addedAtEnd(old: string, cloud: Line, here: Line, theirs: Doc, ours: Doc): Item | undefined {
  if (cloud.text === here.text) return
  const was = straighten(old), there = straighten(cloud.text), mine = straighten(here.text), size = old.length
  const curly = (text: string) => text.match(/[“”„‘’‚]/g)?.length ?? 0
  if (there === mine) return curly(cloud.text) >= curly(here.text) ? { cloud } : { here }
  // Only whole words: "ca" is not the beginning of "came" to whoever wrote it.
  const further = (long: string, short: string) => long.startsWith(short) && short.includes(was) &&
    !(/[\p{L}\p{M}\p{N}]$/u.test(short) && /^[\p{L}\p{M}\p{N}]/u.test(long.slice(short.length)))
  const rest = (doc: Doc, line: Line, from: number): Piece => ({ doc, start: line.start + from, end: line.end })
  if (further(there, mine))
    return curly(cloud.text.slice(0, mine.length)) >= curly(here.text) ? { cloud } : { here, tail: rest(theirs, cloud, mine.length) }
  if (further(mine, there))
    return curly(here.text.slice(0, there.length)) >= curly(cloud.text) ? { here } : { cloud, tail: rest(ours, here, there.length) }
  const ending = size >= 20 && was.slice(-20)
  if (!ending) return
  // The whole line can still be there after a new beginning.
  const whole = (longer: Line, text: string, other: Line) => text.endsWith(was) && curly(other.text.slice(0, size)) > curly(longer.text.slice(-size))
  if (there.startsWith(was) && mine.endsWith(ending))
    return whole(here, mine, cloud) ? { cloud, head: { doc: ours, start: here.start, end: here.end - size } } : { here, tail: rest(theirs, cloud, size) }
  if (mine.startsWith(was) && there.endsWith(ending))
    return whole(cloud, there, here) ? { here, head: { doc: theirs, start: cloud.start, end: cloud.end - size } } : { cloud, tail: rest(ours, here, size) }
}

function compose(items: Item[], old: Lines | undefined, theirs: Lines, ours: Lines): Doc {
  const breakOf = (from: Lines, line?: Line): Piece | undefined =>
    line && line.next > line.end ? { doc: from.doc, start: line.end, end: line.next } : undefined
  // A first paragraph has nothing above it. That says nothing about the
  // blank lines it should have once another one stands before it.
  const aboveOf = (from: Lines, line: Line | undefined, opens: boolean): Piece | undefined =>
    line && (opens || line.above > 0) ? { doc: from.doc, start: line.above, end: line.start } : undefined
  const changed = (base: Piece | undefined, cloud?: Piece, here?: Piece) =>
    cloud && here ? base && cut(base) === cut(cloud) ? here : cloud : cloud ?? here
  const spacing = (from: Lines) => { const second = from.lines[1]; return second && { doc: from.doc, start: second.above, end: second.start } }
  const usual = [theirs, ours].some(from => from.doc.text.includes('\r\n')) ? '\r\n' : '\n'

  // The same words on both sides, but maybe not the same addresses: "Mac 0."
  // typed above "Mac 1." can take over the first word of the line below. The
  // side that changed them goes with its other lines, or a word counts twice
  // or not at all.
  const addresses = (from: Lines, line: Line) => sliceDocument(from.doc, line.start, line.end).ids ?? {}
  const fromCloudSide = (cloud: Line, here: Line, base?: Line) => {
    const letters = addressedLetters(theirs.doc, cloud.start, cloud.end) - addressedLetters(ours.doc, here.start, here.end)
    if (letters) return letters > 0
    const there = addresses(theirs, cloud)
    if (old && base) return !same(addresses(old, base), there)
    // Without a common version, an address can already belong to a line that
    // only one side has. The line goes with the side where it is still free.
    if (same(addresses(ours, here), there)) return true
    alone ??= [new Set(items.flatMap(item => item.cloud ? [] : addressed(ours, item.here))), new Set(items.flatMap(item => item.here ? [] : addressed(theirs, item.cloud)))]
    const [onlyHere, onlyThere] = alone
    return !addressed(theirs, cloud).some(letter => onlyHere.has(letter)) || addressed(ours, here).some(letter => onlyThere.has(letter))
  }
  let alone: [Set<string>, Set<string>] | undefined
  const addressed = (from: Lines, line?: Line) => {
    const { ids = {}, origins = [] } = line ? sliceDocument(from.doc, line.start, line.end) : {}
    return !Array.isArray(origins) ? [] : origins.flatMap(([start, end], i) => {
      const id = ids[i]
      return id ? Array.from({ length: end - start }, (_, n) => `${id[0]} ${id[1] + n}`) : []
    })
  }

  const pieces: Piece[] = []
  let fromCloud = true, fromHere = true
  for (const [i, { cloud, here, base, head, tail }] of items.entries()) {
    const opens = !i, was = old && aboveOf(old, base, opens && base?.above === 0)
    const firstHere = [cloud, here].filter(line => line?.above === 0)
    const above = opens && !firstHere.length ? undefined :
      changed(was, opens && cloud?.above !== 0 ? undefined : aboveOf(theirs, cloud, opens), opens && here?.above !== 0 ? undefined : aboveOf(ours, here, opens)) ??
        (opens ? undefined : was ?? spacing(cloud ? theirs : ours))
    if (above) pieces.push(above)
    const useCloud = cloud && (!here || fromCloudSide(cloud, here, base))
    const source = useCloud ? theirs : ours, line = useCloud ? cloud : here
    if (!line) continue
    if (useCloud) fromHere = false
    else fromCloud = false
    if (head) pieces.push(head)
    pieces.push({ doc: source.doc, start: line.start, end: line.end })
    if (tail) pieces.push(tail)
    if (head || tail) fromCloud = fromHere = false
    if (i < items.length - 1) pieces.push(changed(old && breakOf(old, base), breakOf(theirs, cloud), breakOf(ours, here)) ?? literal(usual))
  }
  const rest = (from?: Lines): Piece | undefined => from?.lines.length ? { doc: from.doc, start: from.end, end: from.doc.text.length } : undefined
  const ending = items.length || !theirs.lines.length && !ours.lines.length ?
    items.length ? changed(rest(old), rest(theirs), rest(ours)) :
      changed(old && { doc: old.doc, start: 0, end: old.doc.text.length }, { doc: theirs.doc, start: 0, end: theirs.doc.text.length },
        { doc: ours.doc, start: 0, end: ours.doc.text.length }) : undefined
  if (ending) pieces.push(ending)

  const text = pieces.map(cut).join('')
  // Nothing was taken from the other side, so keep this one's as it is.
  for (const [all, { doc }, other] of [[fromCloud, theirs, ours], [fromHere, ours, theirs]] as const)
    if (all && doc.text === text && (doc.origins || !other.doc.origins)) return bare(doc)
  return bare(combined(joinPieces(pieces).map(({ doc, start, end }) => sliceDocument(doc, start, end))))
}
// Neighbours cut from the same text are one passage again.
function joinPieces(pieces: Piece[]) {
  const result: Piece[] = []
  for (const piece of pieces) {
    const last = result.at(-1)
    if (last && last.doc === piece.doc && last.end === piece.start) result[result.length - 1] = { ...last, end: piece.end }
    else result.push(piece)
  }
  return result
}
const bare = ({ text, origins, ids, sources }: Doc): Doc =>
  ({ text, ...(origins && { origins }), ...(ids && Object.keys(ids).length && { ids }), ...(sources && Object.keys(sources).length && { sources }) })

/** Is every paragraph here also there, in the same order? Then nothing needs keeping twice. */
export function contains(there: string, here: string) {
  const lines = linesOf({ text: there }).lines
  let at = 0
  return linesOf({ text: here }).lines.every(({ text }) => {
    while (at < lines.length && lines[at]?.text !== text) at++
    return at++ < lines.length
  })
}

function removedWords(before: string, after: string) {
  const left = new Map<string, number>()
  for (const word of wordsIn(after)) left.set(word, (left.get(word) ?? 0) + 1)
  return wordsIn(before).filter(word => {
    const n = left.get(word) ?? 0
    left.set(word, n - 1)
    return n <= 0
  }).length
}

function mergePairs(base: Pair[] | undefined, cloud: Pair[] = [], here: Pair[] = [], doc: MergedDoc) {
  const result = new Map<string, Pair>()
  const lines = new Set(linesOf(doc).lines.map(line => hash(line.text)))
  const has = (pairs: Pair[], id: string) => pairs.some(pair => pair.id === id)
  for (const pair of [...cloud, ...here]) {
    if (base && has(base, pair.id) && !(has(cloud, pair.id) && has(here, pair.id))) continue
    if (!result.has(pair.id)) result.set(pair.id, pair)
  }
  for (const pair of [...doc.returned, ...doc.made]) result.set(pair.id, pair)
  const kept = [...result.values()].filter(pair => lines.has(pair.a) && lines.has(pair.b))
  return kept.length ? { pairs: kept.sort((a, b) => a.id < b.id ? -1 : 1) } : {}
}

// Frozen counts from older versions: take the larger number under each key.
function larger<T>(cloud: T, here: T): T {
  if (cloud === undefined) return here
  if (typeof cloud === 'number' && typeof here === 'number') return Math.max(cloud, here) as T
  if (isRecord(cloud) && isRecord(here)) {
    const result: Record<string, unknown> = { ...cloud }
    for (const key of Object.keys(here)) result[key] = larger(result[key], here[key])
    return result as T
  }
  return cloud
}
const largest = <T>(base: T | undefined, cloud: T, here: T, known: boolean) =>
  known && same(base, cloud) ? here : known && same(base, here) ? cloud : larger(cloud, here)

const present = <T extends object>(value: T): T => {
  for (const key in value) if (value[key] === undefined) delete value[key]
  return value
}
function titles(name: string, base: string | undefined, cloud: string | undefined, here: string | undefined, known: boolean, notes: Note[]) {
  // Without a common version, no title there doesn't mean that someone took this one away.
  const title = known ? pick(base, cloud, here) : cloud || here
  if (here && title !== here && !(known && same(base, here)))
    notes.push({ id: derivedId('title', name, here), of: name, kind: 'title', cloud: cloud ?? '', here })
  return title
}
function documentNotes(name: string, doc: MergedDoc, cloud: string, here: string): Note[] {
  return [...doc.made, ...doc.returned].map(pair => ({ id: derivedId('note', name, pair.id, hash(cloud), hash(here)), of: name, kind: 'pair', pair: pair.id, cloud, here }))
}

export function mergeDay(base: Base<DayBody>, cloud: DayBody, here: DayBody, keep = false): Merged<DayBody> {
  const old = base.kind === 'base' ? base.body : undefined, known = !!old, name = 'day.' + cloud.date, notes: Note[] = []
  const doc = mergeText(old, cloud, here, old?.pairs, keep)
  const legacy = largest<LegacyDay | undefined>(old?.legacy, cloud.legacy, here.legacy, known)
  const body = present<DayBody>({ date: cloud.date, title: titles(name, old?.title, cloud.title, here.title, known, notes),
    ...bare(doc), goal: pick(old?.goal, cloud.goal, here.goal, known), legacy, ...mergePairs(old?.pairs, cloud.pairs, here.pairs, doc) })
  notes.push(...documentNotes(name, doc, cloud.text, here.text))
  return { body, notes, removed: removedWords(here.text, body.text) }
}

export interface Here {
  from: DeviceKind
  // The name shown for an untitled chapter, such as Chapter 4.
  shown?: string
  keep?: boolean
}

export function mergeChapter(base: Base<ChapterBody>, cloud: ChapterBody, here: ChapterBody, { from, shown = 'Chapter', keep }: Here = { from: 'mac' }):
    Merged<ChapterBody> & { extra?: ChapterBody } {
  const name = 'chapter.' + cloud.id, notes: Note[] = []
  if (base.kind === 'none') return beside(name, cloud, here, from, shown)
  const old = base.body, wrote = (side: ChapterBody) => side.text !== old.text || side.title !== old.title
  // An edit beats a deletion made without having seen it.
  const gone = cloud.gone && here.gone || cloud.gone && !here.gone && !old.gone && !wrote(here) && !keep ||
    here.gone && !cloud.gone && !old.gone && !wrote(cloud)
  const doc = mergeText(old, cloud, here, old.pairs, keep)
  const body = present<ChapterBody>({ id: cloud.id, book: cloud.book, title: titles(name, old.title, cloud.title, here.title, true, notes) ?? '',
    ...bare(doc), gone, after: gone ? pick(old.after, cloud.after, here.after) ?? cloud.after ?? here.after : cloud.gone ? cloud.after : here.gone ? here.after : undefined,
    split: pick(old.split, cloud.split, here.split), joinedIds: union(cloud.joinedIds, here.joinedIds), frozen: largest(old.frozen, cloud.frozen, here.frozen, true),
    firstPaste: pick(old.firstPaste, cloud.firstPaste, here.firstPaste), startedHere: pick(old.startedHere, cloud.startedHere, here.startedHere),
    legacy: largest(old.legacy, cloud.legacy, here.legacy, true), ...mergePairs(old.pairs, cloud.pairs, here.pairs, doc) })
  if (!gone) notes.push(...documentNotes(name, doc, cloud.text, here.text))
  if (!gone && !old.gone && cloud.gone !== here.gone && !keep)
    notes.push({ id: derivedId('returned', name, hash(body.text)), of: name, kind: 'returned', cloud: cloud.text, here: here.text })
  return { body, notes, removed: here.gone ? 0 : gone ? wordsIn(here.text).length : removedWords(here.text, body.text) }
}
function union(cloud: string[] = [], here: string[] = []) {
  const all = [...new Set([...cloud, ...here])]
  return all.length ? all.slice(-10000) : undefined
}

// Two chapters with no common version. When one holds every paragraph of the
// other there is nothing to keep twice. Otherwise mixing them would spoil
// both, so ours goes in after the cloud's as a chapter of its own.
function beside(name: string, cloud: ChapterBody, here: ChapterBody, from: DeviceKind, shown: string): Merged<ChapterBody> & { extra?: ChapterBody } {
  const covered = here.gone || contains(cloud.text, here.text) || !cloud.gone && contains(here.text, cloud.text), notes: Note[] = []
  if (covered) {
    // Never take a deletion from a version we can't place.
    const alive = cloud.gone && here.gone ? cloud : present({ ...cloud, gone: false, after: cloud.gone ? cloud.after : undefined })
    const doc = here.gone ? cloud : mergeText(undefined, cloud, here)
    const title = titles(name, undefined, cloud.title, here.gone ? undefined : here.title, false, notes) ?? ''
    return { body: present({ ...alive, title, ...bare(doc), joinedIds: union(cloud.joinedIds, here.gone ? [] : here.joinedIds),
      frozen: here.gone ? cloud.frozen : larger(cloud.frozen, here.frozen) }), notes, removed: 0 }
  }
  const extra: Doc & Pick<Chapter, 'joinedIds'> = bare(here)
  // Letters in both keep their credit in the chapter that stays.
  if (!cloud.gone) uniqueSource(extra, [cloud])
  const id = derivedId('beside', name, hash(cloud.text), hash(here.text))
  notes.push({ id: derivedId('beside note', id), of: name, kind: 'beside', cloud: cloud.text, here: here.text })
  return { body: present({ ...cloud, frozen: larger(cloud.frozen, here.frozen) }), notes, removed: 0, extra: present({ ...bare(extra), id, book: cloud.book,
    // Both stores limit a title to 4 KB.
    title: `${here.title && here.title.length <= 1000 ? here.title : shown} (from ${madeOn[from]})`, joinedIds: here.joinedIds, firstPaste: here.firstPaste, startedHere: here.startedHere, gone: false, after: cloud.id }) }
}

function mergeCast(base: CastEdit[] | undefined, cloud: CastEdit[] = [], here: CastEdit[] = [], name: string, notes: Note[]) {
  const old = new Map(base), theirs = new Map(cloud), ours = new Map(here), result: CastEdit[] = []
  for (const key of new Set([...theirs.keys(), ...ours.keys()])) {
    const as = pick(old.get(key), theirs.get(key), ours.get(key), !!base) ?? (base ? undefined : ours.get(key))
    if (as !== undefined) result.push([key, as])
  }
  if (result.length > castLimit) {
    const left = result.splice(castLimit)
    notes.push({ id: derivedId('cast', name, ...left.flat()), of: name, kind: 'cast', here: left.map(([a, b]) => a + ' → ' + b).join('\n') })
  }
  return result.length ? result : undefined
}

// Chapters are placed after the one they followed. Only a chapter that isn't
// in the longest unmoved run counts as moved.
function moved(base: readonly string[], now: readonly string[]) {
  const old = base.filter(id => now.includes(id)), stay = new Set(commonLines(old, now.filter(id => base.includes(id))).map(([i]) => old[i]))
  return new Set(old.filter(id => !stay.has(id)))
}
function insertAfter(list: string[], id: string, order: readonly string[]) {
  for (let i = order.indexOf(id) - 1; i >= 0; i--) {
    const at = list.indexOf(order[i] ?? '')
    if (at >= 0) return void list.splice(at + 1, 0, id)
  }
  list.unshift(id)
}
export function mergeOrder(base: readonly string[] | undefined, cloud: readonly string[], here: readonly string[]) {
  if (base && same(base, cloud)) return [...here]
  const result = [...cloud]
  if (base && same(base, here)) return result
  if (base) {
    const theirs = moved(base, cloud), ours = moved(base, here)
    for (const id of here) if (ours.has(id) && !theirs.has(id) && result.includes(id)) {
      result.splice(result.indexOf(id), 1)
      insertAfter(result, id, here)
    }
  }
  for (const id of here) if (!result.includes(id) && !base?.includes(id)) insertAfter(result, id, here)
  return result
}
/** Leaves out deleted chapters and puts back every other one the list forgot. */
export function completeOrder(order: readonly string[], chapters: readonly ChapterBody[], known: readonly (readonly string[] | undefined)[] = []) {
  const live = new Map(chapters.filter(c => !c.gone).map(c => [c.id, c]))
  const followed = new Map(chapters.flatMap(c => c.after ? [[c.id, c.after] as const] : []))
  const result = [...new Set(order)], missing = [...live.values()].filter(c => !result.includes(c.id)).sort((a, b) => a.id < b.id ? -1 : 1)
  // A deleted chapter still marks the place of the one that followed it.
  const place = (c: ChapterBody, last: boolean) => {
    const seen = new Set<string>()
    for (let id = followed.get(c.id); id && !seen.has(id); id = followed.get(id)) {
      seen.add(id)
      if (result.includes(id)) return result.splice(result.indexOf(id) + 1, 0, c.id), true
      if (!last && missing.some(other => other.id === id && other !== c)) return false
    }
    if (!last) return false
    const list = known.find(ids => ids?.includes(c.id))
    if (list) insertAfter(result, c.id, list)
    else result.push(c.id)
    return true
  }
  for (const last of [false, true]) for (let again = true; again;) {
    again = false
    for (const c of missing) if (!result.includes(c.id) && place(c, last)) again = true
  }
  return result.filter(id => live.has(id))
}

export function mergeBook(base: Base<BookBody>, cloud: BookBody, here: BookBody, chapters: readonly ChapterBody[]): Merged<BookBody> {
  const old = base.kind === 'base' ? base.body : undefined, known = !!old, name = 'book.' + cloud.id, notes: Note[] = []
  const order = completeOrder(mergeOrder(old?.order, cloud.order, here.order), chapters, [here.order, cloud.order, old?.order])
  // As with the title.
  const kept = <Key extends 'sceneBreak' | 'icon' | 'target'>(key: Key) => old ? pick(old[key], cloud[key], here[key]) : cloud[key] ?? here[key]
  const body = present<BookBody>({ id: cloud.id, title: titles(name, old?.title, cloud.title, here.title, known, notes) ?? '',
    kind: pick(old?.kind, cloud.kind, here.kind, known), archived: pick(old?.archived, cloud.archived, here.archived, known),
    target: kept('target'), cast: mergeCast(old && (old.cast ?? []), cloud.cast, here.cast, name, notes), order,
    sceneBreak: kept('sceneBreak'), icon: kept('icon'),
    frozen: largest(old?.frozen, cloud.frozen, here.frozen, known), legacyFloors: largest(old?.legacyFloors, cloud.legacyFloors, here.legacyFloors, known),
    legacy: largest(old?.legacy, cloud.legacy, here.legacy, known) })
  return { body, notes, removed: 0 }
}

/** `keep`: nothing may be deleted, as in the store, which refuses a day with a copy missing. */
export function mergeBookday(base: Base<BookdayBody>, cloud: BookdayBody, here: BookdayBody, keep = false): Merged<BookdayBody> {
  const old = base.kind === 'base' ? base.body : undefined, notes: Note[] = [], rows: DraftRow[] = []
  const by = (body?: BookdayBody) => new Map(body?.rows.map(row => [row.chapterId, row]))
  const before = by(old), theirs = by(cloud), ours = by(here)
  for (const key of new Set([...theirs.keys(), ...ours.keys()])) {
    const was = before.get(key), a = theirs.get(key), b = ours.get(key)
    let row = a ?? b
    if (was && same(was, a)) row = b
    else if (was && same(was, b)) row = a
    else if (a && b && !same(a, b)) {
      row = b.updatedAt > a.updatedAt ? b : a
      const other = row === a ? b : a
      if (other.text && other.text !== row.text) notes.push({ id: derivedId('row', cloud.date, cloud.book, key, hash(other.text)),
        of: `bookday.${cloud.date}.${cloud.book}`, kind: 'row', cloud: a.text, here: b.text })
    }
    if (keep) row ??= a ?? b
    if (row) rows.push(row)
  }
  rows.sort((a, b) => a.chapterId < b.chapterId ? -1 : a.chapterId > b.chapterId ? 1 : 0)
  const order = cloud.order && here.order ? mergeOrder(old?.order, cloud.order, here.order) : cloud.order ?? here.order
  return { body: present({ date: cloud.date, book: cloud.book, rows, order }), notes, removed: 0 }
}
export function mergeBadges(cloud: BadgesBody, here: BadgesBody): BadgesBody {
  const earned = { ...cloud.earned }
  for (const [key, date] of Object.entries(here.earned)) if (!earned[key] || date < earned[key]) earned[key] = date
  return { earned }
}

/**
 * The same passage in two documents is counted in the first: pages by date,
 * then books and chapters by ID, then by place. Every device picks the same one.
 * Replaces the bodies that change, so nothing compared before is altered.
 */
export function resolveOwners(docs: SyncBody[], changed?: Iterable<SyncBody>) {
  const live = docs.flatMap((body, at) => isDay(body) || isChapter(body) && !body.gone ? [{ body, at, key: isDay(body) ? body.date : body.book + body.id, page: isDay(body) }] : [])
    .sort((a, b) => a.page !== b.page ? a.page ? -1 : 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  let only: Set<string> | undefined
  if (changed) {
    only = new Set()
    for (const body of changed) if ('ids' in body) for (const [id] of Object.values(body.ids ?? {})) only.add(id)
  }
  for (const [i, doc] of firstOwners(live.map(({ body }) => body), only)) {
    const owner = live[i]
    if (!owner) continue
    const { origins, ids, sources, ...rest } = owner.body
    docs[owner.at] = present({ ...rest, ...bare(doc) })
  }
}

/**
 * When the first of two kept versions is gone, the second takes back its own
 * credit. Another document may hold the first by now, so settle that after.
 */
export function restoreSecond<T extends Doc & { pairs?: Pair[] }>(doc: T): T {
  if (!doc.pairs?.length) return doc
  const lines = linesOf(doc).lines, byHash = new Map(lines.map(line => [hash(line.text), line]))
  let next = doc
  const pairs = doc.pairs.filter(pair => {
    const second = byHash.get(pair.b)
    if (byHash.has(pair.a)) return !!second
    if (second && addressedLetters(next, second.start, second.end) <
        addressedLetters({ text: '', ...pair.second } as Provenance & { text: string }, 0, second.end - second.start)) {
      const own = { text: second.text, ...pair.second }
      const { origins, ids, sources, ...rest } = next
      next = { ...rest, ...bare(combined([sliceDocument(next, 0, second.start), own, sliceDocument(next, second.end, next.text.length)])) } as T
    }
    return false
  })
  if (pairs.length === doc.pairs.length) return doc
  // An edited first version still holds most of its letters.
  const { pairs: _, origins, ids, sources, ...rest } = next
  return { ...rest, ...bare(firstOwners([next]).get(0) ?? next), ...(pairs.length && { pairs }) } as T
}
