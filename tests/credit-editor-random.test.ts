import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import * as model from './credit-model.ts'
import {randomSource,runTrace,seeds} from './credit-seeds.ts'
import {createEditor,installClipboard} from '../src/editor.ts'
import {blankEntry,closeDay,dailyCount,forgetCopies,recordManuscriptEdit,vocabularyWords,words} from '../src/journal.ts'
import {findMatches,replacementEdit} from '../src/find-text.ts'
import {searchText} from '../src/search-text.ts'
import type {Chapter,Entry,Project} from '../src/types.ts'

Object.defineProperty(globalThis,'HTMLTextAreaElement',{value:window.HTMLTextAreaElement})
document.body.innerHTML='<dialog id="modal"></dialog>'
installClipboard()

const actions=['type','type','type','type','emphasis','link','reference','heading','list','delete','copy','cut',
  'paste','paste','repeat','drag','aside','undo','redo','find','replaceAll','compose','midnight'] as const
type Step=[typeof actions[number],number]
function trace(seed:number){
  const random=randomSource(seed)
  const steps:Step[]=[]
  for(let i=0;i<60;i++){
    const op=actions[random()%actions.length]??'type'
    steps.push([op,random()%256])
    if(op==='undo' && random()%2)steps.push(['redo',0])
  }
  return steps
}

