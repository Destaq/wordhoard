import {shift} from './journal.ts'
import type {Entry} from './types.ts'

// Feed days in calendar order. A sitting can continue across a daily reset,
// but the first credited word after midnight belongs to the new day.
export function createSessions(){
  let last=-Infinity, creditedDay='', run=0, sitting=0, nightjar=0
  return ({date,timeline,sessionTimeline,startedAt}:Entry,count:number)=>{
    const samples=[...(sessionTimeline??timeline)].sort(([a],[b])=>a-b)
    const first=samples[0]
    if(!first || !count)return {sitting,nightjar}
    // Older timelines kept only the last edit of each minute.
    const start=sessionTimeline?first[0]:Math.min(startedAt??first[0],first[0])
    if(start<first[0])samples.unshift([start,0])
    if(creditedDay){
      const midnight=new Date(date+'T00:00:00').getTime()
      if(shift(creditedDay,1)!==date || last>=midnight || start<midnight)last=-Infinity
    }
    let peak=0, spent=0
    for(const [i,[time,total]] of samples.entries()){
      if(samples[i+1]?.[0]===time)continue
      const pause=time-last
      last=time
      if(pause>5*60000)run=spent=0
      if(pause>10*60000)creditedDay=''

      // Modern samples accumulate genuine gains. Bound each sitting by
      // the day's credit, including just its part of an overnight run.
      // Old traces lacked input types, so keep their daily high-water mark.
      const credit=sessionTimeline?total:Math.min(count,total)
      if(credit<=peak)continue
      if(creditedDay && creditedDay!==date)nightjar=1
      creditedDay=date
      const gain=Math.min(count-spent,credit-peak)
      run+=gain
      spent+=gain
      peak=credit
      sitting=Math.max(sitting,run)
    }
    return {sitting,nightjar}
  }
}
