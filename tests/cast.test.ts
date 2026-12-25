import test from 'node:test'
import assert from 'node:assert/strict'
import {compactAnalysis} from '../src/insights.ts'
import {castOf, findNames, linesOf} from '../src/names.ts'
import {chapterProse} from '../src/scenes.ts'
import {parseProjects, exportRecovery} from '../src/transfer.ts'
import {correct} from '../src/cast-view.ts'
import type {CastEdit, Project} from '../src/types.ts'
import {heldOut, passages, type Passage} from './cast-passages.ts'
import {classics} from './cast-classics.ts'

const people=(texts: string | string[], edits?: CastEdit[], script=false)=>
  castOf(findNames([texts].flat().map(text=>linesOf(chapterProse(text,undefined,script))),edits))
const counts=(...args: Parameters<typeof people>)=>Object.fromEntries(people(...args).map(p=>[p.name,p.count]))
const plain=(name: string)=>name.toLowerCase().replaceAll('’',"'").replace(/[.“”]/g,'')

// Every person found once under any of their names is a hit. A second entry
// for the same person is as wrong as a street.
function score(list: Passage[]) {
  let hits=0, found=0, expected=0
  const mistakes: string[]=[]
  for (const {name,text,cast,script} of list) {
    const left=cast.map(names=>names.map(plain)), got=people(text,[],script)
    found+=got.length
    expected+=cast.length
    for (const person of got) {
      const i=left.findIndex(names=>names.includes(plain(person.name)))
      if (i<0) mistakes.push(name+': '+person.name)
      else { hits++; left.splice(i,1) }
    }
    for (const [missed] of left) mistakes.push(name+': no '+missed)
  }
  return {precision:hits/found,recall:hits/expected,mistakes}
}

test('passages and classic chapters keep nearly everyone and nothing else',t=>{
  // Before: 47%, 50% and 46% of the names shown were people, and 73%, 81% and
  // 68% of the people were shown. The held-out passages scored 100% and 89%
  // the first time they ran.
  for (const [label,list,recall] of [['Passages',passages,.98],['Held out',heldOut,.95],['Classics',classics,.95]] as const) {
    const {precision,recall:share,mistakes}=score(list)
    t.diagnostic(`${label} · precision ${(100*precision).toFixed(1)}% · recall ${(100*share).toFixed(1)}% · ${mistakes.join('; ') || 'no mistakes'}`)
    assert.ok(precision>=.98,label+' precision '+precision+' '+mistakes.join('; '))
    assert.ok(share>=recall,label+' recall '+share+' '+mistakes.join('; '))
  }
})

const farm=[
  'Old Man Carver spat. “Morning, Mr. Carver,” said Josie. Josie’s boots were wet.',
  'Carver laughed. Old Man had never liked Josie. Donkey watched Carver’s hat.\n***\nDonkey slept. Josie asked Donkey to move.',
]
test('Old Man Carver is one person in the cast, scenes, pairs and point of view',()=>{
  const a=compactAnalysis(farm)
  assert.deepEqual(a.cast,[['Old Man Carver',5],['Josie',4],['Donkey',3]])
  assert.deepEqual(a.castForms[0],[['Carver',2],['Old Man Carver',1],['Mr. Carver',1],['Old Man',1]])
  assert.deepEqual(a.sections.map(s=>s.cast),[[2,2,0],[3,2,3]])
  assert.deepEqual(a.craft?.pairs,[['Josie and Old Man Carver',2],['Donkey and Josie',2],['Donkey and Old Man Carver',1]])
  assert.equal(a.craft?.rows[1]?.name,null)
  assert.equal(compactAnalysis(['Carver ran. Old Man Carver fell. “Josie,” he said.']).craft?.rows[0]?.name,'Old Man Carver')
})

test('a chapter on its own uses the names from the whole book',()=>{
  const a=compactAnalysis(farm,true,undefined,1)
  assert.deepEqual(a.cast,[['Old Man Carver',3],['Donkey',3],['Josie',2]])
  assert.deepEqual(a.sections.map(s=>s.cast),[[3,3,2]])
  assert.equal(compactAnalysis(farm,true,undefined,1,false,[['Donkey','']]).cast.length,2)
})

test('an ordinary old man stays out of echoes only where he is part of a name',()=>{
  const {craft}=compactAnalysis(['Old Man Carver sat. Old Man Carver stood. An old gate, an old man, an old hat, an old man.'])
  assert.deepEqual(craft?.worst.map(e=>[e.word,e.hits.length]),[['old',4],['man',2]])
})

