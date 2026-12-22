import {chapterActivity, chapterSize, countWords, plainWords, shift, vocabularyWords, words} from './journal.ts'
import {bodyText} from './prose.ts'
import {bookDefinitions, type Definitions} from './references.ts'
import {sceneLengths} from './scenes.ts'
import {applyDrafts, draftDays} from './drafts.ts'
import type {DayDraft, Project, ProjectTarget} from './types.ts'

// Only the length of the common subsequence is needed, never an edit script.
// Each bit marks a column where the LCS length increases by one. Pack 32
// columns together so a rewritten chapter takes linear space, even when a
// word appears thousands of times. Positions keep the match masks sparse.
function commonWords(left: string[], right: string[]) {
  if (left.length>right.length) return commonWords(right,left)
  let start=0, end=left.length, limit=right.length
  while (start<end && left[start]===right[start]) start++
  while (end>start && left[end-1]===right[limit-1]) { end--; limit-- }
  let common=start+left.length-end
  if (start===end) return common

  const positions=new Map<string,number[]>()
  for (const [i,word] of left.slice(start,end).entries()) {
    const found=positions.get(word)
    if (found) found.push(i)
    else positions.set(word,[i])
  }
  const row=new Uint32Array(Math.ceil((end-start)/32)), matches=new Uint32Array(row.length)
  for (let i=start;i<limit;i++) {
    const found=positions.get(right[i] ?? '')
    if (!found) continue
    for (const pos of found) matches[pos>>>5]=(matches[pos>>>5] ?? 0) | (1<<(pos%32))
    // Bit-parallel LCS recurrence: x = row | matches, y = (row << 1) | 1,
    // next = x & ~(x - y). Carry the shift and borrow between blocks.
    let carry=1, borrow=0
    for (let j=0;j<row.length;j++) {
      const old=row[j] ?? 0
      const x=(old | (matches[j] ?? 0))>>>0
      const y=((old<<1 | carry)>>>0)+borrow
      row[j]=x & ~(x-y)
      carry=old>>>31
      borrow=x<y?1:0
    }
    for (const pos of found) matches[pos>>>5]=0
  }
  for (let bits of row) while (bits) { common++; bits&=bits-1 }
  return common
}

// String keys give us a hash lookup with exact equality. Consume duplicates
// one at a time. Moving an intact paragraph doesn't rewrite all its words.
function changed(lines: string[], other: string[]) {
  const copies=new Map<string,number>()
  for (const line of other) copies.set(line,(copies.get(line) ?? 0)+1)
  return lines.filter(line=>{
    const count=copies.get(line) ?? 0
    if (count) copies.set(line,count-1)
    return !count
  })
}

// Text comparisons are for first-draft survival only. They cannot tell us
// how many words were written by hand.
export function wordChanges(before: string, after: string, original?: Definitions, currentDefs=original) {
  if (before===after && (original===currentDefs || !before.includes('['))) return {added:0,removed:0}
  const tokenize=(line: string)=>plainWords(line.replaceAll('’',"'")).join(' ')
  const tokens=(lines: string[])=>lines.join(' ').split(' ').filter(Boolean)
  const a=bodyText(before,original).split(/[\r\n]+/).map(tokenize), b=bodyText(after,currentDefs).split(/[\r\n]+/).map(tokenize)
  const old=changed(a,b), current=changed(b,a)
  const left=tokens(old), right=tokens(current)
  let common=commonWords(left,right)
  // Reflow can pair a repeated line with the wrong occurrence. Compare
  // all words in order only if that could improve the paragraph match.
  if (old.length<a.length && common<Math.min(left.length,right.length)) {
    const all=tokens(a), paired=all.length-left.length
    common=Math.max(common,commonWords(all,tokens(b))-paired)
  }
  return {added:right.length-common,removed:left.length-common}
}

export interface BookDay {
  date: string
  total: number
  added: number
  removed: number
  baseline: number
  partial?: boolean
}
export function activity({added,removed,baseline,partial}: BookDay) {
  if (!added && !removed) return partial?'Size only':baseline?'Size change':'No net change'
  return removed*2>=added?'Revising':'Drafting'
}

