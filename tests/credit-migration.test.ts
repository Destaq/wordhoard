import test from 'node:test'
import assert from 'node:assert/strict'
import {badgeStats} from '../src/badges.ts'
import {blankEntry, dailyCount, iso, migrateCredit, projectSize, recordEdit, recordManuscriptEdit, restoreChapters, shift, vocabularyWords} from '../src/journal.ts'
import {splitScenes} from '../src/scenes.ts'
import {exportBackup, parseImport} from '../src/transfer.ts'
import type {Chapter, DayDraft, Earned, Entry, Project} from '../src/types.ts'
import {hasMain,mainFixture} from './credit-main.ts'
import {stores} from './credit-stores.ts'

const date='2026-12-21'
const projectId='0e42b131-6bc9-405f-b925-852a5ff004f6'
const chapterId='00497fdd-987e-4a65-bad4-45313b3c5797'
const secondId='daaf7106-de29-474e-94fc-59215863eded'
const page='Oak ash\r\n\r\n**pine** elm 🌳'
const prose='Day breaks.\r\n\r\nNight falls.'
const book={id:projectId,title:'Solstice',kind:'book',archived:false,revision:3,updatedAt:1000}
const first={id:chapterId,title:'Dawn',text:prose}
const credit={date,words:2}
const counts={...credit,entered:3,growth:2}
const ledger={entered:5,projectEntered:3,projectGrowth:2}
const earned={bowerbird:'2025-11-18',mushroom:'2025-01-05'}

// These formats shared a backup version. Identify each fixture by the fields
// present in that generation, and specify its original displayed total by hand.
interface Fixture {
  name:string
  daily:number
  entry?:Partial<Entry>
  project?:Partial<Project>
  chapter?:Partial<Chapter>
  draft?:Partial<DayDraft>
  earned?:Earned
}
const formats:Fixture[]=[
  {name:'project total only',daily:6,project:{credit:{...credit,removed:3}}},
  {name:'net words and paste allowance',daily:6,project:{written:4,credit:{...credit,pasted:1}},chapter:{written:4}},
  {name:'chapter cuts',daily:6,entry:{breaksAtGoal:0},project:{written:4,credit:{...credit,cut:1}},
    chapter:{written:4,credit:{...credit,pasted:1}}},
  {name:'word marks and clipboard fingerprint',daily:6,project:{written:3,credit:{...credit,clipboard:'1234567890abcdef:020'}},
    chapter:{written:3,credit:{...credit,marks:'0122'}}},
  {name:'journal paste and manuscript deductions',daily:1,entry:{projectWords:0,journalBulk:1,projectDeficit:2},
    project:{written:4,credit:{date,words:0,removed:2}},chapter:{written:4}},
  {name:'chapter starts, first paste and split draft',daily:6,project:{written:4,target:{words:1000,mode:'atLeast'}},
    chapter:{written:4,startedHere:true,firstPaste:{date,words:1}},draft:{splitIds:[secondId]}},
  {name:'hand entry, signed growth and deleted chapters',daily:3,entry:{...ledger,projectWords:0,projectGrowth:-1},
    project:{written:6,credit:{date,words:0,entered:3,growth:-1},
      removedChapters:[{id:secondId,written:2,credit:{date,words:0,entered:0,growth:-3}}]},
    chapter:{written:4,credit:counts}},
  {name:'existing daily floor',daily:7,entry:{...ledger,legacyCredit:7},project:{written:4,credit:counts},
    chapter:{written:4,credit:counts}},
  {name:'dated growth and size',daily:5,entry:ledger,project:{written:4,credit:counts},
    chapter:{written:4,credit:counts},draft:{entered:3,growth:2,projectSize:4}},
  {name:'joined chapters and structural drafts',daily:5,entry:ledger,project:{written:4,credit:counts},
    chapter:{written:4,credit:{...counts,joinedCuts:1,joinedRewrites:1},joinedIds:[secondId]},
    draft:{entered:3,growth:2,joinedCuts:1,joinedRewrites:1,projectSize:4,kind:'structure'}},
  {name:'badge exclusions and separate timeline',daily:5,entry:{...ledger,nonWriting:1,projectNonWriting:1,
    badgePeak:4,badgeTimeline:[[1000,4]]},project:{written:4,credit:{...counts,nonWriting:1}},
    chapter:{written:4,credit:{...counts,nonWriting:1,pastNonWriting:1}},draft:{chapterWords:1,projectWords:1}},
  {name:'typed ranges, chapter activity and permanent badges',daily:5,earned,
    entry:{...ledger,typed:[0,7],sessionTimeline:[[1000,5]],badgeActiveMs:1000},project:{written:4,credit:counts},
    chapter:{written:4,typed:[0,10],credit:{...counts,chapterEntered:1,chapterGrowth:1}},
    draft:{typed:[0,10],chapterWords:1,projectWords:2}},
  {name:'manuscript total without a dated chapter',daily:5,earned,entry:ledger,project:{written:4,credit:counts},
    chapter:{written:4,credit:counts},draft:{chapterId:'',title:'',text:'',projectWords:2}},
  {name:'import size and transferred activity',daily:5,earned,entry:ledger,
    project:{written:4,credit:{...counts,imported:2}},chapter:{written:4,credit:{...counts,movedEntered:1,movedGrowth:1}},
    draft:{entered:3,growth:2,movedEntered:1,movedGrowth:1}},
  {name:'edit growth and character-coded origins',daily:5,entry:{...ledger,entered:7,projectGrowth:3,projectEdits:1,journalEdits:1},
    project:{written:3,credit:{...counts,growth:3,editGrowth:1}},
    chapter:{written:3,origins:'ptte',credit:{...counts,growth:3,editGrowth:1}},draft:{entered:3,growth:3,editGrowth:1}},
  {name:'import, writing and vocabulary ranges',daily:4,earned,entry:{...ledger,importRanges:[0,7],typed:[9,page.length]},
    project:{written:2,credit:{...counts,growth:4,imported:2,remainingImport:2}},
    chapter:{written:2,importRanges:[0,11],writing:[11,prose.length],typed:[15,20],credit:{...counts,growth:4,remainingImport:2}},
    draft:{entered:3,growth:4,remainingImport:2,typed:[15,20]}},
  {name:'merged navigation and badges',daily:4,earned,entry:{...ledger,journalEdits:2,typed:[0,7]},
    project:{written:3,credit:counts},chapter:{written:3,origins:'gptt',typed:[15,20],writing:[11,prose.length],credit:counts}},
]

