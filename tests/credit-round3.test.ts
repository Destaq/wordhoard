import assert from 'node:assert/strict'
import test from 'node:test'
import {badgeStats} from '../src/badges.ts'
import {bookStats} from '../src/bookstats.ts'
import {blankEntry,closeDay,dailyCount,importProject,joinChapters,migrateCredit,recordManuscriptEdit,
  restoreChapters} from '../src/journal.ts'
import {exportBackup,parseImport} from '../src/transfer.ts'
import type {Chapter,Project} from '../src/types.ts'
import * as model from './credit-model.ts'

const first='2026-12-20', next='2026-12-21', later='2026-12-22'
const chapter=(text='',written=0):Chapter=>({id:crypto.randomUUID(),title:'',text,written})
const book=(...chapters:Chapter[]):Project=>({id:crypto.randomUUID(),title:'Book',kind:'book',archived:false,revision:1,updatedAt:1,chapters})

test('migration caps overlapping chapter floors at the saved manuscript total through edits and restores',()=>{
  const a=chapter('',500), b=chapter('rain '.repeat(500),500), p=book(a,b)
  a.credit={date:first,words:500}
  b.credit={date:next,words:500}
  p.written=500
  p.credit={date:next,words:0}
  const version=structuredClone(p.chapters)
  const yesterday={...blankEntry(first),projectWords:500}, day=blankEntry(next)
  migrateCredit(day,[p])
  p.title='New title'
  const floors=p.chapters.map(c=>c.frozen)
  const verify=()=>{
    assert.equal(p.written,500)
    assert.equal(p.chapters.reduce((n,c)=>n+(c.written??0),0),500)
    assert.deepEqual(p.chapters.map(c=>c.frozen),floors)
    assert.deepEqual([dailyCount(yesterday),dailyCount(day)],[500,0])
    assert.equal(badgeStats([yesterday,day],[p],next).badges.find(b=>b.key==='acorn')?.earned,false)
  }
  recordManuscriptEdit(day,p,b,b.text+'!',1)
  verify()
  restoreChapters(day,p,version)
  verify()
})

test('deleting a legacy chapter before its first edit saves a nonnegative removal',()=>{
  const a=chapter('rain',-2), b=chapter('sky',2), p=book(a,b), e=blankEntry(next)
  p.written=2
  migrateCredit(e,[p])
  restoreChapters(e,p,[b])
  const saved=parseImport('backup.json',exportBackup([e],[p]),next)
  assert.equal(saved.projects[0]?.removedChapters?.[0]?.written,0)
})

test('rolling the clock back protects both days and the second day’s surviving word after reopening',()=>{
  const a=chapter(), p=book(a), rain=blankEntry(first), sky=blankEntry(next)
  recordManuscriptEdit(rain,p,a,'rain ',1)
  closeDay(p,next)
  recordManuscriptEdit(sky,p,a,'rain sky ',2)
  closeDay(p,first)
  recordManuscriptEdit(rain,p,a,'sky ',3,'deleteByCut',null,0,{start:0,end:5})
  const saved=parseImport('backup.json',exportBackup([rain,sky],[p]),later)
  const reopened=saved.projects[0], c=reopened?.chapters[0]
  assert.ok(reopened && c)
  recordManuscriptEdit(blankEntry(later),reopened,c,'sky !',4)
  assert.deepEqual([dailyCount(rain),dailyCount(sky),reopened.written,c.written],[1,1,1,1])
})

test('the model freezes a day once and counts the union of surviving and live words',()=>{
  const m=model.notebook(), page=m.books[0]?.[0]
  assert.ok(page)
  model.insert(page,0,model.write(['rain'],first,'type'))
  model.midnight(m,first)
  assert.equal(model.written(m,page,first),1)
  model.cut(page,0,1)
  model.midnight(m,first)
  assert.equal(model.today(m,first).count,1)
  assert.equal(m.history.length,1)
})

test('a joined chapter inherits the prior size of each retired chapter exactly once',()=>{
  const a=chapter('rain '.repeat(200)), b=chapter('sky '.repeat(200)), p=book(a,b)
  const old='2026-10-01', today=blankEntry(next)
  importProject(blankEntry(old),p)
  const draft=(c:Chapter,date:string,projectSize:number)=>({
    date,projectId:p.id,projectTitle:p.title,chapterId:c.id,title:'',updatedAt:1,text:c.text,origins:Array.isArray(c.origins)?c.origins:[],
    chapterWords:c.credit?.words??0,projectSize,joinedIds:c.joinedIds,
  })
  const history=[draft(a,old,400),draft(b,old,400)]
  joinChapters(a,b,next,p.chapters,p)
  p.chapters.pop()
  recordManuscriptEdit(today,p,a,'rain '.repeat(200),1,'deleteByCut')
  recordManuscriptEdit(today,p,a,a.text+'new '.repeat(100),2)
  history.push(draft(a,next,300))
  recordManuscriptEdit(blankEntry(later),p,a,'rain '.repeat(200)+'new '.repeat(95),3,'deleteByCut')
  history.push(draft(a,later,295))
  const saved=parseImport('backup.json',exportBackup([today],[p],history),later)
  const result=bookStats(p,saved.dayDrafts,later)
  assert.deepEqual([result.change30,result.chapters[0]?.change],[-105,-105])
})
