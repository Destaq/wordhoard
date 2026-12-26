import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import './dom.mjs'
import {badgeStats} from '../src/badges.ts'
import {createEditor, installClipboard} from '../src/editor.ts'
import {badgeCount, blankEntry, dailyCount, done, importProject, recordEdit,
  recordManuscriptEdit, restoreChapters, shift, splitChapter} from '../src/journal.ts'
import {markdown} from '../src/markdown.ts'
import {projected} from '../src/origins.ts'
import {exportBackup, parseImport} from '../src/transfer.ts'
import type {Chapter, DayDraft, Entry, OriginRun, Project, RunId} from '../src/types.ts'

Object.defineProperty(globalThis,'HTMLTextAreaElement',{value:window.HTMLTextAreaElement})
installClipboard()

const monday='2026-12-21', tuesday=shift(monday,1)
const paragraph='rain '.repeat(200).trim()
const writing=' snow'.repeat(200)
function manuscript(){
  const chapter:Chapter={id:'00497fdd-987e-4a65-bad4-45313b3c5797',title:'Dawn',text:''}
  const book:Project={id:'0e42b131-6bc9-405f-b925-852a5ff004f6',title:'Solstice',kind:'book',archived:false,
    revision:0,updatedAt:0,chapters:[chapter]}
  return {chapter,book}
}

function checkCredit(day:Entry,words:number,book?:Project){
  assert.deepEqual([dailyCount(day),badgeCount(day)],[words,words])
  if(book)assert.deepEqual([book.written,book.chapters[0]?.written],[words,words])
}

function badge(key:string,days:Entry[],book:Project,drafts:DayDraft[]=[]){
  const today=days.at(-1)
  assert.ok(today)
  const result=badgeStats(days,[book],today.date,drafts).badges.find(b=>b.key===key)
  assert.ok(result)
  return [result.value,result.earned]
}

function editor(t:TestContext,surface:string,today:()=>Entry,book:Project,chapter:Chapter){
  const doc=surface==='journal'?today():chapter
  const ed=createEditor(undefined,[],undefined,undefined,()=>doc)
  ed.addEventListener('input',ev=>{
    if(surface==='journal')recordEdit(today(),ed.value,1,0,ev.inputType,ev.data,ed.selectionBeforeInput)
    else recordManuscriptEdit(today(),book,chapter,ed.value,1,ev.inputType,ev.data,0,ed.selectionBeforeInput)
  })
  document.body.append(ed)
  ed.value=doc.text
  ed.focus()
  ed.setSelectionRange(ed.value.length)
  t.after(()=>{ed.dispose();ed.remove()})
  return {ed,doc}
}

function clipboard(target:HTMLElement,action:'copy'|'paste'|'cut',clipboardData=new DataTransfer()){
  target.dispatchEvent(new ClipboardEvent(action,{clipboardData,bubbles:true,cancelable:true}))
  return clipboardData
}

function pasteSource(source:'external'|'reader'){
  if(source==='external'){
    const clip=new DataTransfer()
    clip.setData('text/plain',paragraph)
    return clip
  }
  const view=document.createElement('article')
  view.className='prose'
  view.innerHTML=markdown(paragraph)
  document.body.append(view)
  const selection=document.getSelection(), p=view.querySelector('p')
  assert.ok(selection && p)
  const range=document.createRange()
  range.selectNodeContents(p)
  selection.removeAllRanges()
  selection.addRange(range)
  const clip=clipboard(view,'copy')
  view.remove()
  return clip
}

