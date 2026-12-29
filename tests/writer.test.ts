// Drive app.ts through the same input, click and submit handlers as the UI.
// Only the DOM surface used by the writer is needed; the store and editor are real.
import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import {badgeWritten,blankEntry,closeEntry,dailyCount,iso,placeholder,shift} from '../src/journal.ts'
import {prepareScript,prepareSubmission} from '../src/docx.ts'
import {exportPassage,markedChapters} from '../src/scenes.ts'
import {readFountain} from '../src/script.ts'
import {parseFile,parseProjects} from '../src/transfer.ts'
import type {Entry,ImportBatch,Project,ProjectUpdate} from '../src/types.ts'
import purify from '../src/vendor/purify.es.mts'

class Control extends EventTarget {
  isConnected=true
  dataset: Record<string,string>={}
  id=''
  value=''
  children: Control[]=[]
  declare readOnly:boolean
  declare contentEditable:string
  declare selectionStart:number
  declare selectionEnd:number
  declare undo:()=>void
  declare redo:()=>void
  declare insertText:(text:string)=>void
  declare setSelectionRange:(start:number,end?:number)=>void
  private html=''
  status?: Control
  get innerHTML(){return this.html}
  set innerHTML(html:string){
    this.html=html
    if(this.status)this.status.textContent=''
  }
  set textContent(text:string){this.innerHTML=text}
  get textContent(){return this.innerHTML}
  open=false
  classList={toggle(){},contains(){return false},add(){},remove(){}}
  style={setProperty(){}}
  setAttribute(){}
  removeAttribute(){}
  querySelector(selector:string):Control|null{
    if(selector==='.recovery .primary' && !this.innerHTML.includes('class="recovery"'))return null
    return selector==='.modal-body'?formBody:new Control()
  }
  disabled=false
  inert=false
  querySelectorAll(){return []}
  getBoundingClientRect(){return {top:0}}
  closest(selector:string){return selector==='button'?this:null}
  parentElement:Control|null=null
  firstElementChild:Control|null=null
  nextElementSibling:Control|null=null
  replaceChildren(){}
  insertBefore(){}
  contains(){return false}
  insertAdjacentHTML(){}
  click(){}
  focus(){}
  select(){}
  remove(){}
  showModal(){this.open=true}
  onclose?:()=>void
  close(){
    if(!this.open)return
    this.open=false
    this.onclose?.()
  }
}

const modal=new Control(), formBody=new Control(), textChoice=Object.assign(new Control(),{onclick(){}})
const journalId=crypto.randomUUID()
const opening='Opening words.\n\n'
const tick=()=>new Promise(resolve=>setTimeout(resolve,0))
async function writer(t:TestContext,startup?:'link'|'retry'|'replacement'){
  modal.onclose=undefined
  modal.close()
  modal.addEventListener=(type,listener,options)=>{
    EventTarget.prototype.addEventListener.call(modal,type,listener,options)
    if(type==='close')t.after(()=>modal.removeEventListener(type,listener,options))
  }
  delete modal.dataset.saving
  const day={...blankEntry(iso()),text:'Private journal',revision:1}
  const chapter={id:crypto.randomUUID(),title:'One',text:opening+'Last words.',written:4}
  const book: Project={id:crypto.randomUUID(),title:'Story',kind:'book',archived:false,chapters:[chapter],revision:2,updatedAt:2,written:4}
  const old:Project={...book,revision:1,chapters:[{...chapter,text:'Old version'}]}
  const books=new Map([[book.id,book]]), days=new Map([[day.date,day]])
  const state={
    journalId, rejected:0, reject:false, offline:startup==='retry', loseReply:false, pause:Promise.resolve(), backupWarning:'', readOnly:false, newer:false, damagedDraft:false,
    settingsPause:Promise.resolve(), draftPause:Promise.resolve(), goal:750, failGoal:false, interruptAt:0, concurrentText:'',
    badgePause:Promise.resolve(), badgeOffline:false, earned:{} as Record<string,string>,
    storageFull:false, rejectImport:false, commit:undefined as (()=>void)|undefined, lateCommitted:false,
    backup:undefined as Blob|undefined,writes:[] as string[], drafts:new Map<string,string>(), imports:0, failRefresh:false, delayCommit:false,
  }
  const title=new Control(), goal=new Control(), doc=new Control(), status=new Control(), saved=new Control()
  modal.status=status
  const mast=Object.assign(new Control(),{hidden:true})
  formBody.inert=false
  const staged=new Map<string,ImportBatch>()
  const released=Promise.withResolvers<void>()
  const file=Object.assign(new Control(),{isConnected:true,files:[] as File[],onchange:async()=>{}})
  const source=Object.assign(new Control(),{files:[] as File[]})
  const progress=new Control(), results=new Control(), toast=new Control(), prompts=new Control()
  let editor=new Control()
  // Only a manuscript's page wraps its editor, along with the pinned prompt.
  const append=(...items:Control[])=>{
    for(const el of items)if(el.id==='editor')editor=Object.assign(el,{caretRect:()=>({top:0,bottom:0})})
  }
  const main=Object.assign(new Control(),{append})
  const document=Object.assign(doc,{
    documentElement:new Control(),body:new Control(),fonts:{ready:Promise.resolve()},
    createElement:()=>Object.assign(new Control(),{append,content:new Control()}),createDocumentFragment:()=>({append(){}}),getSelection:()=>null,
    querySelector(selector:string){
      if(selector==='[data-action="reopen"]' && !main.innerHTML.includes('data-action="reopen"'))return null
      if(selector==='#mast')return mast
      if(selector==='#save')return saved
      if(selector==='#toast')return toast
      if(selector==='#tool-prompt-list')return prompts
      if(selector==='#source')return source
      if(selector==='#export-txt' || selector==='#export-md')return textChoice
      return selector==='#results'?results:selector==='#goal'?goal:selector==='#change-status'?status:selector==='#file'?file:selector==='#import-result'?progress:selector==='#main'?main:selector==='#modal'?modal:selector==='#title'?title:
        selector==='#editor'?(editor.id?editor:null):new Control()
    },
  })
  const routes:{route:string}[]=[]
  const push=(state:{route:string})=>routes.push(state)
  const window=Object.assign(new EventTarget(),{history:{replaceState:push,pushState:push},scrollTo(){}})
  const pop=(index:number)=>window.dispatchEvent(Object.assign(new Event('popstate'),{state:routes[index]}))
  class EditEvent extends Event {
    constructor(type:string,init:InputEventInit){super(type,init);Object.assign(this,{inputType:init.inputType,data:init.data})}
  }
  // Explicit flushes and event-loop turns drive these tests. Don't leave
  // toast, autosave or Blob cleanup timers running after removing the DOM.
  const runLater=setTimeout
  const location=new URL(startup==='link'?'http://127.0.0.1:7590/':'wordhoard://app/')
  let key=crypto.randomUUID().replaceAll('-','').repeat(2)
  const replies:object[]=[]
  class Channel {
    onmessage?:(event:MessageEvent)=>void
    constructor(name:string){if(name==='wordhoard-launch')channel=this}
    postMessage(message:object){replies.push(message)}
    close(){}
  }
  let channel:Channel|undefined
  if(startup==='link')Object.assign(window,{BroadcastChannel:Channel})
  const sendKey=(key:string)=>channel?.onmessage?.(new MessageEvent('message',{data:{type:'launch',id:'new-tab',key}}))
  const overrides={
    setTimeout:(fn:()=>void,ms:number)=>ms?0:runLater(fn,0),
    localStorage:{
      getItem(key:string){return Object.getOwnPropertyDescriptor(this,key)?.value??null},
      setItem(key:string,value:string){
        if(state.storageFull)throw Error('Full')
        Object.defineProperty(this,key,{value,enumerable:true,configurable:true})
      },
      removeItem(key:string){Reflect.deleteProperty(this,key)},
    },
    document,window,FormData:class {get(){return 'book'}},InputEvent:EditEvent,Element:Control,HTMLFormElement:Control,location,
    history:{replaceState(){location.hash=''}},
    URL:{createObjectURL(blob:Blob){state.backup=blob;return 'blob:backup'},revokeObjectURL(){}},
    scrollY:0,innerHeight:800,matchMedia:()=>({matches:false}),getComputedStyle:()=>({paddingBottom:'0'}),requestAnimationFrame(){},setInterval(){},
    async fetch(path:string,init:RequestInit){
      if(startup==='link' && new Headers(init.headers).get('X-Wordhoard-Key')!==key)
        return Response.json({error:'Launch link required'},{status:403})
      if(state.offline)throw Error('Offline')
      if(path==='/api/health')return Response.json({app:'wordhoard',journalId:state.journalId})
      const expected=new Headers(init.headers).get('X-Wordhoard-Journal')
      if(expected && expected!==state.journalId)
        return Response.json({error:'This is a different journal',differentJournal:true},{status:403})
      if(path.endsWith('/badges')){
        await state.badgePause
        if(state.badgeOffline)throw Error('Badge save failed')
        const {earned}: {earned:Record<string,string>}=JSON.parse(String(init.body))
        for(const [name,date] of Object.entries(earned))state.earned[name]??=date
        return Response.json({earned:state.earned})
      }
      if(path.endsWith('/close') && init.method==='PUT'){
        const entry=days.get(path.split('/')[3]??'')
        if(entry)closeEntry(entry,books.values())
        return Response.json({survivors:entry?.survivors??null})
      }
      if(path.endsWith('/settings') && init.method==='PUT'){
        await state.settingsPause
        if(state.failGoal)throw Error('Settings offline')
        const {goal,date,revision}=JSON.parse(String(init.body))
        await state.pause
        if(state.reject)return Response.json({error:'Rejected'},{status:400})
        const entry=days.get(date)
        if((entry?.revision??0)!==revision)return Response.json({entry:entry??null},{status:409})
        if(entry && entry.goal!==goal)days.set(date,{...entry,goal,revision:revision+1})
        state.goal=goal
        if(state.loseReply){state.loseReply=false;throw Error('Lost after commit')}
        return Response.json({goal,entry:days.get(date)??null})
      }
      if(init.method==='PUT'){
        if(state.newer)return Response.json({error:'A newer Wordhoard has changed this journal, so this version can’t save in it. Update Wordhoard, then open it again.'},{status:500})
        if(state.readOnly)return Response.json({error:'journal.sqlite3 is read-only. Allow writing to this file before restarting Wordhoard.'},{status:500})
        if(state.reject){state.rejected++;return Response.json({error:'Rejected'}, {status:400})}
        state.writes.push(String(init.body))
        await state.pause
        const {checkGoal,saveId,keepPrevious,...data}:(ProjectUpdate|Entry)&{checkGoal?:boolean,saveId?:string,keepPrevious?:boolean}=JSON.parse(String(init.body))
        const activity='chapters' in data?data.activity:data
        if(checkGoal && activity && !days.has(activity.date) && activity.goal!==state.goal)
          return Response.json({goal:state.goal},{status:412})
        let result:Response
        if('chapters' in data){
          const {activity,editedChapter,editedChapters,joinedChapter,projectSize,...body}=data
          const current=books.get(body.id), entry=activity && days.get(activity.date)
          if((current?.revision??0)!==body.revision || (activity && (entry?.revision??0)!==activity.revision))
            return Response.json({project:current??null,entry},{status:409})
          body.revision++
          books.set(body.id,body)
          if(activity){activity.revision++;days.set(activity.date,activity)}
          const hasDraft=!joinedChapter || state.drafts.has(joinedChapter) || editedChapters?.some(id=>state.drafts.has(id))
          if(editedChapters)for(const prior of current?.chapters??[]){
            if(!body.chapters.some(c=>c.id===prior.id))state.drafts.delete(prior.id)
          }
          if(hasDraft)for(const id of editedChapters??(editedChapter?[editedChapter]:[])){
            const chapter=body.chapters.find(c=>c.id===id)
            assert.ok(chapter && activity)
            state.drafts.set(id,chapter.text)
          }
          result=Response.json({...body,activity})
        }else{
          const entry=days.get(data.date)
          if((entry?.revision??0)!==data.revision)return Response.json({entry},{status:409})
          data.revision++
          days.set(data.date,data)
          result=Response.json(state.backupWarning?{...data,backupWarning:state.backupWarning}:data)
        }
        if(state.loseReply){state.loseReply=false;throw Error('Lost after commit')}
        return result
      }
      if(path.endsWith('/import')){
        state.imports++
        if(state.interruptAt===state.imports)throw Error('Interrupted')
        if(state.rejectImport)return Response.json({error:'Invalid import'},{status:400})
        const data:ImportBatch=JSON.parse(String(init.body))
        const batch=data.batch
        if(batch){
          const buffer=staged.get(batch.id)??{entries:[],projects:[]}
          buffer.entries.push(...data.entries)
          buffer.projects.push(...data.projects)
          staged.set(batch.id,buffer)
          if(batch.index+1<batch.total)return Response.json({imported:0,skipped:0,projectsImported:0,projectsSkipped:0})
          Object.assign(data,buffer)
          staged.delete(batch.id)
        }
        function publish(){
          let imported=0, projectsImported=0
          for(const [name,date] of Object.entries(data.earned??{}))state.earned[name]??=date
          for(const {plainText,...e} of data.entries){
            const saved=days.get(e.date)
            if(saved && (!placeholder(saved) || placeholder(e)))continue
            if(plainText && e.goal!==(saved?.goal??(e.date===iso()?state.goal:750)))
              return Response.json({error:'The daily goal changed.'},{status:400})
            days.set(e.date,{...e,revision:(saved?.revision??0)+1})
            imported++
          }
          for(const p of data.projects)if(!books.has(p.id)){
            books.set(p.id,{...p,revision:1})
            projectsImported++
          }
          return Response.json({imported,skipped:data.entries.length-imported,projectsImported,projectsSkipped:data.projects.length-projectsImported})
        }
        if(state.delayCommit && state.imports===1){
          state.commit=()=>{publish();state.lateCommitted=true;released.resolve()}
          throw Error('Lost while waiting to commit')
        }
        if(state.commit)await released.promise
        if(state.concurrentText)days.set(day.date,{...day,text:state.concurrentText})
        const response=publish()
        if(state.loseReply){state.loseReply=false;throw Error('Lost after commit')}
        return response
      }
      if(state.imports && state.failRefresh)throw Error('Refresh failed')
      if(path.endsWith('/settings'))return Response.json({goal:state.goal,earned:state.earned})
      if(state.damagedDraft && (path.endsWith('/backup') || path.endsWith('/day-drafts'))){
        const error='The dated manuscript draft is damaged. Wordhoard kept your earlier backups.'
        return Response.json({error,backupWarning:error},{status:500})
      }
      if(path.endsWith('/backup')){
        const snapshot=Response.json({version:2,entries:[...days.values()],projects:[...books.values()],dayDrafts:[],
          earned:state.earned,goal:state.goal,revisions:[],projectRevisions:[old]})
        await state.draftPause
        return snapshot
      }
      if(path.endsWith('/entries'))return Response.json({entries:[...days.values()]})
      if(path.endsWith('/projects'))return Response.json({projects:[...books.values()]})
      if(path.endsWith('/day-drafts')){await state.draftPause;return Response.json({dayDrafts:[]})}
      if(path.endsWith('/list'))return Response.json({versions:[{revision:1,updatedAt:1}]})
      if(path.includes('/revisions'))return Response.json({projects:[old],entries:[{...day,text:'Old journal'}]})
      return Response.json({})
    },
  }
  if(startup==='replacement'){
    days.clear()
    books.clear()
    overrides.localStorage.setItem('wordhoard:badges-seen','[0,2,21,23,31]')
  }
  // Let the final save's badge check settle before tearing down the DOM and timers.
  t.after(async()=>{await tick()})
  for(const [key,value] of Object.entries(overrides)){
    const original=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{if(original)Object.defineProperty(globalThis,key,original);else Reflect.deleteProperty(globalThis,key)})
  }
  // No browser HTML parser is present in Node. Only exercise preview navigation.
  Object.assign(purify,{sanitize:()=>''})
  await import('../src/app.ts?instance='+crypto.randomUUID())
  const store=await import('../src/store.ts')
  t.after(store.discardLocal)
  t.after(()=>{for(const key of Object.keys(store.earned))delete store.earned[key]})
  const click=async(action:string,data:Record<string,string>={})=>{
    doc.disabled=false
    doc.dataset={action,...data}
    doc.dispatchEvent(new Event('click'))
    await tick()
  }
  const submit=async(kind:string)=>{
    doc.id=kind==='create'||kind==='goal-form'?kind:'naming'
    doc.dataset={kind}
    if(!title.value)title.value='New title'
    doc.dispatchEvent(new Event('submit'))
    await tick()
  }
  const type=(ed:Control,text:string)=>{
    ed.setSelectionRange(ed.value.length)
    ed.insertText(text)
  }
  await tick()
  if(startup && startup!=='replacement'){
    assert.equal(mast.hidden,true)
    await click('',{go:'settings'})
    await click('settings')
    await click('backup')
    assert.equal(state.backup,undefined)
    assert.match(main.innerHTML,/Couldn’t open your writing/)
    assert.equal(routes.length,0)
    if(startup==='link'){
      assert.ok(channel)
      sendKey('invalid')
      assert.equal(replies.length,0)
      sendKey(key)
      await tick()
      assert.deepEqual(replies,[{type:'accepted',id:'new-tab'}])
      assert.equal(location.hash,'')
    }else{
      state.offline=false
      await click('reopen')
    }
    await tick()
    assert.equal(routes.length,1)
  }
  assert.equal(mast.hidden,false)
  assert.equal(editor.value,startup==='replacement'?'':day.text,main.innerHTML)
  return {restart(){key=crypto.randomUUID().replaceAll('-','').repeat(2);return ()=>sendKey(key)},store,book,chapter,day,old,days,books,state,file,source,main,click,submit,type,title,goal,status,saved,progress,results,toast,pop,routes,get editor(){return editor}}
}

