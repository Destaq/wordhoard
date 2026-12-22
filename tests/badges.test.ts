import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {uniform} from '../src/origins.ts'
import { blankEntry, importProject, pad, recordEdit, recordManuscriptEdit, restoreChapters, restoreEntry, shift } from '../src/journal.ts'
import {exportBackup,exportText,parseImport} from '../src/transfer.ts'
import type { Badge, DayDraft, Entry, Project } from '../src/types.ts'

// ui.ts registers a click listener on the shared dialog when imported.
Object.defineProperty(globalThis,'document',{value:{querySelector:()=>new EventTarget()},configurable:true})
const {awards,badgeStats,collectionStats}=await import('../src/badges.ts')
const {summary}=await import('../src/share.ts')
const {art}=await import('../src/ui.ts')
Reflect.deleteProperty(globalThis,'document')

const entry=(date:string,fields:Partial<Entry>):Entry=>({...blankEntry(date),...fields})
const typed=(date:string,text:string)=>entry(date,{text,origins:uniform(text,'typed',date)})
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
  for(const [start,sheet] of [[16,'second'],[32,'third'],[48,'fourth'],[64,'fifth']] as const){
    assert.ok(art(start).includes('class="art '+sheet+'"'))
    assert.match(art(start),/background-position:0% 0%/)
    assert.match(art(start+15),/background-position:100% 100%/)
  }
})

test('the artwork credits and product guide identify the bundled WebP sheets',async()=>{
  for(const name of ['CREDITS.md','PRODUCT.md']){
    const text=await readFile(new URL('../'+name,import.meta.url),'utf8')
    assert.ok(text.includes('public/collection*.webp'),name)
  }
})

