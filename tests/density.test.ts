import test from 'node:test'
import assert from 'node:assert/strict'
import {analyzeParts, compactAnalysis, esc, note, report} from '../src/insights.ts'
import {cachedSamples, densityRun, densityStats} from '../src/density.ts'
import {comparison, densityChart} from '../src/density-view.ts'
import type {Project, ProseAnalysis} from '../src/types.ts'

// Each passage is 300 words. The opening has twice as many words per
// sentence and twice as many of each of the four flags per 1,000 words.
const opening='I saw it was locked and felt very cold. It was closed when I ran quickly and laughed very loudly. '.repeat(15)
const later='I saw it. It was locked. I ran very quickly. The dog ran to the gate and sat down there. '.repeat(15)
function analyze(...parts: string[]) {
  const {craft}=compactAnalysis(parts)
  assert.ok(craft)
  return craft.density
}
function book(parts: string[]): Project {
  return {id:'novel',kind:'book',title:'Novel',archived:false,updatedAt:0,revision:1,
    chapters:parts.map((text,i)=>({id:String(i),text,title:i?'':'<First> & last'}))}
}
const chart=(...parts: string[])=>densityChart(analyze(...parts),book(parts),'Chapter',{esc,note})

test('a dense opening compares all six unrounded measures to the median chapter',()=>{
  const parts=[opening,opening,opening,later,later,later,later]
  const {samples,scores,medians}=analyze(...parts)
  assert.deepEqual(medians,{sentence:5,syllables:1.1,adverbs:50,filters:50,hedges:50,passive:50})
  const first=samples[0]
  assert.ok(first)
  assert.deepEqual(first,{sentence:10,syllables:1.2,adverbs:100,filters:100,hedges:100,passive:100})
  const score=(2+1.2/1.1+2+2+2+2)/6
  assert.deepEqual(scores,[score,score,score,1,1,1,1])
  const html=chart(...parts)
  assert.match(html,/Chapters 1–3 run 85% denser than this book’s median\./)
  assert.match(html,/aria-label="Chapter 1 · &lt;First&gt; &amp; last · 1\.85"/)
  assert.equal(html.match(/data-density=/g)?.length,7)
  const details=comparison(first,medians,'Chapter','book')
  assert.match(details,/Book median/)
  assert.match(details,/Syllables per word<\/th><td>1\.20<\/td><td>1\.10/)
  assert.match(details,/1,000 words of narration/)
  assert.equal(details.match(/scope="row"/g)?.length,6)
})

test('dialogue contributes neither words, sentence breaks nor flags, even across paragraphs',()=>{
  const talk='“'+opening+'\n“I had nearly finished.”\n"She was locked away." «I saw her!» „Very quickly!“'
  const {samples,scores}=analyze(later,talk+'\n'+later,later+" 'She saw it.'",talk)
  assert.deepEqual(samples,[samples[0],samples[0],samples[0],null])
  assert.deepEqual(scores,[1,1,1,null])
  assert.deepEqual(analyze('I “Very!” saw the gate. '.repeat(75)).samples,
    analyze('I saw the gate. '.repeat(75)).samples)
  assert.match(chart(later,talk),/Dialogue in quotes is excluded/)
})

test('short chapters are named as skipped, keep their positions and never enter the median',()=>{
  const short='rain '.repeat(299)
  const parts=[opening,short,later]
  const {scores,samples,medians}=analyze(...parts)
  assert.equal(scores[1],null)
  assert.equal(medians.sentence,7.5)
  assert.equal(medians.syllables,1.15)
  assert.equal(medians.passive,75)
  assert.deepEqual(analyze('“'+short+'” Rain.').scores,[1])
  assert.deepEqual(analyze(short).samples,[null])
  assert.ok(samples[0] && samples[2])
  const html=chart(...parts)
  assert.match(html,/under 300 words .*skipped/)
  assert.doesNotMatch(html,/data-density="1"/)
  assert.match(html,/data-density="2"/)
  assert.doesNotMatch(chart(short,short),/data-density=/)
  assert.match(chart(short,short),/under 300 words/)
  const project=book(parts), request={project,parts,source:project.id,unit:'Chapter',chapter:'0'}
  assert.doesNotMatch(report(compactAnalysis([opening]),request),/Prose density/)
})

test('a zero median remains visible in the table and contributes no ratio',()=>{
  const plain='Rain fell. '.repeat(150)
  const {scores,samples,medians}=analyze(plain,plain,opening)
  assert.deepEqual(scores,[1,1,(5+1.2)/2])
  const first=samples[0]
  assert.ok(first)
  assert.match(comparison(first,medians,'Chapter','book'),/zero median/)
})

test('the summary uses a single consecutive run and never rounds a chapter into a run',()=>{
  for (const scores of [[1.2,1.2],[1.2,1.0999,1.3],[.9,.9001,.8],[1.2,1.2,null,1.2,1.2],[1.2,1.2,.8,.8]])
    assert.equal(densityRun(scores),undefined)
  const run=densityRun([1.1,1.1,1.1,.9,.8,.7,.8])
  assert.equal(run?.start,3)
  assert.equal(run?.length,4)
  assert.ok(run && Math.abs(run.mean-.8)<1e-12)
  assert.equal(densityRun([1.1,1.1,1.1,.9,.9,.9])?.start,0)
  const base={sentence:10,syllables:1,adverbs:1,filters:1,hedges:1,passive:1}
  for (const sentence of [16,4]) {
    const edge={...base,sentence}
    assert.equal(densityStats([edge,edge,edge,base,base,base,base]).run?.length,3)
  }
  assert.match(chart(later,later,later,opening,opening,opening,opening),/Chapters 1–3 run 43% lighter/)
  assert.doesNotMatch(chart(opening,opening,later,later,later),/ins-insight|denser|lighter/)
})

test('worker inputs reuse measures by exact chapter content and recompute the book medians',async()=>{
  const load=(parts: string[])=>new Promise<ProseAnalysis>((resolve,reject)=>analyzeParts(parts,resolve,reject))
  const first=await load([opening,later,later])
  const edited=opening.replace('quickly','quietly')
  const parts=[later,edited,opening]
  assert.deepEqual(cachedSamples(parts),[first.craft?.density.samples[1],undefined,first.craft?.density.samples[0]])
  const second=await load(parts)
  assert.deepEqual(second.craft?.density,analyze(...parts))
  assert.equal(first.craft?.density.medians.sentence,5)
  assert.equal(second.craft?.density.medians.sentence,10)
})
