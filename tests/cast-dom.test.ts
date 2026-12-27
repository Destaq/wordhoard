import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {renderInsights} from '../src/insights.ts'
import type {Project} from '../src/types.ts'

// Until the page stands still, which takes longer on a busy Mac.
const settle=async()=>{ let seen: string; do { seen=document.body.innerHTML; await new Promise(resolve=>setTimeout(resolve,20)) } while (seen!==document.body.innerHTML) }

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
  for (let i=0;i<500 && !root.querySelector('details');i++) await settle()
  const fold=()=>[...root.querySelectorAll('details')].find(d=>d.querySelector('strong')?.textContent==='Cast') as HTMLDetailsElement
  const names=()=>[...fold().querySelectorAll('[data-cast]')].map(b=>b.textContent)
  const click=async(node: Element | null | undefined)=>{ assert.ok(node); (node as HTMLElement).click(); await settle() }
  const submit=async(button: HTMLButtonElement | null)=>{ assert.ok(button); button.form?.requestSubmit(button); await settle(); await settle() }
  fold().open=true
  fold().dispatchEvent(new window.Event('toggle'))
  await settle()
  assert.deepEqual(names(),['Josie','Old Man Carver','Donkey'])

  await click(fold().querySelector('[data-cast="1"]'))
  const modal=document.querySelector('#modal') as HTMLDialogElement
  assert.match(modal.textContent ?? '',/Carver2 mentionsCount separately/)
  await submit(modal.querySelector('[name=hide]'))
  assert.deepEqual(book.cast,[['Old Man Carver','']])
  assert.ok(fold().open)
  assert.deepEqual(names(),['Josie','Donkey'])
  assert.doesNotMatch(root.querySelector('.craft-pairs')?.textContent ?? '',/Carver/)

  await click(fold().querySelector('[data-cast="1"]'))
  const select=modal.querySelector('select')
  assert.ok(select)
  await submit(modal.querySelector('[name=merge]'))
  assert.equal(book.cast?.length,1,'nothing chosen, nothing changed')
  select.value='Josie'
  await submit(modal.querySelector('[name=merge]'))
  assert.deepEqual(names(),['Josie'])

  await click(fold().querySelector('[data-cast-changes]'))
  assert.match(modal.textContent ?? '',/Old Man Carver is hidden/)
  await submit(modal.querySelector('[value="1"]'))
  await click(fold().querySelector('[data-cast-changes]'))
  await submit(modal.querySelector('[value="0"]'))
  assert.equal(book.cast,undefined)
  assert.deepEqual(names(),['Josie','Old Man Carver','Donkey'])
  assert.ok(!fold().querySelector('[data-cast-changes]'))
})
