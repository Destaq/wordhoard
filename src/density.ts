import {medianLength} from './bookstats.ts'

export const measures=['sentence','syllables','adverbs','filters','hedges','passive'] as const
export type Measures=Record<typeof measures[number],number>
export type Samples=(Measures | null | undefined)[]

// The prose worker is short-lived. Keep a bounded content hash table in the
// page, using string keys so hash collisions still require exact equality.
// Send only matching measurements back, never a second copy of the chapter.
const cache=new Map<string,Measures | null>()
export const cachedSamples=(parts: string[])=>parts.map(text=>text.includes('[')?undefined:cache.get(text))
export function rememberSamples(parts: string[], samples: (Measures | null)[]) {
  for (const [i,text] of parts.entries()) {
    // A reference can change when another chapter gains a definition.
    if (text.includes('[')) continue
    cache.delete(text)
    cache.set(text,samples[i] ?? null)
    const oldest=cache.keys().next()
    if (cache.size>64 && !oldest.done) cache.delete(oldest.value)
  }
}

// A skipped chapter breaks a run. Report the longest qualifying run, using
// the earliest in a tie and rounding only after averaging the full run.
export function densityRun(scores: (number | null)[]) {
  let best: {start:number,length:number,mean:number} | undefined
  let start=0, sum=0, direction=0
  for (const [i,score] of scores.entries()) {
    // Averaging six ratios can put an exact 10% difference a few ulps below the boundary.
    const delta=(score ?? 1)-1
    const side=Math.abs(delta)+2*Number.EPSILON>=.1?Math.sign(delta):0
    if (side!==direction) {
      start=i
      sum=0
      direction=side
    }
    if (!side || score===null) continue
    sum+=score
    const length=i-start+1
    if (length>=3 && (!best || length>best.length))
      best={start,length,mean:sum/length}
  }
  return best
}

export function densityStats(samples: (Measures | null)[]) {
  const medians: Measures={sentence:0,syllables:0,adverbs:0,filters:0,hedges:0,passive:0}
  for (const key of measures) medians[key]=medianLength(samples.flatMap(s=>s?[s[key]]:[])) ?? 0
  // A zero median has no defined ratio. Keep it in the comparison table.
  const comparable=measures.filter(key=>medians[key]>0)
  const scores=samples.map(s=>s && comparable.length?
    comparable.reduce((sum,key)=>sum+s[key]/medians[key],0)/comparable.length:null)
  return {samples,medians,scores,run:densityRun(scores)}
}

export type Density=ReturnType<typeof densityStats>
