import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {badgeStats} from '../src/badges.ts'
import {createEditor,installClipboard} from '../src/editor.ts'
import {blankEntry,closeEntry,dailyCount,done,recordEdit,recordImport,recordManuscriptEdit,settleProgress,vocabularyWords,words} from '../src/journal.ts'
import type {Chapter,Project} from '../src/types.ts'

Object.defineProperty(globalThis,'HTMLTextAreaElement',{value:window.HTMLTextAreaElement})
installClipboard()
const date='2026-12-21'
const chapter=():Chapter=>({id:crypto.randomUUID(),text:'',title:''})
const book=(...chapters:Chapter[]):Project=>({id:crypto.randomUUID(),title:'',kind:'book',archived:false,revision:1,updatedAt:1,chapters})

test('cutting and correcting an unfinished reference title cannot earn Hatchling',t=>{
  let day=blankEntry(date)
  recordEdit(day,'rain '.repeat(742),1)
  const ed=createEditor(undefined,[],undefined,undefined,()=>day)
  ed.addEventListener('input',ev=>recordEdit(day,ed.value,2,1,ev.inputType,ev.data,ed.selectionBeforeInput))
  document.body.append(ed)
  t.after(()=>{ed.dispose();ed.remove()})
  ed.value=day.text
  ed.focus()
  ed.setSelectionRange(ed.value.length)
  for(const c of 'A [west][r]\n\n[r]: https://ex.com/path "A title')ed.insertText(c)
  day=structuredClone(day)
  ed.setSelectionRange(ed.value.length-1,ed.value.length)
  ed.dispatchEvent(new ClipboardEvent('cut',{clipboardData:new DataTransfer(),bubbles:true,cancelable:true}))
  ed.insertText('e')
  ed.insertText('"')
  // The unresolved r was still visible when the first paragraph ended.
  assert.deepEqual([dailyCount(day),day.peakWords,day.completedAt,done(day)],[744,745,null,false])
  assert.equal(badgeStats([day],[],date).badges.find(b=>b.key==='hatchling')?.earned,false)
})

test('the actual reader determines saved credit and vocabulary at every keystroke',()=>{
  for(const text of [
    'A [west][r]\n\n[r]: https://ex.com/path "A title"',
    "A [west][r]\n\n[r]: https://ex.com/path 'A title'",
    'A [west][r]\n\n[r]: <https://ex.com/path>\n  (A title)',
    'A [west][r]\n\n> [r]: https://ex.com/path "A title"',
    'A [west][a long label]\n\n> [a long label]: https://ex.com/a(b)\n> "A title"',
    'A [west][two\n lines]\n\n[two lines]: /url',
    'A [west][lab\\]el]\n\n[lab\\]el]: /url "A title"',
    'A [west](https://ex.com/a(b(c(d))))',
    'A [west](https://ex.com/a_(b) (A title))',
    'A [west](<https://ex.com/a b> "A (title) with \\"quotes\\"")',
    'A ![west](https://ex.com/a "A title")',
    'A [![west](https://ex.com/image)](https://ex.com/link)',
    'A <tag name="abc def">west',
    'A <!DOCTYPE html> west',
    'A <?xml version="1.0" ?> west',
    'A <![CDATA[some words]]> west',
  ]){
    const day=blankEntry(date)
    day.goal=3
    for(const c of text){
      recordEdit(day,day.text+c,1,0,'insertText',c)
      const saved=structuredClone(day)
      assert.equal(dailyCount(saved),words(saved.text).length,saved.text)
      assert.deepEqual(vocabularyWords(saved),words(saved.text),saved.text)
      if(!text.includes('\n\n'))assert.equal(done(day),false,saved.text)
    }
    assert.deepEqual(vocabularyWords(day),['A','west'])
    recordEdit(day,day.text+'\n\nNext',2,1,'insertText','\n\nNext')
    assert.equal(day.completedAt,text.includes('\n\n')?1:2,text)
  }
})