test('unversioned dated pages before custom goals and manuscripts',()=>{
  const raw={entries:[{date,text:page,revision:1}]}
  const [day]=parseImport('early.json',JSON.stringify(raw),date).entries
  assert.ok(day)
  migrateCredit(day,[])
  assert.equal(day.text,page)
  assert.deepEqual([dailyCount(day),day.floor,vocabularyWords(day)],[4,4,[]])
})

for (const fixture of formats) test('migrate '+fixture.name,()=>{
  const source={
    version:1,
    entries:[{date,text:page,revision:3,updatedAt:1000,goal:750,projectWords:2,...fixture.entry}],
    projects:[{...book,...fixture.project,chapters:[{...first,...fixture.chapter}]}],
    dayDrafts:[{date,projectId,projectTitle:book.title,chapterId,title:first.title,text:prose,updatedAt:1000,...fixture.draft}],
    earned:fixture.earned,
  }
  const data=parseImport('old.json',JSON.stringify(source),date)
  const entry=data.entries[0], project=data.projects[0], chapter=project?.chapters[0]
  assert.ok(entry && project && chapter)
  migrateCredit(entry,data.projects)
  assert.deepEqual([dailyCount(entry),entry.floor],[fixture.daily,fixture.daily])
  assert.deepEqual([entry.text,chapter.text],[page,prose])
  assert.deepEqual(entry.origins,[[0,page.length,'legacy']])
  for(const field of ['badgePeak','badgeTimeline','entered','projectGrowth','nonWriting','journalBulk','projectDeficit'])
    assert.equal(Object.hasOwn(entry,field),false,field)
  assert.ok(Array.isArray(chapter.origins) && chapter.origins.every(run=>run[2]==='legacy'))
  // Before lifetime counters, the manuscript total is the only known credit.
  const bookCredit=fixture.project?.written??credit.words
  const chapterCredit=fixture.chapter?.written??bookCredit
  if (fixture.project?.written!==undefined) assert.equal(project.written,bookCredit)
  if (fixture.chapter?.written!==undefined) assert.equal(chapter.written,chapterCredit)
  assert.deepEqual([project.frozen,chapter.frozen],[bookCredit,chapterCredit])
  assert.deepEqual(data.dayDrafts,source.dayDrafts)
  const stats=badgeStats(data.entries,data.projects,date,data.dayDrafts)
  assert.equal(stats.daily.get(date),fixture.daily)
  assert.equal(stats.badges.find(b=>b.key==='bowerbird')?.value,0)
  assert.equal(stats.badges.find(b=>b.key==='wordsmith')?.value,0)
  const saved=exportBackup(data.entries,data.projects,data.dayDrafts,data.earned)
  const copy=parseImport('new.json',saved,date)
  const day=copy.entries[0], p=copy.projects[0], c=p?.chapters[0]
  assert.ok(day && p && c)
  migrateCredit(day,copy.projects)
  assert.deepEqual(copy,{...data,version:2,revisions:[],projectRevisions:[]})
  assert.deepEqual(copy.earned,source.earned)
  recordEdit(day,'',2000,0,'deleteByCut')
  recordManuscriptEdit(day,p,c,'',3000,'deleteByCut')
  // A book may already have more credit than its surviving chapters.
  assert.deepEqual([dailyCount(day),p.written,c.written],[fixture.daily,bookCredit,chapterCredit])
  recordManuscriptEdit(day,p,c,'Tomorrow',4000)
  assert.deepEqual([dailyCount(day),p.written,c.written],[fixture.daily+1,bookCredit+1,chapterCredit+1])
  assert.deepEqual(vocabularyWords(c),['Tomorrow'])
  assert.deepEqual(copy.earned,source.earned)
})

