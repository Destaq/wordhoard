import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {env} from 'node:process'
import test from 'node:test'
import './dom.mjs'
import type {Editor} from '../src/editor.ts'
import type {Entry} from '../src/types.ts'

function get<T extends HTMLElement=HTMLElement>(selector:string) {
  const node=document.querySelector<T>(selector)
  assert.ok(node,selector)
  return node
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0))
async function click(selector:string) {
  get(selector).click()
  await tick()
}

test('calendar labels and Stats in a running journal',async t=>{
  const zone=env.TZ
  t.after(()=>{if (zone) env.TZ=zone; else delete env.TZ})
  env.TZ='America/Los_Angeles'
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,31,23,59,58)})
  const {blankEntry,iso}=await import('../src/journal.ts')
  const day={...blankEntry(iso()),goal:1,revision:1}
  const next={...blankEntry('2027-01-01'),text:'First light.',revision:1}
  // Tomorrow's page would hold the writing day, so its words arrive after
  // midnight. A later date must stay out of every total.
  const later={...blankEntry('2027-02-01'),text:'Not yet.',revision:1}
  const index=await readFile(new URL('../public/index.html',import.meta.url),'utf8')
  document.body.innerHTML=index.split('<body>')[1]?.split('</body>')[0] ?? ''
  function stub(obj:object,name:string,value:unknown) {
    const original=Object.getOwnPropertyDescriptor(obj,name)
    Object.defineProperty(obj,name,{value,configurable:true})
    t.after(()=>{
      if (original) Object.defineProperty(obj,name,original)
      else Reflect.deleteProperty(obj,name)
    })
  }
  stub(document,'fonts',{ready:Promise.resolve()})
  stub(globalThis,'setInterval',()=>0)
  stub(globalThis,'requestAnimationFrame',()=>0)
  const timer=setTimeout
  stub(globalThis,'setTimeout',(fn:()=>void,ms:number)=>ms?0:timer(fn,0))
  for (const name of ['Event','location','localStorage','matchMedia','getComputedStyle','scrollY','innerHeight'] as const)
    stub(globalThis,name,window[name])
  stub(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    if (url.endsWith('/close')) return Response.json({survivors:{}})
    if (url.endsWith('/badges')) return Response.json(JSON.parse(String(init.body)))
    if (init.method==='PUT') {
      const data:Entry=JSON.parse(String(init.body))
      data.revision++
      return Response.json(data)
    }
    return Response.json({entries:[day,later],projects:[],dayDrafts:[]})
  })
  await import('../src/app.ts')
  const {entries}=await import('../src/store.ts')
  const helpers=await import('../src/insights.ts')
  const {changeRows}=await import('../src/bookstats-view.ts')
  const {renderHabitStats}=await import('../src/habitstats-view.ts')
  await tick()

  await t.test('a one-word goal and one-word work both use the singular',async()=>{
    const editor=get<Editor>('#editor')
    editor.focus()
    editor.insertText('Hello')
    const toast=get('#toast').textContent
    await click('[data-action=month]')
    assert.match(get('.modal-body').textContent ?? '',/1 word over 1 day · 1 goal reached/)
    await click('[data-action=close]')
    await click('[data-go=stats]')
    await tick()
    await tick()
    const numbers=get('.ins-numbers').querySelectorAll('span')
    assert.deepEqual([toast,numbers[0]?.textContent,numbers[2]?.textContent],
      ['Daily goal reached. 1 word.','1 word','1 word / sentence'])
  })
  await t.test('Daily follows today over New Year and reloads the journal for Overview',async()=>{
    assert.equal(get('.ins-history dd').textContent,'1')
    await click('[data-do=daily]')
    assert.equal(get<HTMLInputElement>('[data-change=date]').value,day.date)
    t.mock.timers.tick(3000)
    entries.set(next.date,next)
    window.dispatchEvent(new Event('focus'))
    await tick()
    const picker=get<HTMLInputElement>('[data-change=date]')
    assert.equal(picker.max,next.date)
    assert.equal(picker.value,next.date)
    assert.equal(get<HTMLButtonElement>('[data-do=next]').disabled,true)
    await click('[data-do=overview]')
    await tick()
    await tick()
    assert.equal(get('.ins-numbers b').textContent,'3')
    assert.equal(get('.ins-history dd').textContent,'2')
    await click('[data-do=daily]')
    await click('[data-do=open]')
    assert.equal(get<Editor>('#editor').dataset.date,next.date)
  })
  await t.test('a selected earlier day stays selected across midnight',async()=>{
    await click('[data-go=stats]')
    await click('[data-do=daily]')
    await click('[data-do=prev]')
    t.mock.timers.tick(86400000)
    window.dispatchEvent(new Event('focus'))
    await tick()
    assert.equal(get<HTMLInputElement>('[data-change=date]').value,day.date)
    assert.equal(get<HTMLInputElement>('[data-change=date]').max,'2027-01-02')
    await click('[data-do=next]')
    assert.equal(get<HTMLInputElement>('[data-change=date]').value,next.date)
    await click('[data-do=now]')
    assert.equal(get<HTMLInputElement>('[data-change=date]').value,'2027-01-02')
  })
  await t.test('a zone change updates the page heading and keeps dated history on its recorded day',async()=>{
    await click('[data-go=today]')
    env.TZ='Asia/Tokyo'
    t.mock.timers.tick(8*3600000)
    window.dispatchEvent(new Event('focus'))
    await tick()
    const date='2027-01-03'
    assert.equal(get<Editor>('#editor').dataset.date,date)
    assert.equal(get('.day-top h1').textContent,'Sunday, January 3rd, 2027')
    assert.equal(get('.month-title').textContent,'January 2027')
    assert.match(changeRows([{date,added:1,removed:0,baseline:0,total:1}]),/3 Jan 2027/)
    const run={date,words:2,minutes:1}
    const pace={longest:run,warmup:null}
    const html=renderHabitStats({...pace,hours:[],journalCounts:new Map(),vocabulary:new Map(),
      trend:new Map([['2026-12',pace],['2027-01',pace]])},'2027-01',date,helpers)
    assert.match(html,/January 3, 2027/)
    assert.match(html,/Jan 2027, 1 minute/)
  })
  await t.test('today’s title and accessible name follow edits within the same goal state',()=>{
    const editor=get<Editor>('#editor')
    editor.focus()
    editor.insertText('One')
    editor.insertText(' two three four five')
    const today=get('.days [aria-current=date]')
    assert.match(today.title,/ · 5 words$/)
    assert.equal(today.getAttribute('aria-label'),today.title)
  })
  await t.test('the goal check stays in place while the words and the calendar around it change',()=>{
    const editor=get<Editor>('#editor')
    editor.insertText(' more'.repeat(750))
    const check=get('#wordcount').querySelector('svg'),day=get('.days [aria-current=date]').querySelector('svg')
    assert.ok(check && day)
    for (const word of [' six',' seven',' eight']) {
      editor.insertText(word)
      window.dispatchEvent(new window.Event('creditsettled'))
      assert.ok(get('#wordcount').querySelector('svg')===check)
      assert.ok(get('.days [aria-current=date]').querySelector('svg')===day)
    }
    assert.match(get('#wordcount').textContent,/^758 words/)
    assert.match(get('.days [aria-current=date]').title,/ · 758 words · Goal reached$/)
  })
  await t.test('Daily pace disambiguates the repeated hour with offsets on the label and ticks',()=>{
    env.TZ='Europe/Prague'
    const entry=blankEntry('2026-10-25')
    entry.text='Dawn'
    entry.timeline=[[Date.parse('2026-10-25T02:59:00+02:00'),0],[Date.parse('2026-10-25T02:01:00+01:00'),1]]
    const day=entry.date
    const chart=()=>helpers.daily({day,today:day,month:'2026-10',entries:new Map([[day,entry]]),projects:new Map(),
      sources:[],source:'day',chapter:'',tab:'daily',reports:new Map(),summaries:new Map(),request:null})
    assert.match(chart(),/2:59 am UTC\+2 until 2:01 am UTC\+1/)
    assert.match(chart(),/finished at 1 word\./)
    assert.match(chart(),/<span>2:59 am UTC\+2<\/span><span>2:01 am UTC\+1<\/span>/)
    env.TZ='UTC'
    assert.match(chart(),/12:59 am until 1:01 am/)
  })
  await t.test('on the 1st, Habit compares with the first day of the month before',()=>{
    const entry=(date:string)=>({...blankEntry(date),text:'First snow.',timeline:[[Date.parse(date+'T10:00:00Z'),2]] as Entry['timeline']})
    const compare=(today:string)=>helpers.habit({day:today,today,month:'2027-01',entries:new Map(['2026-12-01','2027-01-01'].map(date=>[date,entry(date)])),
      projects:new Map(),sources:[],source:'day',chapter:'',tab:'habit',reports:new Map(),summaries:new Map(),request:null})
    assert.match(compare('2027-01-01'),/The same word count as on the first day of December 2026\./)
    assert.match(compare('2027-01-02'),/The same word count as in the first 2 days of December 2026\./)
  })
})
