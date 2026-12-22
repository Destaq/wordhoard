import test from 'node:test'
import assert from 'node:assert/strict'
import {badgeStats, collectionStats} from '../src/badges.ts'
import {habitStats} from '../src/habitstats.ts'
import {statsLoader} from '../src/stats-loader.ts'
import {renderHabitStats} from '../src/habitstats-view.ts'
import {decimal, esc, fold, habit, note} from '../src/insights.ts'
import {blankEntry, countWords, recordEdit, recordManuscriptEdit, replaceChapters, restoreChapters, restoreEntry, shift} from '../src/journal.ts'
import {uniform} from '../src/origins.ts'
import {parseFile} from '../src/transfer.ts'
import type {Entry, Project, TimelinePoint} from '../src/types.ts'

const today='2026-02-22'
const clock=(h: number,m=0,s=0)=>new Date(2026,1,22,h,m,s).getTime()
const entry=(date: string,text='',timeline: TimelinePoint[]=[]): Entry=>({...blankEntry(date),text,timeline,origins:uniform(text,'typed',date)})
const run=(date: string,counts: number[])=>entry(date,'',counts.map((n,i)=>[clock(6,i),n]))
const report=(entries: Entry[],month='2026-02')=>renderHabitStats(
  {...habitStats(entries,today),...badgeStats(entries,[],today)},month,today,{fold,esc,note,decimal})

test('an untimed page, an isolated sample and a blank journal produce no timing claims',()=>{
  const data=habitStats([run(today,[600]),entry('2026-02-01','Untimed')],today)
  assert.deepEqual(data.hours,Array<number>(24).fill(0))
  assert.equal(data.warmup,null)
  assert.equal(data.longest,null)
  assert.equal(data.trend.size,0)
  assert.equal(report([]),'')
})

test('hourly counts use local time, ignore cuts and the baseline, and count fresh gains after a pause',()=>{
  const day=entry(today,'',[
    [clock(6,2),100], [clock(6),101], [clock(5,59),100], [clock(6,0,30),120],
    [clock(6,0,30),103], [clock(6,1),78], [clock(7,55),200]
  ])
  const original=structuredClone(day.timeline)
  const rows=[day,run('2026-02-23',[0,9999])]
  const {hours,longest}=habitStats(rows,today)
  assert.equal(hours[6],25)
  assert.equal(hours[7],100)
  assert.equal(hours.reduce((a,b)=>a+b,0),125)
  assert.deepEqual(longest,{date:today,minutes:3,words:25})
  assert.deepEqual(day.timeline,original)
  const html=report(rows)
  assert.match(html,/Most of your words come between 6 and 8 am\./)
  assert.match(html,/title="5 am, 0 words" style="height:0%"/)
  assert.match(html,/role="img"[^>]*aria-label="Words by local hour\.[^"]+6 am, 25 words\. 7 am, 100 words/)
})

test('restores and replacements change the pace balance without adding hourly words or extending a run',async()=>{
  const page=blankEntry(today)
  recordEdit(page,'Rain rain rain rain rain',clock(11))
  const old=structuredClone(page)
  recordEdit(page,'',clock(11,1),0,'deleteContentBackward')
  restoreEntry(page,old.text,clock(11,2),old.origins,old.ids)
  assert.deepEqual(page.timeline.at(-1),[clock(11,2),5])
  recordEdit(page,page.text+'.',clock(12))
  const timing=await statsLoader(new Map([[today,page]]),new Map(),today).timing()
  assert.equal(timing.hours.some(Boolean),false)
  assert.deepEqual(timing.longest,{date:today,minutes:1,words:0})
  recordEdit(page,'Rain.',clock(12,1),0,'insertReplacementText',null,{start:4,end:24,internal:true})
  assert.deepEqual(page.timeline.at(-1),[clock(12,1),1])
  recordEdit(page,'Rain. Sun',clock(12,2))
  assert.equal(habitStats([page],today).hours[12],1)
})

