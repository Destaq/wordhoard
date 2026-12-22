import test from 'node:test'
import assert from 'node:assert/strict'
import {uniform} from '../src/origins.ts'
import {badgeStats} from '../src/badges.ts'
import {TextCache} from '../src/badge-history.ts'
import {badgeCount,blankEntry,chapterCredit,closeEntry,dailyCount,importProject,joinChapters,recordEdit,recordImport,recordManuscriptEdit,restoreChapters,restoreEntry,splitChapter} from '../src/journal.ts'
import {bookStats} from '../src/bookstats.ts'
import {exportBackup,parseImport} from '../src/transfer.ts'
import type {Chapter,DayDraft,Entry,Project} from '../src/types.ts'

const date='2026-01-01'
const unique=(n:number,offset=0)=>Array.from({length:n},(_,i)=>'word'+(i+offset)+' ').join('')
function manuscript(text=''){
  const chapter:Chapter={id:'eea54a96-9979-4ad4-a5e4-8ed33d397fa8',title:'',text}
  const book:Project={id:'5fc9d713-90ab-4359-9113-bcda453bd58a',title:'',kind:'book',revision:1,
    updatedAt:1,archived:false,chapters:[chapter]}
  return {chapter,book}
}
function distinct(day:Entry,books:Project[]=[],drafts:DayDraft[]=[]){
  return badgeStats([day],books,day.date,drafts).badges.find(b=>b.id===54)?.value
}

test('a clock rollback cannot add vocabulary to a closed page, even after the same text is retyped',()=>{
  const day=blankEntry(date),cache=new TextCache()
  const progress=()=>badgeStats([day],[],date,[],1,cache).badges.find(b=>b.key==='bowerbird')?.value
  recordEdit(day,'rain ',1)
  closeEntry(day,[])
  assert.equal(progress(),1)
  recordEdit(day,'rain '+unique(100),2)
  assert.equal(progress(),1)
  recordEdit(day,'rain ',3)
  assert.equal(progress(),1)
  recordEdit(day,'',4)
  recordEdit(day,'rain ',5)
  assert.equal(progress(),0)
})

test('a rollback keeps the closed manuscript draft for vocabulary even after the chapter is deleted',()=>{
  const day=blankEntry(date),{book,chapter}=manuscript()
  recordManuscriptEdit(day,book,chapter,'rain snow',1)
  assert.ok(Array.isArray(chapter.origins))
  const row:DayDraft={date,projectId:book.id,chapterId:chapter.id,projectTitle:'',title:'',updatedAt:1,
    text:chapter.text,origins:chapter.origins,ids:chapter.ids,chapterWords:2,projectWords:2}
  closeEntry(day,[book])
  recordManuscriptEdit(day,book,chapter,unique(100),2)
  assert.equal(distinct(day,[book],[row]),2)
  book.chapters=[{id:'replacement',title:'',text:''}]
  assert.equal(distinct(day,[book],[row]),2)
})

test('cutting new writing from an import removes its daily, badge and chapter credit',()=>{
  const day=blankEntry(date),original=unique(200),{book,chapter}=manuscript(original)
  importProject(day,book)
  recordManuscriptEdit(day,book,chapter,original+unique(200,200),1)
  recordManuscriptEdit(day,book,chapter,original,2,'deleteByCut')
  assert.deepEqual([dailyCount(day),badgeCount(day),book.written,chapter.written],[0,0,0,0])
  assert.ok(chapter.credit)
  const draft={...chapter.credit,projectId:book.id,chapterId:chapter.id,text:original}
  assert.equal(bookStats(book,[draft],date).days[0]?.added,0)
  recordManuscriptEdit(day,book,chapter,original+unique(550,400),3)
  assert.deepEqual([day.projectWords,dailyCount(day),badgeCount(day),day.completedAt],[550,550,550,null])
})

test('yesterday’s remaining import is already part of today’s opening size',()=>{
  const yesterday=blankEntry(date),{chapter,book}=manuscript(unique(200))
  importProject(yesterday,book)
  const day=blankEntry('2026-01-02')
  recordManuscriptEdit(day,book,chapter,chapter.text+'rain ',1)
  assert.deepEqual([dailyCount(day),book.written,chapter.written],[1,1,1])
})

