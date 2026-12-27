import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {renderBadges,savedBadges} from '../src/badges.ts'
import {blankEntry,recordEdit,shift} from '../src/journal.ts'
import type {DayDraft,Project} from '../src/types.ts'

Object.defineProperty(globalThis,'Event',{value:window.Event,configurable:true})
const journalId=crypto.randomUUID()
async function openJournal(){
  const {loadAll}=await import('../src/store.ts')
  const fetch=globalThis.fetch
  Object.defineProperty(globalThis,'location',{value:new URL('wordhoard://app/'),configurable:true})
  globalThis.fetch=async()=>Response.json({app:'wordhoard',journalId,entries:[],projects:[]})
  try{await loadAll()}finally{
    globalThis.fetch=fetch
    Reflect.deleteProperty(globalThis,'location')
  }
}

test('the collection and earned cards use the saved week start, fifth sheet and no quotes',async t=>{
  document.body.innerHTML='<main></main><dialog id="modal"></dialog>'
  const root=document.querySelector('main')
  assert.ok(root)
  const today='2026-02-01'
  const page=blankEntry(today)
  recordEdit(page,Array.from({length:30000},(_,i)=>'secret'+i).join(' '),1)
  page.timeline=[]
  delete page.sessionTimeline
  const days=new Map([[today,page]])
  const projects=new Map<string,Project>(), drafts:DayDraft[]=[]
  // Sunday then Monday are in different weeks only for a Monday start.
  for(const [i,offset] of [0,1,8,15].entries()){
    const date=shift('2026-01-04',offset), id=String(i)
    days.set(date,{...blankEntry(date),projectWords:1000})
    projects.set(id,{id,kind:'story',archived:false,revision:1,updatedAt:1,title:'',chapters:[]})
    drafts.push({date,projectId:id,chapterId:'c',title:'',projectTitle:'',text:'',updatedAt:1,projectWords:1000})
  }
  let reads=0
  const fetch=globalThis.fetch
  t.after(()=>{globalThis.fetch=fetch;Reflect.deleteProperty(globalThis,'localStorage')})
  globalThis.fetch=async (path,init)=>{
    if(path==='/api/badges')return Response.json(JSON.parse(String(init?.body)))
    assert.equal(path,'/api/day-drafts')
    reads++
    return Response.json({dayDrafts:drafts})
  }
  Object.defineProperty(globalThis,'localStorage',{value:window.localStorage,configurable:true})
  const earned=()=>[...root.querySelectorAll('.earned h3')].map(h=>h.textContent)
  localStorage.setItem('ink:weekStart','0')
  await renderBadges(root,days,projects,today)
  assert.equal(root.querySelectorAll('.badge').length,68)
  assert.equal(root.querySelectorAll('.badge .art.fifth').length,4)
  assert.equal(earned().includes('Weaverbird'),false)
  localStorage.setItem('ink:weekStart','1')
  await renderBadges(root,days,projects,today)
  assert.ok(earned().includes('Weaverbird'))
  localStorage.setItem('ink:weekStart','0')
  await renderBadges(root,days,projects,today)
  assert.equal(reads,1)
  assert.ok(earned().includes('Weaverbird')) // Already earned before changing the week start.
  root.querySelector<HTMLButtonElement>('[data-filter="1"]')?.click()
  assert.equal(root.querySelectorAll('.badge:not(.earned)').length,0)
  assert.ok(earned().includes('Unlocked'))
  assert.doesNotMatch(root.textContent,/secret/i)
})