test('a damaged backup warns once and leaves the saved writing clean',async t=>{
  const w=await writer(t)
  w.state.backupWarning='The dated manuscript draft is damaged. Wordhoard saved your changes and kept your earlier backups.'
  w.type(w.editor,' one')
  await w.click('save')
  await tick()
  assert.equal(w.toast.textContent,w.state.backupWarning)
  w.toast.textContent=''
  w.type(w.editor,' two')
  assert.ok(await w.store.flush())
  await tick()
  assert.equal(w.toast.textContent,'')
  assert.equal(w.store.dirty(),false)
  assert.ok(w.state.writes.every(body=>!body.includes('backupWarning')))
})

for(const finish of ['correct','move','leave','quit'])test('autosave during a reference correction waits to award badges until '+finish,async t=>{
  const w=await writer(t)
  w.type(w.editor,' '+'rain '.repeat(740)+'A [west][r]\n\n[r]: https://ex.com/path "A title"')
  const page=w.store.entryFor(),at=w.editor.value.lastIndexOf('[r]')+1
  assert.equal(dailyCount(page),744)
  w.editor.setSelectionRange(at,at+1)
  w.editor.insertText('')
  await w.click('save')
  assert.equal(w.days.get(page.date)?.text,w.editor.value)
  assert.equal(dailyCount(page),751)
  assert.equal(page.peakWords,744)
  assert.equal(page.completedAt,null)
  assert.equal(w.state.earned.hatchling,undefined)
  if(finish==='correct')w.editor.insertText('r')
  if(finish==='move'){
    w.editor.setSelectionRange(0)
    Object.defineProperty(document,'activeElement',{value:w.editor,configurable:true})
    document.dispatchEvent(new Event('selectionchange'))
    assert.equal(page.peakWords,751)
  }
  if(finish==='leave')await w.click('settings')
  assert.ok(await window.wordhoard?.flush())
  const saved=w.days.get(page.date)
  assert.equal(saved?.peakWords,finish==='correct'?744:751)
  assert.equal(saved?.completedAt!=null,finish!=='correct')
  assert.equal(w.state.earned.hatchling,finish==='correct'?undefined:page.date)
})

test('each acknowledged revision earns its milestones even if the next edit is already queued',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,23,59,59)})
  const w=await writer(t)
  w.type(w.editor,' two more')
  await w.click('open',{id:w.book.id})
  const gate=Promise.withResolvers<void>()
  w.state.pause=gate.promise
  w.type(w.editor,' rain'.repeat(996))
  const saving=w.store.flush()
  w.editor.setSelectionRange(w.editor.value.length-5,w.editor.value.length)
  w.editor.insertText('')
  t.mock.timers.tick(2000)
  gate.resolve()
  assert.ok(await saving)
  assert.deepEqual(w.state.writes.slice(1).map(body=>JSON.parse(body).written),[1000,999])
  assert.ok(await window.wordhoard?.flush())
  assert.equal(w.state.earned.acorn,w.day.date)
  assert.equal(w.state.earned.mushroom,w.day.date)
})

for(const action of ['Quit','backup']){
  test(action+' waits for permanent badges independently of the celebration timer',async t=>{
    const w=await writer(t)
    const gate=Promise.withResolvers<void>()
    w.state.badgePause=gate.promise
    w.type(w.editor,' rain'.repeat(998))
    let quit:Promise<boolean>|undefined, finished=false
    if(action==='Quit')quit=window.wordhoard?.flush().finally(()=>{finished=true})
    else{
      await w.click('settings')
      await w.click('backup')
    }
    await tick()
    gate.resolve()
    assert.equal(finished,false)
    assert.equal(!!w.state.backup,false)
    if(quit)assert.ok(await quit)
    await tick()
    assert.equal(w.state.earned.mushroom,w.day.date)
    if(action==='backup')assert.equal(JSON.parse(await w.state.backup?.text()??'{}').earned.mushroom,w.day.date)
  })
}

function unloadBlocked(){
  const event=new Event('beforeunload',{cancelable:true})
  Object.defineProperty(event,'returnValue',{writable:true})
  window.dispatchEvent(event)
  return event.defaultPrevented
}

test('a failed prompt save protects Quit and reload until retry or Cancel',async t=>{
  const w=await writer(t)
  const prompts=()=>document.querySelector<HTMLTextAreaElement>('#tool-prompt-list')
  for(const retry of [true,false]){
    await w.click('tool-warmup')
    await w.click('tool-reading',{reading:'mine'})
    if(!retry)await w.click('tool-editList')
    const input=prompts()
    assert.ok(input)
    const text=retry?'Write a letter\nA rainy day':''
    input.value=text
    w.state.storageFull=true
    await w.click('tool-saveList')
    assert.match(w.status.innerHTML,/Couldn’t save your prompts/)
    assert.equal(await window.wordhoard?.flush(),false)
    assert.ok(unloadBlocked())
    await w.click('close')
    input.value='Dialog removed'
    assert.equal(await window.wordhoard?.flush(),false)
    await w.click('tool-warmup')
    assert.equal(prompts()?.value,text)
    w.state.storageFull=false
    await w.click(retry?'tool-saveList':'tool-cancelList')
    assert.deepEqual(JSON.parse(localStorage.getItem('ink:daily-prompts')??'{}').lines,['Write a letter','A rainy day'])
    assert.ok(await window.wordhoard?.flush())
    assert.equal(unloadBlocked(),false)
    await w.click('close')
  }
})

test('a failed award write blocks Quit and backup until the original date can be saved',async t=>{
  const w=await writer(t)
  w.state.badgeOffline=true
  w.type(w.editor,' rain'.repeat(998))
  assert.equal(await window.wordhoard?.flush(),false)
  assert.equal(w.store.dirty(),false)
  await w.click('settings')
  await w.click('backup')
  assert.equal(w.state.backup,undefined)
  assert.match(w.status.innerHTML,/Couldn’t save your backup/)
  w.state.badgeOffline=false
  assert.ok(await window.wordhoard?.flush())
  assert.equal(w.state.earned.mushroom,w.day.date)
})

test('closing a browser tab warns while a saved milestone still needs a retry',async t=>{
  const w=await writer(t,'link')
  w.state.badgeOffline=true
  w.type(w.editor,' rain'.repeat(998))
  await w.click('save')
  assert.equal(w.store.dirty(),false)
  assert.ok(unloadBlocked())
  w.state.badgeOffline=false
  await tick()
  assert.ok(await window.wordhoard?.flush())
  assert.equal(unloadBlocked(),false)
})

test('a failed award can be recovered by the same journal after the crossing was edited away',async t=>{
  const w=await writer(t)
  w.state.badgeOffline=true
  w.type(w.editor,' rain'.repeat(998))
  await w.click('save')
  w.editor.setSelectionRange(w.editor.value.length-5,w.editor.value.length)
  w.editor.insertText('')
  await w.click('save')
  assert.equal(dailyCount(w.store.entryFor()),999)
  w.state.badgeOffline=false
  // A fresh module has lost its in-memory pending awards.
  const fresh:typeof import('../src/badge-records.ts')=await import('../src/badge-records.ts?tab='+crypto.randomUUID())
  const {badgeStats}=await import('../src/badges.ts')
  await fresh.permanentBadges(badgeStats(w.days,w.books,shift(w.day.date,1)))
  assert.equal(w.state.earned.mushroom,w.day.date)
  assert.ok(await window.wordhoard?.flush())
})

