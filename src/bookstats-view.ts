import { loading as loadingScreen } from './loading.ts'
import {activity, daysBetween, forecast, type BookAnalysis, type BookDay} from './bookstats.ts'
import {isArticle, isWhole} from './articles.ts'
import {chapterName, unitTitle, workOf} from './scenes.ts'
import {calendarLabel, dateOf, number, plural} from './journal.ts'
import {isProjectTarget, type Project, type ProjectTarget} from './types.ts'
import {valueHint} from './chart-values.ts'

type Helpers=Pick<typeof import('./insights.ts'),'esc'|'fold'|'note'|'decimal'>
export type SaveTarget=(project: Project,target?: ProjectTarget)=>Promise<boolean>
const shortDate=calendarLabel('en-GB',{day:'numeric',month:'short',year:'numeric'})
const signed=(n: number)=>(n>0?'+':n<0?'−':'')+number(Math.abs(n))

export function targetLine(target: ProjectTarget, {size,change30}: BookAnalysis, today: string) {
  const {words,mode,deadline}=target, cutting=mode==='atMost'
  const {remaining,finish,perDay}=forecast(target,size,change30,today)
  const date=(day: string)=>dateOf(day).toLocaleDateString('en-GB',{
    day:'numeric',month:'long',year:day.slice(0,4)===today.slice(0,4)?undefined:'numeric'
  })
  const parts=[cutting?plural(size,'word')+' · limit '+number(words):number(size)+' of '+plural(words,'word')]
  if (cutting && remaining) parts.push(number(remaining)+' over')
  if (!remaining) parts.push(cutting?'Within your limit':'Target reached')
  else {
    if (finish) parts.push('Estimated finish at your 30-day pace · '+date(finish))
    if (deadline && perDay) parts.push((cutting?'Cut ':'Write ')+plural(perDay,'word')+
      (deadline===today?' today':' a day to finish by '+date(deadline)))
    if (deadline && deadline<today) parts.push('Deadline was '+date(deadline))
    if (!deadline && !finish && !cutting) parts.push(number(remaining)+' to go')
    if (!deadline && change30===null) parts.push('Wordhoard needs 30 days of history to estimate a finish date')
  }
  return parts.join(' · ')
}

function targetView(project: Project, analysis: BookAnalysis, today: string) {
  const target=project.target
  const line=target?'<p class="ins-insight">'+targetLine(target,analysis,today)+'</p>':''
  return `${line}<button type="button" class="ins-link" data-target aria-haspopup="dialog">${target?'Edit target':'Set a word target'}</button>`
}

async function editTarget(box: HTMLElement, project: Project, analysis: BookAnalysis, today: string, save: SaveTarget) {
  const {popup,modal,$}=await import('./ui.ts')
  if (!box.isConnected) return
  const target=project.target, cutting=target?.mode==='atMost'
  popup('Word target',`<form id="word-target">
    <fieldset class="choose"><legend>${isArticle(project)?'Article':'Manuscript'} length</legend>
      <label><input type="radio" name="mode" value="atLeast" ${cutting?'':'checked'}>At least</label>
      <label><input type="radio" name="mode" value="atMost" ${cutting?'checked':''}>At most</label>
    </fieldset>
    <label>Words<input name="words" type="number" min="1" max="10000000" required autofocus value="${target?.words ?? ''}"></label>
    <label>Deadline (optional)<input name="deadline" type="date" max="9999-12-31" value="${target?.deadline ?? ''}"></label>
    <div class="actions"><button class="btn primary" type="submit">Save target</button>
      ${target?'<button class="btn" type="submit" name="remove" formnovalidate>Remove target</button>':''}
    </div>
  </form>`)
  const form=$<HTMLFormElement>('#word-target',modal)
  form.onsubmit=async event=>{
    event.preventDefault()
    event.stopPropagation()
    const fields=new FormData(form)
    const value={words:Number(fields.get('words')),mode:fields.get('mode'),deadline:fields.get('deadline') || undefined}
    const remove=event.submitter?.getAttribute('name')==='remove'
    let next: ProjectTarget | undefined
    if (!remove) {
      if (!isProjectTarget(value)) return
      next=value
      if (!next.deadline) delete next.deadline
    }
    for (const button of form.querySelectorAll('button')) button.disabled=true
    const saved=await save(project,next)
    box.innerHTML=targetView(project,analysis,today)
    if (saved && form.isConnected) {
      modal.close()
      box.querySelector<HTMLButtonElement>('button')?.focus()
    }
  }
}

