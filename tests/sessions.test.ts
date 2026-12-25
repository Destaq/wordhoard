import test from 'node:test'
import assert from 'node:assert/strict'
import {badgeCount,blankEntry,dailyCount,recordEdit,recordManuscriptEdit,restoreEntry} from '../src/journal.ts'
import {createSessions,keptTimeline} from '../src/sessions.ts'
import {badgeStats} from '../src/badges.ts'
import {exportBackup,parseImport} from '../src/transfer.ts'
import type {Entry,Project,TimelinePoint} from '../src/types.ts'

const minute=60000
const midnight=new Date(2026,0,1).getTime()
const before='2025-12-31', after='2026-01-01'
const day=(date:string,...timeline:TimelinePoint[]):Entry=>({
  ...blankEntry(date),timeline,projectWords:timeline.at(-1)?.[1]??0,
  startedAt:timeline.length?Math.min(...timeline.map(([time])=>time)):null
})
function sessions(...days:Entry[]){
  const measure=createSessions()
  return days.map(e=>measure(e,dailyCount(e)))
}

// Types a word at a time, now and then taking the last one back.
function writer(e:Entry,start:number,changeEvery=4){
  let time=start, previous=0, n=0
  const step=(text:string,type:string)=>{
    time+=3000
    recordEdit(e,text,time,previous,type)
    previous=time
  }
  return {
    rest(ms:number){time+=ms},
    write(words:number){
      for(let i=0;i<words;i++){
        step(e.text+'word ','insertText')
        if(++n%changeEvery)continue
        step(e.text.slice(0,-5),'deleteWordBackward')
        step(e.text+'other ','insertText')
      }
    }
  }
}
const fox=(...days:Entry[])=>badgeStats(days,[],days.at(-1)?.date??after).badges.find(b=>b.id===5)

test('800 words, an hour away and 200 more are two sittings, however many words were retyped',()=>{
  const e=blankEntry(after), pen=writer(e,midnight+17*60*minute)
  pen.write(800)
  pen.rest(60*minute)
  pen.write(200)
  assert.equal(dailyCount(e),1000)
  // A quarter of the words were typed twice, enough to fill the gap.
  assert.ok((e.sessionTimeline?.at(-1)?.[1]??0)>=1200)
  assert.equal(sessions(e)[0]?.sitting,800)
  assert.equal(fox(e)?.earned,false)
  const {entries}=parseImport('backup.json',exportBackup([e]),after)
  assert.equal(sessions(...entries)[0]?.sitting,800)
  pen.rest(60*minute)
  pen.write(1000)
  assert.equal(sessions(e)[0]?.sitting,1000)
  assert.equal(fox(e)?.earned,true)
})

test('a sitting keeps its words when the day is cut down later, and undo gives them back',()=>{
  const e=blankEntry(after), start=midnight+9*60*minute
  recordEdit(e,'word '.repeat(900),start)
  const text=e.text
  recordEdit(e,'',start+minute,start,'deleteByCut')
  recordEdit(e,text,start+2*minute,start,'historyUndo',null,{start:0,end:0,internal:true,origins:[[0,text.length,'typed',after]]})
  recordEdit(e,text+'more '.repeat(100),start+3*minute)
  assert.equal(dailyCount(e),1000)
  assert.equal(sessions(e)[0]?.sitting,1000)
  recordEdit(e,'',start+60*minute,0,'deleteByCut')
  assert.equal(dailyCount(e),0)
  assert.equal(sessions(e)[0]?.sitting,1000)
})

test('words brought back in a later sitting still belong to the one they were written in',()=>{
  const e=blankEntry(after), later=60*minute
  e.origins=[]
  e.sessionTimeline=[[0,700],[later,900],[later+minute,900],[later+2*minute,1200]]
  e.timeline=[[0,700],[later,200],[later+minute,900],[later+2*minute,1200]]
  assert.equal(createSessions()(e,1200).sitting,700)
  // Cutting the older pages leaves the new ones alone.
  e.sessionTimeline=[[0,700],[later,1700],[later+minute,1700]]
  e.timeline=[[0,700],[later,1700],[later+minute,1000]]
  assert.equal(createSessions()(e,1000).sitting,1000)
})