test('a replacement journal cannot claim unscoped celebrations without identifying their owner',async t=>{
  const w=await writer(t,'replacement')
  assert.ok(await window.wordhoard?.flush())
  assert.deepEqual(w.state.earned,{})
  assert.equal(localStorage.getItem('wordhoard:badges-seen'),'[0,2,21,23,31]')
  await w.click('settings')
  assert.match(w.main.innerHTML,/data-action="earlier-badges"/)
  await w.click('earlier-badges')
  assert.deepEqual(w.state.earned,{})
  await w.click('claim-badges')
  assert.ok(await window.wordhoard?.flush())
  assert.deepEqual(w.state.earned,{'the-nest':w.day.date,robin:w.day.date})
  assert.equal(localStorage.getItem('wordhoard:badges-seen'),null)
})

test('restoring a backup waits for a pending badge and retries with its original date',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,19,23,59,59)})
  const w=await writer(t)
  w.state.badgeOffline=true
  w.type(w.editor,' rain'.repeat(998))
  await w.click('settings')
  const pending='ink:badge-pending:'+journalId+':mushroom'
  assert.equal(localStorage.getItem(pending),JSON.stringify(w.day.date))
  t.mock.timers.tick(2000)
  await w.click('import')
  const earned={mushroom:iso(),robin:iso()}
  w.file.files=[new File([JSON.stringify({entries:[],earned})],'backup.json')]
  await w.file.onchange()
  await w.click('do-import')
  assert.equal(w.state.imports,0)
  assert.match(w.status.innerHTML,/data-action="retry-import"/)
  assert.equal(localStorage.getItem(pending),JSON.stringify(w.day.date))
  const gate=Promise.withResolvers<void>()
  w.state.badgeOffline=false
  w.state.badgePause=gate.promise
  await w.click('retry-import')
  assert.equal(w.state.imports,0)
  gate.resolve()
  await tick()
  assert.equal(w.state.imports,1)
  assert.equal(w.state.earned.mushroom,w.day.date)
  assert.equal(w.state.earned.robin,earned.robin)
  assert.equal(localStorage.getItem(pending),null)
  assert.match(w.status.innerHTML,/1 badge retained/)
})

test('a badge-only backup reports restored names and retained dates, even after a lost reply',async t=>{
  const w=await writer(t)
  await w.click('settings')
  await w.click('import')
  const earned={robin:'2025-05-06','the-nest':'2025-05-03'}
  w.file.files=[new File([JSON.stringify({entries:[],earned})],'badges.json')]
  await w.file.onchange()
  w.state.loseReply=true
  await w.click('do-import')
  assert.equal(w.state.earned['the-nest'],w.day.date)
  assert.equal(w.state.earned.robin,earned.robin)
  assert.match(w.status.innerHTML,/2 items matched on disk/)
  assert.match(w.status.innerHTML,/1 badge restored/)
  assert.match(w.status.innerHTML,/1 badge retained/)
})

test('a launch broadcast recovers the same tab and a backup includes writing saved elsewhere',async t=>{
  const w=await writer(t,'link')
  const renew=w.restart(), ed=w.editor
  w.type(ed,' Still here.')
  await w.click('save')
  assert.match(w.status.innerHTML,/Double-click Open Wordhoard\.command for a fresh link\./)
  renew()
  await tick()
  assert.ok(w.editor === ed)
  assert.equal(modal.open,false)
  assert.equal(w.days.get(w.day.date)?.text,w.day.text+' Still here.')
  await w.click('settings')
  const newer={...w.day,text:'Added on the Mac',revision:2}
  w.days.set(w.day.date,newer)
  const second={...w.book,id:'new',title:'Another book'}
  w.books.set(second.id,second)
  await w.click('backup')
  const backup=JSON.parse(await w.state.backup?.text()??'{}')
  assert.deepEqual(backup.entries,[newer])
  assert.deepEqual(backup.projects,[w.book,second])
})

test('a fresh link can arrive before an unsaved edit reaches the first autosave',async t=>{
  const w=await writer(t,'link')
  w.type(w.editor,' Final line.')
  w.restart()()
  await tick()
  assert.ok(await w.store.flush())
  assert.equal(w.days.get(w.day.date)?.text,w.editor.value)
})

test('a fresh launch during an old autosave retries after that request finishes',async t=>{
  const w=await writer(t,'link')
  w.type(w.editor,' Still private.')
  const oldSave=Promise.withResolvers<Response>(), send=fetch
  globalThis.fetch=(path,init)=>init?.method==='PUT'?oldSave.promise:send(path,init)
  const saving=w.store.flush()
  globalThis.fetch=send
  w.restart()()
  await tick()
  oldSave.resolve(Response.json({error:'Expired'},{status:403}))
  await saving
  await tick()
  assert.equal(w.store.dirty(),false)
  assert.equal(w.days.get(w.day.date)?.text,w.editor.value)
})

test('a different journal cannot supply a backup and the original backup can still be retried',async t=>{
  const w=await writer(t,'link')
  await w.click('settings')
  w.state.journalId=crypto.randomUUID()
  await w.click('backup')
  assert.equal(w.state.backup,undefined)
  assert.match(w.status.innerHTML,/This is a different journal/)
  assert.match(w.status.innerHTML,/data-action="backup"/)
  w.state.journalId=journalId
  await w.click('backup')
  assert.ok(w.state.backup)
})

test('a launch for a different journal keeps the pending draft until the original journal returns',async t=>{
  const w=await writer(t,'link')
  const original=w.editor
  w.type(original,' Private draft.')
  w.state.journalId=crypto.randomUUID()
  const renew=w.restart()
  await w.click('save')
  renew()
  await tick()
  assert.match(w.status.innerHTML,/This is a different journal/)
  await w.click('retry')
  assert.match(w.status.innerHTML,/This is a different journal/)
  assert.equal(w.store.unsaved()?.entry?.text,original.value)
  assert.equal(w.state.writes.length,0)
  await w.click('draft')
  assert.equal(await w.state.backup?.text(),original.value)
  w.state.journalId=journalId
  w.restart()()
  await tick()
  assert.ok(w.editor === original)
  assert.equal(w.store.dirty(),false)
  assert.equal(w.days.get(w.day.date)?.text,original.value)
})

for(const operation of ['import','backup','versions']){
  test('an expired '+operation+' request accepts a fresh launch for the same journal',async t=>{
    const w=await writer(t,'link')
    if(operation!=='versions')await w.click('settings')
    if(operation==='import'){
      await w.click('import')
      w.file.files=[new File(['New day'],'2024-01-01.md')]
      await w.file.onchange()
    }
    const renew=w.restart()
    await w.click(operation==='import'?'do-import':operation)
    assert.match(w.status.innerHTML,/Try again/)
    renew()
    await tick()
    await w.click(operation==='import'?'retry-import':operation)
    if(operation==='import')assert.equal(w.days.get('2024-01-01')?.text,'New day')
    else if(operation==='backup')assert.ok(w.state.backup)
    else assert.match(modal.innerHTML,/Version 1/)
  })
}

test('Try again opens the notebook after a temporary startup failure',async t=>{
  const w=await writer(t,'retry')
  await w.click('open',{id:w.book.id})
  assert.equal(w.editor.value,w.chapter.text)
})

for(const offline of [false,true]){
  test('reordering preserves the chapter picker, selection, undo and subsequent saves'+(offline?' on retry':''),async t=>{
    const w=await writer(t)
    const book=w.store.projects.get(w.book.id)
    assert.ok(book)
    const next={id:'second',title:'Two',text:'Second chapter'}
    book.chapters.push(next)
    await w.click('open',{id:book.id})
    const original=w.editor
    w.type(original,' A sentence.')
    assert.ok(await w.store.flush())
    original.setSelectionRange(1,7)
    await w.click('chapters')
    w.state.offline=offline
    await w.click('move-down',{i:'0'})
    if(offline){
      assert.equal(w.store.projects.get(book.id),book)
      w.state.offline=false
      await w.click('retry')
    }
    assert.ok(w.editor === original)
    assert.ok(modal.open)
    assert.equal(original.selectionStart,1)
    assert.equal(original.selectionEnd,7)
    assert.deepEqual(w.store.projects.get(book.id)?.chapters.map(c=>c.id),[next.id,w.chapter.id])
    await w.click('close')
    original.undo()
    assert.equal(original.value,w.chapter.text)
    assert.ok(await w.store.flush())
    assert.deepEqual(w.books.get(book.id)?.chapters.map(c=>c.text),[next.text,w.chapter.text])
  })
}

test('a remembered place inside an emoji moves in front of it',async t=>{
  const w=await writer(t), chapter=w.store.projects.get(w.book.id)?.chapters[0]
  assert.ok(chapter)
  chapter.text='Tom 😀 left.'
  localStorage.setItem('ink:cursor-'+chapter.id,'5')
  await w.click('open',{id:w.book.id})
  w.editor.insertText('\n')
  assert.equal(w.editor.value,'Tom \n😀 left.')
})

test('a conflict can be rechecked in place and the saved version opened with a draft copy',async t=>{
  const w=await writer(t)
  w.type(w.editor,' My last line.')
  w.days.set(w.day.date,{...w.day,revision:2,text:'Newer writing'})
  await w.click('save')
  assert.match(w.status.innerHTML,/different version was saved on this Mac/)
  await w.click('retry')
  assert.equal(w.state.writes.length,2)
  assert.equal(w.days.get(w.day.date)?.text,'Newer writing')
  w.state.offline=true
  await w.click('reload-version')
  assert.ok(w.store.dirty())
  assert.equal(w.editor.value,w.day.text+' My last line.')
  w.state.offline=false
  await w.click('reload-version')
  assert.equal(await w.state.backup?.text(),w.day.text+' My last line.')
  assert.equal(w.editor.value,'Newer writing')
  assert.equal(w.store.dirty(),false)
  // The simulated download click does nothing. Saving again must not reuse
  // the only local copy, even if the new document happens to match it.
  w.editor.setSelectionRange(0,w.editor.value.length)
  w.editor.insertText(w.day.text+' My last line.')
  assert.ok(await w.store.flush())
  const [copy]=w.store.drafts()
  assert.equal(copy?.entry?.text,w.day.text+' My last line.')
  assert.ok(copy)
  await w.click('settings')
  assert.match(w.main.innerHTML,/Discard/)
  await w.click('recover',{key:copy.key})
  assert.equal(w.store.drafts().length,1)
  await w.click('discard-draft',{key:copy.key})
  assert.equal(w.store.drafts().length,1)
  await w.click('confirm-discard',{key:copy.key})
  assert.equal(w.store.drafts().length,0)
})