interface Frame {words:model.Word[],openLink:boolean,cut?:model.Clip}
interface Payload {data:DataTransfer,expected:model.Clip}
function replay(steps:Step[]){
  const notebook=model.notebook(),page=notebook.books[0]?.[0]
  assert.ok(page)
  const date=()=>new Date(Date.UTC(2026,11,21+notebook.history.length)).toISOString().slice(0,10)
  let entry=blankEntry(date())
  const chapter:Chapter={id:crypto.randomUUID(),title:'Chapter',text:''}
  const project:Project={id:crypto.randomUUID(),title:'Book',archived:false,kind:'book',revision:0,updatedAt:0,chapters:[chapter]}
  const ed=createEditor(undefined,[],undefined,undefined,()=>chapter)
  ed.dataset.project=project.id
  document.body.append(ed)
  ed.focus()
  const past:Frame[]=[],future:Frame[]=[],clips:Payload[]=[],claims:model.Claim[]=[]
  forgetCopies()
  const coverage=new Set<string>()
  let openLink=false
  // Separate undo units deterministically. Each typed phrase is a continuous
  // sequence of real single-character inputs, as in a typing burst.
  const now=Date.now
  let time=Date.UTC(2026,11,21,10),checks=0
  Date.now=()=>time
  ed.addEventListener('input',ev=>recordManuscriptEdit(entry,project,chapter,ed.value,time,
    ev.inputType,ev.data,0,ed.selectionBeforeInput))

  function verify(clipboardEdit=false){
    assert.ok(page)
    const saved:{entry:Entry,chapter:Chapter}=JSON.parse(JSON.stringify({entry,chapter}))
    const day=saved.entry.date
    assert.equal(saved.chapter.text,ed.value)
    const actual=ed.value.match(/oak\d+/g)??[]
    assert.deepEqual(actual,page.words.map(([w])=>w).filter(w=>/^oak\d+$/.test(w)),ed.value)
    if(clipboardEdit)assert.deepEqual(words(saved.chapter.text),page.words.map(([w])=>w),ed.value)
    assert.equal(dailyCount(saved.entry),model.live(page,day),ed.value)
    assert.deepEqual(vocabularyWords(saved.chapter,day),model.vocabulary(page,day),ed.value)
    assert.equal(saved.chapter.written??0,model.written(notebook,page,day),ed.value)
    checks++
  }
  function checkpoint(){
    assert.ok(page)
    past.push({words:page.words.slice(),openLink})
    future.length=0
    time+=3000
  }
  // The generator knows which characters are prose. Never ask the app's
  // Markdown lexer, source map or saved origin runs for the expected words.
  const hidden=(text:string)=>({text})
  function type(...segments:(string|{text:string})[]){
    assert.ok(page)
    checkpoint()
    ed.setSelectionRange(ed.value.length)
    const original=openLink?page.words.slice(0,-4):page.words.slice()
    let prose=''
    for(const part of segments){
      const visible=typeof part==='string'
      let fragment=openLink?'(https://ex.org/pat':''
      for(const ch of visible?part:part.text){
        ed.insertText(ch)
        prose+=visible?ch:' '
        // The generator knows precisely when its destination, label or
        // definition stops being literal. Check the intervening saves too.
        if(!visible)fragment+=ch
        const literal=fragment.startsWith('(')?!fragment.includes(')'):
          fragment.startsWith('\n')?!fragment.includes('/'):!fragment.includes(']')
        const written=prose+(literal?fragment:'')
        page.words=original.concat(model.write(written.match(/[\p{L}\p{N}]+/gu)??[],entry.date,'type'))
        verify()
      }
    }
  }
  function clipboard(action:'copy'|'cut'|'paste',clipboardData=new DataTransfer()){
    ed.dispatchEvent(new ClipboardEvent(action,{clipboardData,bubbles:true,cancelable:true}))
    return clipboardData
  }
  function drag(start:number,end:number,destinationAt:number){
    checkpoint()
    ed.setSelectionRange(destinationAt)
    const caret=document.getSelection()
    assert.ok(caret?.focusNode)
    const destination={offsetNode:caret.focusNode,offset:caret.focusOffset}
    Object.defineProperty(document,'caretPositionFromPoint',{configurable:true,value:()=>destination})
    ed.setSelectionRange(start,end)
    const dataTransfer=new DataTransfer()
    for(const kind of ['dragstart','drop','dragend'])
      ed.dispatchEvent(Object.assign(new window.Event(kind,{bubbles:true,cancelable:true}),{dataTransfer,clientX:11,clientY:17}))
  }
  function erase(start:number,end:number){
    ed.setSelectionRange(start,end)
    const ev=new InputEvent('beforeinput',{inputType:'deleteContentBackward',bubbles:true,cancelable:true})
    ed.dispatchEvent(ev)
    assert.ok(ev.defaultPrevented)
  }

  try {
    for(const [i,[op,a]] of steps.entries()){
      // Undo may stop inside a URL. Close it before adding fresh prose.
      if(openLink && op!=='undo' && op!=='redo' && op!=='midnight'){
        type(hidden(') '))
        openLink=false
      }
      const word='oak'+a%8
      // These tokens can be unformatted, inside emphasis or a balanced
      // paste. Locate the corresponding Markdown span for the DOM range.
      const tokens=page.words.flatMap(([name],index)=>/^oak\d+$/.test(name)?[index]:[])
      const selected=a%tokens.length
      const at=tokens[selected],match=Array.from(ed.value.matchAll(/oak\d+/g))[selected]
      switch(op){
        case 'type': type(word+' '); break
        case 'emphasis': type('*'+word+(a%2?' tree* **sky** ':' tree\nriver bank* ')); break
        case 'aside': {
          const aside='[aside]: Run.'
          type('\n\nShe whispered '+aside+'\n\nHe spoke.\n\n')
          const first=ed.value.lastIndexOf(aside)
          drag(first,first+aside.length,ed.value.lastIndexOf(a%2?'He spoke.':'spoke.'))
          const moved=model.cut(page,page.words.length-4,2)
          model.insert(page,page.words.length-(a%2?2:1),moved)
          break
        }
        case 'heading': type('\n\n## Dawn\n\n'); break
        case 'list': type('\n\n- lake\n- sea\n\n'); break
        case 'reference': {
          const ref='r'+i
          type(hidden('\n\n['+ref+']: /map\n\n'),'See [north]',hidden('['+ref+']'),' and [south]',hidden('['+ref+'] '))
          break
        }
        case 'link': {
          type('Go [west]',hidden('(https://ex.org/path'))
          openLink=true
          checkpoint()
          erase(ed.value.length-1,ed.value.length)
          page.words.splice(-1,1,...model.write(['pat'],entry.date,'type'))
          verify()
          type(hidden('h) '))
          openLink=false
          break
        }
        case 'delete':case 'copy':case 'cut':case 'drag': {
          if(at===undefined || !match)continue
          const start=match.index,end=start+match[0].length+1
          if(ed.value[end-1]!==' ')continue
          if(op==='delete'){
            checkpoint()
            erase(start,end)
            model.cut(page,at,1)
          }else if(op==='drag'){
            const destinationAt=a%2?ed.value.length:0
            if(destinationAt>=start && destinationAt<=end)continue
            drag(start,end,destinationAt)
            const moved=model.cut(page,at,1)
            model.insert(page,destinationAt?page.words.length:0,moved)
          }else{
            ed.setSelectionRange(start,end)
            if(op==='cut')checkpoint()
            const expected=model.clip(page,at,1,op==='cut')
            const frame=past.at(-1)
            if(op==='cut' && frame)frame.cut=expected
            clips.push({expected,data:clipboard(op)})
          }
          break
        }
        case 'paste':case 'repeat': {
          const payload=clips[a%clips.length]
          if(!payload)continue
          for(let j=0;j<(op==='repeat'?2:1);j++){
            checkpoint()
            ed.setSelectionRange(ed.value.length)
            clipboard('paste',payload.data)
            page.words.push(...model.trace(notebook,payload.expected,claims))
            verify(true)
          }
          break
        }
        case 'undo':case 'redo': {
          const undo=op==='undo',target=(undo?past:future).pop()
          if(!target)continue
          const stack=undo?future:past
          stack.push({words:page.words.slice(),openLink,cut:target.cut})
          openLink=target.openLink
          if(target.cut)target.cut.moved=!undo
          model.restore(notebook,page,target.words)
          if(undo)ed.undo()
          else ed.redo()
          break
        }
        case 'find':case 'replaceAll': {
          const query=page.words[a%page.words.length]?.[0]
          if(!query)continue
          const replacement=query==='mist'?'rain':'mist'
          const view=searchText(ed.value)
          const all=findMatches(view,query,{wholeWord:true})
          const matches=op==='find'?all.slice(0,1):all
          assert.ok(matches.length)
          const edit=replacementEdit(ed.value,view.text,matches,replacement)
          checkpoint()
          ed.applyReplacement(edit.text,edit.caret,{matches,replacement})
          model.replace(page,query,[replacement],op==='find'?page.words.findIndex(([w])=>w===query):undefined)
          break
        }
        case 'compose': {
          checkpoint()
          const data='夜 '
          ed.setSelectionRange(ed.value.length)
          ed.dispatchEvent(new window.Event('compositionstart'))
          const node=document.createTextNode(data)
          ed.lastElementChild?.append(node)
          document.getSelection()?.collapse(node,data.length)
          ed.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',data,bubbles:true,isComposing:true}))
          assert.equal(dailyCount(entry),model.live(page,entry.date))
          ed.dispatchEvent(Object.assign(new window.Event('compositionend'),{data}))
          page.words.push(...model.write(['夜'],entry.date,'type'))
          break
        }
        case 'midnight':
          model.midnight(notebook,entry.date)
          entry=blankEntry(date())
          time=Date.UTC(2026,11,21+notebook.history.length,10)
          closeDay(project,entry.date)
          break
      }
      if(['delete','cut','drag','aside','undo','redo','find','replaceAll','link'].includes(op))model.takeOver(notebook,page,claims)
      coverage.add(op)
      verify(op==='drag'||op==='aside'||op==='cut')
    }
    return {coverage,checks}
  } finally {
    Date.now=now
    ed.dispose()
    ed.remove()
  }
}

test('the real editor preserves credit and vocabulary through randomized Markdown edits',async t=>{
  const coverage=new Set<string>()
  let count=0
  for(const seed of seeds){
    const run=await runTrace(t,seed,trace(seed),replay)
    for(const op of run.coverage)coverage.add(op)
    count+=run.checks
  }
  assert.deepEqual(coverage,new Set(actions))
  t.diagnostic(seeds.length+' seeds, '+count+' saved states checked')
})