test('cuts of identical prose spend only the selected writing through backup, split and restore',()=>{
  const day=blankEntry(date),part='🌳 rain '.repeat(200),{book,chapter}=manuscript(part)
  importProject(day,book)
  recordManuscriptEdit(day,book,chapter,part+part,1,'insertFromDictation',part,0,{start:0,end:0})
  const saved=parseImport('backup.json',exportBackup([day],[book]),date)
  const restored=saved.projects[0],first=restored?.chapters[0]
  assert.ok(restored && first)
  const whole=structuredClone(restored.chapters)
  const tail:Chapter={id:'tail',title:'',text:''}
  splitChapter(first,tail,part.length,restored,day)
  restored.chapters.push(tail)
  restoreChapters(day,restored,whole)
  const joined=restored.chapters[0]
  assert.ok(joined)
  recordManuscriptEdit(day,restored,joined,part,2,'deleteByCut',null,1,{start:0,end:part.length})
  assert.deepEqual([dailyCount(day),restored.written,joined.written],[0,0,0])
  recordManuscriptEdit(day,restored,joined,part+'snow ',3)
  recordManuscriptEdit(day,restored,joined,'snow ',4,'deleteByCut',null,3,{start:0,end:part.length})
  assert.deepEqual([dailyCount(day),restored.written,joined.written],[1,1,1])
})

test('an imported journal page cannot cushion cuts on the page or in a manuscript',()=>{
  const original=unique(200),page={...blankEntry(date),text:original}
  recordImport(page)
  recordEdit(page,original+'rain '.repeat(100),1)
  const [day]=parseImport('backup.json',exportBackup([page]),date).entries
  assert.ok(day)
  recordEdit(day,original,2,1,'deleteByCut')
  assert.equal(dailyCount(day),0)
  const {book,chapter}=manuscript()
  recordManuscriptEdit(day,book,chapter,unique(200,200),3)
  recordManuscriptEdit(day,book,chapter,'',4,'deleteByCut')
  assert.deepEqual([dailyCount(day),badgeCount(day)],[0,0])
  recordEdit(day,'snow '+original,5)
  recordEdit(day,'snow ',6,5,'deleteByCut')
  assert.equal(dailyCount(day),1)
})

test('restoring the imported version after clearing both split halves cannot revive a cut',()=>{
  const day=blankEntry(date),original=unique(200),{book,chapter}=manuscript(original)
  importProject(day,book)
  const version=structuredClone(book.chapters)
  recordManuscriptEdit(day,book,chapter,original+unique(200,200),1)
  const tail:Chapter={id:'tail',title:'',text:''}
  splitChapter(chapter,tail,original.length,book,day)
  book.chapters.push(tail)
  for(const c of book.chapters)recordManuscriptEdit(day,book,c,'',2,'deleteByCut')
  restoreChapters(day,book,version,3)
  const restored=book.chapters[0]
  assert.ok(restored)
  assert.deepEqual([dailyCount(day),book.written,restored.written],[0,0,0])
  recordManuscriptEdit(day,book,restored,original+unique(550,400),4)
  assert.deepEqual([dailyCount(day),badgeCount(day),book.written,restored.written],[550,550,550,550])
})

test('replacing a journal import with an equal-sized paste or restore cannot revive spent badge credit',()=>{
  for(const type of ['insertFromPaste','restore']){
    const day={...blankEntry(date),text:unique(200)}
    recordImport(day)
    recordEdit(day,day.text+unique(200,200),1)
    recordEdit(day,unique(200),2,1,'deleteByCut')
    const replacement=unique(200,400)
    if(type==='restore')restoreEntry(day,replacement,3)
    else recordEdit(day,replacement,3,2,type,replacement,{start:0,end:day.text.length})
    assert.equal(badgeCount(day),0)
  }
})

test('moving imported prose to a different manuscript does not protect a later cut',()=>{
  const day=blankEntry(date),{book,chapter}=manuscript(),copy=unique(200)
  recordManuscriptEdit(day,book,chapter,copy,1,'insertFromPaste',copy,0,
    {start:0,end:0,internal:true,origins:uniform(copy,'imported')})
  recordManuscriptEdit(day,book,chapter,copy+unique(200,200),2)
  recordManuscriptEdit(day,book,chapter,copy,3,'deleteByCut')
  assert.deepEqual([dailyCount(day),book.written,chapter.written],[0,0,0])
})

