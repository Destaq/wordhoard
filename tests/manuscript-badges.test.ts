import test from 'node:test'
import assert from 'node:assert/strict'
import {badgeStats} from '../src/badges.ts'
import {manuscriptHistory,TextCache} from '../src/badge-history.ts'
import {bookStats} from '../src/bookstats.ts'
import {uniform} from '../src/origins.ts'
import {blankEntry,joinChapters,recordManuscriptEdit,restoreChapters,shift,splitChapter} from '../src/journal.ts'
import type {Chapter,DayDraft,Project} from '../src/types.ts'

const date=(day:number)=>shift('2025-12-15',day) // Monday
const projects:Project[]=['book','A','B','C','D'].map(id=>({
  id,title:'Untitled',kind:id==='book'?'book':'story',archived:id==='B',revision:1,updatedAt:0,
  chapters:[{id:'first',title:'',text:''}]
}))
const draft=(day:number,projectId:string,chapterWords:number,chapterId='first',projectWords=chapterWords):DayDraft=>({
  date:date(day),projectId,chapterId,chapterWords,projectWords,projectTitle:'Untitled',title:'',
  text:'word '.repeat(chapterWords),updatedAt:chapterId==='first'?1:2
})
function badge(id:number,days:[number,number][],drafts:DayDraft[],through=90,weekStart=1){
  const entries=days.map(([day,projectWords])=>({...blankEntry(date(day)),projectWords}))
  const result=badgeStats(entries,projects,date(through),drafts,weekStart).badges.find(b=>b.id===id)
  assert.ok(result)
  return result
}

test('Hummingbird counts three manuscripts on a single day using each final daily total',()=>{
  const quick=Array.from({length:10},(_,i)=>({...blankEntry(date(i)),projectWords:750,timeTo750Ms:60000}))
  assert.equal(badgeStats(quick,projects,date(9)).badges.find(b=>b.id===20)?.earned,false)
  const days:[number,number][]=[[0,100],[1,399],[2,300],[3,300]]
  const drafts=[draft(0,'C',100),draft(1,'book',100),draft(1,'book',100,'second',200),
    draft(1,'A',100),draft(1,'C',60),draft(1,'C',39,'second',99),
    draft(2,'book',60),draft(2,'book',40,'second',100),
    draft(2,'A',100),draft(2,'C',100),...['A','B','C'].map(id=>draft(3,id,100))]
  assert.equal(badge(20,days,drafts,1).value,2)
  assert.equal(badge(20,[[2,299]],drafts,2).earned,false)
  assert.equal(badge(20,days,drafts.reverse()).earnedOn,date(2))
})

test('rejected drafts cannot spend another manuscript’s accepted credit on badges',()=>{
  const day={...blankEntry(date(30)),origins:[],projectWords:500,manuscripts:{A:500}}
  const stale=draft(30,'A',0)
  const rejected=['book','B','C'].map(id=>{
    const text=Array.from({length:500},(_,i)=>'word'+i).join(' ')
    return {...draft(30,id,500),text,origins:uniform(text,'typed',day.date)}
  })
  const rows=[draft(0,'book',1),stale,...rejected]
  const {badges}=badgeStats([day],projects,date(31),rows)
  const value=(key:string)=>badges.find(b=>b.key===key)?.value
  assert.deepEqual([value('hummingbird'),value('salmon'),value('bowerbird')],[1,0,0])
})

test('Salmon needs 500 credited words in the same chapter after at least 30 days untouched',()=>{
  const days:[number,number][]=[[0,1],[30,500],[61,700]]
  const first=draft(0,'book',1), back=draft(30,'book',500)
  for(const d of [draft(30,'book',499),draft(30,'book',500,'second'),draft(30,'A',500),
    {...back,chapterWords:undefined},{...back,chapterWords:0}]){
    assert.equal(badge(60,days,[first,d]).earned,false)
  }
  assert.equal(badge(60,days,[first,draft(1,'book',0),back]).earned,false)
  assert.equal(badge(60,[[0,1],[30,499]],[first,back]).earned,false)
  assert.equal(badge(60,days,[draft(61,'book',700),back,first]).earnedOn,date(30))
})

