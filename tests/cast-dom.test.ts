import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {renderInsights} from '../src/insights.ts'
import type {Project} from '../src/types.ts'

// Until the page shows it, however long a busy Mac takes. Then say what it shows instead.
async function shows(check: ()=>void) {
  for (const end=Date.now()+20_000; ; await new Promise(resolve=>setTimeout(resolve,5))) {
    try { return check() } catch (error) { if (Date.now()>end) throw error }
  }
}

test('choosing a name merges, hides and restores it without closing the report',async t=>{
  if (!document.querySelector('#modal')) document.body.insertAdjacentHTML('beforeend','<dialog id="modal"></dialog>')
  const root=document.createElement('div')
  document.body.append(root)
  const book: Project={id:'book',kind:'book',title:'The Gate',updatedAt:1,revision:1,archived:false,chapters:[
    {id:'a',title:'',text:'Old Man Carver spat. “Morning, Carver,” said Josie. Donkey watched Josie.'},
    {id:'b',title:'',text:'Josie asked Donkey to move. Donkey watched Josie. Carver laughed.'}]}
  const {dispose}=renderInsights(root,{entries:new Map(),projects:new Map([[book.id,book]]),projectId:book.id,today:'2026-12-20',
    saveTarget:async()=>true,onDay(){},onChapter(){},
    async saveCast(project,cast) { if (cast.length) project.cast=cast; else delete project.cast; return true }})
  t.after(()=>{dispose();root.remove()})
  await shows(()=>assert.ok(root.querySelector('details')))
  const fold=()=>[...root.querySelectorAll('details')].find(d=>d.querySelector('strong')?.textContent==='Cast') as HTMLDetailsElement
  const names=(expected: string[])=>shows(()=>assert.deepEqual([...fold()?.querySelectorAll('[data-cast]') ?? []].map(b=>b.textContent),expected))
  const modal=document.querySelector('#modal') as HTMLDialogElement
  const click=(selector: string)=>{ const node=fold().querySelector<HTMLElement>(selector); assert.ok(node,selector); node.click() }
  const says=(pattern: RegExp)=>shows(()=>assert.match(modal.textContent ?? '',pattern))
  const submit=(selector: string)=>{ const button=modal.querySelector<HTMLButtonElement>(selector); assert.ok(button,selector); button.form?.requestSubmit(button) }
  const closed=()=>shows(()=>assert.ok(!modal.open))
  fold().open=true
  fold().dispatchEvent(new window.Event('toggle'))
  await names(['Josie','Old Man Carver','Donkey'])

  click('[data-cast="1"]')
  await says(/Carver2 mentionsCount separately/)
  submit('[name=hide]')
  await names(['Josie','Donkey'])
  await closed()
  assert.deepEqual(book.cast,[['Old Man Carver','']])
  assert.ok(fold().open)
  assert.doesNotMatch(root.querySelector('.craft-pairs')?.textContent ?? '',/Carver/)

  click('[data-cast="1"]')
  await says(/^Donkey/)
  const select=modal.querySelector('select')
  assert.ok(select)
  submit('[name=merge]')
  await shows(()=>assert.ok(document.activeElement===select,'asks for a name'))
  assert.equal(book.cast?.length,1,'nothing chosen, nothing changed')
  select.value='Josie'
  submit('[name=merge]')
  await names(['Josie'])
  await closed()

  click('[data-cast-changes]')
  await says(/Old Man Carver is hidden/)
  submit('[value="1"]')
  await names(['Josie','Donkey'])
  await closed()
  click('[data-cast-changes]')
  await says(/^Your changesOld Man Carver is hiddenUndo$/)
  submit('[value="0"]')
  await names(['Josie','Old Man Carver','Donkey'])
  assert.equal(book.cast,undefined)
  assert.ok(!fold().querySelector('[data-cast-changes]'))
})
