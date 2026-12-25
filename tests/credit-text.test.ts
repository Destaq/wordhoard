import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {createEditor,installClipboard,type Editor} from '../src/editor.ts'
import {blankEntry,iso,recordEdit,recordManuscriptEdit} from '../src/journal.ts'
import {markdown} from '../src/markdown.ts'
import type {Chapter,Project} from '../src/types.ts'
import {hasMain,mainFixture} from './credit-main.ts'
import {randomSource,seeds} from './credit-seeds.ts'
import {stores} from './credit-stores.ts'

const blocks=['# Dawn','The clouds broke.','> Rain\n    Wind\nSky\n\nDay','- Salt\n- Water','3. Then\n4. Later',
  '*One two three\nfour five*','A[^1]\n\n[^1]: secret note','See [west](https://example.org/path) and [town][r].',
  '[r]: /map "A title"','[To be continued]','Read chapter 23 and part 4.','A & B','']
const source=blocks.join('\n\n')
const reading=[
  'It was *windy* near [the lake](/west). We crossed [at dawn] by 5.',
  '# Morning\n\nThe clouds broke.\n\n> After the rain\n> the road shone like glass.',
  '- Light on the water\n- Wind in the trees\n- Snow along the shore',
  // Happy DOM omits <br> from the plain selection. Keep this rich copy on
  // one line and test disagreeing HTML and plain text explicitly below.
  'There was *light across the hill and down the other side* before sunrise.',
  'Go [west][r] to the water.[^1] Then follow the path across the old bridge.\n\n[r]: /map\n\n[^1]: Low tide.',
]
type Store=typeof import('../src/store.ts')

function transfer(target:Element,type:'copy'|'cut'|'paste',clipboardData=new DataTransfer()){
  target.dispatchEvent(new ClipboardEvent(type,{clipboardData,bubbles:true,cancelable:true}))
  return clipboardData
}

function drag(ed:Editor,type:'dragstart'|'drop'|'dragend',dataTransfer=new DataTransfer()){
  ed.dispatchEvent(Object.assign(new window.Event(type,{bubbles:true,cancelable:true}),{dataTransfer}))
  return dataTransfer
}

// Scope each release's document-level copy listener to its own Reading view.
function reader(install:typeof installClipboard){
  const view=document.createElement('article')
  view.className='prose'
  document.body.append(view)
  const add=document.addEventListener
  document.addEventListener=view.addEventListener.bind(view)
  try{install()}finally{document.addEventListener=add}
  return (text:string,start:number,end:number)=>{
    view.innerHTML=markdown(text)
    const range=document.createRange(),selection=document.getSelection()
    assert.ok(selection)
    const nodes=document.createTreeWalker(view,NodeFilter.SHOW_TEXT)
    let at=0
    for(let node=nodes.nextNode();node;node=nodes.nextNode()){
      const next=at+(node.textContent?.length??0)
      if(at<=start && start<next)range.setStart(node,start-at)
      if(at<end && end<=next){range.setEnd(node,end-at);break}
      at=next
    }
    selection.removeAllRanges()
    selection.addRange(range)
    return transfer(view,'copy')
  }
}