test('dictation follows the prose at a split while Salmon stays at the original ID',()=>{
  for(const imported of [true,false]){
    const day=blankEntry(date),part=unique(200),{book,chapter}=manuscript()
    if(imported){
      chapter.text=part
      importProject(day,book)
    }else recordManuscriptEdit(day,book,chapter,part,1)
    recordManuscriptEdit(day,book,chapter,part+unique(200,200),2,'insertFromDictation')
    const tail:Chapter={id:'tail',title:'',text:''}
    splitChapter(chapter,tail,part.length,book,day)
    book.chapters.push(tail)
    assert.deepEqual([chapter.written,tail.written],[imported?0:200,200])
    assert.equal(distinct(day,[book]),imported?0:200)
    assert.ok(chapter.credit && tail.credit)
    assert.deepEqual([chapterCredit(chapter.credit),chapterCredit(tail.credit)],[imported?200:400,0])
    recordManuscriptEdit(day,book,tail,'',3,'deleteByCut')
    assert.deepEqual([dailyCount(day),book.written],[imported?0:200,imported?0:200])
  }
})

test('restoring two edits around a typed passage keeps only genuine vocabulary',()=>{
  for(const journal of [true,false]){
    const day=blankEntry(date),{book,chapter}=manuscript()
    const write=(text:string)=>journal?recordEdit(day,text,1):recordManuscriptEdit(day,book,chapter,text,1)
    const original=unique(99)
    write(original)
    const origins=journal?day.origins:chapter.origins
    assert.ok(Array.isArray(origins))
    write('!'+original)
    write('!'+original+'?')
    assert.equal(distinct(day,[book]),99)
    if(journal){
      restoreEntry(day,original,2,origins)
      assert.deepEqual(day.origins,origins)
      recordEdit(day,original+'rain',3)
    }else{
      restoreChapters(day,book,[{...chapter,text:original,origins}],2)
      const restored=book.chapters[0]
      assert.ok(restored)
      assert.deepEqual(restored.origins,origins)
      recordManuscriptEdit(day,book,restored,original+'rain',3)
    }
    assert.equal(dailyCount(day),100)
    assert.equal(distinct(day,[book]),100)
  }
})

test('a pasted duplicate before an intact passage does not hide its first typed word on restore',()=>{
  const day=blankEntry(date)
  recordEdit(day,'rain snow',1)
  const saved=day.origins
  recordEdit(day,'rain rain snow',2,1,'insertFromPaste','rain ',{start:0,end:0})
  restoreEntry(day,'rain snow',3,saved)
  assert.equal(distinct(day),2)
})

test('restoring several edits keeps interior typing separate from pasted and restored words',()=>{
  const day=blankEntry(date)
  recordEdit(day,'!rain ',1)
  recordEdit(day,'!rain mist ',2,1,'insertFromPaste','mist ')
  recordEdit(day,'!rain mist snow?',3)
  const version='Before rain, mist and snow after.'
  restoreEntry(day,version,4,[[0,7,'legacy'],[7,11,'typed',date],[11,13,'legacy'],[13,17,'short paste',date],
    [17,22,'legacy'],[22,26,'typed',date],[26,version.length,'legacy']])
  assert.equal(distinct(day),2)
})

test('backspace and forward delete keep the correct copy of a repeated imported word',()=>{
  for(const type of ['deleteContentBackward','deleteContentForward']){
    const day={...blankEntry(date),text:'a a a'}
    recordImport(day)
    recordEdit(day,'a a a a',1,0,'insertText','a ',{start:0,end:0})
    const backward=type==='deleteContentBackward'
    const at=backward?2:0,next=backward?1:0
    recordEdit(day,backward?'aa a a':' a a a',2,1,type,null,{start:at,end:at})
    recordEdit(day,'a a a',3,2,type,null,{start:next,end:next})
    assert.deepEqual([dailyCount(day),distinct(day)],[0,0])
  }
})

