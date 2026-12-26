// One run per uninterrupted source, in the editor's UTF-16 Markdown
// coordinates. All transformations build a fresh array so undo snapshots
// can share the old one. No transformation writes to the source text.
import type {Chapter,EditSelection,OriginKind,OriginRun,RunId,TextRanges,WordSet} from './types.ts'
import {isList,isRecord,uuid} from './types.ts'
import {searchText} from './search-text.ts'
import {sameEnds} from './same-ends.ts'
import {references,type Definitions} from './references.ts'

export const rangeKeys=['typed','writing','importRanges'] as const
type Document = Pick<TextRanges,'origins'|'sources'|'ids'> & {text:string}
type Tracked = Document & {origins:OriginRun[]}
const dated=(kind:string)=>kind==='typed' || kind==='dictated' || kind==='short paste'
const day=(s:unknown)=>typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !s.startsWith('0000') &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s

export function validOrigins(value:unknown,text:string):value is OriginRun[]{
  let at=0
  return isList(value) && value.every(run=>{
    if(!isList(run))return false
    const [start,end,kind,date]=run
    if(start!==at || typeof end!=='number' || !Number.isSafeInteger(end) || end<=at || end>text.length ||
        typeof kind!=='string')return false
    at=end
    return run.length===3 ? kind==='pasted' || kind==='imported' || kind==='legacy' :
      run.length===4 && (dated(kind) || kind==='legacy') && day(date)
  }) && at===text.length
}

const validOffset=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>=0 && n<=1_000_000_000
export function validIds(value:unknown,origins:unknown):value is NonNullable<TextRanges['ids']>{
  return isRecord(value) && isList(origins) && Object.entries(value).every(([index,pair])=>
    /^(0|[1-9]\d*)$/.test(index) && Number(index)<origins.length && isList(pair) && pair.length===2 &&
    typeof pair[0]==='string' && uuid.test(pair[0]) && validOffset(pair[1]))
}

export function validWordSet(value:unknown):value is WordSet{
  return isRecord(value) && Object.entries(value).every(([id,offsets])=>{
    let previous=-1
    return uuid.test(id) && isList(offsets) && offsets.every(n=>{
      if(!validOffset(n) || n<=previous)return false
      previous=n
      return true
    })
  })
}

export function validSources(value:unknown,origins:unknown):value is Record<string,string>{
  return isRecord(value) && isList(origins) && Object.entries(value).every(([index,id])=>
    /^(0|[1-9]\d*)$/.test(index) && Number(index)<origins.length && typeof id==='string' && uuid.test(id))
}

export function validTokens(value:unknown,text:string,origins:unknown):value is string{
  if(!Array.isArray(origins) || typeof value!=='string')return false
  const pair=/(0|[1-9]\d*),(-?[1-9]\d*)(,|$)/y
  let at=0
  while(pair.lastIndex<value.length){
    const match=pair.exec(value)
    if(!match)return false
    const length=Number(match[2])
    at+=Number(match[1])+Math.abs(length)
    if(at>text.length || pair.lastIndex===value.length && (length<0 || match[3]))return false
  }
  return true
}

export function validRanges(value:unknown,text:string):value is number[]{
  let previous=-1
  return isList(value) && value.length%2===0 && value.every(offset=>{
    if(typeof offset!=='number' || !Number.isSafeInteger(offset) || offset<=previous || offset>text.length)return false
    previous=offset
    return true
  })
}

export function uniform(text:string,kind:OriginKind,date?:string):OriginRun[]{
  return !text.length?[]:date?[[0,text.length,kind,date]]:[[0,text.length,kind]]
}
function tracked(doc:Document):Tracked{
  const runs=doc.origins
  if(Array.isArray(runs) && (runs.at(-1)?.[1]??0)===doc.text.length)
    return {text:doc.text,origins:runs,sources:doc.sources,ids:doc.ids}
  return {text:doc.text,origins:uniform(doc.text,'legacy')}
}

function address(doc:Tracked,i:number,at:number):RunId|undefined{
  const id=doc.ids?.[i],run=doc.origins[i]
  if(id && run)return [id[0],id[1]+at-run[0]]
}

