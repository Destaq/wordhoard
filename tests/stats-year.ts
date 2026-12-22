import {blankEntry, shift} from '../src/journal.ts'
import type {Snapshot} from '../src/bookstats.ts'
import type {Entry, Project, TimelinePoint} from '../src/types.ts'

export const today='2026-12-21'

export function year(goal: number) {
  const drafts: Snapshot[]=[], entries=new Map<string,Entry>()
  const chapters=Array.from({length:30},(_,i)=>{
    const lines=Array.from({length:i<10?384:383},(_,j)=>
      (j%100===99?'* * *\n':'')+(j%3===0?'“I asked Ilse for a day to find the key.”':
        'She left Mara a letter under the old kitchen door.'))
    return {id:'c'+i,title:'Chapter '+(i+1),text:lines.join('\n')}
  })
  const project: Project={id:'novel',title:'Novel',chapters,kind:'book',archived:false,revision:1,updatedAt:0}
  for (let d=0;d<365;d++) {
    const date=shift(today,d-364), start=Date.parse(date+'T06:30:00')
    const timeline=Array.from({length:61},(_,i):TimelinePoint=>[start+i*60000,Math.floor(i*12.5)])
    entries.set(date,{...blankEntry(date),goal,startedAt:start,timeline,
      text:'A bird woke me before the rain began this morning. '.repeat(75),peakWords:750})
    // An initial baseline for all chapters, then one edited chapter each day.
    for (const [i,c] of chapters.entries()) {
      if (d && i!==d%30) continue
      if (d) c.text=c.text.replace(/kitchen\d*/, 'kitchen'+d)
      // Replacing one word does not increase that chapter's length.
      drafts.push({date,projectId:project.id,chapterId:c.id,text:c.text,projectSize:115000,
        entered:d?1:0,growth:d?0:i<10?3840:3830})
    }
  }
  return {project,drafts,entries}
}

// Thirty 5,000-word chapters with emphasis, repeated footnote labels and
// reference links whose destinations live in another chapter.
export function formattedYear() {
  const {project,entries}=year(1000)
  for (const [i,c] of project.chapters.entries()) {
    const lines=Array.from({length:500},(_,j)=>j%10===0?
      'She left **Mara** a letter under the *old* kitchen door.':
      'I asked Ilse for a day to find the key.')
    c.text=lines.join('\n').replace('door.', '[door][exit '+((i+1)%30)+'].[^1]')+
      '\n\n[^1]: Note '+i+'\n\n[exit '+i+']: https://example.org/'+i
  }
  for (const day of entries.values()) day.text='# '+day.date+'\n\n'+day.text
  return {project,entries}
}