test('upgrading an import with unmarked dictation keeps the existing balance',()=>{
  const day={...blankEntry(date),entered:200,projectEntered:200,projectGrowth:200,projectWords:200}
  const {chapter,book}=manuscript(unique(400))
  chapter.typed=[]
  chapter.credit={date,entered:200,growth:400,words:200}
  book.credit={...chapter.credit,imported:200}
  chapter.written=book.written=200
  recordManuscriptEdit(day,book,chapter,chapter.text+'.',1)
  assert.deepEqual([dailyCount(day),chapter.written,book.written],[200,200,200])
  const copy=structuredClone(book),left=copy.chapters[0],tail:Chapter={id:'tail',title:'',text:''}
  assert.ok(left)
  splitChapter(left,tail,unique(50).length,copy,structuredClone(day))
  assert.equal((left.frozen??0)+(tail.frozen??0),200)
  assert.equal(distinct(day,[copy]),0)
  recordManuscriptEdit(day,book,chapter,unique(200),2,'deleteByCut')
  assert.deepEqual([dailyCount(day),chapter.written,book.written],[200,200,200])
})

test('typing rain 100 times after importing 100 distinct manuscript words adds one word',()=>{
  const day=blankEntry(date),{chapter,book}=manuscript(unique(100))
  importProject(day,book)
  recordManuscriptEdit(day,book,chapter,chapter.text+'rain '.repeat(100),1)
  assert.equal(distinct(day,[book]),1)
  const restored=parseImport('backup.json',exportBackup([day],[book]),date)
  assert.equal(distinct(day,restored.projects),1)
})

test('mixed imports from main retain credit without claiming vocabulary for unmarked text',()=>{
  const text=unique(100)+'rain '.repeat(100)
  const day={...blankEntry(date),revision:1,entered:100,projectWords:100,projectEntered:100,projectGrowth:100}
  const {chapter,book}=manuscript(text)
  chapter.credit={date,entered:100,growth:200,words:100}
  book.credit={...chapter.credit,imported:100}
  chapter.written=book.written=100
  const draft={date,projectId:book.id,chapterId:chapter.id,projectTitle:'',title:'',text,updatedAt:1,entered:100,growth:200}
  assert.equal(distinct(day,[],[draft]),0)
  assert.equal(distinct(day,[book]),0)
  recordManuscriptEdit(day,book,chapter,text+'snow ',2)
  assert.equal(distinct(day,[book]),1)
  assert.deepEqual([dailyCount(day),book.written,chapter.written],[101,101,101])

  const page={...blankEntry(date),revision:1,entered:100,text,startedAt:1}
  page.timeline.push([1,100])
  assert.equal(distinct(page),0)
  recordEdit(page,text+'snow ',2)
  assert.equal(distinct(page),1)
  assert.equal(dailyCount(page),101)
})

test('Swan follows typed words across a split while Salmon keeps the original chapter activity',()=>{
  for(const first of [true,false]){
    const day=blankEntry(date),{chapter,book}=manuscript(unique(200))
    importProject(day,book)
    const typed='rain '.repeat(200),at=first?chapter.text.length:typed.length
    recordManuscriptEdit(day,book,chapter,first?chapter.text+typed:typed+chapter.text,1)
    const tail:Chapter={id:'tail',title:'',text:''}
    splitChapter(chapter,tail,at,book,day)
    book.chapters.push(tail)
    assert.deepEqual([chapter.written,tail.written],first?[0,200]:[200,0])
    assert.deepEqual([book.written,dailyCount(day)],[200,200])
    assert.ok(chapter.credit && tail.credit)
    assert.deepEqual([chapter.credit.words,tail.credit.words],first?[0,200]:[200,0])
    assert.deepEqual([chapterCredit(chapter.credit),chapterCredit(tail.credit)],[200,0])
    for(let i=0;i<8;i++)book.chapters.push({id:'other'+i,title:'',text:'word '.repeat(100),written:100})
    const swan=badgeStats([day],[book],date).badges.find(b=>b.key==='swan')
    assert.equal(swan?.value,9)
    assert.equal(swan?.earned,false)
  }
})

test('a later split divides the balance by typed prose, including earlier days',()=>{
  const day=blankEntry(date),{chapter,book}=manuscript(unique(200))
  importProject(day,book)
  recordManuscriptEdit(day,book,chapter,chapter.text+'rain '.repeat(50),1)
  const at=chapter.text.length
  recordManuscriptEdit(day,book,chapter,chapter.text+'snow '.repeat(150),2)
  const tail:Chapter={id:'tail',title:'',text:''}
  splitChapter(chapter,tail,at,book,blankEntry('2026-01-02'))
  assert.deepEqual([chapter.written,tail.written],[50,150])
})