for(const size of [500,5,3])test('recovering a '+size+'-word manuscript keeps its optional target and protects the original credit',async t=>{
  const w=await writer(t)
  const book=w.store.projects.get(w.book.id)
  assert.ok(book)
  const original=crypto.randomUUID(), date=w.day.date, word='pear '
  const journal=dailyCount(w.store.entryFor())
  book.frozen=book.written=0
  book.chapters=[{id:original,title:'Morning',text:''},
    {id:crypto.randomUUID(),title:'Evening',text:'[^1]: Notes',split:{from:original,date,at:1,before:1,words:0}}]
  if(size!==3)book.target={words:85000,mode:'atMost',deadline:'2027-05-01'}
  await w.click('open',{id:book.id})
  w.type(w.editor,word.repeat(size))
  assert.ok(await w.store.flush())
  assert.equal(w.store.entryFor().projectWords,size)
  w.books.set(book.id,{...book,revision:book.revision+1,title:'Changed elsewhere'})
  w.store.mark(book)
  await w.click('save')
  assert.ok(w.store.problem()?.conflict)
  if(book.target)assert.match(w.status.innerHTML,/includes your word target/)
  await w.click('reload-version')
  assert.equal(w.store.unsaved(),null)
  assert.equal(w.store.projects.get(book.id)?.title,'Changed elsewhere')
  assert.ok(w.state.backup)
  const [copy]=parseProjects('draft.json',await w.state.backup.text())
  assert.ok(copy)
  assert.notEqual(copy.id,book.id,'import skips an existing manuscript ID')
  assert.deepEqual(copy,{id:copy.id,title:book.title,kind:book.kind,archived:false,revision:0,updatedAt:0,...(book.target?{target:book.target}:{}),
    chapters:book.chapters.map(({title,text},i)=>({id:copy.chapters[i]?.id,title,text}))})
  for(const c of copy.chapters)assert.ok(!book.chapters.some(old=>old.id===c.id))
  const file=new File([w.state.backup],'draft.json')
  async function recover(){
    await w.click('settings')
    await w.click('import')
    w.file.files=[file]
    await w.file.onchange()
    await w.click('do-import')
  }
  assert.ok(await window.wordhoard?.flush())
  const earned={...w.state.earned}
  await recover()
  assert.equal(w.editor.dataset.project,copy.id)
  assert.ok(await window.wordhoard?.flush())
  assert.deepEqual(w.state.earned,earned)
  assert.deepEqual(w.books.get(copy.id)?.credit,{date,words:0})
  assert.equal(w.books.get(copy.id)?.written,0)
  assert.deepEqual(w.books.get(copy.id)?.chapters[0]?.origins,[[0,word.length*size,'imported']])
  assert.equal(w.store.entryFor().projectWords,size)
  const left=Math.ceil(size/5)
  w.editor.setSelectionRange(0,word.length*(size-left))
  w.editor.insertText('')
  assert.ok(await w.store.flush())
  assert.equal(w.books.get(copy.id)?.chapters[0]?.text,word.repeat(left))
  assert.equal(w.books.get(copy.id)?.chapters[0]?.written,0)
  assert.equal(w.store.entryFor().projectWords,size)
  assert.equal(dailyCount(w.store.entryFor()),journal+size)
  w.type(w.editor,'orchard')
  await w.click('open',{id:book.id})
  assert.equal(w.editor.value,word.repeat(size))
  w.type(w.editor,'tree')
  assert.ok(await w.store.flush())
  assert.equal(w.books.get(copy.id)?.written,1)
  assert.deepEqual(w.books.get(copy.id)?.chapters[0]?.origins,[
    [0,word.length*left,'imported'],[word.length*left,word.length*left+'orchard'.length,'typed',date],
  ])
  assert.equal(w.books.get(book.id)?.written,size+1)
  assert.equal(dailyCount(w.store.entryFor()),journal+size+2)
  const before=dailyCount(w.store.entryFor())
  await recover()
  assert.equal(w.books.size,2)
  assert.equal(w.books.get(copy.id)?.written,1)
  assert.equal(dailyCount(w.store.entryFor()),before)
})

test('offline manuscript recovery across midnight keeps separate, selectable copies and their targets',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,23,59,59)})
  const w=await writer(t)
  const book=w.store.projects.get(w.book.id)
  assert.ok(book)
  book.target={words:75000,mode:'atLeast'}
  await w.click('open',{id:w.book.id})
  w.state.offline=true
  w.type(w.editor,' Late.')
  t.mock.timers.tick(2000)
  w.type(w.editor,' Early.')
  await w.click('save')
  await w.click('draft')
  const blob=w.state.backup
  assert.ok(blob)
  assert.equal(blob.type,'application/json')
  const [first,last]=parseProjects('draft.json',await blob.text())
  assert.ok(first && last)
  assert.notEqual(first.id,last.id)
  assert.deepEqual([first.target,last.target],[book.target,book.target])
  assert.equal(first.chapters[0]?.text,w.chapter.text+' Late.')
  assert.equal(last.chapters[0]?.text,w.chapter.text+' Late. Early.')
  w.state.offline=false
  await w.click('retry')
  const before=dailyCount(w.store.entryFor())
  await w.click('settings')
  await w.click('import')
  w.file.files=[new File([blob],'draft.json')]
  await w.file.onchange()
  assert.ok(w.progress.innerHTML.includes(w.day.date) && w.progress.innerHTML.includes(iso()))
  await w.click('do-import',{i:'1'})
  assert.equal(w.editor.dataset.project,last.id)
  assert.equal(w.books.has(first.id),false)
  assert.equal(w.editor.value,w.chapter.text+' Late. Early.')
  assert.equal(dailyCount(w.store.entryFor()),before)
})

test('an oversized manuscript offers verbatim plain text alongside the JSON in Review and Settings',async t=>{
  const w=await writer(t)
  const book=w.store.projects.get(w.book.id)
  assert.ok(book)
  book.target={words:90000,mode:'atMost'}
  const text='é'.repeat(8*1024**2)+'!'
  book.chapters=[{...w.chapter,text}]
  w.state.reject=true
  w.store.mark(book)
  await w.click('save')
  assert.match(w.status.innerHTML,/16 MiB/)
  assert.doesNotMatch(w.status.innerHTML,/Import it/)
  assert.match(w.status.innerHTML,/data-action="draft-text"/)
  await w.click('draft-text')
  assert.equal((await w.state.backup?.text())?.endsWith(text),true)
  w.store.discardLocal()
  await w.click('close')
  const key='ink:draft-'+crypto.randomUUID()
  localStorage.setItem(key,JSON.stringify({project:book,when:Date.now()}))
  w.store.projects.clear()
  await w.click('settings')
  assert.match(w.main.innerHTML,/data-action="recover-text"/)
  await w.click('recover-text',{key})
  assert.equal((await w.state.backup?.text())?.endsWith(text),true)
})

test('Settings can discard a conflict left behind before Open saved version',async t=>{
  const w=await writer(t)
  const key='ink:draft-'+crypto.randomUUID()
  localStorage.setItem(key,JSON.stringify({entry:{...w.day,text:'Abandoned draft'},when:Date.now()}))
  await w.click('settings')
  assert.match(w.main.innerHTML,/data-action="discard-draft"/)
  await w.click('discard-draft',{key})
  assert.match(modal.innerHTML,/Discard this draft/)
  assert.ok(localStorage.getItem(key))
  await w.click('confirm-discard',{key})
  assert.equal(localStorage.getItem(key),null)
  assert.equal(w.days.get(w.day.date)?.text,w.day.text)
})

test('a conflicting chapter title stays in Settings after opening the saved manuscript',async t=>{
  const w=await writer(t)
  await w.click('open',{id:w.book.id})
  await w.click('chapters')
  await w.click('name-chapter')
  w.books.set(w.book.id,{...w.book,revision:w.book.revision+1,title:'Changed elsewhere'})
  w.title.value='The crossing'
  await w.submit('name-chapter')
  assert.match(w.status.innerHTML,/reload-version/)
  assert.equal(w.store.unsaved()?.project?.chapters[0]?.title,'The crossing')
  await w.click('reload-version')
  assert.equal(w.store.projects.get(w.book.id)?.title,'Changed elsewhere')
  assert.equal(w.store.projects.get(w.book.id)?.chapters[0]?.title,w.chapter.title)
  const [copy]=w.store.drafts()
  assert.ok(copy?.retained)
  assert.equal(copy.project?.chapters[0]?.title,'The crossing')
  assert.equal(w.editor.readOnly,false)
})

test('storage failure requires explicit discard before replacing a conflicted draft',async t=>{
  const w=await writer(t)
  w.state.storageFull=true
  w.type(w.editor,' Unsaved.')
  w.days.set(w.day.date,{...w.day,revision:2,text:'Newer writing'})
  await w.click('save')
  await w.click('reload-version')
  assert.ok(w.store.dirty())
  assert.match(w.status.innerHTML,/Discard/)
  assert.equal(w.editor.value,w.day.text+' Unsaved.')
  await w.click('discard-version')
  assert.equal(w.editor.value,'Newer writing')
  assert.equal(w.store.dirty(),false)
})

test('a failed or expired version can be rechecked without replacing the editor',async t=>{
  const w=await writer(t), original=w.editor
  w.state.offline=true
  await w.click('versions')
  assert.match(w.status.innerHTML,/Couldn’t open version history/)
  assert.match(w.status.innerHTML,/data-action="versions"\s*>Try again/)
  w.state.offline=false
  await w.click('versions')
  assert.match(modal.innerHTML,/Version 1/)
  await w.click('version',{i:'2'})
  assert.match(w.status.innerHTML,/Couldn’t open this version/)
  await w.click('versions')
  await w.click('version',{i:'1'})
  assert.match(modal.innerHTML,/Restore this version/)
  assert.ok(w.editor === original)
})

test('failed changes leave the writer attached to the displayed document',async t=>{
  const w=await writer(t)
  const {day,book,chapter,state,main,store,click,submit,type}=w
  const retired=w.editor
  const opened=structuredClone(store.entryFor())
  assert.equal(opened.floor,2)
  for(const action of ['name-day','restore']){
    if(action==='restore'){
      await click('versions')
      assert.match(modal.innerHTML,/Version 1/)
      await click('version',{i:'1'})
      assert.match(modal.innerHTML,/Restore this version/)
    }
    state.reject=true
    if(action==='restore')await click(action)
    else {await click(action);await submit(action)}
    assert.equal(state.rejected,1,action)
    state.rejected=0
    assert.deepEqual(store.entryFor(),opened)
    assert.deepEqual(w.days.get(day.date),day)
    assert.equal(store.dirty(),false)
    modal.close()
    state.reject=false
  }
  await click('open',{id:book.id})
  assert.equal(w.editor.value,chapter.text,main.innerHTML)
  const current=store.projects.get(book.id)
  assert.ok(current)
  const original=w.editor
  for(const action of ['archive','add-chapter','split','rename','name-chapter','restore']){
    const before=structuredClone(current)
    if(action==='archive'||action==='rename')await click('project-menu')
    if(action==='restore'){
      await click('versions')
      assert.match(modal.innerHTML,/Version 1/)
      await click('version',{i:'1'})
      assert.match(modal.innerHTML,/Restore this version/)
    }
    if(action==='split'){w.editor.setSelectionRange(opening.length);await click('chapters')}
    state.reject=true
    if(action==='archive'||action==='restore')await click(action,{i:'0'})
    else {await click(action);await submit(action)}
    assert.equal(state.rejected,1,action)
    state.rejected=0
    assert.deepEqual(current,before,action)
    assert.equal(store.projects.get(book.id),current)
    assert.equal(store.dirty(),false)
    assert.ok(w.editor === original)
    modal.close()
    state.reject=false
    type(w.editor,'!')
    assert.equal(await store.flush(),true)
    assert.equal(current.chapters[0]?.text,w.editor.value)
    assert.equal(store.entryFor().text,day.text)
  }
  type(retired,'Late input from the old editor')
  assert.equal(store.dirty(),false)
  assert.equal(current.chapters[0]?.text,w.editor.value)
  const visible=w.editor.value
  w.editor.dataset.chapter='missing'
  type(w.editor,'Wrong chapter')
  assert.equal(store.dirty(),false)
  assert.equal(current.chapters[0]?.text,visible)
  assert.equal(store.entryFor().text,day.text)
  w.editor.value=visible
  w.editor.dataset.chapter=chapter.id
  w.editor.setSelectionRange(opening.length)
  await click('chapters')
  await click('split')
  await submit('split')
  assert.deepEqual(store.projects.get(book.id)?.chapters.map(c=>c.written),[2,2])
  assert.equal(w.editor.value,original.value.slice(opening.length))
  state.offline=true
  type(w.editor,'?')
  await click('save')
  assert.match(w.status.innerHTML,/Try again/)
  assert.doesNotMatch(w.status.innerHTML,/server|tab\b|\.command/i)
})

test('a delayed Next cannot split the destination chapter',async t=>{
  const w=await writer(t)
  const {store,book,chapter,click,submit,state}=w
  const second={id:'second',title:'Two',text:'A thoroughly different chapter'}
  store.projects.get(book.id)?.chapters.push(second)
  await click('open',{id:book.id})
  w.type(w.editor,'!')
  w.editor.setSelectionRange(opening.length)
  const release=Promise.withResolvers<void>()
  state.pause=release.promise
  await click('open',{id:book.id,chapter:second.id})
  await click('chapters')
  await click('split')
  await submit('split')
  assert.match(w.status.innerHTML,/Try again/)
  assert.equal(state.writes.length,1)
  release.resolve()
  await tick()
  assert.equal(w.books.get(book.id)?.chapters.length,2)
  assert.equal(w.editor.dataset.chapter,chapter.id)
  assert.equal(modal.open,true)
  assert.equal(w.title.value,'New title')
  await submit('split')
  const chapters=w.books.get(book.id)?.chapters
  assert.equal(chapters?.find(c=>c.id===second.id)?.text,second.text)
  assert.equal(chapters?.[0]?.text,chapter.text.slice(0,opening.length))
  assert.equal(chapters?.[1]?.text,chapter.text.slice(opening.length)+'!')
  assert.equal(chapters?.map(c=>c.text).join(''),chapter.text+'!'+second.text)
})

