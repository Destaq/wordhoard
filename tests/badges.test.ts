import test from 'node:test'
import assert from 'node:assert/strict'
import { blankEntry, pad, recordEdit, shift } from '../src/journal.ts'
import type { Badge, Entry, Project } from '../src/types.ts'

// ui.ts registers a click listener on the shared dialog when imported.
Object.defineProperty(globalThis,'document',{value:{querySelector:()=>new EventTarget()},configurable:true})
const {awards,badgeStats,collectionStats}=await import('../src/badges.ts')
const {summary}=await import('../src/share.ts')
const {art}=await import('../src/ui.ts')
Reflect.deleteProperty(globalThis,'document')

const entry=(date:string,fields:Partial<Entry>):Entry=>({...blankEntry(date),...fields})
const entries=(rows:Entry[])=>new Map(rows.map(e=>[e.date,e]))
const manuscript=(title:string,kind:Project['kind'],...texts:string[]):Project=>({
  id:title,title,kind,revision:1,updatedAt:0,archived:false,
  chapters:texts.map((text,i)=>({id:String(i),title:'',text}))
})
const projects=(books:Project[])=>new Map(books.map(p=>[p.id,p]))
function collection(rows:Entry[],books:Project[]=[],today='2026-12-31'){
  return awards(entries(rows),projects(books),today)
}
function badge(badges:Badge[],id:number){
  const found=badges.find(b=>b.id===id)
  assert.ok(found,'Expected badge '+id)
  return found
}
function at<T>(items:T[],index:number){
  const item=items.at(index)
  assert.ok(item!==undefined)
  return item
}

test('each new sheet restarts the four-by-four badge grid',()=>{
  for(const [start,sheet] of [[16,'second'],[32,'third'],[48,'fourth']] as const){
    assert.ok(art(start).includes('class="art '+sheet+'"'))
    assert.match(art(start),/background-position:0% 0%/)
    assert.match(art(start+15),/background-position:100% 100%/)
  }
})

test('a 750-day streak keeps the first crossing dates after a break',()=>{
  const start='2024-01-01'
  const rows=Array.from({length:750},(_,i)=>entry(shift(start,i),{text:'one',goal:1}))
  rows[80]=entry(at(rows,80).date,{peakWords:750})
  rows.push(entry('2026-02-01',{projectWords:750}))
  const badges=collection(rows.reverse())
  for(const [id,n] of [[32,180],[19,365],[33,500],[34,750]] as const) {
    assert.equal(badge(badges,id).earnedOn,shift(start,n-1))
  }
  assert.equal(badge(badges,35).value,750)
  assert.equal(badge(badges,35).limit,1000)
  assert.equal(badge(badges,35).earned,false)
})

test('days at the desk count partial and manuscript days, skipping blank and future entries',()=>{
  const rows=Array.from({length:1000},(_,i)=>entry(shift('2021-01-01',2*i),{projectWords:1}))
  at(rows,1).text='a journal line too'
  rows.push(entry('2021-01-02',{startedAt:1}),blankEntry('2021-01-04'),entry('2027-01-01',{text:'future'}))
  const badges=collection(rows)
  for(const [id,n] of [[36,100],[37,250],[38,365],[39,500],[40,750],[41,1000]] as const) {
    assert.equal(badge(badges,id).earnedOn,at(rows,n-1).date)
  }
  assert.equal(badge(badges,41).value,1000)
  assert.equal(badge(badges,2).earned,false)
})

test('Still as a fox counts pauses up to the first goal crossing, even after more edits',()=>{
  const rows=Array.from({length:10},(_,i)=>{
    const day=blankEntry(shift('2026-01-01',i))
    recordEdit(day,'one',1000)
    recordEdit(day,'word '.repeat(750),3000,1000)
    recordEdit(day,'word '.repeat(751),7203000,3000)
    return day
  })
  assert.equal(at(rows,0).breaks,1)
  assert.equal(badge(collection(rows),5).earnedOn,'2026-01-10')
  const paused=entry('2026-01-11',{goal:3})
  recordEdit(paused,'one',1000)
  recordEdit(paused,'one two',3000,1000)
  recordEdit(paused,'one two three',183000,3000)
  assert.equal(badge(collection([paused]),5).value,0)
  const old=entry('2026-01-12',{startedAt:1,activeMs:5000,peakWords:750})
  assert.equal(badge(collection([old]),5).value,1)
  const pasted=blankEntry('2026-01-13')
  recordEdit(pasted,'word '.repeat(750),1000)
  assert.equal(badge(collection([pasted]),5).value,0)
  recordEdit(pasted,'word '.repeat(751),2000,1000)
  assert.equal(badge(collection([pasted]),5).value,0)
})

