import assert from 'node:assert/strict'
import test from 'node:test'
import {blankEntry,dailyCount,iso,recordEdit,recordManuscriptEdit,replaceChapters,shift,vocabularyWords} from '../src/journal.ts'
import {validTokens} from '../src/origins.ts'
import {fitWriting} from '../src/credit-size.ts'
import {searchText} from '../src/search-text.ts'
import {parseImport} from '../src/transfer.ts'
import type {Backup,Chapter,Project} from '../src/types.ts'
import {stores} from './credit-stores.ts'

const quote='> Rain\n    Wind\nSky\n\nDay'
test('synthetic breaks inside a lazy quote cannot consume the following prose',()=>{
  for(const source of [quote,quote.replace('Sky','Sky\nSun'),quote.replace('Wind','Wind\n    Snow')]){
    const {text,sourceRange}=searchText(source)
    for(const {index,0:word} of text.matchAll(/\w+/g)){
      const start=source.indexOf(word)
      assert.deepEqual(sourceRange(index,index+word.length),{start,end:start+word.length},word)
    }
    const page=blankEntry(iso())
    recordEdit(page,source,1)
    assert.deepEqual(vocabularyWords(page),source.match(/\w+/g))
    assert.ok(validTokens(page.tokens,source,page.origins))
  }
})

async function client(){
  const document=Object.assign(new EventTarget(),{querySelector:()=>new EventTarget()})
  const localStorage={
    setItem(key:string,value:string){Object.defineProperty(this,key,{value,configurable:true,enumerable:true})},
    getItem(key:string){return Object.getOwnPropertyDescriptor(this,key)?.value??null},
    removeItem(key:string){Reflect.deleteProperty(this,key)},
  }
  Object.assign(globalThis,{document,window:new EventTarget(),localStorage})
  return import('../src/store.ts')
}

test('credit settlement never hides recovery prose or interrupts the next autosave',async t=>{
  const store=await client(),each=stores(t)
  const recovery:typeof store=await import('../src/store.ts?recovery='+crypto.randomUUID())
  t.after(store.discardLocal)
  await each(async name=>{
    await store.loadAll()
    const yesterday=store.entryFor(shift(iso(),-1)), today=store.entryFor()
    const c:Chapter={id:crypto.randomUUID(),title:'One',text:''}
    const p:Project={id:crypto.randomUUID(),title:'Book',kind:'book',archived:false,revision:0,updatedAt:0,chapters:[c]}
    recordManuscriptEdit(yesterday,p,c,'rain sky ',1)
    store.mark(p,yesterday,c.id)
    assert.ok(await store.flush())
    recordManuscriptEdit(today,p,c,'sky ',2,'deleteByCut',null,1,{start:0,end:5})
    const send=fetch
    globalThis.fetch=async(...args)=>{
      const saved=await send(...args)
      assert.ok(saved.ok)
      const book:Project=await saved.json()
      assert.deepEqual(Object.values(book.bank??{}),[[5]])
      throw Error('Lost reply')
    }
    store.mark(p,today,c.id)
    assert.equal(await store.flush(),false)
    assert.equal(store.problem()?.message,'Lost reply')
    globalThis.fetch=send
    recordManuscriptEdit(today,p,c,'sky cloud ',3)
    store.mark(p,today,c.id)
    assert.ok(await store.flush(),store.problem()?.message)
    assert.equal(p.revision,3)
    assert.deepEqual(Object.values(p.bank??{}),[[5]])
    assert.equal((await store.api('projects')).projects[0]?.chapters[0]?.text,'sky cloud ')

    for(const damage of [false,true]){
      const prose=damage?quote+'\n\nMore.':quote
      recordEdit(today,prose,4)
      recordManuscriptEdit(today,p,c,prose,5)
      if(damage){
        today.tokens='-1,3'
        c.origins=[[0,prose.length+1,'typed',today.date]]
        // A live set with missing counters still needs valid JSON on both paths.
        Object.assign(c,{credit:{live:{}}})
      }
      store.mark(p,today,c.id)
      const [draft]=recovery.drafts()
      assert.equal(draft?.entry?.text,prose)
      assert.equal(draft?.project?.chapters[0]?.text,prose)
      assert.ok(await store.flush(),store.problem()?.message)
      assert.equal(store.dirty(),false)
      const backup=await store.api('backup')
      assert.equal(backup.entries.find(e=>e.date===today.date)?.text,prose)
      assert.equal(backup.projects[0]?.chapters[0]?.text,prose)
      if(!damage)assert.equal(dailyCount(today),8)
      else assert.deepEqual(c.origins,[[0,prose.length,'pasted']])
    }
    t.diagnostic(name+' saved the trimmed bank, newer typing and both drafts')
  })
})

