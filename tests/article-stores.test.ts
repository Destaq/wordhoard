import assert from 'node:assert/strict'
import test from 'node:test'
import {lookOf} from '../src/articles.ts'
import {badgeStats} from '../src/badges.ts'
import {beginEdit,blankEntry,countWords,dailyCount,done,iso,movePage,recordEdit,recordImport,recordManuscriptEdit,restoreEntry,shift,vocabularyWords} from '../src/journal.ts'
import {copiedSource} from '../src/origins.ts'
import {manuscriptLink} from '../src/places.ts'
import {openingHeading} from '../src/scenes.ts'
import type {Backup,Entry,Project} from '../src/types.ts'
import {stores} from './credit-stores.ts'

type Store=typeof import('../src/store.ts')
async function client(name=''){
  const document=Object.assign(new EventTarget(),{querySelector:()=>new EventTarget()})
  const localStorage={
    setItem(key:string,value:string){Object.defineProperty(this,key,{value,configurable:true,enumerable:true})},
    getItem(key:string){return Object.getOwnPropertyDescriptor(this,key)?.value??null},
    removeItem(key:string){Reflect.deleteProperty(this,key)},
  }
  Object.assign(globalThis,{document,window:new EventTarget(),localStorage})
  const store:Store=await import('../src/store.ts'+name)
  return store
}
const newArticle=(title='On Rain'):Project=>({id:crypto.randomUUID(),title,...lookOf('article'),archived:false,revision:0,updatedAt:0,
  chapters:[{id:crypto.randomUUID(),title:'',text:''}]})
function first(book:Project){
  const [c]=book.chapters
  assert.ok(c)
  return c
}
// What the app does for "Create article", with the page as it is stored.
function moved(store:Store,page:Entry,title?:string){
  const entry=structuredClone(page),opening=openingHeading(entry.text),name=title??opening?.title??'On Rain',article=newArticle(name)
  beginEdit(entry,store.entries)
  const link=manuscriptLink(name,article.id)
  assert.ok(link)
  movePage(entry,article,link,opening)
  return {entry,article}
}
async function save(store:Store,{entry,article}:{entry:Entry,article:Project}){
  store.stage(article,entry,[first(article).id],undefined,true)
  assert.ok(await store.flush(true),store.problem()?.message)
}
// Letter by letter, as it is typed.
function type(entry:Entry,text:string,now:number){
  for(const letter of text)recordEdit(entry,entry.text+letter,now+=100,now-100)
  return now
}
const essay='It rained for a week.\n\n> Somebody else’s line\n\n---\n\n*An aside*, and so on.\n\n## Later\n\nIt stopped.\n'
// A page with everything that can be on one: a heading, typing on two days, a long paste and a footnote.
function write(entry:Entry,text='# On Rain\n\n'+essay){
  const now=type(entry,text,new Date(entry.date+'T10:00').getTime())
  const pasted='A quotation that was pasted. '.repeat(40)
  recordEdit(entry,entry.text+pasted,now+100,now,'insertFromPaste',pasted)
  entry.peakWords=Math.max(entry.peakWords,dailyCount(entry))
}
// All the day is judged by, except its text.
const day=({text,origins,ids,tokens,pageWords,live,manuscripts,projectWords,revision,updatedAt,survivors,...rest}:Entry)=>rest
const addresses=(docs:{ids?:Entry['ids'],origins?:Entry['origins']|string}[])=>docs.flatMap(d=>Object.entries(d.ids??{}).map(([i,id])=>{
  const run=Array.isArray(d.origins)?d.origins[Number(i)]:undefined
  return [id[0],id[1],run?run[1]-run[0]:0] as const
}))
function unique(backup:Backup){
  const seen=new Map<string,[number,number][]>()
  for(const [id,at,length] of addresses([...backup.entries,...backup.projects.flatMap(p=>p.chapters)])){
    const spans=seen.get(id)??[]
    for(const [a,b] of spans)assert.ok(at+length<=a || at>=b,'two places hold the same words')
    seen.set(id,[...spans,[at,at+length]])
  }
}
async function earned(store:Store){
  const {entries,projects,dayDrafts}=await store.api('backup')
  // An article has the words of one manuscript, like any other. All other badges stay as they were.
  return badgeStats(entries,projects,iso(),dayDrafts).badges.filter(b=>!b.desc.endsWith('in one manuscript.')).map(b=>[b.key,b.value,b.earnedOn])
}

