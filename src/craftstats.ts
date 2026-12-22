import {PRONOUNS, STOPWORDS} from './flow/nlp-wordlists.ts'
import {plainWords} from './journal.ts'
import {proseLines, type ChapterProse} from './scenes.ts'
import {densityStats, type Measures, type Samples} from './density.ts'
import type {Frequency, SectionStats} from './types.ts'
import type {Quotations, Span} from './quotations.ts'

type Person = 'first' | 'second' | 'third'
type Ending = 'dialogue' | 'question' | 'short line' | 'narration'
interface Echo { part: number, word: string, distance: number, hits: Span[], spellings: string[] }
interface Gap { name: string, from: number, to: number }

const pronouns=new Map<string, Person>()
for (const word of [...PRONOUNS.firstSingular,...PRONOUNS.firstPlural]) pronouns.set(word,'first')
for (const word of PRONOUNS.secondPerson) pronouns.set(word,'second')
for (const group of [PRONOUNS.thirdMasculine,PRONOUNS.thirdFeminine,PRONOUNS.thirdPlural,PRONOUNS.thirdNeuter])
  for (const word of group) pronouns.set(word,'third')

function increment<T>(counts: Map<T,number>, key: T) {
  counts.set(key,(counts.get(key) ?? 0)+1)
}

function leader<T>(counts: Map<T,number>) {
  let high=0, best: T | null=null
  for (const [key,n] of counts) {
    if (n===high) best=null
    if (n>high) { high=n; best=key }
  }
  return best
}

// The first mention starts the clock. Include a disappearance that lasts
// through the final chapter, and keep just the longest gap for each name.
function absences(cast: Frequency[], sections: SectionStats[]) {
  const gaps: Gap[]=[]
  for (const [index,[name]] of cast.entries()) {
    let seen=0, longest: Gap | undefined
    for (const [i,section] of sections.entries()) {
      if (section.cast[index]) seen=i+1
      else if (seen && (!longest || i-seen>longest.to-longest.from)) longest={name,from:seen+1,to:i+1}
    }
    if (longest) gaps.push(longest)
  }
  return gaps.sort((a,b)=>(b.to-b.from)-(a.to-a.from))
}

// Count each return to a word once, even if several earlier uses are in
// range. For examples prefer more occurrences, then a tighter cluster.
function echoCounter(part: number, examples: Map<string,Echo>) {
  const recent=new Map<string,{position: number, span: Span, token: string}[]>()
  return (word: string, position: number, span: Span, token: string) => {
    const hits=recent.get(word) ?? []
    while (hits[0] && position-hits[0].position>40) hits.shift()
    hits.push({position,span,token})
    recent.set(word,hits)
    const first=hits[0]
    if (!first || hits.length<2) return 0
    const distance=position-first.position, best=examples.get(word)
    if (word.length<=120 && (!best || hits.length>best.hits.length || (hits.length===best.hits.length && distance<best.distance)))
      examples.set(word,{word,part,distance,hits:hits.map(h=>h.span),spellings:hits.map(h=>h.token)})
    return 1
  }
}

function outsideQuotes(text: string, spans: Span[]) {
  let end=0, result=''
  for (const [start,stop] of spans) {
    result+=text.slice(end,Math.max(0,start))+' '
    end=stop
  }
  return result+text.slice(end)
}

export function craftStats(parts: ChapterProse[], cast: Frequency[], sections: SectionStats[], nameKeys: Set<string>,
    quotations: Quotations[], measure: (text: string)=>Measures | null, cached: Samples=[]) {
  const names=new Set(cast.map(([name])=>name))
  const samples: (Measures | null)[]=[]
  const examples=new Map<string,Echo>(), together=new Map<string,number>()
  const rows=parts.map((part,index)=>{
    const people=new Map<Person,number>(), mentions=new Map<string,number>()
    const scene=new Set<string>(), echo=echoCounter(index,examples)
    const sample=(sections[index]?.total ?? 0)<300?null:cached[index]
    const prose: string[]=[]
    function finishScene() {
      const present=[...scene].sort()
      for (const [i,a] of present.entries()) for (const b of present.slice(i+1)) increment(together,a+' and '+b)
      scene.clear()
    }
    let total=0, echoes=0, ending: Ending | null=null, first: Span | null=null, last: Span | null=null
    let current=0, firstText='', lastText=''
    for (const line of proseLines(part)) {
      if (line.scene!==current) { finishScene(); current=line.scene }
      const {text}=line, tokens=plainWords(text)
      const quotes=quotations[index]?.get(line.index) ?? []
      if (!tokens.length) continue
      if (sample===undefined) prose.push(outsideQuotes(text,quotes))
      if (!first) firstText=text
      lastText=text
      last=[line.from,line.to]
      first??=last
      const end=text.trimEnd().replace(/[~`]+$/,'')
      ending=quotes.at(-1)?.[1]===end.length ? 'dialogue'
        : /[?？][!?.…]*$/.test(end) ? 'question' : tokens.length<=5 ? 'short line' : 'narration'
      let offset=0, q=0
      for (const token of tokens) {
        const pos=text.indexOf(token,offset)
        offset=pos+token.length
        total++
        let quote=quotes[q]
        while (quote && quote[1]<=pos) quote=quotes[++q]
        const narration=!quote || pos<quote[0]
        const form=token.replaceAll('’',"'"), word=form.toLowerCase(), name=form.replace(/'s$/,'')
        if (names.has(name)) {
          scene.add(name)
          if (narration) increment(mentions,name)
        }
        const person=pronouns.get(word)
        if (person && narration) increment(people,person)
        if (person || word.length<2 || STOPWORDS.has(word) || !/\p{L}/u.test(word) || nameKeys.has(word.replace(/'s$/,''))) continue
        const {start,end}=part.sourceRange(line.index+pos,line.index+offset)
        echoes+=echo(word,total,[start,end],token)
      }
    }
    finishScene()
    samples.push(sample===undefined?measure(prose.join('\n')):sample)
    // A single line loses its Markdown context when parsed alone. Only
    // send the displayed text when it differs from the source at the span.
    return {person:leader(people),name:leader(mentions),first,last,ending,echoes,rate:total?echoes*1000/total:0,
      ...(first && firstText!==part.source.slice(...first)?{firstText}:{}),
      ...(last && last!==first && lastText!==part.source.slice(...last)?{lastText}:{})}
  })
  const pairs=[...together].sort((a,b)=>b[1]-a[1])
  const worst=[...examples.values()].sort((a,b)=>b.hits.length-a.hits.length || a.distance-b.distance).slice(0,5)
  return {rows,pairs,gaps:absences(cast,sections),worst,density:densityStats(samples)}
}

export type CraftStats = ReturnType<typeof craftStats>