class Builder {
  ids?:TextRanges['ids']
  origins:OriginRun[]=[]
  sources?:Record<string,string>
  length=0
  add(length:number,kind:OriginKind,date?:string,source?:string,id?:RunId){
    if(length<=0)return
    const start=this.length,last=this.origins.at(-1)
    this.length+=length
    const prior=this.ids?.[this.origins.length-1]
    const adjacent=last && prior && id ? prior[0]===id[0] && prior[1]+start-last[0]===id[1] : !prior && !id
    if(adjacent && last && last[2]===kind && last[3]===date && this.sources?.[this.origins.length-1]===source)
      last[1]=this.length
    else{
      if(id)(this.ids??={})[this.origins.length]=id
      if(source)(this.sources??={})[this.origins.length]=source
      this.origins.push(date?[start,this.length,kind,date]:[start,this.length,kind])
    }
  }
  copy(doc:Tracked,start=0,end=doc.text.length){
    for(let i=indexAt(doc.origins,start);i<doc.origins.length;i++){
      const run=doc.origins[i]
      if(!run || run[0]>=end)break
      this.add(Math.min(run[1],end)-Math.max(run[0],start),run[2],run[3],doc.sources?.[i],address(doc,i,Math.max(run[0],start)))
    }
  }
  finish(text:string):Tracked{
    return {text,origins:this.origins,sources:this.sources,ids:this.ids}
  }
}

function indexAt(runs:OriginRun[],at:number){
  let lo=0,hi=runs.length
  while(lo<hi){
    const mid=(lo+hi)>>>1
    if((runs[mid]?.[1]??0)<=at)lo=mid+1
    else hi=mid
  }
  return lo
}

export function normalizeTyping(doc:Document):Tracked{
  const source=tracked(doc)
  if(!doc.text.includes('\r'))return source
  const out=new Builder()
  let at=0
  for(const {index} of doc.text.matchAll(/\r\n/g)){
    out.copy(source,at,index+1)
    at=index+2
  }
  out.copy(source,at)
  return out.finish(doc.text.replace(/\r\n?/g,'\n'))
}

export function combined(docs:Document[]){
  const out=new Builder()
  for(const doc of docs)out.copy(tracked(doc))
  return out.finish(docs.map(c=>c.text).join(''))
}

/** Part of a document with the origin of every letter in it. */
export function sliceDocument(doc:Document,start:number,end:number){
  const out=new Builder()
  out.copy(tracked(doc),start,end)
  return out.finish(doc.text.slice(start,end))
}

/** How many letters in this range still have an address of their own. */
export function addressedLetters(doc:Document,start:number,end:number){
  if(!doc.ids || !Array.isArray(doc.origins))return 0
  let total=0
  for(let i=indexAt(doc.origins,start);i<doc.origins.length;i++){
    const run=doc.origins[i]
    if(!run || run[0]>=end)break
    if(run[3] && doc.ids[i])total+=Math.min(run[1],end)-Math.max(run[0],start)
  }
  return total
}

// Two devices can each keep a passage in a different place. The first copy,
// in the order given, keeps its addresses, also within one document. Only the
// insertions named are looked at. Returns what changed, by position.
export function firstOwners(docs:readonly Document[],only?:ReadonlySet<string>){
  const taken=new Map<string,[number,number][]>(),changed=new Map<number,Tracked>()
  for(const [at,doc] of docs.entries()){
    if(!doc.ids || !Array.isArray(doc.origins))continue
    const source=tracked(doc)
    let out:Builder|undefined
    for(const [i,run] of source.origins.entries()){
      const pair=source.ids?.[i]
      const add=(from:number,to:number,free:boolean)=>{
        if(from>=to)return
        if(free)out?.copy(source,run[0]+from,run[0]+to)
        else{
          if(!out){out=new Builder();out.copy(source,0,run[0]+from)}
          out.add(to-from,'pasted')
        }
      }
      const length=run[1]-run[0]
      if(!pair || only && !only.has(pair[0])){add(0,length,true);continue}
      const [id,first]=pair,ranges=taken.get(id)??[]
      let cursor=0
      for(const [a,b] of ranges){
        const from=Math.max(cursor,a-first),to=Math.min(length,b-first)
        if(from>=to)continue
        add(cursor,from,true)
        add(from,to,false)
        cursor=to
      }
      add(cursor,length,true)
      ranges.push([first,first+length])
      taken.set(id,ranges.sort(([a],[b])=>a-b))
    }
    if(out)changed.set(at,out.finish(doc.text))
  }
  return changed
}