test('the heading a page opens with',()=>{
  const at=(text:string)=>{
    const found=openingHeading(text)
    return found && [found.title,found.next===undefined?undefined:text.slice(found.next)]
  }
  assert.deepEqual(at('# On Rain\n\nIt rained.'),['On Rain','It rained.'])
  assert.deepEqual(at('\n  \n## *On* `Rain` #\nIt rained.\n'),['On Rain','It rained.\n'])
  assert.deepEqual(at('On Rain\n=====\n\n\n  Indented'),['On Rain','  Indented'])
  assert.deepEqual(at('\r\n# On Rain\r\n \r\nIt rained.\r\nAgain\r\n'),['On Rain','It rained.\r\nAgain\r\n'])
  assert.deepEqual(at('# On Rain'),['On Rain',''])
  // A list or code after the blank lines keeps its indentation.
  assert.deepEqual(at('# A\n\n    code\n'),['A','    code\n'])
  for(const text of ['','It rained.\n\n# On Rain','---\n\n# On Rain','#\n\nIt rained.','On Rain\n---\nIt rained.','> # On Rain','- # On Rain'])
    assert.equal(at(text),undefined,text)
  // More than a name stands in these. Taking the line away would lose it.
  for(const text of ['# [On Rain](https://example.com)\n','# On Rain[^1]\n\n[^1]: A note.'])assert.deepEqual(at(text),['On Rain',undefined])
  const long='rain '.repeat(60)
  assert.deepEqual(at('# '+long+'\n\nIt rained.'),[long.slice(0,250),undefined])
})

test('the page moves to the byte, with the date, kind and address of every word',()=>{
  const e=blankEntry('2026-12-30')
  write(e)
  const before=structuredClone(e),a=newArticle(),link=manuscriptLink('On Rain',a.id)
  assert.ok(link)
  beginEdit(e,new Map([[e.date,e]]))
  movePage(e,a,link,openingHeading(e.text))
  const c=first(a)
  assert.equal(c.text,before.text.slice('# On Rain\n\n'.length))
  assert.equal(e.text,link)
  const expected=copiedSource(before,'# On Rain\n\n'.length,before.text.length,c.text)
  assert.deepEqual([c.origins,c.ids],[expected.origins,expected.ids])
  assert.equal(dailyCount(e),dailyCount(before))
  // The words of the heading are the words of the link now.
  assert.deepEqual([e.pageWords,e.manuscripts?.[a.id]],[2,dailyCount(before)-2])
  assert.deepEqual(day(e),day(before))
})

test('a title of his own leaves the heading in the text and counts for nothing',()=>{
  const e=blankEntry('2026-12-30')
  write(e)
  const text=e.text,count=dailyCount(e),a=newArticle('Seven wet days'),link=manuscriptLink(a.title,a.id)
  assert.ok(link)
  movePage(e,a,link,openingHeading(text))
  assert.equal(first(a).text,text)
  assert.deepEqual([e.pageWords,dailyCount(e)],[0,count])
  assert.deepEqual(e.origins,[[0,link.length,'pasted']])
  assert.equal(e.ids,undefined)
})

test('moving a page is the same as cutting it and pasting it into a manuscript',()=>{
  for(const text of [essay,'One  two\t three\n\n[a]: https://example.com\n\n[a] and *so* on','Emoji 🐑🐑 and ça\n\n- a\n- b\n']){
    const e=blankEntry('2026-12-30')
    write(e,text)
    const other=structuredClone(e),a=newArticle(),b=structuredClone(a),link=manuscriptLink('On Rain',a.id),c=first(b)
    assert.ok(link)
    const whole=e.text,source=copiedSource(other,0,whole.length,whole)
    movePage(e,a,link)
    recordEdit(other,'',2,0,'deleteByCut',null,{start:0,end:whole.length})
    recordManuscriptEdit(other,b,c,whole,3,'insertFromPaste',whole,2,{start:0,end:0,internal:true,...source})
    assert.deepEqual([first(a).text,first(a).origins,first(a).ids,first(a).tokens,first(a).credit?.words,a.written,a.credit?.words],
      [c.text,c.origins,c.ids,c.tokens,c.credit?.words,b.written,b.credit?.words])
    assert.equal(dailyCount(e),dailyCount(other))
  }
})

