// server.py --launch-url | node capture.mjs stills|goal <folder> [day|night]
// Photographs the app itself. compose.mjs puts the pictures together.
import fs from 'node:fs'
import path from 'node:path'
import {open, sleep} from './browser.mjs'

const [mode, folder, paper = 'day'] = process.argv.slice(2)
const url = fs.readFileSync(0, 'utf8').trim()
if (!/^http:\/\/127\.0\.0\.1:\d+\/#key=[0-9a-f]{64}$/.test(url)) throw Error("Pipe the temporary server's --launch-url into capture.mjs.")
const {send, run, until, go, size, shot} = await open()
const file = name => path.join(folder, name)
const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`)

async function theme(name) {
  await run(`localStorage.setItem('ink:theme',JSON.stringify('${name}'));location.reload()`).catch(() => {})
  await sleep(400)
  await until(`document.querySelector('#editor')?.textContent`, 'the page')
  await sleep(500)
}
async function journal() {
  await click('[data-go=today]')
  await until(`document.querySelector('.days')&&document.querySelector('#editor')`, 'the journal page')
  await sleep(500)
}
async function book() {
  await click('[data-go=library]')
  await until(`document.querySelector('.book-row')`, 'the library')
  await run(`[...document.querySelectorAll('.book-row')].find(row=>row.textContent.includes('Glass Orchard')).querySelector('[data-action=open]').click()`)
  await until(`document.querySelector('.book #editor')`, 'the book')
  await sleep(700)
}
const heading = name => `[...document.querySelectorAll('.book section h2 button')].find(b=>b.textContent==='${name}')`
// Puts a chapter heading this far from the top of the window.
async function scrollTo(name, top) {
  await run(`document.activeElement?.blur()`)
  for (let i = 0; i < 2; i++) {
    await run(`scrollBy(0,${heading(name)}.getBoundingClientRect().top-${top})`)
    await sleep(300)
  }
}
// The nearest place to stop where no line of text is cut by the bar at the top, or close to the rule at the bottom.
async function settle() {
  const by = await run(`(()=>{
    const stuck=e=>{while(e&&!/sticky|fixed/.test(getComputedStyle(e).position))e=e.parentElement;return e.getBoundingClientRect()}
    const top=stuck(document.querySelector('[data-action=outline]')).bottom,foot=stuck(document.querySelector('#wordcount')).top
    const lines=[],texts=document.createTreeWalker(document.querySelector('.book'),NodeFilter.SHOW_TEXT)
    while(texts.nextNode()){
      if(texts.currentNode.parentElement.closest('.outline,nav,header,footer'))continue
      const range=document.createRange();range.selectNodeContents(texts.currentNode)
      lines.push(...[...range.getClientRects()].filter(r=>r.height&&r.bottom>-150&&r.top<innerHeight+150))
    }
    const good=d=>lines.every(r=>(r.bottom-d<=top||r.top-d>=top+5)&&(r.bottom-d<=foot-16||r.top-d>=foot))
    for(let d=0;d<150;d++)for(const by of [d,-d])if(good(by))return by
    return null})()`)
  if (by === null) throw Error('No place to stop without cutting a line')
  await run(`scrollBy(0,${by})`)
  await sleep(300)
}
async function atEndOf(name) {
  // The heading of the chapter being written would open Rename instead.
  await run(`(()=>{const b=${heading(name)};if(!b.closest('.writing'))b.click()})()`)
  await until(`document.querySelector('.writing h2 button').textContent==='${name}'`, name)
  await sleep(500)
  await run(`(()=>{const e=document.querySelector('#editor');e.focus();const s=getSelection();s.selectAllChildren(e);s.collapseToEnd()})()`)
}
const type = async (text, each = async () => {}) => {
  for (let i = 0, step = 3; i < text.length; i += step, step = step === 3 ? 2 : 3) {
    await send('Input.insertText', {text: text.slice(i, i + step)})
    await each(text.slice(i, i + step))
  }
}
const count = () => run(`document.querySelector('#wordcount').textContent.trim()`)
const badge = `document.querySelector('.earned-card')`
async function badgesGone() {
  for (let i = 0; i < 12 && !await run(`!!${badge}`); i++) await sleep(500)
  if (await run(`!!${badge}`)) await until(`!${badge}`, 'the badge card to leave')
}
async function stats(tab) {
  await click('[data-go=stats]')
  await until(`document.querySelector('.ins-tabs [data-do=${tab}]')`, 'the stats')
  await click(`.ins-tabs [data-do=${tab}]`)
}
const source = title => run(`(()=>{const s=document.querySelector('[data-change=source]');s.value=[...s.options].find(o=>o.textContent==='${title}').value;s.dispatchEvent(new Event('change',{bubbles:true}))})()`)
// A Stats page as you see it when you've scrolled, from one thing to the end of another. The narrow one is for phones.
const stretch = async (name, from, to) => {
  const box = await run(`(()=>{document.activeElement?.blur();scrollTo(0,0);return {top:${from}.getBoundingClientRect().top,bottom:${to}.getBoundingClientRect().bottom}})()`)
  await shot(file(name + '.png'), {x: 0, y: box.top - 8, width: await run('innerWidth'), height: Math.ceil(box.bottom - box.top) + 10})
}
const TABS = `document.querySelector('.ins-tabs')`
const WIDTHS = [[860, ''], [640, '-small']]
const BADGES = ['First draft', 'Kingfisher', 'Elephant', 'Still as a fox', 'Deep focus', 'All seasons', 'The return', 'Epic', 'Sunflower', 'Baobab', 'A hundred hours', 'Dragon\'s hoard']
const FIRST = ' Tom said the hens would come out when they were ready.'
const REST = ' He said it twice, once to her and once to the car. Ada put the envelope back in the drawer with the others.'

await size(640, 500)
await go(url)
await until(`document.querySelector('#editor')?.textContent`, 'the journal')
await sleep(1200)

// One picture that fails shouldn't cost the others. ONLY='craft|cast' takes just the ones that start like that.
// The cast needs the craft pictures before it.
let failed = 0
async function picture(name, take) {
  if (!RegExp(`^(${process.env.ONLY || ''})`).test(name)) return
  try { await take(); console.log('photographed', name) } catch (error) {
    failed++
    console.error('FAILED', name, error)
    await shot(file(`failed-${name}.png`)).catch(() => {})
  }
}

if (mode === 'stills') {
  await book()
  await atEndOf('The Ledger')
  await type(FIRST + REST)
  console.log(await count())
  // The castle.
  await badgesGone()

  for (const name of ['day', 'night']) {
    await theme(name)
    await picture('journal-' + name, async () => {
      await size(640, 520)
      await journal()
      await run(`document.activeElement?.blur();scrollTo(0,0)`)
      await sleep(300)
      await shot(file(`journal-${name}.png`))
    })
    await picture('novel-' + name, async () => {
      await book()
      // A little lower than the window goes on a Mac, to fit two in one picture.
      await size(640, 470)
      await atEndOf('The Ledger')
      await scrollTo('Hail', 253)
      await settle()
      await shot(file(`novel-${name}.png`))
    })
    // The end of The Cold Frame, with the outline beside it, and without for phones.
    for (const [width, height, end] of [[1440, 860, ''], [700, 720, '-small']]) await picture(`outline${end}-${name}`, async () => {
      await size(width, height)
      if (!end) {
        await book()
        await click('[data-action=outline]')
        await until(`document.querySelector('.outline-chapters button')`, 'the outline')
        await run(`[...document.querySelectorAll('.outline-chapters button')].find(b=>b.textContent.includes('Cold Frame')).click()`)
        await sleep(900)
        await run(`[...document.querySelectorAll('.scene-list button')].at(-1).click()`)
        await sleep(900)
      }
      await run(`document.activeElement?.blur()`)
      await run(`scrollBy(0,document.querySelector('#editor').getBoundingClientRect().bottom-${end ? 430 : 500})`)
      await sleep(400)
      await settle()
      await shot(file(`outline${end}-${name}.png`))
      if (!end) await click('[data-action=outline]')
    })
    for (const [width, end] of WIDTHS) {
      await size(width, 900)
      await picture(`overview${end}-${name}`, async () => {
        await stats('overview')
        await until(`!/Reading|Counting/.test(document.querySelector('.ins-view').innerText)&&document.querySelector('.ins-history .ins-block')`, 'the totals', 60000)
        await sleep(500)
        if (!end) console.log((await run(`document.querySelector('.ins-view').innerText`)).replace(/\s+/g, ' '))
        await stretch(`overview${end}-${name}`, TABS, `document.querySelector('.ins-history .ins-metrics')`)
      })
      await picture(`daily${end}-${name}`, async () => {
        await stats('daily')
        // The day seed.py gave a morning and an evening.
        await run(`(()=>{const i=document.querySelector('.ins-day-picker input'),d=new Date();d.setDate(d.getDate()-5);i.value=d.toLocaleDateString('sv');i.dispatchEvent(new Event('change',{bubbles:true}))})()`)
        await until(`document.querySelector('.ins-view .ins-chart')`, 'the writing pace')
        await sleep(700)
        if (!end) console.log((await run(`document.querySelector('.ins-view').innerText`)).replace(/\s+/g, ' ').slice(0, 400))
        await stretch(`daily${end}-${name}`, TABS, `document.querySelector('.ins-view .ins-chart')`)
      })
      await picture(`growth${end}-${name}`, async () => {
        await stats('book')
        await source('The Glass Orchard')
        await until(`document.querySelector('.book-growth')`, 'the growth of the book', 30000)
        await sleep(700)
        if (!end) console.log((await run(`document.querySelector('.ins-view').innerText`)).replace(/\s+/g, ' ').slice(0, 300))
        await stretch(`growth${end}-${name}`, TABS, `document.querySelector('.book-growth')`)
      })
      const fold = title => `[...document.querySelectorAll('details.ins-fold')].find(d=>d.querySelector('summary').textContent.trim().startsWith('${title}'))`
      // Opens a table and scrolls it to a chapter. Returns the bottom of its last whole row.
      const table = (title, chapter) => run(`(()=>{
        document.activeElement?.blur();scrollTo(0,0)
        const t=${fold(title)}.querySelector('.ins-table'),row=[...t.querySelectorAll('tbody tr')].find(r=>r.textContent.trim().startsWith('${chapter}'))
        t.scrollTop+=row.getBoundingClientRect().top-t.querySelector('thead').getBoundingClientRect().bottom
        const end=t.getBoundingClientRect().bottom,last=[...t.querySelectorAll('tbody tr')].map(r=>r.getBoundingClientRect().bottom).find(y=>y>end-1)
        // A last row that's nearly in sight goes all the way in. The first one only loses some empty space.
        if(last-end<14)t.scrollTop+=Math.ceil(last-end)
        return Math.max(...[...t.querySelectorAll('tbody tr')].map(r=>r.getBoundingClientRect().bottom).filter(y=>y<=end+1))})()`)
      await picture(`craft${end}-${name}`, async () => {
        // The table of chapters is wider than the other things here.
        if (end) await size(770, 900)
        await stats('craft')
        await source('The Glass Orchard')
        await until(fold('Cast'), 'the cast', 60000)
        for (const title of ['Chapter by chapter', 'Point of view', 'Cast']) {
          await run(`${fold(title)}.open=true`)
          await until(`${fold(title)}.querySelector('.ins-table table,.craft-pov')`, title)
        }
        await sleep(600)
        await table('Chapter by chapter', 'Mr. Pell')
        await sleep(300)
        await stretch(`craft${end}-${name}`, `${fold('Chapter by chapter')}.querySelector('summary')`, `${fold('Point of view')}.querySelector('.craft-pov')`)
      })
      await picture(`cast${end}-${name}`, async () => {
        await size(width, 900)
        await sleep(400)
        // Down to the chapters without Tom.
        const bottom = await table('Cast', 'The Pantry Door')
        await sleep(300)
        await stretch(`cast${end}-${name}`, `${fold('Cast')}.querySelector('summary')`, `({getBoundingClientRect:()=>({bottom:${bottom}-9})})`)
      })
    }
    // Twelve of the 68, side by side: four to a row, and three for phones.
    for (const [width, end] of WIDTHS) await picture(`badges${end}-${name}`, async () => {
      await size(width, 900)
      await click('[data-go=write]')
      await sleep(300)
      await click('[data-go=badges]')
      await until(`document.querySelector('.award-group .badge')`, 'the badges')
      const row = await run(`(()=>{
        const row=document.querySelector('.collection'),cards=${JSON.stringify(BADGES)}.map(name=>[...document.querySelectorAll('.badge')].find(b=>b.querySelector('h3').textContent===name))
        row.replaceChildren(...cards)
        document.activeElement?.blur();scrollTo(0,0)
        const {top,height}=row.getBoundingClientRect()
        return {top,height,text:row.innerText.replace(/\\s+/g,' ')}})()`)
      if (!end) console.log(row.text)
      await sleep(1500)
      await shot(file(`badges${end}-${name}.png`), {x: 0, y: row.top - 12, width, height: Math.ceil(row.height) + 24})
    })
  }

  await size(860, 452)
  for (const name of ['day', 'cream', 'night']) {
    await picture('paper-' + name, async () => {
      await theme(name)
      await journal()
      await run(`document.activeElement?.blur();scrollTo(0,0)`)
      await sleep(300)
      await shot(file(`paper-${name}.png`))
    })
  }

  await picture('book', async () => {
    await theme('day')
    await book()
    await run(`window.saved=[];const make=URL.createObjectURL;URL.createObjectURL=b=>{saved.push(b);return make.call(URL,b)}`)
    await click('[data-action=project-menu]')
    await until(`document.querySelector('dialog[open] [data-action=book-export]')`, 'the project menu')
    await click('dialog[open] [data-action=book-export]')
    await until(`document.querySelector('#export-pdf')`, 'the export window')
    await click('#export-pdf')
    await until(`document.querySelector('#book-export')`, 'the PDF window')
    await run(`(()=>{const f=document.querySelector('#book-export');f.elements.size.value='paperback';f.elements.author.value='Ruth Bell';f.requestSubmit()})()`)
    await until(`saved.length`, 'the PDF', 240000)
    const pdf = await run(`(async()=>{const a=new Uint8Array(await saved.at(-1).arrayBuffer());let s='';for(const b of a)s+=String.fromCharCode(b);return btoa(s)})()`)
    fs.writeFileSync(file('book.pdf'), Buffer.from(pdf, 'base64'))
  })
}

if (mode === 'goal') await picture('goal-' + paper, async () => {
  await size(760, 500)
  await theme(paper)
  await book()
  await atEndOf('The Ledger')
  await type(FIRST)
  await run(`scrollBy(0,document.querySelector('#editor').getBoundingClientRect().bottom-190)`)
  await sleep(500)
  const frames = []
  const frame = async ms => {
    const name = `goal-${paper}-${String(frames.length).padStart(3, '0')}.png`
    await shot(file(name))
    frames.push([name, ms])
  }
  console.log(await count())
  await frame(900)
  await type(REST, async typed => { await sleep(20); await frame(/[.,]/.test(typed) ? 260 : 85) })
  await frame(1300)
  console.log(await count(), await run(`document.querySelector('#toast')?.className`))
  await until(`!document.querySelector('#toast.visible')`, 'the message to go')
  await sleep(400)
  if (!await run(`!!${badge}`)) await frame(500)
  await until(badge, 'the badge')
  await sleep(900)
  console.log(await run(`${badge}.innerText`))
  await frame(5500)
  fs.writeFileSync(file(`goal-${paper}.json`), JSON.stringify(frames))
})
process.exit(failed ? 1 : 0)
