import test from 'node:test'
import assert from 'node:assert/strict'
import {threadCpuUsage} from 'node:process'
import type { Entry, Project } from '../src/types.ts'
import { blankEntry } from '../src/journal.ts'
import { inspectProse, summarize, timelineSamples, compactAnalysis, analyzeParts, writingSources, shortenPauses, daily, writtenToday, takeaway } from '../src/insights.ts'

const today = '2026-12-20'
const entry = (date: string, overrides: Partial<Entry>): Entry => ({...blankEntry(date),...overrides})
const records = (...rows: Entry[]) => new Map(rows.map(e=>[e.date,e]))
const book = (id: string, updatedAt: number, texts: string[], archived=false): Project => ({
  id, title:id, kind:'book', revision:1, updatedAt, archived,
  chapters:texts.map((text,i)=>({id:String(i),title:'',text}))
})

test('a blank journal leaves manuscripts in newest-first order, including archived and empty drafts',()=>{
  const days=records(entry(today,{text:'   ',projectWords:40}),entry('2026-12-21',{text:'Future entry'}))
  const projects=new Map([
    ['old',book('old',1,['A story.'],true)],
    ['new',book('new',3,['Morning.','Evening.'])],
    ['empty',book('empty',2,[''])]
  ])
  const sources=writingSources(days,projects,today)
  assert.deepEqual(sources.map(s=>s.source),['new','empty','old'])
  assert.deepEqual(sources[0]?.parts,['Morning.','Evening.'])
})

test('Overview counts journal prose through today and manuscript text without duplicating daily credit',()=>{
  const days=records(
    entry(today,{text:'Day two.',projectWords:3}),
    entry('2026-12-19',{text:'Day one.'}),
    entry('2026-12-21',{text:'Future entry'})
  )
  const projects=new Map([['book',book('book',1,['The story begins.'])]])
  const sources=writingSources(days,projects,today)
  assert.deepEqual(sources.map(s=>s.source),['journal','book'])
  assert.deepEqual(sources[0]?.parts,['Day one.','Day two.'])
  assert.equal(sources.reduce((n,s)=>n+compactAnalysis(s.parts).total,0),7)
})

test('habit totals use the local day, custom goals and shared journal/manuscript credit',()=>{
  const rows=records(
    entry('2026-12-18',{text:'first second',projectWords:97,goal:100}),
    entry('2026-12-19',{text:'first second',projectWords:98,goal:100}),
    entry(today,{projectWords:17,goal:12}),
    entry('2026-12-21',{projectWords:999,goal:10}),
    entry('2026-12-01',{})
  )
  const result=summarize(rows,today)
  assert.equal(result.rows.length,3)
  assert.equal(result.total,216)
  assert.deepEqual(result.streak,{current:2,longest:2,total:2})
  assert.deepEqual(result.weekdays,[[],[],[],[],[99],[100],[17]])
  assert.equal(result.best?.e.date,'2026-12-19')
  assert.deepEqual(result.starts,[0,0,0,0,0,0])
})

test('goal and streak calculations reuse worker counts even below a custom goal',()=>{
  const days=records(
    entry('2026-12-18',{goal:1000}),
    entry('2026-12-19',{goal:1000,projectWords:250}),
    entry(today,{goal:1000,peakWords:1000})
  )
  for (const e of days.values()) Object.defineProperty(e,'text',{get:()=>assert.fail('read journal text twice')})
  const counts=new Map([...days.keys()].map(date=>[date,750]))
  const data=summarize(days,today,counts)
  assert.deepEqual(data.rows.map(r=>r.met),[false,true,true])
  assert.deepEqual(data.streak,{current:2,longest:2,total:2})
})