test('both stores keep the day as it was and count no word twice',async t=>{
  const store=await client(),each=stores(t)
  t.after(store.discardLocal)
  await each(async name=>{
    for(const back of [3,0]){
      await store.loadAll()
      const date=shift(iso(),-back),page=store.entryFor(date)
      Object.assign(page,{goal:10,title:'Wet'})
      write(page)
      assert.deepEqual([done(page),page.activeMs>0,page.timeline.length>0],[true,true,true],String(dailyCount(page)))
      store.mark(null,page)
      assert.ok(await store.flush(),store.problem()?.message)
      if(back)await store.finishDay(page)
      await store.loadAll()
      const before=structuredClone(store.entryFor(date)),total=dailyCount(before),words=before.pageWords??0,badgesBefore=await earned(store)
      assert.equal(Boolean(before.survivors),back>0)
      const change=moved(store,store.entryFor(date))
      assert.equal(dailyCount(change.entry),total)
      await save(store,change)
      for(const reload of [false,true]){
        if(reload)await store.loadAll()
        const after=store.entryFor(date),article=store.projects.get(change.article.id)
        assert.ok(article)
        assert.equal(first(article).text,before.text.slice('# On Rain\n\n'.length))
        assert.equal(after.text,manuscriptLink('On Rain',article.id))
        assert.equal(dailyCount(after),total,`${name}, ${back} days ago`)
        assert.deepEqual(day(after),day(before))
        assert.deepEqual(after.survivors,before.survivors)
        // The words of the heading stayed on the page.
        assert.equal(article.written,words-2)
        assert.equal(article.icon,'article')
        assert.deepEqual(vocabularyWords(first(article),date,undefined,back?before.survivors:undefined).sort(),
          vocabularyWords(before,date,undefined,back?before.survivors:undefined).slice(2).sort())
      }
assert.deepEqual(await earned(store),badgesBefore)
      unique(await store.api('backup'))

      // Going on with the article counts only what is new.
      const today=store.entryFor(),article=store.projects.get(change.article.id),count=dailyCount(today)
      assert.ok(article)
      const c=first(article)
      recordManuscriptEdit(today,article,c,c.text+'Three new words ',Date.now())
      store.mark(article,today,c.id)
      assert.ok(await store.flush(),store.problem()?.message)
      await store.loadAll()
      assert.equal(dailyCount(store.entryFor()),count+3)
      assert.equal(dailyCount(store.entryFor(date)),total+(back?0:3))
      assert.equal(store.projects.get(article.id)?.written,words+1)
    }
    t.diagnostic(name+' moved a day that was over and today')
  })
})

test('putting the old page back counts nothing twice and takes nothing from the article',async t=>{
  const store=await client(),each=stores(t)
  t.after(store.discardLocal)
  await each(async name=>{
    await store.loadAll()
    const page=store.entryFor(),{date}=page
    write(page)
    store.mark(null,page)
    assert.ok(await store.flush(),store.problem()?.message)
    const whole=page.text,total=dailyCount(page),{revision=0}=page,change=moved(store,page)
    await save(store,change)
    const kept=await store.api(`entries/${date}/revisions/${revision}`),[old]=kept.entries
    assert.equal(old?.text,whole,'the history has the page')
    const restored=structuredClone(store.entryFor(date))
    beginEdit(restored,store.entries)
    restoreEntry(restored,old.text,Date.now(),old.origins,old.ids,store.projects.values())
    store.stage(restored,undefined,undefined,undefined,true)
    assert.ok(await store.flush(true),store.problem()?.message)
    const before=structuredClone(store.projects.get(change.article.id))
    await store.loadAll()
    const after=store.entryFor(date),article=store.projects.get(change.article.id)
    assert.ok(article && before)
    assert.equal(after.text,whole)
    assert.equal(dailyCount(after),total,name)
    assert.equal(after.peakWords,total)
    assert.equal(after.timeline.at(-1)?.[1],total,'the pace chart has no peak of words counted twice')
    assert.deepEqual([first(article).text,first(article).ids,article.written],[first(before).text,first(before).ids,total-2])
    unique(await store.api('backup'))

    await store.finishDay(after)
    await store.loadAll()
    assert.equal(dailyCount(store.entryFor(date)),total)
  })
})

