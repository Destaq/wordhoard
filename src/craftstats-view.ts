import {number} from './journal.ts'
import {isArticle} from './articles.ts'
import {chapterName} from './scenes.ts'
import type {CraftStats} from './craftstats.ts'
import type {Project} from './types.ts'
import {valueHint} from './chart-values.ts'

type Helpers = Pick<typeof import('./insights.ts'),'fold'|'esc'|'note'|'decimal'>
type Row = CraftStats['rows'][number] & {title: string, index: number, id: string, text: string}

export function sharedScenes({pairs}: CraftStats, {esc,note}: Pick<Helpers,'esc'|'note'>) {
  if (!pairs.length) return ''
  return `<div class="ins-cols craft-cast"><section class="craft-pairs"><h3>Shared scenes</h3>
    ${note('Each pair counts once per scene, including mentions in dialogue.')}
    <ol class="ins-terms" ${pairs.length>6?'tabindex="0" aria-label="Shared scenes by pair"':''}>
      ${pairs.map(([pair,n])=>`<li><span>${esc(pair)}</span><b>${number(n)}</b></li>`).join('')}
    </ol></section></div>`
}

function pointOfView(rows: Row[], unit: string, {fold,esc,note}: Helpers) {
  const labels={first:'1st',second:'2nd',third:'3rd'}
  const people=new Map<string,number>(), names=new Map<string,number>()
  const strip=rows.map(({index,title,person,name})=>{
    const view=person?person+' person':'unclear'
    people.set(view,(people.get(view) ?? 0)+1)
    if (name) names.set(name,(names.get(name) ?? 0)+1)
    const label=unit+' '+index+(title===unit+' '+index?'':' · '+title)+' · '+view+' · '+esc(name ?? 'no leading name')
    return `<li title="${label}" aria-label="${label}" data-person="${person ?? ''}">
      <small>${index} <b>${person?labels[person]:'—'}</b></small>${esc(name ?? '—')}</li>`
  }).join('')
  const summary=[...people].sort((a,b)=>b[1]-a[1]).map(([label,n])=>n+' '+label).join(' · ')
  const leaders=[...names].sort((a,b)=>b[1]-a[1]).map(([name,n])=>esc(name)+' in '+number(n))
  return fold('Point of view',summary,
    note(`Pronouns outside quotes suggest the point of view. Each ${unit.toLowerCase()} also shows the name that comes up most often in the narration. A dash marks a tie or no match.`)+
    `<ol class="craft-pov" role="list" aria-label="Likely point of view by ${unit.toLowerCase()}">${strip}</ol>${valueHint('Tap one for its title.')}`+
    (leaders.length && rows.length>1?note('Most mentioned by '+unit.toLowerCase()+' · '+leaders.join(', ')+'.'):''))
}

function lines(rows: Row[], {esc,fold,note}: Helpers, script: boolean) {
  const descriptions={dialogue:'on dialogue',question:'with a question','short line':'with a short line',narration:'with narration'}
  const counts=new Map<keyof typeof descriptions,number>()
  let total=0
  const items=rows.map(({title,text,first,last,firstText,lastText,ending})=>{
    if (!first || !last || !ending) return `<li><b>${title}</b><small>No text</small></li>`
    counts.set(ending,(counts.get(ending) ?? 0)+1)
    total++
    const opening=esc((firstText ?? text.slice(...first)).trim())
    const closing=first[0]===last[0]?'':esc((lastText ?? text.slice(...last)).trim())
    return `<li><b>${title}</b><small>${ending}</small>
      <p><small>${closing?'First':'Only line'}</small>${opening}</p>
      ${closing?`<p><small>Last</small>${closing}</p>`:''}</li>`
  }).join('')
  const top=[...counts].sort((a,b)=>b[1]-a[1])[0]
  if (!top) return ''
  const [tag,n]=top
  const summary=(total===1?'Ends':n+' of '+total+(n===1?' ends':' end'))+' '+descriptions[tag]
  return fold('Openings and endings',summary,
    note((script?'Spoken endings':'Quoted endings')+' count as dialogue, including spoken questions. Short lines have five words or fewer.')+
    `<ol class="craft-lines">${items}</ol>`)
}

