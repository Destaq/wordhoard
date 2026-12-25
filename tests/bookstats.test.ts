import assert from 'node:assert/strict'
import test from 'node:test'
import type {Chapter, Project} from '../src/types.ts'
import {activity, bookStats, daysBetween, forecast, wordChanges, type Snapshot} from '../src/bookstats.ts'
import {bookReport, bookTab, changeRows, targetLine} from '../src/bookstats-view.ts'
import {datedTexts} from '../src/drafts.ts'
import {esc, decimal, fold, note} from '../src/insights.ts'
import {renderLine} from '../src/editor.ts'
import {isSceneBreak, scenes} from '../src/scenes.ts'
import {statsLoader} from '../src/stats-loader.ts'
import {runStats} from '../src/stats-worker.ts'
import {blankEntry, dailyCount, importProject, projectSize, recordManuscriptEdit, restoreChapters, splitChapter} from '../src/journal.ts'

const today='2026-04-01'
const helpers={esc,decimal,fold,note}
const chapter=(id: string,text: string): Chapter=>({id,title:id,text})
const book=(...chapters: Chapter[]): Project=>({
  title:'Book',id:'book',revision:1,updatedAt:0,kind:'book',archived:false,chapters
})
const draft=(chapterId: string,date: string,text: string,entered?: number,growth=entered): Snapshot=>
  ({projectId:'book',chapterId,date,text,entered,growth})
function saved(project: Project, chapter: Chapter): Snapshot {
  assert.ok(chapter.credit)
  const {date,words:chapterWords}=chapter.credit
  assert.ok(Array.isArray(chapter.origins))
  return {...draft(chapter.id,date,chapter.text),origins:chapter.origins,chapterWords,projectSize:projectSize(project)}
}
const render=(project: Project,drafts: Snapshot[])=>bookReport(bookStats(project,drafts,today),project,today,helpers)

test('freshness and scene map use the same heading and reference names as the editor',()=>{
  const p=book(chapter('a','[port]: https://example.org'),{id:'b',title:'',text:'## The [shore][port] & sea'})
  assert.equal(render(p,[]).match(/data-open-chapter="b">The shore &amp; sea</g)?.length,2)
})

test('first-draft survival resolves each side against the corresponding manuscript',()=>{
  const link='I read [the letter][archive].[^1]', plain='I read the letter.', date='2026-03-01'
  const refs='[archive]: https://example.org/archive\n\n[^1]: For my sister.'
  const p=book(chapter('a',plain),chapter('b','The end.'))
  for (const when of [date,'2026-02-28']) {
    const history=[draft('b',today,'The end.'),{...draft('a',date,link),chapterOrder:['a','b']},draft('b',when,refs)]
    assert.equal(bookStats(p,history,today).chapters[0]?.survives,1)
  }
  // Unresolved labels were visible in the first draft, even if they now resolve.
  const history=[draft('b',today,refs),draft('a',date,link)]
  const current=book(chapter('a',link),chapter('b',refs))
  assert.equal(bookStats(current,history,today).chapters[0]?.survives,4/5)
})

test('dated references use only the active chapters in recorded order, including in Book Stats',()=>{
  const letter={projectId:'book',chapterId:'a',projectTitle:'Book',title:'',updatedAt:2,
    text:'I read [the letter][archive].[^1]'}
  const north={...letter,chapterId:'n',text:'[archive]: https://north.example',date:today,updatedAt:3}
  const south={...north,chapterId:'s',text:'[archive]: https://south.example',date:'2026-02-01'}
  const deleted={...south,chapterId:'d',text:'[^1]: Do not circulate.\n\n[archive]: https://private.example'}
  const history=[deleted,south,north]
  const ordered={...letter,chapterOrder:['a','n','s']}
  const text=datedTexts([ordered,north],today,history).get(ordered)
  assert.equal(text,letter.text+'\n\n'+north.text)
  assert.equal(datedTexts([letter,north],today,history).get(letter),letter.text)
  const older={...deleted,chapterOrder:['a','s']}
  const alone={...letter,chapterOrder:['a']}
  assert.equal(datedTexts([alone],today,[older]).get(alone),letter.text)
  // Neither conflicting copies nor a gap before a competing definition
  // can establish which destination the writer saw.
  const conflict={...north,chapterOrder:['a','n']}
  assert.equal(datedTexts([alone,conflict],today,[]).get(alone),letter.text)
  const incomplete={...letter,chapterOrder:['a','missing','n']}
  assert.equal(datedTexts([incomplete,north],today,[]).get(incomplete),letter.text)
  const p=book(chapter('a','I read the letter.'))
  const latest={...letter,date:today}
  for (const row of [latest,{...latest,chapterOrder:['a']}]) {
    assert.equal(bookStats(p,[deleted,row],today).chapters[0]?.survives,4/5)
  }
})

