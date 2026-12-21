import {isRecord,isList} from './types.ts';
import type {
  Chapter, ChaptersResponse, Conflict, Credit, DatedChapter, DayDraft, DraftsResponse,
  EntriesResponse, Entry, ImportBatch, ImportRequest, ImportResponse, Project, ProjectsResponse,
  ProjectUpdate, SavedProject, Settings, Version
} from './types.ts';
import {blankEntry,iso,migrateCredit,placeholder} from './journal.ts';
import {remember,read} from './ui.ts';
import {importBatches,readRemovedChapters,validClipboard,validMarks} from './transfer.ts';

export const entries=new Map<string,Entry>(), projects=new Map<string,Project>();
export let goal = 750;

// A fragment stays out of HTTP requests. Session storage scopes the launch
// key to this tab and origin, including the port that cookies would ignore.
function launchKey(){
  if(globalThis.location?.protocol!=='http:')return;
  const key=/^#key=([a-f0-9]{64})$/.exec(location.hash)?.[1];
  if(key)history.replaceState(history.state,'',location.pathname+location.search);
  return key;
}
const initialKey=launchKey();
let apiKey=initialKey, journalId: string | undefined;
export let differentJournal=false, expired=false;
if(!initialKey && globalThis.location?.protocol==='http:'){
  try{apiKey=sessionStorage.getItem('ink:launch')??undefined;}catch{}
}