test('a historical manuscript total counts for Hummingbird without creating chapter activity',()=>{
  const total={...draft(29,'book',0,'',100),chapterWords:undefined}
  const drafts=[draft(0,'book',1),total,draft(29,'A',100),draft(29,'B',100),draft(30,'book',500)]
  const days:[number,number][]=[[0,1],[29,300],[30,500]]
  const history=manuscriptHistory([],drafts,date(30),new TextCache().begin())
  assert.equal(history.dates.get(date(29))?.get('book')?.chapters.size,0)
  assert.equal(badge(20,days,drafts).earnedOn,date(29))
  assert.equal(badge(60,days,drafts).earnedOn,date(30))
  const book=projects[0]
  assert.ok(book)
  const report=bookStats(book,drafts,date(30))
  assert.deepEqual(report.days.map(d=>d.date),[date(0),date(30)])
  assert.equal(report.deleted,false)
})

test('main’s dated ledger gives both reports the last saved chapters and nets cuts across the book',()=>{
  const row=(chapterId:string,entered:number,growth:number,updatedAt:number):DayDraft=>({
    date:date(30),projectId:'book',chapterId,entered,growth,projectSize:600,
    text:'rain '.repeat(Math.max(0,growth)),projectTitle:'Book',title:'',updatedAt
  })
  const rows=[draft(0,'book',1),row('first',500,500,4),row('first',900,900,3),row('cut',0,-401,2),
    {...row('retired',700,700,5),split:{from:'first',date:date(30),at:0,before:700,words:700}},
    draft(30,'A',600),draft(30,'B',100)]
  const days:[number,number][]=[[0,1],[30,799]]
  assert.equal(badge(60,days,rows).value,500)
  assert.equal(badge(20,days,rows).value,2)
  const book=projects[0]
  assert.ok(book)
  const result=bookStats(book,rows,date(30))
  assert.deepEqual(result.days.at(-1),{date:date(30),added:500,removed:401,total:600,baseline:500})
})

test('stored splits keep Salmon at the original chapter and do not reset an untouched chapter’s date',()=>{
  const first=draft(0,'book',1)
  const day=blankEntry(date(30)), chapter:Chapter={id:'first',title:'',text:first.text,written:1}
  const tail:Chapter={id:'tail',title:'',text:''}
  const book:Project={id:'book',title:'',kind:'book',revision:1,updatedAt:1,archived:false,chapters:[chapter]}
  recordManuscriptEdit(day,book,chapter,chapter.text+'rain '.repeat(500),1)
  splitChapter(chapter,tail,first.text.length,book,day)
  book.chapters.push(tail)
  const rows=book.chapters.map(c=>{
    assert.ok(c.credit)
    const {date,words,activity}=c.credit
    assert.ok(Array.isArray(c.origins))
    return {...first,chapterId:c.id,date,text:c.text,origins:c.origins,activity,
      chapterWords:words,projectWords:500,projectSize:501}
  })
  const history=[first,{...first,date:date(15),kind:'structure' as const},...rows]
  assert.equal(badge(60,[[0,1],[30,500]],history).earnedOn,date(30))
  const report=bookStats(book,history,date(30))
  assert.equal(report.days.at(-1)?.added,500)
  assert.equal(report.chapters[0]?.days,2)
})

function returningWriter(){
  const first=draft(0,'book',1), day=blankEntry(date(30))
  const chapter:Chapter={id:first.chapterId,title:'',text:first.text,written:1,credit:{date:first.date,words:1}}
  const next:Chapter={id:'second',title:'',text:''}
  const book:Project={id:'book',title:'',kind:'book',revision:1,updatedAt:1,archived:false,chapters:[chapter,next]}
  const write=(target:Chapter,n:number)=>recordManuscriptEdit(day,book,target,target.text+'new '.repeat(n),1)
  const progress=()=>badgeStats([day],[book],day.date,[first]).badges.find(b=>b.id===60)?.value
  return {chapter,next,book,day,write,progress}
}

