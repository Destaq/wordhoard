import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {env} from 'node:process'
import {createInterface} from 'node:readline'
import test,{type TestContext} from 'node:test'
import {randomSource,runTrace,seeds} from './credit-seeds.ts'
import {beginCut,takeCut,undoCut,redoCut} from '../src/clipboard.ts'
import * as model from './credit-model.ts'
import {badgeStats} from '../src/badges.ts'
import {badgeCount, blankEntry, closeDay, closeEntry, dailyCount, importProject, joinChapters, recordEdit, recordManuscriptEdit,
  replaceChapters, restoreChapters, restoreEntry, splitChapter, trackProjects, vocabularyWords} from '../src/journal.ts'
import {copiedSource} from '../src/origins.ts'
import {exportBackup, parseImport} from '../src/transfer.ts'
import type {Chapter, DayDraft, EditSelection, Entry, Project, TextRanges} from '../src/types.ts'

const actions=['type','type','type','type','dictate','paste','drop','paste','cut','cut','copy','internal','internal','drag',
  'undo','undo','redo','replace','replaceAll','split','split','join','switch','switch','switch','version',
  'backup','restoreBackup','import','midnight','tab','partial'] as const
type Step = [typeof actions[number], number, number]
function trace(seed:number):Step[] {
  const random=randomSource(seed)
  const steps:Step[]=[]
  for (let i=0;i<500;i++) {
    const op=actions[random()%actions.length]??'type'
    steps.push([op,random()%256,random()%256])
    if (op==='undo' && random()%2) steps.push(['redo',0,0])
    if (op==='internal' && random()%2) steps.push(['internal',random()%256,steps.at(-1)?.[2]??0])
  }
  return steps
}

interface Data {entries:Entry[], projects:Project[], dayDrafts:DayDraft[]}
const labels=(text:string)=>Array.from(text.matchAll(/\S+/g))
const offset=(text:string,i:number)=>labels(text)[i]?.index??text.length
const total=(ns:number[])=>ns.reduce((n,m)=>n+m,0)
const dayAt=(i:number)=>new Date(Date.UTC(2026,11,25+i)).toISOString().slice(0,10)
function check(data:Data, expected:model.Notebook, day:string) {
  const entry=data.entries.at(-1)
  assert.ok(entry)
  const today=model.today(expected,day)
  const days=[...expected.history,today]
  assert.deepEqual(data.entries.map(e=>[e.date,dailyCount(e),badgeCount(e)]),days.map(d=>[d.day,d.count,d.count]))
  function compare(doc:Entry|Chapter, page:model.Page) {
    const runs=doc.origins
    const words=labels(doc.text).map(({0:word,index})=>{
      const run=Array.isArray(runs) && runs.find(([from,to])=>from<=index && index<to)
      assert.ok(run)
      // A Find replacement can supply only a suffix of a word.
      if(run[1]<index+word.length && Array.isArray(runs) && runs.some(([from,to,kind])=>
          from<index+word.length && to>index && kind==='pasted'))return [word,'pasted']
      return [word,...run.slice(2)]
    })
    assert.deepEqual(words,page.words,'word and origin')
    assert.deepEqual(vocabularyWords(doc,day),model.vocabulary(page,day),'typed words')
  }
  compare(entry,expected.journal)
  assert.equal(data.projects.length,expected.books.length)
  let manuscriptWords=0
  for (const [i,project] of data.projects.entries()) {
    const book=expected.books[i]
    assert.ok(book)
    const live=book.map(p=>model.live(p,day)), written=book.map(p=>model.written(expected,p,day))
    const current=(item:Project|Chapter)=>item.credit?.date===day?item.credit.words:0
    assert.deepEqual(project.chapters.map(current),live,'chapter today')
    assert.deepEqual(project.chapters.map(c=>c.written??0),written,'chapter lifetime')
    assert.equal(current(project),total(live),'manuscript today')
    assert.equal(project.written??0,total(written),'manuscript lifetime')
    manuscriptWords+=total(live)
    for (const [j,c] of project.chapters.entries()) {
      const p=book[j]
      assert.ok(p)
      compare(c,p)
    }
  }
  assert.equal(entry.projectWords,manuscriptWords)
  const seen=new Set<string>(), months=new Map<string,number>()
  for (const d of days) for (const word of d.vocabulary) if (!seen.has(word)) {
    seen.add(word)
    const month=d.day.slice(0,7)
    months.set(month,(months.get(month)??0)+1)
  }
  const {badges}=badgeStats(data.entries,data.projects,day,data.dayDrafts)
  assert.equal(badges.find(b=>b.key==='wordsmith')?.value,seen.size,'lifetime vocabulary')
  assert.equal(badges.find(b=>b.key==='bowerbird')?.value,Math.max(0,...months.values()),'monthly vocabulary')
}