test('a copy made on the page still counts in the article once the first one is deleted',async t=>{
  const store=await client(),each=stores(t),line='One two three four five six seven.'
  t.after(store.discardLocal)
  await each(async name=>{
    await store.loadAll()
    const page=store.entryFor(),{date}=page,now=Date.now()
    beginEdit(page,store.entries)
    type(page,line,now-9e5)
    const source=copiedSource(page,0,line.length,line)
    type(page,'\n\n',now-8e5)
    recordEdit(page,page.text+line,now-7e5,0,'insertFromPaste',line,{start:line.length+2,end:line.length+2,internal:true,...source})
    store.mark(null,page)
    assert.ok(await store.flush(),store.problem()?.message)
    assert.equal(dailyCount(page),7)
    const change=moved(store,page)
    await save(store,change)
    await store.loadAll()
    const today=store.entryFor(date),article=store.projects.get(change.article.id)
    assert.ok(article)
    beginEdit(today,store.entries)
    recordManuscriptEdit(today,article,first(article),line,now,'deleteContentBackward',null,0,{start:0,end:line.length+2})
    store.mark(article,today,first(article).id)
    assert.ok(await store.flush(),store.problem()?.message)
    await store.loadAll()
    assert.equal(dailyCount(store.entryFor(date)),7,name)
    unique(await store.api('backup'))
  })
})

test('a page that changed elsewhere is a conflict, and neither half is saved',async t=>{
  const store=await client(),other=await client('?other='+crypto.randomUUID()),each=stores(t)
  t.after(store.discardLocal)
  await each(async()=>{
    await store.loadAll()
    const page=store.entryFor()
    write(page)
    store.mark(null,page)
    assert.ok(await store.flush(),store.problem()?.message)
    const change=moved(store,page)
    await other.loadAll()
    const theirs=other.entryFor()
    recordEdit(theirs,theirs.text+' More.',Date.now())
    other.mark(null,theirs)
    assert.ok(await other.flush(),other.problem()?.message)
    store.stage(change.article,change.entry,[first(change.article).id],undefined,true)
    assert.equal(await store.flush(true),false)
    assert.ok(store.canReopen())
    const backup=await store.api('backup')
    assert.equal(backup.entries.find(e=>e.date===page.date)?.text,theirs.text)
    assert.ok(!backup.projects.some(p=>p.id===change.article.id))
    store.discardLocal()
  })
})

test('a lost reply saves the move once',async t=>{
  const store=await client(),each=stores(t)
  t.after(store.discardLocal)
  await each(async()=>{
    await store.loadAll()
    const page=store.entryFor()
    write(page)
    store.mark(null,page)
    assert.ok(await store.flush(),store.problem()?.message)
    const total=dailyCount(page),change=moved(store,page),send=fetch
    globalThis.fetch=async(...args)=>{
      assert.ok((await send(...args)).ok)
      throw Error('Lost reply')
    }
    store.stage(change.article,change.entry,[first(change.article).id],undefined,true)
    assert.equal(await store.flush(true),false)
    globalThis.fetch=send
    assert.ok(await store.flush(true),store.problem()?.message)
    await store.loadAll()
    assert.equal(dailyCount(store.entryFor()),total)
    assert.equal(store.projects.get(change.article.id)?.revision,1)
  })
})

test('pages from before word credit, imports and Windows line endings move too',async t=>{
  const store=await client(),each=stores(t)
  t.after(store.discardLocal)
  await each(async()=>{
    for(const [i,prepare] of [
      (e:Entry)=>{e.text='# On Rain\r\n\r\nIt rained.\r\nAgain.\r\n';recordImport(e)},
      (e:Entry)=>{e.text='# On Rain\n\nIt rained.\nAgain.\n';e.origins=[[0,e.text.length,'legacy']];e.floor=6},
      // Its last words were taken out in another window, after the last point of the pace chart.
      (e:Entry)=>{const at=new Date(e.date+'T10:00').getTime();Object.assign(e,{text:'# On Rain\n\nIt rained.\nAgain.\n',peakWords:9,startedAt:at,timeline:[[at,5],[at+6e5,9]]})},
    ].entries()){
      await store.loadAll()
      const date=shift(iso(),-5-i),page={...blankEntry(date),goal:5}
      prepare(page)
      await store.importWriting({entries:[page],projects:[]} as Parameters<Store['importWriting']>[0],()=>{})
      await store.loadAll()
      const before=structuredClone(store.entryFor(date)),change=moved(store,store.entryFor(date))
      await save(store,change)
      await store.loadAll()
      const article=store.projects.get(change.article.id),after=store.entryFor(date)
      assert.ok(article)
      assert.equal(first(article).text,before.text.slice(before.text.indexOf('It rained')))
      assert.equal(countWords(first(article).text),3)
      assert.deepEqual([dailyCount(after),done(after),after.floor],[dailyCount(before),done(before),before.floor])
      assert.deepEqual(after.timeline,before.timeline)
    }
  })
})