test('restoring a split uses saved ranges to distribute existing credit without introducing vocabulary',()=>{
  const day=blankEntry(date),{chapter,book}=manuscript(unique(200))
  importProject(day,book)
  const at=chapter.text.length
  recordManuscriptEdit(day,book,chapter,chapter.text+'rain '.repeat(200),1)
  const whole=structuredClone(book.chapters)
  const tail:Chapter={id:'tail',title:'',text:''}
  splitChapter(chapter,tail,at,book,day)
  book.chapters.push(tail)
  const split=structuredClone(book.chapters)
  const prior=distinct(day,[book])
  assert.equal(prior,1)
  restoreChapters(day,book,whole)
  assert.equal(distinct(day,[book]),prior)
  restoreChapters(day,book,split)
  assert.deepEqual(book.chapters.map(c=>c.written),[0,200])
  assert.equal(distinct(day,[book]),prior)
})

test('a legacy zero-input page cannot lend vocabulary after an edit or hide later first uses',()=>{
  const old={...blankEntry(date),revision:1,entered:0,text:unique(100)}
  const later=blankEntry('2026-01-02')
  recordEdit(later,unique(100),1)
  const badges=badgeStats([old,later],[],later.date).badges
  assert.equal(badges.find(b=>b.key==='bowerbird')?.value,100)
  recordEdit(old,old.text+'rain '.repeat(100),2)
  assert.equal(distinct(old),1)
  const [restored]=parseImport('backup.json',exportBackup([old]),date).entries
  assert.ok(restored)
  assert.equal(distinct(restored),1)
})

test('a paste or restore cannot lend vocabulary to later typing on a daily page',()=>{
  for(const type of ['insertFromPaste','insertFromDrop','restore']){
    const day=blankEntry(date)
    if(type==='restore')restoreEntry(day,unique(100))
    else recordEdit(day,unique(100),1,0,type)
    recordEdit(day,day.text+'rain '.repeat(100),2)
    assert.equal(distinct(day),1,type)
  }
})

test('two short pastes still count toward the goal but never earn Bowerbird',()=>{
  const day=blankEntry(date)
  for(const i of [0,50])recordEdit(day,day.text+unique(50,i),1,0,'insertFromPaste',unique(50,i))
  assert.equal(dailyCount(day),100)
  const bowerbird=()=>badgeStats([day],[],date).badges.find(b=>b.key==='bowerbird')
  assert.equal(bowerbird()?.value,0)
  assert.equal(bowerbird()?.earned,false)
  assert.equal(distinct(day),0)
  recordEdit(day,'word20 '+day.text,2,0,'insertText','word20 ',{start:0,end:0})
  assert.equal(distinct(day),1)
  assert.equal(bowerbird()?.value,1)
})

test('only the typed words in a mixed manuscript survive a split, join and short restore',()=>{
  const day=blankEntry(date),{chapter,book}=manuscript()
  recordManuscriptEdit(day,book,chapter,'🌿 _rain_ Night-owl\n\n',1)
  const at=chapter.text.length
  recordManuscriptEdit(day,book,chapter,chapter.text+unique(50),2,'insertFromPaste',unique(50))
  const tail:Chapter={id:'tail',title:'',text:''}
  splitChapter(chapter,tail,at,book,day)
  book.chapters.push(tail)
  assert.equal(distinct(day,[book]),2)
  joinChapters(chapter,tail,date)
  book.chapters.pop()
  assert.ok(Array.isArray(chapter.origins))
  restoreChapters(day,book,[{...chapter,text:chapter.text+'restored',
    origins:[...chapter.origins,[chapter.text.length,chapter.text.length+8,'legacy']]}])
  assert.equal(distinct(day,[book]),2)
})

test('a deleted definition no longer hides typed vocabulary in the current manuscript',()=>{
  const day=blankEntry(date),{book,chapter}=manuscript()
  const old:DayDraft={date:'2025-12-01',projectId:book.id,chapterId:'deleted',projectTitle:'',title:'',
    text:'[forest]: https://example.com',updatedAt:1}
  recordManuscriptEdit(day,book,chapter,'[rain][forest] rain rain',2)
  assert.equal(distinct(day,[book],[old]),2)
})

