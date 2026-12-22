import assert from 'node:assert/strict'
import test from 'node:test'
import {stores} from './credit-stores.ts'
import {dailyCount,iso,recordManuscriptEdit,restoreChapters,shift,beginEdit,vocabularyWords} from '../src/journal.ts'
import {copiedSource} from '../src/origins.ts'
import {exportBackup,parseImport} from '../src/transfer.ts'
import type {Chapter,Entry,Project} from '../src/types.ts'
import {randomSource,runTrace,seeds} from './credit-seeds.ts'
import * as model from './credit-model.ts'

type Store=typeof import('../src/store.ts')

function newBook():Project {
  return {id:crypto.randomUUID(),title:'New',kind:'book',archived:false,revision:0,updatedAt:0,
    chapters:[{id:crypto.randomUUID(),title:'Draft',text:''}]}
}
function first(book:Project){
  const c=book.chapters[0]
  assert.ok(c)
  return c
}
async function save(tab:Store,book:Project,day:Entry){
  tab.projects.set(book.id,book)
  tab.mark(book,day,first(book).id)
  assert.ok(await tab.flush(),tab.problem()?.message)
}
function move(day:Entry,book:Project,source:Chapter,start:number,end:number){
  const text=source.text.slice(start,end)
  recordManuscriptEdit(day,book,first(book),text,1,'insertFromPaste',text,0,
    {start:0,end:0,internal:true,...copiedSource(source,start,end,text)})
}

type Trial={words:number,cut:number,offset:number,clock:number[]}
async function exercise(author:Store,stale:Store,{words,cut,offset,clock}:Trial){
  await author.loadAll()
  const old=shift(iso(),-4),day=author.entryFor(old),a=newBook(),b=newBook()
  const m=model.notebook(),left=m.books[0]?.[0],right=model.page()
  assert.ok(left)
  m.books.push([right])
  const prose='rain '.repeat(words)
  recordManuscriptEdit(day,a,first(a),prose,1)
  model.insert(left,0,model.write(prose.trim().split(' '),old,'type'))
  const snapshot=structuredClone(first(a)),version=left.words.slice()
  await save(author,a,day)
  model.midnight(m,old)
  const second=author.entryFor(shift(old,1))
  recordManuscriptEdit(second,a,first(a),prose.slice(cut*5),2,'deleteByCut',null,0,{start:0,end:cut*5})
  const clip=model.clip(left,0,cut,true)
  await save(author,a,second)
  await stale.loadAll()
  move(second,b,snapshot,0,cut*5)
  model.insert(right,0,model.paste(m,clip))
  await save(author,b,second)
  // Sometimes the stale tab saw the transfer, but missed a later cut.
  // It must still be able to restore just the identities B released.
  const released=offset===2?Math.ceil(cut/2):0
  if(released){
    await stale.loadAll()
    const c=first(b)
    recordManuscriptEdit(second,b,c,c.text.slice(5*released),2,'deleteByCut',null,0,{start:0,end:5*released})
    model.cut(right,0,released)
    await save(author,b,second)
  }
  model.midnight(m,second.date)
  const third=stale.entryFor(shift(old,2)),copy=stale.projects.get(a.id)
  assert.ok(copy)
  beginEdit(third,stale.entries)
  restoreChapters(third,copy,[snapshot])
  model.restore(m,left,version)
  await save(stale,copy,third)
  assert.equal(first(copy).text,prose)
  assert.equal(copy.written,model.written(m,left,third.date))

  // Go back across midnight, revisit a date and go forward. Every save
  // reopens the persisted notebook, so no weak map can supply the answer.
  let previous=third.date
  for(const jump of clock){
    const date=shift(old,jump)
    if(previous!==date)model.midnight(m,previous)
    previous=date
    await author.loadAll()
    const book=author.projects.get(b.id),page=author.entryFor(date)
    assert.ok(book)
    const c=first(book)
    if(offset%2 && right.words.length){
      recordManuscriptEdit(page,book,c,c.text.slice(5),3,'deleteByCut',null,0,{start:0,end:5})
      model.cut(right,0,1)
    }else{
      recordManuscriptEdit(page,book,c,c.text+'snow ',4,'insertText','snow ')
      model.insert(right,right.words.length,model.write(['snow'],date,'type'))
    }
    await save(author,book,page)
    assert.equal(book.written,model.written(m,right,date))
    for(const closed of m.history)assert.equal(dailyCount(author.entries.get(closed.day)),closed.count)
  }

  // Fork before a cut. Local keeps only a suffix of the first word,
  // while the backup moves it and the rest of the run to a new book.
  const today=author.entryFor(iso()),src=newBook(),target=newBook()
  const source=first(src)
  recordManuscriptEdit(today,src,source,prose,5)
  await save(author,src,today)
  const branch=structuredClone(today),empty=structuredClone(src)
  recordManuscriptEdit(branch,empty,first(empty),'',6,'deleteByCut')
  move(branch,target,source,0,prose.length)
  const backup=exportBackup([branch],[empty,target])
  recordManuscriptEdit(today,src,source,prose.slice(0,5),7,'deleteByCut',null,0,{start:5,end:prose.length})
  recordManuscriptEdit(today,src,source,prose.slice(offset,5),8,'deleteByCut',null,0,{start:0,end:offset})
  await save(author,src,today)
  await author.importWriting(parseImport('backup.json',backup,today.date),()=>{})
  await author.loadAll()
  const merged=author.projects.get(target.id)
  assert.ok(merged)
  assert.equal(first(merged).text,prose)
  assert.equal(merged.written,words-1)
  assert.equal(vocabularyWords(first(merged),today.date).length,words-1)
  assert.equal(dailyCount(author.entries.get(today.date)),words)
  return 7+clock.length+Number(released>0)
}

test('two tabs, clock reversals and partially overlapping backups through the real stores',async t=>{
  const document=Object.assign(new EventTarget(),{querySelector:()=>new EventTarget()})
  Object.assign(globalThis,{document,window:new EventTarget()})
  const tab=(n:number):Promise<Store>=>import('../src/store.ts?transactions='+n)
  const a=await tab(1),b=await tab(2),each=stores(t)
  const totals=new Map<string,number>()
  for(const seed of seeds){
    const random=randomSource(seed),words=2+random()%100
    const trial={words,cut:1+random()%words,offset:1+random()%3}
    const steps=[0,1,2,...Array.from({length:5},()=>random()%4)]
    await runTrace(t,seed,steps,async clock=>{
      await each(async name=>{
        try{
          const checks=await exercise(a,b,{...trial,clock})
          totals.set(name,(totals.get(name)??0)+checks)
        }finally{a.discardLocal();b.discardLocal()}
      })
    })
  }
  t.diagnostic(seeds.length+' seeds, saves and merges by store '+JSON.stringify([...totals]))
})