test('renaming an entry after a ten-minute pause still disqualifies Still as a fox',()=>{
  const day=entry('2026-01-12',{goal:3})
  recordEdit(day,'one',1000)
  recordEdit(day,'one two',3000,1000)
  day.title='A new title'
  day.updatedAt=603000
  recordEdit(day,'one two three',604000)
  assert.equal(day.breaksAtGoal,1)
  assert.equal(badge(collection([day]),5).value,0)
})

test('early and late starts use local hours on writing days only',()=>{
  const starts=[0,3,4,7,8,21,22,23,5]
  const rows=starts.map((hour,i)=>entry(shift('2026-01-01',i),{
    projectWords:i<8?1:0,startedAt:new Date(2026,0,i+1,hour,59).getTime()
  }))
  rows.push(entry('2026-01-10',{startedAt:new Date(2026,0,10,23).getTime(),peakWords:750}))
  const badges=collection(rows)
  assert.equal(badge(badges,8).value,2)
  assert.equal(badge(badges,9).value,4)
  assert.equal(badge(badges,9).earnedOn,'2026-01-07')
})

test('the hoards reset in January and a month ends on its last calendar day',()=>{
  const rows=[
    entry('2025-12-31',{projectWords:49999}),
    ...[1,2,3,4,5].map(m=>entry(`2026-${pad(m)}-01`,{projectWords:49999}))
  ]
  const before=collection(rows)
  assert.equal(badge(before,58).earned,false)
  assert.equal(badge(before,59).earned,false)
  rows.push(entry('2026-05-30',{text:'one'}),entry('2026-05-31',{projectWords:4}))
  const badges=collection(rows)
  assert.equal(badge(badges,58).earnedOn,'2026-05-30')
  assert.equal(badge(badges,59).earnedOn,'2026-05-31')
})

test('lifetime totals cross calendar boundaries and exclude imported manuscript size',()=>{
  const rows=[25000,225000,250000,1500000].map((projectWords,i)=>
    entry(2023+i+'-01-01',{projectWords}))
  const badges=collection(rows,[manuscript('Import','book','word '.repeat(1000))])
  for(const [i,id] of [42,43,44,45].entries())assert.equal(badge(badges,id).earnedOn,at(rows,i).date)
  assert.equal(badge(badges,45).value,2000000)
})

test('badge totals and the profile use daily growth after bulk additions and manuscript cuts',()=>{
  const rows=[
    entry('2026-01-01',{text:'paste '.repeat(1500),journalBulk:1500}),
    entry('2026-01-02',{text:'word '.repeat(752),projectDeficit:3}),
  ]
  const data=badgeStats(rows,[],'2026-01-02')
  assert.deepEqual(data.totals,{days:1,words:749,goals:0,current:0,best:0})
  assert.deepEqual([...data.daily],[['2026-01-02',749]])
  assert.equal(badge(data.badges,25).earned,false)
})

test('New Year’s Day and all twelve months require writing within the calendar year',()=>{
  const rows=[entry('2025-01-02',{text:'past'}),blankEntry('2026-01-01')]
  for(let m=2;m<=12;m++)rows.push(entry(`2026-${pad(m)}-17`,{text:'a word'}))
  const before=collection(rows)
  assert.equal(badge(before,52).earned,false)
  assert.equal(badge(before,53).earned,false)
  rows.push(entry('2026-01-01',{projectWords:1}))
  const badges=collection(rows)
  assert.equal(badge(badges,53).earnedOn,'2026-01-01')
  assert.equal(badge(badges,52).earnedOn,'2026-12-17')
})

test('three complete months can be separated and must include leap day',()=>{
  const rows=[]
  for(const [month,days] of [['01',31],['02',28],['04',30]] as const){
    for(let d=1;d<=days;d++)rows.push(entry(`2024-${month}-${pad(d)}`,{projectWords:750}))
  }
  assert.equal(badge(collection(rows),56).earned,false)
  rows.push(entry('2024-02-29',{text:'done',goal:1}))
  const badges=collection(rows)
  assert.equal(badge(badges,15).earnedOn,'2024-01-31')
  assert.equal(badge(badges,56).earnedOn,'2024-04-30')
})

test('daily words combine both sources and active time accumulates across days',()=>{
  const rows=Array.from({length:100},(_,i)=>entry(shift('2026-01-01',i),{projectWords:2499,activeMs:3600000}))
  at(rows,0).activeMs=30*60000
  at(rows,1).activeMs=90*60000
  assert.equal(badge(collection(rows.slice(0,1)),51).earned,false)
  const before=collection(rows.slice(0,-1))
  assert.equal(badge(before,50).earned,false)
  assert.equal(badge(before,57).earned,false)
  at(rows,-1).text='another'
  const badges=collection(rows)
  assert.equal(badge(badges,50).earnedOn,at(rows,-1).date)
  assert.equal(badge(badges,51).earnedOn,at(rows,1).date)
  assert.equal(badge(badges,57).earnedOn,at(rows,-1).date)
})