test('restoring a legacy saved revision keeps its original words, writing day and goal',()=>{
  const old={date,revision:1,updatedAt:42,text:'word '.repeat(750)}
  const {entries}=parseImport('legacy.json',JSON.stringify({entries:[old]}),'2026-01-02')
  for(const days of [entries,parseImport('backup.json',exportBackup(entries),'2026-01-02').entries]){
    const {badges}=badgeStats(days,[],date)
    for(const [id,n] of [[25,750],[11,1],[1,1]])assert.equal(badges.find(b=>b.id===id)?.value,n)
  }
})

test('a legacy text-only manuscript cannot lend its vocabulary to later edits',()=>{
  const day=blankEntry(date),{book}=manuscript(unique(100))
  const saved=parseImport('book.json',exportBackup([],[book]),date).projects[0]
  const chapter=saved?.chapters[0]
  assert.ok(saved && chapter)
  recordManuscriptEdit(day,saved,chapter,chapter.text+'rain '.repeat(100),1)
  assert.equal(distinct(day,[saved]),1)
})

test('untouched legacy imports cannot hide words first typed later in the journal',()=>{
  const day=blankEntry(date),{book,chapter}=manuscript(unique(100))
  recordEdit(day,unique(100),1)
  assert.equal(distinct(day,[book]),100)
  book.credit=chapter.credit={date:'2025-12-31',entered:0,words:0,growth:100}
  assert.equal(distinct(day,[book]),100)
})

test('typing a link destination or definition label never earns the same pasted noun',()=>{
  for(const [before,after] of [['forest [rain](','forest)'],['forest \n\n[','forest]: https://example.org']] as const){
    const day=blankEntry(date)
    recordEdit(day,before,1,0,'insertFromPaste',before)
    recordEdit(day,before+after+'\n\nwind wind',2)
    assert.equal(distinct(day),1)
  }
})

test('splitting genuinely typed words across two chapters preserves their vocabulary',()=>{
  const day=blankEntry(date),{book,chapter}=manuscript()
  recordManuscriptEdit(day,book,chapter,'rain snow',1)
  const tail={id:'tail',text:'',title:''}
  splitChapter(chapter,tail,5,book,day)
  book.chapters.push(tail)
  assert.equal(distinct(day,[book]),2)
})

test('restores and large pastes after a cut cannot recover spent badge credit',()=>{
  for(const text of [unique(40),unique(100)]){
    const day=blankEntry(date),{book,chapter}=manuscript()
    recordManuscriptEdit(day,book,chapter,'word '.repeat(100),1)
    recordManuscriptEdit(day,book,chapter,'',2,'deleteByCut')
    restoreChapters(day,book,[{...chapter,text}],3)
    const badges=badgeStats([day],[book],date).badges
    for(const id of [25,28,20])assert.equal(badges.find(b=>b.id===id)?.value,0)
  }
  for(const type of ['insertFromPaste','restore']){
    const day=blankEntry(date)
    recordEdit(day,unique(100),1)
    recordEdit(day,'',2,0,'deleteByCut')
    if(type==='restore')restoreEntry(day,unique(40),3)
    else recordEdit(day,unique(100),3,0,type)
    recordEdit(day,day.text+'written',4)
    assert.equal(badgeStats([day],[],date).badges.find(b=>b.id===25)?.value,1)
  }
})

test('a word first typed on a later day counts once across pasted, restored and imported text',()=>{
  const first=blankEntry(date),{book}=manuscript('plum ')
  importProject(first,book)
  restoreEntry(first,'apple ',1)
  recordEdit(first,first.text+'pear ',2,0,'insertFromPaste','pear ')
  const next=blankEntry('2026-01-02')
  recordEdit(next,'apple pear plum',3)
  const last=blankEntry('2026-01-03')
  recordEdit(last,'PEAR PLUM',4)
  const badges=badgeStats([first,next,last],[book],last.date).badges
  assert.equal(badges.find(b=>b.id===54)?.value,3)
  assert.equal(badges.find(b=>b.id===65)?.value,1)
})