export function medianLength(lengths: number[]) {
  if (!lengths.length) return null
  const sorted=[...lengths].sort((a,b)=>a-b)
  return ((sorted[Math.floor(lengths.length/2)] ?? 0)+(sorted[Math.floor((lengths.length-1)/2)] ?? 0))/2
}

export type Snapshot=Pick<DayDraft,'origins'|'chapterWords'|'chapterOrder'|'projectId'|'chapterId'|'date'|'text'|'entered'|'growth'|'projectSize'|'kind'|
  'joinedCuts'|'joinedRewrites'|'editGrowth'|'remainingImport'|'split'|'splitIds'|'joinedIds'> &
  {updatedAt?: number}

interface ChapterHistory {
  first?: Snapshot
  firstDefinitions?: Definitions
  last?: Snapshot
  days: number
  change: number
  partial: boolean
}

export function bookStats(project: Project, drafts: Snapshot[], today: string) {
  const cutoff=shift(today,-30)
  const history=new Map<string,ChapterHistory>(), latest=new Map<string,Snapshot>()
  const chaptersById=new Map(project.chapters.map(c=>[c.id,c]))
  const days: BookDay[]=[]
  let sources:Snapshot[]=[]
  for (const {date,rows} of draftDays(drafts,project.id,today)) {
    const day: BookDay={date,total:0,added:0,removed:0,baseline:0}
    const prior=date>cutoff?new Map(latest):undefined
    const priorSources=sources
    sources=applyDrafts(latest,rows)
    let definitions: Definitions | undefined
    const dayDefinitions=()=>definitions??=bookDefinitions(sources)
    let last: Snapshot | undefined, modern=false
    for (const record of rows.values()) {
      const {chapterId,entered,growth}=record
      if (!chapterId) continue // A legacy manuscript total has no size or chapter history.
      if (!last || (record.updatedAt ?? 0)>=(last.updatedAt ?? 0)) last=record
      const chapter=history.get(chapterId) ?? {days:0,change:0,partial:false}
      if (!record.kind) {
        if (!chapter.first) {
          chapter.first=record
          if (record.text.includes('[')) chapter.firstDefinitions=dayDefinitions()
        }
        chapter.last=record
        chapter.days++
      }
      if (record.origins && record.chapterWords!==undefined) {
        modern=true
        day.added+=record.chapterWords
        if (date>cutoff) chapter.change+=record.chapterWords
      } else if (entered===undefined || growth===undefined) {
        day.partial=true
        if (date>cutoff) chapter.partial=true
      } else {
        // Cap each chapter independently. Excess growth in a pasted chapter
        // must never supply the missing growth in a rewritten one.
        const {added,removed}=chapterActivity(entered,growth-(record.remainingImport??0),record)
        day.added+=added
        day.removed+=removed
        if (date>cutoff) chapter.change+=added-removed
      }
      history.set(chapterId,chapter)
    }
    if (!last) continue
    // Early backups contain edited chapter texts without a manuscript size.
    day.total=last.projectSize ?? [...latest.values()].reduce((sum,c)=>sum+chapterSize(c,dayDefinitions()),0)
    // The change in recorded manuscript size can show cuts, even if
    // adding new prose obscured them. A split or join preserves the size.
    const previous=days.at(-1)
    if (modern && previous) {
      day.removed=Math.max(0,previous.total+day.added-day.total)
      if (prior && day.removed) {
        const before=bookDefinitions(priorSources), after=dayDefinitions()
        // A new split takes existing prose out of its parent. Compare
        // the whole group to the previous draft, including nested splits.
        const cuts=new Map<string,{loss:number,old:Snapshot[],current:Snapshot[]}>()
        for (const row of rows.values()) {
          if (!row.origins || row.chapterWords===undefined || !row.chapterId) continue
          const old=prior.get(row.chapterId)
          let owner=row
          const seen=new Set<string>()
          while (!prior.has(owner.chapterId) && !seen.has(owner.chapterId)) {
            seen.add(owner.chapterId)
            const split=owner.split??chaptersById.get(owner.chapterId)?.split
            if (split?.date!==date) break
            const parent=rows.get(split.from)
            if (!parent) break
            owner=parent
          }
          const group=cuts.get(owner.chapterId)??{loss:0,old:[],current:[]}
          if (old) group.old.push(old)
          group.current.push(row)
          group.loss+=(old?chapterSize(old,before):0)+row.chapterWords-chapterSize(row,after)
          for (const id of row.joinedIds??[]) {
            const retired=prior.get(id)
            if (retired && !latest.has(id)) {
              group.old.push(retired)
              group.loss+=chapterSize(retired,before)
            }
          }
          cuts.set(owner.chapterId,group)
        }
        // Imported words have no insertion IDs. Match extra occurrences
        // in growing chapters, excluding fresh typing and existing prose.
        const moved=new Map<string,number>()
        const tokens=(rows:Snapshot[],defs:Definitions)=>rows.flatMap(c=>words(c.text,defs))
        let growth=0
        for (const {loss,old,current} of cuts.values()) if (loss<0) {
          growth-=loss
          const typed=current.flatMap(c=>c.chapterWords?vocabularyWords(c,date,after):[])
          for (const word of changed(tokens(current,after),tokens(old,before).concat(typed)))
            moved.set(word,(moved.get(word)??0)+1)
        }
        let remaining=day.removed
        for (const id of prior.keys()) {
          const group=cuts.get(id)
          const chapter=history.get(id)
          if (!chapter || !group || group.loss<=0 || !latest.has(id)) continue
          let {loss}=group
          if (growth) for (const word of changed(tokens(group.old,before),tokens(group.current,after))) {
            const count=moved.get(word)
            if (!count) continue
            moved.set(word,count-1)
            loss--
            growth--
            if (!loss || !growth) break
          }
          const removed=Math.min(loss,remaining)
          chapter.change-=removed
          remaining-=removed
        }
      }
    }
    day.baseline=day.total-(days.at(-1)?.total ?? 0)-day.added+day.removed
    days.push(day)
  }

  const definitions=bookDefinitions(project.chapters.map(c=>c.text))
  const chapters=project.chapters.map(chapter=>{
    const row=history.get(chapter.id)
    const lengths=sceneLengths(chapter.text,definitions,project.kind==='script')
    const size=lengths.reduce((sum,n)=>sum+n,0)
    const original=row?.first?countWords(row.first.text,row.firstDefinitions):0
    const removed=original && row?.first ? wordChanges(row.first.text,chapter.text,row.firstDefinitions,definitions).removed : 0
    const survives=original ? (original-removed)/original : null
    const recorded=latest.get(chapter.id)
    return {id:chapter.id,size,lengths,median:medianLength(lengths),survives,days:row?.days ?? 0,last:row?.last?.date,
      change:row && !row.partial?row.change:null,different:!!recorded && recorded.text!==chapter.text}
  })
  const size=chapters.reduce((sum,c)=>sum+c.size,0)
  const lengths=chapters.flatMap(c=>c.lengths)
  const recent=days.filter(d=>d.date>cutoff)
  const change30=days[0] && days[0].date<=cutoff && !recent.some(d=>d.partial)
    ? recent.reduce((sum,d)=>sum+d.added-d.removed,0) : null
  const live=new Set(chapters.map(c=>c.id))
  const deleted=[...history.keys()].some(id=>!live.has(id))
  return {size,chapters,days,deleted,change30,sceneCount:lengths.length,median:medianLength(lengths)}
}

export type BookAnalysis=ReturnType<typeof bookStats> & {historyUnavailable?: boolean}

// ISO date-only strings parse at UTC midnight, so a clock change never
// shortens a deadline by a day.
export const daysBetween=(from: string,to: string)=>(Date.parse(to)-Date.parse(from))/86400000

export function forecast({mode,words,deadline}: ProjectTarget, size: number, change30: number | null, today: string) {
  const direction=mode==='atMost'?-1:1
  const remaining=Math.max(0,(words-size)*direction)
  const pace=direction*(change30 ?? 0)
  const days=deadline?daysBetween(today,deadline):null
  const perDay=remaining && days!==null && days>=0?Math.ceil(remaining/Math.max(1,days)):null
  const wait=pace>0?Math.ceil(remaining*30/pace):0
  const finish=wait && wait<=daysBetween(today,'9999-12-31')?shift(today,wait):null
  return {remaining,perDay,finish}
}
