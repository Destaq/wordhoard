import assert from 'node:assert/strict'
import test from 'node:test'
import {craftReport} from '../src/craftstats-view.ts'
import {habitStats} from '../src/habitstats.ts'
import {compactAnalysis, decimal, esc, fold, note} from '../src/insights.ts'
import type {Project, TimelinePoint} from '../src/types.ts'

test('warm-up includes the minute writing resumes after a short pause',()=>{
  const date='2026-02-22', start=Date.parse(date+'T06:00:00')
  const timeline: TimelinePoint[]=[]
  for (const minute of [0,2,3,4,5]) {
    for (const seconds of [0,25]) timeline.push([start+minute*60000+seconds*1000,timeline.length+1])
    const {warmup,trend}=habitStats([{date,timeline}],date)
    assert.equal(warmup,minute<4?null:2)
    assert.equal(trend.get('2026-02')?.warmup,warmup)
  }
})

test('the first sample can be a baseline only, with a measured run resuming after a gap',()=>{
  const date='2026-02-22', start=Date.parse(date+'T06:00:00')
  const timeline: TimelinePoint[]=[0,1,3,4,5].map((minute,i)=>[start+minute*60000,i])
  assert.equal(habitStats([{date,timeline}],date).warmup,3)
})

function craft(text: string) {
  const parts=['[coast]: https://example.org/coast',text]
  const project: Project={kind:'book',title:'Trip',id:'book',archived:false,revision:1,updatedAt:1,
    chapters:parts.map((text,i)=>({id:String(i),title:'',text}))}
  const {craft}=compactAnalysis(parts,true,undefined,1)
  assert.ok(craft)
  return craftReport(craft,project,'1','Chapter',{decimal,esc,fold,note})
}

test('Openings and endings resolves references from this chapter and the rest of the book',()=>{
  const html=craft('I saw [the sea][ocean].\n\nWe reached [the **shore**][coast].\n\n[ocean]: https://example.org')
  assert.match(html,/<small>First<\/small>I saw the sea\./)
  assert.match(html,/<small>Last<\/small>We reached the shore\./)
  assert.doesNotMatch(html,/\[ocean\]|\[coast\]|example\.org/)
})

test('Openings and endings keeps the link context of indented and multiline prose',()=>{
  const html=craft('[x]: https://unused.example\n    [Map](https://private.example)\n\nWe reached [the\nshore][coast].')
  assert.match(html,/<small>First<\/small>Map<\/p>/)
  assert.match(html,/<small>Last<\/small>shore\.<\/p>/)
  assert.doesNotMatch(html,/private\.example|\[coast\]/)
})

test('Openings and endings preserves literal brackets in a code fence',()=>{
  const html=craft('~~~\n**[Map][coast]**\n~~~')
  assert.match(html,/<small>Only line<\/small>\*\*\[Map\]\[coast\]\*\*<\/p>/)
})

test('Craft uses the first heading to name an untitled chapter in every panel',()=>{
  const html=craft('## The *shore* &amp; sea\n\nI arrived.')
  assert.match(html,/<li><b>The shore &amp; sea<\/b>/)
  assert.match(html,/<dt>The shore &amp; sea<\/dt>/)
  assert.match(html,/aria-label="Chapter 2 · The shore &amp; sea · first person/)
})
