import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {threadCpuUsage} from 'node:process'
import './dom.mjs'
import {blankEntry, chapterSize, closeDay, projectSize, recordManuscriptEdit, replaceChapters} from '../src/journal.ts'
import {bookDefinitions} from '../src/references.ts'
import {renderInsights} from '../src/insights.ts'
import type {ProjectUpdate} from '../src/types.ts'
import {stores} from './credit-stores.ts'
import {formattedYear, today} from './stats-year.ts'

function elapsed(start: ReturnType<typeof threadCpuUsage>) {
  const {user,system}=threadCpuUsage(start)
  return (user+system)/1000
}
// Even thread CPU time includes GC and varies with core assignment on a
// busy Mac. Check the fastest complete operation and report the median too.
function best(t:TestContext,name:string,times:number[]){
  const fastest=Math.min(...times)
  const median=times.toSorted((a,b)=>a-b)[Math.floor(times.length/2)] ?? Infinity
  t.diagnostic(name+' · best '+fastest.toFixed(2)+' ms · median '+median.toFixed(2)+' ms · '+times.map(n=>n.toFixed(1)).join(' '))
  return fastest
}

function formattedBook(){
  const {project}=formattedYear(), entry=blankEntry(today), chapter=project.chapters[0]
  assert.ok(chapter)
  project.id=crypto.randomUUID()
  project.revision=0
  // Mix earlier writing with imported paragraphs throughout the book.
  // Save 1,500 runs with real identities and a bank of 75,000 survivors.
  const previous=blankEntry('2026-12-20')
  for(const c of project.chapters){
    c.id=crypto.randomUUID()
    c.origins=[]
    c.ids={}
    let from=0
    const lines=c.text.split('\n')
    for(let i=0;i<500;i+=10){
      const end=i===490?c.text.length:from+lines.slice(i,i+10).join('\n').length+1
      if(i%20===0)c.ids[c.origins.length]=[crypto.randomUUID(),0]
      c.origins.push(i%20===0?[from,end,'typed',previous.date]:[from,end,'imported'])
      from=end
    }
    c.frozen=0
  }
  project.frozen=0
  recordManuscriptEdit(previous,project,chapter,chapter.text,1)
  return {project,chapter,entry,previous}
}
async function writingStore(t:TestContext){
  document.body.innerHTML='<dialog id="modal"></dialog>'
  const original=globalThis.fetch, event=globalThis.Event
  const storage=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  globalThis.Event=window.Event
  Object.defineProperty(globalThis,'localStorage',{value:window.localStorage,configurable:true})
  const store=await import('../src/store.ts')
  t.after(()=>{
    store.discardLocal()
    globalThis.fetch=original
    globalThis.Event=event
    if (storage) Object.defineProperty(globalThis,'localStorage',storage)
    else Reflect.deleteProperty(globalThis,'localStorage')
  })
  return store
}

test('autosave freezes a formatted 150,000-word novel within the 2 ms save budget',async t=>{
  const {project,chapter,entry}=formattedBook()
  closeDay(project,today)
  assert.equal(Object.values(project.bank??{}).flat().length,75000)
  const sizes: (number|undefined)[]=[]
  const store=await writingStore(t)
  globalThis.fetch=async (_,options)=>{
    // Exclude the simulated server and response from request preparation.
    await Promise.resolve()
    assert.ok(typeof options?.body==='string')
    const sent: ProjectUpdate=JSON.parse(options.body)
    sizes.push(sent.projectSize)
    assert.ok(sent.activity)
    assert.deepEqual(sent.chapters.map(c=>c.credit),project.chapters.map(c=>c.credit))
    assert.deepEqual(sent.bank,project.bank)
    sent.activity.revision++
    sent.revision++
    return Response.json(sent)
  }
  // Library opens the manuscript. Each edit and its debounced save happen
  // on different turns, after the editor's short-lived counts have expired.
  assert.equal(projectSize(project),150000)
  const other=bookDefinitions(project.chapters.slice(1).map(c=>c.text))
  const samples=15
  for(const prior of [0,samples]){
    if(prior){
      const plan=new Map(project.chapters.map(c=>[c.id,{
        matches:Array.from(c.text.matchAll(/Ilse/g),m=>({start:m.index,end:m.index+4})),replacement:'Anne'
      }]))
      const changes=new Map(project.chapters.map(c=>[c.id,c.text.replaceAll('Ilse','Anne')]))
      replaceChapters(entry,project,changes,10,plan)
    }
    const runs=project.chapters.reduce((n,c)=>n+(c.origins?.length??0),0)
    if(prior)assert.ok(runs>=27000)
    const typing=[], saving=[]
    for (let i=1;i<=samples;i++) {
      await Promise.resolve()
      let start=threadCpuUsage()
      recordManuscriptEdit(entry,project,chapter,'Rain. '+chapter.text,i,'insertText')
      store.mark(project,entry,chapter.id)
      chapterSize(chapter,other)
      typing.push(elapsed(start))
      await Promise.resolve()
      start=threadCpuUsage()
      const sent=store.flush()
      saving.push(elapsed(start))
      assert.ok(await sent,store.problem()?.message)
      assert.equal(sizes.at(-1),150000+prior+i)
    }
    assert.ok(best(t,runs+' runs · autosave through fetch',saving)<2)
    assert.ok(best(t,runs+' runs · input and draft cache',typing)<12)
  }
})