test('book-wide replacement and version restore update pace without a second writing gain',()=>{
  const page=blankEntry(today), c={id:'a',title:'',text:''}
  const book:Project={id:'book',title:'Book',kind:'book',chapters:[c],archived:false,revision:1,updatedAt:1}
  recordManuscriptEdit(page,book,c,'Rain falls',clock(11))
  const version=structuredClone(book.chapters)
  replaceChapters(page,book,new Map([['a','']]),clock(11,1))
  assert.deepEqual(page.timeline.at(-1),[clock(11,1),0])
  restoreChapters(page,book,version,clock(11,2))
  assert.deepEqual(page.timeline.at(-1),[clock(11,2),2])
  assert.equal(habitStats([page],today).hours.some(Boolean),false)
})

test('peak windows can wrap around midnight and ties do not invent a winner',()=>{
  const day=entry(today,'',[[clock(0),0],[clock(0,1),18],[clock(23),32]])
  assert.match(report([day]),/between 11 pm and 1 am/)
  assert.match(report([run(today,[0,4])]),/busiest hour starts at 6 am/)
  const tie=entry(today,'',[[clock(6),0],[clock(6,1),4],[clock(12),8]])
  assert.match(report([tie]),/tie at 4 words/)
  const split=entry(today,'',[[clock(6),0],[clock(6,1),6],[clock(7),11],[clock(12),20],[clock(16),28]])
  assert.match(report([split]),/Your busiest two hours are between 6 and 8 am/)
})

test('a single evening gain leaves the morning start distribution and summary visible',()=>{
  const rows=Array.from({length:10},(_,i)=>{
    const day=entry(shift(today,i-10))
    recordEdit(day,'Morning',Date.parse(day.date+'T06:00:00'))
    return day
  })
  const evening=entry(today)
  recordEdit(evening,'Moon',clock(18))
  recordEdit(evening,'Moon rises',clock(18,1))
  rows.push(evening)
  const html=habit({
    entries:new Map(rows.map(e=>[e.date,e])),projects:new Map(),today,day:today,month:today.slice(0,7),
    sources:[],source:'journal',chapter:'',tab:'habit',reports:new Map(),summaries:new Map(),request:null,
    timing:{...habitStats(rows,today),...badgeStats(rows,[],today)}
  })
  assert.ok(html.includes('Words by hour'))
  assert.ok(html.includes('When you start'))
  assert.ok(html.includes('You most often started between 4 am and 8 am (10 of 11 recorded days).'))
})

test('monthly and all-time longest runs use elapsed sample times before rounding for display',()=>{
  const short=entry('2026-02-21'), long=entry(today)
  recordEdit(short,'one',Date.parse(short.date+'T06:00:59'))
  recordEdit(short,'one two three',Date.parse(short.date+'T06:02:00'))
  recordEdit(long,'one',clock(6))
  recordEdit(long,'one two',clock(6,1,59))
  const {longest,trend}=habitStats([short,long],today)
  assert.equal(longest?.date,today)
  assert.equal(longest?.minutes,119/60)
  assert.deepEqual(trend.get('2026-02')?.longest,longest)
  assert.match(report([short,long]),/1 word added in 2 minutes/)
  assert.match(report([short]),/2 words added in 1 minute/)
  assert.match(report([entry(today,'',[[clock(6,0,59),0],[clock(6,1),1]])]),/1 word added in under a minute/)
})

test('a three-minute gap starts a new run, a shorter pause only interrupts the warm-up window',()=>{
  const day=entry(today,'',[
    [clock(5,56),0],[clock(5,57),1],[clock(6),7],[clock(6,1),12],
    [clock(6,3,59),20],[clock(6,4),25],[clock(6,5),30],[clock(6,6),35]
  ])
  const {warmup,longest}=habitStats([day],today)
  assert.deepEqual(longest,{date:today,minutes:6,words:28})
  assert.equal(warmup,3)
  const cut=habitStats([run(today,[20,18,17,0])],today)
  assert.equal(cut.hours.some(Boolean),false)
  assert.deepEqual(cut.longest,{date:today,minutes:3,words:0})
  assert.equal(cut.warmup,null)
})

test('a run starts at the first count after a break, but the hour keeps the gain',()=>{
  const day=entry(today,'',[[clock(6),0],[clock(12),500],[clock(12,1),501]])
  const {hours,longest,trend}=habitStats([day],today)
  assert.equal(hours[12],501)
  assert.deepEqual(longest,{date:today,minutes:1,words:1})
  assert.deepEqual(trend.get('2026-02')?.longest,longest)
})