test('a wife, a daughter and a namesake are not the same person',()=>{
  assert.equal(counts('Mr. Carver sat. Mrs. Carver stood. The guard asked Mr. Carver to leave.')['Mrs. Carver'],1)
  assert.deepEqual(counts('Josie Carver ran home. Old Man Carver waited. “Late,” said Carver. Josie shrugged. Carver sighed.'),
    {'Old Man Carver':3,'Josie Carver':2})
  assert.deepEqual(counts('Tom Reed and Ellen Reed came late. Tom sat with Ellen. Ellen thanked Tom.'),{'Ellen Reed':3,'Tom Reed':3})
})

test('capitals at the start of a sentence count only when they are names',()=>{
  assert.deepEqual(counts('“Will you stay?” asked June. “Will they?” Will said nothing. She kissed Will. Will nodded. Will it rain?'),{Will:3,June:1})
  assert.deepEqual(counts('In Vienna Ivo slept. “Ivo,” she said, and Ivo woke. Behind Ivo the clock struck.'),{Ivo:4})
  assert.deepEqual(counts('Called Priyanka. Priyanka laughed. I told Priyanka so.'),{Priyanka:3})
})

test('initials make a surname of a word that often ends a place name',()=>{
  assert.deepEqual(counts('J. T. Marsh signed the ledger. “That’s not your name,” said Lou. Marsh smiled at Lou.'),{'J. T. Marsh':2,Lou:2})
})

test('shouts and script cues add to people the text already knows',()=>{
  assert.deepEqual(counts('“JOSIE!” Carver ran. “I hear you, Carver,” said Josie. NO ENTRY, said the sign.'),{Josie:2,Carver:2})
  assert.deepEqual(counts('INT. BARN - DAY\n\nMARA VOSS waits.\n\nMARA (V.O.)\nI hate PARIS.\n\nMARA & JOSS\nHello.\n\nVoss sits.',[],true),{'Mara Voss':4,Joss:1})
})

test('a correction merges, hides or splits a name and follows it into every count',()=>{
  assert.deepEqual(counts(farm,[['Donkey','Josie']]),{Josie:7,'Old Man Carver':5})
  assert.deepEqual(counts(farm,[['Old Man Carver','']]),{Josie:4,Donkey:3})
  assert.deepEqual(counts(farm,[['Carver','Carver']]),{Josie:4,'Old Man Carver':3,Donkey:3,Carver:2})
  // The name can be spelled another way, or be gone from the manuscript.
  assert.deepEqual(counts(farm,[['DONKEY','josie'],['Nobody','Josie'],['Josie','Nobody']]).Donkey,undefined)
  // Merge into someone, then hide them both.
  assert.deepEqual(counts(farm,[['Donkey','Josie'],['Josie','']]),{'Old Man Carver':5})
  const a=compactAnalysis(farm,true,undefined,undefined,false,[['Donkey','Josie']])
  assert.deepEqual(a.craft?.pairs,[['Josie and Old Man Carver',2]])
})

test('a later change replaces the last one for the same name, up to 200 of them',()=>{
  assert.deepEqual(correct([['Ox',''],['Kid','']],'Ox','Donkey'),[['Kid',''],['Ox','Donkey']])
  let edits: CastEdit[]=[]
  for (let i=0;i<205;i++) edits=correct(edits,'n'+i,'')
  assert.equal(edits.length,200)
  assert.equal(edits[0]?.[0],'n5')
})

test('corrections travel in backups and recovery files, and bad ones stop the import',()=>{
  const project={id:'b6f74076-cc30-45ae-8d35-6c524547faef',title:'The Gate',kind:'story',archived:false,revision:1,updatedAt:0,chapters:[]}
  const read=(cast?: unknown)=>parseProjects('backup.json',JSON.stringify({entries:[],projects:[{...project,cast}]}))[0]
  const cast: CastEdit[]=[['Carver','Old Man Carver'],['Kid','']]
  const saved=read(cast) as Project
  assert.deepEqual(saved.cast,cast)
  assert.ok(!('cast' in (read() ?? {})))
  assert.deepEqual(JSON.parse(exportRecovery([{project:saved,date:'2026-01-01'}])).projects[0].cast,cast)
  for (const bad of [null,{},[['Kid']],[['','Kid']],[['Kid',1]],[['k'.repeat(121),'']],Array(201).fill(['Kid',''])]) assert.throws(()=>read(bad),/cast/)
})

test('names in a 150,000-word book take a fraction of the report',()=>{
  const text=classics.map(c=>c.text).join('\n\n'), words=text.split(/\s+/).length
  const parts=Array.from({length:Math.ceil(150000/words)},()=>text).map(part=>linesOf(chapterProse(part)))
  const times=Array.from({length:3},()=>{const start=performance.now(); findNames(parts); return performance.now()-start})
  assert.ok(Math.min(...times)<1000,'took '+Math.min(...times)+' ms')
})