test('delimiter corrections settle to the literal reader count',()=>{
  for(const [text,words] of [
    ['Alice,&amp;',['Alice']],
    ['It b*rain on snow*',['It','brain','on','snow']],
    ['A <!-- fix dates --> here',['A','fix','dates','here']],
    ['A [west][a], then [north][b].\n\n[a]: /a\n[b]: /b',['A','west','then','north']],
  ] as const){
    const day=blankEntry(date)
    day.goal=words.length+1
    for(const c of text){
      recordEdit(day,day.text+c,1,0,'insertText',c)
      if(!text.includes('\n\n'))assert.equal(done(day),false,day.text)
    }
    assert.deepEqual(vocabularyWords(day),words)
    assert.equal(done(day),text.includes('\n\n'),text)
  }
})

test('only the caret’s block waits for a definition',()=>{
  for(const exit of ['move','paragraph','close']){
    const day=blankEntry(date),opening='rain '.repeat(747)+'\n\n'
    recordEdit(day,opening,1)
    for(const ch of 'A [west][r]')recordEdit(day,day.text+ch,2,1,'insertText',ch)
    assert.equal(dailyCount(day),750)
    assert.equal(done(day),false)
    assert.equal(settleProgress(day,opening.length+1),false)
    if(exit==='move')settleProgress(day,0)
    if(exit==='paragraph')recordEdit(day,day.text+'\n\n',3,2,'insertParagraph')
    if(exit==='close')closeEntry(day,[])
    assert.equal(done(day),true,exit)
    assert.equal(day.peakWords,750)
    assert.ok(day.completedAt)
    if(exit==='paragraph'){
      for(const ch of '[r]: /map')recordEdit(day,day.text+ch,4,3,'insertText',ch)
      assert.deepEqual([dailyCount(day),day.peakWords,day.completedAt],[749,750,3])
    }
  }
})

test('editing either side of a definition cannot bank a temporarily visible address',()=>{
  for(const offset of [0,1,2,3]){
    const day=blankEntry(date),opening='rain '.repeat(742)+'A [west][r]\n\n'
    const text=opening+'[r]: https://ex.com/path "A title"', start=opening.length+offset
    recordEdit(day,text,1)
    assert.equal(dailyCount(day),744)
    recordEdit(day,text.slice(0,start)+text.slice(start+1),2,1,'deleteContentForward',null,{start,end:start})
    assert.equal(dailyCount(day),words(day.text).length)
    assert.ok(dailyCount(day)>=750)
    assert.deepEqual([day.peakWords,day.completedAt,done(day)],[744,null,false])
    recordEdit(day,text,3,2,'insertText',text.charAt(start),{start,end:start})
    assert.deepEqual([dailyCount(day),day.peakWords,day.completedAt,done(day)],[744,744,null,false])
    assert.equal(badgeStats([day],[],date).badges.find(b=>b.key==='hatchling')?.earned,false)
  }
})

test('a paragraph of bracketed prose counts immediately and survives closing',()=>{
  const day=blankEntry(date)
  day.goal=7
  for(const ch of 'He took a breath.\n\n[To be continued]')recordEdit(day,day.text+ch,1)
  assert.equal(done(day),true)
  closeEntry(day,[])
  assert.equal(dailyCount(day),7)
  assert.deepEqual(vocabularyWords(day,date,undefined,day.survivors),['He','took','a','breath','To','be','continued'])
})

test('a literal escaped definition can complete the goal immediately',()=>{
  const day=blankEntry(date)
  day.goal=2
  recordEdit(day,'[aside]\\: Run.',1)
  assert.deepEqual([dailyCount(day),day.peakWords,day.completedAt],[2,2,1])
})

test('returning to a settled link cannot retract the permanent peak',()=>{
  const day=blankEntry(date)
  day.goal=3
  for(const ch of 'Go [west](https://tiny.com')recordEdit(day,day.text+ch,1)
  assert.equal(done(day),false)
  settleProgress(day)
  assert.deepEqual([day.peakWords,day.completedAt],[5,1])
  recordEdit(day,day.text+')',2)
  assert.deepEqual([dailyCount(day),day.peakWords,day.completedAt],[2,5,1])
})