// On oversized copies only, undated paste, import and legacy runs all
// describe uncredited text. Builder also joins contiguous addresses and
// reindexes both maps without moving any of the writer's characters.
export function compactOrigins(doc:Document){
  const runs=doc.origins
  if(!Array.isArray(runs) || !runs.some((run,i)=>{
    const prior=runs[i-1]
    if(!prior || !run || prior[3]!==run[3])return false
    if(!run[3])return true
    if(prior[2]!==run[2] || doc.sources?.[i-1]!==doc.sources?.[i])return false
    const left=doc.ids?.[i-1],right=doc.ids?.[i]
    return left && right ? left[0]===right[0] && left[1]+run[0]-prior[0]===right[1] : !left && !right
  }))return false
  const out=new Builder()
  for(const [i,run] of runs.entries()){
    if(!Array.isArray(run))return false
    const [start,end,kind,date]=run
    if(date)out.add(end-start,kind,date,doc.sources?.[i],doc.ids?.[i])
    else out.add(end-start,'pasted')
  }
  if(out.origins.length===runs.length)return false
  setOrigins(doc,out.finish(doc.text))
  return true
}

// Trust the caret even between identical words. Native Delete and
// Backspace report the caret immediately before removing the character.
export function spliceRange(old:string,text:string,selection?:EditSelection,type=''){
  let start=0,end=old.length,after=text.length
  if(selection){
    let {start:a,end:b}=selection
    if(a===b && end>after && type.startsWith('delete')){
      if(type.endsWith('Backward'))a-=end-after
      if(type.endsWith('Forward'))b+=end-after
    }
    if(a>=0 && b<=end && a<=b && a<=b+after-end &&
        text.startsWith(old.slice(0,a)) && text.endsWith(old.slice(b)))
      return {start:a,end:b,after:b+after-end}
  }
  const {head,tail}=sameEnds(old,text)
  start=head;end-=tail;after-=tail
  // Related letters outside the BMP can share half a UTF-16 pair.
  // When no selection was available, always replace the whole letter.
  if(start<old.length && /[\uDC00-\uDFFF]/.test(old.charAt(start)))start--
  if(end<old.length && /[\uDC00-\uDFFF]/.test(old.charAt(end))){end++;after++}
  return {start,end,after}
}