// Two independent store modules share only the simulated HTTP endpoint.
// Both load the same revision. The stale editor must recover the winner's origins.
type Store = typeof import('../src/store.ts')
async function secondTab([a,b]:[Store,Store],data:Data,day:string,word:string) {
  const fetch=globalThis.fetch
  globalThis.fetch=async (path,options)=>{
    if (path==='/api/entries') return Response.json({entries:data.entries})
    if (path==='/api/projects') return Response.json({projects:data.projects})
    if (path==='/api/settings') return Response.json({})
    assert.equal(path,'/api/entries/'+day)
    const current=data.entries.at(-1), body=options?.body
    assert.ok(current && typeof body==='string')
    const next:Entry=JSON.parse(body)
    if (next.revision!==current.revision) return Response.json({entry:current},{status:409})
    next.revision++
    data.entries[data.entries.length-1]=next
    return Response.json(next)
  }
  try {
    await Promise.all([a.loadAll(),b.loadAll()])
    for (const store of [a,b]) {
      const e=store.entryFor(day), insert=store===a?word+' ':'stale '
      recordEdit(e,e.text+insert,1,0,'insertText',insert,{start:e.text.length,end:e.text.length})
      store.mark(null,e)
      assert.equal(await store.flush(),store===a,store.problem()?.message)
    }
    assert.ok(b.problem()?.conflict)
    assert.ok(await b.reopenSaved(true))
    data.entries=[...b.entries.values()]
    data.projects=[...b.projects.values()]
  } finally {
    a.discardLocal()
    b.discardLocal()
    globalThis.fetch=fetch
  }
}

// Seed a disposable SQLite journal with the current notebook, then run the
// same transaction as Settings. The second import has duplicate entries and
// manuscripts plus a book that was written in the other copy of the journal.
function mergeStore(t:TestContext) {
  const python=`import os, sys, json, tempfile, traceback
from pathlib import Path
from datetime import date
class Clock(date):
    @classmethod
    def today(cls):
        return cls.fromisoformat(day)
for line in sys.stdin:
    current, incoming, day = json.loads(line)
    try:
        with tempfile.TemporaryDirectory() as home:
            os.environ["WORDS_HOME"] = home
            import server
            server.date = Clock
            store = server.Journal(Path(home))
            store.import_entries(current)
            store.import_entries(incoming)
            print(server.dumps(store.backup()), flush=True)
    except Exception:
        print(json.dumps(dict(error=traceback.format_exc())), flush=True)`
  const child=spawn(env.PYTHON||'python3',['-B','-c',python],{env,stdio:['pipe','pipe','inherit']})
  const closed=once(child,'close')
  t.after(async ()=>{child.kill();await closed})
  const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  return async (data:Data,json:string,day:string)=>{
    const incoming=parseImport('backup.json',json,day)
    child.stdin.write(JSON.stringify([data,incoming,day])+'\n')
    const response=await replies.next()
    assert.ok(!response.done,'SQLite merge helper stopped')
    const merged:Data|{error:string}=JSON.parse(response.value)
    if('error' in merged)assert.fail(merged.error)
    merged.entries.reverse()
    return merged
  }
}