test('Daily reuses the displayed count and previously measured days for below-goal pages',()=>{
  const yesterday=entry('2026-12-19',{goal:1000}), current=entry(today,{goal:1000})
  const entries=records(yesterday,current)
  let reads=0
  for (const e of entries.values()) Object.defineProperty(e,'text',{get:()=>{reads++; return 'word '.repeat(750)}})
  const state: Parameters<typeof daily>[0]={entries,projects:new Map(),today,day:today,month:today.slice(0,7),
    sources:[],source:'day',chapter:'',tab:'daily',reports:new Map(),summaries:new Map(),request:null}
  const page=daily(state)
  assert.match(page,/<dd>750<\/dd>/)
  assert.doesNotMatch(page,/point|scoring/i)
  assert.equal(reads,3,'one count, the selected page’s tag scan and its report')
  state.data=summarize(entries,today,new Map([[today,750],[yesterday.date,750]]))
  reads=0
  assert.match(daily(state),/<dd>750<\/dd>/)
  assert.equal(reads,2,'only the tag scan and the report need the text after visiting Habit')
})

test('meeting the goal before revision retains the day without padding the word count',()=>{
  const result=summarize(records(entry(today,{text:'',peakWords:11,goal:10})),today)
  assert.equal(result.rows.length,1)
  assert.equal(result.total,0)
  assert.equal(result.streak.current,1)
})

test('Daily counts net growth while Craft shows each chapter’s own growth for today',()=>{
  const e=entry(today,{text:'word '.repeat(121),journalBulk:100,projectDeficit:12})
  const project=book('book',1,['word '.repeat(20),'older words','a draft'])
  const [first,second]=project.chapters
  assert.ok(first && second)
  first.credit={date:today,words:20}
  second.credit={date:'2026-12-19',words:2}
  assert.equal(summarize(records(e),today).total,9)
  assert.deepEqual(project.chapters.map(c=>writtenToday(c,today)),[20,0,0])
})

test('the first edit goes into its local four-hour window, absent timestamps stay absent',()=>{
  const date='2026-12-19'
  const {starts}=summarize(records(
    entry(date,{text:'Night',startedAt:new Date(2026,11,19,23,59).getTime()}),
    entry(today,{text:'Morning',startedAt:new Date(2026,11,20,8).getTime()}),
    entry('2026-12-12',{text:'Imported'})
  ),today)
  assert.deepEqual(starts,[0,0,1,0,0,1])
})

test('pace samples are ordered, keep decreases, and use the latest count at a tied instant',()=>{
  const e=entry(today,{timeline:[[100,8],[50,15],[100,10],[110,0]]})
  assert.deepEqual(timelineSamples(e),[[50,15],[100,10],[110,0]])
  assert.deepEqual(e.timeline,[[100,8],[50,15],[100,10],[110,0]])
  assert.deepEqual(timelineSamples(null),[])
})

test('chapter metrics and rhythm do not combine paragraphs or chapters',()=>{
  const a=inspectProse(['Night falls. It is cold.\nOne more line', 'The lake was still and bright.'])
  assert.deepEqual(a.lengths,[2,3,3,6])
  assert.deepEqual(a.sections.map(s=>[s.total,s.sentences,s.quoted]),[[8,3,0],[6,1,0]])
  assert.equal(a.longest[0]?.part,1)
  assert.equal(a.longest[0]?.words,6)
  assert.equal(a.paragraphs,3)
  assert.equal(a.total,14)
})

test('straight, curly, Czech and French double quotes count words without consuming apostrophes',()=>{
  const a=inspectProse(['"I can’t." She waved. “There you go.”', '„Ahoj světe.“ «Je suis là.»'])
  assert.equal(a.quoted,10)
  assert.equal(a.total,12)
  assert.equal(Object.fromEntries(a.voice).I,1)
  assert.equal(Object.fromEntries(a.voice).You,1)
  assert.equal(Object.fromEntries(a.voice).She,1)
})

test('frequency, phrases and sensory words are case insensitive and do not straddle boundaries',()=>{
  const a=inspectProse(['Cold red apples. Cold red apples.','Red apples','Cold','A loud whisper.'])
  assert.deepEqual(a.repeated,[['cold red apples',2]])
  assert.equal(Object.fromEntries(a.top).apples,3)
  assert.equal(Object.fromEntries(a.sensory).Sight,3)
  assert.equal(Object.fromEntries(a.sensory).Sound,2)
  assert.deepEqual(a.examples.get('Touch'),['cold'])
})