test('warm-up uses a sustained pace within a run and monthly trends retain the longest run and median wait',()=>{
  const rows=[
    run(today,[0,1,6,11,16]),
    run('2026-01-06',[0,1,2,12,22,32]),
    run('2026-01-04',[0,10,20,30,31,32]),
    run('2026-01-05',[0,0,5,10,15]),
    run('2026-02-02',[0,1000,1000,1001])
  ]
  const {warmup,longest,trend}=habitStats(rows,today)
  assert.equal(warmup,1)
  assert.deepEqual(longest,{date:'2026-01-04',minutes:5,words:32})
  assert.deepEqual([...trend.keys()],['2026-01','2026-02'])
  assert.equal(trend.get('2026-01')?.warmup,1)
  assert.equal(trend.get('2026-02')?.warmup,1)
  assert.equal(trend.get('2026-02')?.longest?.words,16)
  assert.equal(habitStats(rows.slice(0,2),today).warmup,1.5)
  assert.equal(habitStats([run(today,[0,10,20,30])],today).warmup,0)
  assert.equal(habitStats([run(today,[0,1000,1000,1001])],today).warmup,null)
  const html=report(rows)
  assert.match(html,/aria-label="Median warm-up by month\.[^"]+Jan 2026, 1 minute\. Feb 2026, 1 minute/)
  assert.match(html,/aria-label="Longest run by month\.[^"]+Jan 2026, 5 minutes\. Feb 2026, 4 minutes/)
})

test('first appearances follow daily page dates, sharing badge tokenization and excluding manuscript credit',()=>{
  const page=entry(today,'THRUM thrum _scrimshaw_ [star](https://example.com) can’t')
  page.projectWords=300
  const rows=[page,entry('2026-01-01',"st**ar** can't"),entry('2025-12-31','sTaR'),
    entry('2026-02-24','future'),entry('2026-01-02','star')]
  const data=badgeStats(rows,[],today)
  assert.deepEqual([...data.vocabulary.keys()],['2025-12','2026-01','2026-02'])
  assert.equal(data.vocabulary.get('2025-12')?.count,1)
  assert.equal(data.vocabulary.get('2026-01')?.count,1)
  assert.deepEqual(data.vocabulary.get('2026-02'),{count:2,examples:['thrum','scrimshaw']})
  assert.equal(data.badges.find(b=>b.id===54)?.value,4)
  assert.equal(data.journalCounts.get(today),countWords(page.text))
  assert.equal(data.journalCounts.has('2026-02-24'),false)
  assert.match(report(rows),/2 new words in your daily pages this month · <em>thrum, scrimshaw<\/em>/)
  assert.match(report(rows,'2026-01'),/1 new word in your January 2026 daily pages/)
})

test('editing an earlier page moves a first appearance and examples stay bounded',async()=>{
  const old=entry('2026-01-12','thrum')
  const now=entry(today,'Thrum and scrimshaw season summer winter')
  const days=new Map([[today,now],[old.date,old]]), books=new Map<string,Project>()
  const before=await collectionStats(days,books,today)
  assert.deepEqual(before.vocabulary.get('2026-02'),{count:5,examples:['scrimshaw','season','summer','winter']})
  old.text=''
  old.origins=[]
  old.revision++
  const after=await collectionStats(days,books,today)
  assert.deepEqual(after.vocabulary.get('2026-02'),{count:6,examples:['thrum','scrimshaw','season','summer']})
  assert.ok(!after.vocabulary.has('2026-01'))
})

test('restored writing counts by entry date and explains a month of familiar vocabulary',()=>{
  const rows=parseFile('sample.json',JSON.stringify({entries:[
    {date:today,revision:1,text:'An old orchard. '.repeat(6000),origins:uniform('An old orchard. '.repeat(6000),'typed',today)},
    {date:'2026-01-31',revision:1,text:'AN OLD *orchard*.',origins:uniform('AN OLD *orchard*.','typed','2026-01-31')}
  ]}))
  const {vocabulary,journalCounts}=badgeStats(rows,[],today)
  assert.equal(journalCounts.get(today),18000)
  assert.equal(vocabulary.get('2026-01')?.count,3)
  assert.equal(vocabulary.get('2026-02')?.count,0)
  assert.match(report(rows),/Every word in your daily pages this month appeared in an earlier month/)
  for (const month of ['2026-01','2026-02']) {
    assert.match(report(rows,month),/first time you type it in your daily pages\. Dictation, pastes, imports and manuscripts are excluded\./)
  }
})