test('a dated excerpt cannot revive retired definitions or borrow them from a different book',()=>{
  const c={projectId:'book',chapterId:'a',projectTitle:'Book',title:'',updatedAt:1,text:'[Read][letter]'}
  const link={...c,chapterId:'b',date:'2026-01-01',text:'[letter]: https://example.org/archive'}
  const other={...link,projectId:'other',text:'[letter]: https://example.org/other'}
  for (const row of [{...link,kind:'removal' as const},{...link,chapterId:'joined',joinedIds:['b']},link]) {
    const removal={...row,date:'2026-02-02',text:''}
    assert.equal(datedTexts([c],today,[link,other,removal]).get(c),c.text)
  }
})

test('unwritten, imported and missing manuscripts have no invented growth or finish date',()=>{
  assert.match(bookTab({source:'journal',sources:[]},()=>''),/Library/)
  for (const p of [book(),book(chapter('1','')),book(chapter('1','An imported draft.'))]) {
    const result=bookStats(p,[],today)
    assert.deepEqual(result.days,[])
    assert.equal(result.change30,null)
    assert.equal(result.chapters[0]?.days ?? 0,0)
    assert.equal(result.chapters[0]?.survives ?? null,null)
    assert.equal(result.chapters[0]?.change ?? null,null)
    const html=render(p,[])
    assert.match(html,/Set a word target/)
    assert.match(html,/History starts when you import/)
    assert.doesNotMatch(html,/book-growth|30-day pace|Edit target/)
  }
})

