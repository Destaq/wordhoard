import {calendarLabel, monthShift, monthTitle, plural} from './journal.ts'
import type {HabitAnalysis, HabitTiming} from './habitstats.ts'
import {valueHint} from './chart-values.ts'

type Helpers=Pick<typeof import('./insights.ts'),'fold'|'esc'|'note'|'decimal'>

const clock=(h: number)=>h===0?'midnight':h===12?'noon':(h%12)+(h<12?' am':' pm')

function peakTime(hours: number[]) {
  const total=hours.reduce((sum,n)=>sum+n,0)
  const pairs=hours.map((n,h)=>n+(hours[(h+1)%24] ?? 0))
  const peak=Math.max(...pairs)
  if (pairs.indexOf(peak)!==pairs.lastIndexOf(peak)) {
    const high=Math.max(...hours)
    if (hours.indexOf(high)===hours.lastIndexOf(high)) return 'Your busiest hour starts at '+clock(hours.indexOf(high))+'.'
    return 'Several two-hour stretches tie at '+plural(peak,'word')+' each.'
  }
  const start=pairs.indexOf(peak), end=clock((start+2)%24)
  const from=clock(start).replace(/ (am|pm)$/,suffix=>end.endsWith(suffix)?'':suffix)
  const lead=peak>total/2?'Most of your words come':'Your busiest two hours are'
  return lead+' between '+from+' and '+end+'.'
}

const monthLabel=calendarLabel('en-US',{month:'short',year:'numeric'})
const dayLabel=calendarLabel('en-US',{day:'numeric',month:'long',year:'numeric'})

function bars(name: string, values: (number|null)[], labels: string[], ticks: string[]) {
  const peak=Math.max(1,...values.map(n=>n ?? 0))
  const columns=values.map((n,i)=>{
    const height=n===null?0:Math.max(2,n*100/peak)
    return `<i title="${labels[i]}" style="height:${height}%"></i>`
  })
  return `<div role="img" class="ins-cadence habit-bars" aria-label="${name}. ${labels.join('. ')}">${columns.join('')}</div>
    <div class="ins-scale" aria-hidden="true">${ticks.map(t=>'<span>'+t+'</span>').join('')}</div>${valueHint('Tap a bar for its value.')}`
}

function runs({longest,warmup,trend}: HabitTiming, month: string, {fold,decimal,note}: Helpers) {
  if (!longest) return ''
  const months=Array.from({length:12},(_,i)=>monthShift(month,i-11))
  const short=months.map(monthLabel)
  const runTime=(minutes: number)=>minutes<1?'under a minute':plural(Math.round(minutes),'minute')
  function chart(name: string, values: (number|null)[], format=(n: number)=>plural(n,'minute')) {
    if (values.filter(n=>n!==null).length<2) return ''
    const labels=values.map((n,i)=>short[i]+', '+(n===null?'no data':format(n)))
    return bars(name,values,labels,[short[0] ?? '',short.at(-1) ?? ''])
  }
  const wait=warmup===null?'':decimal(warmup)+' min to warm up · '
  return fold('Warm-up and longest run',wait+runTime(longest.minutes)+' without a break',`
    <div class="ins-cols">
      <section><h3>Warm-up</h3>
        ${note(warmup===null?'No warm-up estimate for these runs.':`All-time median · ${decimal(warmup)} min`)}
        ${chart('Median warm-up by month',months.map(m=>trend.get(m)?.warmup ?? null))}
      </section>
      <section><h3>Longest run</h3>
        ${note(`${dayLabel(longest.date)} · ${plural(longest.words,'word')} added in ${runTime(longest.minutes)}`)}
        ${chart('Longest run by month',months.map(m=>trend.get(m)?.longest?.minutes ?? null),runTime)}
      </section>
    </div>
    ${note('A three-minute pause ends a run. Your warm-up lasts until you first write at the run’s typical pace for three minutes in a row.')}
  `)
}

export function renderHabitStats(result: HabitAnalysis, month: string, today: string, helpers: Helpers) {
  const {fold,note,esc}=helpers
  const {hours,vocabulary}=result
  const row=vocabulary.get(month)
  const pages=month===today.slice(0,7)?'daily pages this month':monthTitle(month)+' daily pages'
  const examples=row?.examples.length?' · <em>'+esc(row.examples.join(', '))+(row.count>row.examples.length?'…':'')+'</em>':''
  const summary=row?.count?`${plural(row.count,'new word')} in your ${pages}${examples}`:`Every word in your ${pages} appeared in an earlier month.`
  const words=row?`<div class="habit-words"><p class="ins-insight">${summary}</p>
    ${note('A word counts as new the first time you type it in your daily pages. Dictation, pastes, imports and manuscripts are excluded.')}</div>`:''
  const hourly=hours.some(Boolean)?fold('Words by hour',peakTime(hours),
    note('The chart adds up minute-by-minute gains across all days in local time. Each day starts with its first recorded count.')+
    bars('Words by local hour',hours.map(n=>n || null),hours.map((n,h)=>clock(h)+', '+plural(n,'word')),['Midnight','6 am','Noon','6 pm','Midnight'])):''
  return words+hourly+runs(result,month,helpers)
}
