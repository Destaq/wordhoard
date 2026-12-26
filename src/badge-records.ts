import {BackupDamage,badgeDrafts,earned,journalId,saveEarned,SavedRevision} from './store.ts'
import {badgeStats,collectionStats} from './badges.ts'
import {read,remember,startOfWeek} from './ui.ts'
import {validEarned} from './transfer.ts'
import type {Badge,BadgeStats,Earned,Entries,Entry,Project,Projects} from './types.ts'

const legacy='wordhoard:badges-seen'
const storageKey=()=>journalId && legacy+':'+journalId

// Older releases remembered only the plate numbers they had celebrated.
// A reused plate or a different rule must qualify again under its own key.
const changed=new Set([5,20,21,23,31,34,40,43,44,54,55])
export function seenBadges(badges:Badge[],source=storageKey()){
  if(!source)return null
  try{
    const saved:unknown=JSON.parse(localStorage.getItem(source)??'null')
    if(!Array.isArray(saved))return null
    const known=new Set<string>()
    for(const {id,key} of badges){
      if(saved.includes(key) || (!changed.has(id) && saved.includes(id)))known.add(key)
    }
    return known
  }catch{return null}
}

export function rememberBadges(keys:Iterable<string>){
  const key=storageKey()
  if(key)try{localStorage.setItem(key,JSON.stringify([...keys]))}catch{}
}

/** Earned and celebrated on another device already. */
export function knowBadges(keys:string[],today:string){
  const known=keys.length && seenBadges(badgeStats([],[],today).badges)
  if(!known)return
  for(const key of keys)known.add(key)
  rememberBadges(known)
}

// Until 1.0.6 this badge could count words typed again after a cut and span
// a long pause. Its old record stays where it is, in the journal and in
// every backup, but only the date is used, once the samples prove the
// sitting. An older app or a restore can then never bring the award back.
const recounted=new Map([['still-fox','still-as-a-fox']])

// A legacy list has no journal ID. Only the writer can identify its owner.
export function earlierBadges(today:string){
  const {badges}=badgeStats([],[],today)
  const keys=journalId?seenBadges(badges,legacy):null
  return badges.filter(b=>keys?.has(b.key))
}
export async function claimBadges(today:string){
  const keys=earlierBadges(today).map(b=>b.key)
  if(!keys.length)return
  await saveEarned(Object.fromEntries(keys.map(key=>[key,today])))
  const known=seenBadges(badgeStats([],[],today).badges)??new Set<string>()
  for(const key of keys)known.add(key)
  rememberBadges(known)
  try{localStorage.removeItem(legacy)}catch{}
}

// Keep the first observation through a failed write. A retry can come
// after another edit has already changed the underlying measurement.
const pending:Earned={}
const pendingKey=(key:string)=>'badge-pending:'+journalId+':'+key
export async function permanentBadges(stats:BadgeStats):Promise<BadgeStats>{
  const known=seenBadges(stats.badges)
  for(const {key,earned:met,earnedOn} of stats.badges){
    // Separate keys let two tabs retry different awards after a lost reply.
    if(journalId){
      const date=read(pendingKey(key))
      if(typeof date==='string' && validEarned({[key]:date}))pending[key]=date
    }
    // Old celebrations and current manuscript balances lack a date.
    // Use the first day observed when no historical crossing is available.
    if(!earned[key] && !pending[key] && (met || known?.has(key))){
      pending[key]=earnedOn??stats.today
      const before=earned[recounted.get(key)??'']
      if(before && pending[key]<=before){
        // The first award was deserved. Keep its date and don't celebrate twice.
        pending[key]=before
        if(known)rememberBadges(known.add(key))
      }
      if(journalId)remember(pendingKey(key),pending[key])
    }
  }
  await persistPending()
  // Leave the worker's cached measurements alone. Progress can change,
  // while a recorded achievement and its original date stay fixed.
  const badges=stats.badges.map(b=>{
    const earnedOn=earned[b.key]
    return earnedOn?{...b,earned:true,earnedOn}:b
  })
  return {...stats,badges}
}

async function persistPending(){
  if(Object.keys(pending).length){
    await saveEarned({...pending})
    for(const key of Object.keys(pending))if(earned[key]){
      delete pending[key]
      try{localStorage.removeItem('ink:'+pendingKey(key))}catch{}
    }
  }
}

// An idle tab may have no local revision to flush before backup or
// import. Read awards left by other tabs in this journal as well.
async function reconcilePending(){
  if(!journalId)return
  const prefix='ink:'+pendingKey('')
  let keys:string[]
  try{keys=Object.keys(localStorage)}catch{return}
  for(const name of keys){
    if(!name.startsWith(prefix))continue
    const key=name.slice(prefix.length), date=read(pendingKey(key))
    if(typeof date==='string' && validEarned({[key]:date}))pending[key]=date
  }
  await persistPending()
}

// Keep a private copy of the last confirmed journal. Replay each transaction
// in order, even when the worker is still counting the preceding revision.
// The queue holds just the changed documents between full journal loads.
export function watchRevisions(state:()=>{entries:Entries,projects:Projects,today:string},show:(badges:Badge[])=>void){
  const queue:(()=>Promise<BadgeStats>)[]=[]
  let days=new Map<string,Entry>(), books=new Map<string,Project>()
  let measured:BadgeStats|undefined
  let running:Promise<void>|undefined
  const busy=()=>!!(queue.length || measured)
  async function recordNext(){
    if(queue[0]){
      // A known damaged draft cannot be used to award badges. Leave stored
      // awards alone and allow Quit. Transient errors still retry as before.
      try { measured=await queue[0]() }
      catch(error){if(!(error instanceof BackupDamage))throw error}
      queue.shift()
    }
    if(!measured)return
    // Failed writes retain the first crossing in pending. Release the
    // manuscript snapshot so later edits can still be measured.
    const {badges}=await permanentBadges(measured)
    measured=undefined
    show(badges)
  }
  async function flush(){
    while(busy())await (running??=recordNext().finally(()=>{running=undefined}))
  }
  function schedule(event?:Event){
    const revision=event instanceof SavedRevision?event:undefined
    const {entries,projects,today}=state()
    const date=revision?.entry?.date??today, weekStart=startOfWeek()
    // Past pages are read-only between loads. Keep their existing timelines.
    const loaded=revision || event?.type==='weekstartchange'?undefined:{
      days:new Map([...entries].map(([day,e])=>[day,day<today?e:structuredClone(e)])),
      books:structuredClone(new Map(projects))
    }
    // Request this revision's history before another save can invalidate it.
    const history=badgeDrafts(date).catch(()=>undefined)
    queue.push(async()=>{
      if(loaded){
        days=loaded.days
        books=loaded.books
      }
      if(revision?.entry)days.set(revision.entry.date,revision.entry)
      if(revision?.project)books.set(revision.project.id,revision.project)
      const drafts=await history??await badgeDrafts(date)
      return collectionStats(days,books,date,drafts,weekStart)
    })
    void flush().catch(()=>{})
  }
  window.addEventListener('savedrevision',schedule)
  window.addEventListener('journalloaded',schedule)
  window.addEventListener('weekstartchange',schedule)
  window.addEventListener('beforeunload',event=>{
    if(!busy())return
    void flush().catch(()=>{})
    event.preventDefault()
    event.returnValue=true
  })
  schedule()
  return async()=>{await flush();await reconcilePending()}
}
