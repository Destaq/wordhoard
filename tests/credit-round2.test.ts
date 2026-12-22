import assert from 'node:assert/strict'
import test from 'node:test'
import {badgeStats} from '../src/badges.ts'
import {editMarkdown,formatMarkdown} from '../src/editor.ts'
import {blankEntry,dailyCount,done,importProject,joinChapters,migrateCredit,recordEdit,recordManuscriptEdit,
  replaceChapters,restoreChapters,splitChapter,trackProjects,vocabularyWords} from '../src/journal.ts'
import {copiedSource} from '../src/origins.ts'
import {exportBackup,parseImport} from '../src/transfer.ts'
import type {Chapter,Entry,Project,TextRanges} from '../src/types.ts'

const date='2026-12-21', next='2026-12-22'
const chapter=(text=''):Chapter=>({id:crypto.randomUUID(),title:'',text})
const book=(...chapters:Chapter[]):Project=>({id:crypto.randomUUID(),title:'',kind:'book',archived:false,revision:1,updatedAt:1,chapters})
function type(e:Entry,text:string){
  for(const ch of text)recordEdit(e,e.text+ch,1,0,'insertText',ch,{start:e.text.length,end:e.text.length})
}

test('unfinished destinations stay visible in saved counts but correcting them cannot meet a goal',()=>{
  const e=blankEntry(date)
  recordEdit(e,'rain '.repeat(745),1)
  type(e,'[Source](https://example.com/path')
  function check(visible=750){
    assert.deepEqual([dailyCount(structuredClone(e)),e.peakWords,e.completedAt,done(e)],[visible,746,null,false])
    assert.equal(badgeStats([e],[],date).badges.find(b=>b.key==='hatchling')?.earned,false)
  }
  check()
  const end=e.text.length
  recordEdit(e,e.text.slice(0,-1),2,1,'deleteContentBackward',null,{start:end,end})
  check()
  type(e,'h)')
  check(746)
})

test('rebalancing emphasis after a cut preserves every surviving word',()=>{
  for(const n of [1,250]){
    const e=blankEntry(date), text='*One '+'two '.repeat(n).trim()+'\nthree four*'
    recordEdit(e,text,1)
    const cut=editMarkdown(text,1,5,'')
    recordEdit(e,cut.text,2,1,'deleteByCut',null,{start:1,end:5})
    assert.equal(dailyCount(e),n+2)
    assert.deepEqual(vocabularyWords(e),[...Array<string>(n).fill('two'),'three','four'])
  }
})

test('completing two references independently preserves the prose between them',()=>{
  const e=blankEntry(date)
  type(e,'[A][ref] three typed words [B][ref]\n\n[ref]: /dir\n\nHello')
  assert.deepEqual(vocabularyWords(e),['A','three','typed','words','B','Hello'])
  // Both literal labels were visible on leaving the first paragraph.
  assert.deepEqual([dailyCount(e),e.peakWords],[6,7])
})

for(const method of ['version','undo'] as const)test(method+' cannot bank words deleted before midnight',()=>{
  const e=blankEntry(date), c=chapter(), p=book(c), first='same '.repeat(200), text=first+'same '.repeat(100)
  recordManuscriptEdit(e,p,c,text,1)
  const version=structuredClone(p.chapters), capture:TextRanges={}
  recordManuscriptEdit(e,p,c,first,2,'deleteByCut',null,1,{start:first.length,end:text.length,capture})
  const [saved]=parseImport('book.json',exportBackup([e],[p]),next).projects
  assert.ok(saved)
  const today=blankEntry(next), current=saved.chapters[0]
  assert.ok(current)
  if(method==='version')restoreChapters(today,saved,version)
  else recordManuscriptEdit(today,saved,current,text,3,'historyUndo',null,0,{start:0,end:0,restore:capture})
  const restored=saved.chapters[0], tail=chapter()
  assert.ok(restored)
  splitChapter(restored,tail,first.length,saved,today)
  saved.chapters.push(tail)
  assert.deepEqual([restored.written,tail.written,saved.written,dailyCount(e),dailyCount(today)],[200,0,200,200,0])
  recordManuscriptEdit(today,saved,restored,'',4,'deleteByCut')
  assert.deepEqual([restored.written,saved.written,dailyCount(e)],[0,0,200])
})

test('restoring both sides of a join cannot duplicate yesterday’s chapter credit',()=>{
  const e=blankEntry(date), a=chapter('import '.repeat(100)), b=chapter(), p=book(a)
  importProject(e,p)
  const one=structuredClone(p.chapters)
  p.chapters.push(b)
  recordManuscriptEdit(e,p,b,'typed '.repeat(100),1)
  const two=structuredClone(p.chapters), day=blankEntry(next)
  joinChapters(a,b,next,p.chapters)
  p.chapters.pop()
  restoreChapters(day,p,one)
  assert.equal(p.written,0)
  restoreChapters(day,p,two)
  assert.deepEqual(p.chapters.map(c=>c.written),[0,100])
  assert.equal(p.written,100)
})

