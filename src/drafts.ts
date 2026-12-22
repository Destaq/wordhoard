import {bookDefinitions, manuscriptChapters, withDefinitions} from './references.ts'
import type {DatedChapter, DayDraft} from './types.ts'

type DraftKey=Pick<DayDraft,'date'|'projectId'|'chapterId'|'split'|'splitIds'> & {updatedAt?:number}

// Book stats and badges must see the same chapter versions. Restored
// backups can arrive out of order. The last save wins a timestamp tie.
export function draftDays<T extends DraftKey>(drafts: T[], project?: string, through?: string) {
  const days=new Map<string,{date:string,projectId:string,rows:Map<string,T>}>()
  for (const draft of drafts) {
    const {date,projectId,chapterId}=draft
    if ((project && projectId!==project) || (through && date>through)) continue
    const key=date+'/'+projectId
    let day=days.get(key)
    if (!day) days.set(key,day={date,projectId,rows:new Map()})
    const prior=day.rows.get(chapterId)
    if ((prior?.updatedAt ?? 0)>(draft.updatedAt ?? 0)) continue
    if (prior) day.rows.delete(chapterId)
    day.rows.set(chapterId,draft)
  }
  // A legacy backup can still hold the superseded half of a split.
  // The dated parent tells us whether they coexisted, even after restore.
  for (const {date,rows} of days.values()) {
    for (const {chapterId,split} of rows.values()) {
      const parent=split?.date===date && rows.get(split.from)
      if (parent && !parent.splitIds?.includes(chapterId)) rows.delete(chapterId)
    }
  }
  return [...days.values()].sort((a,b)=>a.date.localeCompare(b.date))
}

// Each day contains only the chapters saved that day. Replay changes before
// resolving references, including definitions supplied by an untouched chapter.
export function applyDrafts<T extends Pick<DatedChapter,'chapterId'|'kind'|'joinedIds'|'chapterOrder'>>(latest:Map<string,T>,rows:Map<string,T>) {
  const orders:string[][]=[]
  for (const row of rows.values()) {
    if (!row.chapterId) continue
    if (row.chapterOrder) orders.push(row.chapterOrder)
    for (const id of row.joinedIds??[]) if (!rows.has(id)) latest.delete(id)
    if (row.kind==='removal') latest.delete(row.chapterId)
    else latest.set(row.chapterId,row)
  }
  // A deleted chapter may still have a readable copy. Neither its presence
  // nor the order in which chapters were saved establishes membership.
  const [order]=orders
  if (!order || orders.length!==1) return []
  const active=new Set(order), sources:T[]=[]
  for (const id of latest.keys()) if (!active.has(id)) latest.delete(id)
  for (const id of order) {
    const chapter=latest.get(id)
    if (!chapter) break // A missing earlier chapter might define the same label.
    sources.push(chapter)
  }
  return sources
}

export function datedTexts(chapters:DatedChapter[],date:string,history:DayDraft[]) {
  const books=new Map<string,Map<string,DatedChapter>>()
  for (const c of chapters) if (c.text.includes('[') && !books.has(c.projectId)) books.set(c.projectId,new Map())
  const earlier=history.filter(d=>books.has(d.projectId) && d.date<date)
  for (const day of draftDays(earlier)) {
    const latest=books.get(day.projectId)
    if (latest) applyDrafts(latest,day.rows)
  }
  // The day-specific read is authoritative, even if the history cache
  // predates the last save. Keep all local definitions in a dated copy.
  const result=new Map(chapters.map(c=>[c,c.text]))
  for (const [id,book] of books) {
    const selected=new Map(chapters.filter(c=>c.projectId===id).map(c=>[c.chapterId,c]))
    for (const row of history) if (row.date===date && row.projectId===id && row.kind==='removal' && !selected.has(row.chapterId))
      selected.set(row.chapterId,row)
    const rows=applyDrafts(book,selected), sources=manuscriptChapters(rows.map(c=>c.text))
    const definitions=bookDefinitions(sources)
    for (const [i,c] of rows.entries()) if (result.has(c))
      result.set(c,withDefinitions(sources[i]??c.text,definitions))
  }
  return result
}