test('no text returns no artificial measurements',()=>{
  const report=inspectProse(['', '      '])
  assert.equal(report.total,0)
  assert.deepEqual(report.lengths,[])
  assert.deepEqual(report.top,[])
  assert.deepEqual(report.longest,[])
  assert.equal(report.readability,null)
  const summary=summarize(new Map(),today)
  assert.equal(summary.total,0)
  assert.equal(summary.best,null)
})

test('readability uses sentence length, syllables and letters after stripping Markdown',()=>{
  const a=compactAnalysis(['# The rab*bit* hid in the _garden_.'])
  assert.equal(a.total,6)
  // Six words, eight syllables and 23 letters.
  assert.ok(a.readability)
  assert.ok(Math.abs(a.readability.ease-87.945)<0.001)
  assert.ok(Math.abs(a.readability.grade-2.483)<0.001)
  assert.equal(a.readability.wordLength,23/6)
})

test('adverb rates skip common -ly exceptions and rank repeated forms',()=>{
  const a=inspectProse(['Only family arrived early. A likely tale. Quickly and quickly.'])
  assert.equal(a.flags.adverbs.count,2)
  assert.equal(a.flags.adverbs.rate,200)
  assert.deepEqual(a.flags.adverbs.top,[['quickly',2]])
})

test('names ending in -ly do not inflate adverb counts',()=>{
  const a=inspectProse(['Emily saw Molly. Molly quietly called Rosaly. Emily ran.'])
  assert.deepEqual(a.flags.adverbs.top,[['quietly',1]])
})

test('a quoted opener is weak evidence for a name, and tags stop at sentence boundaries',()=>{
  const a=inspectProse(['He said, “Never again.” He ran. She whispered to O’Connor.', "I saw O'Connor."])
  assert.deepEqual(a.cast,[['O’Connor',2]])
  assert.equal(a.tags.plain,1)
  assert.equal(a.tags.other,0)
})

test('style flags count filters, hedges and possible passives within sentences',()=>{
  const {filters,hedges,passive}=inspectProse([
    'I just saw it. I saw and heard very little. The door was painted. The bell was rung.',
    'It was. Painted by hand.'
  ]).flags
  assert.equal(filters.count,3)
  assert.deepEqual(filters.top[0],['saw',2])
  assert.equal(hedges.count,2)
  assert.equal(passive.count,2)
})

test('dialogue tags count only speech verbs outside quotes, once per tag',()=>{
  const {tags}=compactAnalysis(['“I said stay,” she said, “please.” “Why?” he asked. “Listen,” she whispered.'])
  assert.equal(tags.plain,2)
  assert.equal(tags.other,1)
})

test('time markers and verb tense give separate signals',()=>{
  const a=inspectProse(['Yesterday she was here. Now she is home. She walked. She waved. Tomorrow?'])
  assert.deepEqual(a.time,{past:1,present:1,future:1})
  assert.ok(a.tense.past>a.tense.present)
  const b=inspectProse(['We are here. She is home.'])
  assert.ok(b.tense.present>b.tense.past)
})

test('cast counts openers and possessives across chapters',()=>{
  const a=compactAnalysis([
    'Ma*ra* left.\n> I saw **Mara** and _Theo_ on Monday in June. Mira waved.',
    'Theo ran to Mara’s door. Mira waited.',
    ''
  ])
  assert.deepEqual(a.cast,[['Mara',3],['Theo',2],['Mira',2]])
  assert.deepEqual(a.sections.map(s=>s.cast),[[2,1,1],[1,1,1],[0,0,0]])
})

