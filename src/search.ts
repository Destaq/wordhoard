import { fullDate } from './journal.ts'
import { bookDefinitions } from './references.ts'
import { searchText } from './search-text.ts'

type Scope = '' | 'journal' | 'manuscripts'
interface Term { value: string, exact: boolean }
interface Query { groups: Term[][], excluded: Term[], scope: Scope, year: string }

export function parseQuery(query: string): Query {
  const groups: Term[][] = [], excluded: Term[] = []
  let group: Term[] = [], scope: Scope = '', year = ''
  for (const [raw] of query.replace(/[“”]/gu, '"').matchAll(/-?"[^"]*"?|\S+/gu)) {
    const filter = raw.toLowerCase()
    if (filter === 'in:journal') scope = 'journal'
    else if (filter === 'in:manuscripts') scope = 'manuscripts'
    else if (/^year:\d{4}$/.test(filter)) year = filter.slice(5)
    else if (raw === 'OR') {
      if (group.length) groups.push(group)
      group = []
    } else {
      // A literal --> is part of ordinary prose, never an exclusion.
      const negative = /^-["\p{L}\p{N}]/u.test(raw)
      const body = negative ? raw.slice(1) : raw
      const value = body.replace(/^"|"$/g, '').trim()
      if (value) (negative ? excluded : group).push({value, exact:negative || body.startsWith('"')})
    }
  }
  if (group.length) groups.push(group)
  return {groups, excluded, scope, year}
}

type Destination = {date: string} | {id: string, chapter: string, archived: boolean}
export type SearchDocument = Destination & {title: string, text: string, updatedAt: number}

export const searchYear = (doc: SearchDocument) => 'date' in doc ? doc.date.slice(0, 4) :
  String(new Date(doc.updatedAt).getFullYear())

interface Indexed {
  destination: Destination
  title: string
  body: ReturnType<typeof searchText>
  year: string
  updatedAt: number
}
interface SearchIndex { docs: Indexed[], postings: Map<string, number[]> }

const words = /[\p{L}\p{N}\p{M}]+/gu
// Uppercase last so a final sigma and an ordinary sigma share one key.
const fold = (s: string) => s.toLowerCase().toUpperCase()

// The index belongs to the Library view. Its postings contain document
// numbers only, so a common word costs one slot per document, not per hit.
export function buildIndex(documents: SearchDocument[]): SearchIndex {
  const docs: Indexed[] = [], postings = new Map<string, number[]>()
  const chapters = new Map<string, string[]>()
  for (const doc of documents) if ('id' in doc) {
    const texts = chapters.get(doc.id) ?? []
    texts.push(doc.text)
    chapters.set(doc.id, texts)
  }
  const definitions = new Map([...chapters].map(([id, texts]) => [id, bookDefinitions(texts)]))
  for (const doc of documents) {
    const {text, title, updatedAt, ...destination} = doc
    const heading = 'date' in doc ? [title, fullDate(doc.date), doc.date].filter(Boolean).join(' · ') : title
    const body = searchText(text, 'id' in doc ? definitions.get(doc.id) : undefined)
    const i = docs.length
    docs.push({destination, title:heading, body, year:searchYear(doc), updatedAt})
    for (const field of [heading, body.text]) for (const word of fold(field).match(words) ?? []) {
      const ids = postings.get(word)
      if (!ids) postings.set(word, [i])
      else if (ids.at(-1) !== i) ids.push(i)
    }
  }
  return {docs, postings}
}

// Only literal text reaches the regexp. Case-insensitive Unicode matches
// retain offsets into the original text even if a case mapping changes length.
function pattern({value, exact}: Term) {
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/['‘’‚]/g, "['‘’‚]").replace(/["“”„]/g, '["“”„]').replace(/\s+/gu, '\\s+')
  const left = exact && /^[\p{L}\p{N}\p{M}]/u.test(value) ? '(?<![\\p{L}\\p{N}\\p{M}])' : ''
  const right = exact && /[\p{L}\p{N}\p{M}]$/u.test(value) ? '(?![\\p{L}\\p{N}\\p{M}])' : ''
  return new RegExp(left + literal + right, 'giu')
}

interface Range { start: number, end: number }
export interface Snippet { text: string, marks: Range[] }
export interface SearchResult {
  destination: Destination
  heading: Snippet
  hits: (Snippet & Range)[]
}
export interface SearchPage { results: SearchResult[], total: number }

function firstMatches(text: string, term: RegExp, limit: number): Range[] {
  const out: Range[] = []
  term.lastIndex = 0
  for (let match = term.exec(text); match; match = term.exec(text)) {
    out.push({start:match.index, end:match.index + match[0].length})
    if (out.length >= limit) break
  }
  return out
}

function marked(text: string, terms: RegExp[]): Snippet {
  const hits = terms.flatMap(term => firstMatches(text, term, text.length)).sort((a,b) => a.start - b.start)
  const marks: Range[] = []
  for (const hit of hits) {
    const last = marks.at(-1)
    if (last && hit.start < last.end) last.end = Math.max(last.end, hit.end)
    else marks.push(hit)
  }
  return {text, marks}
}