// Navigation audit, older word locations. All three passages are identical,
// so no text diff or distribution by chapter size can locate the middle one.
for (const day of [date,'2026-12-22']) for (const encoding of ['marks','origins','writing','typed']) {
  test('split on '+day+' preserves the credited middle scene from '+encoding,()=>{
    const divider=day===date?'\n\n⁂\n\n':'\r\n\r\n⁂\r\n\r\n'
    const scene='snow '.repeat(100).trim(), text=[scene,scene,scene].join(divider)
    const start=scene.length+divider.length
    const placement=encoding==='writing'||encoding==='typed'?{[encoding]:[start,start+scene.length]}:
      encoding==='marks'?{credit:{date,words:100,marks:'0'.repeat(100)+'2'.repeat(100)+'0'.repeat(100)}}:
      {credit:{date,words:100},origins:'g'.repeat(100)+'t'.repeat(100)+'g'.repeat(100)}
    const source={entries:[{date,text:'',projectWords:100,revision:1}],projects:[
      {...book,written:100,credit:{date,words:100},chapters:[{...first,text,written:100,...placement}]},
    ]}
    const data=parseImport('old.json',JSON.stringify(source),date)
    const entry=data.entries[0], p=data.projects[0], c=p?.chapters[0]
    assert.ok(entry && p && c)
    migrateCredit(entry,data.projects)
    const current=day===date?entry:blankEntry(day)
    const parts=splitScenes(p,c,current)
    assert.deepEqual(parts.map(part=>part.text),[scene,scene,scene])
    assert.deepEqual(parts.map(part=>part.written),[0,100,0])
    assert.deepEqual(parts.flatMap(part=>vocabularyWords(part)),[])
    assert.equal(p.written,100)
    assert.equal(dailyCount(entry),100)
    assert.equal(dailyCount(current),day===date?100:0)
  })
}

test('a missing manuscript floor never turns tracked writing into legacy credit',()=>{
  for(const old of [0,2])for(const keepTotals of [true,false]){
    const entry=blankEntry(date)
    const chapter:Chapter={...first,text:old?'Old page. ':'',written:old}
    const p:Project={...book,kind:'book',chapters:[chapter]}
    recordManuscriptEdit(entry,p,chapter,chapter.text+'Moon and tide.',1000)
    delete p.frozen
    if(!keepTotals){
      delete p.written
      delete p.credit
    }
    const restored=parseImport('backup.json',exportBackup([entry],[p]),date)
    const day=restored.entries[0], project=restored.projects[0], c=project?.chapters[0]
    assert.ok(day && project && c)
    recordManuscriptEdit(day,project,c,c.text+' Rain.',2000)
    assert.deepEqual([project.frozen,project.written,c.written,project.credit?.words,dailyCount(day)],
      [old,old+4,old+4,4,4])
  }
})

test('a negative chapter balance from an old cut cannot block saving or consume fresh credit',()=>{
  const old={...first,written:-2,credit:{date,words:0}}
  const p:Project={...book,kind:'book',written:0,chapters:[old]}
  const tomorrow=blankEntry('2026-12-22')
  migrateCredit(tomorrow,[p])
  assert.equal(old.written,0)
  recordManuscriptEdit(tomorrow,p,old,prose+' Again',2000)
  const saved=parseImport('backup.json',exportBackup([tomorrow],[p]),tomorrow.date)
  const c=saved.projects[0]?.chapters[0]
  assert.deepEqual([c?.text,c?.frozen,c?.written,dailyCount(saved.entries[0])],[prose+' Again',0,1,1])
})