test('tone stays local to each chapter while feelings span the whole book',()=>{
  const a=compactAnalysis(['Joy, love and trust.', 'Fear, anger and sadness.', 'Surprise!'])
  assert.deepEqual(a.sections.map(s=>[s.positive,s.negative]),[[3,0],[0,3],[0,0]])
  assert.deepEqual(a.tone,{positive:3,negative:3})
  assert.deepEqual(a.feelings,{joy:1,sadness:1,anger:1,fear:1,surprise:1,love:2})
  assert.deepEqual(a.examples.get('love'),['love','trust'])
})

test('journal reports keep entry boundaries without returning a chapter table for every day',()=>{
  const a=compactAnalysis(['I saw Jane.', 'We loved Jane and Mara.'],false)
  assert.deepEqual(a.sections,[])
  assert.equal(a.longest[0]?.part,1)
  assert.equal(a.tone.positive,1)
  assert.equal(a.rhythm.count,2)
  assert.deepEqual(a.cast,[['Jane',2],['Mara',1]])
})

test('sentence openers include quoted words and ignore case',()=>{
  const a=inspectProse(['He ran. He slept.\nShe ran.', '“HE waits.”'])
  assert.deepEqual(a.openers[0],['he',3])
  assert.equal(a.lengths.length,4)
})

test('paragraph length bins include both ends and skip blank lines',()=>{
  const text=[1,10,11,25,26,50,51,100,101].map(n=>'word '.repeat(n)).join('\n\n')
  const a=compactAnalysis([text])
  assert.equal(a.paragraphs,9)
  assert.deepEqual(a.paragraphLengths,[2,2,2,2,1])
})

test('tf-idf rewards local repetition and discounts words shared by chapters with text',()=>{
  const a=compactAnalysis([
    'The the the the anchor anchor anchor reef reef mast mast mast mast.',
    'The anchor mast sail sail.',
    'The mast gull gull.',
    ''
  ])
  assert.deepEqual(a.sections.map(s=>s.distinctive[0]),['reef','sail','gull',undefined])
  for (const {distinctive} of a.sections) {
    assert.ok(!distinctive.includes('the'))
    assert.ok(!distinctive.includes('mast'))
  }
})

test('vocabulary samples never splice a short chapter into another one',()=>{
  const text = ['Stone '.repeat(60), 'Lake '.repeat(75), 'White blue '.repeat(50)+'green '.repeat(99)]
  const a=compactAnalysis(text)
  assert.equal(a.total,334)
  assert.equal(a.passages,1)
  assert.equal(a.variety,2)
  assert.equal(a.unique,5)
  assert.equal(a.rhythm.strokes.length,3)
  assert.equal(a.rhythm.median,75)
  assert.equal(a.rhythm.min,60)
  assert.equal(a.rhythm.max,199)
  assert.equal(a.rhythm.mean,334/3)
  assert.equal(compactAnalysis(['just a fragment']).variety,null)
})

test('ranked lists do not discard late strong matches or inflate the count of distinct recurring phrases',()=>{
  const a=inspectProse(['A. B. C. Here we sail. Here we sail. Here we sail. '+
    'Apple plum peaches cheese cherry lemon spices roses flower crater plain. '+
    'Red blue green. '.repeat(35)])
  assert.equal(a.recurring,2)
  assert.deepEqual(a.repeated,[['red blue green',35],['here we sail',3]])
  assert.deepEqual(a.top.slice(0,3),[['red',35],['blue',35],['green',35]])
  assert.equal(a.top.length,10)
})

test('a single 3,840-word chapter uses the prose worker and can be cancelled',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'Worker')
  t.after(()=>{
    if (original) Object.defineProperty(globalThis,'Worker',original)
    else Reflect.deleteProperty(globalThis,'Worker')
  })
  let posted=false, cancelled=false
  const parts=['She ran. '.repeat(1920)]
  class Worker {
    postMessage(job: object) {
      assert.deepEqual(job,{parts,byChapter:true})
      posted=true
    }
    terminate(){ cancelled=true }
  }
  Object.defineProperty(globalThis,'Worker',{value:Worker,configurable:true})
  const stop=analyzeParts(parts,()=>assert.fail('synchronous analysis'),()=>assert.fail('analysis failed'))
  assert.ok(posted)
  stop()
  assert.ok(cancelled)
})

