import {validOrigins} from './origins.ts'
import {bookStats, type BookAnalysis, type Snapshot} from './bookstats.ts'
import {habitStats, type HabitTiming, type TimingDay} from './habitstats.ts'
import {isList, isRecord, hasValidSplits, validDraftCounts, type Project} from './types.ts'

export type BookJob={project:Project,today:string,headers?:Record<string,string>}
export type TimingJob={days:TimingDay[],today:string}
export type StatsJob=BookJob | TimingJob

// Read the existing local API in the worker. A year of dated text never has
// to be parsed, copied to a worker, or retained by the Stats page.
async function snapshots(headers?: BookJob['headers'], signal?: AbortSignal): Promise<Snapshot[]> {
  const timeout=AbortSignal.timeout(20000)
  const response=await fetch('/api/day-drafts',{headers,credentials:'omit',redirect:'error',
    signal:signal?AbortSignal.any([signal,timeout]):timeout})
  if (response.ok) {
    const data: unknown=await response.json()
    if (isRecord(data) && isList(data.dayDrafts) && data.dayDrafts.every((d): d is Snapshot=>
      isRecord(d) && typeof d.projectId==='string' && typeof d.chapterId==='string' &&
      hasValidSplits(d) && validDraftCounts(d) &&
      (d.updatedAt===undefined || Number.isSafeInteger(d.updatedAt)) &&
      typeof d.text==='string' && (d.origins===undefined || validOrigins(d.origins,d.text)) &&
      typeof d.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date))) return data.dayDrafts
  }
  throw new Error('Couldn’t read dated drafts.')
}

export async function runStats(job: BookJob): Promise<BookAnalysis>
export async function runStats(job: TimingJob): Promise<HabitTiming>
export async function runStats(job: StatsJob, signal?: AbortSignal): Promise<BookAnalysis | HabitTiming>
export async function runStats(job: StatsJob, signal?: AbortSignal) {
  if ('days' in job) return habitStats(job.days,job.today)
  let drafts: Snapshot[]
  try { drafts=await snapshots(job.headers,signal) }
  catch {
    signal?.throwIfAborted()
    return {...bookStats(job.project,[],job.today),historyUnavailable:true}
  }
  return bookStats(job.project,drafts,job.today)
}

if (typeof DedicatedWorkerGlobalScope!=='undefined' && self instanceof DedicatedWorkerGlobalScope) {
  const scope=self
  scope.onmessage=({data}:MessageEvent<StatsJob>)=>{
    runStats(data).then(result=>scope.postMessage(result),()=>scope.postMessage(null))
  }
}