for(const action of ['rename','name-day','create']){
  test('a lost '+action+' dialog reply retries the exact staged request',async t=>{
    const w=await writer(t)
    const {store,book,day,click,submit,state}=w
    if(action==='rename')await click('open',{id:book.id})
    await click(action==='create'?'new':action)
    state.loseReply=true
    await submit(action)
    assert.equal(state.writes.length,1)
    assert.equal(store.dirty(),true)
    assert.equal(store.projects.get(book.id)?.title,book.title)
    assert.equal(store.entryFor().title,day.title)
    assert.match(w.status.innerHTML,/Try again/)
    await click('retry')
    assert.equal(state.writes.length,2)
    assert.equal(state.writes[0],state.writes[1])
    assert.equal(store.dirty(),false)
    assert.equal(store.problem(),null)
    assert.equal(w.books.size,action==='create'?2:1)
    const target=action==='name-day'?store.entryFor():store.projects.get(w.editor.dataset.project??'')
    assert.equal(target?.title,'New title')
    assert.equal(target?.revision,action==='rename'?3:action==='create'?1:2)
    w.type(w.editor,' saved')
    assert.equal(await store.flush(),true)
    assert.equal(target?.revision,action==='rename'?4:action==='create'?2:3)
  })
}

for(const action of ['join','delete','restore'])test(action+' retires a missing source from a legacy split',async t=>{
  const w=await writer(t)
  const book=w.store.projects.get(w.book.id)
  assert.ok(book)
  const source={id:'source',title:'Two',text:'The orchard'}
  const child={id:'child',title:'Three',text:'Afterwards'}
  book.chapters.push(source,{...child,split:{from:source.id,date:w.day.date,at:1,before:3,words:1}})
  await w.click('open',{id:book.id,chapter:action==='delete'?source.id:w.chapter.id})
  if(action==='restore'){
    w.old.chapters.push({...child,written:0})
    await w.click('versions')
    await w.click('version',{i:'1'})
    await w.click('restore')
  }else{
    await w.click('chapters')
    await w.click(action)
    if(action==='delete')await w.click('confirm-delete')
  }
  const saved=w.books.get(book.id)?.chapters
  assert.deepEqual(saved?.map(c=>c.id),[w.chapter.id,child.id])
  assert.equal(saved?.[1]?.split,undefined)
})

test('joining chapters edited today retires the second draft before further writing',async t=>{
  const w=await writer(t)
  const book=w.store.projects.get(w.book.id)
  assert.ok(book)
  const next={id:crypto.randomUUID(),title:'Two',text:'Another chapter.'}
  book.chapters.push(next)
  await w.click('open',{id:book.id})
  w.type(w.editor,' Morning.')
  await w.click('open',{id:book.id,chapter:next.id})
  w.type(w.editor,' Good evening.')
  await w.click('open',{id:book.id,chapter:w.chapter.id})
  assert.equal(w.state.drafts.size,2)
  await w.click('chapters')
  await w.click('join')
  const merged=w.chapter.text+' Morning.\n\nAnother chapter. Good evening.'
  assert.deepEqual([...w.state.drafts],[[w.chapter.id,merged]])
  assert.equal(w.store.entryFor().projectWords,3)
  w.type(w.editor,' Later.')
  assert.ok(await w.store.flush())
  assert.deepEqual([...w.state.drafts],[[w.chapter.id,merged+' Later.']])
  assert.equal(w.store.entryFor().projectWords,4)
  assert.equal(w.books.get(book.id)?.chapters[0]?.credit?.words,4)
})

test('joining after a title-only restore never leaves the right chapter twice in reading view',async t=>{
  const w=await writer(t)
  const book=w.store.projects.get(w.book.id)
  assert.ok(book)
  const next={id:'second',title:'Two',text:'three four'}
  book.chapters.push(next)
  w.old.title='Original manuscript'
  w.old.chapters=[w.chapter,{...next,written:0}]
  await w.click('open',{id:book.id})
  await w.click('versions')
  await w.click('version',{i:'1'})
  await w.click('restore')
  assert.equal(w.state.drafts.size,2)
  await w.click('chapters')
  await w.click('join')
  w.type(w.editor,' five')
  assert.ok(await w.store.flush())
  assert.deepEqual([...w.state.drafts],[[w.chapter.id,w.chapter.text+'\n\nthree four five']])
  assert.equal(w.store.entryFor().projectWords,1)
})

test('joining three untouched chapters does not create a dated draft',async t=>{
  const w=await writer(t)
  const book=w.store.projects.get(w.book.id)
  assert.ok(book)
  book.chapters.push({id:'second',title:'Two',text:'Second'},{id:'third',title:'Three',text:'Third'})
  for(const chapter of ['second',w.chapter.id]){
    await w.click('open',{id:book.id,chapter})
    await w.click('chapters')
    await w.click('join')
  }
  assert.equal(w.books.get(book.id)?.chapters.length,1)
  assert.equal(w.state.drafts.size,0)
})

test('joining untouched chapters preserves the recorded lifetime credit for badges',async t=>{
  const w=await writer(t)
  const book=w.store.projects.get(w.book.id)
  assert.ok(book)
  const credit={date:shift(w.day.date,-1),words:1,entered:1,growth:1,nonWriting:1}
  book.chapters.push({id:'second',title:'Two',text:'Restored',typed:[],written:1,credit})
  book.frozen=book.written=5
  book.credit=credit
  await w.click('open',{id:book.id})
  await w.click('chapters')
  await w.click('join')
  await w.click('confirm-join')
  const chapter=w.books.get(book.id)?.chapters[0]
  assert.ok(chapter)
  assert.equal(chapter.written,5)
  assert.equal(badgeWritten(chapter),5)
  assert.equal(w.state.drafts.size,0)
})

test('a split saves both dated drafts before the next edit',async t=>{
  const w=await writer(t)
  const {book,click,submit,store,state}=w
  await click('open',{id:book.id})
  w.editor.setSelectionRange(0,w.editor.value.length)
  const head='word '.repeat(150)+'\n\n'
  w.editor.insertText(head+'word '.repeat(150))
  await store.flush()
  const count=store.entryFor().projectWords
  w.editor.setSelectionRange(head.length)
  await click('chapters')
  await click('split')
  await submit('split')
  const tail=w.editor.dataset.chapter
  assert.ok(tail)
  await click('open',{id:book.id,chapter:w.chapter.id})
  w.type(w.editor,'!')
  assert.equal(await store.flush(),true)
  assert.equal(state.drafts.get(w.chapter.id),head+'!')
  assert.equal(state.drafts.get(tail),'word '.repeat(150))
  assert.equal(store.entryFor().projectWords,count)
  assert.equal('activity' in (store.projects.get(book.id)??{}),false)
})

test('the save label stays still while typing and only mentions a slow save',async t=>{
  const w=await writer(t)
  const save=Promise.withResolvers<void>()
  await w.click('save')
  const settled=w.saved.innerHTML
  assert.match(settled,/Saved locally/)
  w.state.pause=save.promise
  t.mock.timers.enable({apis:['setTimeout']})
  w.type(w.editor,' More')
  assert.equal(w.saved.innerHTML,settled)
  t.mock.timers.tick(3900)
  assert.equal(w.saved.innerHTML,settled)
  t.mock.timers.tick(200)
  assert.match(w.saved.innerHTML,/Saving…/)
  t.mock.timers.reset()
  save.resolve()
  for(let i=0;i<5;i++)await tick()
  assert.equal(w.saved.innerHTML,settled)
})

test('restoring a version with identical text also updates the dated draft’s origins',async t=>{
  const w=await writer(t)
  await w.click('open',{id:w.book.id})
  w.type(w.editor,' rain')
  assert.ok(await w.store.flush())
  const text=w.editor.value, live=w.books.get(w.book.id)?.chapters[0], snapshot=w.old.chapters[0]
  assert.ok(live && snapshot)
  Object.assign(snapshot,structuredClone(live))
  w.editor.setSelectionRange(text.length-4,text.length)
  clipboard(w.editor,'paste','rain')
  assert.ok(await w.store.flush())
  assert.equal(w.editor.value,text)
  assert.equal(w.books.get(w.book.id)?.chapters[0]?.origins?.at(-1)?.[2],'short paste')
  await w.click('versions')
  await w.click('version',{i:'1'})
  await w.click('restore')
  assert.deepEqual(JSON.parse(w.state.writes.at(-1)??'{}').editedChapters,[live.id])
  assert.deepEqual(w.books.get(w.book.id)?.chapters[0]?.origins,live.origins)
  assert.equal(w.editor.value,text)
})

for(const reply of ['success','rejection','lost reply','delayed verification']){
  test('a lower goal is confirmed in Settings ('+reply+')',async t=>{
    const w=await writer(t)
    w.type(w.editor,' word'.repeat(48))
    await w.click('settings')
    assert.equal(dailyCount(w.store.entryFor()),50)
    const save=Promise.withResolvers<void>()
    w.state.settingsPause=save.promise
    w.state.failGoal=reply==='rejection'
    w.state.loseReply=reply==='lost reply' || reply==='delayed verification'
    w.goal.value='50'
    await w.submit('goal-form')
    w.state.offline=reply==='delayed verification'
    save.resolve()
    await tick()
    if(w.state.failGoal){
      assert.match(w.status.innerHTML,/retry-change/)
      w.state.failGoal=false
      await w.click('retry-change')
    }else if(w.state.offline){
      assert.match(w.status.innerHTML,/check-goal/)
      w.state.offline=false
      await w.click('check-goal')
    }
    assert.equal(w.store.entryFor().goal,50)
    w.goal.value='49'
    await w.submit('goal-form')
    assert.equal(w.store.entryFor().goal,49)
  })
}

test('restoring the pre-split version lets deleting the prose remove all its credit',async t=>{
  const w=await writer(t)
  const {book,click,submit,store}=w
  const live=store.projects.get(book.id)
  assert.ok(live?.chapters[0])
  live.frozen=live.chapters[0].frozen=live.written=live.chapters[0].written=0
  live.chapters[0].text=''
  live.chapters[0].origins=[]
  await click('open',{id:book.id})
  const head='word '.repeat(100)+'\n\n'
  w.editor.insertText(head+'word '.repeat(100))
  const first=w.old.chapters[0]
  assert.ok(first)
  assert.equal(await store.flush(),true)
  Object.assign(first,structuredClone(live.chapters[0]))
  w.editor.setSelectionRange(head.length)
  await click('chapters')
  await click('split')
  await submit('split')
  await click('versions')
  await click('version',{i:'1'})
  await click('restore')
  assert.equal(w.editor.value,first.text)
  assert.equal(store.entryFor().projectWords,200)
  w.type(w.editor,'!')
  assert.equal(await store.flush(),true)
  assert.deepEqual([...w.state.drafts],[[first.id,first.text+'!']])
  w.editor.setSelectionRange(0,w.editor.value.length)
  w.editor.insertText('')
  assert.equal(await store.flush(),true)
  assert.equal(store.entryFor().projectWords,0)
  assert.equal(store.projects.get(book.id)?.written,0)
})

for(const failRefresh of [false,true]){
  test(failRefresh?'failed import verification blocks writing and backup until retry':'interrupted staging publishes nothing and retry publishes the entire backup',async t=>{
    const w=await writer(t)
    const {store,days,day,state,file,click}=w
    await click('settings')
    days.clear()
    store.entries.clear()
    const entries=[{...day,text:'Imported today'}]
    const projects=['A','B','C'].map(title=>({...w.book,id:crypto.randomUUID(),title,
      chapters:[{id:crypto.randomUUID(),text:title.repeat(5*1024**2),title}]}))
    state.interruptAt=2
    await click('import')
    file.files=[new File([JSON.stringify({entries,projects})],'restore.json')]
    await file.onchange()
    await click('do-import')
    assert.equal(state.imports,2)
    assert.match(w.status.innerHTML,/Interrupted/)
    assert.equal(store.entries.size,0)
    assert.equal(days.size,0)
    assert.equal(store.projects.size,1)
    assert.equal(w.books.size,1)
    state.failRefresh=failRefresh
    await click('retry-import')
    assert.equal(state.imports,5)
    if(failRefresh){
      await click('close')
      await click('today')
      await click('backup')
      assert.ok(modal.open)
      assert.equal(state.backup,undefined)
      state.failRefresh=false
      await click('refresh')
    }
    assert.match(w.status.innerHTML,/Imported 1 journal day, 3 manuscripts/)
    await click('close')
    assert.equal(store.entryFor().text,entries[0]?.text)
    assert.equal(store.projects.size,4)
    await click('settings')
    await click('backup')
    const backup=JSON.parse(await state.backup?.text()??'{}')
    assert.equal(backup.entries[0]?.text,'Imported today')
    assert.equal(backup.projects.length,4)
    await click('today')
    assert.equal(w.editor.value,'Imported today')
    w.type(w.editor,' edited')
    assert.equal(await store.flush(),true)
    assert.equal(days.get(day.date)?.text,'Imported today edited')
  })
}