function echoExample({word,hits,spellings,distance}: CraftStats['worst'][number], text: string, title: string, id: string, {esc}: Pick<Helpers,'esc'>) {
  const first=hits[0], last=hits.at(-1)
  const target=spellings.at(-1)
  if (!first || !last || !target) return ''
  let cursor=Math.max(0,first[0]-32), sample=cursor?'…':''
  const fragment=(from: number, to: number)=>esc(text.slice(from,to).replace(/[*_#>]/g,''))
  for (const [i,[start,end]] of hits.entries()) {
    sample+=fragment(cursor,start)+'<mark>'+esc(spellings[i] ?? word)+'</mark>'
    cursor=end
  }
  sample+=fragment(cursor,cursor+32)+(cursor+32<text.length?'…':'')
  const label=(title?title+' · ':'')+hits.length+' times in '+(distance+1)+' words'
  if (!id) return `<p><b>${label}</b>${sample}</p>`
  return `<p><button type="button" class="ins-link" data-open-chapter="${esc(id)}" data-offset="${last[0]}"
      data-length="${last[1]-last[0]}" data-echo="${esc(target)}" aria-label="Jump to ${esc(word)} in ${label}">${label}</button>${sample}</p>`
}
const echoNote='An echo is a word you’ve used in the last 40 words. Wordhoard skips common words and likely names.'

function echoes(rows: Row[], worst: CraftStats['worst'], helpers: Helpers) {
  const {note,decimal,fold}=helpers
  const count=rows.reduce((sum,row)=>sum+row.echoes,0)
  const peak=rows.reduce((max,row)=>Math.max(max,row.rate),1)
  const rates=rows.map(({title,rate,first})=>`<div><dt>${title}</dt><dd>
    <span class="ins-freq" aria-hidden="true"><i style="width:${100*rate/peak}%"></i></span>
    <span>${first?decimal(rate):'—'}</span></dd></div>`).join('')
  const examples=worst.map(echo=>{
    const row=rows[echo.part]
    return row?echoExample(echo,row.text,row.title,row.id,helpers):''
  }).join('')
  return fold('Echoes',number(count)+(count===1?' echo':' echoes'),
    note(echoNote)+
    `<div class="ins-cols craft-echoes"><section><h3>Echoes per 1,000 words</h3><dl class="ins-dist">${rates}</dl></section>
      ${examples?`<section class="ins-excerpts"><h3>Closest repetitions</h3>${examples}</section>`:''}</div>`)
}

// One entry has nothing to compare, so it shows the repetitions alone.
export function entryEchoes({rows,worst}: CraftStats, source: string, helpers: Helpers) {
  const row=rows[0]
  if (!row?.echoes) return ''
  const text=source.replace(/\r\n?/g,'\n')
  return helpers.fold('Echoes',number(row.echoes)+(row.echoes===1?' echo':' echoes'),
    helpers.note(echoNote)+`<div class="ins-excerpts">${worst.map(echo=>echoExample(echo,text,'','',helpers)).join('')}</div>`)
}

export function craftReport(stats: CraftStats, project: Project, chapter: string, unit: string, helpers: Helpers) {
  const start=chapter?project.chapters.findIndex(c=>c.id===chapter):0
  const rows=stats.rows.map((row,i)=>{
    const current=project.chapters[start+i], index=start+i+1
    return {...row,index,title:helpers.esc(current?chapterName(project,current):unit+' '+index),id:current?.id ?? '',
      text:current?.text.replace(/\r\n?/g,'\n') ?? ''}
  })
  if (isArticle(project)) return echoes(rows,stats.worst,helpers)
  return (project.kind==='script'?'':pointOfView(rows,unit,helpers))+lines(rows,helpers,project.kind==='script')+echoes(rows,stats.worst,helpers)
}
