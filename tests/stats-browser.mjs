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
  // A busy Mac gives the page a slower core and less of its cache, and then all
  // work takes longer. So the same fixed work, a list laid out and painted, is
  // timed after each tab. The budget grows by as much as that takes longer than
  // the 8 ms of an M2 with little else to do, and never shrinks.
  async function reference(){
    const start=await taskTime()
    await page.evaluate(()=>new Promise(resolve=>{
      const box=document.createElement('div')
      box.style.cssText='position:fixed;inset:0;overflow:hidden;z-index:9'
      let n=1
      const words=Array.from({length:40000},()=>'w'+(n=n*48271%2147483647)%997), counts=new Map()
      for (const word of words) counts.set(word,(counts.get(word)??0)+1)
      box.innerHTML=[...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])).slice(0,150).map(([word,count])=>'<p><b>'+word+'</b> <span>'+count+'</span></p>').join('')
      document.body.append(box)
      box.getBoundingClientRect()
      requestAnimationFrame(()=>requestAnimationFrame(()=>{ box.remove(); requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())) }))
    }))
    return await taskTime()-start
  }
  const samples=new Map(), references=[]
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
    references.push(await reference())
  }

  for (let i=0;i<5;i++){
    // Separate visits prevent Overview and Craft sharing a cached novel report.
    // The day has a report of its own, whose worker would count for the next tab.
    await page.click('[data-action=daily]')
    await page.waitForSelector('.ins-report[aria-busy=false]')
    await open('overview','.insights:has(.ins-history .ins-metrics) .ins-total')
    assert.equal(await page.textContent('.ins-total h2'),'388,750 words')
    await open('habit','.habit-bars')
    await open('daily','.ins-chart')
    await page.click('[data-go=write]')
    await page.click('[data-action=daily]')
    await page.waitForSelector('.ins-report[aria-busy=false]')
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

  // Breaks on the chart of a day, read without a pointer, with one and by keyboard.
  const at=(hour,minute)=>Date.parse(today+'T00:00:00')+(hour*60+minute)*60000
  const sittings=rows=>rows.flatMap(([hour,minute,length],row)=>Array.from({length:length+1},(_,i)=>[at(hour,minute)+i*60000,row*100+i]))
  const shown=()=>page.locator('.ins-pace').evaluate(figure=>{
    const boxes=[...[...figure.querySelectorAll('.ins-gap small')].filter(el=>el.checkVisibility({visibilityProperty:true})),
      ...figure.querySelectorAll('figcaption span')].map(el=>[el.innerText.replaceAll('\u202f',' ').replace('\n',', '),el.getBoundingClientRect()])
    const room=figure.getBoundingClientRect(), bad=[], page=document.documentElement
    if (page.scrollWidth>page.clientWidth) bad.push('the page scrolls sideways by '+(page.scrollWidth-page.clientWidth))
    boxes.forEach(([name,a],i)=>{
      if (a.left<room.left-1 || a.right>room.right+1) bad.push('outside: '+name)
      for (const [other,b] of boxes.slice(i+1)) if (a.left<b.right+4 && b.left<a.right+4 && a.top<b.bottom-1 && b.top<a.bottom-1) bad.push(name+' on '+other)
    })
    return {labels:boxes.map(([name])=>name).filter(name=>/\d (min|break)/.test(name) || name.includes(' to ')),bad}
  })
  async function pace(rows){
    entries.get(today).timeline=sittings(rows)
    await page.reload()
    await page.waitForSelector('#editor')
    await page.click('[data-action=daily]')
    await page.waitForSelector('.ins-pace')
    await page.evaluate(()=>document.fonts.ready)
  }
  for (const count of [1,2,8,12]){
    await page.setViewportSize({width:1120,height:900})
    await pace(Array.from({length:count+1},(_,i)=>[6+i,(i*7)%20,4+(i*5)%13]))
    for (const width of [1120,744,390,320]){
      await page.setViewportSize({width,height:900})
      // The labels find their places once the page has its new width.
      let {labels,bad}=await shown()
      for (const end=Date.now()+5000; (bad.length || await page.evaluate(()=>innerWidth)!==width) && Date.now()<end; ({labels,bad}=await shown())) await page.waitForTimeout(60)
      assert.deepEqual(bad,[],count+' breaks at '+width)
      assert.ok(labels.length>=Math.min(count,2),count+' breaks at '+width+': '+labels)
      if (count<=2 && width>=744) assert.ok(labels.every(label=>/^\d.* break, \d+:\d\d am to /.test(label)),labels.join('; '))
    }
  }
  await page.setViewportSize({width:1120,height:900})
  await pace([[9,40,25],[17,23,30],[21,5,20]])
  const plot=page.locator('.ins-pace .ins-plot'), reading=page.locator('.ins-reading'), words=async()=>(await reading.innerText()).replaceAll('\u202f',' ')
  assert.equal(await reading.isVisible(),false)
  await page.locator('.ins-gap').first().hover()
  assert.equal(await words(),'10:05 am to 5:23 pm, 7 hr 18 min break')
  const frame=await plot.boundingBox()
  for (const x of [1,frame.width-1]){
    await page.mouse.move(frame.x+x,frame.y+20)
    assert.equal(await words(),x===1?'9:40 am, 0 words':'9:25 pm, 220 words')
    const line=await page.locator('.ins-rule').boundingBox(), box=await reading.boundingBox()
    assert.ok(Math.abs(line.x-frame.x-x)<6 && Math.abs(line.height-frame.height)<1)
    assert.ok(box.x>=frame.x && box.x+box.width<=frame.x+frame.width+1 && box.y+box.height<=frame.y+1)
  }
  await page.mouse.move(frame.x,frame.y-200)
  assert.equal(await reading.isVisible(),false)
  // One Tab back from the button after the chart, and one to leave it.
  await page.focus('.ins-actions [data-do=open]')
  await page.keyboard.press('Shift+Tab')
  assert.ok(await page.locator('.ins-pace').evaluate(el=>el===document.activeElement))
  assert.equal(await words(),'9:40 am, 0 words')
  const steps=[]
  for (let i=0;i<3;i++){ await page.keyboard.press('ArrowRight'); steps.push(await words()) }
  assert.deepEqual(steps,['10:05 am to 5:23 pm, 7 hr 18 min break','5:53 pm to 9:05 pm, 3 hr 12 min break','9:25 pm, 220 words'])
  await page.keyboard.press('Tab')
  assert.equal(await page.getAttribute(':focus','data-do'),'open')
  assert.equal(await reading.isVisible(),false)

  const middle=times=>times.toSorted((a,b)=>a-b)[times.length>>1]
  const budget=12*Math.max(1,middle(references)/8), overBudget=[]
  console.log('reference',references.map(n=>n.toFixed(1)).join(' '),'ms · budget',budget.toFixed(1))
  for (const [tab,times] of samples){
    const median=middle(times)
    console.log(tab,times.map(n=>n.toFixed(1)).join(' '),'ms · median',median.toFixed(1))
    if (median>=budget) overBudget.push(tab)
  }
  assert.deepEqual(overBudget,[],'Tab medians exceeding the main-thread budget of '+budget.toFixed(1)+' ms, which is 12 ms on an idle M2')
} finally {await browser.close()}
