import test from 'node:test'
import assert from 'node:assert/strict'
import {threadCpuUsage} from 'node:process'
import {badgeStats} from '../src/badges.ts'
import {runStats} from '../src/stats-worker.ts'
import {bookReport, bookTab} from '../src/bookstats-view.ts'
import {habitStats} from '../src/habitstats.ts'
import {compactAnalysis, writingSources, workSummary, overview, habitPreview, daily, habit, craft, report,
  decimal, esc, fold, note} from '../src/insights.ts'
import {today, year} from './stats-year.ts'

test('tab data and HTML for a 115,000-word book and a year below goal stay under 12 ms',async t=>{
  const {project,drafts,entries}=year(1000), projects=new Map([[project.id,project]])
  const days=[...entries.values()], parts=project.chapters.map(c=>c.text)
  // Compute worker results separately, including parsing the local history.
  // Only small reports and the inputs sent by the UI count toward the budget.
  const history=JSON.stringify({dayDrafts:drafts})
  const original=globalThis.fetch
  globalThis.fetch=async url=>{
    assert.equal(url,'/api/day-drafts')
    return new Response(history)
  }
  t.after(()=>{globalThis.fetch=original})
  let start=performance.now()
  const book=await runStats({project,today})
  const bookTime=performance.now()-start
  start=performance.now()
  const analysis=compactAnalysis(parts)
  const craftTime=performance.now()-start
  const journal=compactAnalysis(days.map(d=>d.text),false)
  start=performance.now()
  const {vocabulary,journalCounts,totals}=badgeStats(days,[project],today)
  const timing={...habitStats(days,today),vocabulary,journalCounts}
  t.diagnostic('Worker computations in isolation (ms) · Book '+bookTime.toFixed(1)+
    ' · Craft '+craftTime.toFixed(1)+' · Habit including badges '+(performance.now()-start).toFixed(1))
  assert.equal(book.days.length,365)
  assert.equal(book.size,115000)
  assert.equal(analysis.total,115000)
  assert.equal(book.days.at(-1)?.added,0)
  assert.equal(book.days.at(-1)?.removed,0)
  assert.equal(book.change30,0)
  assert.equal(timing.longest?.minutes,60)
  assert.equal(totals.goals,0)
  assert.equal(totals.days,365)

  const state=(): Parameters<typeof habit>[0]=>({
    entries,projects,today,day:today,month:today.slice(0,7),sources:writingSources(entries,projects,today),
    source:project.id,chapter:'',tab:'overview',reports:new Map(),summaries:new Map(),request:null
  })
  // Charge sending the inputs to the main thread. Deserializing those inputs
  // happens in the worker. stats-browser.mjs measures tab clicks through paint.
  function send(job: object) {
    const {port1,port2}=new MessageChannel()
    port1.postMessage(job)
    port1.close()
    port2.close()
  }
  function measure(name: string, open: ()=>string, expected: RegExp) {
    const times=Array.from({length:5},()=>{
      const begin=threadCpuUsage()
      const html=open()
      const {user,system}=threadCpuUsage(begin)
      assert.match(html,expected)
      if (name==='Overview') {
        assert.match(html,/<b>115,000<\/b> words/)
        assert.match(html,/<b>273,750<\/b> words/)
        assert.match(html,/Writing habit/)
        assert.doesNotMatch(html,/Reading…|Reading your writing…|unavailable/)
      }
      return (user+system)/1000
    })
    const [best,,median]=times.sort((a,b)=>a-b)
    assert.ok(best!==undefined && median!==undefined)
    t.diagnostic(name+' best '+best.toFixed(1)+' ms · median '+median.toFixed(1)+' ms')
    assert.ok(best<12,name+' exceeded 12 ms on every sample')
  }
  measure('Overview',()=>{
    const s=state()
    send({days:days.map(({timeline,...e})=>e),books:[project],today})
    for (const source of s.sources) {
      send({parts:source.parts,byChapter:!!source.project})
      const result=structuredClone(source.project?analysis:journal)
      s.summaries.set(source.source,workSummary(result))
    }
    return overview(s)+habitPreview(totals)
  },/<h2>388,750 words<\/h2>/)
  measure('Habit',()=>{
    send({days:days.map(({date,timeline,startedAt,breaks})=>({date,timeline,startedAt,breaks})),today})
    send({days:days.map(({timeline,...e})=>e),books:[project],today})
    return habit({...state(),timing:structuredClone(timing)})
  },/Words by hour/)
  measure('Daily',()=>daily(state()),/Writing pace/)
  measure('Book',()=>{
    const s=state()
    send({project,today})
    return bookTab(s,()=>project.title)+bookReport(structuredClone(book),project,today,{esc,decimal,fold,note})
  },/Scene map/)
  measure('Craft',()=>{
    const s=state(), controls=craft(s)
    send({parts,byChapter:true})
    assert.ok(s.request)
    return controls+report(structuredClone(analysis),s.request)
  },/Echoes/)
})