test('cancelled full-book requests never write an outdated report',async()=>{
  let called=false
  const stop=analyzeParts(['word '.repeat(12500)],()=>{called=true},()=>{called=true})
  stop()
  await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(called,false)
})

// This 30-chapter synthetic novel includes 12,000 ten-word sentences with a
// deterministic mix of descriptions and quoted speech, without real user data.
function syntheticNovel() {
  let n=0x5EED
  const pick = (arr: string[]) => arr[(n=(Math.imul(n,1664525)+1013904223)>>>0) % arr.length]
  const names = ['Lara','Katy','He','She','Jed','Sarah','Nia','Mary','Toby','Jane','Peter','Theo','Kay']
  const verbs = ['found','lost','revealed','painted','noticed','loved','discovered','destroyed','kept','hid','drew']
  const colors = ['red','amber','golden','green','white','blue','silver','cold','soft','rusty','dusty','warm','tiny']
  const things = ['key','letter','stone','candle','shoe','book','journal','watch','cap','pencil','knife','flag','photo','bracelet','carving','picture','hat']
  const places = ['town','library','harbour','attic','garden','church','tower','workshop','study','palace','market','cave','lake','courtyard','shed','prison','tunnel','bridge','street']
  const book=Array.from({length:30},()=> Array.from({length:400},(_,i)=>{
    const line = [pick(names),pick(verbs),'a',pick(colors),pick(things),'hidden','under','the',pick(colors),pick(places)].join(' ')+'.'
    return (i%5===0?'“'+line+'”':line)+(i%3===0?'\n':' ')
  }).join(''))
  return book
}

test('120,000-word manuscript produces a bounded report and accurate chapter statistics', t=>{
  const book=syntheticNovel()
  const before=threadCpuUsage()
  const a=compactAnalysis(book)
  const {user,system}=threadCpuUsage(before)
  const elapsed=(user+system)/1000
  t.diagnostic('120,000 words, 30 chapters, '+Math.round(elapsed)+' ms of CPU time for local analysis')
  assert.ok(elapsed<1500,'Expected a full novel to take less than 1.5 seconds')
  assert.equal(a.total,120000)
  assert.equal(a.quoted,24000)
  assert.equal(a.passages,1200)
  assert.equal(a.rhythm.count,12000)
  assert.equal(a.rhythm.median,10)
  assert.equal(a.rhythm.strokes.length,96)
  assert.equal(a.rhythm.strokes[0]?.start,1)
  assert.equal(a.rhythm.strokes.at(-1)?.end,12000)
  assert.ok(a.rhythm.strokes.every((stroke,i,all)=>stroke.mean===10 && (!i||stroke.start-1===all[i-1]?.end)))
  assert.equal(a.sections.length,30)
  assert.ok(a.sections.every(row=>row.total===4000 && row.quoted===800 && row.sentences===400))
  assert.ok(!('lengths' in a))
  assert.equal(a.longest.length,3)
  assert.ok(JSON.stringify(a).length<50000)
})

test('curly single-quoted dialogue ignores apostrophes inside and outside the speaker’s words',()=>{
  const a=inspectProse(['‘Hello, it’s me,’ he said. ‘My sister’s awake. We’ll leave now.’ She didn’t reply.'])
  assert.equal(a.quoted,9)
  assert.equal(a.total,14)
  assert.equal(a.sections[0]?.quoted,9)
  assert.equal(inspectProse(['I’m here. Today’s my birthday. A writer’s desk.']).quoted,0)
  assert.equal(inspectProse(['‘I won’t finish this one.']).quoted,0)
  assert.equal(inspectProse(['‘Never closed', 'a thought’']).quoted,0)
  assert.equal(inspectProse(['‘Only this line.’ ‘Then another.’']).quoted,5)
  assert.equal(inspectProse(['“He said ‘Go now.’”']).quoted,4)
  assert.equal(inspectProse(['‘It’s a “new” one.’']).quoted,4)
})