test('a 750-day streak keeps the first crossing dates after a break',()=>{
  const start='2024-01-01'
  const rows=Array.from({length:750},(_,i)=>entry(shift(start,i),{text:'one',goal:1}))
  rows[80]=entry(at(rows,80).date,{peakWords:750})
  rows.push(entry('2026-02-01',{projectWords:750}))
  const badges=collection(rows.reverse())
  for(const [id,n] of [[32,180],[19,365],[33,500],[34,730]] as const) {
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
  for(const [id,n] of [[36,100],[37,250],[38,365],[39,500],[40,730],[41,1000]] as const) {
    assert.equal(badge(badges,id).earnedOn,at(rows,n-1).date)
  }
  assert.equal(badge(badges,41).value,1000)
  assert.equal(badge(badges,2).earned,false)
})

test('the 68 unique plates include the new Word hoard in order and 730-day milestones',()=>{
  const badges=collection([])
  assert.deepEqual(badges.map(b=>b.id).sort((a,b)=>a-b),Array.from({length:68},(_,i)=>i))
  assert.deepEqual(badges.filter(b=>b.group==='Word hoard').map(b=>b.id),[65,64,54,66,55,58,67,59])
  assert.match(badge(badges,34).desc,/730 days in a row/)
  assert.match(badge(badges,40).desc,/730 different days/)
})

test('Still as a fox takes just one sitting and ignores goal speed and renames',()=>{
  const day=blankEntry('2026-01-01')
  recordEdit(day,'word '.repeat(750),1000)
  day.title='Rename'
  day.updatedAt=601000
  recordEdit(day,'word '.repeat(1000),602000)
  assert.equal(badge(collection([day]),5).value,750)
  recordEdit(day,'word '.repeat(1750),902000)
  const badges=collection([day])
  assert.equal(badge(badges,5).earnedOn,day.date)
  assert.equal(badge(badges,20).value,0)
})

test('Leapfrog and Nightjar require credit on leap day and date an overnight session to its second day',()=>{
  const midnight=new Date(2024,1,29).getTime()
  const first=blankEntry('2024-02-28'), next=blankEntry('2024-02-29')
  recordEdit(first,'Dusk',midnight-300000)
  recordEdit(next,'paste '.repeat(1000),midnight,0,'insertFromPaste')
  for(const id of [62,63])assert.equal(badge(collection([first,next]),id).earned,false)
  recordEdit(next,next.text+'Dawn',midnight+300000)
  for(const id of [62,63])assert.equal(badge(collection([next,first]),id).earnedOn,next.date)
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

test('Wyrm needs 100,000 credited words in a single calendar month',()=>{
  const rows=[entry('2025-12-31',{projectWords:1}),entry('2026-01-01',{projectWords:99999})]
  assert.equal(badge(collection(rows),67).earned,false)
  rows.push(entry('2026-01-31',{text:'one'}))
  assert.equal(badge(collection(rows),67).earnedOn,'2026-01-31')
})

test('the plant ladder crosses years and uses the first credited day at each threshold',()=>{
  const ladder=[
    [25,'Mushroom',1000],[26,'Forget-me-not',5000],[27,'Poppy',10000],[42,'Bluebell',25000],
    [21,'Foxglove',50000],[43,'Sunflower',100000],[44,'Lotus',250000],[23,'Rowan',500000],
    [31,'Baobab',1000000],[45,'Giant sequoia',2000000]
  ] as const
  let total=0
  const rows=ladder.map(([,,limit],i)=>{
    const projectWords=limit-total
    total=limit
    return entry(2017+i+'-01-01',{projectWords})
  })
  const plants=collection(rows).filter(b=>b.group==='Lifetime words')
  assert.deepEqual(plants.map(b=>[b.id,b.name,b.limit]),ladder)
  assert.deepEqual(plants.map(b=>b.earnedOn),rows.map(row=>row.date))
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

test('profile totals, streaks and heatmap use Stats credit for restores saved by the badges branch',()=>{
  const day=blankEntry('2026-01-01')
  recordEdit(day,'today '.repeat(740),1)
  // This version counted short restores toward goals. Keep that credit
  // when opening existing journals, even though new restores add none.
  delete day.origins
  Object.assign(day,{text:day.text+'restored '.repeat(10),entered:750,nonWriting:10,
    peakWords:750,completedAt:2,badgePeak:740,badgeTimeline:[[1,740]],timeline:[[1,740],[2,750]]})
  const past=parseImport('2025-12-31.txt','past '.repeat(800),day.date).entries
  const data=badgeStats([day,...past],[],day.date)
  assert.deepEqual(data.totals,{words:750,days:1,current:1,best:1,goals:1})
  assert.deepEqual([...data.daily],[[day.date,750]])
  assert.equal(badge(data.badges,25).value,750)
  assert.equal(badge(data.badges,1).value,1)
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

test('revising without growth earns active minutes and hours',()=>{
  const day=blankEntry('2026-01-01'), book=manuscript('Book','book','rain')
  for(let n=0;n<=61;n++)recordManuscriptEdit(day,book,at(book.chapters,0),n%2?'rain':'hail',
    (n+1)*60000,'insertText',null,n*60000)
  const badges=collection([day],[book])
  assert.equal(badge(badges,25).value,1)
  assert.equal(badge(badges,51).value,61)
  assert.equal(badge(badges,57).value,1)
})

test('imported minutes stay in Stats and only later editing time counts toward badges',()=>{
  const date='2026-01-01'
  for(const words of [1,100]){
    const text=exportText([entry(date,{text:'import '.repeat(words),activeMs:3600000})])
    const day=at(parseImport('journal.txt',text,date).entries,0)
    recordEdit(day,day.text+'a',1000)
    recordEdit(day,day.text+'b',61000,1000)
    const days=parseImport('backup.json',exportBackup([day]),date).entries
    assert.equal(at(days,0).activeMs,61*60000)
    assert.equal(badge(collection(days),51).value,1)
    assert.equal(badge(collection(days),57).value,0)
  }
})

test('monthly imports saved by main cannot earn time badges on open or when editing resumes',()=>{
  for(const inBook of [false,true]){
    const day=entry('2026-01-01',{revision:1,text:'Imported',entered:0,activeMs:3600000})
    const book=manuscript('Story','story','')
    assert.deepEqual(collection([day]).filter(b=>b.earned),[])
    if(inBook){
      const chapter=at(book.chapters,0)
      recordManuscriptEdit(day,book,chapter,'Rain',1000)
      recordManuscriptEdit(day,book,chapter,'Rain falls',61000,'insertText',null,1000)
    }else{
      recordEdit(day,'Imported rain',1000)
      recordEdit(day,'Imported rain falls',61000,1000)
    }
    assert.equal(day.activeMs,61*60000)
    assert.equal(badge(collection([day],[book]),51).value,1)
  }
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

const unique=(n:number,start=0)=>Array.from({length:n},(_,i)=>'word'+(i+start)).join(' ')

test('Wordsmith shares vocabulary with manuscripts and refreshes on page and chapter saves',async()=>{
  const day=typed('2026-04-02',unique(4996)+' **Řeka** [night-owl](https://example.org/path)')
  const book=manuscript('Title','book','','[ref]: https://example.com')
  const chapter=at(book.chapters,0)
  recordManuscriptEdit(day,book,chapter,"ŘEKA _Night-owl_ [can't][ref]",1)
  const days=entries([day,entry('2027-01-01',{text:'future'})])
  const books=projects([book])
  const wordsmith=async()=>badge((await collectionStats(days,books,day.date)).badges,54)
  const before=await wordsmith()
  assert.equal(before.value,4999)
  assert.equal(before.earned,false)
  assert.strictEqual(await wordsmith(),before)
  recordManuscriptEdit(day,book,chapter,chapter.text+' CAN’T moon',2)
  book.revision++
  assert.equal((await wordsmith()).earnedOn,day.date)
  recordEdit(day,day.text.replace('word0 ',''),3,0,'deleteByCut')
  day.updatedAt++
  assert.equal((await wordsmith()).value,4999)
  recordEdit(day,'Řeka',4,0,'insertText','Řeka',{start:0,end:day.text.length})
  day.revision++
  assert.equal((await wordsmith()).value,4)
})

test('vocabulary milestones use the first day across dated chapters, including words later edited out',()=>{
  const days=[entry('2026-01-30',{projectWords:5000}),typed('2026-01-31',unique(5001,4999)),
    entry('2026-02-01',{projectWords:10000})]
  const draft=(date:string,text:string):DayDraft=>({date,text,origins:uniform(text,'typed',date),projectId:'book',chapterId:'scene',
    projectTitle:'Book',title:'Scene',updatedAt:0,chapterWords:10000,projectWords:10000})
  const drafts=[draft('2026-02-01',unique(10000,10000)),draft('2026-01-30',unique(5000))]
  const {badges}=badgeStats(days,[],'2026-02-01',drafts)
  for(const [i,id] of [54,66,55].entries())assert.equal(badge(badges,id).earnedOn,at(days,i).date)
  assert.equal(badge(badges,55).desc,'Use 20,000 different words.')
})

test('Bowerbird resets each month and excludes legacy vocabulary',()=>{
  const rows=[entry('2025-12-31',{text:unique(1000),entered:99}),
    typed('2026-01-01',unique(999)),typed('2026-01-02','word98')]
  assert.equal(badge(collection(rows),64).value,999)
  rows.push(typed('2026-01-31','fresh'))
  const badges=collection(rows)
  assert.equal(badge(badges,64).earnedOn,'2026-01-31')
  assert.equal(badge(badges,54).value,1000)
})

test('Jackdaw requires 30 consecutive days with a new credited word',()=>{
  const days=Array.from({length:32},(_,i)=>typed(shift('2026-01-20',i),'bird'+i))
  const day=at(days,1)
  day.origins=uniform(day.text,'dictated',day.date)
  assert.equal(badge(collection(days),65).earnedOn,at(days,31).date)
  at(days,31).text='BIRD2'
  at(days,31).origins=uniform('BIRD2','typed',at(days,31).date)
  assert.equal(badge(collection(days),65).value,29)
  days.splice(15,1)
  assert.equal(badge(collection(days),65).value,15)
})

test('an imported 100,000-word novel earns no badges and only hand-entered words count',()=>{
  const day=blankEntry('2026-01-01')
  const book=manuscript('Import','book',unique(100000))
  importProject(day,book)
  const badges=collection([day],[book])
  assert.deepEqual(badges.filter(b=>b.earned),[])
  for(const id of [54,55,64,65,66,67])assert.equal(badge(badges,id).value,0)
  const next=blankEntry('2026-01-02')
  recordEdit(next,'word1 WORD99999 new',1)
  assert.equal(badge(collection([day,next],[book]),54).value,3)
})

test('short imports and restores never earn badges, even with a small goal',()=>{
  const date='2024-02-29'
  const imported=parseImport('page.txt','short text',date,1).entries
  const past=parseImport(date+'.md',unique(2000),'2025-01-01').entries
  for(const rows of [imported,past])assert.deepEqual(collection(rows).filter(b=>b.earned),[])
  const day=entry(date,{goal:1}), book=manuscript('Story','story','first scene')
  importProject(day,book)
  restoreEntry(day,'a page')
  restoreChapters(day,book,[{...at(book.chapters,0),text:'first scene restored'}])
  assert.deepEqual(collection([day],[book]).filter(b=>b.earned),[])
  recordEdit(day,day.text+' new',Date.now())
  const badges=collection([day],[book])
  assert.equal(badge(badges,62).earned,true)
  assert.equal(badge(badges,12).earned,false)
  assert.equal(badge(badges,54).value,1)
  const next=blankEntry(shift(date,1)), chapter=at(book.chapters,0)
  recordManuscriptEdit(next,book,chapter,chapter.text+' more',Date.now())
  assert.equal(badge(collection([day,next],[book]),13).value,1)
})

test('opening an imported page on its future date starts badge credit with the first new edit',()=>{
  const day=at(parseImport('2026-03-01.md',unique(1000),'2026-02-28').entries,0)
  recordEdit(day,day.text+' morning',new Date(2026,2,1,9).getTime())
  const badges=collection([day])
  assert.equal(badge(badges,25).value,1)
  assert.equal(badge(badges,54).value,1)
  assert.equal(badge(badges,5).value,1)
})

test('restoring a removed chapter on another day keeps its original import excluded',()=>{
  const first=blankEntry('2026-02-01'), day=blankEntry('2026-02-02'), next=blankEntry('2026-02-03')
  const book=manuscript('Book','book','import '.repeat(99),'')
  importProject(first,book)
  const chapter=at(book.chapters,0)
  recordManuscriptEdit(first,book,chapter,chapter.text+'one',1)
  const snapshot=structuredClone(book.chapters)
  restoreChapters(day,book,[at(book.chapters,1)])
  restoreChapters(next,book,snapshot)
  const badges=collection([first,day,next],[book])
  assert.equal(badge(badges,7).value,0)
  assert.equal(badge(badges,28).value,1)
})

test('Markdown formatting, link destinations and list markers do not add vocabulary',()=>{
  const text='Star st**ar** [star](https://example.org)\n\n1. moon\n2. _Moon_'
  const badges=collection([typed('2026-01-01',text)])
  assert.equal(badge(badges,54).value,2)
  assert.equal(badge(badges,0).earned,true)
})

test('Wordsmith joins inline Markdown in table cells and separates neighboring cells',()=>{
  const text='| St**ar** | Moon |\n| --- | --- |\n| star | _moon_ |'
  const badges=collection([typed('2026-01-01',text)])
  assert.equal(badge(badges,54).value,2)
})

test('Wordsmith counts Rain once across a footnote reference and its definition',()=>{
  const text='Rain[^1].\n\n[^1]: Rain.'
  const badges=collection([typed('2026-01-01',text)])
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

test('a midnight restore cannot borrow credit from the morning or the previous sitting',()=>{
  const midnight=new Date(2026,0,1).getTime()
  const dusk=blankEntry('2025-12-31'), morning=blankEntry('2026-01-01')
  recordEdit(dusk,'Dusk',midnight-60000)
  restoreEntry(morning,'restored',midnight+60000)
  recordEdit(morning,'restored actual',midnight+8*3600000)
  assert.equal(badge(collection([dusk,morning]),63).earned,false)

  const day=blankEntry('2026-01-02')
  recordEdit(day,'a '.repeat(990),1000)
  const text=day.text+'restored '.repeat(10)
  restoreEntry(day,text,2000,[[0,day.text.length,'typed',day.date],[day.text.length,text.length,'legacy']])
  recordEdit(day,day.text+'more '.repeat(10),3600000)
  assert.equal(badge(collection([day]),5).value,990)
})

test('resolving markup after a short restore corrects the badge peak too',()=>{
  const day=entry('2026-02-01',{goal:2})
  restoreEntry(day,'Restored ',1)
  for(const c of 'Alice &amp;')recordEdit(day,day.text+c,2)
  const badges=collection([day])
  assert.equal(badge(badges,1).earned,false)
  assert.equal(badge(badges,25).value,1)
})

test('an uncredited page cannot supply new words or hide writing in a chapter on the same date',()=>{
  for(const text of [unique(99),'other '.repeat(100)]){
    const day=blankEntry('2026-03-01'), book=manuscript('Book','book','')
    restoreEntry(day,text)
    recordManuscriptEdit(day,book,at(book.chapters,0),'other '.repeat(100),Date.now())
    assert.equal(badge(collection([day],[book]),64).value,1)
  }
})

test('vocabulary on a shared day is independent of book order',()=>{
  const day=blankEntry('2026-03-01'), a=manuscript('A','book',unique(100)), b=manuscript('B','book','')
  importProject(day,a)
  recordManuscriptEdit(day,a,at(a.chapters,0),unique(100)+' extra',1)
  recordManuscriptEdit(day,b,at(b.chapters,0),unique(100),2)
  for(const books of [[a,b],[b,a]])assert.equal(badge(collection([day],books),54).value,101)
})

test('older drafts retain the cross-chapter references defined on that date',()=>{
  const first=entry('2026-01-01',{projectWords:5}), second=blankEntry('2026-01-02')
  const draft=(date:string,chapterId:string,text:string):DayDraft=>({
    date,chapterId,text,origins:uniform(text,'typed',date),chapterWords:chapterId==='a'?5:0,projectId:'a',projectTitle:'Book',title:'',updatedAt:0
  })
  const drafts=[draft(first.date,'a','[Rain][label] rain rain rain rain'),
    draft(first.date,'b','[label]: https://example.org'),draft(second.date,'b','')]
  assert.equal(badge(badgeStats([first,second],[],second.date,drafts).badges,54).value,1)
  const book=manuscript('a','book','[Rain][label] rain rain rain rain','')
  const a=at(book.chapters,0), b=at(book.chapters,1)
  Object.assign(a,{id:'a',origins:uniform(a.text,'typed',first.date),credit:{date:first.date,words:5},written:5})
  Object.assign(b,{id:'b',origins:[],credit:{date:second.date,words:0}})
  assert.equal(badge(badgeStats([first,second],[book],second.date,drafts).badges,54).value,1)
})