test('main’s book balance survives the upgrade, editing and version history in each store',{skip:!hasMain},async t=>{
  const main:typeof import('../src/journal.ts')=await import((await mainFixture(t))+'/journal.ts')
  const document=Object.assign(new EventTarget(),{querySelector:()=>new EventTarget()})
  Object.assign(globalThis,{document,window:new EventTarget()})
  const store=await import('../src/store.ts'), each=stores(t)
  const today=iso(), text='rain '.repeat(500)
  const cases=['move','overlap','split','join','delete','delete-old','restore']
  for(const op of cases)await each(async name=>{
    const a:Chapter={...first,text:''}, b:Chapter={id:secondId,title:'Two',text:''}
    const parts=op==='split' || op==='join'
    const p:Project={...book,kind:'book',revision:0,chapters:parts?[a]:[a,b]}
    const overnight=op==='overlap' || op==='delete-old'
    let e=main.blankEntry(overnight?shift(today,-1):today)
    const path=`projects/${p.id}` as const
    async function save(project:Project,activity:Entry){
      const saved=await store.api(path,'PUT',{...project,activity,projectSize:projectSize(project),
        editedChapters:project.chapters.map(c=>c.id)})
      assert.ok(saved.activity)
      project.revision=saved.revision
      activity.revision=saved.activity.revision
      assert.equal(saved.written,project.written,op+' in '+name)
    }
    main.recordManuscriptEdit(e,p,a,text,1)
    await save(p,e)
    if(overnight)e=main.blankEntry(today)
    if(parts){
      main.splitChapter(a,b,text.length/2,p,e)
      p.chapters.push(b)
      if(op==='join'){
        await save(p,e)
        main.joinChapters(a,b,e.date,p.chapters)
        p.chapters.pop()
      }
    }else if(op==='move' || op==='overlap'){
      main.recordManuscriptEdit(e,p,a,'',2,'deleteByCut',null,0,{start:0,end:text.length})
      main.recordManuscriptEdit(e,p,b,text,3,op==='move'?'insertFromPaste':'insertText',text,0,
        {start:0,end:0,internal:op==='move'})
      assert.deepEqual([a.written,b.written],op==='move'?[0,0]:[500,500])
    }else{
      const before=structuredClone(p.chapters)
      main.restoreChapters(e,p,[b],2)
      if(op==='restore'){
        await save(p,e)
        main.restoreChapters(e,p,before,3)
      }
    }
    await save(p,e)
    const total=op==='delete'?0:500, daily=main.dailyCount(e)
    assert.equal(p.written,total)
    async function reopen(extra=0){
      await store.loadAll()
      const project=store.projects.get(p.id), day=store.entryFor(today)
      assert.ok(project)
      assert.deepEqual([project.frozen,project.written,dailyCount(day)],[total,total+extra,daily+extra],op+' in '+name)
      if(op==='move')assert.deepEqual(project.chapters.map(c=>c.frozen),[0,0])
      if(op==='delete-old')assert.equal(project.chapters.at(-1)?.frozen,0)
      return {project,day}
    }
    const {project,day}=await reopen()
    project.title='Renamed'
    project.revision=(await store.api(path,'PUT',project)).revision
    const current=project.chapters.at(-1)
    assert.ok(current)
    recordManuscriptEdit(day,project,current,current.text+'!',4)
    await save(project,day)
    const upgraded=await reopen()
    const [old]=(await store.api(`${path}/revisions/1`)).projects
    assert.ok(old)
    restoreChapters(upgraded.day,upgraded.project,old.chapters)
    await save(upgraded.project,upgraded.day)
    const restored=await reopen(), c=restored.project.chapters[0]
    assert.equal(c?.text,text)
    assert.ok(c)
    recordManuscriptEdit(restored.day,restored.project,c,text+'sky',5)
    await save(restored.project,restored.day)
    const edited=await reopen(1), cut=edited.project.chapters[0]
    assert.ok(cut)
    // On the next day the stores trim the cut word from the bank, forcing
    // a fresh server-side total independent of the editor's calculation.
    const tomorrow=store.entryFor(shift(today,1))
    recordManuscriptEdit(tomorrow,edited.project,cut,text,6,'deleteByCut')
    await save(edited.project,tomorrow)
    await store.loadAll()
    assert.equal(store.projects.get(p.id)?.written,total)
    assert.equal(dailyCount(store.entries.get(today)),daily+1)
    t.diagnostic(name+' · '+op)
  })
})