interface Payload {
  source:ReturnType<typeof copiedSource>
  expected:model.Clip
  token?:string
}
interface Frame {words:model.Word[], text:string, capture:TextRanges, cut?:Payload}
interface Version {chapters:Chapter[], words:model.Word[][]}
async function replay(steps:Step[], merge?:ReturnType<typeof mergeStore>, tabs?:[Store,Store]) {
  let serial=0
  const id=()=>'00000000-0000-4000-8000-'+String(++serial).padStart(12,'0')
  const chapter=(text=''):Chapter=>({id:id(),text,title:''})
  const project=(text=''):Project=>({id:id(),title:'Book',kind:'book',archived:false,revision:1,updatedAt:1,chapters:[chapter(text)]})
  let data:Data={entries:[blankEntry(dayAt(0))],projects:[project()],dayDrafts:[]}
  const expected=model.notebook()
  let bookIndex=0, index=0
  const clipboard:Payload[]=[]
  const books=new Map<string,Version[]>(),journals=new Map<string,Frame[]>()
  let backup:{json:string, id:string, day:string, words:model.Word[]}|undefined
  const past:Frame[]=[], future:Frame[]=[]
  const reset=()=>{past.length=future.length=0}
  const covered=new Set<string>()
  let checks=0
  for (const [time,[op,a,b]] of steps.entries()) {
    const day=dayAt(expected.history.length), e=data.entries.at(-1)
    const p=data.projects[bookIndex], book=expected.books[bookIndex]
    assert.ok(e && p && book)
    trackProjects(e,data.projects,new Map(data.entries.map(day=>[day.date,day])))
    const doc=index<0?e:p.chapters[index], page=index<0?expected.journal:book[index]
    assert.ok(doc && page)
    const n=page.words.length, at=a%(n+1), pos=offset(doc.text,at)
    const phrase=(count:number)=>Array.from({length:count},(_,i)=>'word'+(a+i%12))
    const frame:Frame={text:doc.text,words:page.words.slice(),capture:{}}
    // Versions are complete manuscripts. Only editor undo is reset by a
    // structural change. Archive this state after the operation succeeds.
    const version=index<0?undefined:{chapters:structuredClone(p.chapters),words:book.map(c=>c.words.slice())}
    const journal=index<0?{...frame,capture:structuredClone(e)}:undefined
    function edit(text:string,type:string,data:string|null,selection:EditSelection) {
      assert.ok(doc && e && p)
      if (!selection.restore) {
        past.push(frame)
        future.length=0
      }
      selection.capture=frame.capture
      if ('date' in doc) recordEdit(e,text,time+1,0,type,data,selection)
      else recordManuscriptEdit(e,p,doc,text,time+1,type,data,0,selection)
    }
    function insert(text:string,type:string) {
      assert.ok(doc)
      edit(doc.text.slice(0,pos)+text+doc.text.slice(pos),type,text,{start:pos,end:pos,internal:false})
    }
    switch (op) {
      case 'partial': {
        const word='part'+a
        insert(word+' ','insertText')
        const start=pos+1+b%(word.length-1),end=pos+word.length
        edit(doc.text.slice(0,start)+'x'+doc.text.slice(end),'insertReplacementText',null,
          {start,end,internal:true,matches:[{start,end}],replacement:'x'})
        model.insert(page,at,model.write([word.slice(0,start-pos)+'x'],day,'replace'))
        reset()
        break
      }
      case 'type': case 'dictate': case 'paste': case 'drop': {
        const sizes=[1,2,8,99,100,101]
        const words=phrase(op==='type' || op==='dictate'?1+b%12:sizes[b%sizes.length]??1)
        const type={type:'insertText',dictate:'insertFromDictation',paste:'insertFromPaste',drop:'insertFromDrop'}
        insert(words.join(' ')+' ',type[op])
        model.insert(page,at,model.write(words,day,op))
        break
      }
      case 'copy': case 'cut': case 'drag': {
        if (!n) continue
        const first=a%n, count=1+b%(n-first), start=offset(doc.text,first), end=offset(doc.text,first+count)
        const text=doc.text.slice(start,end), source=copiedSource(doc,start,end,text)
        if(op!=='copy')edit(doc.text.slice(0,start)+doc.text.slice(end),'deleteByCut',null,{start,end})
        const clip=model.clip(page,first,count,op!=='copy')
        if(op!=='drag'){
          const payload={source,expected:clip,token:op==='cut'?beginCut():undefined}
          clipboard.push(payload)
          if(op==='cut')frame.cut=payload
        }else{
          const target=b%(page.words.length+1), dest=offset(doc.text,target)
          const result=doc.text.slice(0,dest)+text+doc.text.slice(dest)
          edit(result,'insertFromDrop',text,{start:dest,end:dest,internal:true,...source})
          model.insert(page,target,clip.words)
          reset()
        }
        break
      }
      case 'internal': {
        const payload=clipboard[b%clipboard.length]
        if(!payload)continue
        const {source,token}=payload
        const move=takeCut(token)
        assert.equal(move,payload.expected.moved && !payload.expected.spent,'clipboard activation')
        edit(doc.text.slice(0,pos)+source.text+doc.text.slice(pos),'insertFromPaste',source.text,
          {start:pos,end:pos,internal:true,...move?source:{}})
        model.insert(page,at,model.paste(expected,payload.expected))
        break
      }
      case 'undo': case 'redo': {
        const saved=(op==='undo'?past:future).pop()
        if (!saved) continue
        if(saved.cut?.token){
          const {token,expected:clip}=saved.cut
          if(op==='redo')redoCut(token)
          else assert.equal(undoCut(token),!clip.spent,'undo a cut')
          clip.moved=op==='redo'
          if(!clip.spent)frame.cut=saved.cut
        }
        edit(saved.text,op==='undo'?'historyUndo':'historyRedo',null,{start:0,end:0,restore:saved.capture})
        const destination=op==='undo'?future:past
        destination.push(frame)
        model.restore(expected,page,saved.words)
        break
      }
      case 'replace': case 'replaceAll': {
        const choice=page.words[a%n]
        if (!choice) continue
        const word=choice[0], words=[b%2?'mist':'rain','cloud'].slice(0,1+b%2)
        if (words[0]===word) words[0]='river'
        const replacement=words.join(' ')
        const all=op==='replaceAll'
        const changes=new Map<string,string>(), plan=new Map<string,EditSelection>()
        for (const c of all && index>=0?p.chapters:[doc]) {
          const matches=labels(c.text).flatMap(({0:w,index:start},i)=>w===word && (all || i===a%n)?[{start,end:start+w.length}]:[])
          if (!matches.length) continue
          let text=c.text
          for (const {start,end} of matches.toReversed()) text=text.slice(0,start)+replacement+text.slice(end)
          const selection={start:0,end:c.text.length,internal:true,matches,replacement}
          if (all && 'id' in c) {
            changes.set(c.id,text)
            plan.set(c.id,selection)
          } else edit(text,'insertReplacementText',null,selection)
        }
        if (changes.size) {
          replaceChapters(e,p,changes,time+1,plan)
          reset()
          for (const part of book) model.replace(part,word,words)
        } else model.replace(page,word,words,all?undefined:a%n)
        break
      }
      case 'split': {
        if ('date' in doc || n<2) continue
        const i=1+a%(n-1), tail=chapter()
        splitChapter(doc,tail,offset(doc.text,i),p,e)
        p.chapters.splice(index+1,0,tail)
        book.splice(index+1,0,model.split(page,i))
        reset()
        break
      }
      case 'join': {
        if ('date' in doc || book.length<2) continue
        index=Math.min(index,book.length-2)
        const left=p.chapters[index], right=p.chapters[index+1], before=book[index], after=book[index+1]
        assert.ok(left && right && before && after)
        joinChapters(left,right,day,p.chapters,p)
        p.chapters.splice(index+1,1)
        for (const c of p.chapters) if (c.split?.from===right.id) delete c.split
        model.join(before,after)
        book.splice(index+1,1)
        reset()
        break
      }
      case 'switch':
        bookIndex=a%expected.books.length
        index=b%((expected.books[bookIndex]?.length??0)+1)-1
        reset()
        break
      case 'version': {
        if(index<0){
          const days=journals.get(day)??[]
          const saved=days[a%days.length]
          if(!saved)continue
          const {origins,ids}=saved.capture
          restoreEntry(e,saved.text,time+1,Array.isArray(origins)?origins:undefined,ids)
          model.restore(expected,page,saved.words)
        }else{
          const versions=books.get(p.id)??[]
          const saved=versions[a%versions.length]
          if(!saved)continue
          restoreChapters(e,p,structuredClone(saved.chapters),time+1)
          model.restoreBook(expected,book,saved.words)
          index=Math.min(index,p.chapters.length-1)
        }
        reset()
        break
      }
      case 'backup': {
        const extra=project(), c=extra.chapters[0], words=phrase(1+b%20)
        assert.ok(c)
        const days=structuredClone(data.entries), today=days.at(-1)
        assert.ok(today)
        recordManuscriptEdit(today,extra,c,words.join(' ')+' ',time+1,'insertText')
        backup={json:exportBackup(days,[...data.projects,extra],data.dayDrafts),day,id:extra.id,words:model.write(words,day,'type')}
        break
      }
      case 'restoreBackup': {
        if(!backup)continue
        if(!data.projects.some(p=>p.id===backup?.id))expected.books.push([model.page(backup.words.slice())])
        assert.ok(merge)
        data=await merge(data,backup.json,day)
        reset()
        break
      }
      case 'import': {
        const words=phrase(1+b%120), imported=project(words.join(' ')+' ')
        importProject(e,imported)
        data.projects.push(imported)
        bookIndex=expected.books.push([model.page(model.write(words,day,'import'))])-1
        index=0
        reset()
        break
      }
      case 'midnight':
        for (const project of data.projects) for (const c of project.chapters) {
          if (c.credit?.date!==day || !Array.isArray(c.origins)) continue
          data.dayDrafts.push({date:day,projectId:project.id,projectTitle:'Book',chapterId:c.id,title:'',
            text:c.text,origins:structuredClone(c.origins),ids:structuredClone(c.ids),
            chapterWords:c.credit.words,projectWords:project.credit?.words,updatedAt:time})
        }
        closeEntry(e,data.projects)
        model.midnight(expected,day)
        const tomorrow=dayAt(expected.history.length)
        for(const project of data.projects)closeDay(project,tomorrow)
        data.entries.push(blankEntry(tomorrow))
        // A blank structural placeholder is intentionally replaceable by
        // an import. Keep older backups when the day closed with writing.
        if (backup?.day===day && !expected.history.at(-1)?.count)backup=undefined
        if (index<0) reset()
        break
      case 'tab':
        assert.ok(tabs)
        await secondTab(tabs,data,day,'tab'+a)
        model.insert(expected.journal,expected.journal.words.length,model.write(['tab'+a],day,'type'))
        reset()
        break
    }
    if(!['copy','backup','switch','restoreBackup','import','midnight','tab'].includes(op)){
      if(journal){
        const days=journals.get(day)??[]
        days.push(journal)
        journals.set(day,days)
      }else if(version){
        const versions=books.get(p.id)??[]
        versions.push(version)
        books.set(p.id,versions)
      }
    }
    covered.add(op)
    check(data,expected,dayAt(expected.history.length))
    checks++
  }
  return {covered,checks}
}

