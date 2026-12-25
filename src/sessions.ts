import {shift} from './journal.ts'
import type {Entry, TimelinePoint} from './types.ts'

// A sitting ends with a pause longer than this. Editing counts as being
// at the desk, even when it only takes words away.
export const sittingPause=5*60000
// Older traces kept one sample a minute and no input types. More words than
// this after a pause can't be shown to come from the minute they ended in.
const provable=200

type Trace=Pick<Entry,'timeline'> & Partial<Pick<Entry,'sessionTimeline'|'startedAt'>>
interface Step {time: number, typed: boolean, gain: number, change: number}

// Session samples add up every word entered, so a word typed again after a
// cut appears twice. The pace samples hold the balance for the day. Read
// both to see what was entered and what was taken away at each point.
function steps({timeline,sessionTimeline}: Trace, limit=Infinity): Step[] {
  const balance=new Map<number,number>(), entered=new Map<number,number>()
  const sorted=(points: TimelinePoint[])=>[...points].sort(([a],[b])=>a-b)
  for (const [time,n] of sorted(timeline)) balance.set(time,Math.min(limit,n))
  // The last count at a tied instant wins. Without session samples a rise
  // above the day's peak is the only sign of new words.
  let peak=0
  if (sessionTimeline) for (const [time,n] of sorted(sessionTimeline)) entered.set(time,n)
  else for (const [time,n] of balance) entered.set(time,peak=Math.max(peak,n))
  const times=[...new Set([...balance.keys(),...entered.keys()])].sort((a,b)=>a-b)
  let count=0, total=0
  return times.map(time=>{
    const now=balance.get(time) ?? count, sum=entered.get(time) ?? total
    const step={time,typed:entered.has(time),gain:Math.max(0,sum-total),change:now-count}
    count=now
    total=sum
    return step
  })
}

// Tracks which of the entered words are still there. A cut takes the
// newest words first and bringing text back returns the last cut first.
// `run` holds the words left from the current sitting.
class Kept {
  readonly gains: number[]=[]
  private cuts: [number,number][]=[]
  private from=0
  // Words the balance counted before the session did, such as an entity
  // that is still being typed. They were never part of the run.
  private early=0
  run: number
  constructor(run=0) { this.run=run }

  sit() {
    this.from=this.gains.length
    this.run=this.early=0
  }

  private move(i: number, n: number) {
    this.gains[i]=(this.gains[i] ?? 0)+n
    if (i>=this.from) this.run+=n
  }

  add(gain: number, change: number) {
    let i=this.gains.push(0)-1
    this.move(i,gain)
    let back=Math.max(0,change-gain), gone=Math.max(0,gain-change)
    for (let cut=this.cuts.at(-1); back && cut; cut=this.cuts.at(-1)) {
      const n=Math.min(back,cut[1])
      this.move(cut[0],n)
      back-=n
      cut[1]-=n
      if (!cut[1]) this.cuts.pop()
    }
    this.early+=back
    const early=Math.min(gone,this.early)
    this.early-=early
    gone-=early
    for (; gone && i>=0; i--) {
      const n=Math.min(gone,this.gains[i] ?? 0)
      if (!n) continue
      this.move(i,-n)
      this.cuts.push([i,n])
      gone-=n
    }
  }
}

// The running total of words that stayed, in the shape of the saved
// samples. Hourly gains and runs then never count a retyped word twice.
export function keptTimeline(day: Trace): TimelinePoint[] {
  if (!day.sessionTimeline) return day.timeline
  const kept=new Kept(), trace=steps(day)
  for (const {gain,change} of trace) kept.add(gain,change)
  let total=0
  return trace.flatMap(({time,typed},i)=>{
    total+=kept.gains[i] ?? 0
    return typed?[[time,total]]:[]
  })
}

// The sittings within one day, with the words from each that stayed.
export function daySittings(day: Trace) {
  const kept=new Kept(), trace=steps(day)
  for (const {gain,change} of trace) kept.add(gain,change)
  const sittings: {from: number, to: number, words: number}[]=[]
  for (const [i,{time,typed}] of trace.entries()) {
    if (!typed) continue
    const words=kept.gains[i] ?? 0, current=sittings.at(-1)
    if (current && time-current.to<=sittingPause) {
      current.to=time
      current.words+=words
    } else sittings.push({from:time,to:time,words})
  }
  return sittings.filter(s=>s.words)
}

// Feed days in calendar order. A sitting can continue across a daily reset,
// but the first credited word after midnight belongs to the new day.
export function createSessions(){
  let last=-Infinity, creditedDay='', run=0, sitting=0, nightjar=0
  return ({date,timeline,sessionTimeline,startedAt}:Entry,count:number)=>{
    // Modern samples hold the genuine gains, whatever is left of them now.
    // Old traces lacked input types, so the day's credit bounds them.
    const trace=steps({timeline,sessionTimeline},sessionTimeline?Infinity:count)
    const first=trace[0]
    if(!first || !count && !sessionTimeline)return {sitting,nightjar}
    // Older timelines kept only the last edit of each minute.
    const start=sessionTimeline?first.time:Math.min(startedAt??first.time,first.time)
    if(creditedDay){
      const midnight=new Date(date+'T00:00:00').getTime()
      if(shift(creditedDay,1)!==date || last>=midnight || start<midnight)last=-Infinity
    }
    if(!sessionTimeline && startedAt!=null){
      if(start-last>sittingPause)run=0
      if(start-last>10*60000)creditedDay=''
      last=start
    }
    const kept=new Kept(run)
    for(const {time,typed,gain,change} of trace){
      let words=gain
      // A restore or replacement changes the balance without any writing.
      if(typed){
        const pause=time-last
        last=time
        if(pause>sittingPause){
          kept.sit()
          if(!sessionTimeline)words=Math.min(words,provable)
        }
        if(pause>10*60000)creditedDay=''
        if(words && count){
          if(creditedDay && creditedDay!==date)nightjar=1
          creditedDay=date
        }
      }
      kept.add(words,change-gain+words)
      sitting=Math.max(sitting,kept.run)
    }
    run=kept.run
    return {sitting,nightjar}
  }
}
