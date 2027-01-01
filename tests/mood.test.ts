import test from 'node:test'
import assert from 'node:assert/strict'
import {compactAnalysis, inspectProse} from '../src/insights.ts'
import {first, second, third, fourth, type Labeled} from './mood-sentences.ts'

const read=(text: string)=>{
  const {tone:{positive,negative},feelings}=inspectProse([text])
  return {tone:positive?negative?'±':'+':negative?'-':'0',
    feelings:Object.keys(feelings).filter(name=>feelings[name]).sort()}
}
const right=(rows: Labeled[])=>rows.filter(({text,...label})=>{
  const {tone,feelings}=read(text)
  return tone===label.tone && feelings.join()===label.feelings.join()
}).length
const each=(tone: string, text: string)=>{
  for (const line of text.trim().split('\n')) assert.equal(read(line.trim()).tone,tone,line.trim())
}

// Counting words alone gets 71 of the 189 and 32 of the 107 right. Before any
// change for its sake, the reading got 63 of the second set.
test('the reading gets most of the labeled sentences right',t=>{
  const known=right(first), hard=right(second)
  t.diagnostic(`${known} of ${first.length} right, and ${hard} of ${second.length} that look for what it misses`)
  assert.ok(first.length>=150 && known>=184,String(known))
  assert.ok(second.length>=80 && hard>=78,String(hard))
  const more=[right(third),right(fourth)]
  t.diagnostic(`${more[0]} of ${third.length} and ${more[1]} of ${fourth.length} from a second reader`)
  assert.ok(more[0]!>=134 && more[1]!>=41,String(more))
})

test('a denial doesn’t cross to what stands beside it',()=>{
  each('+',`
    He said nothing and smiled.
    She said no and laughed.
    She looked at no one and smiled.
    He had no idea she was in love.
    I never met his lovely wife.
    When she smiled nobody noticed.
    She didn’t hide her love.
    I didn’t call my friend.`)
  each('-',`
    Not much later he died.
    He didn’t find the courage.
    He was not, as it happens, a good driver.
    I wouldn’t call it love.
    She trusted nobody.
    I dont trust him.`)
  each('0',`
    He was afraid of nothing.
    If I hadn’t loved him, I would have left.
    Don’t you dare cry!`)
})

test('words that look like a denial can say more, not less',()=>{
  each('+',`
    Nobody is as kind as you.
    No one laughed louder than my father.
    You won’t find a better man.
    It could hardly have been better.
    I don’t think I’ve ever been happier.
    How could I not be happy?
    And why shouldn’t I be happy?
    It never fails to make me smile.
    She never doubted his love.`)
  each('-',`
    Not even the dog was as scared as I was.
    Why wouldn’t I be angry?
    Why don’t you love me?
    She doubted his love.
    Nobody was as happy there.`)
})

test('one endless sentence takes no longer than its length',()=>{
  const start=performance.now()
  const {tone}=compactAnalysis(['not happy, not sad, '.repeat(70000)+'end'])
  assert.equal(tone.negative,70000)
  // Comparing every denied word with every other took several times as long.
  assert.ok(performance.now()-start<4000)
})

test('a denied good word turns only when that says something bad, and a denied bad word is dropped',()=>{
  assert.deepEqual(read('I was not happy.'),{tone:'-',feelings:[]})
  assert.deepEqual(read('He did not smile.'),{tone:'0',feelings:[]})
  assert.deepEqual(read('I am not sad.'),{tone:'0',feelings:[]})
  assert.deepEqual(read('She was neither happy nor sad.'),{tone:'0',feelings:[]})
  assert.deepEqual(read('I have never been happier.'),{tone:'+',feelings:['joy']})
})

test('a denial ends with its clause, or with a word of its own to deny',()=>{
  each('+',`
    It did not rain, and we were happy.
    She was not tired but happy.
    He never answered her kind letter.
    She didn’t know that he loved her.
    He did not look at the happy couple.
    Without him I was happy.
    She wasn’t angry, darling.`)
  each('-',`
    We were never warm, clean or safe.
    I don’t think she was ever really happy.
    No child in that school was happy.
    I’ve never trusted a doctor.`)
})

test('a second denial turns the first around',()=>{
  each('+',`
    She never stopped loving him.
    We never lost hope.
    The plan was not without success.
    It’s not that I don’t love you.`)
  each('0',`
    She stopped crying.
    He pretended not to smile.`)
})

test('words with another meaning are left out',()=>{
  each('0',`
    She was pretty sure of it.
    What kind of place is this?
    You’d better go.
    “Come here!” she cried.
    In spite of the rain we walked.
    The road was dead straight.
    The patient was asleep.
    I’m afraid we’re closed.
    He left for good.`)
  each('-',`
    She cried all night.
    I’m afraid of the cellar.
    He was mad about the money.`)
  each('+','He was mad about her.')
})

test('names are not feelings, even where they open a sentence',()=>{
  const chapters=['Joy poured the tea. Then Joy sat down with Grace. Grace smiled.','I saw Grace and Joy there. Joy left.','With joy she opened it.']
  const book=compactAnalysis(chapters)
  assert.deepEqual(book.sections.map(s=>[s.positive,s.negative]),[[1,0],[0,0],[1,0]])
  assert.equal(book.feelings.joy,2)
})

test('chapters, totals, feelings and examples agree, and other counts keep every word',()=>{
  const chapters=['She was never happy there. He was not kind.','They were happy. Happy and loved!','I was sad, and not at all glad.']
  const a=compactAnalysis(chapters)
  assert.deepEqual(a.sections.map(s=>[s.positive,s.negative]),[[0,2],[3,0],[0,2]])
  assert.deepEqual(a.tone,{positive:3,negative:4})
  assert.deepEqual(a.feelings,{joy:2,sadness:1,anger:0,fear:0,surprise:0,love:1})
  assert.deepEqual([a.examples.get('joy'),a.examples.get('love'),a.examples.get('anger')],[['happy'],['loved'],[]])
  assert.deepEqual(a.top.find(([word])=>word==='happy'),['happy',3])
  for (const [i,section] of a.sections.entries()) {
    const {tone}=compactAnalysis(chapters,true,undefined,i)
    assert.deepEqual(tone,{positive:section.positive,negative:section.negative})
  }
  // The same words in a journal
  assert.deepEqual(compactAnalysis(chapters,false).tone,a.tone)
})
