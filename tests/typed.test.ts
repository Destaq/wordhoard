import test from 'node:test'
import assert from 'node:assert/strict'
import {badgeStats} from '../src/badges.ts'
import {formatMarkdown} from '../src/editor.ts'
import {blankEntry,dailyCount,recordEdit} from '../src/journal.ts'
import {joinTyping,splitTyping} from '../src/origins.ts'
import type {Chapter,Entry} from '../src/types.ts'

const distinct=(day:Entry)=>badgeStats([day],[],day.date).badges.find(b=>b.id===54)?.value

test('dictated words count toward the goal but never introduce typed vocabulary',()=>{
  for(const type of ['insertFromDictation','insertDictationText']){
    const day=blankEntry('2026-01-01')
    const speech=Array.from({length:100},(_,i)=>'word'+i).join(' ')
    recordEdit(day,speech,1,0,type,speech)
    assert.equal(dailyCount(day),100)
    assert.equal(distinct(day),0,type)
    recordEdit(day,day.text+' rain rain',2)
    assert.equal(distinct(day),1)
  }
})

test('a link around pasted text does not turn its label into typed prose',()=>{
  const day=blankEntry('2026-01-01')
  recordEdit(day,'rain snow',1,0,'insertFromPaste')
  const link=formatMarkdown(day.text,0,4,'](https://example.org)')
  recordEdit(day,link.text,2,1,'insertLink')
  recordEdit(day,day.text+' sky sky',3,2,'insertText')
  assert.equal(distinct(day),1)
})

test('mixed prose retains its authorship across formatting, link edits and adjacent delimiters',()=>{
  const day=blankEntry('2026-01-01')
  recordEdit(day,'rain ',1)
  recordEdit(day,day.text+'snow ',2,1,'insertFromPaste')
  recordEdit(day,day.text+'sky',3)
  function format(start:number,end:number,mark:string|null,type:string){
    const next=formatMarkdown(day.text,start,end,mark)
    assert.notEqual(next.text,day.text)
    recordEdit(day,next.text,4,3,type)
    assert.equal(distinct(day),2,day.text)
  }
  format(0,4,'**','formatBold')
  format(0,day.text.length,'*','formatItalic')
  format(0,day.text.length,'](https://example.org)','insertLink')
  format(0,day.text.length,null,'formatRemove')
})

test('unresolved references remain visible prose after formatting another word',()=>{
  const day=blankEntry('2026-01-01')
  recordEdit(day,'[rain][forest] rain rain ',1)
  recordEdit(day,day.text+'snow',2,1,'insertFromPaste')
  const bold=formatMarkdown(day.text,15,19,'**')
  recordEdit(day,bold.text,3,2,'formatBold')
  assert.equal(distinct(day),2)
})

test('editing a CRLF import uses the normalized UTF-16 caret and keeps the earlier ranges',()=>{
  const day=blankEntry('2026-01-01')
  const prefix='🌳 rain\r\n'
  day.text=prefix+'snow\r\nfrost '
  day.origins=[[0,prefix.length,'typed',day.date],[prefix.length,day.text.length,'imported']]
  const old=day.text.replaceAll('\r\n','\n')
  recordEdit(day,old+'sky sky sky',1,0,'insertText','sky sky sky',{start:old.length,end:old.length})
  assert.equal(distinct(day),2)
})

test('a structural edit retains explicit provenance when all the original prose was typed',()=>{
  const left:Chapter={id:'left',title:'',text:'rain '}
  const right:Chapter={id:'right',title:'',text:'snow'}
  const date='2026-01-01'
  splitTyping({...left,text:left.text+right.text,origins:[[0,9,'typed',date]]},left,right,left.text.length)
  assert.deepEqual(left.origins,[[0,5,'typed',date]])
  assert.deepEqual(right.origins,[[0,4,'typed',date]])
  joinTyping(left,right,'rain \n\nsnow')
  assert.deepEqual(left.origins,[[0,5,'typed',date],[5,7,'pasted'],[7,11,'typed',date]])
})

test('formatting a passage preserves long runs of words, spaces and punctuation',()=>{
  const day=blankEntry('2026-01-01'), words='Rain, rain. '.repeat(500)
  recordEdit(day,words+'snow '+words,1)
  const next=formatMarkdown(day.text,words.length,words.length+4,'**')
  recordEdit(day,next.text,2,1,'formatBold')
  assert.equal(day.origins?.length,5)
  assert.equal(dailyCount(day),2001)
  assert.equal(distinct(day),2)
})

test('a replacement without a selection never splits a supplementary letter between origins',()=>{
  for (const [old,letter] of [['𐐀','𐐁'],['𐐀','𐠀']] as const){
    const day=blankEntry('2026-01-01')
    day.text=old
    day.origins=[[0,old.length,'imported']]
    recordEdit(day,letter,1,0,'insertText',letter)
    assert.deepEqual(day.origins,[[0,letter.length,'typed',day.date]])
    assert.equal(dailyCount(structuredClone(day)),1)
  }
})