test('joining 500 words onto an untouched chapter gives Salmon only the words written there',()=>{
  const {chapter,next,book,day,write,progress}=returningWriter()
  write(next,500)
  joinChapters(chapter,next,day.date)
  book.chapters.pop()
  assert.equal(chapter.credit?.words,500)
  assert.equal(progress(),0)
  write(chapter,499)
  assert.equal(progress(),499)
  write(chapter,1)
  assert.equal(progress(),500)
})

test('Salmon keeps original writing activity through a split and restore',()=>{
  const {chapter,next,book,day,write,progress}=returningWriter()
  book.chapters.pop()
  write(chapter,480)
  const saved=structuredClone(book.chapters)
  splitChapter(chapter,next,5,book,day)
  book.chapters.push(next)
  assert.equal(progress(),480)
  write(next,20)
  assert.equal(progress(),480)
  restoreChapters(day,book,saved)
  assert.equal(progress(),480)
  const restored=book.chapters[0]
  assert.ok(restored)
  write(restored,20)
  assert.equal(progress(),500)
})

test('writing after a split supersedes the cached structural draft before the next reload',()=>{
  const {chapter,next,book,day,write}=returningWriter()
  book.chapters.pop()
  splitChapter(chapter,next,chapter.text.length,book,day)
  book.chapters.push(next)
  const split={...draft(30,'book',0),kind:'structure' as const}
  write(chapter,500)
  const history=[draft(0,'book',1),split]
  assert.equal(badgeStats([day],[book],day.date,history).badges.find(b=>b.key==='salmon')?.value,500)
})

test('Weaverbird matches distinct stories across weeks and respects the writer’s week start',()=>{
  // Week two needs A, so week one must use the archived story B.
  const days:[number,number][]=[[0,1000],[1,1000],[7,1000],[14,1000],[21,600],[27,400]]
  const drafts=[draft(0,'A',1000),draft(1,'B',1000),draft(7,'A',1000),draft(14,'C',1000),
    draft(21,'D',600),draft(27,'D',400)]
  assert.equal(badge(61,days,drafts,26).value,3)
  assert.equal(badge(61,days,drafts).earnedOn,date(27))
  assert.equal(badge(61,days,drafts,27,0).earned,false) // Sunday splits D's two days.
})

test('Weaverbird rejects repeated stories, books, gaps and weeks split across two stories',()=>{
  const days:[number,number][]=[[0,1000],[7,1000],[14,1000],[21,1000],[28,1000]]
  const first=[draft(0,'A',1000),draft(7,'B',1000),draft(14,'C',1000)]
  for(const last of [[draft(21,'A',1000)],[draft(21,'book',1000)],[draft(28,'D',1000)],
    [draft(21,'D',999),draft(21,'A',1)]]){
    assert.equal(badge(61,days,[...first,...last]).earned,false)
  }
})

test('an article’s words count, but it is never a short story or a book with chapters',()=>{
  const day=date(0), text=Array.from({length:1200},(_,i)=>'word'+i%400).join(' ')
  const written=(id:string,icon?:string,kind:'book'|'story'='book',parts=1):Project=>({id,title:id,kind,...(icon && {icon}),archived:false,revision:1,updatedAt:0,written:1200*parts,
    chapters:Array.from({length:parts},(_,i)=>({id:'c'+i,title:'',text,origins:uniform(text,'typed',day),written:1200}))})
  const value=(books:Project[])=>{
    const {badges}=badgeStats([{...blankEntry(day),projectWords:1200*books.length}],books,day,[])
    return Object.fromEntries(['anthology','storyteller','swan','cartographer','small-library'].map(key=>[key,badges.find(b=>b.key===key)?.value]))
  }
  const five=Array.from('abcde')
  const stories=value(five.map(id=>written(id,undefined,'story'))), articles=value(five.map(id=>written(id,'article-feather')))
  assert.deepEqual([stories.anthology,stories.storyteller],[5,1200])
  assert.deepEqual(articles,{anthology:0,storyteller:0,swan:0,cartographer:0,'small-library':stories['small-library']})
  assert.equal(value([written('a',undefined,'book',12)]).swan,12)
  assert.equal(value([written('a','article','book',12)]).swan,0)
})