for(const surface of ['journal','manuscript']){
  for(const source of ['external','reader'] as const){
    test(surface+' cuts remove all typed credit after a 200-word '+source+' paste',t=>{
      const day=blankEntry(tuesday), {book,chapter}=manuscript()
      const clip=pasteSource(source)
      const {ed,doc}=editor(t,surface,()=>day,book,chapter)
      clipboard(ed,'paste',clip)
      assert.equal(doc.text,paragraph)
      assert.deepEqual(doc.origins,[[0,paragraph.length,'pasted']])
      ed.insertText(writing)
      const project=surface==='journal'?undefined:book
      checkCredit(day,200,project)
      ed.setSelectionRange(paragraph.length,ed.value.length)
      clipboard(ed,'cut')
      assert.equal(doc.text,paragraph)
      checkCredit(day,0,project)
      ed.insertText(' sleet'.repeat(550))
      checkCredit(day,550,project)
      assert.deepEqual(badge('hatchling',[day],book),[0,false])
    })
  }

  test('a bulk paste after cutting 200 '+surface+' words cannot revive their credit',t=>{
    const day=blankEntry(tuesday), {book,chapter}=manuscript()
    const {ed,doc}=editor(t,surface,()=>day,book,chapter)
    const project=surface==='journal'?undefined:book
    ed.insertText(writing)
    checkCredit(day,200,project)
    ed.setSelectionRange(0,ed.value.length)
    clipboard(ed,'cut')
    checkCredit(day,0,project)
    clipboard(ed,'paste',pasteSource('external'))
    assert.equal(doc.text,paragraph)
    checkCredit(day,0,project)
  })

  test('an unfinished '+surface+' link destination counts as visible prose and settles on reopening',()=>{
    const day=blankEntry(monday), {book,chapter}=manuscript()
    day.goal=2
    const text='[Source](h'
    for(const ch of text){
      if(surface==='journal')recordEdit(day,day.text+ch,1)
      else recordManuscriptEdit(day,book,chapter,chapter.text+ch,1)
    }
    function verify(entry:Entry,project:Project){
      assert.equal(surface==='journal'?entry.text:project.chapters[0]?.text,text)
      checkCredit(entry,2,surface==='journal'?undefined:project)
      assert.equal(done(entry),entry!==day)
      assert.deepEqual(badge('bowerbird',[entry],project),[2,false])
    }
    verify(day,book)
    const data=parseImport('saved.json',exportBackup([day],[book]),monday)
    const entry=data.entries[0], project=data.projects[0]
    assert.ok(entry && project)
    verify(entry,project)
  })
}

test('undoing punctuation in yesterday’s import does not penalize today’s writing',t=>{
  const yesterday=blankEntry(monday), {book,chapter}=manuscript()
  chapter.text=paragraph
  importProject(yesterday,book)
  let day=yesterday
  const {ed}=editor(t,'manuscript',()=>day,book,chapter)
  ed.insertText('.')
  assert.equal(chapter.text,paragraph+'.')
  day=blankEntry(tuesday)
  ed.undo()
  assert.equal(chapter.text,paragraph)
  assert.deepEqual(chapter.origins,[[0,paragraph.length,'imported']])
  checkCredit(day,0,book)
  ed.insertText(writing)
  checkCredit(day,200,book)
  checkCredit(yesterday,0)
})

test('restoring yesterday’s imported version removes today’s replaced credit',()=>{
  const yesterday=blankEntry(monday), today=blankEntry(tuesday), {book,chapter}=manuscript()
  chapter.text=paragraph
  importProject(yesterday,book)
  const version=structuredClone(book.chapters)
  recordManuscriptEdit(yesterday,book,chapter,'',1)
  recordManuscriptEdit(today,book,chapter,writing,2)
  checkCredit(today,200,book)
  restoreChapters(today,book,version)
  const restored=book.chapters[0]
  assert.ok(restored)
  assert.equal(restored.text,paragraph)
  assert.deepEqual(restored.origins,[[0,paragraph.length,'imported']])
  checkCredit(today,0,book)
  recordManuscriptEdit(today,book,restored,restored.text+' sleet'.repeat(550),3)
  checkCredit(today,550,book)
  assert.deepEqual(badge('hatchling',[yesterday,today],book),[0,false])
})