test('correcting an image title inside existing prose never credits its address or title',()=>{
  const day=blankEntry(date),before='There was ',after=' beside the tree.'
  day.goal=7
  recordEdit(day,before+after,1)
  let caret=before.length
  function type(c:string){
    recordEdit(day,day.text.slice(0,caret)+c+day.text.slice(caret),2,1,'insertText',c,{start:caret,end:caret})
    caret+=c.length
    assert.equal(done(day),false,day.text)
  }
  for(const c of '![rain](https://ex.com/image "The old image')type(c)
  recordEdit(day,day.text.slice(0,caret-1)+day.text.slice(caret),3,2,'deleteByCut',null,{start:caret-1,end:caret})
  caret--
  for(const c of 'e")')type(c)
  assert.deepEqual(vocabularyWords(day),['There','was','rain','beside','the','tree'])
  assert.deepEqual([dailyCount(day),day.peakWords],[6,6])
})

test('an unrelated definition leaves earlier literal labels visible',()=>{
  const day=blankEntry(date)
  recordEdit(day,'[rain][forest] is literal.\n\n',1)
  for(const c of '[r]: /url "Title"'){
    recordEdit(day,day.text+c,2,1,'insertText',c)
    assert.deepEqual(vocabularyWords(day).slice(0,4),['rain','forest','is','literal'])
  }
})

test('changing a definition affects the plain count throughout the book but holds its peak',()=>{
  const day=blankEntry(date),a=chapter(),b=chapter(),p=book(a,b)
  day.goal=3
  recordManuscriptEdit(day,p,b,'[r]: https://ex.com',1)
  recordManuscriptEdit(day,p,a,'A [west][r]',2)
  for(const c of ' "A title"'){
    recordManuscriptEdit(day,p,b,b.text+c,3,'insertText',c)
    assert.equal(dailyCount(day),words(a.text+'\n\n'+b.text).length)
    assert.deepEqual([day.peakWords,done(day)],[2,false])
  }
  assert.deepEqual([a.written,b.written,dailyCount(day)],[2,0,2])
  assert.equal(badgeStats([day],[p],date).badges.find(b=>b.key==='bowerbird')?.value,2)
})

test('native corrections keep the eligibility of every letter, including a shortened mixed word',()=>{
  for(const kind of ['imported','dictated','short paste']){
    const day=blankEntry(date)
    if(kind==='imported'){
      day.text='eh'
      recordImport(day)
    }else recordEdit(day,'eh',1,0,kind==='dictated'?'insertFromDictation':'insertFromPaste','eh')
    recordEdit(day,'teh',2,1,'insertText','t',{start:0,end:0})
    const expected=kind==='imported'?0:1
    assert.equal(dailyCount(day),expected)
    assert.deepEqual(vocabularyWords(day),[])
    for(const replacement of ['the','t']){
      const copy=structuredClone(day)
      recordEdit(copy,replacement,3,2,'insertReplacementText',replacement,{start:0,end:3})
      assert.deepEqual([dailyCount(copy),vocabularyWords(copy)],[expected,[]],kind)
      const inferred=structuredClone(day)
      recordEdit(inferred,replacement,3,2,'insertReplacementText')
      assert.deepEqual([dailyCount(inferred),vocabularyWords(inferred)],[expected,[]],kind)
    }
  }
})

test('a longer spelling correction of banked prose keeps its identity without using the next word',()=>{
  const day=blankEntry(date),a=chapter(),p=book(a)
  recordManuscriptEdit(day,p,a,'beleve me',1)
  const tomorrow=blankEntry('2026-12-22')
  recordManuscriptEdit(tomorrow,p,a,'believe me',2,'insertReplacementText','believe',0,{start:0,end:6})
  assert.deepEqual([a.written,p.written,dailyCount(tomorrow),vocabularyWords(a,tomorrow.date)],[2,2,0,[]])
})
