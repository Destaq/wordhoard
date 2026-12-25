import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import './dom.mjs'
import {renderInsights} from '../src/insights.ts'
import {blankEntry,recordEdit,recordManuscriptEdit} from '../src/journal.ts'
import type {Entry,Project} from '../src/types.ts'

const today='2026-12-20', at=(h:number,m=0)=>Date.parse(today+'T00:00:00')+(h*60+m)*60000
async function daily(t:TestContext, e:Entry, books:Project[]=[]){
  const root=document.createElement('div')
  document.body.append(root)
  const view=renderInsights(root,{entries:new Map([[today,e]]),projects:new Map(books.map(p=>[p.id,p])),today,day:today,
    onDay(){},onChapter(){},saveTarget:async()=>true})
  t.after(()=>{view.dispose();root.remove()})
  // The Node fallback runs the same analysis on the next tick.
  await new Promise(resolve=>setTimeout(resolve,0))
  for(const panel of root.querySelectorAll('details'))panel.dispatchEvent(new window.Event('toggle'))
  return {root,folds:[...root.querySelectorAll('summary strong')].map(s=>s.textContent)}
}
const scene='Rain fell on the harbour. I watched the rain softly, and Mara laughed. “Come in,” she said. '

test('Daily shows the detailed report for that entry and its sittings, without the book-only parts',async t=>{
  const e=blankEntry(today)
  recordEdit(e,scene.repeat(10),at(9))
  recordEdit(e,scene.repeat(14),at(10,30))
  const {root,folds}=await daily(t,e)
  for(const name of ['Sittings','Echoes','Cast','Tone and feelings','Openers and paragraphs','Dialogue and tags',
    'Style flags','Readability','Word choice','Senses and point of view','Time and tense','Longest sentences'])
    assert.ok(folds.includes(name),name)
  for(const name of ['Point of view','Openings and endings','Chapter by chapter'])assert.equal(folds.includes(name),false,name)
  assert.equal(root.querySelector('.ins-report')?.getAttribute('aria-busy'),'false')
  const text=root.textContent??''
  assert.match(text,/2 sittings · up to 170 words/)
  assert.match(text,/9:00 am\s+170/)
  assert.match(text,/10:30 am\s+68/)
  // An entry has no chapter to jump to.
  assert.equal(root.querySelector('[data-open-chapter]'),null)
  assert.ok(root.querySelector('.ins-excerpts mark'))
  assert.equal(root.querySelector('.craft-density'),null)
})

test('Daily stays quiet about a few lines, manuscript-only days and empty days',async t=>{
  const short=blankEntry(today)
  recordEdit(short,'Too tired tonight.',at(22))
  const {root,folds}=await daily(t,short)
  assert.deepEqual(folds,[])
  assert.match(root.textContent??'',/3 words, 3 distinct\. Entries of 50 words or more/)

  const c={id:'c',title:'',text:''}, day=blankEntry(today)
  const book:Project={id:'p',title:'Book',kind:'book',archived:false,revision:1,updatedAt:1,chapters:[c]}
  recordManuscriptEdit(day,book,c,scene.repeat(10),at(9))
  const only=await daily(t,day,[book])
  assert.equal(only.root.querySelector('.ins-report'),null)
  assert.match(only.root.textContent??'',/Manuscripts \+170/)

  const blank=await daily(t,blankEntry(today))
  assert.match(blank.root.textContent??'',/No writing recorded for this day/)
})