test('deleting today’s split paragraph cannot leave a tenth chapter for Swan',()=>{
  const yesterday=blankEntry(monday), today=blankEntry(tuesday), {book,chapter}=manuscript()
  const tail:Chapter={id:'second',title:'',text:''}
  recordManuscriptEdit(yesterday,book,chapter,paragraph,1)
  recordManuscriptEdit(today,book,chapter,paragraph+'\n\n'+writing.trim(),2)
  splitChapter(chapter,tail,paragraph.length,book,today)
  book.chapters.push(tail)
  assert.deepEqual(book.chapters.map(c=>c.written),[200,200])
  recordManuscriptEdit(today,book,tail,'',3)
  checkCredit(yesterday,200)
  checkCredit(today,0)
  assert.equal(book.written,200)
  assert.deepEqual(book.chapters.map(c=>c.written),[200,0])
  for(let i=0;i<8;i++){
    const extra:Chapter={id:'extra'+i,title:'',text:''}
    book.chapters.push(extra)
    recordManuscriptEdit(today,book,extra,'fog '.repeat(100),4+i)
  }
  assert.deepEqual(badge('swan',[yesterday,today],book),[9,false])
  recordManuscriptEdit(today,book,tail,'sun '.repeat(100),12)
  assert.deepEqual(badge('swan',[yesterday,today],book),[10,true])
})

test('Salmon loses deleted split writing even when the new chapter gains 500 other words',()=>{
  const old=blankEntry(shift(tuesday,-60)), today=blankEntry(tuesday), {book,chapter}=manuscript()
  const tail:Chapter={id:'second',title:'',text:''}
  recordManuscriptEdit(old,book,chapter,'Rain.',1)
  assert.ok(Array.isArray(chapter.origins))
  const draft:DayDraft={date:old.date,projectId:book.id,projectTitle:book.title,chapterId:chapter.id,
    title:chapter.title,text:chapter.text,origins:chapter.origins,updatedAt:1,chapterWords:1,projectWords:1}
  const salmon=()=>badge('salmon',[old,today],book,[draft])
  recordManuscriptEdit(today,book,chapter,chapter.text+' snow'.repeat(499),2)
  splitChapter(chapter,tail,draft.text.length,book,today)
  book.chapters.push(tail)
  assert.deepEqual(salmon(),[499,false])
  recordManuscriptEdit(today,book,tail,'',3)
  assert.deepEqual(salmon(),[0,false])
  recordManuscriptEdit(today,book,tail,'sun '.repeat(500),4)
  recordManuscriptEdit(today,book,chapter,chapter.text+' Sun.',5)
  checkCredit(today,501)
  assert.deepEqual(salmon(),[1,false])
  recordManuscriptEdit(today,book,chapter,chapter.text+' sleet'.repeat(499),6)
  assert.deepEqual(salmon(),[500,true])
})

test('passing over imported text finds the same credit as looking at each of its words', () => {
  const lines = ['Rain fell.', 'well-known', 'don’t', 'שלום 🌙', '', '1887', 'e\u0301t\u00e9 x', '“*Come* here,” she **said**.', 'un*believ*able', '> *quoted*', 'A &amp; B', '***',
    '| a *b* | c |\n|---|---|\n| d | e |', '- `one`'], ids = Array.from({length:5}, () => crypto.randomUUID())
  let seed = 5
  const random = (n: number) => (seed = seed * 48271 % 2147483647) % n
  for (let i = 0; i < 400; i++) {
    const text = Array.from({length:random(40) + 1}, () => lines[random(lines.length)]).join('\n') + '\nEnd'
    const origins: OriginRun[] = [], runIds: Record<string, RunId> = {}
    for (let at = 0; at < text.length;) {
      const end = Math.min(text.length, at + 1 + random(random(3) ? 60 : 4)), kind = (['typed', 'short paste', 'pasted', 'legacy'] as const)[random(4)] ?? 'pasted'
      if (kind !== 'pasted' && random(4)) {
        runIds[origins.length] = [ids[random(5)] ?? '', at]
        origins.push([at, end, kind, random(2) ? monday : tuesday])
      } else origins.push([at, end, 'pasted'])
      at = end
    }
    // Pasted text with a date earns nothing either, but isn't passed over.
    const slow = origins.map((run): OriginRun => run[3] ? run : [run[0], run[1], 'pasted', monday])
    assert.deepEqual(projected({text, origins, ids:runIds}, tuesday), projected({text, origins:slow, ids:runIds}, tuesday), text)
  }
})