test('straight quotes distinguish dialogue from elisions, possessives and measurements',()=>{
  for (const text of [
    "Back in the '90s my brothers' band played.",
    "I'm tired 'cause the kids' party ran late.",
    "Stay 'til my parents' car arrives. Tell 'em about rock 'n' roll.",
    `He stood 6'2" beside her 5'4" frame.`,
  ]) assert.equal(inspectProse([text]).quoted,0,text)
  assert.equal(inspectProse(["'I'm here,' she said. ('Ještě ne!')"]).quoted,4)
  assert.equal(inspectProse([`At 6'2" he said, "I'm tall."`]).quoted,2)
})

test('straight quotations can end in digits and contain measurements',()=>{
  assert.equal(inspectProse(['He said, "Meet me at 5" and walked away.']).quoted,4)
  assert.equal(inspectProse(["'Meet me at 5' and 'take bus 7', she said."]).quoted,7)
  assert.equal(inspectProse(['"5" or "10" or "15"?']).quoted,3)
  assert.equal(inspectProse([`"He stood 6'2" in his shoes," she said.`]).quoted,6)
  assert.equal(inspectProse([`"Bring a 3" bolt." She bought a 2" bolt.`]).quoted,4)
  assert.equal(inspectProse([`"He is 6'2" and she is 5'4" tall."`]).quoted,8)
  assert.equal(inspectProse([`"Bring a 2" by 4" plank."`]).quoted,6)
  assert.equal(inspectProse(['"Meet me at 5" was on a 3" card.']).quoted,4)
})

test('successive inch marks stay inside dialogue and preserve the following speech tag',()=>{
  const line=inspectProse(['"Bring a 3" bolt and a 4" nut," she said.'])
  assert.equal(line.quoted,8)
  assert.equal(line.tags.plain,1)
  assert.equal(inspectProse(['"A 1" bolt, 2" screw and 3" nail."']).quoted,8)
})

test('straight-quoted speech accepts pauses, ambiguous openers and quoted numbers',()=>{
  const parts=[
    "'…And yet,' she said.",
    "'Cause and effect,' he said.",
    "Born in '89, she admired her parents' courage.",
    "'— Wait!' she called.",
    "He said '89' and wrote '90' instead.",
    "Back in '89, I'd visit my sisters' school. 'Come in,' they said.",
    "In '89, she found a note reading “No more” in her parents' attic."
  ]
  const a=inspectProse(parts)
  assert.deepEqual(a.sections.map(s=>s.quoted),[2,3,0,1,2,2,2])
  assert.equal(a.tags.plain,4)
})

test('a two-digit number can open dialogue that ends in a plural',()=>{
  for(const text of ["She said, '15 minutes' and hung up.","'15 minutes', she said.","He asked '12 tickets' twice."]){
    const a=inspectProse([text])
    assert.equal(a.quoted,2,text)
    assert.equal(a.tags.plain,1,text)
  }
  assert.equal(inspectProse(["In '15 we played at the neighbours' house."]).quoted,0)
})

test('leading elisions do not open speech before a possessive apostrophe',()=>{
  assert.equal(inspectProse(["We sailed 'cross the bay to my parents' house."]).quoted,0)
  assert.equal(inspectProse(["He stood 'twixt the twins' desks. 'Go home,' he said."]).quoted,2)
  assert.equal(inspectProse(["They fought 'gainst my brothers' wishes."]).quoted,0)
  assert.equal(inspectProse(["'Cross the bay,' she said."]).quoted,3)
  for(const text of ["We sent 'em to my parents'.","We spent '89 at my grandparents'.",
      "We sent 'em to my parents'","We sent 'em to my parents', then left."]){
    assert.equal(inspectProse([text]).quoted,0,text)
  }
  assert.equal(inspectProse(["We sent 'em to my parents'. 'Visit your grandparents', she said."]).quoted,3)
  assert.equal(inspectProse(["He said, 'Meet my parents'."]).quoted,3)
  assert.equal(inspectProse(["'Cause I miss my parents,' she said."]).quoted,5)
  assert.equal(inspectProse(["She said, 'Cross your fingers'."]).quoted,3)
  assert.equal(inspectProse(["'Round up the horses'"]).quoted,4)
})