test('migrated subtotals stay visible and combine with new typing for Hummingbird',()=>{
  const day={...blankEntry(date),projectWords:299}
  const books=[99,100,100].map(words=>{
    const c=chapter('rain '.repeat(words)), p=book(c)
    p.written=c.written=words
    p.credit=c.credit={date,words}
    return p
  })
  migrateCredit(day,books)
  const p=books[0], c=p?.chapters[0]
  assert.ok(p && c)
  recordManuscriptEdit(day,p,c,c.text+'snow',1)
  assert.deepEqual([dailyCount(day),p.credit?.words,c.credit?.words,p.written,c.written],[300,100,100,100,100])
  assert.equal(badgeStats([day],books,date).badges.find(b=>b.key==='hummingbird')?.value,3)
})

test('edits inside an unfinished URL hold the peak and Find elsewhere keeps the literal destination',()=>{
  const e=blankEntry(date), c=chapter(), p=book(c)
  e.goal=4
  for(const ch of 'Go Go [west](https://ex.org/path')recordManuscriptEdit(e,p,c,c.text+ch,1,'insertText',ch)
  const url=c.text.indexOf('https')+1
  recordManuscriptEdit(e,p,c,c.text.slice(0,url)+c.text.slice(url+1),2,'deleteContentForward',null,1,{start:url,end:url})
  assert.deepEqual([dailyCount(e),e.peakWords,done(e)],[7,3,false])
  assert.deepEqual(vocabularyWords(structuredClone(c)),['Go','Go','west','htps','ex','org','path'])
  const bold=formatMarkdown(c.text,0,2,'**')
  recordManuscriptEdit(e,p,c,bold.text,3,'formatBold')
  assert.equal(dailyCount(e),7)
  const matches=Array.from(c.text.matchAll(/Go/g),m=>({start:m.index,end:m.index+2}))
  replaceChapters(e,p,new Map([[c.id,c.text.replaceAll('Go','Walk')]]),4,new Map([[c.id,{matches,replacement:'Walk'}]]))
  assert.deepEqual([dailyCount(e),e.peakWords,done(e)],[5,3,true])
  assert.deepEqual(vocabularyWords(structuredClone(c)),['west','htps','ex','org','path'])
})

test('a new unfinished link leaves earlier literal reference labels alone',()=>{
  for(const gap of [' ','\n\n']){
    const e=blankEntry(date)
    recordEdit(e,'[rain][forest] is literal.'+gap,1)
    type(e,'Go [west](https://ex.org/path')
    assert.deepEqual(vocabularyWords(e),['rain','forest','is','literal','Go','west','https','ex','org','path'])
  }
})

test('a closed journal page retains ownership when a manuscript version is restored',()=>{
  const e=blankEntry(date), c=chapter(), p=book(c)
  recordManuscriptEdit(e,p,c,'rain snow',1)
  const version=structuredClone(p.chapters)
  const source=copiedSource(c,0,c.text.length,c.text)
  recordManuscriptEdit(e,p,c,'',2,'deleteByCut')
  recordEdit(e,source.text,3,0,'insertFromPaste',source.text,{...source,start:0,end:0,internal:true})
  recordEdit(e,'rain',4,0,'deleteByCut')
  const today=blankEntry(next)
  trackProjects(today,[p],new Map([[date,structuredClone(e)]]))
  restoreChapters(today,p,version)
  assert.deepEqual([dailyCount(e),dailyCount(today),p.written,p.chapters[0]?.written],[1,0,0,0])
})

test('a migration floor stays proportional through a split, join and version restore',()=>{
  const e={...blankEntry(date),projectWords:4}, c=chapter('red green blue gold'), p=book(c)
  p.credit=c.credit={date,words:4}
  p.written=c.written=8
  migrateCredit(e,[p])
  const tail=chapter()
  splitChapter(c,tail,4,p,e)
  p.chapters.push(tail)
  assert.deepEqual(p.chapters.map(row=>[row.written,row.credit?.words]),[[2,1],[6,3]])
  const version=structuredClone(p.chapters)
  joinChapters(c,tail,date,p.chapters,p)
  p.chapters.pop()
  assert.deepEqual([c.written,c.credit?.words,p.written,dailyCount(e)],[8,4,8,4])
  restoreChapters(e,p,version)
  assert.deepEqual(p.chapters.map(row=>[row.written,row.credit?.words]),[[2,1],[6,3]])
  assert.deepEqual([p.written,p.credit?.words,dailyCount(e)],[8,4,4])
})

test('reference delimiters and partial entities cannot signal a goal between keystrokes',()=>{
  for(const [source,goal] of [['[A][ref] three typed words [B][ref]',6],
      ['Alice &amp;',2],['Alice &#38;',2],['Alice &#x26;',2]] as const){
    const e=blankEntry(date)
    e.goal=goal
    for(const ch of source){
      type(e,ch)
      assert.equal(done(e),false,e.text)
      assert.ok(e.peakWords<goal,e.text)
    }
    type(e,'\n\nNext')
    assert.equal(done(e),true)
  }
})

test('pre-upgrade versions cannot move a migration floor to a different chapter',()=>{
  const e={...blankEntry(date),projectWords:100}, a=chapter('old'), b=chapter('draft'), p=book(a,b)
  p.credit=a.credit={date,words:100}
  p.written=a.written=100
  b.written=0
  const version=[{...b,written:100},{...a,written:0}]
  migrateCredit(e,[p])
  restoreChapters(e,p,version)
  assert.deepEqual(p.chapters.map(row=>[row.written,row.credit?.words]),[[0,0],[100,100]])
  assert.deepEqual([p.written,p.credit?.words,dailyCount(e)],[100,100,100])
})
