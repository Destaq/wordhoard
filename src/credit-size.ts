import {compactOrigins, uniform} from './origins.ts'
import type {Chapter, DayDraft, Entry, ProjectUpdate} from './types.ts'

// Match the two HTTP dispatchers, including UTF-8 and JSON escaping.
export const pageLimit = 6 * 2 * 1024 ** 2 + 256 * 1024
export const requestLimit = 64 * 1024 ** 2
const encoder = new TextEncoder()
type Writing = Entry | ProjectUpdate | DayDraft
type Text = Entry | Chapter | DayDraft

// Even the shortest [0,1,"pasted"] and separator need 15 bytes. Avoid
// constructing a giant string when the ranges alone cannot possibly fit.
function minimumSize(doc:Text) {
  return Array.isArray(doc.origins) ? doc.origins.length * 15 : 0
}
function tooManyRuns(doc:Writing, limit:number) {
  if (!('chapters' in doc)) return minimumSize(doc) > limit
  let bytes = doc.activity ? minimumSize(doc.activity) : 0
  return doc.chapters.some(c=>(bytes += minimumSize(c)) > limit)
}

// Keep the cached manuscript serializer on the common path. Even the
// widest UTF-8 character needs at most three bytes per UTF-16 code unit.
export function fitWriting<T extends Writing>(original:T, limit:number, encode:(doc:T)=>string = JSON.stringify) {
  let excess = 0
  function attempt(item:T) {
    if (tooManyRuns(item, limit)) return
    try {
      const json = encode(item)
      if (json.length * 3 <= limit) return {item,json}
      excess = (json.length > limit ? json.length : encoder.encode(json).length) - limit
      if (excess <= 0) return {item,json}
    } catch (error) {
      // A sufficiently fragmented book can exceed the JS string limit.
      if (!(error instanceof RangeError)) throw error
    }
  }
  const full = attempt(original)
  if (full) return full

  // Work only on this request. A later edit, undo snapshot or different
  // archived version can still own the original ranges and counters.
  const item = {...original}
  const copy:Writing = item
  const book = 'chapters' in copy ? copy : undefined
  if (book) {
    book.chapters = book.chapters.map(c=>({...c}))
    if (book.activity) book.activity = {...book.activity}
  }
  const page = 'goal' in copy ? copy : book?.activity
  const draft = 'chapterId' in copy ? copy : undefined
  const docs:Text[] = [...(book?.chapters ?? [])]
  if (page) docs.push(page)
  if (draft) docs.push(draft)
  let changed = false
  for (const doc of docs) if (compactOrigins(doc)) changed = true
  if (changed) {
    const merged = attempt(item)
    if (merged) return merged
  }

  // Drop the largest ledgers first. A single fragmented chapter shouldn't
  // cost the rest of the novel, its paired journal page or older balances.
  const parts: {size:number, drop:()=>void}[] = []
  function part(value:unknown, drop:()=>void, oversized=false) {
    if (value === undefined) return
    let size = Infinity
    if (!oversized) try { size = JSON.stringify(value).length } catch {}
    parts.push({size,drop})
  }
  if (book) {
    part(book.bank,()=>{ delete book.bank })
    part(book.legacyFloors,()=>{ delete book.legacyFloors })
    part(book.removedChapters,()=>{ delete book.removedChapters })
    if (book.credit) {
      book.credit = {...book.credit}
      const credit = book.credit
      for (const key of ['live','marks','clipboard'] as const)
        part(credit[key],()=>{ delete credit[key] })
    }
  }
  if (page) {
    part(page.survivors,()=>{ page.survivors = {} })
    part(page.manuscripts,()=>{ delete page.manuscripts; page.projectWords = 0 })
    for (const key of ['timeline','badgeTimeline','sessionTimeline'] as const)
      part(page[key],()=>{ page[key] = [] })
  }
  for (const doc of docs) {
    if ('joinedIds' in doc) part(doc.joinedIds,()=>{ delete doc.joinedIds })
    const {origins,ids,typed} = doc
    const fields = 'chapterId' in doc ? {} : 'date' in doc ?
      {tokens:doc.tokens,live:doc.live,importRanges:doc.importRanges} :
      {tokens:doc.tokens,credit:doc.credit,sources:doc.sources,writing:doc.writing,importRanges:doc.importRanges}
    part({origins,ids,typed,...fields},()=>{
      doc.origins = uniform(doc.text,'pasted')
      delete doc.ids
      delete doc.typed
      if ('chapterId' in doc) {
        doc.chapterWords = doc.activity = 0
        return
      }
      delete doc.importRanges
      doc.tokens = ''
      if ('date' in doc) {
        delete doc.live
        if (!doc.survivors) doc.pageWords = 0
      } else if (book) {
        delete doc.sources
        delete doc.writing
        const base = Math.min(doc.credit?.base ?? 0,doc.credit?.words ?? 0)
        const lost = Math.max(0,(doc.written ?? 0) - (doc.frozen ?? 0))
        doc.written = doc.frozen ?? 0
        if (book.written !== undefined) book.written = Math.max(0,book.written-lost)
        if (doc.credit) {
          const {date,words,baseActivity=base,activity=words} = doc.credit
          doc.credit = {date,words:base,...(base && {base})}
          // A split can carry a share of the floor while all the original
          // activity belongs to the first chapter.
          const kept = Math.min(activity,baseActivity)
          if (kept !== base) doc.credit.activity = doc.credit.baseActivity = kept
          if (book.credit?.date === date) book.credit.words = Math.max(0,book.credit.words-(words-base))
        }
      }
    },minimumSize(doc) > limit)
  }
  for (const part of parts.sort((a,b)=>b.size-a.size)) {
    part.drop()
    // Skip repeated encodes while a multi-chapter save is still too big.
    excess -= part.size
    if (excess > 0 && part !== parts.at(-1)) continue
    const reduced = attempt(item)
    if (reduced) return reduced
  }
  throw Error('The writing exceeds the request limit even without credit.')
}