export const wordConnector=/[’'‐‑-]/u
const wordPart=/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/u
export const wordPattern=new RegExp(wordPart.source+'(?:'+wordConnector.source+wordPart.source+')*','gu')

// Formatting, balancing a cut and moving definitions can change syntax
// around intact words. Map the unchanged characters in order, with a
// whole-word fallback for renamed references and rewrapped Markdown.
function rewrap(source:Tracked,text:string,definitions?:Definitions){
  if(source.text===text)return source
  const out=new Builder()
  // Keep unchanged punctuation and spaces with their words. Otherwise
  // formatting one phrase would fragment every run in the document.
  let cursor=0
  function gap(from:number,to:number){
    const old=source.text.slice(cursor,from),next=text.slice(out.length,to)
    const {start,end,after}=spliceRange(old,next)
    out.copy(source,cursor,cursor+start)
    out.add(after-start,'pasted')
    out.copy(source,cursor+end,from)
  }
  const {start,end,after}=spliceRange(source.text,text)
  const from=searchText(source.text,definitions),to=searchText(text,definitions)
  if(from.text===to.text){
    const oldOffset=sourceOffsets(source.text),newOffset=sourceOffsets(text)
    for(const match of to.text.matchAll(wordPattern)){
      const a=from.sourceRange(match.index,match.index+match[0].length)
      const b=to.sourceRange(match.index,match.index+match[0].length)
      const left=oldOffset(a.start),right=newOffset(b.start)
      if(left<cursor || right<out.length)continue
      gap(left,right)
      cursor=oldOffset(a.end)
      const next=newOffset(b.end)
      if(source.text.slice(left,cursor)===text.slice(right,next))out.copy(source,left,cursor)
      else{
        // Delimiters inside a word or an encoded character can change
        // its source length without changing any of the visible letters.
        for(let i=match.index;i<match.index+match[0].length;i++){
          const old=from.sourceRange(i,i+1),dest=to.sourceRange(i,i+1)
          const start=right+dest.start-b.start,stop=right+dest.end-b.start
          if(start<out.length || stop>next)continue
          out.add(start-out.length,'pasted')
          const index=indexAt(source.origins,left+old.start-a.start),run=source.origins[index]
          out.add(stop-start,run?.[2]??'pasted',run?.[3],source.sources?.[index],address(source,index,left+old.start-a.start))
        }
        out.add(next-out.length,'pasted')
      }
    }
    gap(source.text.length,text.length)
    return out.finish(text)
  }
  out.copy(source,0,start)
  cursor=start
  for(const {0:word,index} of text.slice(start,after).matchAll(wordPattern)){
    const i=source.text.indexOf(word,cursor)
    if(i<0 || i+word.length>end)continue
    gap(i,start+index)
    out.copy(source,i,i+word.length)
    cursor=i+word.length
  }
  gap(end,after)
  out.copy(source,end)
  return out.finish(text)
}

function portion(source:Tracked,start:number,end:number,text:string,defs?:Definitions){
  const out=new Builder()
  out.copy(source,start,end)
  const original=out.finish(source.text.slice(start,end))
  // A split can move definitions both ways. Follow the visible letters so
  // a removed URL cannot supply the origin of an identically spelled word.
  if(defs && original.text!==text)
    return visibleOrigins(original,text,defs)??{text,origins:uniform(text,'pasted')}
  return rewrap(original,text)
}
export function copiedSource(doc:Document,start:number,end:number,markdown:string){
  return portion(normalizeTyping(doc),start,end,markdown)
}
export function copiedOrigins(doc:Document,start:number,end:number,markdown:string){
  return copiedSource(doc,start,end,markdown).origins
}

export function setOrigins(doc:Pick<TextRanges,'origins'|'sources'|'ids'>,source:Tracked){
  doc.origins=source.origins
  if(source.ids)doc.ids=source.ids
  else delete doc.ids
  if(source.sources)doc.sources=source.sources
  else delete doc.sources
}

// Positions in the editor and the visible prose are normalized to LF.
// Walk the source line endings once, in order, when applying a plan.
function sourceOffsets(text:string){
  let crlf=text.indexOf('\r\n'),extra=0
  return (at:number)=>{
    while(crlf>=0 && crlf<at+extra){extra++;crlf=text.indexOf('\r\n',crlf+2)}
    return at+extra
  }
}

// Find provides the original LF offsets of every occurrence. A manuscript
// preview can preserve mixed CRLF and LF line endings in the saved text.
function replacements(source:Tracked,text:string,{matches,replacement=''}:EditSelection){
  if(!matches?.length)return
  const old=source.text,out=new Builder()
  const offset=sourceOffsets(old)
  let from=0
  for(const match of matches){
    const to=offset(match.start),end=offset(match.end)
    if(to<from || end<to || end>old.length || !text.startsWith(old.slice(from,to),out.length))return
    out.copy(source,from,to)
    const next=match.replacement??replacement
    if(!text.startsWith(next,out.length))return
    // Another kind of quote mark doesn't make the words someone else's.
    const kept=match.replacement===undefined?0:Math.min(next.length,end-to)
    out.copy(source,to,to+kept)
    out.add(next.length-kept,'pasted')
    from=end
  }
  out.copy(source,from)
  if(out.length===text.length && text.endsWith(old.slice(from)))return out.finish(text)
}

// Find and Split have already checked the visible result. Follow each
// unaffected letter past rewritten syntax, skipping any Find matches.
function visibleOrigins(source:Tracked,text:string,defs?:Definitions,matches:EditSelection['matches']=[],replacement=''){
  const before=searchText(source.text,defs),after=searchText(text,defs)
  const oldOffset=sourceOffsets(source.text),newOffset=sourceOffsets(text)
  const out=new Builder()
  let cursor=0,target=0,prior=0
  function gap(at:number,start:number){
    if(prior>=0 && at-prior===start-out.length && text.startsWith(source.text.slice(prior,at),out.length))
      out.copy(source,prior,at)
    else out.add(start-out.length,'pasted')
  }
  function unchanged(to:number){
    while(cursor<to){
      const letter=before.text[cursor]
      if(!letter || /\s/.test(letter)){cursor++;continue}
      while(/\s/.test(after.text.charAt(target)))target++
      if(after.text[target]!==letter)return false
      const from=before.sourceRange(cursor,cursor+1),dest=after.sourceRange(target,target+1)
      const at=oldOffset(from.start),start=newOffset(dest.start),end=newOffset(dest.end)
      if(start>=out.length && at<source.text.length){
        gap(at,start)
        const index=indexAt(source.origins,at),run=source.origins[index]
        if(run)out.add(end-start,run[2],run[3],source.sources?.[index],address(source,index,at))
        prior=oldOffset(from.end)
      }
      cursor++
      target++
    }
    return true
  }
  for(const match of matches){
    if(match.from===undefined || match.to===undefined || !unchanged(match.from))return
    prior=-1
    cursor=match.to
    for(let i=0;i<replacement.length;i++){
      if(/\s/.test(replacement.charAt(i)))continue
      while(/\s/.test(after.text.charAt(target)))target++
      if(replacement[i]!==after.text[target++])return
    }
  }
  if(!unchanged(before.text.length))return
  gap(source.text.length,text.length)
  return out.finish(text)
}

// Only uninterrupted typing can extend an insertion. Consuming the cursor
// makes a deletion, undo or branch start a new ID, even at the same offset.
const continuation=new WeakMap<OriginRun[],{at:number,id:RunId,date?:string}>()
// A live copy of the same source range always wins over a second instance
// recovered from an old version or from the clipboard after undoing a cut.
// Remember each passage that lost a claim this way, one line at a time. If
// the live copy is deleted later, the passage takes the credit over.
export interface Claim { text:string, kind:OriginKind, date:string, id:RunId, source?:string }
let dropped:Claim[]=[]
export function takeDropped(){
  const claims=dropped
  dropped=[]
  return claims
}
function takenRanges(others:Iterable<Document>){
  const taken=new Map<string,[number,number][]>()
  for(const other of others){
    if(!other.ids || !Array.isArray(other.origins))continue
    for(const [i,[id,start]] of Object.entries(other.ids)){
      const run=other.origins[Number(i)]
      if(!run)continue
      let intervals=taken.get(id)
      if(!intervals)taken.set(id,intervals=[])
      intervals.push([start,start+run[1]-run[0]])
    }
  }
  return taken
}
export function uniqueSource(doc:Document,others:Iterable<Document>){
  if(!doc.ids)return
  const taken=takenRanges(others)
  if(!taken.size)return
  const source=tracked(doc),out=new Builder()
  let cursor=0
  for(const [index,[id,base]] of Object.entries(doc.ids)){
    const run=source.origins[Number(index)],ranges=taken.get(id)
    if(!run || !ranges)continue
    for(const [a,b] of ranges.sort(([a],[b])=>a-b)){
      const start=Math.max(run[0],cursor,run[0]+a-base),end=Math.min(run[1],run[0]+b-base)
      if(start>=end)continue
      out.copy(source,cursor,start)
      out.add(end-start,'pasted')
      if(run[3]){
        for(const {0:text,index:at} of source.text.slice(start,end).matchAll(/\S(?:.*\S)?/g))
          dropped.push({text,kind:run[2],date:run[3],id:[id,base+start+at-run[0]],source:source.sources?.[index]})
      }
      cursor=end
    }
  }
  if(!cursor)return
  out.copy(source,cursor)
  setOrigins(doc,out.finish(doc.text))
}

// Every later deletion asks for each remembered passage again. Once a text
// has turned out not to contain it, only what changed since then can.
const missing=new WeakMap<Claim,string>()

// Give a remembered passage its credit once nothing else holds it. The words
// must still be there and still count as pasted.
export function reclaim(claims:readonly {doc:Document,claim:Claim}[],all:Iterable<Document>){
  const taken=takenRanges(all),changed=new Set<Document>()
  const edits=new Map<string,{text:string,start:number,after:number}>()
  for(const {doc,claim} of claims){
    const {text,kind,date,id,source}=claim
    const [key,first]=id,last=first+text.length,ranges=taken.get(key)
    if(ranges?.some(([a,b])=>a<last && b>first))continue
    let from=0,to=doc.text.length
    const without=missing.get(claim)
    if(without!==undefined){
      let edit=edits.get(without)
      if(edit?.text!==doc.text)edits.set(without,edit={text:doc.text,...spliceRange(without,doc.text)})
      from=Math.max(0,edit.start-text.length+1)
      to=edit.after+text.length-1
    }
    if(!doc.text.slice(from,to).includes(text)){
      missing.set(claim,doc.text)
      continue
    }
    missing.delete(claim)
    for(let at=doc.text.indexOf(text);at>=0;at=doc.text.indexOf(text,at+1)){
      const prior=tracked(doc),end=at+text.length
      if(prior.origins.some(run=>run[0]<end && run[1]>at && run[2]!=='pasted'))continue
      const out=new Builder()
      out.copy(prior,0,at)
      out.add(text.length,kind,date,source,id)
      out.copy(prior,end)
      setOrigins(doc,out.finish(doc.text))
      if(ranges)ranges.push([first,last])
      else taken.set(key,[[first,last]])
      changed.add(doc)
      break
    }
  }
  return changed
}

// A spelling correction may shorten a word to a single letter. Reduce the
// eligibility of all its visible letters before assigning that letter an
// origin. Hidden formatting inside the word doesn't participate.
function spelling(out:Builder,source:Tracked,start:number,end:number,length:number,defs?:Definitions){
  let i=indexAt(source.origins,start),first=source.origins[i]
  if(!first)return
  let kind=first[2]
  if(first[1]<end){
    const view=searchText(source.text,defs)
    const from=view.visibleOffset(start),to=view.visibleOffset(end)
    let anchor=true
    for(let pos=from;pos<to;pos++){
      if(wordConnector.test(view.text.charAt(pos)))continue
      const at=view.sourceRange(pos,pos+1).start
      if(at<start || at>=end)continue
      const index=indexAt(source.origins,at),run=source.origins[index]
      if(!run)continue
      if(anchor){
        first=run
        i=index
        start=at
        kind=run[2]
        anchor=false
      }
      if(!dated(run[2]))return out.add(length,run[2],run[3])
      if(first[3]!==run[3])return out.add(length,'pasted')
      if(run[2]!=='typed')kind=run[2]
    }
  }
  // Keep the banked anchor, but never borrow the next word's offsets.
  const kept=Math.min(length,end-start,first[1]-start)
  out.add(kept,kind,first[3],source.sources?.[i],address(source,i,start))
  if(length>kept)out.add(length-kept,kind,first[3],source.sources?.[i],dated(kind)?[crypto.randomUUID(),0]:undefined)
}

export function transform(doc:Document,text:string,kind:OriginKind,date?:string,selection?:EditSelection,
    data?:string|null,definitions?:Definitions,type=''){
  const prior=normalizeTyping(doc)
  const tail=continuation.get(prior.origins)
  continuation.delete(prior.origins)
  if(selection?.capture)setOrigins(selection.capture,prior)
  if(selection?.restore)return tracked({...selection.restore,text})
  if(type==='insertLink' || type.startsWith('format'))return rewrap(prior,text,definitions)
  const before=text.includes('\r')?tracked(doc):prior
  if(selection?.matches?.length && (selection.replacement!==undefined || selection.matches[0]?.replacement!==undefined)){
    const result=replacements(before,text,selection)??visibleOrigins(before,text,definitions,selection.matches,selection.replacement)
    if(result)return result
  }
  const old=before.text
  // First remove exactly the selected characters. Rebalancing may insert
  // or remove punctuation on either side of this splice.
  const insert=type.startsWith('delete') && selection && selection.start!==selection.end?'':data
  const raw=selection && insert!=null && (!type.startsWith('delete') || selection.start!==selection.end)?
    old.slice(0,selection.start)+insert+old.slice(selection.end):text
  let {start,end,after}=spliceRange(old,raw,selection,type)
  const correction=type==='insertReplacementText' && !selection?.internal
  if(correction && selection?.start===selection?.end){
    // Without a native target range, a common prefix or suffix can make
    // the computed splice cover just the part that changed.
    for(const word of old.matchAll(wordPattern)){
      if(word.index>start)break
      const right=word.index+word[0].length
      if(right<end || start===end && (start===word.index || end===right))continue
      start=word.index
      after+=right-end
      end=right
      break
    }
  }
  const out=new Builder()
  out.copy(before,0,start)
  let next:RunId|undefined
  if(selection?.origins && (selection.origins.at(-1)?.[1]??0)===after-start){
    const incoming={text:raw.slice(start,after),origins:selection.origins,sources:selection.sources,ids:selection.ids}
    if(selection.internal){
      // The words being replaced no longer hold their claim.
      const rest=new Builder()
      rest.copy(before,0,start)
      rest.copy(before,end)
      uniqueSource(incoming,[rest.finish(old.slice(0,start)+old.slice(end))])
    }
    out.copy(incoming)
  }else if(correction && end>start){
    spelling(out,before,start,end,after-start,definitions)
  }else{
    if(date && after>start){
      const id:RunId=start===end && tail?.at===start && tail.date===date?tail.id:[crypto.randomUUID(),0]
      next=[id[0],id[1]+after-start]
      out.add(after-start,kind,date,undefined,id)
    }else out.add(after-start,kind,date)
  }
  // The editor expands a shortcut before trimming its label. Insert the
  // generated ID at the original closing bracket first, so a common suffix
  // like " sky]" stays on the surviving label, never on the hidden copy.
  if(raw!==text && text.includes('][')){
    for(const {from,to} of references(text,definitions)){
      if(from===to || text[from-1]!==']' || text[from]!=='[')continue
      const id=text.slice(from,to),tail=old.length-(text.length-to)
      const at=old.endsWith('[]',tail)?tail-2:tail
      if(end<=at-id.length || end>=at || !old.endsWith(id,at) || !text.endsWith(old.slice(tail)))continue
      out.copy(before,end,at)
      const expanded=raw.slice(0,out.length)+id+old.slice(tail)
      out.add(id.length,'pasted')
      out.copy(before,tail)
      return rewrap(out.finish(expanded),text,definitions)
    }
  }
  out.copy(before,end)
  const result=rewrap(out.finish(raw),text,definitions)
  if(next && raw===text)continuation.set(result.origins,{at:after,id:next,date})
  return result
}
// A move keeps the chapter where the passage was first written.
export function attributed(doc:Document,id?:string,day?:string){
  const source=tracked(doc)
  if(!id)return source
  const sources={...source.sources}
  for(const [i,run] of source.origins.entries())if(dated(run[2]) && (!day || run[3]===day))
    sources[i]??=id
  return {...source,sources}
}
export function splitTyping(before:Chapter,left:Chapter,right:Chapter,at:number,date?:string,defs?:Definitions){
  if(before.text===left.text+right.text)at=left.text.length
  setOrigins(left,portion(tracked(before),0,at,left.text,defs))
  setOrigins(right,portion(attributed(before,before.id,date),at,before.text.length,right.text,defs))
}
export function splitSceneTyping(before:Chapter,parts:Chapter[],starts:number[],date:string,defs?:Definitions){
  const source=normalizeTyping(attributed(before,before.id,date))
  parts.forEach((part,i)=>setOrigins(part,portion(source,i?starts[i]??0:0,starts[i+1]??source.text.length,part.text,defs)))
}
export function joinTyping(left:Chapter,right:Chapter,text:string,date?:string){
  setOrigins(left,rewrap(combined([left,attributed(right,right.id,date)]),text))
}

// A legacy date is a location hint for a frozen award, never new writing.
// Both old encodings locate credited words in visible reading order.
export function legacyOrigins(c:Chapter,definitions?:Definitions){
  const total=Math.max(0,c.written??c.credit?.words??0)
  if(!total || !c.text)return uniform(c.text,'legacy')
  const {text,sourceRange}=searchText(c.text,definitions)
  const offset=sourceOffsets(c.text)
  const tokens=[...text.matchAll(wordPattern)]
  const marks=[c.origins,c.credit?.marks].find((m):m is string=>typeof m==='string' && m.length===tokens.length)
  // The badges build saved UTF-16 pairs instead of per-word marks.
  const ranges=c.writing??c.typed
  if(!marks && !ranges)return uniform(c.text,'legacy')
  const out=new Builder()
  let left=total,at=0,previous=-2
  for(const [i,token] of tokens.entries()){
    if(!left)break
    if(marks && !/[pt12]/.test(marks.charAt(i)))continue
    const range=sourceRange(token.index,token.index+token[0].length)
    const start=offset(range.start),end=offset(range.end)
    if(start<out.length || end<=start)continue
    if(!marks && ranges){
      while(at<ranges.length && (ranges[at+1]??0)<=start)at+=2
      if(start<(ranges[at]??Infinity) || end>(ranges[at+1]??0))continue
    }
    if(previous+1!==i)out.add(start-out.length,'legacy')
    out.add(end-out.length,'legacy',c.credit?.date??'0001-01-01')
    previous=i
    left--
  }
  out.add(c.text.length-out.length,'legacy')
  return out.origins
}

function contains(offsets:number[]|undefined,at:number){
  if(!offsets)return false
  let lo=0,hi=offsets.length
  while(lo<hi){
    const mid=(lo+hi)>>>1
    if((offsets[mid]??0)<at)lo=mid+1
    else hi=mid
  }
  return offsets[lo]===at
}

// A token belongs to today's writing only if all its letters do. A
// banked word is addressed by its first visible source character. Syntax
// and whitespace cannot split that single award between two words.
export function projected(doc:Document,date?:string,definitions?:Definitions,bank?:WordSet,survivors?:WordSet){
  const source=tracked(doc),offset=sourceOffsets(doc.text)
  const starts:WordSet={},tokens:number[]=[]
  const result={live:0,past:0,legacy:0,starts,tokens:'',typed:[] as string[],activity:new Map<string,number>()}
  const runs=source.origins
  if(!runs.some(r=>r[3]))return result
  const {text,ordered,sourceRange,visibleOffset}=searchText(source.text,definitions)
  const passes=ordered && !source.text.includes('\r'),pattern=new RegExp(wordPattern)
  for(let match=pattern.exec(text);match;match=pattern.exec(text)){
    const word=match[0],span=sourceRange(match.index,match.index+word.length)
    const start=offset(span.start),end=offset(span.end)
    const index=indexAt(runs,start),first=runs[index]
    // Imported and pasted text earns nothing. Go on at the line where it
    // ends, because a word can't begin on an earlier one.
    if(passes && first && !first[3] && !dated(first[2])){
      pattern.lastIndex=Math.max(pattern.lastIndex,text.lastIndexOf('\n',visibleOffset(first[1])-1)+1)
      continue
    }
    // Unmappable or overlapping prose has no reliable address. Leave it
    // unclaimed so a later token can still be saved at its actual offset.
    if(!first || end<=start || end>source.text.length || start<(tokens.at(-1)??0))continue
    if(first[2]==='legacy' && first[3])result.legacy++
    if(!dated(first[2]))continue
    let typed=first[2]==='typed',eligible=true
    const from=tokens.length
    if(end-start===word.length && !wordConnector.test(word)){
      tokens.push(start,end)
    }else{
      // Only letters visible to the reader belong to the claim. Split
      // the token around markup and punctuation, preserving one anchor.
      let left=start,right=start
      for(let i=0;i<word.length;i++){
        if(wordConnector.test(word.charAt(i)))continue
        const part=sourceRange(match.index+i,match.index+i+1)
        const a=offset(part.start),b=offset(part.end)
        if(b<=a || a<left || b>end){eligible=false;break}
        if(a>right){
          tokens.push(left,-right)
          left=a
        }
        right=Math.max(right,b)
      }
      tokens.push(left,right)
    }
    if(first[1]<end){
      for(let i=from;i<tokens.length;i+=2){
        const a=tokens[i]??0,b=Math.abs(tokens[i+1]??0)
        for(let j=indexAt(runs,a);j<runs.length;j++){
          const run=runs[j]
          if(!run || run[0]>=b)break
          if(!dated(run[2]) || run[3]!==first[3])eligible=false
          if(run[2]!=='typed')typed=false
        }
      }
    }
    if(!eligible){
      tokens.length=from
      continue
    }
    const live=first[3]===date
    const origin=source.ids?.[index],at=(origin?.[1]??0)+start-first[0]
    if(typed && (!date || live) && (!survivors || origin && contains(survivors[origin[0]],at)))result.typed.push(word)
    if(origin && first[3]!==date && contains(bank?.[origin[0]],at))result.past++
    if(live){
      result.live++
      if(origin)(starts[origin[0]]??=[]).push(at)
      const id=source.sources?.[index]
      if(id)result.activity.set(id,(result.activity.get(id)??0)+1)
    }
  }
  // Store gaps and signed lengths, not absolute positions, so even a
  // long chapter usually needs only four bytes per eligible word.
  let previous=0
  for(let i=0;i<tokens.length;i+=2){
    const start=tokens[i]??0,end=tokens[i+1]??0,stop=Math.abs(end)
    tokens[i]=start-previous
    tokens[i+1]=end<0?start-stop:stop-start
    previous=stop
  }
  result.tokens=tokens.join(',')
  for(const offsets of Object.values(starts))offsets.sort((a,b)=>a-b)
  return result
}

export const vocabularyWords=(doc:Document,date?:string,definitions?:Definitions,survivors?:WordSet)=>
  projected(doc,date,definitions,undefined,survivors).typed
