// After npm run build, run node tests/stats-browser.mjs with a local Playwright
// and Chromium installation. Intercept every request, including worker reads.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {today, year} from './stats-year.ts'

const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({executablePath:process.env.CHROMIUM,args:process.argv.slice(2)})
try {
  const page=await browser.newPage()
  const {project,entries,drafts}=year(1000)
  const api={'/api/health':{app:'wordhoard',journalId:crypto.randomUUID()},
    '/api/settings':{},'/api/entries':{entries:[...entries.values()]},
    '/api/projects':{projects:[project]},'/api/day-drafts':{dayDrafts:drafts}}
  await page.route('**/*',route=>{
    const path=new URL(route.request().url()).pathname
    if (api[path]) return route.fulfill({json:api[path]})
    const file=new URL('../public'+(path==='/'?'/index.html':path),import.meta.url)
    return route.fulfill({path:fileURLToPath(file)})
  })
  await page.clock.setFixedTime(new Date(today+'T12:00:00'))
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('http://127.0.0.1:7590/')
  await page.waitForSelector('#editor')
  await page.evaluate(()=>document.fonts.ready)

  // Count renderer main-thread CPU through the first frame containing the
  // finished report, including layout and paint. Don't poll while workers run.
  const session=await page.context().newCDPSession(page)
  await session.send('Performance.enable',{timeDomain:'threadTicks'})
  async function taskTime(){
    const {metrics}=await session.send('Performance.getMetrics')
    return metrics.find(m=>m.name==='TaskDuration').value*1000
  }
  const samples=new Map()
  let proseWorkers=0
  page.on('worker',worker=>{if (worker.url().endsWith('/insights.js')) proseWorkers++})
  async function open(tab,ready){
    const initial=proseWorkers
    const start=await taskTime()
    await page.evaluate(([tab,ready])=>new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Missing '+ready)),15000)
      const observer=new MutationObserver(()=>{
        if (!document.querySelector(ready)) return
        observer.disconnect()
        clearTimeout(timer)
        requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))
      })
      observer.observe(document.querySelector('#main'),{childList:true,subtree:true,attributes:true})
      if (tab==='chapter'){
        const chapter=document.querySelector('[data-change=chapter]')
        chapter.value='c0'
        chapter.dispatchEvent(new Event('change',{bubbles:true}))
      } else document.querySelector('.ins-tabs [data-do='+tab+']').click()
    }),[tab,ready])
    const ms=await taskTime()-start
    if (['overview','craft','chapter'].includes(tab)) assert.equal(proseWorkers-initial,1,tab+' prose worker')
    if (!samples.has(tab)) samples.set(tab,[])
    samples.get(tab).push(ms)
  }

  for (let i=0;i<5;i++){
    // Separate visits prevent Overview and Craft sharing a cached novel report.
    await page.click('[data-action=daily]')
    await page.waitForSelector('.ins-chart')
    await open('overview','.insights:has(.ins-history .ins-metrics) .ins-total')
    assert.equal(await page.textContent('.ins-total h2'),'388,750 words')
    await open('habit','.habit-bars')
    await open('daily','.ins-chart')
    await page.click('[data-go=write]')
    await page.click('[data-action=daily]')
    await page.waitForSelector('.ins-chart')
    await open('book','.book-growth')
    await open('craft','.ins-report[aria-busy=false] .ins-metrics')
    assert.equal(await page.textContent('.ins-metrics dd'),'115,000')
    assert.equal(await page.locator('[data-density]').count(),30)
    await open('chapter','.ins-report[aria-busy=false] .ins-metrics')
    assert.equal(await page.textContent('.ins-metrics dd'),'3,840')
    assert.equal(await page.locator('[data-density]').count(),0)
    await page.click('[data-go=write]')
  }
  await page.click('[data-action=daily]')
  await page.click('[data-do=book]')
  await page.getByText('Drafting or revising',{exact:true}).click()
  await page.waitForSelector('.book-changes tbody tr')
  assert.equal(await page.locator('.book-changes tbody tr').count(),365)

  await page.click('[data-do=craft]')
  const bars=page.getByRole('group',{name:'Prose density by chapter'}).getByRole('button')
  await bars.first().hover()
  assert.match(await page.textContent('.density-preview'),/Chapter 1 · 1\.00/)
  await bars.first().focus()
  await page.keyboard.press('Tab')
  assert.match(await page.textContent('.density-preview'),/Chapter 2 · 1\.00/)
  await page.keyboard.press('Enter')
  const dialog=page.getByRole('dialog',{name:/Chapter 2/})
  await dialog.waitFor()
  assert.equal(await dialog.getByRole('rowheader').count(),6)
  assert.equal(await dialog.getByRole('columnheader',{name:'Book median'}).count(),1)
  await page.keyboard.press('Escape')
  assert.equal(await page.getAttribute(':focus','data-density'),'1')

  // A contenteditable can reset its selection as it receives focus.
  const text='I was there.\n'.repeat(160)+'A thrum, then a **thrum**.'
  project.chapters=[{id:'echo',title:'Echo test',text}]
  await page.reload()
  await page.waitForSelector('#editor')
  await page.click('[data-go=library]')
  await page.click('.book-row [data-action=open]')
  await page.click('[data-action=craft]')
  await page.getByText('Echoes',{exact:true}).click()
  await page.getByRole('button',{name:/Jump to thrum/}).click()
  const selection=await page.locator('#editor').evaluate(ed=>({
    start:ed.selectionStart,end:ed.selectionEnd,text:document.getSelection().toString()
  }))
  const start=text.lastIndexOf('thrum')
  assert.deepEqual(selection,{start,end:start+5,text:'thrum'})
  await page.waitForFunction(()=>scrollY>0)

  const overBudget=[]
  for (const [tab,times] of samples){
    const median=times.toSorted((a,b)=>a-b)[2]
    console.log(tab,times.map(n=>n.toFixed(1)).join(' '),'ms · median',median.toFixed(1))
    if (median>=12) overBudget.push(tab)
  }
  assert.deepEqual(overBudget,[],'Tab medians exceeding the 12 ms main-thread budget')
} finally {await browser.close()}