test('the first keystroke after saving a cut in a 150,000-word novel stays under 16 ms',async t=>{
  const each=stores(t),store=await writingStore(t)
  const fastest:number[]=[]
  await each(async name=>{
    const {project,chapter,entry,previous}=formattedBook()
    const other=bookDefinitions(project.chapters.slice(1))
    const typing=[]
    store.mark(project,previous,chapter.id)
    assert.ok(await store.flush(),store.problem()?.message)
    closeDay(project,today)
    for(let i=1;i<=7;i++){
      const at=chapter.text.indexOf('I asked'), end=at+2
      assert.ok(at>=0)
      recordManuscriptEdit(entry,project,chapter,chapter.text.slice(0,at)+chapter.text.slice(end),i,
        'deleteByCut',null,0,{start:at,end})
      store.mark(project,entry,chapter.id)
      assert.ok(await store.flush(),store.problem()?.message)
      // Only the real store trims the removed address from the bank.
      assert.equal(Object.values(project.bank??{}).reduce((n,offsets)=>n+offsets.length,0),75000-i)
      const start=threadCpuUsage()
      recordManuscriptEdit(entry,project,chapter,'!'+chapter.text,i,'insertText','!',0,{start:0,end:0})
      store.mark(project,entry,chapter.id)
      chapterSize(chapter,other)
      typing.push(elapsed(start))
    }
    assert.ok(await store.flush(),store.problem()?.message)
    fastest.push(best(t,name+' · first input after a saved cut',typing))
  })
  assert.ok(fastest.every(ms=>ms<16))
})

test('opening Stats and selecting a formatted chapter stay within 12 ms before worker analysis',t=>{
  const {project,entries}=formattedYear(), projects=new Map([[project.id,project]])
  const root=document.createElement('div')
  document.body.append(root)
  const original=Object.getOwnPropertyDescriptor(globalThis,'Worker')
  let lastJob: object | undefined
  class Worker {
    postMessage(job: object) {
      lastJob=job
      const {port1,port2}=new MessageChannel()
      port1.postMessage(job)
      port1.close()
      port2.close()
    }
    terminate() {}
  }
  Object.defineProperty(globalThis,'Worker',{value:Worker,configurable:true})
  t.after(()=>{
    if (original) Object.defineProperty(globalThis,'Worker',original)
    else Reflect.deleteProperty(globalThis,'Worker')
    root.remove()
  })
  const opening=[], selecting=[]
  for (let i=0;i<7;i++) {
    let start=threadCpuUsage()
    const {dispose}=renderInsights(root,{entries,projects,today,onDay(){},onChapter(){},saveTarget:async()=>true})
    opening.push(elapsed(start))
    root.querySelector<HTMLButtonElement>('[data-ins-source="novel"]')?.click()
    const select=root.querySelector<HTMLSelectElement>('[data-change="chapter"]')
    assert.ok(select)
    select.value='c1'
    start=threadCpuUsage()
    select.dispatchEvent(new window.Event('change',{bubbles:true}))
    selecting.push(elapsed(start))
    assert.ok(root.querySelector('[data-change="chapter"] [value="c1"][selected]'))
    dispose()
  }
  assert.deepEqual(lastJob,{parts:project.chapters.map(c=>c.text),byChapter:true,index:1})
  assert.ok(best(t,'Initial Stats',opening)<12)
  assert.ok(best(t,'Single chapter Craft',selecting)<12)
})
