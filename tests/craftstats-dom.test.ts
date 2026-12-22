import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import './dom.mjs'
import {createEditor,selectEcho} from '../src/editor.ts'
import {renderInsights} from '../src/insights.ts'
import type {Project} from '../src/types.ts'

async function openEcho(t: TestContext, source: string) {
  const root=document.createElement('div')
  const previous={id:'first',title:'Opening',text:'Snow.[^1]\n\n[^1]: Winter\n\n[city]: https://example.org'}
  const current={id:'second',title:'Later',text:source}
  const book: Project={id:'book',kind:'book',title:'Weather',updatedAt:1,revision:1,archived:false,chapters:[previous,current]}
  const ed=createEditor(undefined,[previous.text])
  document.body.append(root,ed)
  const {dispose}=renderInsights(root,{
    entries:new Map(),projects:new Map([[book.id,book]]),projectId:book.id,today:'2026-12-20',
    saveTarget:async()=>true,onDay(){},
    onChapter(id,chapter,echo) {
      assert.equal(id,book.id)
      assert.equal(chapter,current.id)
      assert.ok(echo)
      ed.value=current.text
      selectEcho(ed,echo)
    }
  })
  t.after(()=>{dispose();ed.dispose();root.remove();ed.remove()})
  const select=root.querySelector<HTMLSelectElement>('[data-change="chapter"]')
  assert.ok(select)
  select.value=current.id
  select.dispatchEvent(new window.Event('change',{bubbles:true}))
  // The Node fallback runs the same analysis on the next tick.
  await new Promise(resolve=>setTimeout(resolve,0))
  for (const panel of root.querySelectorAll('details')) panel.dispatchEvent(new window.Event('toggle'))
  const jump=root.querySelector<HTMLButtonElement>('.craft-echoes button')
  assert.ok(jump)
  return {ed,jump,current}
}

test('Craft selects and replaces just the displayed echo after conflicting footnotes',async t=>{
  const raw='In Prague.[^1] Rain rain.\r\n\r\n[^1]: Autumn'
  const {ed,jump}=await openEcho(t,raw)
  jump.click()
  assert.equal(document.getSelection()?.toString(),'rain')
  ed.insertText('mist')
  assert.equal(ed.value,'In Prague.[^1] Rain mist.\n\n[^1]: Autumn')
})

test('Craft refuses a stale jump even if the same word is still at that offset',async t=>{
  const {ed,jump,current}=await openEcho(t,'Rain rain.')
  current.text='Snow rain.'
  jump.click()
  assert.equal(ed.value,'')
  assert.match(jump.parentElement?.textContent ?? '',/manuscript changed/)
})

test('Craft selects exact visible spellings across inline markup, references, entities and normalized newlines',async t=>{
  const raw='[Prague][city] 🌲\r\nrain **ra&#105;n**.'
  const {ed,jump}=await openEcho(t,raw)
  assert.equal(jump.parentElement?.querySelector('mark:last-of-type')?.textContent,'rain')
  jump.click()
  assert.equal(document.getSelection()?.toString(),'rain')
  ed.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText',data:'mist',cancelable:true}))
  assert.equal(ed.value,'[Prague][city] 🌲\nrain **mist**.')
})

test('an echo cannot select hidden markup or replace a stale or mismatched editor range',async t=>{
  const source='Rain ra[^1]in.\n\n[^1]: Spring'
  const {ed,jump}=await openEcho(t,source)
  jump.click()
  assert.equal(ed.value,source)
  assert.equal(ed.selectionStart,ed.selectionEnd)
  assert.equal(selectEcho(ed,{source:'Rain rain.',start:0,end:4,text:'Rain'}),false)
  assert.equal(selectEcho(ed,{source,start:0,end:4,text:'Snow'}),false)
  assert.equal(ed.selectionStart,ed.selectionEnd)
})

test('a repeated word inside a code fence never replaces the identical language label',async t=>{
  const {ed,jump}=await openEcho(t,'Rain.\n```rain\nrain\n```')
  jump.click()
  ed.insertText('mist')
  assert.equal(ed.value,'Rain.\n```rain\nmist\n```')
})

test('Craft can replace ordinary text between comment delimiters',async t=>{
  const {ed,jump}=await openEcho(t,'Rain.\n\n<!-- rain -->')
  jump.click()
  ed.insertText('mist')
  assert.equal(ed.value,'Rain.\n\n<!-- mist -->')
})