test('closing the saved page freezes all seven words of bracketed prose in both stores',async t=>{
  const store=await client(),each=stores(t)
  await each(async()=>{
    await store.loadAll()
    const page=store.entryFor(),text='He took a breath.\n\n[To be continued]'
    for(const letter of text)recordEdit(page,page.text+letter,1)
    store.mark(null,page)
    assert.ok(await store.flush())
    await store.finishDay(page)
    await store.loadAll()
    const saved=store.entryFor()
    assert.ok(saved.survivors)
    assert.equal(dailyCount(saved),7)
    assert.deepEqual(vocabularyWords(saved,saved.date,undefined,saved.survivors),text.match(/\w+/g))
  })
})

test('a clean two-chapter backup restores without a warning about different writing',async t=>{
  const store=await client(),each=stores(t)
  const backups=new Map<string,string>()
  await each(async name=>{
    await store.loadAll()
    const page=store.entryFor()
    const chapters=['One','Two'].map(title=>({id:crypto.randomUUID(),title,text:''}))
    const p:Project={id:crypto.randomUUID(),title:'Book',kind:'book',archived:false,revision:0,updatedAt:0,chapters}
    for(const chapter of chapters){
      recordManuscriptEdit(page,p,chapter,'rain sky',1)
      store.mark(p,page,chapter.id)
      assert.ok(await store.flush())
    }
    backups.set(name,JSON.stringify(await store.api('backup')))
  })
  await each(async name=>{
    await store.loadAll()
    const backup=backups.get(name)
    assert.ok(backup)
    const data=parseImport('backup.json',backup,iso())
    assert.deepEqual(data.dayDrafts?.map(d=>d.projectWords).sort(),[2,4])
    await store.importWriting(data,()=>{})
    const result=await store.checkImport(data)
    assert.deepEqual(result.missing,[])
    assert.deepEqual(result.conflicts,[])
  })
})

function accents(text:string){
  return {replacement:'á',matches:Array.from(text.matchAll(/a/g),m=>({start:m.index,end:m.index+1}))}
}

test('reducing a split chapter never awards its frozen share as new activity',()=>{
  const date=iso(),text='月 '.repeat(250),id=crypto.randomUUID()
  const chapter:Chapter={id:crypto.randomUUID(),title:'Tail',text,origins:[[0,text.length,'typed',date]],
    ids:{0:[id,0]},tokens:'0,1'+',1,1'.repeat(249),frozen:3,written:253,
    credit:{date,words:253,base:3,baseActivity:0,activity:250,live:{[id]:Array.from({length:250},(_,i)=>2*i)}}}
  const book:Project={id:crypto.randomUUID(),kind:'book',title:'Book',archived:false,revision:5,updatedAt:7,
    frozen:3,written:253,credit:{date,words:253,base:3},chapters:[chapter]}
  const limit=new TextEncoder().encode(JSON.stringify(book)).length-400
  assert.ok(JSON.stringify(book).length<limit)
  const {item,json}=fitWriting(book,limit)
  assert.ok(new TextEncoder().encode(json).length<=limit)
  assert.equal(item.written,3)
  assert.deepEqual(item.chapters[0]?.credit,{date,words:3,base:3,baseActivity:0,activity:0})
  assert.equal(chapter.written,253)
})

test('Replace All on a large imported or typed page keeps the writing through recovery and both HTTP limits',async t=>{
  const store=await client(),each=stores(t)
  const recovery:typeof store=await import('../src/store.ts?large='+crypto.randomUUID())
  t.after(store.discardLocal)
  const original='banana '.repeat(90000).trimEnd(),edited=original.replaceAll('a','á')
  const plan={...accents(original),start:0,end:original.length,internal:true}
  await each(async name=>{
    await store.importWriting(parseImport('page.txt',original,iso()),()=>{})
    await store.loadAll()
    const page=store.entryFor()
    recordEdit(page,edited,1,0,'insertReplacementText',null,plan)
    const chapters=Array.from({length:5},()=>({id:crypto.randomUUID(),title:'',text:edited,origins:page.origins}))
    recordEdit(page,edited+' Moon.',2)
    assert.ok(JSON.stringify(page).length>12.25*1024**2)
    store.mark(null,page)
    const [draft]=recovery.drafts()
    assert.equal(draft?.entry?.text,page.text)
    assert.equal(draft?.entry?.origins?.length,2)
    assert.equal(draft?.entry?.revision,page.revision)
    assert.ok(await store.flush(),name+' '+store.problem()?.message)
    assert.equal(page.origins?.length,2)
    assert.equal(dailyCount(page),1)
    assert.equal(page.revision,2)
    const before=(await store.api('backup')).entries[0]
    recordEdit(page,original,3,0,'insertText',original,{start:0,end:page.text.length})
    recordEdit(page,edited,4,0,'insertReplacementText',null,plan)
    store.mark(null,page)
    assert.ok(await store.flush(),name+' '+store.problem()?.message)
    assert.equal(dailyCount(page),0)
    assert.equal(page.revision,3)
    const backup=await store.api('backup')
    assert.equal(backup.entries[0]?.text,edited)
    assert.deepEqual(backup.revisions.find(v=>v.revision===2),before)
    recordEdit(page,edited+' Rain.',5)
    store.mark(null,page)
    assert.ok(await store.flush())
    await store.loadAll()
    assert.equal(dailyCount(store.entryFor()),1)
    // The same replacement in five imported chapters exceeds the larger
    // manuscript limit, even with no paired journal activity.
    const book:Project={id:crypto.randomUUID(),title:'Imported',kind:'book',archived:false,revision:0,updatedAt:0,chapters}
    store.stage(book)
    assert.ok(await store.flush(),name+' '+store.problem()?.message)
    const [saved]=(await store.api('projects')).projects
    assert.equal(saved?.revision,1)
    assert.ok(saved?.chapters.every(c=>c.text===edited && c.origins?.length===1))
    t.diagnostic(name+' saved both pages and the imported manuscript')
  })
})