test('Habit and badges share typed words while the daily page size still includes imports and pastes',()=>{
  const rows=parseFile('sample.json',JSON.stringify({entries:[
    {date:today,text:'An old orchard. '.repeat(6000)},
    {date:'2026-01-31',text:'AN OLD *orchard*.'}
  ]}))
  const page=rows.find(e=>e.date===today)
  assert.ok(page)
  const before=badgeStats(rows,[],today)
  assert.equal(before.journalCounts.get(today),18000)
  assert.equal(before.vocabulary.size,0)
  recordEdit(page,page.text+'river rain ',1,0,'insertFromPaste','river rain ')
  recordEdit(page,page.text+'orchard rain',2)
  const after=badgeStats(rows,[],today)
  assert.equal(after.journalCounts.get(today),18004)
  assert.deepEqual(after.vocabulary.get('2026-02'),{count:2,examples:['orchard','rain']})
  assert.equal(after.badges.find(b=>b.id===54)?.value,2)
})

test('multiple edits in one minute never create a break in a continuous seven-and-a-half-minute run',async()=>{
  const day=entry(today)
  let previous=0
  for (const seconds of [0,10,60,210,220,239,389,419,450]) {
    const time=clock(6)+seconds*1000
    recordEdit(day,day.text+'one ',time,previous)
    previous=time
  }
  assert.equal(day.breaks,0)
  assert.equal(day.activeMs,450000)
  assert.deepEqual(day.timeline.map(([time,count])=>[(time-clock(6))/1000,count]),
    [[0,1],[10,2],[60,3],[210,4],[239,6],[389,7],[419,8],[450,9]])
  const result=habitStats([day],today)
  assert.deepEqual(result.longest,{date:today,minutes:7.5,words:8})
  assert.deepEqual(result.trend.get('2026-02')?.longest,result.longest)
  assert.equal(result.hours[6],8)
  assert.equal(result.warmup,null)

  // Earlier versions retained the final time in each minute. The worker
  // still knows when this day began and that no break occurred.
  delete day.sessionTimeline
  day.timeline=day.timeline.filter(([time])=>[10,60,239,419,450].includes((time-clock(6))/1000))
  const loader=statsLoader(new Map([[today,day]]),new Map(),today)
  const legacy=await loader.timing()
  assert.deepEqual(legacy.longest,{date:today,minutes:7.5,words:7})
})

test('actual breaks use the first edit of the new run, including more typing in that minute',()=>{
  const day=entry(today)
  let previous=0
  for (const seconds of [0,30,210,225,240,300,360]) {
    const time=clock(6)+seconds*1000
    recordEdit(day,day.text+'word ',time,previous)
    previous=time
  }
  assert.equal(day.breaks,1)
  const {longest,warmup,hours}=habitStats([day],today)
  assert.deepEqual(longest,{date:today,minutes:2.5,words:4})
  assert.equal(hours[6],6)
  assert.equal(warmup,0)
})

test('legacy samples respect the break count and keep a definite pause even with inconsistent metadata',()=>{
  const day=entry(today,'',[[clock(6,0,30),1],[clock(6,3,40),3],[clock(6,5),6],[clock(7),10]])
  day.startedAt=clock(6)
  day.breaks=1
  assert.deepEqual(habitStats([day],today).longest,{date:today,minutes:5,words:5})
  // A very large imported gap cannot be a pair of adjacent writing minutes.
  day.breaks=0
  day.timeline.push([253402300799000,11])
  assert.deepEqual(habitStats([day],today).longest,{date:today,minutes:5,words:5})
})

test('a measured first minute can start the warm-up window, including after a pause',()=>{
  for (const before of [[],[[clock(5),0] as TimelinePoint]]) {
    const page=entry(today,'',[...before,[clock(6),1],[clock(6,0,30),4],[clock(6,1),7],[clock(6,2),10]])
    const {warmup,longest,trend}=habitStats([page],today)
    assert.equal(longest?.words,9)
    assert.equal(warmup,0)
    assert.equal(trend.get('2026-02')?.warmup,0)
  }
  assert.equal(habitStats([run(today,[4,7,10])],today).warmup,null)
})