test('the exported page and image align the heatmap to the saved first weekday',async t=>{
  document.body.innerHTML='<dialog id="modal"></dialog>'
  const {shareProfile}=await import('../src/share.ts')
  const {badgeStats}=await import('../src/badges.ts')
  const {modal}=await import('../src/ui.ts')
  document.body.append(modal)
  function stub(target:object,key:string,value:unknown){
    const old=Object.getOwnPropertyDescriptor(target,key)
    Object.defineProperty(target,key,{value,configurable:true})
    t.after(()=>{if(old)Object.defineProperty(target,key,old);else Reflect.deleteProperty(target,key)})
  }
  stub(globalThis,'localStorage',window.localStorage)
  stub(globalThis,'getComputedStyle',window.getComputedStyle.bind(window))
  stub(document,'fonts',{ready:Promise.resolve()})
  t.after(()=>{modal.close();window.localStorage.clear()})
  const labels:string[]=[],tiles:number[]=[]
  const proto=window.HTMLCanvasElement.prototype
  stub(proto,'getContext',()=>({
    fillRect(){},strokeRect(){},beginPath(){},fill(){},
    fillText(text:string){labels.push(text)},roundRect(x:number){tiles.push(x)}
  }))
  stub(proto,'toBlob',(send:BlobCallback)=>send(new Blob()))
  stub(window.HTMLAnchorElement.prototype,'click',()=>{})
  const files:Blob[]=[]
  stub(URL,'createObjectURL',(file:Blob)=>{files.push(file);return 'blob:local'})
  t.mock.timers.enable({apis:['setTimeout']})
  // January 1, 2026 is a Thursday.
  localStorage.setItem('ink:weekStart','4')
  shareProfile(badgeStats([],[],'2026-01-01'))
  for(const format of ['page','image']){
    const button=modal.querySelector<HTMLButtonElement>('[data-format="'+format+'"]')
    assert.ok(button?.onclick)
    await button.onclick(new window.PointerEvent('click'))
  }
  const html=await files[0]?.text()??''
  assert.match(html,/Thursday first/)
  assert.match(html,/grid-column:1"[^>]+2026-01-01/)
  assert.ok(labels.includes('Thursday first'))
  assert.equal(tiles[0],72)
})

test('the app counts vocabulary from a dated draft even without a live manuscript',async t=>{
  document.body.innerHTML='<dialog id="modal"></dialog>'
  const date='2026-03-01'
  const days=new Map([[date,{...blankEntry(date),projectWords:2}]])
  const draft:DayDraft={date,projectId:'missing',projectTitle:'',chapterId:'c',title:'',
    text:'rain snow',origins:[[0,9,'typed',date]],chapterWords:2,projectWords:2,updatedAt:1}
  const fetch=globalThis.fetch
  t.after(()=>{globalThis.fetch=fetch})
  globalThis.fetch=async (path,init)=>path==='/api/badges'?Response.json(JSON.parse(String(init?.body))):
    Response.json({dayDrafts:[draft]})
  const {badges}=await savedBadges(days,new Map(),date)
  assert.equal(badges.find(b=>b.id===54)?.value,2)
})

test('celebrations migrate unchanged plates only and a new Rowan earns its own date once', async t=>{
  document.body.innerHTML='<dialog id="modal"></dialog>'
  const date='2026-07-01'
  const days=new Map([[date,{...blankEntry(date),projectWords:500000}]])
  const projects=new Map<string,Project>()
  const records:Record<string,string>={}
  const fetch=globalThis.fetch
  Object.defineProperty(globalThis,'localStorage',{value:window.localStorage,configurable:true})
  t.after(()=>{globalThis.fetch=fetch;localStorage.clear();Reflect.deleteProperty(globalThis,'localStorage')})
  globalThis.fetch=async (path,init)=>{
    if(path==='/api/day-drafts')return Response.json({dayDrafts:[]})
    assert.equal(path,'/api/badges')
    Object.assign(records,JSON.parse(String(init?.body)).earned)
    return Response.json({earned:records})
  }
  localStorage.setItem('wordhoard:badges-seen',JSON.stringify([0,1,2,5,20,21,23,31,34,40,43,44,54]))
  const {seenBadges,claimBadges}=await import('../src/badge-records.ts')
  // An unverified tab must not silently convert the old list to awards.
  await savedBadges(new Map(),new Map(),date)
  assert.deepEqual(records,{})
  await openJournal()
  await claimBadges(date)
  const {badges}=await savedBadges(days,projects,date)
  assert.equal(new Set(badges.map(b=>b.key)).size,68)
  const known=seenBadges(badges)
  for(const b of badges)assert.equal(known?.has(b.key),[0,1,2].includes(b.id),b.name)
  assert.equal(records.rowan,date)
  assert.equal(records.baobab,undefined)
  assert.equal(records.robin,date)
  days.clear()
  const recount=await savedBadges(days,projects,'2026-08-01')
  assert.equal(recount.badges.find(b=>b.key==='rowan')?.earnedOn,date)
  assert.equal(recount.badges.find(b=>b.key==='robin')?.earned,true)
  assert.equal(recount.badges.find(b=>b.id===5)?.earned,false)
})

test('a former Bear holder sees Rowan once even if a recount precedes the celebration',async t=>{
  document.body.innerHTML='<dialog id="modal"></dialog>'
  await openJournal()
  const {watchBadges}=await import('../src/celebrate.ts')
  const {earned,SavedRevision}=await import('../src/store.ts')
  for(const key of Object.keys(earned))delete earned[key]
  const today='2026-12-01',day={...blankEntry(today),projectWords:499999}
  const entries=new Map([[today,day]]),projects=new Map<string,Project>()
  const fetch=globalThis.fetch
  Object.defineProperty(globalThis,'localStorage',{value:window.localStorage,configurable:true})
  Object.defineProperty(globalThis,'requestAnimationFrame',{value:()=>0,configurable:true})
  t.after(()=>{
    globalThis.fetch=fetch
    localStorage.clear()
    Reflect.deleteProperty(globalThis,'localStorage')
    Reflect.deleteProperty(globalThis,'requestAnimationFrame')
  })
  globalThis.fetch=async (path,init)=>path==='/api/badges'?Response.json(JSON.parse(String(init?.body))):
    Response.json({dayDrafts:[]})
  const {badgeStats}=await import('../src/badges.ts')
  const saved=badgeStats(entries,projects,today).badges.filter(b=>b.earned && b.key!=='rowan').map(b=>b.key)
  const key='wordhoard:badges-seen:'+journalId
  localStorage.setItem(key,JSON.stringify([...saved,23]))
  t.mock.timers.enable({apis:['setTimeout']})
  const flush=watchBadges(()=>({entries,projects,today}),()=>{})
  const save=async(words:number)=>{
    day.projectWords=words
    day.revision++
    window.dispatchEvent(new SavedRevision({...day},null))
    await flush()
  }
  await flush()
  assert.equal(earned.rowan,undefined)
  await save(500000)
  assert.equal(earned.rowan,today)
  assert.ok(!document.querySelector('.earned-card'))
  t.mock.timers.tick(1000)
  await save(0)
  t.mock.timers.tick(1500)
  assert.ok(!document.querySelector('.earned-card'))
  // On an iPhone it waits until Settings is closed.
  const {host}=await import('../src/host.ts'), platform=host.platform
  document.body.insertAdjacentHTML('beforeend','<main class="settings"></main>')
  host.platform='ios'
  t.mock.timers.tick(1000)
  t.mock.timers.tick(2500)
  assert.ok(!document.querySelector('.earned-card'))
  document.querySelector('main.settings')?.remove()
  t.mock.timers.tick(2500)
  host.platform=platform
  const card=document.querySelector('.earned-card')
  assert.equal(card?.querySelector('h2')?.textContent,'Rowan')
  assert.deepEqual(JSON.parse(localStorage.getItem(key)??'[]').sort(),[...saved,'rowan'].sort())
  card?.remove()
  await save(0)
  t.mock.timers.tick(2500)
  assert.ok(!document.querySelector('.earned-card'))
})

test('retrying an earned-date save after a cut preserves the first crossing',async t=>{
  document.body.innerHTML='<dialog id="modal"></dialog>'
  const date='2026-10-03', day={...blankEntry(date),projectWords:2000000}
  const days=new Map([[date,day]]), projects=new Map<string,Project>()
  const fetch=globalThis.fetch
  t.after(()=>{globalThis.fetch=fetch})
  let offline=true
  globalThis.fetch=async (path,init)=>{
    if(path==='/api/day-drafts')return Response.json({dayDrafts:[]})
    if(offline)throw Error('Offline')
    return Response.json(JSON.parse(String(init?.body)))
  }
  await assert.rejects(savedBadges(days,projects,date),/Offline/)
  days.clear()
  offline=false
  const result=await savedBadges(days,projects,'2026-10-04')
  assert.equal(result.badges.find(b=>b.key==='giant-sequoia')?.earnedOn,date)
})

test('a fox earned through a long pause goes on the next start, stays gone after a restore and can be earned again',async t=>{
  document.body.innerHTML='<dialog id="modal"></dialog>'
  await openJournal()
  const {watchBadges}=await import('../src/celebrate.ts')
  const {earned,SavedRevision}=await import('../src/store.ts')
  const {badgeStats}=await import('../src/badges.ts')
  const {createSessions}=await import('../src/sessions.ts')
  const fetch=globalThis.fetch
  Object.defineProperty(globalThis,'localStorage',{value:window.localStorage,configurable:true})
  Object.defineProperty(globalThis,'requestAnimationFrame',{value:()=>0,configurable:true})
  t.after(()=>{
    globalThis.fetch=fetch
    localStorage.clear()
    for(const key of Object.keys(earned))delete earned[key]
    Reflect.deleteProperty(globalThis,'localStorage')
    Reflect.deleteProperty(globalThis,'requestAnimationFrame')
  })
  // The store keeps every record it was ever given, as it does on disk.
  let records:Record<string,string>={}
  globalThis.fetch=async (path,init)=>{
    if(path!=='/api/badges')return Response.json({dayDrafts:[]})
    records={...JSON.parse(String(init?.body)).earned,...records}
    return Response.json({earned:records})
  }
  t.mock.timers.enable({apis:['setTimeout']})

  const pause=60*60000, noon=(date:string)=>Date.parse(date+'T12:00:00')
  // 800 words with 200 of them typed twice, an hour away, then 200 more.
  function falseFox(date:string){
    const day=blankEntry(date), at=noon(date)
    recordEdit(day,'word '.repeat(800),at)
    recordEdit(day,'word '.repeat(600),at+60000,at,'deleteWordBackward')
    recordEdit(day,'word '.repeat(800),at+120000,at+60000)
    recordEdit(day,'word '.repeat(1000),at+pause,at+120000)
    return day
  }
  function trueFox(date:string){
    const day=blankEntry(date), at=noon(date)
    for(const n of [1,2,3,4])recordEdit(day,'word '.repeat(n*250),at+n*60000)
    return day
  }
  const unproven=(date:string)=>({...blankEntry(date),projectWords:1200})
  const old='2026-12-01'

  async function start(days:ReturnType<typeof blankEntry>[],date:string,saved:Record<string,string>){
    for(const key of Object.keys(earned))delete earned[key]
    records=saved
    Object.assign(earned,saved)
    document.querySelector('.earned-card')?.remove()
    localStorage.clear()
    const entries=new Map(days.map(e=>[e.date,e])), projects=new Map<string,Project>()
    const others=badgeStats(entries,projects,date).badges.filter(b=>b.earned && b.id!==5).map(b=>b.key)
    localStorage.setItem('wordhoard:badges-seen:'+journalId,JSON.stringify([...others,'still-as-a-fox']))
    let today=date
    const flush=watchBadges(()=>({entries,projects,today}),()=>{})
    await flush()
    const fox=async()=>(await savedBadges(entries,projects,today)).badges.find(b=>b.id===5)
    return {fox,entries,async write(day:ReturnType<typeof blankEntry>){
      today=day.date
      entries.set(day.date,day)
      window.dispatchEvent(new SavedRevision({...day,revision:++day.revision},null))
      await flush()
      t.mock.timers.tick(2500)
    }}
  }
  const card=()=>document.querySelector('.earned-card h2')?.textContent

  const first=falseFox(old)
  assert.equal(createSessions()(first,1000).sitting,800)
  const simon=await start([first],old,{'still-as-a-fox':old,hatchling:old})
  assert.equal((await simon.fox())?.earned,false)
  assert.equal((await simon.fox())?.value,800)
  assert.equal(earned.hatchling,old)
  assert.equal(records['still-as-a-fox'],old,'an older app still finds its own record')
  // Restoring a backup puts the old record back under its old name.
  Object.assign(earned,{'still-as-a-fox':old})
  assert.equal((await simon.fox())?.earned,false)
  await simon.write(trueFox('2026-12-05'))
  assert.equal((await simon.fox())?.earnedOn,'2026-12-05')
  assert.equal(card(),'Still as a fox')

  // A proven award keeps its first date without another celebration.
  const proven=await start([trueFox(old)],'2026-12-06',{'still-as-a-fox':'2026-12-02'})
  assert.equal((await proven.fox())?.earnedOn,'2026-12-02')
  t.mock.timers.tick(2500)
  assert.equal(card(),undefined)

  // A day without samples can't show how it was written.
  const lost=await start([unproven(old)],'2026-12-06',{'still-as-a-fox':old})
  assert.equal((await lost.fox())?.earned,false)
})