test('a refresh that races a late import commit cannot expose an empty day',async t=>{
  const {store,days,day,click,state,file,status}=await writer(t)
  await click('settings')
  days.clear()
  store.entries.clear()
  state.delayCommit=true
  await click('import')
  file.files=[new File(['Late commit'],'draft.md')]
  await file.onchange()
  await click('do-import')
  assert.equal(days.size,0)
  assert.equal(state.imports,2)
  assert.equal(modal.open,true)
  assert.ok(state.commit)
  state.commit()
  await tick()
  assert.ok(state.lateCommitted)
  assert.match(status.innerHTML,/1 item matched on disk/)
  assert.equal(store.entryFor(day.date).text,'Late commit')
  assert.equal(store.entryFor(day.date).revision,1)
  assert.equal(state.imports,2)
})

test('a lost archive reply leaves the project open until confirmed and then returns Write to today',async t=>{
  const {store,book,click,state}=await writer(t)
  await click('open',{id:book.id})
  await click('project-menu')
  state.loseReply=true
  await click('archive')
  assert.equal(store.projects.get(book.id)?.archived,false)
  await click('retry')
  assert.equal(store.projects.get(book.id)?.archived,true)
  await click('',{go:'write'})
  assert.equal(document.title.includes(book.title),false)
})

test('an offline split keeps the displayed chapter intact until a successful retry',async t=>{
  const w=await writer(t)
  const {store,book,click,submit,state}=w
  await click('open',{id:book.id})
  const original=w.editor
  const saved=structuredClone(store.projects.get(book.id))
  w.editor.setSelectionRange(opening.length)
  await click('chapters')
  await click('split')
  state.offline=true
  await submit('split')
  assert.equal(store.dirty(),true)
  assert.deepEqual(store.projects.get(book.id),saved)
  assert.ok(w.editor === original)
  const cancel=new Event('cancel',{cancelable:true})
  modal.dispatchEvent(cancel)
  assert.equal(cancel.defaultPrevented,true)
  await click('close')
  assert.equal(modal.open,true)
  const id=store.unsaved()?.project?.chapters[1]?.id
  state.offline=false
  await click('retry')
  assert.equal(w.editor.dataset.chapter,id)
  assert.equal(w.editor.value,original.value.slice(opening.length))
  assert.equal(store.dirty(),false)
})

test('a failed autosave needs its own retry and a fresh split submission',async t=>{
  const w=await writer(t)
  const {store,book,click,submit,state}=w
  await click('open',{id:book.id})
  w.type(w.editor,' A sentence.')
  state.offline=true
  assert.equal(await store.flush(),false)
  w.editor.setSelectionRange(opening.length)
  await click('chapters')
  await click('split')
  await submit('split')
  assert.match(w.status.innerHTML,/Try again/)
  assert.match(modal.innerHTML,/id="naming"/)
  assert.equal(w.title.value,'New title')
  assert.equal(store.unsaved()?.staged,undefined)
  assert.equal(store.unsaved()?.project?.chapters.length,1)
  state.offline=false
  await click('retry')
  assert.ok(modal.open)
  assert.equal(w.title.value,'New title')
  assert.equal(w.books.get(book.id)?.chapters.length,1)
  assert.equal(store.dirty(),false)
  w.title.value='Second part'
  await submit('split')
  assert.equal(w.books.get(book.id)?.chapters[1]?.title,'Second part')
  assert.equal(w.editor.value,'Last words. A sentence.')
})

test('slow retry and split own their dialogs and prevent editor mutations',async t=>{
  const w=await writer(t)
  const {book,click,submit,state,store}=w
  await click('open',{id:book.id})
  w.type(w.editor,' The sentence.')
  state.offline=true
  await click('save')
  const retry=Promise.withResolvers<void>()
  state.pause=retry.promise
  state.offline=false
  await click('retry')
  await click('close')
  await click('chapters')
  await click('split')
  await submit('split')
  assert.ok(modal.open)
  assert.match(modal.innerHTML,/Couldn’t save your writing/)
  assert.equal(state.writes.length,1)
  retry.resolve()
  await tick()
  assert.equal(modal.open,false)
  const old=w.editor
  old.setSelectionRange(opening.length)
  await click('chapters')
  await click('split')
  const split=Promise.withResolvers<void>()
  state.pause=split.promise
  await submit('split')
  assert.equal(formBody.inert,true)
  assert.match(w.status.textContent,/Saving/)
  assert.equal(old.readOnly,true)
  assert.equal(old.contentEditable,'false')
  const before=old.value
  const event=new Event('beforeinput',{cancelable:true})
  old.dispatchEvent(event)
  assert.equal(event.defaultPrevented,true)
  old.insertText('Should be impossible')
  old.undo()
  clipboard(old,'paste','Or this')
  assert.equal(old.value,before)
  await click('close')
  assert.ok(modal.open)
  split.resolve()
  await tick()
  assert.equal(modal.open,false)
  assert.equal(w.editor.readOnly,false)
  w.type(w.editor,' Still writing.')
  assert.equal(await store.flush(),true)
  assert.equal(w.books.get(book.id)?.chapters.map(c=>c.text).join(''),before+' Still writing.')
})

test('a rejected retry leaves the form editable with its value intact',async t=>{
  const w=await writer(t)
  await w.click('name-day')
  w.state.offline=true
  await w.submit('name-day')
  w.state.offline=false
  w.state.reject=true
  await w.click('retry')
  assert.equal(w.editor.readOnly,false)
  assert.equal(formBody.inert,false)
  assert.equal(w.title.value,'New title')
  assert.match(w.status.innerHTML,/Rejected/)
  w.title.value='Corrected'
  w.state.reject=false
  await w.submit('name-day')
  assert.equal(w.days.get(w.day.date)?.title,'Corrected')
})

test('Back and Forward wait for structural writes, including a split',async t=>{
  const w=await writer(t)
  await w.click('open',{id:w.book.id})
  w.editor.setSelectionRange(opening.length)
  await w.click('chapters')
  await w.click('split')
  const split=Promise.withResolvers<void>()
  w.state.pause=split.promise
  await w.submit('split')
  w.pop(0)
  await tick()
  assert.equal(w.editor.dataset.chapter,w.chapter.id)
  assert.equal(modal.open,true)
  split.resolve()
  await tick()
  assert.equal(w.editor.dataset.date,w.day.date)
  assert.equal(w.routes.length,2)
  assert.equal(w.books.get(w.book.id)?.chapters.length,2)
  const rename=Promise.withResolvers<void>()
  w.state.pause=rename.promise
  await w.click('name-day')
  await w.submit('name-day')
  w.pop(1)
  await tick()
  assert.equal(w.editor.dataset.date,w.day.date)
  rename.resolve()
  await tick()
  assert.equal(w.days.get(w.day.date)?.title,'New title')
  assert.equal(w.editor.dataset.project,w.book.id)
})

test('midnight rechecks the dialog after a slow autosave and keeps a rename on its displayed day',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,23,59,59)})
  const w=await writer(t)
  const old=w.day.date, tomorrow=shift(old,1)
  w.type(w.editor,' still here')
  const saving=Promise.withResolvers<void>()
  w.state.pause=saving.promise
  t.mock.timers.tick(12000)
  window.dispatchEvent(new Event('focus'))
  await tick()
  await w.click('name-day')
  await w.submit('name-day')
  assert.match(w.status.innerHTML,/Try again/)
  saving.resolve()
  await tick()
  assert.equal(w.editor.dataset.date,old)
  assert.equal(modal.open,true)
  const rename=Promise.withResolvers<void>()
  w.state.pause=rename.promise
  await w.submit('name-day')
  window.dispatchEvent(new Event('focus'))
  await tick()
  assert.equal(w.editor.dataset.date,old)
  rename.resolve()
  await tick()
  assert.equal(w.days.get(old)?.title,'New title')
  assert.equal(w.days.get(old)?.text,'Private journal still here')
  assert.equal(w.days.has(tomorrow),false)
  assert.equal(w.editor.dataset.date,tomorrow)
})

for(const failure of ['none','settings','entry']){
  test('Quit awaits the goal and daily entry, failure in '+failure,async t=>{
    const w=await writer(t)
    await w.click('settings')
    const settings=Promise.withResolvers<void>(), entry=Promise.withResolvers<void>()
    w.state.settingsPause=settings.promise
    w.state.pause=entry.promise
    w.state.failGoal=failure==='settings'
    w.state.reject=failure==='entry'
    w.goal.value='800'
    await w.submit('goal-form')
    assert.ok(window.wordhoard)
    let finished=false
    const quit=window.wordhoard.flush().finally(()=>{finished=true})
    await tick()
    assert.equal(finished,false)
    assert.equal(w.days.get(w.day.date)?.goal,750)
    settings.resolve()
    await tick()
    if(failure==='none'){
      assert.equal(finished,false)
      assert.equal(w.state.goal,750)
      assert.equal(w.days.get(w.day.date)?.goal,750)
    }
    entry.resolve()
    assert.equal(await quit,failure==='none')
    assert.equal(w.days.get(w.day.date)?.goal,failure==='none'?800:750)
    assert.equal(w.state.goal,failure==='none'?800:750)
    if(failure!=='none'){
      assert.ok(modal.open)
      assert.equal(w.goal.value,'800')
      assert.match(w.status.innerHTML,/Couldn’t save your goal/)
      assert.equal(await window.wordhoard.flush(),false)
      await w.click('close')
      assert.equal(w.goal.value,'750')
      await w.click('today')
      w.state.reject=false
      w.type(w.editor,' Later.')
      assert.equal(await window.wordhoard.flush(),true)
      assert.equal(w.days.get(w.day.date)?.text,w.day.text+' Later.')
    }
  })
}

test('a failed goal change retries on the latest revision without overwriting other writing',async t=>{
  const w=await writer(t)
  await w.click('settings')
  w.days.set(w.day.date,{...w.day,revision:2,text:'Newer writing'})
  w.goal.value='300'
  await w.submit('goal-form')
  assert.equal(w.state.goal,750)
  assert.equal(w.days.get(w.day.date)?.goal,750)
  await w.click('retry-change')
  assert.equal(modal.open,false)
  assert.equal(w.state.goal,300)
  assert.equal(w.days.get(w.day.date)?.goal,300)
  await w.click('today')
  assert.equal(w.editor.value,'Newer writing')
})

function clipboard(editor:Control,type:'cut'|'copy'|'paste',source:string|Map<string,string>=''){
  const values=typeof source==='string'?new Map([['text/plain',source]]):source
  const clipboardData={setData:(kind:string,value:string)=>values.set(kind,value),getData:(kind:string)=>values.get(kind)??''}
  editor.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),{clipboardData}))
  return values
}

test('the editor earns 750 after typing 600, undoing a 500-word paste and typing 150',async t=>{
  const w=await writer(t)
  w.days.clear()
  w.store.entries.clear()
  await w.click('today')
  w.type(w.editor,'original '.repeat(600))
  clipboard(w.editor,'paste','external '.repeat(500))
  assert.equal(dailyCount(w.store.entryFor()),600)
  w.editor.undo()
  assert.equal(dailyCount(w.store.entryFor()),600)
  w.type(w.editor,'more '.repeat(150))
  assert.ok(await w.store.flush())
  const saved=w.days.get(w.day.date)
  assert.equal(dailyCount(saved),750)
  assert.ok(saved?.origins)
  assert.ok(saved.origins.every(([, ,kind,date])=>kind==='typed' && date===w.day.date))
  assert.equal(saved.origins.at(-1)?.[1],saved.text.length)
  assert.ok(saved?.completedAt)
})

test('typing over a pasted word and moving it to the journal preserves its origin',async t=>{
  const w=await writer(t)
  await w.click('open',{id:w.book.id})
  w.editor.setSelectionRange(w.editor.value.length)
  clipboard(w.editor,'paste',' ' + 'word '.repeat(100))
  const start=w.chapter.text.length+1
  w.editor.setSelectionRange(start,start+4)
  w.editor.insertText('blue')
  assert.equal(w.store.entryFor().projectWords,1)
  const clipboardData=new Map<string,string>()
  const data={setData:(k:string,v:string)=>clipboardData.set(k,v),getData:(k:string)=>clipboardData.get(k)??''}
  w.editor.setSelectionRange(start,start+5)
  w.editor.dispatchEvent(Object.assign(new Event('cut'),{clipboardData:data}))
  await w.click('today')
  w.type(w.editor,' ')
  w.editor.dispatchEvent(Object.assign(new Event('paste'),{clipboardData:data}))
  assert.ok(await w.store.flush())
  assert.equal(w.days.get(w.day.date)?.text,w.day.text+' blue ')
  assert.equal(dailyCount(w.days.get(w.day.date)),3)
  assert.equal(w.days.get(w.day.date)?.projectWords,0)
})