test('one typing run split between books can be reunited after midnight',async ()=>{
  await replay([
    ['type',0,1], ['cut',1,0], ['import',2,0], ['internal',0,0],
    ['midnight',0,0], ['cut',0,0], ['switch',0,1], ['internal',1,1],
  ])
})

test('merging an old backup cannot bank words absent from the closed day',async t=>{
  await replay([
    ['type',0,1], ['backup',0,9], ['midnight',0,0], ['restoreBackup',0,0],
    ['switch',1,1], ['type',1,1], ['split',1,1],
  ],mergeStore(t))
})

test('seeded edits agree with a word-by-word notebook after every operation',async t=>{
  const modal=new EventTarget()
  const document=Object.assign(new EventTarget(),{querySelector:()=>modal})
  Object.assign(globalThis,{document,window:new EventTarget()})
  const tab=(n:number):Promise<Store>=>import('../src/store.ts?random='+n)
  const tabs:[Store,Store]=[await tab(1),await tab(2)]
  const coverage=new Set<string>(),merge=mergeStore(t)
  let count=0
  for(const seed of seeds){
    const steps=trace(seed)
    const run=await runTrace(t,seed,steps,steps=>replay(steps,merge,tabs))
    for(const op of run.covered)coverage.add(op)
    count+=run.checks
  }
  t.diagnostic(seeds.length+' seeds, '+count+' operations checked')
  assert.deepEqual(coverage,new Set(actions))
})