async function replay(seed:number,main:typeof import('../src/editor.ts'),released:ReturnType<typeof reader>,
    current:ReturnType<typeof reader>,tab:Store,recovery:Store){
  const random=randomSource(seed),day=blankEntry(iso())
  const chapter:Chapter={id:crypto.randomUUID(),title:'Page',text:''}
  const book:Project|null=seed%2?{id:crypto.randomUUID(),title:'Book',kind:'book',archived:false,revision:0,updatedAt:0,chapters:[chapter]}:null
  const doc=book?chapter:day
  const ed=createEditor(undefined,[],undefined,undefined,()=>doc)
  const live={ed,read:current},old={ed:main.createEditor(),read:released}
  document.body.append(old.ed,ed)
  if(book){
    ed.dataset.project=book.id
    ed.dataset.chapter=chapter.id
  }
  ed.addEventListener('input',ev=>{
    if(book)recordManuscriptEdit(day,book,chapter,ed.value,1,ev.inputType,ev.data,0,ed.selectionBeforeInput)
    else recordEdit(day,ed.value,1,0,ev.inputType,ev.data,ed.selectionBeforeInput)
  })
  let checks=0
  async function verify(op:string,difference?:[string,string]){
    const hint='seed '+seed+', step '+checks+', '+op
    if(difference)assert.deepEqual([old.ed.value,ed.value],difference,hint)
    else assert.equal(ed.value,old.ed.value,hint)
    assert.equal(doc.text,ed.value,hint)
    tab.mark(book,day,book?chapter.id:null)
    const [draft]=recovery.drafts()
    assert.equal(book?draft?.project?.chapters[0]?.text:draft?.entry?.text,ed.value,hint+' recovery')
    assert.ok(await tab.flush(),hint+' '+tab.problem()?.message)
    await tab.loadAll()
    const saved=book?tab.projects.get(book.id)?.chapters[0]:tab.entries.get(day.date)
    assert.equal(saved?.text,ed.value,hint+' reopened')
    checks++
  }
  const both=[old,live]
  try{
    const select=(target:Editor,start:number,end=start)=>{target.focus();target.setSelectionRange(start,end)}
    // Check both exact outputs for intentional changes, then undo each
    // edit so the next operation has the same source coordinates.
    async function changed(reason:string,text:string,expected:[string,string],edit:(target:Editor)=>void){
      for(const {ed} of both){select(ed,0,ed.value.length);ed.insertText(text)}
      await verify(reason+' setup')
      for(const {ed} of both)edit(ed)
      await verify(reason,expected)
      for(const {ed} of both)ed.undo()
      await verify('undo '+reason)
    }
    if(seed===seeds[0]){
      await changed('exiting a list starts a new paragraph','- Rain\n- ',['- Rain\n','- Rain\n\n'],ed=>{
        ed.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertParagraph',cancelable:true}))
      })
      await changed('surviving emphasis needs its own opener','*One two\nthree*',['Rain\nthree*','Rain\n*three*'],ed=>{
        select(ed,0,8)
        ed.insertText('Rain')
      })
      await changed('rich conversion would merge two words','Clouds',['**Ada**Rome','Ada Rome'],ed=>{
        const data=new DataTransfer()
        data.setData('text/plain','Ada Rome')
        data.setData('text/html','<strong>Ada</strong>Rome')
        select(ed,0,ed.value.length)
        transfer(ed,'paste',data)
      })
    }
    // The detached sentence must not become a definition or a list marker.
    const prefix='Read chapter \n\nHe said '
    for(const {ed} of both){select(ed,0,ed.value.length);ed.insertText(prefix)}
    await verify('prefix')
    for(const [lead,fragment,to,before,after] of [
      ['She whispered ','[aside]: /run.',prefix.length,prefix+'\n\n[aside]: /run.',prefix+'[aside]\\: /run.'],
      ['I skimmed chapter ','3. Then we left.',13,'Read chapter 3. Then we left.\n\nHe said ','Read chapter 3\\. Then we left.\n\nHe said '],
    ] as const){
      for(const {ed,read} of both){
        const clip=read(lead+fragment,lead.length,lead.length+fragment.length)
        select(ed,to)
        transfer(ed,'paste',clip)
      }
      await verify('literal '+fragment,[before,after])
      for(const {ed} of both)ed.undo()
      await verify('undo literal')
    }
    for(const {ed} of both){select(ed,0,ed.value.length);ed.insertText(source)}
    await verify('initial')
    // Identify lines participating in multiline emphasis in the released
    // editor before generating an edit. Never filter a comparison by output.
    const fragmentLine=(at:number)=>!!old.ed.children[old.ed.value.slice(0,at).split('\n').length-1]?.querySelector('[data-close]')
    const actions=['type','outside','outside','copy','cut','drop','reader','reader','undo','redo','delete'] as const
    for(let i=0;i<36;i++){
      const op=actions[random()%actions.length]
      const start=random()%Math.max(1,ed.value.length),end=Math.min(ed.value.length,start+1+random()%40)
      const to=random()%(ed.value.length+1),replace=random()%3?0:random()%10
      const fragment=(blocks[random()%blocks.length]??'')+'\n'
      const a=random()%fragment.length,b=random()%2?fragment.length:a+1+random()%(fragment.length-a)
      const text=i%3?fragment.slice(a,b):fragment
      const line=reading[i%reading.length]??source
      const from=random()%40,until=from+1+random()%(47-from)
      const selected=ed.value.slice(start,end)
      // Replacing a fragment or clipping only its newline can now supply
      // a missing delimiter. Still cut, delete and copy through its words.
      if(op==='type' && (fragmentLine(start)||fragmentLine(end)))continue
      if((op==='cut'||op==='copy') && (/^[ \t]*\n/.test(selected) && fragmentLine(start) ||
          /\n[ \t]*$/.test(selected) && fragmentLine(end)))continue
      // A range starting inside a footnote can acquire its opening [^
      // from the old editor's balanced copy of that label.
      const copied=(op==='cut'||op==='copy') && selected.includes(']:') ? main.balancedRange(ed.value,start,end) : ''
      const inline=/^\[[^\]\n]+\]: /.test(copied) && /\S/.test(ed.value.slice(ed.value.lastIndexOf('\n',start-1)+1,start))
      const clips=new Map<Editor,DataTransfer>()
      for(const {ed,read} of both){
        select(ed,start,end)
        if(op==='cut'||op==='copy')clips.set(ed,transfer(ed,op))
        else if(op==='reader')clips.set(ed,read(line,from,until))
        else if(op==='undo'||op==='redo')ed[op]()
        else if(op==='type')ed.insertText(text)
        else if(op==='delete')ed.dispatchEvent(new InputEvent('beforeinput',{inputType:'deleteContentBackward',cancelable:true}))
        else{
          const data=new DataTransfer()
          data.setData('text/plain',text)
          clips.set(ed,data)
        }
      }
      if(op==='cut'||op==='copy')await verify(op)
      const before=ed.value
      // Avoid replacing a fragment or splitting its style around a space.
      // Ordinary insertions still land at random offsets inside emphasis.
      let at=Math.min(to,before.length)
      if(clips.size && !clips.get(old.ed)?.getData('text/plain').trim() && fragmentLine(at))at=0
      const stop=op==='drop'||replace && (fragmentLine(at)||fragmentLine(at+replace))?at:Math.min(before.length,at+replace)
      for(const [target,data] of clips){
        select(target,at,stop)
        if(op==='drop')drag(target,'drop',data)
        else transfer(target,'paste',data)
      }
      if(inline && ed.value!==old.ed.value){
        // A random cut can detach the same kind of inline definition as
        // the Reading example. Check the entire splice, then reunite the
        // source coordinates with an ordinary undo in both editors.
        const splice=(part:string)=>before.slice(0,at)+part+before.slice(stop)
        // A detached footnote followed by another paragraph used to
        // move to the end of the document. Keep its literal text in place.
        const note=/^\[\^\d+\]: [^\n]+(?=\n\n)/.exec(copied)?.[0]
        const previous=note?splice(copied.slice(note.length))+'\n\n'+note:splice(copied)
        await verify(op+' inline definition',[previous,splice(copied.replace(']:',']\\:'))])
        for(const {ed} of both)ed.undo()
        await verify('undo inline definition')
      }else await verify(op+' '+start+'..'+end+' to '+at)
    }
    // 3200328 disabled local dragstart. Compare a single move and its undo
    // with the equivalent cut + paste and two undo steps on that release.
    const word=Array.from(ed.value.matchAll(/[a-z]{3,}/gi)).at(random()%3)
    if(word){
      const start=word.index+1,end=word.index+word[0].length,front=random()%2
      select(old.ed,start,end)
      const clip=transfer(old.ed,'cut')
      select(old.ed,front?0:old.ed.value.length)
      transfer(old.ed,'paste',clip)
      select(ed,start,end)
      const data=drag(ed,'dragstart')
      select(ed,front?0:ed.value.length)
      drag(ed,'drop',data)
      drag(ed,'dragend',data)
      await verify('drag')
      old.ed.undo();old.ed.undo();ed.undo()
      await verify('undo drag')
      old.ed.redo();old.ed.redo();ed.redo()
      await verify('redo drag')
    }
    return checks
  }finally{
    tab.discardLocal()
    for(const {ed} of both){ed.dispose();ed.remove()}
  }
}

test('random editor text agrees with 3200328 and survives recovery, save and reopen',{skip:!hasMain},async t=>{
  Object.assign(globalThis,{HTMLTextAreaElement:window.HTMLTextAreaElement,Event:window.Event,localStorage:window.localStorage})
  document.body.innerHTML='<dialog id="modal"></dialog>'
  const main:typeof import('../src/editor.ts')=await import((await mainFixture(t))+'/editor.ts')
  const released=reader(main.installClipboard),current=reader(installClipboard)
  const tab=await import('../src/store.ts')
  const recovery:Store=await import('../src/store.ts?recovery='+crypto.randomUUID())
  const counts=new Map<string,number>(),each=stores(t)
  for(const seed of seeds)await each(async name=>{
    const checks=await replay(seed,main,released,current,tab,recovery)
    counts.set(name,(counts.get(name)??0)+checks)
  })
  t.diagnostic(seeds.length+' seeds, states saved and reopened by store '+JSON.stringify([...counts]))
})