test('Craft includes the one-word chapter with the highest dialogue share',()=>{
  const texts=['“Hello.”','No. '.repeat(200),'“'+'Wait. '.repeat(32).trim()+'” '+'No. '.repeat(168)]
  const project=book('p',1,texts)
  const result=takeaway(compactAnalysis(texts),{unit:'Chapter',project})
  assert.match(result,/Chapter 1.*highest share of dialogue.*only word.*100%.*8%.*manuscript/)
  assert.doesNotMatch(result,/Chapter 3/)
})

test('Craft links the leading chapter by title and skips empty chapters',()=>{
  const texts=['','No. '.repeat(200),'“'+'Wait. '.repeat(32).trim()+'” '+'No. '.repeat(168)]
  const project=book('p',1,texts)
  const chapter=project.chapters[2]
  assert.ok(chapter)
  chapter.title='The <river>'
  const result=takeaway(compactAnalysis(texts),{unit:'Chapter',project})
  assert.match(result,/Chapter 3.*“.*The &lt;river&gt;.*”.*16%.*8%.*manuscript/)
  assert.doesNotMatch(takeaway(compactAnalysis(['','','“Wait.”']),{unit:'Chapter',project}),/highest|most dialogue/)
})

test('Craft calls equal leading dialogue shares a tie and gives the sample size',()=>{
  const texts=['“Hello there.”','“One more time.”','No.']
  const project=book('p',1,texts)
  const result=takeaway(compactAnalysis(texts),{unit:'Chapter',project})
  assert.match(result,/Chapter 1.*ties for the highest share.*2 words.*100%.*83%/)
})

test('a day revised down to zero keeps the goal but does not supply a start time',()=>{
  const e=entry(today,{startedAt:1,peakWords:750})
  assert.equal(summarize(records(e),today).starts.reduce((n,c)=>n+c,0),0)
})

test('Stats counts journal days with visible words after the worker parses Markdown',()=>{
  const entries=records(entry('2026-12-18',{text:'[^1]: A note alone'}),
    entry('2026-12-19',{text:'## Rain'}),entry(today,{text:'<!-- Still here -->'}))
  const journal=writingSources(entries,new Map(),today)[0]
  assert.ok(journal)
  const analysis=compactAnalysis(journal.parts,false)
  assert.equal(analysis.journalDays,2)
  assert.equal(analysis.total,3)
})

test('long pauses between sessions shrink to a labeled strip',()=>{
  const at=(minutes:number)=>Date.UTC(2026,11,20,9)+minutes*60000
  const one=[[at(0),0],[at(10),200],[at(29),300]] as [number,number][]
  assert.deepEqual(shortenPauses(one),{points:[[0,0],[600000,200],[1740000,300]],gaps:[]})
  const {points,gaps}=shortenPauses([...one,[at(329),300],[at(340),500]])
  assert.equal(gaps.length,1)
  assert.equal(gaps[0]?.label,'5 hr 0 min break')
  assert.deepEqual([gaps[0]?.start,gaps[0]?.end],[at(29),at(329)])
  const width=(points[3]?.[0] ?? 0)-(points[2]?.[0] ?? 0)
  assert.equal(width,40*60000*.05)
  assert.deepEqual(points.map(([,words])=>words),[0,200,300,300,500])
  // Many short sessions still leave most of the chart to the writing.
  const many=shortenPauses(Array.from({length:20},(_,i)=>[at(i*60+i%2),i]))
  assert.ok(many.points.every(([x],i,all)=>Number.isFinite(x) && x>=(all[i-1]?.[0] ?? 0)))
})