test('daily ledgers survive reordering and renaming, and exclude other books and future dates',()=>{
  const a=chapter('a','one four'), b=chapter('b','five six seven')
  a.title='A new title'
  const history=[
    draft('b',today,b.text,2),draft('a','2026-03-10','one two three four',2),
    draft('a','2026-02-03','one two',0,2),draft('b','2026-02-03','five',0,1),
    draft('a','2026-03-17',a.text,0,-2),
    draft('b','2026-05-01','future version',1),{...draft('b',today,'other book',2),projectId:'other'}
  ]
  const data=bookStats(book(b,a),history,today)
  assert.deepEqual(data.days.map(d=>[d.date,d.total,d.added,d.removed,d.baseline]),[
    ['2026-02-03',3,0,0,3],['2026-03-10',5,2,0,0],
    ['2026-03-17',3,0,2,0],[today,5,2,0,0]
  ])
  assert.equal(data.size,5)
  assert.equal(data.change30,2)
  assert.deepEqual(data.chapters.map(c=>[c.id,c.last,c.days,c.change,c.survives]),[
    ['b',today,2,2,1],['a','2026-03-17',3,0,0.5]
  ])
  assert.deepEqual(bookStats(book(a,b),history,today).days,data.days)
  const html=render(book(b,a),history)
  assert.match(html,/role="img" aria-label="Recorded size from 3 words/)
  assert.match(html,/data-open-chapter="a">A new title/)
  assert.match(changeRows(data.days),/\+0 \/ −2 · revising/)
  assert.match(html,/50%/)
})

test('a completely cut chapter still has its first drafting day and a signed pace for cuts',()=>{
  const p=book(chapter('a',''))
  const days=[draft('a','2026-02-01','first words',2),draft('a',today,'',0,-2)]
  const data=bookStats(p,days,today)
  assert.deepEqual(data.days.map(d=>[activity(d),d.added,d.removed]),[['Drafting',2,0],['Revising',0,2]])
  assert.equal(data.chapters[0]?.survives,0)
  assert.equal(data.change30,-2)
  assert.equal(data.median,null)
  assert.equal(activity({date:today,total:500,added:620,removed:410,baseline:0}),'Revising')
})

test('growth and hand entry are capped per chapter before summing, excluding the cutoff day',()=>{
  const p=book(chapter('a','old house'),chapter('b','more lost pages'),chapter('c','new'))
  const drafts=[
    draft('a','2026-03-02','old house door',3),draft('a','2026-03-03','old house',0,-1),
    draft('b',today,'more lost pages',1,3),draft('c',today,'new',20,1)
  ]
  const data=bookStats(p,drafts,today)
  assert.equal(data.change30,1)
  assert.deepEqual(data.chapters.map(c=>c.change),[-1,1,1])
  assert.equal(data.days.at(-1)?.added,2)
  const html=render(p,drafts)
  assert.match(html,/Dotted lines/)
  assert.match(html,/\+1 in the last 30 days/)
  assert.equal(bookStats(p,drafts.slice(1),today).change30,null)
})

test('legacy drafts give sizes and first-draft survival, never inferred writing credit',()=>{
  const a={...chapter('a','one two three'),written:3,startedHere:true,firstPaste:{date:today,words:99}}
  const p=book(a), history=[draft('a','2026-02-02','one'),draft('a',today,a.text)]
  const data=bookStats(p,history,today)
  assert.deepEqual(data.days.map(d=>[d.total,d.added,activity(d)]),[[1,0,'Size only'],[3,0,'Size only']])
  assert.equal(data.chapters[0]?.survives,1)
  assert.equal(data.chapters[0]?.change,null)
  assert.equal(data.change30,null)
  assert.match(render(p,history),/without writing counts/)
})

test('a later bulk paste changes the measured size without changing drafting pace',()=>{
  const c=chapter('new',''), p=book(chapter('old','start'),c)
  recordManuscriptEdit(blankEntry('2026-03-31'),p,c,'word '.repeat(500),1)
  const history=[draft('old','2026-01-01','start'),saved(p,c)]
  const e=blankEntry(today)
  recordManuscriptEdit(e,p,c,c.text+'paste '.repeat(100),2,'insertFromPaste')
  const data=bookStats(p,[...history,saved(p,c)],today)
  assert.equal(data.change30,500)
  assert.deepEqual(data.days.map(d=>d.added),[0,500,0])
  assert.equal(data.days.at(-1)?.total,601)
  assert.equal(e.projectWords,0)
})

test('internal pastes and bulk restores add size, then each half of a split earns its own credit',()=>{
  const a=chapter('a',''), b=chapter('b',''), p=book(a), day=blankEntry(today)
  recordManuscriptEdit(day,p,a,'two words ',1,'insertFromPaste','two words ',0,{start:0,end:0,internal:true})
  assert.equal(bookStats(p,[saved(p,a)],today).days[0]?.added,0)
  restoreChapters(day,p,[{...a,text:a.text+'rain '.repeat(100)}],2)
  const left=p.chapters[0]
  assert.ok(left)
  assert.equal(bookStats(p,[saved(p,left)],today).days[0]?.added,0)
  splitChapter(left,b,260,p,day)
  p.chapters.push(b)
  recordManuscriptEdit(day,p,left,left.text+'fresh',3)
  recordManuscriptEdit(day,p,b,b.text+'two more',4)
  const data=bookStats(p,[saved(p,left),saved(p,b)],today)
  assert.deepEqual(data.days[0],{date:today,total:105,added:3,removed:0,baseline:102})
  assert.deepEqual(data.chapters.map(c=>c.change),[1,2])
  assert.equal(dailyCount(day),3)
})

test('partial and full cuts of a paste stay uncredited through undo, redo and retyping',()=>{
  const pasted='paste '.repeat(500), typed='word '.repeat(65)
  for (const kept of [0,300]) {
    const c=chapter('new',''), p=book(c), e=blankEntry(today), rest='paste '.repeat(kept)
    for (const [type,text] of [['insertFromPaste',pasted],['deleteByCut',rest],['historyUndo',pasted],
      ['historyRedo',rest],['historyUndo',pasted]] as const) {
      recordManuscriptEdit(e,p,c,text,1,type)
      const row=bookStats(p,[saved(p,c)],today).days[0]
      assert.deepEqual([dailyCount(e),c.written,row?.added,row?.removed,row?.baseline],[0,0,0,0,text===pasted?500:kept])
    }
    recordManuscriptEdit(e,p,c,'',2,'historyUndo')
    recordManuscriptEdit(e,p,c,typed,3)
    assert.equal(bookStats(p,[saved(p,c)],today).days[0]?.added,65)
  }
})

test('whitespace or formatting before an initial paste still leaves an uncredited baseline',()=>{
  for (const prefix of ['\n','  \n\n','**','### ','***\n\n']) {
    const c=chapter('a',''), p=book(c), day=blankEntry(today)
    recordManuscriptEdit(day,p,c,prefix,1,'insertParagraph')
    recordManuscriptEdit(day,p,c,prefix+'paste '.repeat(500),2,'insertFromPaste')
    assert.equal(dailyCount(day),0)
    assert.deepEqual(bookStats(p,[saved(p,c)],today).days[0],{date:today,total:500,added:0,removed:0,baseline:500})
    recordManuscriptEdit(day,p,c,c.text+'new words',3)
    assert.equal(bookStats(p,[saved(p,c)],today).days[0]?.added,2)
  }
})

test('saving a restore to an empty version records the cut without rewriting yesterday',()=>{
  const c=chapter('a',''), p=book(c), empty=structuredClone(p.chapters)
  recordManuscriptEdit(blankEntry('2026-03-31'),p,c,'written '.repeat(500),1)
  const history=[draft('a','2026-01-01','',0),saved(p,c)]
  restoreChapters(blankEntry(today),p,empty)
  const after=bookStats(p,[...history,...p.chapters.map(c=>saved(p,c))],today)
  assert.equal(after.size,0)
  assert.equal(after.days[1]?.added,500)
  assert.deepEqual(after.days.at(-1),{date:today,total:0,added:0,removed:500,baseline:0})
  assert.equal(after.change30,0)
})

test('missing historical rows do not invent cuts for absent chapters',()=>{
  const history=[draft('a','2026-01-01','',0),draft('a','2026-03-31','written '.repeat(500),500)]
  const removed=bookStats(book(chapter('b','')),history,today)
  assert.equal(removed.change30,500)
  assert.equal(removed.deleted,true)
})

for (const typed of [false,true]) for (const half of [0,1]) {
  test('restoring a '+(typed?'new':'previously saved')+' chapter after editing split half '+(half+1),()=>{
    const text='word '.repeat(typed?200:198)
    const a=chapter('a',typed?'':text), b=chapter('b',''), p=book(a), day=blankEntry(today)
    const history=[draft('a','2026-01-01',a.text,0)]
    if (typed) recordManuscriptEdit(day,p,a,text,1)
    const original=structuredClone(p.chapters)
    splitChapter(a,b,text.length/2,p,day)
    p.chapters.push(b)
    const reloaded=structuredClone(p), part=reloaded.chapters[half]
    assert.ok(part)
    recordManuscriptEdit(day,reloaded,part,part.text+'fresh',2)
    restoreChapters(day,reloaded,original,3)
    const data=bookStats(reloaded,[...history,...reloaded.chapters.map(c=>saved(reloaded,c))],today)
    const expected=typed?200:0
    assert.deepEqual([dailyCount(day),reloaded.written,reloaded.chapters[0]?.written,data.change30],
      [expected,expected,expected,expected])
    assert.deepEqual(data.days.at(-1),{date:today,total:typed?200:198,added:expected,removed:0,baseline:0})
    assert.equal(reloaded.removedChapters,undefined)
  })
}

test('a restore changing only the join boundary keeps drafting and cuts separate',()=>{
  const a=chapter('a','one two three'), b=chapter('b',''), p=book(a,b), day=blankEntry(today)
  const history=[draft('a','2026-01-01',a.text,3)]
  recordManuscriptEdit(day,p,a,'',1,'deleteByCut')
  recordManuscriptEdit(day,p,b,'four five six seven eight',2)
  const before=bookStats(p,[...history,saved(p,a),saved(p,b)],today)
  restoreChapters(day,p,[{...chapter('a',b.text),origins:b.origins,joinedIds:['b']}],3)
  const after=bookStats(p,[...history,...p.chapters.map(c=>saved(p,c))],today)
  assert.deepEqual(before.days.at(-1),{date:today,total:5,added:5,removed:3,baseline:0})
  assert.deepEqual(after.days,before.days)
})

test('a restore that undoes edits in both split halves reconciles the restored size',()=>{
  for (const typed of [false,true]) {
    const text='north '.repeat(100)+'south '.repeat(100)
    const a=chapter('a',typed?'':text), b=chapter('b',''), p=book(a), day=blankEntry(today)
    if (typed) recordManuscriptEdit(day,p,a,text,1)
    const original=structuredClone(p.chapters)
    splitChapter(a,b,text.length/2,p,day)
    p.chapters.push(b)
    recordManuscriptEdit(day,p,a,'',2,'deleteByCut')
    recordManuscriptEdit(day,p,b,b.text+'east '.repeat(100),3,typed?'insertFromPaste':'insertText')
    restoreChapters(day,p,original,4)
    const data=bookStats(p,p.chapters.map(c=>saved(p,c)),today)
    assert.deepEqual([data.days[0]?.added,data.days[0]?.removed,dailyCount(day)],typed?[200,0,200]:[0,0,0])
  }
})

test('a saved title restore preserves the prose dates and a deletion records its cut even without a reading copy',()=>{
  const a=chapter('a','One two'), b=chapter('b','three four'), p=book(a,b)
  const rows=[draft('a','2026-01-01',a.text,2),draft('b','2026-01-01',b.text,2),
    {...draft('a',today,a.text,0),kind:'structure' as const,projectSize:4},
    {...draft('b',today,b.text,0),kind:'structure' as const,projectSize:4}]
  const title=bookStats(p,rows,today)
  assert.deepEqual(title.chapters.map(c=>[c.days,c.last]),[[1,'2026-01-01'],[1,'2026-01-01']])
  const removed=bookStats(p,[...rows,{...draft('c',today,'',0,-1000),kind:'removal',projectSize:4}],today)
  assert.equal(removed.days.at(-1)?.removed,1000)
  assert.equal(removed.change30,-1000)
})

test('a later restore of a split cannot revive a superseded same-day right half',()=>{
  const date='2026-03-31', text='one two three four'
  const a=chapter('a',text), p=book(a), original=structuredClone(p.chapters)
  const b=chapter('b',''), day=blankEntry(date)
  splitChapter(a,b,8,p,day)
  p.chapters.push(b)
  const version=structuredClone(p.chapters)
  const right={...saved(p,b),split:{from:a.id,date,at:1,before:4,words:2}}
  restoreChapters(day,p,original)
  const whole=p.chapters[0]
  assert.ok(whole)
  recordManuscriptEdit(day,p,whole,text+' five',2)
  const history=[draft('a','2026-02-01',text),saved(p,whole)]
  restoreChapters(blankEntry(today),p,version)
  const restored=p.chapters.map(c=>saved(p,c))
  for (const drafts of [history,[...history,right]]) {
    const data=bookStats(p,[...drafts,...restored],today)
    assert.deepEqual(data.days.map(d=>[d.total,d.added,d.removed]),[[4,0,0],[5,1,0],[4,0,1]])
    assert.equal(data.change30,0)
    assert.equal(data.chapters[1]?.days,1)
  }
})

test('nested splits and reordering keep the original size and apportion only actual writing',()=>{
  const a=chapter('a','one two three four five six'), b=chapter('b',''), c=chapter('c','')
  const p=book(a), day=blankEntry(today)
  splitChapter(a,b,8,p,day)
  p.chapters.push(b)
  splitChapter(b,c,11,p,day)
  p.chapters=[c,a,b]
  recordManuscriptEdit(day,p,c,c.text+' more',2)
  const history=[draft('a','2026-02-01','one two three four five six'),...p.chapters.map(row=>saved(p,row))]
  const result=bookStats(p,history,today)
  assert.equal(result.change30,1)
  assert.deepEqual(result.chapters.map(row=>row.change),[1,0,0])
  assert.deepEqual(result.days.at(-1),{date:today,total:7,added:1,removed:0,baseline:0})
})

test('splitting a first-day import or a word adds no hand-entered words',()=>{
  for (const [text,at] of [['word '.repeat(500),1250],['sunrise',3]] as const) {
    const a=chapter('a',text), b=chapter('b',''), p=book(a), day=blankEntry(today)
    if (at===1250) importProject(day,p)
    splitChapter(a,b,at,p,day)
    p.chapters.push(b)
    const result=bookStats(p,[saved(p,a),saved(p,b)],today)
    assert.equal(result.days[0]?.total,at===1250?500:2)
    assert.equal(result.days[0]?.added,0)
    assert.equal(result.days[0]?.removed,0)
  }
})

test('latest size wins across chapter saves, including retries and same-day corrections',()=>{
  const a=chapter('a','one two'), b=chapter('b','three'), p=book(a,b)
  const first={...draft('a',today,'one',1),projectSize:1,updatedAt:1}
  const last={...draft('a',today,a.text,2),projectSize:3,updatedAt:3}
  const other={...draft('b',today,b.text,1),projectSize:2,updatedAt:2}
  const data=bookStats(p,[last,first,other],today)
  assert.deepEqual(data.days[0],{date:today,total:3,added:3,removed:0,baseline:0})
})

test('Book uses visible words for sizing and first-draft survival, including literal comments',()=>{
  const a=chapter('a',"**Simon**'s [house][see here]. <!-- two words -->"),
    b=chapter('b','[see here]: /secret\n[^1]: Excluded definition.')
  const p=book(a,b)
  const data=bookStats(p,[draft('a',today,"Simon's house. <!-- two words -->",4)],today)
  assert.equal(data.size,4)
  assert.equal(data.size,projectSize(p))
  assert.deepEqual(data.chapters.map(row=>row.lengths),[[4],[]])
  assert.equal(data.chapters[0]?.survives,1)
})

test('a saved restore becomes the latest dated draft without crediting its additional words',()=>{
  const a=chapter('a','the blue house'), p=book(a)
  restoreChapters(blankEntry(today),p,[{...a,text:'the tall old house'}])
  const history=[draft('a','2026-03-30',a.text,3),...p.chapters.map(c=>saved(p,c))]
  const data=bookStats(p,history,today)
  assert.equal(data.days.at(-1)?.added,0)
  assert.equal(data.chapters[0]?.last,today)
  assert.equal(data.chapters[0]?.different,false)
  assert.equal(data.chapters[0]?.survives,2/3)
})

test('a draft with missing recent history compares against the most recent recorded text',()=>{
  const p=book(chapter('a','the old house'))
  const history=[draft('a','2026-03-30','the blue house')]
  const data=bookStats(p,history,today)
  assert.equal(data.chapters[0]?.survives,2/3)
  assert.equal(data.chapters[0]?.different,true)
  assert.equal(data.chapters[0]?.last,'2026-03-30')
  assert.match(render(p,history),/differs from the last dated draft/)
  assert.doesNotMatch(render(p,history),/book-growth/)
})

test('paragraph matches preserve moves and multiplicity, then compare changed words in order',()=>{
  assert.deepEqual(wordChanges('one two\nrepeat\nrepeat\nfour','repeat\nfour\none two'),{added:0,removed:1})
  assert.deepEqual(wordChanges('It’s raining.\nA long day.','A long day!\nIt\'s raining?'),{added:0,removed:0})
  assert.deepEqual(wordChanges('the red door','the white gate'),{added:2,removed:2})
  assert.deepEqual(wordChanges('A B','B A'),{added:1,removed:1})
  assert.deepEqual(wordChanges('','Příliš žluťoučký kůň'),{added:3,removed:0})
  assert.deepEqual(wordChanges('a b b a','a b b a'),{added:0,removed:0})
  assert.deepEqual(wordChanges('one two','one\ntwo'),{added:0,removed:0})
})

test('reflowing a repeated line keeps every ordered word of the first draft',()=>{
  const before='No. Go away.\nNo.', after='No.\nGo away. No.'
  assert.deepEqual(wordChanges(before,after),{added:0,removed:0})
  const longer=after+' Please.'
  assert.deepEqual(wordChanges(before,longer),{added:1,removed:0})
  assert.deepEqual(wordChanges(longer,before),{added:0,removed:1})
  const data=bookStats(book(chapter('a',longer)),[draft('a','2026-03-01',before),draft('a',today,longer,1)],today)
  assert.equal(data.chapters[0]?.survives,1)
  const day=data.days.at(-1)
  assert.ok(day)
  assert.equal(activity(day),'Drafting')
  assert.equal(day.added,1)
  assert.equal(day.removed,0)
})

test('word diff agrees with a reference LCS across bit boundaries and repeated tokens',()=>{
  let seed=42
  function tokens(n: number) {
    return Array.from({length:n},()=>String((seed=(Math.imul(1664525,seed)+1013904223)>>>0)%7))
  }
  for (const n of [1,3,31,32,33,63,64,65,99,250]) for (const m of [1,32,61,99,201]) {
    const a=tokens(n), b=tokens(m)
    let row=Array<number>(m+1).fill(0)
    for (const word of a) {
      const next=[0]
      for (const [i,other] of b.entries())
        next.push(word===other?1+(row[i] ?? 0):Math.max(row[i+1] ?? 0,next[i] ?? 0))
      row=next
    }
    const kept=row[m] ?? 0
    assert.deepEqual(wordChanges(a.join(' '),b.join(' ')),{added:m-kept,removed:n-kept})
  }
})

test('scene sizes and median use exactly the editor markers and ignore empty spans',()=>{
  for (const marker of ['* * *','***','---','_ _ _','#','##','###','# # #','### ','# # ','• • •','✦ ✦ ✦','~ ~ ~','⁂ and','# a','# ','#\t','# \t ',' # ','⁂','❧',' • ','··','🌙','🐑','☾','✦','~','# heading','*bold*','a---b','']) {
    assert.equal(isSceneBreak(marker),renderLine(marker).kind==='ln break')
  }
  assert.deepEqual(scenes('First\n# \nSecond\n#\t\nThird'),[{start:0,title:'First Second Third',words:3}])
  const text='***\nI saw him.\r\n🌙\n#\nWait.\n---\nFour words in here\n🐑'
  assert.deepEqual(scenes(text),[
    {start:4,title:'I saw him.',words:3},
    {start:20,title:'Wait.',words:1},
    {start:30,title:'Four words in here',words:4}
  ])
  const p=book(chapter('a',text),{...chapter('b','A pair'),title:'<a & b>'})
  const data=bookStats(p,[],today)
  assert.equal(data.median,2.5)
  assert.deepEqual(data.chapters.map(c=>c.median),[3,2])
  assert.equal(data.sceneCount,4)
  assert.deepEqual(data.chapters.map(c=>c.lengths),[[3,1,4],[2]])
  assert.equal(bookStats(book(chapter('a',text)),[],today).median,3)
  const html=render(p,[])
  assert.match(html,/role="img" aria-label="3 scenes · 3 words, 1 word, 4 words"/)
  assert.match(html,/&lt;a &amp; b&gt;/)
  assert.doesNotMatch(html,/<a & b>/)
})

test('scene medians display whole words in both the summary and chapter rows',()=>{
  const p=book(chapter('a','word '.repeat(148)+'\n***\n'+'word '.repeat(149)))
  const html=render(p,[])
  assert.match(html,/median 149 words/)
  assert.match(html,/<span>2 · 149<\/span>/)
  assert.doesNotMatch(html,/148\.5/)
})

test('scene map counts chapter rows separately from scenes and identifies empty chapters',()=>{
  const p=book(chapter('a','One'),chapter('b',''),chapter('c','Two'),chapter('d','***'),chapter('e','Three'),chapter('f','Four'))
  const html=render(p,[])
  assert.match(html,/6 chapters \(2 with no text\) · 4 scenes/)
  assert.equal(html.match(/<li>/g)?.length,6)
  assert.equal(html.match(/<rect /g)?.length,4)
  assert.equal(html.match(/<span>No text<\/span>/g)?.length,2)
})

test('forecasts follow signed net pace, calendar dates, and both kinds of target',()=>{
  const goal={mode:'atLeast',words:120000} as const
  const limit={mode:'atMost',words:110000,deadline:'2026-04-11'} as const
  assert.deepEqual(forecast(goal,113240,3000,today),{remaining:6760,perDay:null,finish:'2026-06-08'})
  assert.deepEqual(forecast(limit,113240,-3000,today),{remaining:3240,perDay:324,finish:'2026-05-04'})
  assert.deepEqual(forecast(limit,109999,300,today),{remaining:0,perDay:null,finish:null})
  assert.deepEqual(forecast({...goal,deadline:today},119900,null,today),{remaining:100,perDay:100,finish:null})
  assert.deepEqual(forecast({...goal,deadline:'2026-04-04'},119900,0,today),{remaining:100,perDay:34,finish:null})
  for (const change of [null,0,-50]) assert.equal(forecast(goal,110000,change,today).finish,null)
  assert.equal(forecast(limit,113240,100,today).finish,null)
  assert.equal(forecast({...limit,deadline:'2026-03-31'},113240,0,today).perDay,null)
  assert.equal(daysBetween('2024-02-28','2024-03-01'),2)
  assert.equal(daysBetween('2026-03-28','2026-03-30'),2)
  const data={...bookStats(book(),[],today),size:113240,change30:-3000}
  assert.match(targetLine(limit,data,today),/3,240 over .* 4 May .* Cut 324 words a day to finish by 11 April/)
  assert.match(targetLine({...goal,deadline:'2026-03-31'},data,today),/Deadline was 31 March/)
  assert.match(targetLine({...goal,words:1},data,today),/Target reached/)
})

test('loader reuses content, handles unreachable history and retries without retaining draft text',async t=>{
  let calls=0
  const previous=globalThis.fetch
  t.after(()=>{globalThis.fetch=previous})
  globalThis.fetch=async url=>{
    assert.equal(url,'/api/day-drafts')
    if (++calls===1) return Response.json({dayDrafts:[{date:42}]})
    return Response.json({dayDrafts:[draft('a',today,'the early dawn')]})
  }
  const p=book(chapter('a','the early dawn'))
  const loader=statsLoader(new Map(),new Map([[p.id,p]]),today)
  const failed=await loader.book(p)
  assert.ok(failed.historyUnavailable)
  assert.match(bookReport(failed,p,today,helpers),/Couldn’t read/)
  assert.equal(failed.size,3)
  const data=await loader.book(p)
  assert.equal(data.days.length,1)
  assert.doesNotMatch(JSON.stringify(data),/the early dawn/)
  p.target={words:1000,mode:'atLeast'}
  assert.strictEqual(await loader.book(p),data)
  p.chapters=[chapter('a','the later dawn')]
  assert.notEqual(await loader.book(p),data)
  p.chapters=[chapter('a','ab'),chapter('b','c')]
  const before=await loader.book(p)
  p.chapters=[chapter('a','a'),chapter('b','bc')]
  assert.notEqual(await loader.book(p),before)
  assert.equal(calls,5)
  const timing=await runStats({days:[],today})
  assert.equal(timing.hours.length,24)
  assert.equal(calls,5)
})

test('a new baseline and a cut on the same day do not plot an intermediate size',()=>{
  const p=book(chapter('a','one'),chapter('b','two three four'))
  const html=render(p,[draft('a','2026-03-01','one two three'),draft('a',today,'one',0,-2),draft('b',today,'two three four',0,3)])
  assert.match(html,/Range 3 to 4 words/)
  assert.match(html,/Dotted lines/)
  assert.match(html,/−2 in the last 30 days/)
})

test('changing the selection cancels an outstanding read and permits a fresh report',async t=>{
  const previous=globalThis.fetch
  t.after(()=>{globalThis.fetch=previous})
  const reading=Promise.withResolvers<AbortSignal>()
  globalThis.fetch=async (url,options)=>{
    assert.equal(url,'/api/day-drafts')
    const signal=options?.signal
    assert.ok(signal)
    reading.resolve(signal)
    return new Promise<Response>((_,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
    })
  }
  const loader=statsLoader(new Map(),new Map(),today)
  const p=book(chapter('a','First draft'))
  const first=loader.book(p)
  const signal=await reading.promise
  globalThis.fetch=async ()=>Response.json({dayDrafts:[]})
  const second=loader.book({...p,id:'another'})
  await assert.rejects(first,/aborted/i)
  assert.equal(signal.aborted,true)
  assert.equal((await second).size,2)
  assert.equal((await loader.book(p)).size,2)
})

test('modern chapter change subtracts cuts after an old draft, excluding a scene transfer',()=>{
  const a=chapter('a','old '.repeat(400)), p=book(a), old=blankEntry('2026-02-01')
  importProject(old,p)
  const before=saved(p,a), day=blankEntry(today)
  recordManuscriptEdit(day,p,a,'old '.repeat(200),1,'deleteByCut')
  recordManuscriptEdit(day,p,a,a.text+'new '.repeat(100),2)
  const single=bookStats(p,[before,saved(p,a)],today)
  assert.deepEqual([single.change30,single.chapters[0]?.change],[-100,-100])
  const b=chapter('b','')
  splitChapter(a,b,400,p,day)
  p.chapters.push(b)
  const split=bookStats(p,[before,{...saved(p,a),splitIds:[b.id]},{...saved(p,b),kind:'structure',split:b.split}],today)
  assert.equal(split.chapters.reduce((n,c)=>n+(c.change??0),0),-100)
})

test('a transfer cannot take a deletion from a different chapter, in either save order',()=>{
  const a=chapter('north','Apples pears ripe.'), b=chapter('east','Trees.'), c=chapter('south','Cold hard winter.')
  const p=book(a,b,c), old=blankEntry('2026-02-01'), day=blankEntry(today)
  importProject(old,p)
  const prior=p.chapters.map(ch=>saved(p,ch))
  recordManuscriptEdit(day,p,a,'ripe.',1,'deleteByCut')
  recordManuscriptEdit(day,p,b,'Apples pears Trees.',2,'insertFromPaste','Apples pears ',0,
    {start:0,end:0,internal:true,origins:[[0,13,'imported']]})
  recordManuscriptEdit(day,p,c,'hard winter.',3,'deleteContentBackward')
  for (const order of [[a,b,c],[c,a,b]]) {
    const stats=bookStats(p,[...prior,...order.map(ch=>saved(p,ch))],today)
    assert.equal(stats.change30,-1)
    assert.deepEqual(stats.chapters.map(ch=>ch.change),[0,0,-1])
  }
  // Typing the same word in East is a fresh gain, not another transfer.
  recordManuscriptEdit(day,p,b,b.text+' Cold',4)
  const stats=bookStats(p,[...prior,...p.chapters.map(ch=>saved(p,ch))],today)
  assert.deepEqual(stats.chapters.map(ch=>ch.change),[0,1,-1])
})

test('a split cannot take the cuts from another chapter on the same day',()=>{
  const a=chapter('a','old '.repeat(100)), b=chapter('b',''), c=chapter('c','old '.repeat(100))
  const p=book(a,c), old=blankEntry('2026-02-01'), day=blankEntry(today)
  importProject(old,p)
  const prior=[saved(p,a),saved(p,c)]
  splitChapter(a,b,200,p,day)
  p.chapters.splice(1,0,b)
  recordManuscriptEdit(day,p,c,'old '.repeat(75),1,'deleteByCut')
  // Modern dated copies store the split on the live chapter only.
  const stats=bookStats(p,[...prior,saved(p,a),saved(p,b),saved(p,c)],today)
  assert.deepEqual(stats.chapters.map(c=>c.change),[0,0,-25])
})
