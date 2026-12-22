// A deliberately literal oracle. Tuple identity distinguishes even identical
// words. Moves and snapshots keep the same tuples, copies always get new ones.
type Kind = 'typed' | 'dictated' | 'short paste' | 'pasted' | 'imported'
export type Word = [word:string, origin:Kind, day?:string]
export interface Page {words:Word[]}
export const page = (words:Word[]=[]):Page => ({words})

export function write(words:string[], day:string, method:'type'|'dictate'|'paste'|'drop'|'import'|'replace'):Word[] {
  if (method==='import') return words.map(w=>[w,'imported'])
  if (method==='replace' || ((method==='paste' || method==='drop') && words.length>=100))
    return words.map(w=>[w,'pasted'])
  const kind=method==='type'?'typed':method==='dictate'?'dictated':'short paste'
  return words.map(w=>[w,kind,day])
}

export function insert(doc:Page, at:number, words:Word[]) {
  doc.words.splice(at,0,...words)
}
export function cut(doc:Page, at:number, n:number) {
  return doc.words.splice(at,n)
}
export interface Clip {words:Word[], moved:boolean, spent:boolean}
export function clip(doc:Page, at:number, n:number, moved:boolean):Clip {
  return {words:moved?cut(doc,at,n):doc.words.slice(at,at+n),moved,spent:false}
}
// Restoring an earlier version of a cut cannot reclaim words already
// present in another document. Each tuple has at most one owner.
function available(model:Notebook, words:Word[], replacing:Page[]=[]):Word[] {
  const present=new Set([model.journal,...model.pages,...model.books.flat()].filter(p=>!replacing.includes(p)).flatMap(p=>p.words))
  return words.map(item=>item[2] && present.has(item)?[item[0],'pasted']:item)
}
// The editor also traces copies. A second paste of a cut, or a paste of a
// copy, earns only while nothing else on the page holds the same tuple. A
// copy takes over when a later deletion removes the last original.
export interface Claim {word:Word}
export function trace(model:Notebook, clip:Clip, claims:Claim[]):Word[] {
  clip.spent=true
  const placed=available(model,clip.words)
  clip.words.forEach((word,i)=>{if(placed[i]!==word)claims.push({word})})
  return placed
}
export function takeOver(model:Notebook, doc:Page, claims:Claim[]) {
  for(const {word} of claims){
    if(available(model,[word])[0]!==word)continue
    const at=doc.words.findIndex(([w,kind])=>w===word[0] && kind==='pasted')
    if(at>=0)doc.words[at]=word
  }
}
export function paste(model:Notebook, clip:Clip):Word[] {
  const transfer=clip.moved && !clip.spent
  clip.spent=true
  return transfer?available(model,clip.words):clip.words.map(([w])=>[w,'pasted'])
}
export function replace(doc:Page, word:string, withWords:string[], at?:number) {
  doc.words=doc.words.flatMap((item,i)=>item[0]===word && (at===undefined || at===i)
    ? write(withWords,'','replace') : [item])
}
export function restore(model:Notebook, doc:Page, snapshot:Word[]) {
  doc.words=available(model,snapshot,[doc])
}
export function restoreBook(model:Notebook, book:Page[], snapshot:Word[][]) {
  const restored=snapshot.map(words=>page(available(model,words,book)))
  book.splice(0,book.length,...restored)
}
export function split(left:Page, at:number) {
  return page(left.words.splice(at))
}
export function join(left:Page, right:Page) {
  left.words.push(...right.words)
}

export interface Notebook {
  journal:Page
  pages:Page[]
  books:Page[][]
  history:{day:string, count:number, vocabulary:string[], survivors:Set<Word>}[]
}
export function notebook():Notebook {
  return {journal:page(),pages:[],books:[[page()]],history:[]}
}
export function live(doc:Page, day:string) {
  return doc.words.filter(([, ,date])=>date===day).length
}
export function written(model:Notebook, doc:Page, day:string) {
  const open=!model.history.some(d=>d.day===day)
  return new Set(doc.words.filter(word=>open && word[2]===day || model.history.some(d=>d.survivors.has(word)))).size
}
export function vocabulary(doc:Page, day:string) {
  return doc.words.filter(([,kind,date])=>kind==='typed' && date===day).map(([w])=>w)
}
export function today(model:Notebook, day:string) {
  const closed=model.history.find(d=>d.day===day)
  if(closed)return closed
  const pages=[model.journal,...model.books.flat()]
  const survivors=new Set(pages.flatMap(p=>p.words.filter(([, ,date])=>date===day)))
  return {day,count:survivors.size,vocabulary:pages.flatMap(p=>vocabulary(p,day)),survivors}
}
export function midnight(model:Notebook, day:string) {
  if(!model.history.some(d=>d.day===day))model.history.push(today(model,day))
  model.pages.push(model.journal)
  model.journal=page()
}