const boundary = /[.!?…。！？]["”'’»)\]]*(?=\s|$)|\n/gu

// Avoid duplicating a sentence for repeated words. Bound the context in
// case a draft has long paragraphs or no punctuation at all.
function snippets(doc: Indexed, terms: RegExp[]) {
  const {text, sourceRange} = doc.body
  const hits: SearchResult['hits'] = []
  let cursor = 0
  while (cursor < text.length && hits.length < 3) {
    let best: Range | undefined
    for (const term of terms) {
      term.lastIndex = cursor
      const match = term.exec(text)
      if (match && (!best || match.index < best.start)) best = {start:match.index, end:match.index + match[0].length}
    }
    if (!best) break
    const from = Math.max(0, best.start - 180), to = Math.min(text.length, best.end + 180)
    const context = text.slice(from, to)
    let start = from, end = to
    for (const match of context.matchAll(boundary)) {
      const at = from + match.index + match[0].length
      if (at <= best.start) start = at
      if (at >= best.end) { end = at; break }
    }
    cursor = end
    const snippet = (start === from && from > 0 ? '…' : '') + text.slice(start, end).trim() +
      (end === to && to < text.length ? '…' : '')
    hits.push({...marked(snippet, terms), ...sourceRange(best.start, best.end)})
  }
  return hits
}

// An OR branch needs every term. Use its longest word to narrow the
// candidate documents, then verify punctuation and phrases in the prose.
// Bare search terms also find incomplete words as the writer types.
function candidates(index: SearchIndex, groups: Term[][]) {
  const ids = new Set<number>()
  if (!groups.length) return index.docs.keys()
  for (const group of groups) {
    let needle = '', whole = false
    for (const term of group) for (const word of fold(term.value).match(words) ?? []) {
      if (word.length <= needle.length) continue
      needle = word
      whole = term.exact
    }
    if (!needle) return index.docs.keys()
    if (whole) for (const id of index.postings.get(needle) ?? []) ids.add(id)
    else for (const [word, docs] of index.postings) {
      if (word.includes(needle)) for (const id of docs) ids.add(id)
    }
  }
  return ids
}

export function searchIndex(index: SearchIndex, query: string, limit = 30): SearchPage {
  const {groups, excluded, scope, year} = parseQuery(query)
  const branches = groups.map(group => group.map(pattern)), omit = excluded.map(pattern)
  const ranked: {doc: Indexed, score: number, terms: RegExp[]}[] = []
  for (const id of candidates(index, groups)) {
    const doc = index.docs[id]
    if (!doc || (year && doc.year !== year)) continue
    if (scope && (scope === 'journal') !== ('date' in doc.destination)) continue
    if (omit.some(term => firstMatches(doc.title, term, 1).length || firstMatches(doc.body.text, term, 1).length)) continue
    const terms: RegExp[] = []
    let score = 0
    for (const branch of branches) {
      let weight = 0
      for (const term of branch) {
        const title = firstMatches(doc.title, term, 1).length, count = firstMatches(doc.body.text, term, 6).length
        if (!title && !count) { weight = 0; break }
        weight += title * 10 + count
      }
      if (weight) {
        score += weight
        terms.push(...branch)
      }
    }
    if (score || !branches.length) ranked.push({doc, score, terms})
  }
  ranked.sort((a, b) => b.score - a.score || b.doc.updatedAt - a.doc.updatedAt)
  const results = ranked.slice(0, limit).map(({doc, terms}) => ({
    destination:doc.destination, heading:marked(doc.title, terms), hits:snippets(doc, terms),
  }))
  return {results, total:ranked.length}
}

interface Request { id: number, query: string, limit: number }
interface Response { id: number, page: SearchPage }

// Load this same module as a worker. Only the bounded results travel back
// to the page. An initial ready message lets us coalesce input during build.
if (typeof DedicatedWorkerGlobalScope !== 'undefined' && self instanceof DedicatedWorkerGlobalScope) {
  const worker = self
  let index: SearchIndex
  worker.onmessage = ({data}: MessageEvent<SearchDocument[] | Request>) => {
    if (Array.isArray(data)) {
      index = buildIndex(data)
      worker.postMessage(null)
    } else worker.postMessage({id:data.id, page:searchIndex(index, data.query, data.limit)} satisfies Response)
  }
}

export function libraryIndex(documents: SearchDocument[], display: (page: SearchPage) => void) {
  let worker: Worker | undefined, local: SearchIndex | undefined, ready = false, stopped = false
  let request: Request = {id:0, query:'', limit:30}
  function send() {
    if (stopped || !request.query) return
    if (worker) {
      if (!ready) return
      ready = false
      worker.postMessage(request)
    } else {
      local ??= buildIndex(documents)
      display(searchIndex(local, request.query, request.limit))
    }
  }
  function fallback() {
    worker?.terminate()
    worker = undefined
    send()
  }
  if (typeof Worker !== 'undefined') try {
    worker = new Worker(import.meta.url, {type:'module', name:'Library search'})
    worker.onmessage = ({data}: MessageEvent<Response | null>) => {
      if (stopped) return
      ready = true
      if (data && request.id === data.id) display(data.page)
      else send()
    }
    worker.onerror = event => { event.preventDefault(); fallback() }
    worker.postMessage(documents)
  } catch { fallback() }
  return {
    search(query: string, limit: number) {
      request = {id:request.id + 1, query, limit}
      send()
    },
    dispose() { stopped = true; worker?.terminate() },
  }
}