function growth({days,size,deleted,chapters,change30,historyUnavailable}: BookAnalysis, project: Project, unit: string, {note}: Helpers) {
  const first=days[0], last=days.at(-1)
  const title=plural(size,'word')+' now'
  if (historyUnavailable) return `<h2>${title}</h2>`+note('Couldn’t read the dated drafts. Reopen Book to try again.')
  if (!first || !last) return `<h2>${title}</h2>`+
    note('No dated drafts yet. Wordhoard saves one when you edit the text. History starts when you import '+(isArticle(project)?'an article':'a manuscript')+'.')
  const history=chapters.some(c=>c.different)?' The current text differs from the last dated draft.':''
  const scope=deleted?' Earlier totals include '+unit+'s that have since been removed.':''
  const subtitle=title+(change30===null?'':' · '+signed(change30)+' in the last 30 days')
  const coverage=days.some(d=>d.partial)?'For older drafts without writing counts, you’ll see only the '+workOf(project)+' length. A finish date estimate needs 30 days of complete counts.':''
  let chart=''
  if (first!==last) {
    // Show the recorded range. Starting every axis at zero hides a revision
    // of several hundred words in a full novel. Holds last until the next edit.
    const low=days.reduce((n,d)=>Math.min(n,d.total),first.total)
    const high=days.reduce((n,d)=>Math.max(n,d.total),first.total)
    const span=daysBetween(first.date,last.date)
    const y=(size: number)=>high===low?75:+(144-(size-low)*138/(high-low)).toFixed(2)
    let previous=y(first.total), path='M0 '+previous, gaps=''
    for (const day of days.slice(1)) {
      const x=+(800*daysBetween(first.date,day.date)/span).toFixed(2)
      const current=y(day.total)
      path+='H'+x
      // Show only the final size when credited and uncredited changes coincide.
      if (day.baseline) {
        gaps+='M'+x+' '+previous+'V'+current
        path+='M'+x+' '+current
      } else path+='V'+current
      previous=current
    }
    const label=`Recorded size from ${plural(first.total,'word')} on ${shortDate(first.date)} to ${plural(last.total,'word')} on ${shortDate(last.date)}. Range ${number(low)} to ${plural(high,'word')}. Daily totals follow under Drafting or revising.`
    chart=`<figure class="ins-chart book-growth" role="img" aria-label="${label}">
      <div class="ins-plot"><svg viewBox="0 0 800 150" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 6H800M0 75H800M0 144H800" stroke="var(--line)" stroke-dasharray="3 4"/>
        <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="2.3" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
        <path d="${gaps}" fill="none" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
      </svg><span>${number(high)}</span>${high===low?'':'<span>'+number(low)+'</span>'}</div>
      <figcaption><span>${shortDate(first.date)}</span><span>${shortDate(last.date)}</span></figcaption>
    </figure>`
  } else chart=note('First dated draft on '+shortDate(first.date)+'. The chart starts on your second day of edits.')
  const dashed=days.slice(1).some(d=>d.baseline)?' Dotted lines include changes in length that don’t count toward your pace.':''
  const explanation=(coverage+dashed+history+scope).trim()
  return `<h2>Growth</h2>${note(subtitle)}${chart}${explanation?note(explanation):''}`
}

const counts=(d: BookDay)=>d.added || d.removed?`+${number(d.added)} / −${number(d.removed)} · `:''
export function changeRows(days: BookDay[]) {
  return days.toReversed().map(d=>`<tr><th scope="row">${shortDate(d.date)}</th>
    <td>${counts(d)}${activity(d).toLowerCase()}${d.partial && (d.added || d.removed)?'<small>Some counts unavailable</small>':''}</td>
    <td>${number(d.total)}</td></tr>`).join('')
}

function changes(days: BookDay[], project: Project, {fold,note}: Helpers) {
  const last=days.at(-1)
  if (!last) return ''
  const summary=shortDate(last.date)+' · '+counts(last)+activity(last).toLowerCase()
  return fold('Drafting or revising',summary,
    note((isWhole(project)?'The article':isArticle(project)?'Each section':'Each chapter')+' keeps its earlier credit plus the words you wrote today that are still there. Wordhoard compares that credit with the change in '+workOf(project)+' length to estimate cuts. Your pace is credited words minus cuts. Cutting at least one word for every two credited counts as a day of revision.')+
    `<div class="ins-table" tabindex="0" role="region" aria-label="Daily changes and recorded size"><table class="book-changes">
      <thead><tr><th>Date</th><th>Credited / cut</th><th>Size</th></tr></thead>
      <tbody></tbody>
    </table></div>`)
}

