import type {
  Chapter, Entries, Entry, Project, Projects, TimelinePoint, BadgeStats, HabitRow, HabitStats,
  Frequency, SectionStats, ProseStats, ProseAnalysis, WorkSummary, CastEdit
} from './types.ts'
import {
  iso, countWords, plainWords, dailyCount, hasEntry, journalGrowth, manuscriptGrowth, dateOf, daysInMonth, monthShift, monthTitle, calendarLabel,
  shift, fullDate, duration, number, plural, pad, metGoal, streaks
} from './journal.ts'
import { focusControl } from './host.ts'
import { loading as loadingScreen } from './loading.ts'
import { isArticle, isWhole, readingMinutes } from './articles.ts'
import { chapterTitle, formatName, textName, unitOf, unitTitle, workOf } from './scenes.ts'
import { bodyText } from './prose.ts'
import type {EchoSelection} from './editor.ts'
import { chapterProse, type ChapterProse } from './scenes.ts'
import { bodyLines, castOf, findNames, linesOf, type Mentions } from './names.ts'
import { bookDefinitions } from './references.ts'
import {
  STOPWORDS, PRONOUNS, SENSORY_SIGHT, SENSORY_SOUND, SENSORY_TOUCH,
  SENSORY_TASTE, SENSORY_SMELL
} from './flow/nlp-wordlists.ts'
import {
  notAdverbs, filters, hedges, plainTags, otherTags, beForms, participles,
  notNames, pastVerbs, presentVerbs, pastMarkers, presentMarkers, futureMarkers
} from './lexicon/prose.ts'
import {carriesMood, readMood, type Feeling} from './mood.ts'
import {bookTab, fillBook, type SaveTarget} from './bookstats-view.ts'
import {statsLoader} from './stats-loader.ts'
import {daySittings} from './sessions.ts'
import type {HabitAnalysis} from './habitstats.ts'
import {renderHabitStats} from './habitstats-view.ts'
import {craftStats} from './craftstats.ts'
import {quotationSpans, scriptSpeech, type Quotations, type Span} from './quotations.ts'
import {cachedSamples, rememberSamples, type Samples} from './density.ts'
import {bindDensity, densityChart} from './density-view.ts'
import {craftReport, entryEchoes} from './craftstats-view.ts'
import {castList, editChanges, editName, type SaveCast} from './cast-view.ts'
import {showValue, valueHint} from './chart-values.ts'
import {bindPace, type Pace} from './pace-view.ts'

const senses = { Sight: SENSORY_SIGHT, Sound: SENSORY_SOUND, Touch: SENSORY_TOUCH, Taste: SENSORY_TASTE, Smell: SENSORY_SMELL }
const pronouns = { 'I': PRONOUNS.firstSingular, 'We': PRONOUNS.firstPlural, 'You': PRONOUNS.secondPerson, 'He': PRONOUNS.thirdMasculine, 'She': PRONOUNS.thirdFeminine, 'It': PRONOUNS.thirdNeuter, 'They': PRONOUNS.thirdPlural }
type Counts = Map<string, number>
const frequencies = () => new Map<string, number>()
const esc = (s: string) => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c] ?? c)
const sum = (list: number[]) => list.reduce((total, x) => total + x, 0)
const average = (list: number[]) => list.length ? sum(list) / list.length : 0
const pct = (n: number, d: number) => d ? Math.round(n / d * 100) + '%' : '—'
const decimalFormatter = new Intl.NumberFormat('en-US', {maximumFractionDigits:1})
const decimal = (n: number) => decimalFormatter.format(n)
const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase()
const shortDate = calendarLabel('en-US', {month:'short', day:'numeric', year:'numeric'})
function utcOffset(minutes: number) {
  const n=Math.abs(minutes)
  return ' UTC'+(minutes>0?'-':'+')+Math.floor(n/60)+(n%60?':'+pad(n%60):'')
}
const norm = (s: string) => s.toLowerCase().replaceAll('’', "'")
const freq = (m: Counts, word: string) => m.set(word, (m.get(word) ?? 0) + 1)
// Keep only the best few candidates while scanning the frequency tables. Sorting
// every phrase in a novel would need another, potentially very large array.
function ranked(entries: Iterable<Frequency>, limit: number, accepts: (word: string, n: number) => boolean = () => true) {
  const best: Frequency[] = []
  for (const [word,n] of entries) {
    if (word.length>120 || (best.length===limit && n<=(best.at(-1)?.[1] ?? 0)) || !accepts(word,n)) continue
    const index = best.findIndex(pair=>pair[1]<n)
    if (index===-1) best.push([word,n])
    else best.splice(index,0,[word,n])
    if (best.length>limit) best.pop()
  }
  return best
}
const sentenceBreaker = typeof Intl.Segmenter === 'function' && new Intl.Segmenter('en', {granularity: 'sentence'})

const contentWord = (word: string) => word.length>1 && !STOPWORDS.has(word) && /\p{L}/u.test(word)
const tally = (counts: Counts, set: Set<string>) => {
  let n=0
  for (const word of set) n+=counts.get(word) ?? 0
  return n
}