test('moving a formatted heading and 128 words across manuscripts conserves daily credit',async t=>{
  const w=await writer(t)
  const other={...w.book,id:crypto.randomUUID(),chapters:[{...w.chapter,id:crypto.randomUUID(),text:''}]}
  w.store.projects.set(other.id,other)
  w.books.set(other.id,other)
  await w.click('open',{id:w.book.id})
  const passage='# Heading\n'+'word '.repeat(128)
  w.type(w.editor,'\n'+passage)
  const earned=dailyCount(w.store.entryFor())
  assert.equal(earned,131)
  w.editor.setSelectionRange(w.chapter.text.length+1,w.editor.value.length)
  const pasted=clipboard(w.editor,'cut')
  assert.equal(pasted.get('text/plain'),passage.slice(2))
  await w.click('open',{id:other.id})
  clipboard(w.editor,'paste',pasted)
  assert.equal(dailyCount(w.store.entryFor()),earned)
  assert.equal(w.editor.value,passage)
  // The cut has already moved. Its other pastes are uncredited copies.
  clipboard(w.editor,'paste',pasted)
  assert.equal(dailyCount(w.store.entryFor()),earned)
  w.editor.undo()
  clipboard(w.editor,'paste',pasted.get('text/plain'))
  assert.equal(dailyCount(w.store.entryFor()),earned)
  await w.click('today')
  clipboard(w.editor,'paste',' '+'external '.repeat(500))
  assert.equal(dailyCount(w.store.entryFor()),earned)
  assert.equal(await w.store.flush(),true)
  assert.equal(dailyCount(w.days.get(w.day.date)),earned)
})

test('a lost final import reply reports a different document at the requested date as a conflict',async t=>{
  const w=await writer(t)
  await w.click('settings')
  w.days.clear()
  w.store.entries.clear()
  await w.click('import')
  w.file.files=[new File(['My writing'],'draft.md')]
  await w.file.onchange()
  w.state.concurrentText='Someone else’s text'
  w.state.loseReply=true
  await w.click('do-import')
  assert.equal(w.state.imports,1)
  assert.equal(w.store.entryFor().text,w.state.concurrentText)
  assert.match(w.status.innerHTML,/Conflicts/)
  assert.match(w.status.innerHTML,new RegExp(w.day.date))
  assert.match(w.status.innerHTML,/0 items matched/)
  assert.doesNotMatch(w.status.innerHTML,/writing is saved/)
})

test('a split on a blank day is visible, and a journal import can fill that day',async t=>{
  const w=await writer(t)
  w.days.clear()
  w.store.entries.clear()
  await w.click('settings')
  w.goal.value='50'
  await w.submit('goal-form')
  await w.click('open',{id:w.book.id})
  w.editor.setSelectionRange(opening.length)
  await w.click('chapters')
  await w.click('split')
  await w.submit('split')
  assert.equal(w.state.drafts.size,2)
  const e=w.store.entryFor()
  assert.equal(e.revision,1)
  assert.ok(placeholder(e))
  await w.click('journal')
  assert.match(w.results.innerHTML,new RegExp(w.day.date))
  await w.click('import')
  const text='Journal entry '.repeat(30)
  w.file.files=[new File([text],'draft.md')]
  await w.file.onchange()
  assert.match(w.progress.innerHTML,/60 words and no date in its name[^]*data-action="import-draft"[^]*data-action="do-import"/)
  w.file.files=[new File([text],w.day.date+'.md')]
  await w.file.onchange()
  assert.match(w.progress.innerHTML,/1 journal day \([^]* and 0 projects\.<\/p><button/)
  w.file.files=[new File([text],'draft.md')]
  await w.file.onchange()
  await w.click('do-import')
  assert.match(w.status.innerHTML,/Imported 1 journal day/)
  assert.equal(w.store.entryFor().text,text)
  // A second file has nowhere to go in a day that already has writing.
  await w.file.onchange()
  assert.match(w.progress.innerHTML,/Today already has a journal entry/)
  assert.doesNotMatch(w.progress.innerHTML,/do-import/)
  assert.equal(w.store.entryFor().goal,50)
  assert.equal(w.store.entryFor().completedAt,null)
  assert.equal(dailyCount(w.store.entryFor()),0)
  assert.equal(w.store.entryFor().revision,2)
  assert.equal(w.state.drafts.size,2)
})

test('short imports start no writing session, including after a lost reply and verification',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,7,58)})
  const w=await writer(t)
  w.days.clear()
  w.store.entries.clear()
  await w.click('settings')
  await w.click('import')
  w.file.files=[new File(['word '.repeat(40)],'draft.md')]
  await w.file.onchange()
  t.mock.timers.tick(360000)
  w.state.loseReply=w.state.failRefresh=true
  await w.click('do-import')
  t.mock.timers.tick(1000)
  w.state.failRefresh=false
  await w.click('refresh')
  assert.match(w.status.innerHTML,/1 item matched/)
  const day=w.store.entryFor()
  assert.deepEqual([day.startedAt,day.timeline,dailyCount(day)], [null,[],0])
  await w.click('close')
  await w.click('today')
  w.type(w.editor,'more')
  assert.equal(day.breaks,0)
  assert.equal(dailyCount(day),1)
  assert.deepEqual(day.timeline,[[Date.now(),1]])
})

test('retrying an import picks up a changed goal without awarding completion',async t=>{
  const w=await writer(t)
  w.days.clear()
  w.store.entries.clear()
  await w.click('settings')
  await w.click('import')
  w.file.files=[new File(['word '.repeat(60)],'draft.md')]
  await w.file.onchange()
  w.state.goal=50
  await w.click('do-import')
  assert.equal(w.days.size,0)
  assert.match(w.status.innerHTML,/daily goal changed/)
  assert.match(w.status.innerHTML,/data-action="retry-import"/)
  await w.click('retry-import')
  assert.match(w.status.innerHTML,/1 item matched on disk/)
  assert.equal(w.goal.value,'50')
  const day=w.days.get(w.day.date)
  assert.equal(day?.goal,50)
  assert.equal(day?.completedAt,null)
  assert.equal(day?.breaksAtGoal,undefined)
})

test('a blank journal can receive a backup with manuscript activity alone',async t=>{
  const w=await writer(t)
  const blank={...blankEntry(w.day.date),revision:1}
  w.days.set(w.day.date,blank)
  w.store.entries.set(w.day.date,blank)
  const activity={...blank,entered:750,projectWords:750,projectGrowth:750,projectEntered:750,peakWords:750,completedAt:123}
  await w.click('settings')
  await w.click('import')
  w.file.files=[new File([JSON.stringify({entries:[activity]})],'backup.json')]
  await w.file.onchange()
  assert.match(w.progress.innerHTML,/and 0 projects\.<\/p><button/)
  await w.click('do-import')
  assert.match(w.status.innerHTML,/1 item matched on disk/)
  assert.equal(w.store.entryFor().completedAt,123)
  assert.equal(dailyCount(w.store.entryFor()),750)
})

test('Back already waiting on autosave does not dismiss a blocked rename',async t=>{
  const w=await writer(t)
  await w.click('open',{id:w.book.id})
  w.type(w.editor,' A sentence.')
  await w.click('rename')
  const save=Promise.withResolvers<void>()
  w.state.pause=save.promise
  w.pop(0)
  await tick()
  await w.submit('rename')
  assert.match(w.status.innerHTML,/Try again/)
  save.resolve()
  await tick()
  assert.ok(modal.open)
  assert.equal(w.editor.dataset.project,w.book.id)
  assert.equal(w.books.get(w.book.id)?.title,w.book.title)
  assert.equal(w.title.value,'New title')
  await w.submit('rename')
  assert.equal(w.books.get(w.book.id)?.title,w.title.value)
})

test('a full backup includes the goal and previous versions returned by the store',async t=>{
  const w=await writer(t)
  await w.click('settings')
  w.state.goal=1234
  await w.click('backup')
  const backup=JSON.parse(await w.state.backup?.text()??'{}')
  assert.deepEqual([backup.version,backup.goal,backup.revisions,backup.projectRevisions],[2,1234,[],[w.old]])
})

test('journal and monthly text exports read another tab’s edits without changing the open page',async t=>{
  const w=await writer(t)
  await w.click('settings')
  for(const action of ['all-text','export-month']){
    const text='Written in a different tab · '+action
    w.days.set(w.day.date,{...w.day,revision:2,text})
    await w.click(action)
    textChoice.onclick()
    assert.ok((await w.state.backup?.text())?.endsWith(text))
    assert.equal(w.store.entryFor().text,w.day.text)
  }
})

test('a day with only a title is in the exported journal',async t=>{
  const w=await writer(t)
  await w.click('settings')
  const date=shift(w.day.date,-1)
  w.days.set(date,{...blankEntry(date),title:'Too tired to write',revision:1})
  w.days.set(shift(date,-1),{...blankEntry(shift(date,-1)),revision:1})
  await w.click('all-text')
  textChoice.onclick()
  const days=parseFile('journal.txt',await w.state.backup?.text()??'')
  assert.deepEqual(days.map(d=>[d.date,d.title,d.text]),[[date,'Too tired to write',''],[w.day.date,undefined,w.day.text]])
})

test('a hidden NUL from an old paste never stops an export from being imported again',async t=>{
  const w=await writer(t)
  w.days.set(w.day.date,{...w.day,revision:2,text:'pasted\0words'})
  await w.click('all-text')
  textChoice.onclick()
  assert.equal(parseFile('journal.txt',await w.state.backup?.text()??'')[0]?.text,'pastedwords')
  const text='pasted\0words <!-- here', chapters=[{title:'',text}]
  const book=prepareSubmission({kind:'book',title:'Fog',chapters})
  assert.equal(markedChapters(book.markdown)?.[0]?.text,'pastedwords <!-- here')
  assert.equal(parseFile('page.md',exportPassage(text))[0]?.text,'pastedwords <!-- here')
  const script=prepareScript({kind:'script',title:'Fog',chapters:[{title:'',text:'He wa\0lks.'}]})
  assert.match(readFountain(script.fountain()).text,/He walks\./)
})

test('a day downloaded as Markdown keeps the title the writer gave it',async t=>{
  const w=await writer(t)
  await w.click('export-one')
  textChoice.onclick()
  assert.equal(await w.state.backup?.text(),'Private journal')
  w.days.set(w.day.date,{...w.day,title:'The funeral',revision:2})
  await w.click('export-one')
  textChoice.onclick()
  assert.equal(await w.state.backup?.text(),'# The funeral\n\nPrivate journal')
})

test('a future-dated backup asks once and restores all dates together',async t=>{
  const w=await writer(t)
  const entries=[-1,1].map(offset=>({date:shift(w.day.date,offset),text:'Day '+offset}))
  const project={...w.book,id:crypto.randomUUID()}
  await w.click('settings')
  await w.click('import')
  w.file.files=[new File([JSON.stringify({version:1,entries,projects:[project]})],'backup.json')]
  await w.file.onchange()
  assert.match(w.progress.innerHTML,/do-import/)
  await w.click('do-import')
  assert.match(w.status.innerHTML,/future date.*confirm-import/)
  assert.equal(w.state.imports,0)
  await w.click('confirm-import')
  assert.equal(w.state.imports,1)
  for(const day of entries)assert.equal(w.days.get(day.date)?.text,day.text)
  assert.equal(w.books.get(project.id)?.title,project.title)
})

test('future dates require consent for each backup but no second confirmation on retry',async t=>{
  const w=await writer(t)
  const date=shift(w.day.date,1)
  await w.click('settings')
  await w.click('import')
  w.file.files=[new File(['Mistyped date'],date+'.md')]
  await w.file.onchange()
  assert.match(w.progress.textContent,/future date/)
  assert.doesNotMatch(w.progress.innerHTML,/do-import/)
  const backup={version:2,entries:[{...blankEntry(date),revision:1,text:'Tomorrow'}],revisions:[],projectRevisions:[]}
  for(const action of ['close','confirm-import']){
    if(!modal.open)await w.click('import')
    w.file.files=[new File([JSON.stringify(backup)],'tomorrow.json')]
    await w.file.onchange()
    await w.click('do-import')
    assert.match(w.status.innerHTML,/confirm-import/)
    assert.equal(w.state.imports,0)
    w.state.rejectImport=true
    await w.click(action)
    assert.equal(w.days.has(date),false)
  }
  assert.match(w.status.innerHTML,/retry-import/)
  w.state.rejectImport=false
  await w.click('retry-import')
  assert.equal(w.days.get(date)?.text,'Tomorrow')
  assert.doesNotMatch(w.status.innerHTML,/confirm-import/)
})

