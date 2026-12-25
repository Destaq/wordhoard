import type {BookAnalysis} from './bookstats.ts'
import type {HabitAnalysis, HabitTiming} from './habitstats.ts'
import type {BookJob, StatsJob, TimingJob} from './stats-worker.ts'
import {keptTimeline} from './sessions.ts'
import type {Entries, Project, Projects} from './types.ts'

function analyze(job: BookJob, signal: AbortSignal): Promise<BookAnalysis>
function analyze(job: TimingJob): Promise<HabitTiming>
function analyze(job: StatsJob, signal?: AbortSignal) {
  return new Promise<BookAnalysis | HabitTiming>((resolve,reject)=>{
    let worker: Worker | undefined
    function fallback() {
      worker?.terminate()
      import('./stats-worker.ts').then(module=>module.runStats(job,signal)).then(resolve,reject)
    }
    signal?.addEventListener('abort',()=>{
      worker?.terminate()
      reject(signal.reason)
    },{once:true})
    try {
      worker=new Worker(new URL('./stats-worker.js',import.meta.url),{type:'module',name:'Writing history'})
      worker.onmessage=({data}: MessageEvent<BookAnalysis | HabitTiming | null>)=>{
        worker?.terminate()
        if (data) resolve(data)
        else reject(new Error('Couldn’t read writing history.'))
      }
      worker.onerror=event=>{event.preventDefault(); fallback()}
      worker.postMessage(job)
    } catch { fallback() }
  })
}

// Scope reports to a single visit. Leaving Stats allows edits and imports,
// including imports that add dated drafts without changing today's project.
export function statsLoader(entries: Entries, projects: Projects, today: string, journalHeaders?: () => Record<string,string>) {
  const books=new Map<string,{parts:string[],report:BookAnalysis}>()
  let active: AbortController | undefined
  let habit: Promise<HabitAnalysis> | undefined
  const collection=()=>import('./badges.ts').then(m=>m.collectionStats(entries,projects,today))
  return {
    collection,
    cancelBook() { active?.abort() },
    async book(project: Project) {
      active?.abort()
      // Compare the existing chapter strings directly. No need to hash every
      // character of a novel on the main thread, even on a cache miss.
      const parts=project.chapters.flatMap(({text,...chapter})=>[JSON.stringify(chapter),text])
      const cached=books.get(project.id)
      if (cached && cached.parts.length===parts.length && parts.every((s,i)=>s===cached.parts[i])) return cached.report
      // Switching books while history loads must not accumulate copies of
      // the entire library's snapshots in several workers.
      const controller=active=new AbortController()
      try {
        const result=await analyze({project,today,headers:journalHeaders?.()},controller.signal)
        if (!result.historyUnavailable) books.set(project.id,{parts,report:result})
        return result
      } finally {
        if (active===controller) active=undefined
      }
    },
    timing() {
      if (!habit) {
        const days=[...entries.values()].map(({date,timeline,sessionTimeline,startedAt,breaks})=>
          ({date,timeline:keptTimeline({timeline,sessionTimeline}),startedAt,breaks}))
        habit=Promise.all([analyze({days,today}),collection()]).then(([timing,{vocabulary,journalCounts}])=>
          ({...timing,vocabulary,journalCounts}))
        habit.catch(()=>{habit=undefined})
      }
      return habit
    }
  }
}
