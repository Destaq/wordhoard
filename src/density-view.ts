import {measures, type Density, type Measures} from './density.ts'
import type {Project} from './types.ts'

type Helpers=Pick<typeof import('./insights.ts'),'esc'|'note'>
const labels={sentence:'Words per sentence',syllables:'Syllables per word',adverbs:'Adverbs in -ly',
  filters:'Filter words',hedges:'Hedges',passive:'Possible passives'}

export function densityChart({scores,run}: Density, project: Project, unit: string, {esc,note}: Helpers) {
  const work=project.kind, plural=unit+'s'
  const heading='<h3>Prose density by '+unit.toLowerCase()+'</h3>'
  const skipped=plural+' under 300 words or without narration are skipped.'
  const title='<section class="ins-block craft-density">'+heading
  const exclusions=(work==='script'?'Dialogue is excluded. ':'Dialogue in quotes is excluded. ')+skipped
  if (!scores.some(n=>n!==null)) return title+note(exclusions)+'</section>'
  const summary=run?`<p class="ins-insight">${plural} ${run.start+1}–${run.start+run.length} run ${Math.round(Math.abs(run.mean-1)*100)}% ${run.mean>1?'denser':'lighter'} than this ${work}’s median.</p>`:''
  const peak=Math.ceil(scores.reduce<number>((max,n)=>Math.max(max,Math.abs((n ?? 1)-1)),.1)*10)/10
  const bars=scores.map((n,i)=>{
    const tick=`<b aria-hidden="true">${i+1}</b>`
    if (n===null) return `<span class="density-skip" role="img" aria-label="${unit} ${i+1} skipped">${tick}</span>`
    const name=project.chapters[i]?.title, chapter=unit+' '+(i+1)
    const label=esc(chapter+(name && name!==chapter?' · '+name:''))+' · '+n.toFixed(2)
    return `<button type="button" title="${label}" aria-label="${label}" aria-haspopup="dialog" data-density="${i}">
      <i class="${n<1?'below':n===1?'level':''}" style="height:${50*Math.abs(n-1)/peak}%"></i>${tick}</button>`
  }).join('')
  return title+summary+
    note(`At 1.0, the prose is typical for this ${work}. The index averages each measure relative to its median. ${exclusions}`)+
    `<div class="density-scroll"><div class="ins-balance" style="--parts:${scores.length}">
      <div aria-hidden="true"><span>${(1+peak).toFixed(1)}</span><span>1.0</span><span>${peak<=1?(1-peak).toFixed(1):''}</span></div>
      <div role="group" aria-label="Prose density by ${unit.toLowerCase()}">${bars}</div>
    </div></div>
    <p class="density-preview" aria-hidden="true">Select a bar to compare measures.</p></section>`
}

export function comparison(values: Measures, medians: Measures, unit: string, work: string) {
  const rows=measures.map(key=>`<tr><th scope="row">${labels[key]}</th><td>${values[key].toFixed(2)}</td><td>${medians[key].toFixed(2)}</td></tr>`).join('')
  const zero=measures.some(k=>!medians[k])?' Measures with a zero median are left out of the index.':''
  return `<div class="ins-table density-table"><table><caption>Prose density</caption>
    <thead><tr><th scope="col">Measure</th><th scope="col">${unit}</th><th scope="col">${work==='book'?'Book':'Story'} median</th></tr></thead>
    <tbody>${rows}</tbody></table></div><p class="hint">The last four rows show counts per 1,000 words of narration.${zero}</p>`
}

export function bindDensity(root: HTMLElement, {samples,medians}: Density, unit: string, work: string) {
  const preview=root.querySelector('.density-preview')
  if (!preview) return
  const prompt=preview.textContent
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-density]')) {
    button.onfocus=button.onmouseenter=()=>{preview.textContent=button.title}
    button.onblur=button.onmouseleave=()=>{preview.textContent=root.querySelector<HTMLButtonElement>('[data-density]:focus')?.title ?? prompt}
    button.onclick=async()=>{
      const values=samples[Number(button.dataset.density)]
      if (!values) return
      const {popup}=await import('./ui.ts')
      if (button.isConnected) popup(button.title,comparison(values,medians,unit,work))
    }
  }
}