for(const path of ['backup','manuscript','midnight']){
  test('invalid UTF-8 names the file and blocks the '+path+' import before saving',async t=>{
    t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,23,59,59)})
    const w=await writer(t)
    const invalid=new Uint8Array([0xe9])
    const bad=path==='backup'?new File(['{"version":1,"entries":[{"date":"2020-10-01","text":"Caf',invalid,'"}]}'],'winter.json'):
      new File(['Caf',invalid],'winter.md')
    await w.click('settings')
    if(path==='manuscript'){
      await w.click('new')
      w.source.files=[bad]
      await w.submit('create')
    }else{
      await w.click('import')
      w.file.files=[path==='midnight'?new File(['Café'],bad.name):bad]
      await w.file.onchange()
      if(path==='midnight'){
        t.mock.timers.tick(2000)
        w.file.files=[bad]
      }
      await w.click('do-import')
    }
    assert.match(w.progress.textContent+w.status.textContent,/winter\.(json|md).*UTF-8/)
    assert.equal(w.state.imports,0)
    assert.deepEqual(w.state.writes,[])
  })
}

test('a backup failure offers a fresh snapshot without downloading a partial file',async t=>{
  const w=await writer(t)
  await w.click('settings')
  w.state.offline=true
  await w.click('backup')
  assert.equal(!!w.state.backup,false)
  assert.match(w.status.innerHTML,/Couldn’t save your backup/)
  assert.match(w.status.innerHTML,/Try again/)
  w.state.offline=false
  await w.click('backup')
  assert.equal(modal.open,false)
  assert.deepEqual(JSON.parse(await w.state.backup?.text()??'{}').entries,[w.day])
})

test('a backup started before an import cannot download an outdated snapshot afterward',async t=>{
  const w=await writer(t)
  await w.click('settings')
  const read=Promise.withResolvers<void>()
  w.state.draftPause=read.promise
  await w.click('backup')
  await w.click('import')
  w.file.files=[new File(['A little earlier'],shift(w.day.date,-1)+'.md')]
  await w.file.onchange()
  await w.click('do-import')
  read.resolve()
  await tick()
  assert.equal(!!w.state.backup,false)
  assert.equal(w.days.size,2)
  await w.click('close')
  await w.click('backup')
  const backup=JSON.parse(await w.state.backup?.text()??'{}')
  assert.equal(backup.entries.length,2)
})

test('a small manuscript file saves its dated chapters without daily credit',async t=>{
  const w=await writer(t)
  await w.click('settings')
  await w.click('new')
  w.source.files=[new File(['## One\nFirst part.\n## Two\nSecond part.'],'draft.md')]
  await w.submit('create')
  assert.equal(w.store.entryFor().projectWords,0)
  assert.deepEqual(w.books.get(w.editor.dataset.project??'')?.chapters.map(c=>c.origins),[
    [[0,'First part.'.length,'imported']],[[0,'Second part.'.length,'imported']],
  ])
  assert.deepEqual([...w.state.drafts.values()],['First part.','Second part.'])
  assert.match(w.toast.textContent,/Imported one manuscript · 4 words/)
})

test('closing a lost goal reply uses the committed goal and revision on the next edit',async t=>{
  const w=await writer(t)
  await w.click('settings')
  w.state.loseReply=true
  w.goal.value='50'
  await w.submit('goal-form')
  assert.equal(w.days.get(w.day.date)?.revision,2)
  if(modal.open)await w.click('close')
  await w.click('today')
  w.type(w.editor,' Later.')
  assert.ok(await w.store.flush())
  assert.equal(w.days.get(w.day.date)?.goal,50)
  assert.equal(w.days.get(w.day.date)?.revision,3)
  assert.equal(w.store.goal,50)
})

for(const rejected of [false,true]){
  test('verification of an interrupted import after a goal change '+(rejected?'allows correction after rejection':'uses the saved goal'),async t=>{
    const w=await writer(t)
    w.days.clear()
    w.store.entries.clear()
    await w.click('settings')
    await w.click('import')
    w.file.files=[new File(['word '.repeat(60)],'draft.md')]
    await w.file.onchange()
    w.state.interruptAt=1
    w.state.goal=50
    w.state.rejectImport=rejected
    await w.click('do-import')
    assert.equal(w.state.imports,2)
    if(rejected){
      assert.match(w.status.innerHTML,/retry-import/)
      assert.equal(formBody.inert,false)
      assert.equal(w.days.size,0)
    }else{
      assert.equal(w.days.get(w.day.date)?.goal,50)
      assert.equal(w.days.get(w.day.date)?.completedAt,null)
      assert.match(w.status.innerHTML,/1 item matched/)
    }
    assert.equal(w.goal.value,'50')
    await w.click('close')
    assert.equal(modal.open,false)
    await w.click('today')
    w.type(w.editor,' More.')
    assert.ok(await window.wordhoard?.flush())
  })
}

test('undoing punctuation on yesterday’s import leaves today’s manuscript writing intact',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,23,59,59,900)})
  const w=await writer(t), source='imported '.repeat(200).trim()
  await w.click('new')
  w.source.files=[new File([source],'draft.md')]
  await w.submit('create')
  const id=w.editor.dataset.project
  assert.ok(id)
  w.type(w.editor,'!')
  assert.ok(await w.store.flush())
  t.mock.timers.tick(200)
  w.editor.undo()
  assert.equal(w.editor.value,source)
  assert.equal(dailyCount(w.store.entryFor()),0)
  w.type(w.editor,' fresh'.repeat(200))
  assert.ok(await w.store.flush())
  const book=w.books.get(id), today=iso()
  assert.deepEqual(book?.chapters[0]?.origins,[
    [0,source.length,'imported'],[source.length,w.editor.value.length,'typed',today],
  ])
  assert.deepEqual([dailyCount(w.days.get(today)),book?.written,book?.chapters[0]?.written],[200,200,200])
})

test('typing across midnight starts a new undo group even without a pause',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,23,59,59,900)})
  const w=await writer(t)
  await w.click('open',{id:w.book.id})
  w.type(w.editor,' Late.')
  assert.ok(await w.store.flush())
  t.mock.timers.tick(200)
  w.type(w.editor,' Early.')
  w.editor.undo()
  assert.equal(w.editor.value,w.chapter.text+' Late.')
  assert.equal(dailyCount(w.store.entryFor()),0)
  w.editor.redo()
  assert.equal(w.editor.value,w.chapter.text+' Late. Early.')
  assert.ok(await w.store.flush())
  assert.equal(w.days.get(w.day.date)?.projectWords,1)
  assert.equal(w.days.get(iso())?.projectWords,1)
})

for(const action of ['goal','project','import','manuscript','journal']){
  test('midnight before '+action+' activity uses the new day even before the clock check',async t=>{
    t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,23,59,59)})
    const w=await writer(t)
    const old=w.day.date, next=shift(old,1)
    const saving=Promise.withResolvers<void>()
    if(action==='goal'||action==='import')await w.click('settings')
    if(action==='import'){
      await w.click('import')
      w.file.files=[new File(['Early morning.'],'draft.md')]
      await w.file.onchange()
    }
    if(action==='project'){
      await w.click('new')
      w.source.files=[new File(['First morning words.'],'draft.md')]
    }
    if(action==='manuscript')await w.click('open',{id:w.book.id})
    if(action==='manuscript'||action==='journal'){
      w.type(w.editor,' Late.')
      w.state.pause=saving.promise
      void w.store.flush()
      w.type(w.editor,' Later.')
    }
    // A rest, as the page would wait for the end of a sentence.
    t.mock.timers.tick(12000)
    if(action==='goal'){
      w.goal.value='50'
      await w.submit('goal-form')
      assert.equal(w.days.get(old)?.goal,750)
      assert.equal(w.state.goal,50)
      await w.click('today')
      assert.equal(w.editor.dataset.date,next)
    }else if(action==='project'){
      await w.submit('create')
      assert.equal(w.days.get(next)?.projectWords,0)
      const imported=w.books.get(w.editor.dataset.project??'')
      assert.deepEqual(imported?.credit,{date:next,words:0})
      assert.deepEqual(imported?.chapters[0]?.origins,[[0,'First morning words.'.length,'imported']])
      assert.equal(w.days.get(old)?.projectWords,0)
      assert.equal(JSON.parse(w.state.writes[0]??'{}').activity.date,next)
    }else if(action==='import'){
      await w.click('do-import')
      assert.equal(w.days.get(next)?.text,'Early morning.')
      assert.equal(w.days.get(old)?.text,w.day.text)
    }else{
      w.type(w.editor,' Early.')
      saving.resolve()
      assert.ok(await w.store.flush())
      if(action==='journal'){
        assert.equal(w.days.get(old)?.text,w.day.text+' Late. Later.')
        assert.equal(w.days.get(next)?.text,' Early.')
        assert.equal(w.editor.dataset.date,next)
        assert.equal(w.editor.value,' Early.')
      }else{
        assert.equal(w.days.get(old)?.projectWords,2)
        assert.equal(w.days.get(next)?.projectWords,1)
        assert.equal(w.books.get(w.book.id)?.chapters[0]?.text,w.chapter.text+' Late. Later. Early.')
        const requests=w.state.writes.map(body=>JSON.parse(body))
        assert.deepEqual(requests.map(p=>p.activity.date),[old,old,next])
        assert.equal(requests[1].chapters[0].text,w.chapter.text+' Late. Later.')
      }
    }
  })
}

test('a failed goal read after a lost request can be retried without submitting another goal',async t=>{
  const w=await writer(t)
  await w.click('settings')
  w.state.offline=true
  w.goal.value='50'
  await w.submit('goal-form')
  await w.click('close')
  assert.match(w.status.innerHTML,/check-goal/)
  assert.equal(await window.wordhoard?.flush(),false)
  w.state.offline=false
  await w.click('check-goal')
  assert.equal(modal.open,false)
  assert.equal(w.goal.value,'750')
  assert.ok(await window.wordhoard?.flush())
})

test('a rejected save from yesterday can be set aside with both drafts intact',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,21,23,59,59)})
  const w=await writer(t)
  w.type(w.editor,' Late.')
  t.mock.timers.tick(12000)
  w.type(w.editor,'Early.')
  w.state.reject=true
  await w.click('save')
  assert.match(w.status.innerHTML,/reload-version/)
  await w.click('reload-version')
  assert.equal(w.store.dirty(),false)
  assert.deepEqual(w.store.drafts().map(d=>d.entry?.text).sort(),['Early.',w.day.text+' Late.'])
  w.state.reject=false
  w.type(w.editor,'Continue.')
  assert.ok(await w.store.flush())
})

test('a read-only journal explains why the live save failed',async t=>{
  const w=await writer(t)
  w.state.readOnly=true
  w.type(w.editor,' one')
  await w.click('save')
  assert.match(w.status.innerHTML,/journal.sqlite3 is read-only/)
  assert.equal(w.store.dirty(),true)
})

test('a journal changed by a newer Wordhoard says to update',async t=>{
  const w=await writer(t)
  w.state.newer=true
  w.type(w.editor,' one')
  await w.click('save')
  assert.match(w.status.innerHTML,/Update Wordhoard/)
  assert.equal(w.store.dirty(),true)
})

test('a damaged dated draft warns the writer without trapping a confirmed restore or Quit',async t=>{
  const w=await writer(t)
  w.state.damagedDraft=true
  await w.store.loadAll()
  assert.ok(await window.wordhoard?.flush())
  await tick()
  assert.match(w.toast.textContent,/dated manuscript draft is damaged/)
  w.type(w.editor,' again')
  assert.ok(await window.wordhoard?.flush())
  await w.click('settings')
  await w.click('backup')
  assert.equal(w.state.backup,undefined)
  assert.match(w.status.innerHTML,/dated manuscript draft is damaged/)
  await w.click('close')
  await w.click('import')
  const entry={...w.day,date:'2001-01-01',revision:2}
  const backup={version:2,entries:[entry],revisions:[{...entry,revision:1,text:'Earlier'}],projectRevisions:[]}
  w.file.files=[new File([JSON.stringify(backup)],'backup.json')]
  await w.file.onchange()
  await w.click('do-import')
  assert.equal(w.days.get(entry.date)?.text,entry.text)
  assert.match(w.status.innerHTML,/couldn’t verify/i)
  assert.ok(await window.wordhoard?.flush())
})