// Estimate English syllables once per distinct word. Count vowel groups,
// discount a silent final e (except consonant + le) and silent -ed endings.
function syllables(word: string) {
  const plain=word.normalize('NFD').replace(/[\p{M}'’]/gu,'')
  let n=plain.match(/[aeiouy]+/g)?.length ?? 0
  if (/[^aeiouy]e$/.test(plain) && !/[^aeiouy]le$/.test(plain)) n--
  if (/[^aeiouytd]ed$/.test(plain)) n--
  return Math.max(1,n)
}

function wordStats(counts: Counts, total: number, sentences: number, passives: Counts, nameKeys: Set<string>) {
  let letters=0, sounds=0
  const adverbs=frequencies(), filterWords=frequencies(), hedgeWords=frequencies()
  for (const [word,n] of counts) {
    letters+=word.replace(/[^\p{L}\p{N}]/gu,'').length*n
    sounds+=syllables(word)*n
    if (word.endsWith('ly') && !notAdverbs.has(word) && !nameKeys.has(word)) adverbs.set(word,n)
    if (filters.has(word)) filterWords.set(word,n)
    if (hedges.has(word)) hedgeWords.set(word,n)
  }
  const measure=(group: Counts)=>{
    const count=sum([...group.values()])
    return {count,rate:total?count*1000/total:0,top:ranked(group,4)}
  }
  const flags={adverbs:measure(adverbs), filters:measure(filterWords), hedges:measure(hedgeWords), passive:measure(passives)}
  const readability=total ? {
    ease:206.835 - 1.015*total/sentences - 84.6*sounds/total,
    grade:0.39*total/sentences + 11.8*sounds/total - 15.59,
    wordLength:letters/total, syllables:sounds/total
  } : null
  const time={past:tally(counts,pastMarkers), present:tally(counts,presentMarkers), future:tally(counts,futureMarkers)}
  return {flags,readability,time}
}

// Look for speech verbs immediately outside quotes. Check each gap once so
// “Yes,” she said, “please” credits just one tag. Ignore speech within speech.
function findTags(gap: string, after: boolean, before: boolean, tags: Counts) {
  const clauses=gap.split(/[.!?…]/)
  const left=after?plainWords(norm(clauses[0] ?? '')):[]
  const right=before?plainWords(norm(clauses.at(-1) ?? '')):[]
  const start=after && clauses.length===1 ? 3 : 0
  for (const word of [...left.slice(0,3),...right.slice(Math.max(start,right.length-3))]) {
    if (plainTags.has(word) || otherTags.has(word)) freq(tags,word)
  }
}

function dialogue(paragraph: string, spans: Span[], tags: Counts) {
  let end=0, quoted=0
  for (const [from,to] of spans) {
    if (to===Infinity) break
    findTags(paragraph.slice(end,from),end>0,true,tags)
    quoted+=plainWords(paragraph.slice(from,to)).length
    end=to
  }
  if (end) findTags(paragraph.slice(end),true,false,tags)
  return quoted
}

const nonVerbs=new Set('bed red hundred need seed speed feed bleed indeed shed breed greed weed reed tired naked sacred wicked'.split(' '))
const auxiliaries=new Set('had have has did do does to will shall would could should can may might must'.split(' '))

function countVerb(word: string, prev: string, tense: ProseStats['tense'], passives: Counts) {
  const regular=word.length>3 && word.endsWith('ed') && !nonVerbs.has(word)
  if (beForms.has(prev) && (regular || participles.has(word))) freq(passives,prev+' '+word)
  // A participle after an auxiliary is a poor guide to the narrative tense.
  if (beForms.has(prev) || auxiliaries.has(prev)) return
  if (regular || pastVerbs.has(word)) tense.past++
  else if (presentVerbs.has(word)) tense.present++
}

// Term frequency times inverse document frequency. Length normalization
// is constant within a chapter, so it cannot change that chapter's ranking.
function* distinctiveScores(counts: Counts, documents: Counts, size: number): Generator<Frequency> {
  for (const [word,n] of counts) {
    const df=documents.get(word)
    if (df && df<size && contentWord(word)) yield [word,n*Math.log(size/df)]
  }
}

// Do not combine sentence fragments, quotes, or phrases across chapters or days.
export function inspectProse(parts: string[], byChapter=true) {
  const definitions=byChapter && parts.length>1 ? bookDefinitions(parts) : undefined
  return inspectBody(parts.map(part=>bodyText(part,definitions)),byChapter)
}

function inspectBody(parts: string[], byChapter: boolean, chaptersWithOffsets?: ChapterProse[], cached?: Samples, spoken?: Mentions[]): ProseStats & { lengths: number[] } {
  const quotations: Quotations[]=[]
  const lexicon=frequencies(), phrases=frequencies(), openers=frequencies(), passives=frequencies(), speech=frequencies()
  const names=frequencies(), candidates=new Set<string>(), documents=frequencies()
  const lengths: number[]=[], examples=new Map<string,string[]>(), chapters=[]
  const longest: ProseStats['longest']=[], paragraphLengths: ProseStats['paragraphLengths']=[0,0,0,0,0]
  const tense={past:0,present:0}, tone={positive:0,negative:0}
  const felt: Record<Feeling,Counts>={joy:frequencies(),sadness:frequencies(),anger:frequencies(),fear:frequencies(),surprise:frequencies(),love:frequencies()}
  const mentions=spoken ?? findNames(parts.map(bodyLines))
  // The narration measured for Craft has no tone to report.
  const reads=byChapter || !spoken
  let total=0, quoted=0, paragraphs=0, passages=0, distinctInPassages=0, recurring=0
  for (const [partIndex,part] of parts.entries()) {
    const counts=frequencies()
    // A short tail never spills into another document or counts as a full sample.
    const distinct=new Set<string>()
    let passageWords=0, up=0, down=0
    const known=new Set([...mentions[partIndex]?.values() ?? []].flatMap(list=>list.flatMap(({form})=>plainWords(norm(form)))))
    const startWords=total, startQuoted=quoted, startSentences=lengths.length
    const chapter=chaptersWithOffsets?.[partIndex]
    const quotes=chapter?.script?scriptSpeech(chapter):quotationSpans(part,chapter)
    if (chaptersWithOffsets) quotations.push(quotes)
    for (const {0:paragraph,index} of part.matchAll(/[^\r\n]+/g)) {
      if (!paragraph.trim()) continue
      const start=total
      const spans=quotes.get(index)
      if (spans) quoted+=dialogue(paragraph,spans,speech)
      const segments=sentenceBreaker ? sentenceBreaker.segment(paragraph) : paragraph.split(/(?<=[.!?…])\s+/u)
      let before=''
      for (const segment of segments) {
        const sentence=(typeof segment==='string' ? segment : segment.segment).trim()
        const raw=plainWords(sentence)
        if (!raw.length) continue
        let offset=0, previous='', earlier=''
        const moods: number[]=[]
        lengths.push(raw.length)
        if (longest.length<3 || raw.length>(longest.at(-1)?.words ?? 0)) {
          longest.push({words:raw.length, text:sentence.slice(0,480)+(sentence.length>480?'…':''), part:partIndex})
          longest.sort((a,b)=>b.words-a.words)
          if (longest.length>3) longest.pop()
        }
        total+=raw.length
        for (const [i,token] of raw.entries()) {
          const word=norm(token)
          if (!i) freq(openers,word)
          freq(lexicon,word)
          freq(counts,word)
          if (reads && carriesMood(word)) moods.push(i)
          countVerb(word,previous,tense,passives)
          // Advance through the original tokens in order. A capital after
          // opening quotes can simply be the first word of a line of dialogue.
          const pos=sentence.indexOf(token,offset)
          if (/^\p{Lu}[\p{L}\p{M}'’‐‑-]*\p{Ll}/u.test(token)) {
            const name=token.replaceAll('’',"'").replace(/'s$/,'')
            const key=norm(name)
            if (!STOPWORDS.has(key) && !notNames.has(key)) {
              if (i && !/["'“‘„«]/.test(sentence.slice(offset,pos))) candidates.add(name)
              freq(names,name)
            }
          }
          offset=pos+token.length
          distinct.add(word)
          if (++passageWords===100) {
            distinctInPassages+=distinct.size
            passages++
            passageWords=0
            distinct.clear()
          }
          if (i>=2 && (!STOPWORDS.has(earlier) || !STOPWORDS.has(previous) || !STOPWORDS.has(word))) {
            const phrase=earlier+' '+previous+' '+word
            const n=(phrases.get(phrase) ?? 0)+1
            if (n===2) recurring++
            phrases.set(phrase,n)
          }
          earlier=previous
          previous=word
        }
        if (moods.length) for (const {word,side,feelings} of readMood(sentence,raw,moods,before,known)) {
          if (side>0) up++
          if (side<0) down++
          for (const name of feelings) freq(felt[name],word)
        }
        before=sentence
      }
      const size=total-start
      if (size) {
        paragraphs++
        paragraphLengths[size<=10?0:size<=25?1:size<=50?2:size<=100?3:4]++
      }
    }
    if (byChapter) for (const word of counts.keys()) freq(documents,word)
    tone.positive+=up
    tone.negative+=down
    if (byChapter) chapters.push({counts,positive:up,negative:down,total:total-startWords,
      quoted:quoted-startQuoted,sentences:lengths.length-startSentences})
  }
  // Any capitalized name, a place too, except words found mostly in lowercase.
  // These don't count as adverbs or echoes.
  const nameKeys=new Set<string>()
  for (const name of candidates) {
    const key=norm(name)
    if ((names.get(name) ?? 0)*2>=(lexicon.get(key) ?? 0)) nameKeys.add(key)
  }
  const people=castOf(mentions).slice(0,10), cast=people.map(({name,count}): Frequency=>[name,count])
  const size=chapters.filter(c=>c.total).length
  const sections=chapters.map(({counts,...row},i)=>({
    ...row, cast:castCounts(mentions[i],cast),
    distinctive:ranked(distinctiveScores(counts,documents,size),3).map(([word])=>word)
  }))
  const tags={plain:tally(speech,plainTags),other:tally(speech,otherTags),top:ranked(speech,6)}
  const top=ranked(lexicon,10,contentWord)
  const repeated=ranked(phrases,6,(_,n)=>n>1)
  const matchesFor=([name,set]: [string, Set<string>]): Frequency=>{
    const matches: Frequency[]=[]
    for (const word of set) {
      const n=lexicon.get(word)
      if (n) matches.push([word,n])
    }
    examples.set(name,ranked(matches,3).map(([word])=>word))
    return [name,sum(matches.map(([,n])=>n))]
  }
  const sensory=Object.entries(senses).map(matchesFor)
  const emotions=Object.fromEntries(Object.entries(felt).map(([name,counts])=>{
    examples.set(name,ranked(counts,3).map(([word])=>word))
    return [name,sum([...counts.values()])]
  }))
  const voice=Object.entries(pronouns).map<Frequency>(([name,set])=>[name,tally(lexicon,set)])
  const variety=passages ? distinctInPassages/passages : null
  return {total, quoted, paragraphs, unique:lexicon.size, lengths, top, repeated, sensory, examples, voice,
    ...(chaptersWithOffsets ? {craft:craftStats(chaptersWithOffsets,cast,mentions,sections,nameKeys,quotations,measureNarration,cached)} : {}),
    sections, longest, variety, passages, recurring, paragraphLengths, openers:ranked(openers,6),
    cast, castForms:people.map(p=>p.forms), tags, tense, tone, feelings:emotions, ...wordStats(lexicon,total,lengths.length,passives,nameKeys)}
}

function castCounts(mentions: Mentions | undefined, cast: Frequency[]) {
  const counts=frequencies()
  for (const list of mentions?.values() ?? []) for (const {name} of list) freq(counts,name)
  return cast.map(([name])=>counts.get(name) ?? 0)
}

// Use the same English measures on the narration alone. The non-chapter
// path doesn't run Craft again, and name detection stays local to the sample.
function measureNarration(text: string) {
  const {total,lengths,readability,flags}=inspectBody([text],false,undefined,undefined,[])
  if (!readability) return null
  return {sentence:total/lengths.length,syllables:readability.syllables,adverbs:flags.adverbs.rate,
    filters:flags.filters.rate,hedges:flags.hedges.rate,passive:flags.passive.rate}
}

// Keep work and memory in the worker. A long novel still returns at most
// 96 strokes, sampled in consecutive groups of approximately equal length.
export function compactAnalysis(parts: string[], byChapter=true, cached?: Samples, index?: number, script=false,
    edits?: readonly CastEdit[]): ProseAnalysis {
  // Supply the other chapters' definitions to the lexer without rewriting
  // labels in the source to which editor offsets refer.
  const definitions=byChapter && parts.length>1 ? bookDefinitions(parts) : undefined
  const book=byChapter?parts.map(part=>chapterProse(part,definitions,script)):undefined
  // A chapter's report uses the names the whole book gives its people.
  const everyone=book && findNames(book.map(linesOf),edits)
  const chapters=index===undefined?book:book?.slice(index,index+1)
  const mentions=index===undefined?everyone:everyone?.slice(index,index+1)
  const bodies=chapters?chapters.map(c=>c.body):parts.map(part=>bodyText(part)).filter(hasWords)
  const {lengths,...report}=inspectBody(bodies,byChapter,chapters,cached,mentions)
  const count=lengths.length, samples=Math.min(count,96)
  const strokes=[]
  for (let i=0;i<samples;i++) {
    const start=Math.floor(i*count/samples), end=Math.floor((i+1)*count/samples)
    strokes.push({start:start+1,end,mean:average(lengths.slice(start,end))})
  }
  lengths.sort((a,b)=>a-b)
  const median=((lengths[Math.floor(count/2)] ?? 0)+(lengths[Math.ceil(count/2)-1] ?? 0))/2
  const rhythm={count,strokes,median,mean:count?report.total/count:0,min:lengths[0],max:lengths.at(-1)}
  return {...report,rhythm,...(script?{script}:{}),...(byChapter?{}:{journalDays:bodies.length})}
}

// This module doubles as the local, short-lived analysis worker. Only computed
// statistics and the three short excerpts cross back to the writing interface.
if (typeof DedicatedWorkerGlobalScope !== 'undefined' && self instanceof DedicatedWorkerGlobalScope) {
  const scope=self
  scope.onmessage = ({data}: MessageEvent<{ parts:string[], byChapter:boolean, cached?:Samples, index?:number, script?:boolean, cast?:CastEdit[] }>) =>
    scope.postMessage(compactAnalysis(data.parts,data.byChapter,data.cached,data.index,data.script,data.cast))
}

interface ProseQueue {worker?: Worker}
export function analyzeParts(parts: string[], onReport: (report: ProseAnalysis) => void,
  onError: (error: unknown) => void, byChapter=true, queue?: ProseQueue, index?: number, script=false, cast?: CastEdit[]) {
  const selected=index===undefined?parts:[parts[index] ?? '']
  const cached=byChapter?cachedSamples(selected):undefined
  function finish(result: ProseAnalysis) {
    if (result.craft) rememberSamples(selected,result.craft.density.samples)
    onReport(result)
  }
  const inline=()=>{
    let result
    try { result=compactAnalysis(parts,byChapter,cached,index,script,cast) }
    catch (error) { return onError(error) }
    finish(result)
  }
  // Overview sends one work at a time to the same worker. Other selections
  // release their worker as soon as the report arrives.
  let worker: Worker | undefined, timer: ReturnType<typeof setTimeout> | undefined, cancelled=false
  const release=()=>{worker?.terminate(); if (queue) queue.worker=undefined}
  const stop=()=>{ cancelled=true; release(); clearTimeout(timer) }
  const fallback=()=>{
    release()
    if (!cancelled) timer=setTimeout(()=>{if (!cancelled) inline()},0)
  }
  try {
    worker=queue?.worker ?? new Worker(import.meta.url, {type:'module', name:'Manuscript analysis'})
    if (queue) queue.worker=worker
    worker.onmessage=(event: MessageEvent<ProseAnalysis>)=>{
      if (cancelled) return
      if (!queue) stop()
      finish(event.data)
    }
    worker.onerror=event=>{event.preventDefault(); fallback()}
    worker.postMessage({parts,byChapter,...(index===undefined?{}:{index}),...(script?{script}:{}),...(cast?.length?{cast}:{}),...(cached?.some(s=>s!==undefined)?{cached}:{})})
  } catch { fallback() }
  return stop
}

// A time bucket refers to the first recorded edit, not the entire day's output.
export function summarize(entries: Entries, today: string, counts?: Map<string,number>): HabitStats {
  const rows = [...entries.values()].filter(e=>e.date<=today)
    .map(e=>{
      const journal=counts?.get(e.date) ?? countWords(e.text), count=dailyCount(e,journal)
      return {e,count,journal,met:metGoal(e,count)}
    })
    .filter(r=>r.count || r.met)
    .sort((a,b)=>a.e.date.localeCompare(b.e.date))
  const weekdays: number[][] = [[],[],[],[],[],[],[]], starts = [0,0,0,0,0,0]
  let best: HabitRow | null = null
  for (const row of rows) {
    const {e, count} = row
    if (!best || count>best.count) best=row
    weekdays[(dateOf(e.date).getDay()+6)%7]?.push(count)
    if (count && e.startedAt != null) {
      const bin=Math.floor(new Date(e.startedAt).getHours()/4)
      starts[bin]=(starts[bin] ?? 0)+1
    }
  }
  return {
    rows, weekdays, starts, best, total:sum(rows.map(r=>r.count)),
    streak:streaks(rows.filter(r=>r.met).map(r=>r.e.date),today), byDate:new Map(rows.map(r=>[r.e.date, r]))
  }
}

export function timelineSamples(entry: Entry | null | undefined) {
  // A single pasted passage is a real observation, but not a speed curve.
  const sorted = [...(entry?.timeline ?? [])].sort((a,b)=>a[0]-b[0])
  const samples: TimelinePoint[] = []
  for (const [t,n] of sorted) {
    if (samples.at(-1)?.[0]===t) samples.pop()
    samples.push([t,n])
  }
  return samples
}

// A day's projectWords are habit credit. The words themselves already live
// in the current drafts, including any imported and archived manuscripts.
// Skip obvious blanks here. The worker excludes pages containing only
// definitions when it counts days with visible prose.
const hasWords=(text: string)=>/[\p{L}\p{N}]/u.test(text)
interface WritingSource {
  source: string
  parts: string[]
  project?: Project
}

export function writingSources(entries: Entries, projects: Projects, today: string) {
  const sources: WritingSource[]=[...projects.values()].sort((a,b)=>b.updatedAt-a.updatedAt)
    .map(project=>{
      const chapters=project.chapters.map(c=>({...c}))
      return {source:project.id,project:{...project,chapters},parts:chapters.map(c=>c.text)}
    })
  const journal=[...entries.values()].filter(e=>e.date<=today && hasWords(e.text))
    .sort((a,b)=>a.date.localeCompare(b.date)).map(e=>e.text)
  if (journal.length) sources.unshift({source:'journal',parts:journal})
  return sources
}

type Tab = 'overview' | 'habit' | 'daily' | 'book' | 'craft'
type AnalysisRequest = WritingSource & { chapter: string, unit: string }

interface InsightsOptions {
  entries: Entries
  projects: Projects
  today: string
  day?: string
  projectId?: string
  onDay: (day: string) => void
  onChapter: (project: string,chapter: string,echo?: EchoSelection) => void
  journalHeaders?: () => Record<string,string>
  saveTarget: SaveTarget
  saveCast?: SaveCast
}

interface InsightsState {
  entries: Entries
  projects: Projects
  sources: WritingSource[]
  today: string
  day: string
  month: string
  source: string
  chapter: string
  tab: Tab
  data?: HabitStats
  timing?: HabitAnalysis
  request: AnalysisRequest | null
  reports: Map<string, ProseAnalysis>
  summaries: Map<string, WorkSummary | null>
}

const note = (text: string) => `<p class="ins-note">${text}</p>`
const empty = (text: string) => `<p class="ins-empty">${text}</p>`
const action = (name: string, label: string) => `<button class="ins-link" data-do="${name}" type="button">${label}</button>`
const metrics = (pairs: [string,string][]) => `<dl class="ins-metrics">${pairs.map(([label,value]) =>
  `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`
const arrow = (type: string, label: string, disabled=false) =>
  `<button type="button" class="ins-arrow" aria-label="${label}" title="${label}" data-do="${type}" ${disabled?'disabled':''}>
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${type==='prev'?'M12 5l-5 5 5 5':'M8 5l5 5-5 5'}"/></svg>
  </button>`

// The grid and overlay share a coordinate system, even as the chart resizes.
// The month has a native button per day underneath, so each value is accessible.
interface ChartGap {from: number, to: number, start: number, end: number, label: string}
function lineChart(pairs: [number,number][], {label, ticks, monthly=false, gaps=[]}: {label: string, ticks: string[], monthly?: boolean, gaps?: (ChartGap & {times: string})[]}) {
  const first=pairs[0], last=pairs.at(-1)
  if (!first || !last) return ''
  const max = pairs.reduce((max,[,y])=>Math.max(max,y),1)
  const magnitude = 10 ** Math.floor(Math.log10(max))
  const ceiling = Math.ceil(max/(magnitude/2)) * (magnitude/2)
  const start = first[0], span = last[0]-start || 1
  const xy = pairs.map<[number,number]>(([x,y])=>[+((x-start)*800/span).toFixed(2), +(149-y*142/ceiling).toFixed(2)])
  const coords = xy.map(p=>p.join(',')).join(' ')
  const dots = monthly ? xy.map(([x,y],i) => pairs[i]?.[1] ?
    `<circle cx="${x}" cy="${y}" r="3.5" fill="var(--accent)"/>` : '').join('') : ''
  const axes = [0,71,142].map(d=>`<path d="M0 ${149-d}H800" fill="none" stroke="var(--line)" stroke-dasharray="${d?'3 4':'0'}"/>`).join('')
  const percent = (x: number)=>+((x-start)*100/span).toFixed(2)
  // bindPace measures these labels and shows the ones with room.
  const breaks = gaps.map(({from,to,label,times})=>
    `<span class="ins-gap" style="left:${percent(from)}%;width:${(percent(to)-percent(from)).toFixed(2)}%"><small><span class="ins-long">${label.replace(/ break$/,'<i> break</i>')}</span><span class="ins-times">${times}</span></small></span>`).join('')
  return `<figure class="ins-chart${monthly?'':' ins-pace'}" role="img" aria-label="${esc(label)}">
    <div class="ins-plot">
      <svg viewBox="0 0 800 150" preserveAspectRatio="none" aria-hidden="true">
        ${axes}
        <polygon points="0,149 ${coords} 800,149" fill="var(--accent)" opacity=".085"/>
        <polyline points="${coords}" fill="none" stroke="var(--accent)" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" vector-effect="non-scaling-stroke"/>
        ${dots}
      </svg>${breaks}
      <span class="ins-peak">${number(ceiling)}</span>
    </div>
    <figcaption class="${monthly?'ins-days':''}">${monthly?ticks.join(''):ticks.map(t=>`<span>${t}</span>`).join('')}</figcaption></figure>`
}

function distribution(rows: Frequency[], unit = '', examples?: Map<string, string[]>) {
  const max = Math.max(1,...rows.map(([,n])=>n))
  return `<dl class="ins-dist">${rows.map(([name,n])=>`
    <div><dt>${name}</dt><dd>
      <span aria-hidden="true" class="ins-freq"><i style="width:${n*100/max}%"></i></span>
      <span>${number(n)}${unit}</span>
    </dd>${examples?.get(name)?.length?`<dd class="ins-example">${esc(examples.get(name)?.join(', ') ?? '')}</dd>`:''}</div>`).join('')}</dl>`
}

function calendar(month: string, today: string, data: HabitStats) {
  const buttons = Array.from({length:daysInMonth(month)},(_,i)=>{
    const date=month+'-'+pad(i+1), row=data.byDate.get(date)
    const description = fullDate(date) + (date>today?'':', '+plural(row?.count??0,'word')+(row?.met?', goal reached':''))
    return `<button type="button" class="ins-date ${row?.met?'met':row?'partial':''}" data-ins-date="${date}"
      title="${description}" aria-label="${description}" ${date>today?'disabled':''} ${date===today?'aria-current="date"':''}>
      <span>${i+1}</span>${row?.met?'<span class="ins-tick" aria-hidden="true">✓</span>':''}
    </button>`
  })
  return `<div class="ins-calendar" style="--days:${buttons.length}" aria-label="Choose a day">${buttons.join('')}</div>`
}

function tracker(rows: HabitRow[]) {
  const tags = new Map<string, {date: string, value: string}[]>()
  for (const {e} of rows) {
    for (const match of e.text.matchAll(/^([A-Z][A-Z_]{1,39}):[ \t]+([^\n\r]+)/gm)) {
      const [,label,value]=match
      if (!label || !value) continue
      const items=tags.get(label) ?? []
      items.push({date:e.date,value:value.trim()})
      tags.set(label,items)
    }
  }
  if (!tags.size) return ''
  return `<section class="ins-block"><h3>Journal tags</h3>
    ${[...tags].map(([key,items])=>{
      const numeric=items.every(item=>/^-?\d{1,9}(\.\d+)?$/.test(item.value))
      const values = items.map(i=>Number(i.value))
      const summary=plural(items.length,'mention')+(numeric?' · average '+decimal(average(values)):'')
      return `<details class="ins-tag"><summary>${esc(key)} <span>${summary}</span></summary>
        ${[...items].reverse().map(({date,value})=>`<p><button class="ins-link" data-ins-date="${date}" type="button">${shortDate(date)}</button> ${esc(value)}</p>`).join('')}
      </details>`
    }).join('')}</section>`
}

function highlights(data: HabitStats) {
  const best = data.weekdays.map((values,i)=>({i, n:values.length, avg:average(values)}))
    .filter(row=>row.n>=2).sort((a,b)=>b.avg-a.avg)
  const weekdays=['Mondays','Tuesdays','Wednesdays','Thursdays','Fridays','Saturdays','Sundays']
  const high = best[0] && best[1] && best[0].avg>best[1].avg ? best[0] : null
  const windows=['midnight and 4 am','4 am and 8 am','8 am and noon','noon and 4 pm','4 pm and 8 pm','8 pm and midnight']
  const most=Math.max(...data.starts)
  const regular=data.starts.filter(n=>n===most).length===1 && most>=2
  return {
    weekday:high ? note(`${weekdays[high.i]} had the highest average among weekdays with at least two entries. You wrote ${plural(Math.round(high.avg),'word')} per day across ${number(high.n)} entries.`) : '',
    time:regular ? note(`You most often started between ${windows[data.starts.indexOf(most)]} (${number(most)} of ${plural(sum(data.starts),'recorded day')}).`) : ''
  }
}

export const scoringHelp='Typing, dictation and pastes under 100 words count toward today’s goal. Imports don’t count. Deleting words you wrote today lowers the count.';
export const scoringRules=[
  'Larger pastes, second copies and Find replacements don’t count.',
  'Words you move keep their credit, whether you drag them, cut and paste, or copy them and delete the original.',
  'Correcting a spelling doesn’t change the count.',
  'Only words you type yourself count toward vocabulary.',
  'Wordhoard checks goals and badges when you finish a link or leave its paragraph.',
  'Once a day is over, its count stays the same. You keep the badges you’ve earned.',
  'A chapter’s written total includes words from earlier days that are still there.',
];

function habit(state: InsightsState) {
  const {month,today}=state
  const data=state.data ??= summarize(state.entries,today,state.timing?.journalCounts)
  const rows=data.rows.filter(r=>r.e.date.startsWith(month))
  const current=month===today.slice(0,7)
  const totals=sum(rows.map(r=>r.count))
  const nDays=current ? dateOf(today).getDate() : daysInMonth(month)
  const lastMonth=monthShift(month,-1)
  const lastDays=current ? Math.min(nDays,daysInMonth(lastMonth)) : daysInMonth(lastMonth)
  const previous=data.rows.filter(r=>r.e.date.startsWith(lastMonth) && dateOf(r.e.date).getDate()<=lastDays)
  const difference=totals-sum(previous.map(r=>r.count))
  const comparison=previous.length && rows.length && (!current || nDays===lastDays) ? note(`${difference===0?'The same word count as':plural(Math.abs(difference),'word')+(difference>0?' more than':' fewer than')} ${current?(lastDays===1?'on the first day':'in the first '+plural(lastDays,'day'))+' of ': 'in '}${monthTitle(lastMonth)}.`) : ''
  const days: [number,number][] = Array.from({length:nDays},(_,i)=>[i+1, data.byDate.get(month+'-'+pad(i+1))?.count ?? 0])
  const graph=rows.length && nDays>1 ? lineChart(days,{
    monthly:true, label:`Daily words in ${monthTitle(month)}. ${plural(totals,'word')} in total. Choose a day below for details.`,
    ticks: [1,...[7,14,21,28].filter(d=>d<nDays-2),nDays].map(n=>`<span style="left:${100*(n-1)/(nDays-1)}%">${n}</span>`)
  }) : ''
  const tips=highlights(data)
  const times=sum(data.starts) ? `<section><h3>When you start</h3>${note('First edit of each day, in local time')}
    ${distribution(data.starts.map((n,i)=>[['12–4 am','4–8 am','8 am–noon','12–4 pm','4–8 pm','8 pm–midnight'][i] ?? '',n]))}${tips.time}</section>` : ''
  const history=data.best ? `
    <section class="ins-block"><h3>All time</h3>
    ${metrics([['Words',number(data.total)],['Days written',number(data.rows.length)],...streakRows(data.streak.current,data.streak.longest)])}
    ${note(`You met your goal ${data.streak.total===1?'once':number(data.streak.total)+' times'}. Your highest count was ${plural(data.best.count,'word')} on <button type="button" data-ins-date="${data.best.e.date}" class="ins-link">${shortDate(data.best.e.date)}</button>.`)}
    </section>
    ${fold('Writing patterns',times?'Weekdays and start times':'Words by weekday',`<div class="ins-cols">
      <section><h3>Words by weekday</h3>${note('Average per writing day')}
      ${distribution(data.weekdays.map((values,i)=>[['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][i] ?? '',Math.round(average(values))]))}${tips.weekday}</section>
      ${times}
    </div>`)}
    ${tracker(rows)}` : ''
  return `<div class="ins-nav"><div>${arrow('prev','Previous month')}<h2>${monthTitle(month)}</h2>${arrow('next','Next month',current)}</div>
    ${current?'':action('now','This month')}</div>
    ${metrics([['Words',number(totals)],['Days written',number(rows.length)],['Goals met',number(rows.filter(r=>r.met).length)],['Words per writing day',rows.length?number(Math.round(totals/rows.length)):'—']])}
    ${graph}${comparison}
    ${calendar(month,today,data)}
    ${rows.length?note('Choose a day for details. A check means you met your goal.'):
      empty(current?scoringHelp+' '+action('write','Write today'):'No writing recorded this month.')}
    ${state.timing?renderHabitStats(state.timing,month,today,{fold,esc,note,decimal}):''}
    ${history}`
}

// A long pause gets a narrow strip of fixed width, so the hours between two
// sessions don't squeeze the writing itself into the edges of the chart.
const longPause=20*60000
// A length stands beside two times without seconds, so it leaves them out too.
const minute=(ms: number)=>Math.floor(ms/60000)*60000
export function shortenPauses(samples: TimelinePoint[]) {
  const pauses=samples.map(([t],i)=>t-(samples[i-1]?.[0] ?? t))
  const writing=pauses.reduce((sum,ms)=>sum+(ms>longPause?0:ms),0), long=pauses.filter(ms=>ms>longPause)
  const width=Math.max(writing,60000)*Math.min(.05,.3/Math.max(1,long.length)), gaps: ChartGap[]=[]
  let at=0
  const points=samples.map<[number,number]>(([t,words],i)=>{
    const ms=pauses[i] ?? 0, from=at
    at+=ms>longPause?width:ms
    if (ms>longPause) gaps.push({from,to:at,start:t-ms,end:t,label:duration(minute(t)-minute(t-ms))+' break'})
    return [at,words]
  })
  return {points,gaps}
}

// Name the offset from UTC on a day when the clocks changed.
function dayClock(samples: TimelinePoint[]) {
  const offset=(ms: number)=>new Date(ms).getTimezoneOffset()
  const changed=offset(samples[0]?.[0] ?? 0)!==offset(samples.at(-1)?.[0] ?? 0)
  return (ms: number)=>clock(ms)+(changed?utcOffset(offset(ms)):'')
}

function paceChart(samples: TimelinePoint[]) {
  const first=samples[0], last=samples.at(-1)
  if (!first || !last || samples.length<2) return ''
  const time=dayClock(samples), {points,gaps}=shortenPauses(samples)
  const start=time(first[0]), end=time(last[0])
  const breaks=gaps.map(gap=>({...gap,times:time(gap.start)+' to '+time(gap.end)}))
  const list=breaks.map(({times,label})=>times+', '+label.replace(/ break$/,'')).join('; ')
  return lineChart(points,{gaps:breaks,
    label:`Word count from ${start} until ${end}${gaps.length?', with '+plural(gaps.length,'long break')+' shortened':''}. Started at ${first[1]} and finished at ${plural(last[1],'word')}.${list?` ${breaks.length===1?'Break':'Breaks'}: ${list}.`:''}`,
    ticks:[start,end]
  })+valueHint('Touch the chart to see times and word counts.')
}

export function paceReading(samples: TimelinePoint[]): Pace {
  const time=dayClock(samples), {points,gaps}=shortenPauses(samples), span=points.at(-1)?.[0] || 1
  return {points:points.map(([x])=>x/span),
    breaks:gaps.map(({from,to,start,end,label})=>({from:from/span,to:to/span,ms:end-start,text:`${time(start)} to ${time(end)}, ${label}`})),
    text:i=>{
      const [ms,words]=samples[i] ?? [0,0]
      return time(ms)+', '+plural(words,'word')
    }}
}

function sittings(e: Entry) {
  const rows=daySittings(e), best=rows.reduce((max,s)=>Math.max(max,s.words),0)
  // A single sitting is already the whole pace chart.
  if (rows.length<2) return ''
  const time=({from,to}: {from: number, to: number})=>{
    const start=clock(from), end=clock(to)
    return start===end?start:(start.slice(-2)===end.slice(-2)?start.slice(0,-3):start)+'–'+end
  }
  return fold('Sittings',plural(rows.length,'sitting')+' · up to '+plural(best,'word'),
    note('A pause longer than five minutes starts a new sitting. The bars show the words you kept from each one.')+
    distribution(rows.map(s=>[time(s),s.words])))
}

function daily(state: InsightsState) {
  const {day, today, entries}=state, e=entries.get(day)
  const history=state.data?.byDate
  const previous=history?.get(day)
  const journal=previous?.journal ?? (e?countWords(e.text):0)
  const count=previous?.count ?? dailyCount(e,journal), met=!!e && metGoal(e,count)
  const controls=`<div class="ins-nav"><div>${arrow('prev','Previous day')}
      <h2><label class="ins-day-picker">${shortDate(day)}<input type="date" data-change="date" aria-label="Choose a date" max="${today}" value="${day}"></label></h2>
      ${arrow('next','Next day',day===today)}</div>${day===today?'':action('now','Today')}</div>`
  if (!e || !journal && !hasEntry(e)) return controls + empty('No writing recorded for this day. '+(day===today?action('write','Write today'):action('habit','Browse the month')))
  const row={count,met,e}
  const samples=timelineSamples(e), chart=paceChart(samples)
  const stats: [string,string][]=[['Words toward goal',number(row.count)]], details: string[]=[]
  if (e.activeMs>0) stats.push(['Active time',duration(e.activeMs)])
  if (e.activeMs>=60000) {
    stats.push(['Words per minute',number(Math.round(row.count*60000/e.activeMs))])
    details.push('Pace counts only active writing time.')
  }
  if (e.startedAt!=null) {
    // The chart begins with this time, unless the first edits didn't change the count.
    const start=clock(e.startedAt)
    if (!chart || clock(samples[0]?.[0] ?? 0)!==start) details.unshift('First edit at '+start+'.')
    if (e.breaks!=null) {
      stats.push(['Breaks',number(e.breaks)])
      details.push('Pauses of three minutes or more count as breaks.')
    }
  }
  if (journal && !count) details.push(scoringHelp)
  // The figures on the prose cover the entry. Manuscripts have their own.
  if (journal) state.request={source:'day',parts:[e.text],unit:'Entry',chapter:''}
  return `${controls}
    ${metrics(stats)}
    ${note(`Journal ${signed(journalGrowth(e,journal))} · Manuscripts ${signed(manuscriptGrowth(e))} · ${row.met?'Met the':'Daily'} ${number(e.goal)}-word goal${row.met && e.timeTo750Ms!=null && e.timeTo750Ms>0?' in '+duration(e.timeTo750Ms):''}`)}
    ${chart?`<section class="ins-block"><h3>Writing pace</h3>${note('Words over the course of the day')}${chart}</section>`:''}
    ${details.length?note(details.join(' ')):''}
    <div class="ins-actions">${action('open',day===today?'Open today’s page':'Open daily page')}</div>
    ${sittings(e)}
    ${tracker([row])}
    ${journal?`<section class="ins-block"><h3>Journal entry</h3>${reportFrame()}</section>`:''}`
}

const reportFrame=()=>'<div class="ins-report" aria-busy="true">'+loadingScreen('Checking the text…',true)+'</div>'

// These short summaries outlive the four detailed reports in the cache.
export function workSummary({total,quoted,paragraphs,rhythm,journalDays,script}: ProseAnalysis): WorkSummary {
  return {...(script?{script}:{}),total,quoted,paragraphs,journalDays,sentences:rhythm.count,means:rhythm.strokes.map(g=>g.mean)}
}

function allWriting(state: InsightsState) {
  const summaries=state.sources.map(s=>state.summaries.get(s.source))
  if (summaries.includes(undefined)) return note('Counting words…')
  if (!summaries.every(s=>s!=null)) return note('Some writing couldn’t be counted. Reopen Overview to try again.')
  const total=sum(summaries.map(s=>s.total))
  const entries=state.summaries.get('journal')?.journalDays ?? 0
  const scope=[plural(state.projects.size,'manuscript'),number(entries)+(entries===1?' journal entry':' journal entries')]
  return `<div class="ins-total">
    <div><h2>${plural(total,'word')}</h2>${note(scope.join(' · '))}</div>
    ${metrics([['Sentences',number(sum(summaries.map(s=>s.sentences)))],
      ['Paragraphs',number(sum(summaries.map(s=>s.paragraphs)))],
      [summaries.some(s=>s.script)?'Dialogue':'In quotes',pct(sum(summaries.map(s=>s.quoted)),total)]])}
  </div>`
}

function wordLabel(value: number, bold=false) {
  const n=decimal(value)
  return (bold?'<b>'+n+'</b>':n)+(n==='1'?' word':' words')
}

function workNumbers(summary: WorkSummary | null | undefined) {
  if (summary===undefined) return '<span>Reading…</span>'
  if (!summary) return '<span>Count unavailable</span>'
  const {total,quoted,sentences,means,script}=summary
  if (!total) return '<span>0 words</span>'
  const peak=Math.max(...means)
  // Keep the shape of the complete rhythm chart at a much smaller scale.
  const lines=means.map((n,i)=>`M${i*3} 46v-${Math.max(2,Math.round(45*n/peak))}`).join('')
  return `<span>${wordLabel(total,true)}</span>
    <span><b>${pct(quoted,total)}</b> ${script?'dialogue':'in quotes'}</span>
    <span>${wordLabel(total/sentences,true)} / sentence</span>
    <svg role="img" aria-label="Sentence rhythm, taller strokes mean longer sentences" viewBox="0 0 ${Math.max(96,means.length*3)} 48" preserveAspectRatio="none">
      <path d="${lines}" stroke="currentColor" stroke-width="2"/>
    </svg>`
}

// Only days that reached the goal make a streak. Before the first of them,
// "0 days" beside a day of writing would look like a mistake.
const streakRows=(current:number,best:number):[string,string][]=>best?[['Current streak',plural(current,'day')],['Best streak',plural(best,'day')]]:[]

function habitPreview({days,goals,current,best}: BadgeStats['totals']) {
  return days ? `<section class="ins-block">
    <div class="ins-nav"><h2>Writing habit</h2>${action('habit','Monthly stats')}</div>
    ${metrics([['Days written',number(days)],['Goals met',number(goals)],
      ...streakRows(current,best)])}
    ${note(scoringHelp+' The overview includes all your prose, even large imports.')}
  </section>` : ''
}

function overview(state: InsightsState) {
  const {sources,summaries}=state
  const history='<div class="ins-history"></div>'
  if (!sources.length) return empty('Write or import an entry or manuscript to see your stats here. '+action('write','Write today'))+history
  const works=sources.map(({source,project,parts})=>{
    const days=summaries.get(source)?.journalDays
    const label=project ? formatName(project)+(isWhole(project)?'':' · '+plural(parts.length,unitOf(project)))+
      (project.archived?' · Archived':'') : days===undefined?'':plural(days,'day')
    return `<button type="button" class="ins-work" data-ins-source="${esc(source)}">
      <span class="ins-title"><strong>${project?esc(project.title):'Journal'}</strong><span>${label}</span></span>
      <span class="ins-numbers">${workNumbers(summaries.get(source))}</span>
      <svg class="ins-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>
    </button>`
  }).join('')
  return `<div class="ins-totals" role="status">${allWriting(state)}</div>
    <section class="ins-works"><h2>By work</h2>
      ${note('Choose a title to see its Craft report.<span class="ins-key"> Taller strokes mark longer sentences.</span>')}
      ${works}
    </section>${history}`
}

function cadence({count,strokes,median,mean,min,max}: ProseAnalysis['rhythm']) {
  const top=Math.max(1,...strokes.map(g=>g.mean))
  const bars=strokes.map(({start,end,mean:n})=>{
    const caption=start===end ? 'Sentence '+number(start) : 'Sentences '+number(start)+'–'+number(end)
    return `<i style="height:${Math.max(3,100*n/top)}%" title="${caption} · ${wordLabel(n)}"></i>`
  }).join('')
  const label=count===strokes.length ? 'One stroke per sentence' : 'Average sentence length in '+strokes.length+' passages'
  return `<section class="ins-block ins-rhythm"><h3>Sentence rhythm</h3>
    ${note(`${plural(count,'sentence')} · ${wordLabel(mean)} on average · median ${decimal(median)} · longest ${plural(max ?? 0,'word')}`)}
    <div class="ins-cadence" role="img" aria-label="${label}, in order. Sentence lengths range from ${min} to ${plural(max ?? 0,'word')}.">${bars}</div>
    <div class="ins-scale"><span>Start</span><span>${label}</span><span>End</span></div>${valueHint('Tap a bar for its length.')}
  </section>`
}

// Native disclosure keeps keyboard navigation and lets readers decide which
// information is helpful for this particular draft.
function fold(title: string, summary: string, contents: string) {
  return `<details class="ins-fold">
    <summary><strong>${title}</strong><span>${summary}</span>
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l5 5 5-5"/></svg>
    </summary><div class="ins-inside">${contents}</div>
  </details>`
}

function options(list: [string,string][], selected: string) {
  return list.map(([value,name])=>`<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(name)}</option>`).join('')
}

function terms(list: Frequency[]) {
  return `<ol class="ins-terms">${list.map(([word,n])=>`<li><span>${esc(word)}</span><b>${number(n)}</b></li>`).join('')}</ol>`
}

const chapterName=(project: Project, i: number, unit: string)=>{
  const chapter=project.chapters[i]
  return esc((chapter && chapterTitle(project,chapter)) || unit+' '+(i+1))
}
const toneRate=(row: SectionStats)=>row.total ? 1000*(row.positive-row.negative)/row.total : 0
const signed=(n: number)=>(n>0?'+':'')+decimal(n)
const capital=(word: string)=>word.charAt(0).toUpperCase()+word.slice(1)
const chapterLink=(project: Project, i: number, unit: string)=>
  `<button type="button" class="ins-link" data-ins-chapter="${esc(project.chapters[i]?.id ?? '')}">${chapterName(project,i,unit)}</button>`

export function takeaway(a: ProseAnalysis, {unit,project}: Pick<AnalysisRequest, 'unit' | 'project'>) {
  if (project && a.sections.length>1) {
    let best=0, index=0, low=1, tied=false
    a.sections.forEach(({quoted,total},i)=>{
      if (!total) return
      const share=quoted/total
      if (share>best) { best=share; index=i; tied=false }
      else if (share===best) tied=true
      low=Math.min(low,share)
    })
    const leader=a.sections[index]
    if (leader && best>low) {
      const link=chapterLink(project,index,unit)
      const label=project.chapters[index]?.title ? `${unit} ${index+1}, “${link}”,` : link
      const {quoted,total}=leader
      const sample=total===1?'Its only word is':`${number(quoted)} of its ${plural(total,'word')} ${quoted===1?'is':'are'}`
      return `${label} ${tied?'ties for':'has'} the highest share of dialogue. ${sample} ${a.script?'spoken':'in quotes'} (${pct(quoted,total)}), compared with ${pct(a.quoted,a.total)} across the ${workOf(project)}.`
    }
  }
  const [first,n]=a.openers[0] ?? ['',0]
  if (n>1) return `“${esc(capital(first))}” opens ${number(n)} of your ${plural(a.rhythm.count,'sentence')} (${pct(n,a.rhythm.count)}).`
  if (a.quoted) return `${plural(a.quoted,'word')} ${a.script?'of dialogue':'in quotes'} account${a.quoted===1?'s':''} for ${pct(a.quoted,a.total)} of the text.`
  return ''
}

// Each bar has an exact numeric counterpart in the chapter table below.
function toneChart(a: ProseAnalysis, project: Project, unit: string) {
  const rates=a.sections.map(toneRate)
  const peak=Math.ceil(rates.reduce((high,n)=>Math.max(high,Math.abs(n)),1))
  const interval=Math.ceil(rates.length/8)
  const bars=rates.map((n,i)=>{
    const label=chapterName(project,i,unit)+' · '+(a.sections[i]?.total?signed(n):'Empty')
    const tick=i===0 || i===rates.length-1 || ((i+1)%interval===0 && rates.length-i>interval/2 && i>=interval/2)
    return `<span title="${label}"><i class="${n<0?'below':''}" style="height:${50*Math.abs(n)/peak}%"></i>${tick?`<b>${i+1}</b>`:''}</span>`
  }).join('')
  return `<section class="ins-block ins-tone"><h3>Emotional tone by ${unit.toLowerCase()}</h3>
    ${note('Positive words minus negative words per 1,000. Above the line, positive words outnumber negative ones.')}
    <div class="ins-balance" role="img" aria-label="Net tone for ${plural(rates.length,unit.toLowerCase())} in order. Exact values appear in the table below.">
      <div aria-hidden="true"><span>+${number(peak)}</span><span>0</span><span>−${number(peak)}</span></div>
      <div aria-hidden="true">${bars}</div>
    </div>${valueHint('Tap a bar for its value.')}</section>`
}

function miniBar(value: number, peak: number, label: string) {
  return `<td>${label}<span class="ins-freq" aria-hidden="true"><i style="width:${peak?value*100/peak:0}%"></i></span></td>`
}

export function writtenToday(chapter: Chapter | undefined, today: string) {
  return chapter?.credit?.date===today ? chapter.credit.words : 0
}

function chapters(rows: SectionStats[], project: Project, unit: string, today: string, panel: typeof fold) {
  const counts=rows.map(s=>s.total).filter(Boolean)
  const low=counts.reduce((x,y)=>Math.min(x,y),Infinity)
  const high=counts.reduce((x,y)=>Math.max(x,y),0)
  const longest=rows.reduce((x,s)=>Math.max(x,s.sentences?s.total/s.sentences:0),0)
  const extent=low<high ? number(low)+'–'+number(high)+' words' : plural(high,'word')+' each'
  const subtitle=plural(counts.length,unit.toLowerCase())+' with text · '+extent
  return panel(unit+' by '+unit.toLowerCase(), subtitle, `
    ${note('Select a title for its own report. Distinctive words occur often here and in few other '+unit.toLowerCase()+'s. Tone is the balance of positive and negative words per 1,000.')}
    ${note('“Written today” counts today’s credited words still in each '+unit.toLowerCase()+'. Moving text between '+unit.toLowerCase()+'s can change these figures without changing your daily total.')}
    <div class="ins-table" tabindex="0" role="region" aria-label="${unit} statistics"><table class="ins-chapters">
      <thead><tr><th>${unit}</th><th>Words</th><th>Written today</th><th>Words per sentence</th><th>${project.kind==='script'?'Dialogue':'In quotes'}</th><th>Tone</th><th>Distinctive words</th></tr></thead>
      <tbody>${rows.map((row,i)=>{
        const {total,quoted,sentences,distinctive}=row
        const mean=sentences?total/sentences:0
        return `<tr><th scope="row">${chapterLink(project,i,unit)}</th>
          ${miniBar(total,high,number(total))}<td>${number(writtenToday(project.chapters[i],today))}</td>
          ${miniBar(mean,longest,mean?decimal(mean):'—')}
          ${miniBar(quoted,total,pct(quoted,total))}<td>${total?signed(toneRate(row)):'—'}</td>
          <td>${esc(distinctive.join(', ')) || '—'}</td></tr>`
      }).join('')}</tbody>
    </table></div>`)
}

function craft(state: InsightsState) {
  const {source,chapter,entries,day,sources}=state
  const work=sources.find(s=>s.source===source), project=work?.project
  const parts=source==='day'?[entries.get(day)?.text??'']:work?.parts ?? []
  const choices: [string,string][]=[['journal','Entire journal'],['day','Journal · '+shortDate(day)]]
  for (const {project:p} of sources) if (p) choices.push([p.id,p.title+(p.archived?' (archived)':'')])
  const unit=project?unitTitle(project):'Chapter'
  const chapterChoices=project?.chapters.map<[string,string]>((c,i)=>[c.id,chapterTitle(project,c) || unit+' '+(i+1)]) ?? []
  const controls=`<div class="ins-choices">
    <label>Writing<select data-change="source">${options(choices, source)}</select></label>
    ${chapterChoices.length>1 ? `<label>${unit}<select data-change="chapter">${options([['','All '+unit.toLowerCase()+'s'],...chapterChoices],chapter)}</select></label>`:''}
    ${source==='day'?`<label>Date<input type="date" data-change="date" value="${day}" max="${state.today}"></label>`:''}
  </div>`
  state.request={source,parts,project,unit,chapter}
  return controls+reportFrame()
}

function rhythmDetails(a: ProseAnalysis, includeChart: boolean) {
  const {rhythm,paragraphLengths,openers}=a
  const buckets=['1–10','11–25','26–50','51–100','101+']
  const first=openers.map<Frequency>(([word,n])=>[esc(capital(word))+' · '+pct(n,rhythm.count),n])
  const summary=includeChart ? wordLabel(rhythm.mean)+' per sentence' : plural(a.paragraphs,'paragraph')
  return fold(includeChart?'Sentence rhythm and paragraphs':'Openers and paragraphs',summary,`
    ${includeChart?cadence(rhythm):''}
    <div class="ins-cols">
      <section><h3>Sentence openers</h3>${note('How often each word starts a sentence.')}${distribution(first)}</section>
      <section><h3>Paragraph lengths</h3>${note('Paragraphs grouped by word count. Each line of prose counts as a paragraph.')}
        ${distribution(paragraphLengths.map((n,i)=>[buckets[i]+' words',n]))}</section>
    </div>`)
}

function reading({ease,grade,wordLength}: NonNullable<ProseStats['readability']>) {
  return fold('Readability','Reading ease '+decimal(ease),`
    ${metrics([['Flesch reading ease',decimal(ease)],['Flesch–Kincaid grade',decimal(grade)],['Letters per word',decimal(wordLength)]])}
    ${note('Higher ease scores suggest simpler sentences and words. A score around 60–70 is typical of plain English.')}
    ${note('The grade estimates the US school year a reader would need. Both formulas use sentence length and estimated English syllables. Short samples can give extreme scores.')}
  `)
}

function speechDetails({tags,quoted,total}: ProseAnalysis) {
  const count=tags.plain+tags.other
  const summary=count ? pct(tags.plain,count)+' use “say” or “ask”' : plural(quoted,'word')+' in quotes'
  return fold('Dialogue and tags',summary,`
    ${note(`Quoted words make up ${pct(quoted,total)} of this selection. Some quotes may be outside dialogue.`)}
    ${count?`<div class="ins-cols">
      <section><h3>Likely dialogue tags</h3>
        ${note('Verbs like “said” and “asked” within three words before or after a quote.')}
        ${distribution([['Say or ask',tags.plain],['Other verbs',tags.other]])}</section>
      <section><h3>Frequent tags</h3>${terms(tags.top)}</section>
    </div>`:note('No speech verbs found near quotations.')}
  `)
}

function styleFlags(flags: ProseStats['flags']) {
  const groups: [keyof typeof flags, string, string][]=[
    ['adverbs','Adverbs in -ly','Words ending in -ly, excluding common exceptions like “only” and “family”.'],
    ['filters','Filter words','Verbs like “saw” and “thought” that tell us what someone notices or thinks.'],
    ['hedges','Hedges and intensifiers','Words like “almost” or “very” that soften or strengthen a statement.'],
    ['passive','Possible passives','A form of “be” followed by a past participle. This also catches some descriptions.']
  ]
  const summary=decimal(flags.adverbs.rate)+' adverbs in -ly per 1,000 words'
  return fold('Style flags',summary,`
    ${note('Compare passages of different lengths using the rate per 1,000 words. Check frequent matches when you revise.')}
    <div class="ins-cols ins-flags">${groups.map(([key,label,description])=>{
      const {count,rate,top}=flags[key]
      return `<section><h3>${label}</h3>
        <p><b>${decimal(rate)}</b> per 1,000 · ${number(count)} total</p>${note(description)}
        ${top.length?terms(top):''}</section>`
    }).join('')}</div>`)
}

function emotions({tone,feelings,examples}: ProseAnalysis) {
  const words=new Map<string, string[]>()
  const groups=Object.entries(feelings).map<Frequency>(([key,n])=>{
    const title=key==='love'?'Trust and love':capital(key)
    words.set(title,examples.get(key) ?? [])
    return [title,n]
  })
  const summary=number(tone.positive)+' positive · '+number(tone.negative)+' negative'
  return fold('Tone and feelings',summary,`
    <div class="ins-cols">
      <section><h3>Emotional tone</h3>${note('“Not happy” counts as negative. Irony goes unnoticed.')}
        ${distribution([['Positive',tone.positive],['Negative',tone.negative]])}</section>
      <section><h3>Feelings</h3>${note('Words linked to each feeling. Surprise can go either way.')}${distribution(groups,'',words)}</section>
    </div>`)
}

function orientation({time,tense}: ProseAnalysis) {
  const summary=tense.past===tense.present?'No dominant tense':tense.past>tense.present?'Mostly past tense':'Mostly present tense'
  return fold('Time and tense',summary,`
    <div class="ins-cols">
      <section><h3>Time references</h3>${note('Words that refer to time, such as “yesterday” or “tomorrow”.')}
        ${distribution([['Past',time.past],['Present',time.present],['Future',time.future]])}</section>
      <section><h3>Verb tense</h3>${note('An estimate from common past and present verb forms, including dialogue.')}
        ${distribution([['Past',tense.past],['Present',tense.present]])}</section>
    </div>`)
}

// Rates and averages say little about a few lines.
const briefEntry=50
function report(a: ProseAnalysis, {source,parts,project,unit,chapter}: AnalysisRequest, today=iso(), panel=fold) {
  if (!a.total || !a.readability) return empty('There’s no text to analyze here yet.')
  // What belongs to fiction is left out of an article.
  const entry=source==='day', article=!!project && isArticle(project)
  if (entry && a.total<briefEntry) return note(plural(a.total,'word')+', '+number(a.unique)+' distinct. Entries of '+briefEntry+' words or more also show sentence rhythm, tone and word choice.')
  const multiple=project!==undefined && !chapter && a.sections.length>1
  const current=chapter ? project?.chapters.find(c=>c.id===chapter) : project?.chapters.length===1 ? project.chapters[0] : undefined
  const showTone=multiple && a.sections.some(s=>s.positive!==s.negative)
  const insight=takeaway(a,{unit,project})
  const excerpts = a.longest.length>1 ? fold('Longest sentences', 'Read '+number(a.longest.length)+' excerpts',
    `<div class="ins-excerpts">${a.longest.map(item=>`<p><b>${plural(item.words,'word')}${project && !chapter && project.chapters.length>1 ? ' · '+chapterName(project,item.part,unit):''}</b>${esc(item.text)}</p>`).join('')}</div>`) : ''
  const variety=a.variety!=null ? note(`You used ${decimal(a.variety)} distinct words per 100 words, averaged over ${plural(a.passages,'complete passage')}. Passages run back to back within each document.`) : ''
  const diction=fold('Word choice',plural(a.recurring,'repeated phrase'),`
    ${variety}
    <div class="ins-cols">
      <section><h3>Frequent words</h3>${note('Excludes common English words')}${a.top.length?terms(a.top):empty('No matches yet.')}</section>
      <section><h3>Repeated phrases</h3>${note('Three consecutive words in a sentence')}${a.repeated.length?terms(a.repeated):empty('No repeated phrases in this selection.')}</section>
    </div>`)
  const voice=fold(article?'Senses and pronouns':'Senses and point of view', 'Sensory language and pronouns',`
    <div class="ins-cols">
      <section><h3>The five senses</h3>${note('A word can count toward more than one sense.')}${distribution(a.sensory,'',a.examples)}</section>
      <section><h3>Pronoun families</h3>${note('Includes possessives and contractions.')}${distribution(a.voice)}</section>
    </div>
    ${note('Wordhoard checks words against English word lists. Context doesn’t affect these counts.')}`)
  return metrics([
    ['Words', number(a.total)], ['Distinct words',number(a.unique)], [a.script?'Dialogue':'In quotes',pct(a.quoted,a.total)],
    ['Reading time','≈ '+number(article?readingMinutes(a.total):Math.ceil(a.total/220))+' min']
  ])+(current?note(plural(writtenToday(current,today),'word')+' written in this '+(project?textName(project):unit.toLowerCase())+' today.'):'')+
    (insight?`<p class="ins-insight">${insight}</p>`:'')+
    (showTone?toneChart(a,project,unit):cadence(a.rhythm))+
    (project && !article && !chapter && a.craft?densityChart(a.craft.density,project,unit,{esc,note}):'')+
    (multiple?chapters(a.sections,project,unit,today,panel):'')+
    (project && a.craft?craftReport(a.craft,project,chapter,unit,{fold:panel,esc,note,decimal}):'')+
    (entry && a.craft?entryEchoes(a.craft,parts[0] ?? '',{fold:panel,esc,note,decimal}):'')+
    (article || entry && !a.cast.length?'':castList(a,project,unit,i=>project?chapterLink(project,i,unit):'',{fold:panel,esc,note}))+emotions(a)+rhythmDetails(a,showTone)+
    (a.script || (entry || article) && !a.quoted?'':speechDetails(a))+styleFlags(a.flags)+(entry && a.total<100?'':reading(a.readability))+diction+voice+orientation(a)+excerpts+
    note((a.script?'Dialogue leaves out names and directions.':'Wordhoard estimates dialogue by counting words in quotes.')+` Reading time assumes ${article?230:220} words per minute.`)
}

const foldTitle=(details: Element)=>details.querySelector('summary strong')?.textContent ?? ''
function fillReport(target: HTMLElement, analysis: ProseAnalysis, request: AnalysisRequest, today: string, open?: Set<string>) {
  // Like Book's daily changes, the chapter tables can wait until opened.
  const panels: string[]=[]
  target.innerHTML=report(analysis,request,today,(title,summary,body)=>{
    const index=panels.push(body)-1
    return fold(title,summary,`<template data-panel="${index}"></template>`)
  })
  for (const panel of target.querySelectorAll<HTMLElement>('[data-panel]')) {
    const details=panel.closest('details'), fill=()=>{panel.outerHTML=panels[Number(panel.dataset.panel)] ?? ''}
    if (details && open?.has(foldTitle(details))) {
      details.open=true
      fill()
    } else details?.addEventListener('toggle',fill,{once:true})
  }
  if (analysis.craft && request.project && !isArticle(request.project) && !request.chapter)
    bindDensity(target,analysis.craft.density,request.unit,request.project.kind)
}

// Shared rendering helpers and the views exercised by the tab benchmark.
export {esc, decimal, note, fold, overview, habitPreview, habit, daily, craft, report}

export function renderInsights(root: HTMLElement, {entries,projects,today,day,projectId,onDay,onChapter,journalHeaders,saveTarget,saveCast}: InsightsOptions) {
  const sources=writingSources(entries,projects,today)
  const preferred=sources.find(s=>s.parts.some(hasWords)) ?? sources[0]
  const selected=projectId && projects.has(projectId) ? projectId : undefined
  const state: InsightsState={
    entries,projects,sources,today,day:day || today,month:(day || today).slice(0,7),
    reports:new Map<string,ProseAnalysis>(), summaries:new Map<string,WorkSummary | null>(), request:null,
    source:selected ?? preferred?.source ?? 'journal', chapter:'', tab:selected?'craft':day?'daily':'overview'
  }
  let loader=statsLoader(entries,projects,today,journalHeaders)
  const views={overview,habit,daily,book:()=>bookTab(state,options),craft}
  const isTab=(name: string): name is Tab => Object.hasOwn(views,name)
  const labels={overview:'Overview',habit:'Habit',daily:'Daily',book:'Book',craft:'Craft'}
  root.innerHTML='<section class="insights" aria-label="Writing statistics"><div class="ins-tabs" role="group" aria-label="View"></div><div class="ins-view"></div></section>'
  // Keep the DOM helper local so the same module loads in a worker.
  function find(selector: string) {
    const node=root.querySelector<HTMLElement>(selector)
    if (!node) throw new Error('Missing Stats element '+selector)
    return node
  }
  const el=find('.insights')
  let stop: (()=>void) | undefined, timer: ReturnType<typeof setTimeout> | undefined
  function cancel() {
    clearTimeout(timer)
    loader.cancelBook()
    stop?.()
    state.request=null
  }
  function load({source,parts,chapter,project}: WritingSource & {chapter?: string},
      display: (report: ProseAnalysis | null) => void, queue?: ProseQueue) {
    // The source strings stay fixed until leaving Stats or rolling into a new day.
    const key=source+'|'+(source==='day'?state.day:chapter || '')
    const cached=state.reports.get(key)
    if (cached) return display(cached)
    stop=analyzeParts(parts,analysis=>{
      if (state.reports.size>=4) {
        const oldest=state.reports.keys().next()
        if (!oldest.done) state.reports.delete(oldest.value)
      }
      state.reports.set(key,analysis)
      if (!chapter && source!=='day') state.summaries.set(source,workSummary(analysis))
      display(analysis)
    },()=>display(null),Boolean(project) || source==='day',queue,chapter?project?.chapters.findIndex(c=>c.id===chapter):undefined,project?.kind==='script',project?.cast)
  }
  // Keep one worker active at a time. A tab change can cancel both the
  // current book and the remaining queue without replacing focused buttons.
  function fillOverview() {
    let index=0
    const {sources}=state
    const queue: ProseQueue={}
    const total=el.querySelector('.ins-totals')
    // Reuse the badge worker's totals, including goals reached before cutting text.
    const history=find('.ins-history')
    loader.collection().then(({totals})=>{
      if (history.isConnected) history.innerHTML=habitPreview(totals)
    },()=>{history.innerHTML=note('Couldn’t read writing totals. Reopen Overview to try again.')})
    const targets=el.querySelectorAll('.ins-numbers')
    function next() {
      let work=sources[index]
      while (work && state.summaries.get(work.source)) work=sources[++index]
      if (!work) {
        stop?.()
        if (total) total.innerHTML=allWriting(state)
        return
      }
      const {source}=work
      load(work,analysis=>{
        if (!analysis) state.summaries.set(source,null)
        const target=targets.item(index++)
        target.innerHTML=workNumbers(state.summaries.get(source))
        const label=target.parentElement?.querySelector('.ins-title span')
        if (label && analysis?.journalDays!==undefined) label.textContent=plural(analysis.journalDays,'day')
        timer=setTimeout(next,0)
      },queue)
    }
    timer=setTimeout(next,0)
  }
  function render(focus?: string) {
    cancel()
    find('.ins-tabs').innerHTML=Object.entries(labels).map(([id,label])=>
      `<button type="button" data-do="${id}" aria-pressed="${state.tab===id}">${label}</button>`).join('')
    const view=find('.ins-view')
    if (state.tab==='habit' && !state.timing) {
      view.innerHTML=loadingScreen('Loading writing times…',true)
      const loading=view.firstElementChild
      loader.timing().then(result=>{
        if (!view.isConnected || !view.contains(loading)) return
        state.timing=result
        view.innerHTML=habit(state)
      },()=>{
        if (view.isConnected && view.contains(loading)) view.innerHTML=habit(state)+note('Couldn’t read writing times. Reopen Habit to try again.')
      })
    } else view.innerHTML=views[state.tab](state)
    if (state.tab==='daily') bindPace(view,paceReading(timelineSamples(entries.get(state.day))))
    const project=projects.get(state.source)
    if (state.tab==='book' && project) fillBook(find('.book-report'),project,state.today,loader.book(project),saveTarget,{esc,note,decimal,fold})
    if (state.tab==='overview') fillOverview()
    if (state.request) {
      const request=state.request, target=find('.ins-report')
      load(request,analysis=>{
        if (state.request!==request || !root.contains(target)) return
        if (analysis) fillReport(target,analysis,request,state.today)
        else target.innerHTML=empty('The analysis couldn’t finish. Try a shorter selection.')
        target.setAttribute('aria-busy','false')
      })
    }
    if (focus) {
      const control=el.querySelector<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(focus)
      const target=control && !control.disabled?control:el.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      focusControl(target,{preventScroll:true})
      if (target && target.getBoundingClientRect().top<0) target.scrollIntoView({block:'center'})
    }
  }
  // Count the names again after a correction, keeping the report open where
  // the writer was reading it.
  async function changeCast(project: Project, cast: CastEdit[]) {
    const request=state.request
    const saved=await saveCast?.(project,cast) ?? false
    if (!request || state.request!==request || request.source!==project.id || !request.project) return saved
    if (project.cast) request.project.cast=project.cast
    else delete request.project.cast
    for (const key of state.reports.keys()) if (key.startsWith(project.id+'|')) state.reports.delete(key)
    const target=find('.ins-report')
    target.setAttribute('aria-busy','true')
    load(request,analysis=>{
      if (state.request!==request || !root.contains(target)) return
      if (analysis) {
        const open=new Set([...target.querySelectorAll('details[open]')].map(foldTitle))
        const place=()=>target.querySelector('[data-cast],[data-cast-changes]')?.closest('details')?.getBoundingClientRect().top
        const before=place()
        fillReport(target,analysis,request,state.today,open)
        target.querySelector<HTMLElement>('[data-cast],[data-cast-changes]')?.focus({preventScroll:true})
        const after=place()
        if (before!==undefined && after!==undefined && after!==before) scrollBy(0,after-before)
      }
      target.setAttribute('aria-busy','false')
    })
    return saved
  }
  el.addEventListener('click',event=>{
    if (!(event.target instanceof Element)) return
    const button=event.target.closest('button')
    if (!button) return showValue(event)
    if (button.disabled) return
    if (button.dataset.cast!==undefined || button.dataset.castChanges!==undefined) {
      const project=projects.get(state.source), report=state.reports.get(state.source+'|'+state.chapter)
      if (!project || !report) return
      const save=(cast: CastEdit[])=>changeCast(project,cast)
      return button.dataset.cast===undefined?editChanges(project,save,{esc}):editName(Number(button.dataset.cast),report,project,save,{esc,note})
    }
    const {openChapter,offset,length,echo}=button.dataset
    if (openChapter) {
      if (offset===undefined) return onChapter(state.source,openChapter)
      const snapshot=state.request?.project?.chapters
      const current=projects.get(state.source)?.chapters
      const chapter=snapshot?.find(c=>c.id===openChapter)
      if (!chapter || !echo || !length || !snapshot || !current || current.length!==snapshot.length ||
          snapshot.some((c,i)=>c.id!==current[i]?.id || c.text!==current[i]?.text)) {
        button.disabled=true
        button.insertAdjacentHTML('afterend',`<span role="alert">The ${state.request?.project?workOf(state.request.project):'manuscript'} changed. Reopen Craft to refresh this echo.</span>`)
        return
      }
      const start=Number(offset)
      return onChapter(state.source,openChapter,{source:chapter.text,start,end:start+Number(length),text:echo})
    }
    const {today}=state
    const action=button.dataset.do, date=button.dataset.insDate
    let focus
    if (button.dataset.insSource) {
      state.source=button.dataset.insSource
      state.chapter=''
      state.tab='craft'
      focus='[data-change="source"]'
    } else if (button.dataset.insChapter) {
      state.chapter=button.dataset.insChapter
      focus='[data-change="chapter"]'
    } else if (date) {
      state.day=date
      state.month=date.slice(0,7)
      state.tab='daily'
    } else if (action==='open' || action==='write') {
      return onDay(action==='write'?today:state.day)
    } else if (action && isTab(action)) {
      state.tab=action
    } else if (action==='prev' || action==='next' || action==='now') {
      const dir=action==='prev'?-1:1
      if (state.tab==='habit') {
        state.month=action==='now'?today.slice(0,7):monthShift(state.month,dir)
        state.day=state.month===today.slice(0,7)?today:state.month+'-01'
      } else {
        state.day=action==='now'?today:shift(state.day,dir)
        state.month=state.day.slice(0,7)
      }
      focus='[data-do="'+action+'"]'
    } else return
    render(focus || '[aria-pressed="true"]')
  })
  el.addEventListener('change',event=>{
    if (!(event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement)) return
    const {value,dataset}=event.target
    if (dataset.change==='source') {
      state.source=value
      state.chapter=''
    } else if (dataset.change==='chapter') state.chapter=value
    else if (dataset.change==='date') {
      if (!value || value>state.today || !event.target.validity.valid) {
        event.target.value=state.day
        return
      }
      state.day=value
      state.month=value.slice(0,7)
    } else return
    render('[data-change="'+dataset.change+'"]')
  })
  function dispose() {
    cancel()
    state.summaries.clear()
    state.reports.clear()
  }
  function updateDay(next: string) {
    if (state.today===next) return
    dispose()
    if (state.day===state.today || state.day>next) state.day=next
    state.month=state.day.slice(0,7)
    state.today=next
    state.sources=writingSources(entries,projects,next)
    state.data=state.timing=undefined
    loader=statsLoader(entries,projects,next,journalHeaders)
    render(el.contains(document.activeElement)?'[aria-pressed="true"]':undefined)
  }
  render()
  return {dispose,updateDay}
}