function freshness({chapters}: BookAnalysis, names: string[], unit: string, today: string, {fold,note}: Helpers) {
  const n=chapters.filter(c=>c.last && daysBetween(c.last,today)<30).length
  const summary=n+' of '+chapters.length+' touched in the last 30 days'
  const rows=chapters.map(({days,last,change,survives},i)=>{
    const age=last?daysBetween(last,today):Infinity
    return `<tr style="--fresh:${Math.round(100*Math.exp(-age/45))}%"><th scope="row">${names[i]}</th>
      <td>${last?age===0?'Today':shortDate(last):'No record'}</td>
      <td>${days}</td><td>${change===null?'—':signed(change)}</td>
      <td>${survives===null?'—':Math.round(survives*100)+'%'}</td></tr>`
  }).join('')
  return fold(unit+' freshness',summary,
    note('Choose a title to open it. The last column shows how much of the first recorded draft you’ve kept.')+
    `<div class="ins-table" tabindex="0" role="region" aria-label="${unit} history">
      <table class="book-fresh"><thead><tr><th>${unit}</th><th>Last touched</th>
        <th>Days worked</th><th>30-day change</th><th>First draft left</th></tr></thead><tbody>${rows}</tbody></table></div>`+
    (chapters.some(c=>c.change===null)?note('A dash means there are no dated drafts or the writing counts are incomplete.'):''))
}

function sceneMap({chapters,sceneCount,median}: BookAnalysis, names: string[], unit: string, {fold,note}: Helpers) {
  if (!sceneCount || median===null) return ''
  const peak=chapters.reduce((n,c)=>Math.max(n,c.size),1)
  const empty=chapters.filter(c=>!c.lengths.length).length
  const summary=plural(chapters.length,unit)+(empty?' ('+empty+' with no text)':'')+
    ' · '+plural(sceneCount,'scene')+' · median '+plural(Math.round(median),'word')
  const rows=chapters.map(({lengths,median},i)=>{
    if (median===null) return `<li>${names[i]}<span>No text</span></li>`
    const label=plural(lengths.length,'scene')+' · '+lengths.map(n=>plural(n,'word')).join(', ')
    let x=0
    const bars=lengths.map(n=>{
      const rect=`<rect x="${x}" width="${n}" height="1"><title>${plural(n,'word')}</title></rect>`
      x+=n
      return rect
    }).join('')
    return `<li>${names[i]}<svg role="img" aria-label="${label}" viewBox="0 0 ${peak} 1" preserveAspectRatio="none">${bars}</svg>
      <span>${lengths.length} · ${number(Math.round(median))}</span></li>`
  }).join('')
  return fold('Scene map',summary,note('Longer segments mean longer scenes. The numbers on the right show the scene count and median words per scene.')+
    valueHint('Tap a segment for its length.')+'<ol class="book-scenes" role="list">'+rows+'</ol>')
}

export function bookReport(data: BookAnalysis, project: Project, today: string, helpers: Helpers) {
  const {esc}=helpers, unit=unitTitle(project)
  const names=project.chapters.map(c=>
    `<button type="button" class="ins-link" data-open-chapter="${esc(c.id)}">${esc(chapterName(project,c))}</button>`)
  return `<div class="book-target">${targetView(project,data,today)}</div>
    <section class="ins-block">${growth(data,project,unit.toLowerCase(),helpers)}</section>`+
    changes(data.days,project,helpers)+(names.length && !data.historyUnavailable?freshness(data,names,isWhole(project)?'Article':unit,today,helpers):'')+
    // In a short story every row would be a single scene. An article has none.
    (project.kind==='story' || isArticle(project)?'':sceneMap(data,names,unit.toLowerCase(),helpers))
}

export function bookTab(state: {source:string,sources:{project?:Project}[]},
    options: (choices:[string,string][],selected:string)=>string) {
  const books=state.sources.flatMap(s=>s.project?[s.project]:[])
  const first=books[0]
  if (!first) return '<p class="ins-empty">Choose or create a manuscript in the Library to see its history here.</p>'
  if (!books.some(p=>p.id===state.source)) state.source=first.id
  const choices=books.map<[string,string]>(p=>[p.id,p.title+(p.archived?' (archived)':'')])
  return `<div class="ins-choices"><label>Writing<select data-change="source">${options(choices,state.source)}</select></label></div>
    <div class="book-report" aria-busy="true">${loadingScreen('Reading dated drafts…',true)}</div>`
}

export async function fillBook(box: HTMLElement, project: Project, today: string, result: Promise<BookAnalysis>,
    save: SaveTarget, helpers: Helpers) {
  try {
    const data=await result
    if (!box.isConnected) return
    box.innerHTML=bookReport(data,project,today,helpers)
    // Avoid building a year of table rows while the disclosure is closed.
    const rows=box.querySelector('.book-changes tbody')
    if (rows) rows.closest('details')?.addEventListener('toggle',()=>{
      rows.innerHTML=changeRows(data.days)
    },{once:true})
    const target=box.querySelector<HTMLElement>('.book-target')
    if (target) target.onclick=event=>{
      if (event.target instanceof HTMLButtonElement) editTarget(target,project,data,today,save)
    }
  } catch {
    if (box.isConnected) box.innerHTML=helpers.note('Couldn’t read the dated drafts. Reopen Book to try again.')
  } finally {
    box.setAttribute('aria-busy','false')
  }
}