test('a trace too thin to show an unbroken hour proves no sitting',()=>{
  const thin={...blankEntry(after),projectWords:1000,timeline:[[midnight+60*minute,1000]] as TimelinePoint[]}
  assert.equal(sessions(thin)[0]?.sitting,200)
  assert.equal(sessions({...thin,startedAt:midnight})[0]?.sitting,200)
  assert.equal(sessions({...thin,startedAt:midnight+59*minute})[0]?.sitting,1000)
  assert.equal(sessions(day(after,[midnight,1],[midnight+60*minute,1000]))[0]?.sitting,200)
})

test('hourly gains and runs leave out words that were typed twice',()=>{
  const e=blankEntry(after), pen=writer(e,midnight+17*60*minute)
  pen.write(200)
  assert.equal(e.sessionTimeline?.at(-1)?.[1],250)
  assert.equal(keptTimeline(e).at(-1)?.[1],200)
  assert.deepEqual(keptTimeline(e).map(([time])=>time),e.sessionTimeline?.map(([time])=>time))
})

test('a five-minute pause between a page and a manuscript keeps one sitting, independent of goals',()=>{
  const e=blankEntry(after)
  const chapter={id:'c',title:'',text:''}
  const book:Project={id:'p',title:'',kind:'book',archived:false,revision:0,updatedAt:0,chapters:[chapter]}
  recordEdit(e,'page '.repeat(750),midnight)
  const resume=midnight+5*minute
  recordManuscriptEdit(e,book,chapter,'book ',resume)
  recordManuscriptEdit(e,book,chapter,'book '.repeat(249),resume+30000)
  recordManuscriptEdit(e,book,chapter,'book '.repeat(250),resume+59000)
  assert.equal(e.breaks,1)
  assert.equal(sessions(e)[0]?.sitting,1000)
})

test('fresh writing after a cut can earn a full sitting and Nightjar, even on a mixed day',()=>{
  const day=blankEntry(before), next=blankEntry(after)
  const start=midnight-60*minute
  restoreEntry(day,'restored ',start-1)
  recordEdit(day,day.text+'draft '.repeat(500),start)
  recordEdit(day,'restored ',start+1,0,'deleteByCut')
  recordEdit(day,day.text+'new '.repeat(1000),midnight-minute)
  recordEdit(next,'dawn',midnight+minute)
  const {entries}=parseImport('backup.json',exportBackup([day,next]),after)
  const measure=createSessions()
  assert.deepEqual(entries.map(e=>measure(e,badgeCount(e))),[
    {sitting:1000,nightjar:0},{sitting:1001,nightjar:1}
  ])
})

test('rewriting fewer words than an earlier manuscript cut still counts at midnight',()=>{
  const day=blankEntry(before), next=blankEntry(after)
  const chapter={id:'c',title:'',text:''}
  const book:Project={id:'p',title:'',kind:'book',archived:false,revision:0,updatedAt:0,chapters:[chapter]}
  recordManuscriptEdit(day,book,chapter,'draft '.repeat(500),midnight-60*minute)
  recordManuscriptEdit(day,book,chapter,'',midnight-59*minute,'deleteByCut')
  recordManuscriptEdit(day,book,chapter,'dusk',midnight-minute,'insertText')
  recordEdit(next,'dawn',midnight+minute)
  assert.deepEqual(sessions(day,next).at(-1),{sitting:500,nightjar:1})
})

test('rewrites within one sitting cannot earn more than daily credit',()=>{
  const day=blankEntry(after)
  recordEdit(day,'draft '.repeat(600),midnight)
  recordEdit(day,'',midnight+minute,0,'deleteByCut')
  recordEdit(day,'final '.repeat(600),midnight+2*minute)
  assert.equal(sessions(day)[0]?.sitting,600)
})

test('resolving Markdown retracts provisional gains from earlier session samples on both surfaces',()=>{
  for(const manuscript of [false,true]){
    const day=blankEntry(after),chapter={id:'c',title:'',text:''}
    const book:Project={id:crypto.randomUUID(),title:'',kind:'book',archived:false,revision:0,updatedAt:0,chapters:[chapter]}
    const write=(text:string,time:number)=>{
      if(manuscript)recordManuscriptEdit(day,book,chapter,chapter.text+text,time)
      else recordEdit(day,day.text+text,time)
    }
    write('word '.repeat(999),midnight)
    write('&amp',midnight+minute)
    write(';',midnight+2*minute)
    write(' last',midnight+8*minute)
    assert.equal(dailyCount(day),1000)
    const {entries}=parseImport('backup.json',exportBackup([day]),after)
    assert.equal(sessions(...entries)[0]?.sitting,999)
  }
})

