import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import './dom.mjs'
import {bookStats, type Snapshot} from '../src/bookstats.ts'
import {bookReport} from '../src/bookstats-view.ts'
import {decimal, esc, fold, note, renderInsights} from '../src/insights.ts'
import type {Project} from '../src/types.ts'

const today='2027-01-02'
const text='Anna said the rain never stopped. “It rained,” Anna told Peter. Peter watched the rain, and the rain watched him.\n\n## Later\n\n'+'She was walking slowly along the river because the river was high. '.repeat(20)
const project=(more: Partial<Project>={},texts=[text]): Project=>({id:'p',kind:'book',icon:'article',title:'On Rain',updatedAt:1,revision:1,archived:false,
  chapters:texts.map((text,i)=>({id:'c'+i,title:'',text})),...more})
const words=(html: string)=>{const el=document.createElement('div');el.innerHTML=html;return el.textContent ?? ''}

async function craft(t: TestContext, work: Project, tab=false) {
  const root=document.createElement('div')
  document.body.append(root)
  const {dispose}=renderInsights(root,{entries:new Map(),projects:new Map([[work.id,work]]),...(tab?{}:{projectId:work.id}),today,
    saveTarget:async()=>true,onDay(){},onChapter(){}})
  t.after(()=>{dispose();root.remove()})
  await new Promise(resolve=>setTimeout(resolve,0))
  for (const panel of root.querySelectorAll('details')) panel.dispatchEvent(new window.Event('toggle'))
  return {root,titles:[...root.querySelectorAll('details summary strong')].map(el=>el.textContent),all:root.textContent ?? ''}
}

test('Craft leaves out of an article what belongs to fiction',async t=>{
  const {titles,all}=await craft(t,project()), novel=await craft(t,project({icon:undefined}))
  for (const title of ['Point of view','Cast','Openings and endings']) {
    assert.ok(novel.titles.includes(title),title)
    assert.ok(!titles.includes(title),title)
  }
  for (const title of ['Echoes','Word choice','Senses and pronouns','Longest sentences']) assert.ok(titles.includes(title),title+': '+titles)
  assert.match(all,/Readab|grade|ease/i)
  // The rhythm of its own sentences stays. It isn't compared with other medians.
  assert.match(all,/on average · median/)
  assert.doesNotMatch(all,/chapter|scene|manuscript|point of view|novel|density/i)
  assert.match(all,/0 words written in this article today/)
  // The same minutes as in the Library: 260 words at 230 a minute.
  assert.match(all,/Reading time≈ 1 min/)
  assert.match(all,/assumes 230 words per minute/)
})

test('one with more sections names them',async t=>{
  const {root,all}=await craft(t,project({},[text,'The sun came out. '.repeat(30)]))
  assert.equal(root.querySelector('.ins-chapters th')?.textContent,'Section')
  assert.doesNotMatch(all,/chapter|scene|manuscript|point of view/i)
})

test('the overview lists it as an article',async t=>{
  const {root}=await craft(t,project(),true)
  assert.equal(root.querySelector('.ins-work .ins-title span')?.textContent,'Article')
})

test('Book shows its growth and history without chapters or a scene map',()=>{
  const draft=(date: string,text: string,entered: number): Snapshot=>({projectId:'p',chapterId:'c0',date,text,entered,growth:entered})
  const drafts=[draft('2026-12-30','It rained.',2),draft('2027-01-01',text,200)]
  const render=(work: Project,history: Snapshot[])=>words(bookReport(bookStats(work,history,today),work,today,{esc,decimal,fold,note}))
  for (const all of [render(project(),drafts),render(project(),[]),render(project({},[text,'Sun.']),drafts)]) assert.doesNotMatch(all,/chapter|scene|manuscript/i)
  assert.match(render(project(),drafts),/Article freshness/)
  assert.match(render(project({icon:undefined}),drafts),/Scene map/)
})