test('a fragmented manuscript fits paired saves and full restores including dated and archived text',async t=>{
  const store=await client(),each=stores(t)
  t.after(store.discardLocal)
  const page=blankEntry(iso()),chapter:Chapter={id:crypto.randomUUID(),title:'One',text:''}
  const other:Chapter={id:crypto.randomUUID(),title:'Two',text:''}
  const book:Project={id:crypto.randomUUID(),title:'Novel',kind:'book',archived:false,revision:0,updatedAt:0,chapters:[chapter,other]}
  const text='banana '.repeat(200000)+'Moon.',edited=text.replaceAll('a','á')
  recordEdit(page,'Journal.',1)
  recordManuscriptEdit(page,book,other,'Unrelated words.',2)
  recordManuscriptEdit(page,book,chapter,text,3)
  replaceChapters(page,book,new Map([[chapter.id,edited]]),4,new Map([[chapter.id,accents(text)]]))
  assert.equal(chapter.written,1)
  assert.ok(Array.isArray(chapter.origins))
  const draft={projectId:book.id,projectTitle:book.title,chapterId:chapter.id,date:page.date,updatedAt:4,
    title:chapter.title,text:edited,origins:chapter.origins,ids:chapter.ids,chapterWords:0,projectWords:2}
  assert.ok(JSON.stringify(draft).length>64*1024**2)
  const old={...blankEntry(page.date),revision:0,text:'Earlier page.',updatedAt:23}
  const archived={...old,revision:1,text:edited,origins:chapter.origins,ids:chapter.ids,tokens:chapter.tokens}
  await each(async name=>{
    await store.loadAll()
    const data:Backup={version:2,goal:1234,entries:[{...page,revision:2}],projects:[{...book,revision:2}],
      revisions:[old,archived],projectRevisions:[{...book,revision:1,title:'Earlier'}],dayDrafts:[draft]}
    await store.importWriting(data,()=>{})
    const check=await store.checkImport(data)
    assert.deepEqual([check.missing,check.conflicts],[[],[]])
    const backup=await store.api('backup')
    assert.deepEqual(backup.revisions[0],old)
    assert.equal(backup.revisions[1]?.text,edited)
    assert.equal(backup.revisions[1]?.revision,1)
    assert.equal(backup.goal,1234)
    assert.equal(backup.projectRevisions[0]?.chapters[0]?.text,edited)
    assert.equal(backup.dayDrafts[0]?.text,edited)
    const p=store.projects.get(book.id),day=store.entryFor()
    assert.ok(p)
    assert.equal(p.revision,2)
    assert.equal(day.revision,2)
    assert.deepEqual(p.chapters[1],other)
    Object.assign(p,{written:book.written,credit:book.credit})
    Object.assign(day,{manuscripts:page.manuscripts,projectWords:page.projectWords})
    p.chapters[0]={...chapter,title:'Changed'}
    store.stage(p,day,[chapter.id])
    assert.ok(await store.flush(),name+' '+store.problem()?.message)
    assert.equal(p.revision,3)
    assert.equal(day.revision,3)
    assert.deepEqual(p.chapters[1],other)
    assert.equal(p.chapters[0]?.text,edited)
    assert.equal(p.chapters[0]?.written,0)
    assert.equal(p.written,2)
    assert.equal(dailyCount(day),3)
    t.diagnostic(name+' restored all versions and saved both halves')
  })
})