test('syntax corrections after a cut cannot remove genuine earlier gains',()=>{
  const day=blankEntry(after)
  recordEdit(day,'draft '.repeat(400),midnight)
  recordEdit(day,'',midnight+minute,0,'deleteByCut')
  for(const char of '&amp;')recordEdit(day,day.text+char,midnight+2*minute+day.text.length)
  recordEdit(day,day.text+' final'.repeat(600),midnight+8*minute)
  assert.deepEqual(day.sessionTimeline?.map(([,total])=>total),[400,400,400,400,1000])
})

test('undo, paste and restore after a cut supply no new session credit',()=>{
  for(const type of ['historyUndo','insertFromPaste','restore']){
    const day=blankEntry(before), next=blankEntry(after)
    const draft='draft '.repeat(500)
    recordEdit(day,draft,midnight-60*minute)
    recordEdit(day,'',midnight-59*minute,0,'deleteByCut')
    if(type==='restore')restoreEntry(day,draft,midnight-minute)
    else recordEdit(day,draft,midnight-minute,0,type)
    recordEdit(next,'dawn',midnight+minute)
    const measure=createSessions()
    measure(day,badgeCount(day))
    assert.equal(measure(next,badgeCount(next)).nightjar,0,type)
  }
})

test('longer pauses split sittings at the prior total and the best sitting survives later edits',()=>{
  const gap=5*minute+1
  const e=day(after,[0,501],[gap,600],[gap+minute,1000],[3*gap,1100],[3*gap+minute,1700])
  assert.equal(sessions(e)[0]?.sitting,700)
  e.timeline.push([3*gap+2*minute,2000],[6*gap,2010])
  e.projectWords=2010
  assert.equal(sessions(e)[0]?.sitting,1000)
})

test('sessions count only credited gains, never cuts followed by undo, a pasted text or an untimed total',()=>{
  const e=day(after,[0,600],[minute,200],[2*minute,600],[3*minute,900])
  assert.equal(sessions(e)[0]?.sitting,900)
  e.entered=450
  assert.equal(sessions(e)[0]?.sitting,450)
  const paste=blankEntry(after)
  recordEdit(paste,'paste '.repeat(1000),midnight,0,'insertFromPaste')
  assert.equal(sessions(paste)[0]?.sitting,0)
  assert.equal(sessions({...e,timeline:[],projectWords:2000,entered:2000})[0]?.sitting,0)
})

test('out-of-order samples use the last value at a timestamp without changing the saved timeline',()=>{
  const e=day(after,[10*minute,1000],[0,800],[0,600])
  e.projectWords=1000
  const saved=structuredClone(e.timeline)
  assert.equal(sessions(e)[0]?.sitting,600)
  assert.deepEqual(e.timeline,saved)
})

test('Nightjar allows ten minutes across local midnight, while a sitting allows five',()=>{
  const first=day(before,[midnight-4*minute,600])
  for(const [pause,sitting,nightjar] of [[5*minute,1000,1],[10*minute,600,1],[10*minute+1,600,0]] as const){
    const next=day(after,[midnight-4*minute+pause,400])
    assert.deepEqual(sessions(first,next),[{sitting:600,nightjar:0},{sitting,nightjar}])
  }
})

test('Nightjar needs credited words on both sides of midnight in the same session',()=>{
  const first=day(before,[midnight-minute,1])
  const next=day(after,[midnight,1])
  const idle=day(before,[midnight-60*minute,1],[midnight-minute,1])
  const later=day(after,[midnight,0],[midnight+11*minute,1])
  assert.equal(sessions(idle,next)[1]?.nightjar,0)
  assert.equal(sessions(first,later)[1]?.nightjar,0)
  assert.equal(sessions(first,{...next,entered:0})[1]?.nightjar,0)
  assert.equal(sessions({...first,entered:0},next)[1]?.nightjar,0)
  assert.equal(sessions(first,{...next,date:'2026-01-02'})[1]?.nightjar,0)
  assert.equal(sessions(first,day(after,[midnight-1,1]))[1]?.nightjar,0)
})

test('the first edit can bridge a coalesced minute, but only a credit gain earns Nightjar',()=>{
  const first=day(before,[midnight-10*minute,1])
  const next=day(after,[midnight+59000,1])
  assert.equal(sessions(first,next)[1]?.nightjar,0)
  next.startedAt=midnight
  assert.equal(sessions(first,next)[1]?.nightjar,1)
  next.timeline=[]
  assert.equal(sessions(first,next)[1]?.nightjar,0)
})