function mismatch(){
  differentJournal=true;
  return new SaveError(403,'This is a different journal');
}
async function request(path:string,method:string,key?:string,body?:unknown){
  const headers=new Headers();
  if(key)headers.set('X-Wordhoard-Key',key);
  // The server checks again inside each transaction, covering a switch after health.
  if(journalId && path!=='health')headers.set('X-Wordhoard-Journal',journalId);
  if(body)headers.set('Content-Type','application/json');
  const response=await fetch('/api/'+path,{method,headers,credentials:'omit',redirect:'error',
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
  const data: unknown=await response.json().catch(()=>null);
  if(response.status===403 && key===apiKey && path!=='health'){
    if(isRecord(data) && data.differentJournal===true)throw mismatch();
    expired=true;
  }
  return {response,data};
}

// A port can be reused for an entirely different notebook. Check the proposed
// key in isolation before sharing it with autosave or changing session storage.
let announce: ((key:string)=>void) | undefined, offerNumber=0;
async function verifyJournal(key=apiKey,offer?:number){
  const {response,data}=await request('health','GET',key);
  if(offer!==undefined && offer!==offerNumber)return false;
  if(offer===undefined && key!==apiKey)throw Error('The launch link changed. Please try again.');
  if(response.status===403){
    if(isRecord(data) && data.differentJournal===true)throw mismatch();
    if(key===apiKey)expired=true;
  }
  if(!response.ok)throw new SaveError(response.status,isRecord(data) && typeof data.error==='string'?
    data.error:'Couldn’t check the journal.');
  if(!isRecord(data) || data.app!=='wordhoard' || typeof data.journalId!=='string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(data.journalId))
    throw Error('Couldn’t confirm the journal identity.');
  if(journalId && journalId!==data.journalId)throw mismatch();
  journalId=data.journalId;
  differentJournal=expired=false;
  return true;
}
async function acceptLaunch(key:string,accepted:()=>void){
  const offer=++offerNumber;
  try{if(!await verifyJournal(key,offer))return;}
  catch{
    if(offer===offerNumber && differentJournal)window.dispatchEvent(new Event('differentjournal'));
    return;
  }
  if(offer!==offerNumber)return;
  apiKey=key;
  try{sessionStorage.setItem('ink:launch',key);}catch{}
  accepted();
  // Let the previous key's save settle before launching the pending retry.
  if(writing)await writing;
  if(offer===offerNumber)window.dispatchEvent(new Event('launchkey'));
}
window.addEventListener('hashchange',()=>{
  const key=launchKey();
  if(key)void acceptLaunch(key,()=>announce?.(key));
});

// BroadcastChannel is scoped to the exact origin, including the port. Only
// offer fresh URL fragments. A reload or a recipient must never echo a key.
export function listenForLaunch(recovering:()=>boolean,accepted:()=>void){
  if(location.protocol!=='http:' || !window.BroadcastChannel)return;
  let channel: BroadcastChannel;
  try{channel=new window.BroadcastChannel('wordhoard-launch');}catch{return;}
  let offer: string | undefined;
  channel.onmessage=({data}:{data:unknown})=>{
    if(!isRecord(data) || typeof data.id!=='string')return;
    if(data.type==='accepted' && data.id===offer){
      offer=undefined;
      accepted();
    }else if(data.type==='launch' && typeof data.key==='string' && /^[a-f0-9]{64}$/.test(data.key) &&
        (expired || differentJournal || recovering())){
      void acceptLaunch(data.key,()=>channel.postMessage({type:'accepted',id:data.id}));
    }
  };
  announce=key=>{
    offer=crypto.randomUUID();
    channel.postMessage({type:'launch',id:offer,key});
  };
  if(initialKey)announce(initialKey);
}

// Keep references to the last acknowledged chapter strings, not live chapter
// objects. These let a large recovery draft omit text already saved on disk.
const savedText = new Map<string,Map<string,string>>();
function trackBook(book: Project) {
  savedText.set(book.id,new Map(book.chapters.map(c=>[c.id,c.text])));
}

// Both transports return JSON. Check the wire shapes here before a response
// can replace the live notebook or acknowledge an edit.
type Fields = Record<string,unknown>;
const isString=(v: unknown): v is string => typeof v==='string';
const integer=(v: unknown): v is number => Number.isSafeInteger(v);
const optionalNumber=(v: unknown): v is number | undefined => v===undefined || integer(v);
const optionalCount=(v: unknown,min=0)=>v===undefined || (integer(v) && v>=min && v<=10_000_000);
const nullableNumber=(v: unknown)=>v===null || integer(v);
const version=(v: Fields)=>integer(v.revision) && integer(v.updatedAt);
function acknowledges(saved: Entry | Project,request: unknown) {
  if(!isRecord(request) || !integer(request.revision) || saved.revision!==request.revision+1)return false;
  return 'date' in saved ? saved.date===request.date : saved.id===request.id;
}
function isEntry(v: unknown): v is Entry {
  return isRecord(v) && version(v) && isString(v.date) && isString(v.text) && (v.title===undefined || isString(v.title)) &&
    integer(v.goal) && integer(v.projectWords) && optionalNumber(v.projectDeficit) && optionalNumber(v.journalBulk) &&
    optionalCount(v.legacyCredit) && optionalCount(v.entered) && optionalCount(v.projectEntered) && optionalCount(v.projectGrowth,-10_000_000) &&
    integer(v.activeMs) && integer(v.breaks) && integer(v.peakWords) &&
    nullableNumber(v.startedAt) && nullableNumber(v.completedAt) && nullableNumber(v.timeTo750Ms) && optionalNumber(v.breaksAtGoal) &&
    isList(v.timeline) && v.timeline.every(point=>isList(point) && point.length===2 && point.every(integer));
}
function isCredit(v: unknown): v is Credit {
  return isRecord(v) && isString(v.date) && integer(v.words) && optionalNumber(v.removed) && optionalNumber(v.pasted) &&
    optionalCount(v.entered) && optionalCount(v.growth,-10_000_000) &&
    optionalNumber(v.cut) && (v.marks===undefined || validMarks(v.marks)) &&
    (v.clipboard===undefined || validClipboard(v.clipboard));
}
function isChapter(v: unknown): v is Chapter {
  return isRecord(v) && isString(v.id) && isString(v.title) && isString(v.text) && optionalNumber(v.written) &&
    (v.credit===undefined || isCredit(v.credit));
}
function validRemoved(value: unknown,chapters: Chapter[]){
  if(value===undefined)return true;
  // Recovery drafts and store responses should contain only the counters.
  const ids=new Set(chapters.map(c=>c.id));
  try{return ids.size===chapters.length && sameValue(value,readRemovedChapters(value,ids));}
  catch{return false;}
}
function isProject(v: unknown): v is Project {
  return isRecord(v) && version(v) && isString(v.id) && isString(v.title) && (v.kind==='story' || v.kind==='book') &&
    typeof v.archived==='boolean' && optionalNumber(v.written) && (v.credit===undefined || isCredit(v.credit)) &&
    isList(v.chapters) && v.chapters.every(isChapter) && validRemoved(v.removedChapters,v.chapters);
}
function isDatedChapter(v: unknown): v is DatedChapter {
  return isRecord(v) && isString(v.projectId) && isString(v.projectTitle) && isString(v.chapterId) &&
    isString(v.title) && isString(v.text) && integer(v.updatedAt);
}
const isDayDraft=(v: unknown): v is DayDraft=>isDatedChapter(v) && 'date' in v && isString(v.date);
function isReport(v: Fields): v is Fields & ImportResponse {
  return integer(v.imported) && integer(v.skipped) && integer(v.projectsImported) && integer(v.projectsSkipped) &&
    optionalNumber(v.dayDraftsImported) && optionalNumber(v.dayDraftsSkipped);
}
function isConflict(v: unknown,request: unknown): v is Conflict {
  if(!isRecord(v) || !isRecord(request))return false;
  // Both stores return every requested document, using null for a missing
  // one. At least one revision must differ for a conflict to be possible.
  let stale=false;
  if(request.id!==undefined){
    if(v.project!==null && (!isProject(v.project) || v.project.id!==request.id))return false;
    stale=(v.project?.revision??0)!==request.revision;
  }
  const entry=request.activity??request;
  if(isRecord(entry) && entry.date!==undefined){
    if(v.entry!==null && (!isEntry(v.entry) || v.entry.date!==entry.date))return false;
    stale ||= (v.entry?.revision??0)!==entry.revision;
  }
  return stale;
}
export class SaveError extends Error {
  status: number;
  conflict: Conflict | null = null;
  currentGoal?: number;
  constructor(status: number,message: string){
    super(message);
    this.status=status;
  }
}

interface VersionsResponse { versions: Version[] }
interface SavedGoal { goal: number, entry: Entry | null }
type Backup = EntriesResponse & ProjectsResponse & DraftsResponse;
type ApiResponse = EntriesResponse | ProjectsResponse | ChaptersResponse | DraftsResponse | VersionsResponse |
  Settings | SavedGoal | Backup | Entry | SavedProject | ImportResponse;

export function api(path: `${'entries' | 'projects'}/${string}/revisions/list`): Promise<VersionsResponse>;
export function api(path: 'entries' | `entries/${string}/revisions${'' | `/${number}`}`): Promise<EntriesResponse>;
export function api(path: 'projects' | `projects/${string}/revisions${'' | `/${number}`}`): Promise<ProjectsResponse>;
export function api(path: `entries/${string}/chapters`): Promise<ChaptersResponse>;
export function api(path: 'day-drafts'): Promise<DraftsResponse>;
export function api(path: 'backup'): Promise<Backup>;
export function api(path: 'settings'): Promise<Settings>;
export function api(path: 'settings', method: 'PUT', body: Pick<Entry,'goal'|'date'|'revision'>): Promise<SavedGoal>;
export function api(path: `entries/${string}`, method: 'PUT', body: Entry): Promise<Entry>;
export function api(path: `projects/${string}`, method: 'PUT', body: ProjectUpdate): Promise<SavedProject>;
export function api(path: 'import', method: 'POST', body: ImportBatch): Promise<ImportResponse>;
export async function api(path: string,method='GET',body?: unknown): Promise<ApiResponse> {
  if(differentJournal)await verifyJournal();
  // Only the first write can race a goal change on a still-blank day.
  // Keep the precondition out of saved documents and recovery copies.
  let firstGoal: number | undefined;
  if(method==='PUT' && isRecord(body)){
    const day=path.startsWith('entries/')?body:body.activity;
    if(isRecord(day) && day.revision===0 && integer(day.goal)){
      firstGoal=day.goal;
      body={...body,checkGoal:true};
    }
  }
  const {response,data}=await request(path,method,apiKey,body);
  if(!response.ok) {
    const message=isRecord(data) && isString(data.error) && data.error;
    const error=new SaveError(response.status,message||(response.status===409?'A different version was saved on this Mac.':
      'Wordhoard couldn’t complete the request. Please try again.'));
    if(response.status===409){
      if(!isConflict(data,body))throw new Error('Incomplete save response. Please retry.');
      error.conflict=data;
    }else if(response.status===412){
      if(firstGoal===undefined || !isRecord(data) || !integer(data.goal) ||
        data.goal<1 || data.goal>100000 || data.goal===firstGoal)throw Error('Incomplete goal response. Please retry.');
      error.currentGoal=data.goal;
    }
    throw error;
  }
  if(!isRecord(data))throw new Error('Invalid response from Wordhoard.');
  if(path==='settings' && optionalNumber(data.goal)){
    if(method==='GET'){
      const settings: Settings=data.goal===undefined?{}:{goal:data.goal};
      if(data.moved===true)settings.moved=true;
      return settings;
    }
    const {goal,entry}=data;
    if(isRecord(body) && integer(goal) && goal===body.goal){
      if(body.revision===0 && entry===null)return {goal,entry};
      if(body.revision!==0 && isEntry(entry) && entry.date===body.date && entry.goal===goal &&
        (entry.revision===body.revision || acknowledges(entry,body)))return {goal,entry};
    }
    throw Error('Couldn’t confirm the new goal.');
  }
  if(path==='import' && isReport(data))return data;
  if(method==='PUT'){
    if(isEntry(data) && path==='entries/'+data.date && acknowledges(data,body))return data;
    if(isProject(data) && path==='projects/'+data.id && acknowledges(data,body) && isRecord(body)){
      // An incomplete acknowledgement cannot be used as the recovery baseline.
      if(body.activity!==undefined || data.activity!==undefined){
        if(!isEntry(data.activity) || !acknowledges(data.activity,body.activity))
          throw new Error('Missing or mismatched daily activity in the save response.');
      }
      trackBook(data);
      return data;
    }
  }else if(path==='backup'){
    const {entries,projects,dayDrafts}=data;
    if(isList(entries) && entries.every(isEntry) && isList(projects) && projects.every(isProject) &&
      isList(dayDrafts) && dayDrafts.every(isDayDraft))return {entries,projects,dayDrafts};
  }else if(path==='day-drafts'){
    if(isList(data.dayDrafts) && data.dayDrafts.every(isDayDraft))return {dayDrafts:data.dayDrafts};
  }else if(path.endsWith('/chapters')){
    if(isList(data.chapters) && data.chapters.every(isDatedChapter))return {chapters:data.chapters};
  }else if(path.endsWith('/revisions/list')){
    if(isList(data.versions) && data.versions.every((v): v is Version=>isRecord(v) && version(v)))
      return {versions:data.versions};
  }else if(path.startsWith('entries')){
    if(isList(data.entries) && data.entries.every(isEntry))return {entries:data.entries};
  }else if(path.startsWith('projects')){
    if(isList(data.projects) && data.projects.every(isProject))return {projects:data.projects};
  }
  throw new Error('Invalid response from Wordhoard for '+path+'.');
}
export class UnconfirmedImport extends Error {}
export async function importWriting(data: ImportRequest,progress: (batch: number,total: number)=>void){
  const batches=importBatches(data);
  const id=crypto.randomUUID();
  const totals={imported:0,skipped:0,projectsImported:0,projectsSkipped:0,dayDraftsImported:0,dayDraftsSkipped:0};
  for(const [index,batch] of batches.entries()){
    progress(index+1,batches.length);
    let result;
    try{
      result=await api('import','POST',batches.length===1?batch:
        {...batch,batch:{id,index,total:batches.length}});
    }catch(error){
      if(index===batches.length-1 && !(error instanceof SaveError))
        throw new UnconfirmedImport('Couldn’t confirm the import.',{cause:error});
      throw error;
    }
    totals.imported+=result.imported;
    totals.skipped+=result.skipped;
    totals.projectsImported+=result.projectsImported;
    totals.projectsSkipped+=result.projectsSkipped;
    totals.dayDraftsImported+=result.dayDraftsImported??0;
    totals.dayDraftsSkipped+=result.dayDraftsSkipped??0;
  }
  return totals;
}
// Check the normalized upload against a fresh read, including titles, chapter
// order, credit and dated text. A matching key alone can belong to another tab.
export async function checkImport(data: ImportRequest){
  await loadAll();
  const matching:string[]=[], conflicts:string[]=[], missing:string[]=[];
  function check(label:string,present:boolean,same:boolean){
    if(!present)missing.push(label);
    else if(!same)conflicts.push(label);
    else matching.push(label);
  }
  for(const {plainText,...day} of data.entries){
    const saved=entries.get(day.date);
    check(day.date,!!saved && (placeholder(day) || !placeholder(saved)),matches(day,saved));
  }
  for(const book of data.projects){
    const saved=projects.get(book.id);
    check(book.title,!!saved,matches(book,saved));
  }
  if(data.dayDrafts?.length){
    const key=(d: DayDraft)=>d.date+'/'+d.projectId+'/'+d.chapterId;
    // Early Mac drafts also stored chapter counters. Compare the supported
    // draft fields on both sides, including the full text and timestamp.
    const fields=({date,projectId,chapterId,projectTitle,title,text,updatedAt}: DayDraft)=>
      ({date,projectId,chapterId,projectTitle,title,text,updatedAt});
    const drafts=new Map((await api('day-drafts')).dayDrafts.map(d=>[key(d),d]));
    for(const draft of data.dayDrafts){
      const saved=drafts.get(key(draft));
      check([draft.date,draft.projectTitle,draft.title].join(' · '),!!saved,!!saved && sameValue(fields(draft),fields(saved)));
    }
  }
  return {matching,conflicts,missing};
}
async function readAll(){
  const protocol=globalThis.location?.protocol;
  if(!journalId && (protocol==='http:' || protocol==='wordhoard:')){
    await verifyJournal();
    if(apiKey)try{sessionStorage.setItem('ink:launch',apiKey);}catch{}
  }
  const [days,books,prefs]=await Promise.all([api('entries'),api('projects'),api('settings')]);
  return ()=>{
    goal=prefs.goal||750;
    entries.clear(); projects.clear(); savedText.clear();
    days.entries.forEach(e=>entries.set(e.date,e));
    books.projects.forEach(p=>{projects.set(p.id,p);trackBook(p);});
    return prefs;
  };
}
export async function loadAll(){
  const publish=await readAll();
  return publish();
}
export function entryFor(date=iso()){
  let entry=entries.get(date);
  if(!entry) {
    entry={...blankEntry(date),goal};
    entries.set(date,entry);
  }
  // Keep reads used for backup and import comparisons faithful to disk.
  // Seed only the day the writer is opening, before its first edit.
  if(date===iso() && entry.entered===undefined)migrateCredit(entry,projects.values());
  return entry;
}
let changingGoal: Promise<void> | undefined;
export async function setGoal(n: number,day=iso()) {
  if(dirty() || changingGoal)throw Error('Save the current document before changing the goal.');
  changingGoal=saveGoal(n,entryFor(day));
  try{await changingGoal;}finally{changingGoal=undefined;}
}
function applyGoal(entry: Entry,n: number){
  if(entry.goal===n)return;
  // The old timestamp measured a different target. A recorded peak can
  // still earn the new goal, but can't say exactly when it was crossed.
  entry.goal=n;
  entry.completedAt=entry.timeTo750Ms=null;
  delete entry.breaksAtGoal;
}
async function saveGoal(n: number,live: Entry){
  const {date,revision}=live, change=n!==live.goal;
  let saved;
  try{
    ({entry:saved}=await api('settings','PUT',{goal:n,date,revision}));
  }catch(error){
    // The first reply may have been lost. Confirm both halves on retry.
    const current=error instanceof SaveError && error.conflict?.entry;
    const expected={...live};
    applyGoal(expected,n);
    if(!revision || !current || !matches(expected,current) || (await api('settings')).goal!==n)throw error;
    saved=current;
  }
  if(saved && (saved.revision!==revision+Number(change) ||
      (change && (saved.completedAt!=null || saved.timeTo750Ms!=null || saved.breaksAtGoal!=null))))
    throw Error('Couldn’t confirm today’s goal.');
  goal=n;
  applyGoal(live,n);
  if(saved)stamp(live,saved);
  if(pending)cache(true);
}
// A pending operation keeps live object references. Each request serializes at
// send time. Only copy revision metadata back, never replace newer editor text.
export interface Pending {
  project: Project | null
  entry: Entry | null
  editedChapter: string | null
  editedChapters?: string[]
  staged?: boolean
}
interface Recovery extends Pending { when: number, key: string, retained: boolean }
interface Attempt { live: Pending, sent: Pending }
let pending: Pending | null=null, writing: Promise<boolean> | null=null;
// The editor can cross midnight while a save is still in flight. Freeze the
// old prose for its dated draft, retaining live references for revision stamps.
const earlierDays: (Attempt & {key:string})[]=[];
export function endWritingDay(){
  if(!pending)return;
  cache(true);
  earlierDays.push({live:pending,sent:structuredClone(pending),key:draftKey});
  pending=null;
  draftKey=newDraftKey();
  lastCache=0;
}
// If a reply goes missing, retry that exact revision and body first, even
// across several outages. Newer edits stay queued in the live references.
let unconfirmed: Attempt | null=null, retryPending=false;
let debounce: number | undefined, retry: number | undefined, deadline: number | undefined;
let failed: (Error & {conflict?: Conflict | null}) | null=null;
export const dirty=()=>!!pending || !!earlierDays.length;
export const problem=()=>failed;
const notify=()=>window.dispatchEvent(new Event('savestate'));
const newDraftKey=()=>'draft-'+crypto.randomUUID();
let draftKey=newDraftKey();
export function keepDictation(entry:Entry){
  return remember(newDraftKey(),{entry,when:Date.now(),journalId,retained:true});
}
// Each live draft holds its own Web Lock, including an unsaved previous
// day. The browser releases it even when the tab exits without pagehide.
const heldDrafts=new Map<string,()=>void>();
function holdDraft(key:string){
  if(heldDrafts.has(key))return;
  if(!navigator.locks){
    // Older browsers can still answer a liveness check from Settings.
    if(window.BroadcastChannel)try{
      const channel=new window.BroadcastChannel('ink:'+key);
      channel.onmessage=({data})=>{if(data==='check')channel.postMessage('open');};
      heldDrafts.set(key,()=>channel.close());
    }catch{}
    return;
  }
  const lifetime=new Promise<void>(release=>heldDrafts.set(key,release));
  navigator.locks.request('ink:'+key,()=>lifetime).catch(()=>heldDrafts.delete(key));
}
function releaseDraft(key:string){
  heldDrafts.get(key)?.();
  heldDrafts.delete(key);
}
function removeDraft(key: string){
  releaseDraft(key);
  try{localStorage.removeItem('ink:'+key);}catch{}
}
const CACHE_INTERVAL=900;
let cacheTimer: number | undefined, lastCache=0;
function largeBook(project: Project) {
  let chars=0;
  return project.chapters.some(c=>(chars+=c.text.length)>=65536);
}
function cache(immediate=false) {
  const now=Date.now(), book=pending?.project;
  const wait=CACHE_INTERVAL-(now-lastCache);
  if(!immediate && book && wait>0 && largeBook(book)) {
    cacheTimer??=setTimeout(()=>cache(true),wait);
    return;
  }
  clearTimeout(cacheTimer);
  cacheTimer=undefined;
  if(!pending) {
    lastCache=0;
    removeDraft(draftKey);
    return;
  }
  lastCache=now;
  holdDraft(draftKey);
  const draft={...pending,when:now,journalId};
  if(remember(draftKey,draft) || !book)return;

  // If the whole manuscript exceeds the browser quota, retain all changed
  // chapters plus their order, headings, credit and the associated daily entry.
  // Never truncate the live draft, even when storage is entirely unavailable.
  const baseline=savedText.get(book.id);
  if(!baseline)return;
  const chapters=book.chapters.map(({text,...chapter})=>
    baseline.get(chapter.id)===text?chapter:{...chapter,text});
  remember(draftKey,{...draft,compact:true,project:{...book,chapters}});
}
function cacheAndFlush(){
  if(!dirty())return;
  cache(true);
  if(!pending?.staged)return flush();
}
// A server round trip may reorder object keys. Compare every saved field except
// the two stamps the server assigns, including headings, credits and activity.
function sameValue(a: unknown,b: unknown): boolean {
  if(a===b)return true;
  if(isList(a))return isList(b) && a.length===b.length && a.every((v,i)=>sameValue(v,b[i]));
  if(!isRecord(a) || !isRecord(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length &&
    keys.every(k=>Object.hasOwn(b,k) && sameValue(a[k],b[k]));
}
const content=({revision,updatedAt,...fields}: Entry | Project)=>fields;
function matches<T extends Entry | Project>(local: T | null,saved?: T | null) {
  return !local || (!!saved && sameValue(content(local),content(saved)));
}
export function drafts() {
  try {
    const list: Recovery[]=[];
    for(const k of Object.keys(localStorage)) if(k.startsWith('ink:draft-')&&k!=='ink:'+draftKey) {
      if(earlierDays.some(day=>'ink:'+day.key===k))continue;
      const d=read(k.slice(4));
      if(!isRecord(d) || !integer(d.when) || (d.journalId!==undefined && d.journalId!==journalId))continue;
      const p=d.project??null, e=d.entry??null;
      if(d.compact && isRecord(p) && isString(p.id) && isList(p.chapters)) {
        const base=savedText.get(p.id);
        for(const c of p.chapters) if(isRecord(c) && isString(c.id))c.text??=base?.get(c.id)??'';
      }
      if((p!==null && !isProject(p)) || (e!==null && !isEntry(e)) || (!p && !e))continue;
      const book=p && projects.get(p.id), day=e && entries.get(e.date);
      if(d.retained || !matches(p,book) || !matches(e,day))list.push({project:p,entry:e,key:k,when:d.when,retained:d.retained===true,
        editedChapter:isString(d.editedChapter)?d.editedChapter:null});
      // Only clear an acknowledged draft after its writer has gone away.
      else if((!p || book && book.revision>p.revision) && (!e || day && day.revision>e.revision))
        void removeUnused(k,d.when);
    }
    return list;
  }catch{return []}
}
// A download can be cancelled. Keep a complete, independent copy under
// each existing draft key so even a full storage quota needn't fit it twice.
export async function reopenSaved(discard=false){
  const publish=await readAll();
  if(!discard){
    const keep=(key:string,draft:Pending)=>remember(key,{...draft,when:Date.now(),journalId,retained:true});
    if((pending && !keep(draftKey,pending)) || earlierDays.some(day=>!keep(day.key,day.sent)))return false;
    for(const key of heldDrafts.keys())releaseDraft(key);
    earlierDays.length=0;
    draftKey=newDraftKey();
  }
  publish();
  discardLocal();
  return true;
}
async function removeUnused(key:string,when:number){
  function remove(){
    const stored=read(key.slice(4));
    if(!isRecord(stored) || stored.when!==when)return false;
    localStorage.removeItem(key);
    return true;
  }
  try{
    if(navigator.locks)return await navigator.locks.request(key,{ifAvailable:true},lock=>!!lock && remove());
    if(window.BroadcastChannel){
      const channel=new window.BroadcastChannel(key);
      try{
        const active=await new Promise<boolean>(resolve=>{
          const timer=setTimeout(()=>resolve(false),300);
          channel.onmessage=({data})=>{if(data==='open'){clearTimeout(timer);resolve(true);}};
          channel.postMessage('check');
        });
        if(active)return false;
      }finally{channel.close();}
    }
    return remove();
  }catch{return false;}
}
export async function discardDraft(key:string){
  const draft=drafts().find(d=>d.key===key);
  return !!draft && removeUnused(key,draft.when);
}
export function canMark(project: Project | null,entry: Entry | null,editedChapter?: string | null) {
  // A goal save can be in flight as the writer starts a manuscript edit.
  // Keep the same entry reference so the first acknowledgement stamps it.
  return !pending || (!pending.staged && (!pending.project || pending.project===project) &&
    (!pending.entry || !entry || pending.entry===entry) &&
    (!pending.editedChapter || !editedChapter || pending.editedChapter===editedChapter));
}
export function mark(project: Project | null,entry: Entry | null=null,editedChapter: string | null=null) {
  if(!canMark(project,entry,editedChapter))throw new Error('Save the current document before switching.');
  if(editedChapter && (!entry || !project?.chapters.some(c=>c.id===editedChapter)))
    throw new Error('Chapter edits require a manuscript and daily activity.');
  pending={project,entry:entry||pending?.entry||null,editedChapter:editedChapter||pending?.editedChapter||null};
  if(!canReopen())failed=null;
  cache();
  clearTimeout(debounce);
  debounce=setTimeout(flush,450);
  deadline??=setTimeout(flush,2800);
  notify();
}
// A chapter operation can finish on a timer or at Quit. Its callback stays
// separate from the serializable draft and the frozen copy used for retries.
interface ChapterResult { finish(error?: SaveError):void, deleting:boolean }
let chapterResult: ChapterResult | undefined;
// Dialog edits use the same retry and recovery path, but only replace the
// displayed objects after confirmation. The staged copy owns its generated IDs.
export function stage(document: Project | Entry, activity?: Entry, editedChapters?: string[], result?: ChapterResult) {
  if(dirty())throw new Error('Save the current document before switching.');
  chapterResult=result;
  pending={staged:true,editedChapter:null,project:'chapters' in document?document:null,
    entry:'date' in document?document:activity??null,editedChapters};
  cache(true);
  notify();
}
export function rejected(){
  return failed instanceof SaveError && (failed.status===400 || failed.status===413);
}
export function canReopen(){
  // A rejected draft from yesterday is no longer in the editor to correct.
  return !!failed?.conflict || (!!earlierDays.length && rejected());
}
export function pendingDrafts(){
  const list=earlierDays.map(day=>day.sent);
  if(pending)list.push(pending);
  return list;
}
function stamp(target: Version,from: Version){target.revision=from.revision;target.updatedAt=from.updatedAt;}
export async function flush(recheck=false): Promise<boolean> {
  // A queued edit to today's writing must use the goal transaction's revision.
  if(changingGoal)try{await changingGoal;}catch{if(!dirty())return false;}
  if(writing)return writing;
  if(!dirty())return true;
  if(canReopen() && !recheck)return false;
  clearTimeout(retry);
  writing=(async()=>{
    let retriedGoal=false;
    while(dirty()) {
      clearTimeout(debounce);clearTimeout(deadline);deadline=undefined;
      const attempt: Attempt | null=unconfirmed??earlierDays[0]??(pending && {live:pending,sent:structuredClone(pending)});
      if(!attempt)break;
      const {live,sent}=attempt;
      const {project,entry,editedChapter,editedChapters}=sent;
      const wasDifferent=differentJournal;
      try{
        // A restarted HTTP server may own the same port. The private scheme
        // stays in process and checks the ID against SQLite on every write.
        if(retryPending && globalThis.location?.protocol==='http:')await verifyJournal();
        retryPending=false;
        if(project) {
          const payload: ProjectUpdate=entry?{...project,activity:entry}:project;
          if(editedChapter)payload.editedChapter=editedChapter;
          if(editedChapters)payload.editedChapters=editedChapters;
          const saved=await api(`projects/${project.id}`,'PUT',payload);
          if(live.staged){
            const {activity,...book}=saved;
            if(!matches(project,book) || !matches(entry,activity))throw Error('Couldn’t confirm the manuscript contents.');
          }
          if(live.entry && saved.activity)stamp(live.entry,saved.activity);
          if(live.project)stamp(live.project,saved);
        } else if(entry && live.entry)stamp(live.entry,await api(`entries/${entry.date}`,'PUT',entry));
      }catch(error) {
        if(error instanceof SaveError && error.currentGoal!==undefined && live.entry){
          // Neither half was written. Rebuild from the live draft so edits
          // made while waiting also use the newly confirmed goal.
          unconfirmed=null;
          goal=error.currentGoal;
          applyGoal(live.entry,goal);
          const first=earlierDays[0];
          if(first?.live.entry===live.entry && first.sent.entry)applyGoal(first.sent.entry,goal);
          const original=entries.get(live.entry.date);
          if(original && !original.revision && original!==live.entry)applyGoal(original,goal);
          cache(true);
          window.dispatchEvent(new Event('goalupdated'));
          if(!retriedGoal){retriedGoal=true;continue;}
        }
        // A retry can get a 409 after the server committed but the reply was
        // lost. Check both halves of the original transaction, never live text.
        const current=error instanceof SaveError && error.conflict;
        if(!current || !matches(project,current.project) || !matches(entry,current.entry)) {
          // A refused deletion leaves the original chapter in place.
          // Keep other conflicts, including newly written chapter titles.
          if(chapterResult && error instanceof SaveError &&
             ([400,404,413,415,422].includes(error.status) || (current && chapterResult.deleting))){
            const result=chapterResult;
            discardLocal();
            result.finish(error);
            return false;
          }
          // A transient rejection (e.g. an expired launch key) says
          // nothing about a previous attempt. Invalid bodies can be corrected.
          if(!(error instanceof SaveError))unconfirmed=attempt;
          else if(current || error.status===400 || error.status===413)unconfirmed=null;
          retryPending=true;
          failed=error instanceof Error?error:new Error(String(error));
          cache(true);
          if(differentJournal && !wasDifferent)window.dispatchEvent(new Event('differentjournal'));
          if(!canReopen() && (!live.staged || chapterResult) && !(error instanceof SaveError && error.currentGoal))retry=setTimeout(flush,6000);
          return false;
        }
        if(live.project && current.project){stamp(live.project,current.project);trackBook(current.project);}
        if(live.entry && current.entry)stamp(live.entry,current.entry);
      }
      unconfirmed=null;
      retriedGoal=false;
      if(live.staged){
        if(live.project)projects.set(live.project.id,live.project);
        if(live.entry)entries.set(live.entry.date,live.entry);
      }
      if(pending===live)pending=null;
      const first=earlierDays[0];
      if(first?.live===live){
        earlierDays.shift();
        removeDraft(first.key);
      }
      // A prior save may have advanced the revision of a frozen document.
      const next=earlierDays[0];
      if(next?.sent.project && next.live.project)stamp(next.sent.project,next.live.project);
      if(next?.sent.entry && next.live.entry)stamp(next.sent.entry,next.live.entry);
      failed=null;
      cache();
      if(chapterResult){
        const result=chapterResult;
        chapterResult=undefined;
        result.finish();
      }
    }
    return true;
  })().finally(()=>{writing=null;notify()});
  return writing;
}
export function discardLocal(){
  clearTimeout(retry);clearTimeout(debounce);clearTimeout(deadline);
  chapterResult=undefined;
  for(const day of earlierDays.splice(0))removeDraft(day.key);
  deadline=undefined;pending=null;unconfirmed=null;retryPending=false;failed=null;cache();
}
export function unsaved(){return pending??earlierDays[0]?.sent??null;}
window.addEventListener('beforeunload',event=>{
  if(dirty()){cacheAndFlush();event.preventDefault();event.returnValue=true;}
});
window.addEventListener('pagehide',cacheAndFlush);
document.addEventListener('visibilitychange',()=>{if(document.hidden)cacheAndFlush()});