// Marks each chapter as written in Wordhoard, as recordManuscriptEdit would.
const wrote=(p:Project,...counts:number[])=>{
  p.chapters.forEach((c,i)=>{c.written=counts[i]??0})
  p.written=counts.reduce((a,b)=>a+b,0)
  return p
}

test('manuscript milestones count only words written in Wordhoard, never imported text',()=>{
  const text=(n:number)=>'one '.repeat(n)
  const imported=manuscript('Imported','book',...Array<string>(25).fill(text(5000)))
  const story=manuscript('Pasted','story',text(3000))
  assert.ok(collection([],[imported,story]).filter(b=>b.group==='Manuscripts').every(b=>!b.earned))
  const book=wrote(manuscript('Book','book',...Array<string>(20).fill(text(100))),...Array<number>(19).fill(100),80000-1900)
  const other=wrote(manuscript('Other','book',text(10)),20000)
  const stories=Array.from({length:5},(_,i)=>wrote(manuscript('Story '+i,'story',text(10)),1000))
  const before=collection([],[book,other,...stories.slice(1)])
  assert.equal(badge(before,46).earned,true)
  assert.ok(!badge(before,46).earnedOn)
  assert.equal(badge(before,47).earned,false)
  assert.equal(badge(before,49).earned,false)
  assert.equal(badge(before,48).earned,true)
  at(book.chapters,0).written=99
  const last=at(book.chapters,-1)
  assert.ok(last.written && book.written)
  last.written+=20001
  book.written+=20000
  book.revision++
  const after=collection([],[book,other,...stories])
  assert.equal(badge(after,47).earned,true)
  assert.equal(badge(after,48).earned,false)
  assert.equal(badge(after,49).earned,true)
})

test('Wordsmith counts distinct words in daily pages only and refreshes on each revision or timestamp',async()=>{
  const text=Array.from({length:9997},(_,i)=>'word'+i).join(' ')
  const day=entry('2026-04-02',{text:text+' **Řeka** [night-owl](https://example.org/path)'})
  const book=wrote(manuscript('Title','book',"ŘEKA _Night-owl_ can't"),3)
  const days=entries([day,entry('2027-01-01',{text:'future'})])
  const books=projects([book])
  const wordsmith=async()=>badge((await collectionStats(days,books,day.date)).badges,54)
  const before=await wordsmith()
  assert.equal(before.value,9999)
  assert.equal(before.earned,false)
  assert.strictEqual(await wordsmith(),before)
  day.text+=" can't"
  day.updatedAt++
  assert.equal((await wordsmith()).earned,true)
  day.text=day.text.replace('word0 ','')
  day.updatedAt++
  assert.equal((await wordsmith()).value,9999)
  day.text='Řeka'
  day.revision++
  assert.equal((await wordsmith()).value,1)
})

test('Markdown formatting, link destinations and list markers do not add vocabulary',()=>{
  const text='Star st**ar** [star](https://example.org)\n\n1. moon\n2. _Moon_'
  const badges=collection([entry('2026-01-01',{text})])
  assert.equal(badge(badges,54).value,2)
  assert.equal(badge(badges,0).earned,true)
})

test('Wordsmith joins inline Markdown in table cells and separates neighboring cells',()=>{
  const text='| St**ar** | Moon |\n| --- | --- |\n| star | _moon_ |'
  const badges=collection([entry('2026-01-01',{text})])
  assert.equal(badge(badges,54).value,2)
})

test('Wordsmith counts Rain once across a footnote reference and its definition',()=>{
  const text='Rain[^1].\n\n[^1]: Rain.'
  const badges=collection([entry('2026-01-01',{text})])
  assert.equal(badge(badges,54).value,1)
})

test('the profile summary uses selected totals and keeps prose and entry titles private',()=>{
  const rows=entries([entry('2026-03-01',{title:'Hidden heading',text:'Private journal',projectWords:998})])
  const book=manuscript('Optional title','book','Private manuscript')
  at(book.chapters,0).title='Hidden chapter'
  const data=badgeStats(rows,projects([book]),'2026-03-02')
  assert.deepEqual(data.totals,{words:1000,days:1,current:1,best:1,goals:1})
  assert.deepEqual([...data.daily],[['2026-03-01',1000]])
  assert.deepEqual(data.manuscripts,[{title:'Optional title',words:2}])
  const options={name:'Ada',totals:true,heatmap:true,year:2026,badges:true}
  const plain=summary(data,options)
  assert.match(plain,/Ada/)
  assert.match(plain,/1,000/)
  assert.doesNotMatch(plain,/Private|Hidden|Optional/)
  const titles=summary(data,{...options,totals:false,heatmap:false,badges:false,manuscripts:true})
  assert.match(titles,/Optional title/)
  assert.doesNotMatch(titles,/Private|Hidden|1,000|streak|badge/i)
})
