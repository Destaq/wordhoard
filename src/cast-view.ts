import {number, plural} from './journal.ts'
import {sharedScenes} from './craftstats-view.ts'
import {castLimit, type CastEdit, type Frequency, type Project, type ProseAnalysis} from './types.ts'

type Helpers = Pick<typeof import('./insights.ts'),'fold'|'esc'|'note'>
export type SaveCast=(project: Project, cast: CastEdit[])=>Promise<boolean>

// Work on a copy and drop the oldest change once a manuscript has too many.
export function correct(edits: readonly CastEdit[], name: string, as: string) {
  return [...edits.filter(([from])=>from!==name),[name,as] as CastEdit].slice(-castLimit)
}

export function castList({cast,sections,craft}: ProseAnalysis, project: Project | undefined, unit: string,
    chapterLink: (i: number)=>string, {fold,esc,note}: Helpers) {
  const edits=project?.cast?.length ?? 0
  const changes=edits?`<p class="cast-changes"><button type="button" class="ins-link" data-cast-changes aria-haspopup="dialog">Your changes (${edits})</button></p>`:''
  if (!cast[0]) return fold('Cast','No likely names',note('Wordhoard didn’t find anyone by name here.')+changes)
  const [name,n]=cast[0]
  const explanation=note('Wordhoard works out who’s who from how you use each name. A short form, like a surname alone, counts with the full name. A place can slip in.'+
    (project?' Choose a name to merge or hide it.':''))
  const label=(name: string, i: number)=>project?
    `<button type="button" class="ins-link" data-cast="${i}" aria-haspopup="dialog">${esc(name)}</button>`:esc(name)
  let body=`<ol class="ins-terms">${cast.map(([name,n],i)=>`<li><span>${label(name,i)}</span><b>${number(n)}</b></li>`).join('')}</ol>`
  if (project && sections.length>1) {
    const peak=sections.reduce((high,s)=>Math.max(high,...s.cast),1)
    body=`<div class="ins-table" tabindex="0" role="region" aria-label="Name mentions by ${unit.toLowerCase()}">
      <table class="ins-cast" style="min-width:${12+cast.length*5}rem">
        <thead><tr><th>${unit}</th>${cast.map(([name],i)=>`<th>${label(name,i)}</th>`).join('')}</tr></thead>
        <tbody><tr><th scope="row">Total</th>${cast.map(([,n])=>`<td>${number(n)}</td>`).join('')}</tr>
          ${sections.map((s,i)=>`<tr><th scope="row">${chapterLink(i)}</th>
            ${s.cast.map(n=>n?`<td style="--weight:${10+Math.round(24*Math.sqrt(n/peak))}%">${number(n)}</td>`:'<td>–</td>').join('')}</tr>`).join('')}
        </tbody></table></div>`
  }
  return fold('Cast',esc(name)+' · '+plural(n,'mention'),explanation+body+changes+(craft?sharedScenes(craft,{esc,note}):''))
}

// Both dialogs save through the app's dialog, which reports a failed save and
// can try it again.
async function dialog(title: string, body: string, act: (button: HTMLButtonElement, form: HTMLFormElement)=>CastEdit[] | undefined,
    save: (cast: CastEdit[])=>Promise<boolean>) {
  const {popup,modal,$}=await import('./ui.ts')
  popup(title,`<form id="cast-form">${body}</form>`)
  const form=$<HTMLFormElement>('#cast-form',modal)
  form.onsubmit=async event=>{
    event.preventDefault()
    event.stopPropagation()
    const button=[...form.querySelectorAll('button')].find(button=>button===event.submitter)
    const cast=button && act(button,form)
    if (!cast) return
    for (const button of form.querySelectorAll('button')) button.disabled=true
    if (await save(cast) && form.isConnected) modal.close()
  }
}

export function editName(index: number, {cast,castForms}: ProseAnalysis, project: Project, save: (cast: CastEdit[])=>Promise<boolean>,
    {esc,note}: Pick<Helpers,'esc'|'note'>) {
  const name=cast[index]?.[0], edits=project.cast ?? []
  if (!name) return
  const forms=castForms[index] ?? [], others=cast.map(([other])=>other).filter(other=>other!==name)
  const row=([form,n]: Frequency)=>`<li><span>${esc(form)}</span><small>${plural(n,'mention')}</small>${forms.length>1 && form!==name?
    `<button type="submit" class="ins-link" name="alone" value="${esc(form)}" aria-label="Count ${esc(form)} separately">Count separately</button>`:''}</li>`
  void dialog(name,`<ul class="cast-forms" aria-label="Counted as ${esc(name)}">${forms.map(row).join('')}</ul>
    ${others.length?`<label>Same person as<select name="other"><option value="">Choose a name</option>${others.map(other=>`<option>${esc(other)}</option>`).join('')}</select></label>`:''}
    ${note('Changes only affect Stats, not your manuscript.')}
    <div class="actions">${others.length?'<button class="btn primary" type="submit" name="merge">Merge</button>':''}
      <button class="btn" type="submit" name="hide">Hide from Cast</button></div>`,(button,form)=>{
    if (button.name==='alone') return correct(edits,button.value,button.value)
    if (button.name==='hide') return correct(edits,name,'')
    const select=form.querySelector('select')
    if (select?.value) return correct(edits,name,select.value)
    select?.focus()
    return
  },save)
}

export function editChanges(project: Project, save: (cast: CastEdit[])=>Promise<boolean>, {esc}: Pick<Helpers,'esc'>) {
  const edits=project.cast ?? []
  const describe=([name,as]: CastEdit)=>as===''?`${esc(name)} is hidden`:as===name?`${esc(name)} counts separately`:`${esc(name)} counts as ${esc(as)}`
  void dialog('Your changes',`<ul class="cast-forms">${edits.map((edit,i)=>
    `<li><span>${describe(edit)}</span><button type="submit" class="ins-link" value="${i}" aria-label="Undo: ${describe(edit)}">Undo</button></li>`).join('')}</ul>`,
    button=>edits.filter((_,i)=>i!==Number(button.value)),save)
}
