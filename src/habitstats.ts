import type {Entry, TimelinePoint} from './types.ts'
import type {JournalVocabulary} from './vocabulary.ts'
import {keptTimeline} from './sessions.ts'

interface Run {
  date: string
  minutes: number
  words: number
}

interface Pace {
  warmup: number | null
  longest: Run | null
}

export interface HabitTiming extends Pace {
  hours: number[]
  trend: Map<string,Pace>
}

export type HabitAnalysis=HabitTiming & JournalVocabulary

const minute=(time: number)=>Math.floor(time/60000)

export type TimingDay=Pick<Entry,'date'|'timeline'|'sessionTimeline'> & Partial<Pick<Entry,'startedAt'|'breaks'>>
interface Minute {first: TimelinePoint, last: TimelinePoint}

// Imports can contain unordered or repeated samples. Use the last count
// at a tied instant without changing the original timeline.
function minutes(timeline: TimelinePoint[]) {
  const samples: Minute[]=[]
  for (const point of [...timeline].sort((a,b)=>a[0]-b[0])) {
    const sample=samples.at(-1)
    if (sample && minute(sample.last[0])===minute(point[0])) {
      if (sample.first[0]===point[0]) sample.first=point
      sample.last=point
    } else samples.push({first:point,last:point})
  }
  return samples
}

// Older entries kept just the final edit of each minute. A gap can look
// almost a minute longer than it was. Honor the recorded break count when
// the first edit is known, choosing the longest ambiguous pauses first.
function runStarts(samples: Minute[], breaks?: number) {
  const starts=new Set<Minute>()
  const uncertain: {sample: Minute, pause: number}[]=[]
  for (const [i,sample] of samples.entries()) {
    const prev=samples[i-1]?.last
    if (!prev) continue
    const time=sample.first[0], pause=time-prev[0]
    if (pause<180000) continue
    if (breaks===undefined || sample.first[0]!==sample.last[0] || minute(time)*60000-prev[0]>=180000)
      starts.add(sample)
    else uncertain.push({sample,pause})
  }
  uncertain.sort((a,b)=>b.pause-a.pause)
  for (const {sample} of uncertain) {
    if (starts.size>=(breaks ?? 0)) break
    starts.add(sample)
  }
  return starts
}

function median(values: number[]) {
  if (!values.length) return null
  values.sort((a,b)=>a-b)
  const mid=Math.floor(values.length/2)
  return ((values[mid] ?? 0)+(values[values.length-1-mid] ?? 0))/2
}

// A single jump can be a paste. Look for three consecutive minutes with
// gains, averaging at least the run's median gain per productive minute.
// A missing minute breaks the window even if the run itself continues.
function warmup(rates: number[]) {
  if (rates.length<3) return null
  const pace=median(rates.filter(n=>n>0))
  if (pace===null) return null
  for (let i=0;i<rates.length-2;i++) {
    const a=rates[i], b=rates[i+1], c=rates[i+2]
    if (a && b && c && a+b+c>=pace*3) return i
  }
  return null
}

function best(previous: Run | null, run: Run) {
  if (!previous || previous.minutes<run.minutes || (previous.minutes===run.minutes && previous.words<run.words)) return run
  return previous
}

export function habitStats(entries: TimingDay[], today: string): HabitTiming {
  const hours=Array<number>(24).fill(0)
  const waits: number[]=[], monthly=new Map<string,{waits:number[],longest:Run}>()
  let longest: Run | null=null
  for (const {date,timeline,sessionTimeline,startedAt,breaks} of entries.filter(e=>e.date<=today).sort((a,b)=>a.date.localeCompare(b.date))) {
    const samples=minutes(keptTimeline({timeline,sessionTimeline})), month=date.slice(0,7)
    const first=samples[0]?.first
    if (!first) continue
    const recorded=startedAt!=null && startedAt<=first[0] && minute(startedAt)===minute(first[0])
    // Imported timelines can have the empty defaults for both fields.
    const starts=runStarts(samples,!recorded && breaks===0?undefined:breaks)
    let start=recorded?startedAt:first[0], words=0, rates: number[]=[]
    let previous: TimelinePoint | undefined
    function finish() {
      if (!previous || previous[0]<=start) return
      // Minute buckets measure warm-up. Rank runs by elapsed time between samples.
      const run={date,minutes:(previous[0]-start)/60000,words}
      longest=best(longest,run)
      const row=monthly.get(month) ?? {waits:[],longest:run}
      row.longest=best(row.longest,run)
      const wait=warmup(rates)
      if (wait!==null) {
        waits.push(wait)
        row.waits.push(wait)
      }
      monthly.set(month,row)
    }
    // Each run's first count is a baseline. Only the hourly chart includes
    // the gain between that sample and the last one before the break.
    for (const sample of samples) {
      const [time,count]=sample.last
      const gain=Math.max(0,count-(previous ?? sample.first)[1])
      const hour=new Date(time).getHours()
      hours[hour]=(hours[hour] ?? 0)+gain
      if (!previous || starts.has(sample)) {
        finish()
        if (previous) start=sample.first[0]
        words=Math.max(0,count-sample.first[1])
        // Older timelines have only a baseline in the opening minute.
        rates=sample.last[0]===sample.first[0]?[]:[words]
      } else {
        words+=gain
        if (minute(time)>minute(previous[0])+1) {
          // Align the resumed gain with its minute from the start, even
          // when a legacy timeline began with just a baseline.
          const elapsed=minute(time)-minute(start)
          while (rates.length<elapsed) rates.push(0)
        }
        rates.push(gain)
      }
      previous=sample.last
    }
    finish()
  }
  const trend=new Map<string,Pace>()
  for (const [month,row] of monthly) trend.set(month,{warmup:median(row.waits),longest:row.longest})
  return {hours,longest,warmup:median(waits),trend}
}
