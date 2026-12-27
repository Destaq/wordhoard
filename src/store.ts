import {isRecord,isList,uuid,isProjectTarget,isCast,isSplit,projectLook,hasValidSplits,validDraftCounts,validLegacyOrigins} from './types.ts';
import type {
  Backup, BadgeRecords, Chapter, ChaptersResponse, Conflict, Credit, DatedChapter, DayDraft, DraftsResponse, Earned,
  EntriesResponse, Entry, ImportBatch, ImportRequest, ImportResponse, Project, ProjectsResponse,
  ProjectUpdate, SavedProject, Settings, TextRanges, Version
} from './types.ts';
import {beginEdit,blankEntry,closeDay,closeEntry,done,forgetProgress,holdingProgress,joinDay,migrateCredit,placeholder,projectSize,writingToday} from './journal.ts';
import {rangeKeys,uniform,validTokens,validRanges,validOrigins,validSources,validIds,validWordSet} from './origins.ts';
import {remember,read} from './ui.ts';
import {fitWriting,pageLimit,requestLimit} from './credit-size.ts';
import {host,journalDevice} from './host.ts';
import {hasFiles,keepFile,readFiles,removeFile} from './recovery-files.ts';
import {settlePairs,typedSince,type Applied,type FailedWork, type MergedWork,type Work} from './sync-work.ts';
import {nameOf,type Pair} from './records.ts';
import {validManuscripts,chapterFields,importBatches,readRemovedChapters,validClipboard,validDraftContent,validEarned,validMarks,validTimeline} from './transfer.ts';

export const entries=new Map<string,Entry>(), projects=new Map<string,Project>();
export let goal = 750;
export const earned: Earned = {};

// A fragment stays out of HTTP requests. Session storage scopes the launch
// key to this tab and origin, including the port that cookies would ignore.
function launchKey(){
  if(globalThis.location?.protocol!=='http:')return;
  const key=/^#key=([a-f0-9]{64})$/.exec(location.hash)?.[1];
  if(key)history.replaceState(history.state,'',location.pathname+location.search);
  return key;
}
const initialKey=launchKey();
let apiKey=initialKey;
export let journalId: string | undefined;
export let differentJournal=false, expired=false;
if(!initialKey && globalThis.location?.protocol==='http:'){
  try{apiKey=sessionStorage.getItem('ink:launch')??undefined;}catch{}
}

// Keep the key across a reload.
function persistLaunchKey(){
  if(!apiKey || !journalId)return false;
  try{
    sessionStorage.setItem('ink:launch',apiKey);
    return sessionStorage.getItem('ink:launch')===apiKey;
  }catch{return false;}
}

function mismatch(){
  differentJournal=true;
  return new SaveError(403,'This is a different journal');
}
export function journalHeaders(key=apiKey,health=false){
  const headers:Record<string,string>={};
  if(key)headers['X-Wordhoard-Key']=key;
  // The server checks again inside each transaction, covering a switch after health.
  if(journalId && !health)headers['X-Wordhoard-Journal']=journalId;
  return headers;
}
// The editor replaces runs and word sets as a unit. Share them between
// retries, and cache their JSON by identity. Mutable titles, order, credit
// and other metadata are still frozen separately for each request.
const encodedWords=new WeakMap<object,string>();
function wordSetJSON(words:object){
  let saved=encodedWords.get(words);
  if(saved===undefined)encodedWords.set(words,saved=JSON.stringify(words));
  return saved;
}
const encodedChapters=new WeakMap<object,{text:string,ids:unknown,sources:unknown,tokens:unknown,json:string}>();
function manuscriptJSON(body:unknown){
  if(!isRecord(body) || !isList(body.chapters))return JSON.stringify(body);
  const {chapters,bank,...fields}=body;
  const rows=chapters.map(c=>{
    if(!isRecord(c) || !isList(c.origins) || typeof c.text!=='string')return JSON.stringify(c);
    const {text,origins,ids,sources,tokens,...metadata}=c;
    let source=encodedChapters.get(origins);
    if(!source || source.text!==text || source.ids!==ids || source.sources!==sources || source.tokens!==tokens){
      source={text,ids,sources,tokens,json:JSON.stringify({text,origins,ids,sources,tokens})};
      encodedChapters.set(origins,source);
    }
    // Untouched chapters can still carry the previous day's full list
    // of word positions. Keep the small, mutable counters separate.
    let positions='';
    if(isRecord(metadata.credit) && isString(metadata.credit.date) && isRecord(metadata.credit.live)){
      const {live,...counters}=metadata.credit;
      positions=',"credit":'+JSON.stringify(counters).slice(0,-1)+',"live":'+wordSetJSON(live)+'}';
      delete metadata.credit;
    }
    return JSON.stringify(metadata).slice(0,-1)+positions+','+source.json.slice(1);
  });
  let json=JSON.stringify(fields).slice(0,-1);
  if(isRecord(bank))json+=',"bank":'+wordSetJSON(bank);
  return json+',"chapters":['+rows.join(',')+']}';
}

async function request(path:string,method:string,key?:string,body?:unknown){
  const headers=new Headers(journalHeaders(key,path==='health'));
  if(body)headers.set('Content-Type','application/json');
  let writing;
  if(method==='PUT' && body){
    if(path.startsWith('projects/'))writing=fitWriting(body as ProjectUpdate,requestLimit,manuscriptJSON);
    if(path.startsWith('entries/') && !path.endsWith('/close'))writing=fitWriting(body as Entry,pageLimit);
  }
  const response=await fetch('/api/'+path,{method,headers,credentials:'omit',redirect:'error',
    body:writing?.json??JSON.stringify(body),signal:AbortSignal.timeout(path==='sync/apply'?120000:20000)});
  const data: unknown=await response.json().catch(()=>null);
  // Publish the compacted credit just like a store-side repair, only
  // after acknowledgement and without overwriting newer keystrokes.
  if(response.ok && writing && writing.item!==body && isRecord(data))data.settled=true;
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
  if(offer===undefined && key!==apiKey)throw Error('The launch link changed. Try again.');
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
  persistLaunchKey();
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

// Compact recovery can omit unchanged prose along with its ranges and
// split locations. All of them belong to the same version of the text.
type ChapterText = TextRanges & Pick<Chapter,'text'|'origins'|'credit'|'tokens'>;
const savedChapters = new Map<string,Map<string,ChapterText>>();
function copyText(chapter: ChapterText) {
  const copy:ChapterText={text:chapter.text};
  if(chapter.ids)copy.ids=chapter.ids;
  if(chapter.tokens!==undefined)copy.tokens=chapter.tokens;
  if(chapter.credit?.live)copy.credit=chapter.credit;
  if(chapter.sources)copy.sources={...chapter.sources};
  if(chapter.origins!==undefined)copy.origins=chapter.origins;
  for(const key of rangeKeys)if(chapter[key])copy[key]=chapter[key].slice();
  return copy;
}
function trackBook(book: Project) {
  savedChapters.set(book.id,new Map(book.chapters.map(c=>[c.id,copyText(c)])));
}

// Both transports return JSON. Check the wire shapes here before a response
// can replace the live notebook or acknowledge an edit.
type Fields = Record<string,unknown>;
const isString=(v: unknown): v is string => typeof v==='string';
const integer=(v: unknown): v is number => Number.isSafeInteger(v);
const optionalNumber=(v: unknown): v is number | undefined => v===undefined || integer(v);
const optionalCount=(v: unknown,min=0)=>v===undefined || (integer(v) && v>=min && v<=10_000_000);
const optionalRanges=(v: unknown,text: string)=>v===undefined || validRanges(v,text);
const nullableNumber=(v: unknown)=>v===null || integer(v);
const version=(v: Fields)=>integer(v.revision) && integer(v.updatedAt);
// The day as last confirmed on disk, to tell what another window changed.
let savedPage: Entry | undefined;
function acknowledges(saved: Entry | Project,request: unknown) {
  if(!isRecord(request) || !integer(request.revision) || saved.revision!==request.revision+1)return false;
  if('date' in saved)savedPage=saved;
  return 'date' in saved ? saved.date===request.date : saved.id===request.id;
}
function isEntry(v: unknown): v is Entry {
  return isRecord(v) && version(v) && isString(v.date) && isString(v.text) && (v.title===undefined || isString(v.title)) &&
    optionalRanges(v.typed,v.text) && optionalRanges(v.importRanges,v.text) &&
    (v.ids===undefined || validIds(v.ids,v.origins)) &&
    (v.origins===undefined || validOrigins(v.origins,v.text)) && optionalCount(v.floor) &&
    (v.tokens===undefined || validTokens(v.tokens,v.text,v.origins)) &&
    (v.survivors===undefined || validWordSet(v.survivors)) &&
    optionalCount(v.pageWords) && (v.live===undefined || validWordSet(v.live)) &&
    (v.manuscripts===undefined || validManuscripts(v.manuscripts)) &&
    integer(v.goal) && integer(v.projectWords) && optionalNumber(v.projectDeficit) && optionalNumber(v.journalBulk) &&
    optionalCount(v.legacyCredit) && optionalCount(v.entered) && optionalCount(v.projectEntered) && optionalCount(v.projectGrowth,-10_000_000) &&
    optionalCount(v.projectEdits,-10_000_000) && optionalCount(v.journalEdits,-10_000_000) &&
    optionalCount(v.nonWriting) && optionalCount(v.projectNonWriting) && optionalCount(v.badgePeak) &&
    integer(v.activeMs) && optionalNumber(v.badgeActiveMs) && integer(v.breaks) && integer(v.peakWords) &&
    (v.sessionTimeline===undefined || validTimeline(v.sessionTimeline)) &&
    nullableNumber(v.startedAt) && nullableNumber(v.completedAt) && nullableNumber(v.timeTo750Ms) && optionalNumber(v.breaksAtGoal) &&
    validTimeline(v.timeline) && (v.badgeTimeline===undefined || validTimeline(v.badgeTimeline));
}
function isCredit(v: unknown): v is Credit {
  return isRecord(v) && isString(v.date) && integer(v.words) && optionalCount(v.activity) && optionalNumber(v.removed) && optionalNumber(v.pasted) &&
    optionalCount(v.base) && optionalCount(v.baseActivity) && (v.live===undefined || validWordSet(v.live)) &&
    optionalCount(v.entered) && optionalCount(v.growth,-10_000_000) && optionalCount(v.imported) &&
    optionalCount(v.editGrowth,-10_000_000) &&
    optionalCount(v.chapterEntered) && optionalCount(v.chapterGrowth,-10_000_000) &&
    optionalCount(v.nonWriting) && optionalCount(v.pastNonWriting) && optionalCount(v.remainingImport) &&
    optionalCount(v.joinedCuts) && optionalCount(v.joinedRewrites) &&
    optionalCount(v.movedEntered,-10_000_000) && optionalCount(v.movedGrowth,-10_000_000) &&
    optionalNumber(v.cut) && (v.marks===undefined || validMarks(v.marks)) &&
    (v.clipboard===undefined || validClipboard(v.clipboard));
}
function isChapter(v: unknown): v is Chapter {
  return isRecord(v) && isString(v.id) && isString(v.title) && isString(v.text) && optionalNumber(v.written) &&
    (v.ids===undefined || validIds(v.ids,v.origins)) &&
    (v.tokens===undefined || validTokens(v.tokens,v.text,v.origins)) &&
    optionalCount(v.frozen) && (v.origins===undefined || validLegacyOrigins(v.origins) || validOrigins(v.origins,v.text)) &&
    (v.sources===undefined || validSources(v.sources,v.origins)) &&
    optionalRanges(v.typed,v.text) && optionalRanges(v.importRanges,v.text) && optionalRanges(v.writing,v.text) &&
    (v.startedHere===undefined || typeof v.startedHere==='boolean') &&
    (v.firstPaste===undefined || (isRecord(v.firstPaste) && isString(v.firstPaste.date) && integer(v.firstPaste.words))) &&
    (v.split===undefined || isSplit(v.split)) &&
    (v.joinedIds===undefined || (isList(v.joinedIds) && v.joinedIds.every(isString))) &&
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
  return isRecord(v) && version(v) && isString(v.id) && isString(v.title) && (v.kind==='story' || v.kind==='book' || v.kind==='script') &&
    (v.bank===undefined || validWordSet(v.bank)) &&
    (v.legacyFloors===undefined || isRecord(v.legacyFloors) &&
      Object.entries(v.legacyFloors).every(([id,value])=>uuid.test(id) && isCredit(value))) &&
    (v.target===undefined || isProjectTarget(v.target)) && (v.cast===undefined || isCast(v.cast)) &&
    typeof v.archived==='boolean' && optionalCount(v.frozen) && optionalNumber(v.written) && (v.credit===undefined || isCredit(v.credit)) &&
    isList(v.chapters) && v.chapters.every(isChapter) && validRemoved(v.removedChapters,v.chapters);
}
function draftFields(v: unknown): v is DatedChapter {
  return isRecord(v) && isString(v.projectId) && isString(v.projectTitle) && isString(v.chapterId) &&
    isString(v.title) && isString(v.text) && optionalRanges(v.typed,v.text) && integer(v.updatedAt) &&
    (v.ids===undefined || validIds(v.ids,v.origins)) &&
    (v.origins===undefined || validOrigins(v.origins,v.text)) && optionalCount(v.activity) &&
    optionalCount(v.chapterWords) && optionalCount(v.projectWords) && hasValidSplits(v) && validDraftCounts(v);
}
const isDatedChapter=(v: unknown): v is DatedChapter=>draftFields(v) && !!v.chapterId;
const isDayDraft=(v: unknown): v is DayDraft=>draftFields(v) && 'date' in v && isString(v.date) && validDraftContent(v);
function isReport(v: Fields): v is Fields & ImportResponse {
  return integer(v.imported) && integer(v.skipped) && integer(v.projectsImported) && integer(v.projectsSkipped) &&
    optionalNumber(v.dayDraftsImported) && optionalNumber(v.dayDraftsSkipped) && optionalCount(v.badgesImported);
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
  // Waiting won't help with these, so show what does.
  get lasting(){return this.status===500 && /^(journal\.sqlite3 is read-only\.|A newer Wordhoard has changed )/.test(this.message);}
  constructor(status: number,message: string){
    super(message);
    this.status=status;
  }
}
export class BackupDamage extends SaveError {}

interface VersionsResponse { versions: Version[] }
interface SavedGoal { goal: number, entry: Entry | null }
type ApiResponse = EntriesResponse | ProjectsResponse | ChaptersResponse | DraftsResponse | VersionsResponse |
  Settings | SavedGoal | Backup | Entry | SavedProject | ImportResponse | BadgeRecords;

const backupWarnings=new Set<string>();
// The launch key and journal ID belong only on requests to this local API.
async function localRequest(path: string,method: string,body?: unknown){
  if(differentJournal)await verifyJournal();
  const reply=await request(path,method,apiKey,body);
  const {data}=reply;
  if(isRecord(data) && typeof data.backupWarning==='string'){
    // A failed daily snapshot can affect every autosave. Keep its warning
    // separate from the acknowledged document and show it once per session.
    const message=data.backupWarning;
    if(reply.response.ok)delete data.backupWarning;
    if((reply.response.ok || path==='day-drafts') && !backupWarnings.has(message)){
      backupWarnings.add(message);
      window.dispatchEvent(new CustomEvent('backupwarning',{detail:message}));
    }
  }
  return reply;
}

export function api(path: `${'entries' | 'projects'}/${string}/revisions/list`): Promise<VersionsResponse>;
export function api(path: 'entries' | `entries/${string}/revisions${'' | `/${number}`}`): Promise<EntriesResponse>;
export function api(path: 'projects' | `projects/${string}/revisions${'' | `/${number}`}`): Promise<ProjectsResponse>;
export function api(path: `entries/${string}/chapters`): Promise<ChaptersResponse>;
export function api(path: 'day-drafts'): Promise<DraftsResponse>;
export function api(path: 'backup'): Promise<Backup>;
export function api(path: 'settings'): Promise<Settings>;
export function api(path: 'badges', method: 'PUT', body: BadgeRecords): Promise<BadgeRecords>;
export function api(path: 'settings', method: 'PUT', body: Pick<Entry,'goal'|'date'|'revision'>): Promise<SavedGoal>;
export function api(path: `entries/${string}`, method: 'PUT', body: Entry & {saveId?:string}): Promise<Entry & {settled?:boolean}>;
export function api(path: `projects/${string}`, method: 'PUT', body: ProjectUpdate & {saveId?:string}): Promise<SavedProject>;
export function api(path: 'import', method: 'POST', body: ImportBatch): Promise<ImportResponse>;
export async function api(path: string,method='GET',body?: unknown): Promise<ApiResponse> {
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
  const {response,data}=await localRequest(path,method,body);
  if(!response.ok) {
    const message=isRecord(data) && isString(data.error) && data.error;
    if(response.status===500 && message && isRecord(data) && isString(data.backupWarning))
      throw new BackupDamage(response.status,message);
    const error=new SaveError(response.status,message||(response.status===409?'A different version was saved on '+journalDevice()+'.':
      'Wordhoard couldn’t complete the request. Try again.'));
    if(response.status===409){
      if(!isConflict(data,body))throw new Error('Couldn’t confirm the save. Try again.');
      error.conflict=data;
    }else if(response.status===412){
      if(firstGoal===undefined || !isRecord(data) || !integer(data.goal) ||
        data.goal<1 || data.goal>100000 || data.goal===firstGoal)throw Error('Couldn’t confirm the goal. Try again.');
      error.currentGoal=data.goal;
    }
    throw error;
  }
  if(!isRecord(data))throw new Error('Invalid response from Wordhoard.');
  if(path==='badges' && validEarned(data.earned))return {earned:data.earned};
  if(path==='settings' && optionalNumber(data.goal)){
    if(method==='GET'){
      const settings: Settings=data.goal===undefined?{}:{goal:data.goal};
      if(data.earned!==undefined){
        if(!validEarned(data.earned))throw Error('Invalid earned badges.');
        settings.earned=data.earned;
      }
      return settings;
    }
    const {goal,entry}=data;
    if(isRecord(body) && integer(goal) && goal===body.goal){
      if(body.revision===0 && entry===null)return {goal,entry};
      if(body.revision!==0 && isEntry(entry) && entry.date===body.date && (entry.goal===goal || entry.survivors && entry.revision===body.revision) &&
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
      if(data.backfilled===true)draftHistory=undefined;
      trackBook(data);
      return data;
    }
  }else if(path==='backup'){
    const {version,entries,projects,dayDrafts,earned,goal,revisions,projectRevisions}=data;
    if(version===2 && (goal===undefined || (integer(goal) && goal>=1 && goal<=100_000)) &&
      isList(revisions) && revisions.every(isEntry) && isList(projectRevisions) && projectRevisions.every(isProject) &&
      isList(entries) && entries.every(isEntry) && isList(projects) && projects.every(isProject) &&
      isList(dayDrafts) && dayDrafts.every(isDayDraft) && (earned===undefined || validEarned(earned)))
      return {version,entries,projects,dayDrafts,revisions,projectRevisions,...(goal && {goal}),...(earned && {earned})};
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
  let badgesImported:number|undefined;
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
    if(result.badgesImported!==undefined)badgesImported=result.badgesImported;
  }
  return {...totals,...(badgesImported!==undefined && {badgesImported})};
}
// Check the normalized upload against a fresh read, including titles, chapter
// order, credit and dated text. A matching key alone can belong to another tab.
export async function checkImport(data: ImportRequest,priorBadges=new Set(Object.keys(earned)),badgesImported?:number){
  const prefs=await loadAll();
  const matching:string[]=[], conflicts:string[]=[], missing:string[]=[];
  function check(label:string,present:boolean,same:boolean){
    if(!present)missing.push(label);
    else if(!same)conflicts.push(label);
    else matching.push(label);
  }
  for(const {plainText,...day} of data.entries){
    migrateCredit(day,[]);
    const saved=entries.get(day.date);
    // Restoring the last open day after midnight adds its closing
    // snapshot. Verify the exact membership against the uploaded text.
    if(saved?.survivors && !day.survivors)closeEntry(day,data.projects);
    check(day.date,!!saved && (data.version===2 || placeholder(day) || !placeholder(saved)),matches(day,saved));
  }
  for(const original of data.projects){
    const book=structuredClone(original);
    migrateCredit(undefined,[book]);
    const saved=projects.get(book.id);
    if(book.credit && entries.get(book.credit.date)?.survivors && !sameValue(book.bank,saved?.bank))
      closeDay(book);
    check(book.title,!!saved,matches(book,saved));
  }
  // One fresh snapshot checks all archived bodies, even across a large restore.
  // An unrelated damaged row can prevent a complete history read even
  // after the transaction committed and loadAll confirmed the current text.
  let unverified:string|undefined;
  function damaged(error:unknown){
    if(!(error instanceof BackupDamage))throw error;
    unverified=error.message;
  }
  const snapshot=data.revisions?.length || data.projectRevisions?.length?await api('backup').catch(damaged):undefined;
  if(snapshot){
    const key=(doc:Entry|Project)=>('date' in doc?doc.date:doc.id)+'/'+doc.revision;
    const versions=new Map([...snapshot.revisions,...snapshot.projectRevisions].map(doc=>[key(doc),doc]));
    for(const doc of [...(data.revisions??[]),...(data.projectRevisions??[])]){
      const saved=versions.get(key(doc));
      check(('date' in doc?doc.date:doc.title)+' · version '+doc.revision,!!saved,sameValue(doc,saved));
    }
  }
  if(data.goal!==undefined){
    if(prefs.goal===undefined)missing.push('Daily goal');
    else if(data.goal===prefs.goal)matching.push('Daily goal');
  }
  const history=snapshot || (data.dayDrafts?.length?await api('day-drafts').catch(damaged):undefined);
  if(history && data.dayDrafts?.length){
    const key=(d: DayDraft)=>d.date+'/'+d.projectId+'/'+d.chapterId;
    // Early Mac drafts also stored chapter counters. Compare the supported
    // draft fields on both sides, including the full text and timestamp.
    const fields=['date','projectId','chapterId','projectTitle','title','text','updatedAt','projectWords',...chapterFields] as const;
    const drafts=new Map(history.dayDrafts.map(d=>[key(d),d]));
    for(const draft of data.dayDrafts){
      const saved=drafts.get(key(draft));
      check([draft.date,draft.projectTitle,draft.title].join(' · '),!!saved,!!saved && fields.every(k=>sameValue(draft[k],saved[k])));
    }
  }
  let verified=0, existing=0;
  for(const [key,date] of Object.entries(data.earned??{})){
    const label='Badge · '+key;
    if(!prefs.earned || !Object.hasOwn(prefs.earned,key)){missing.push(label);continue;}
    matching.push(label);
    verified++;
    if(priorBadges.has(key) || prefs.earned[key]!==date)existing++;
  }
  // Only the transaction sees concurrent awards with the very same date.
  // After a lost reply fall back to the names and dates we can verify.
  const restored=badgesImported!==undefined && badgesImported<=verified?badgesImported:verified-existing;
  return {matching,conflicts,missing,...(unverified && {unverified}),...(verified && {badges:{restored,retained:verified-restored}}),
    ...(data.goal!==undefined && prefs.goal!==data.goal && {keptGoal:prefs.goal})};
}
export async function saveEarned(additions:Earned){
  const saved=await api('badges','PUT',{earned:additions});
  if(Object.keys(additions).some(key=>!Object.hasOwn(saved.earned,key)))throw Error('Missing earned badges.');
  Object.assign(earned,saved.earned);
}
// Save status describes the live editor. This event carries the separate
// request snapshot that actually reached disk, including intermediate saves.
export class SavedRevision extends Event {
  readonly entry: Entry | null;
  readonly project: Project | null;
  constructor(entry:Entry | null,project:Project | null){
    super('savedrevision');
    this.entry=entry;
    this.project=project;
  }
}
// Past days are immutable between journal loads. The badge worker overlays
// fresh chapter credit and prose from the current books after each save.
let draftHistory:{today:string,drafts:Promise<DayDraft[]>}|undefined;
export function badgeDrafts(today:string){
  if(draftHistory?.today===today)return draftHistory.drafts;
  const drafts=api('day-drafts').then(data=>data.dayDrafts).catch(error=>{
    if(!(error instanceof BackupDamage) && draftHistory?.drafts===drafts)draftHistory=undefined;
    throw error;
  });
  draftHistory={today,drafts};
  return drafts;
}
async function readAll(){
  const protocol=globalThis.location?.protocol;
  if(!journalId && (protocol==='http:' || protocol==='wordhoard:')){
    await verifyJournal();
    persistLaunchKey();
  }
  const [days,books,prefs]=await Promise.all([api('entries'),api('projects'),api('settings')]);
  // Never pick a winner by load order if an older store returns a damaged ID.
  const seen=new Set<string>(),duplicates=new Set<string>();
  for(const {id} of books.projects){
    if(seen.has(id))duplicates.add(id);
    seen.add(id);
  }
  if(duplicates.size){
    books.projects=books.projects.filter(p=>!duplicates.has(p.id));
    window.dispatchEvent(new CustomEvent('backupwarning',{detail:'Some manuscripts share an ID. Wordhoard left them unopened.'}));
  }
  return ()=>{
    goal=prefs.goal||750;
    Object.assign(earned,prefs.earned);
    draftHistory=undefined;
    entries.clear(); projects.clear(); savedChapters.clear();
    days.entries.forEach(e=>{migrateCredit(e,[]);entries.set(e.date,e);});
    savedPage=structuredClone(entries.get(writingToday(entries)));
    migrateCredit(undefined,books.projects);
    books.projects.forEach(p=>{projects.set(p.id,p);trackBook(p);});
    window.dispatchEvent(new Event('journalloaded'));
    return prefs;
  };
}
// Close the saved projection even if the writer leaves the new day
// blank. A pending composition or autosave must reach disk first.
export async function finishDay(entry:Entry){
  if(entry.survivors || entry.tokens===undefined && !Object.keys(entry.manuscripts??{}).some(id=>id!=='legacy'))return;
  closeEntry(entry,projects.values());
  // A queued old-day save carries the closing snapshot with the last
  // keystroke. Never race it with a separate request for the prior text.
  // With other devices the store has the last word on the count.
  if(dirty() && !(host.can.sync && await flush()) || !entry.revision)return;
  const {response,data}=await localRequest('entries/'+entry.date+'/close','PUT',{});
  if(!response.ok || !isRecord(data) || !validWordSet(data.survivors))
    throw Error('Couldn’t confirm the day’s final count. Wordhoard will check again on the next save.');
  entry.survivors=data.survivors;
  if(!isEntry(data.entry) || data.entry.revision!==entry.revision || data.entry.text!==entry.text || pendingDrafts().some(draft=>draft.entry?.date===entry.date))return;
  update(entry,data.entry);
  window.dispatchEvent(new Event('journalloaded'));
}

export async function loadAll(){
  const publish=await readAll();
  return publish();
}
export function entryFor(date=writingToday(entries)){
  let entry=entries.get(date);
  if(!entry) {
    entry={...blankEntry(date),goal};
    entries.set(date,entry);
  }
  if(!entry.origins)migrateCredit(entry,[]);
  return entry;
}
let changingGoal: Promise<void> | undefined;
export async function setGoal(n: number,day=writingToday(entries)) {
  if(dirty() || changingGoal)throw Error('Save the current document before changing the goal.');
  changingGoal=saveGoal(n,entryFor(day));
  try{await changingGoal;}finally{changingGoal=undefined;}
}
function applyGoal(entry: Entry,n: number){
  if(entry.survivors || entry.goal===n)return;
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
  if(saved && !saved.survivors && (saved.revision!==revision+Number(change) ||
      (change && (saved.completedAt!=null || saved.timeTo750Ms!=null || saved.breaksAtGoal!=null))))
    throw Error('Couldn’t confirm today’s goal.');
  goal=n;
  if(saved?.survivors)live.survivors=saved.survivors;
  applyGoal(live,n);
  if(saved){
    stamp(live,saved);
    window.dispatchEvent(new SavedRevision(saved,null));
  }
  if(pending)cache(true);
  notify();
}
// A pending operation keeps live object references. Each request serializes at
// send time. A reply must never replace newer editor text.
export interface Pending {
  project: Project | null
  entry: Entry | null
  editedChapter: string | null
  editedChapters?: string[]
  joinedChapter?: string
  staged?: boolean
  // The whole saved version is about to be replaced. Keep it in history.
  keepPrevious?: boolean
  // The day's own page had unsaved words when a manuscript joined it.
  editedPage?: boolean
}
// A loose draft holds words typed while a chapter was opening, not a version
// of the page. It must never replace one.
export interface Recovery extends Pending {
  when: number, key: string, retained: boolean, loose?: boolean
  // What a manuscript's draft had changed itself (see changes), and the parts
  // already used since. The rest of the draft is only a copy of old saves.
  changed?: string[], used?: string[]
}
interface Attempt { live: Pending, sent: Pending, size?: number, saveId:string, provisional:boolean, pairs?:ReadonlyMap<string,Pair[]> }
// Measure the live chapters while the editor's count cache is still valid.
// Freeze the size with the text so retries and midnight saves agree.
function capture(live: Pending): Attempt {
  // A paragraph kept in two versions may have just one of them left.
  for(const [name,list] of settlePairs(pairs,live.entry,live.project))choosePairs(name,list);
  const size=live.project && live.entry?projectSize(live.project):undefined, sent=frozen(live);
  const names=owed.size?[...sent.project?.chapters.map(nameOf.chapter)??[],...sent.entry?[nameOf.day(sent.entry)]:[]].filter(name=>owed.has(name)):[];
  return {live,sent,size,saveId:crypto.randomUUID(),provisional:!!live.entry && holdingProgress(live.entry),
    ...(names.length && {pairs:new Map(names.map(name=>[name,owed.get(name)??[]]))})};
}
function frozen(live: Pending): Pending {
  const {project,entry,...pending}=live;
  const sent:Pending={...structuredClone(pending),entry:null,project:null};
  if(entry){
    // Like chapter ranges, these are replaced as a unit. Copy only the
    // mutable counters, manuscript shares and timeline for a retry.
    const {origins,ids,live,survivors,...fields}=entry;
    const copy:Entry=structuredClone(fields);
    sent.entry=copy;
    if(origins)copy.origins=origins;
    if(ids)copy.ids=ids;
    if(live)copy.live=live;
    if(survivors)copy.survivors=survivors;
  }
  if(project){
    const {bank,chapters,...metadata}=project;
    const book:Project={...structuredClone(metadata),chapters:chapters.map(c=>{
      const {origins,ids,sources,credit,tokens,...fields}=c;
      const copy:Chapter=structuredClone(fields);
      if(origins!==undefined)copy.origins=origins;
      if(ids)copy.ids=ids;
      if(tokens!==undefined)copy.tokens=tokens;
      if(sources)copy.sources=sources;
      if(credit)copy.credit={...credit};
      return copy;
    })};
    if(bank)book.bank=bank;
    sent.project=book;
  }
  return sent;
}
// Paragraphs that a sync kept in two versions. They stay out of the documents,
// so a save has to carry the ones that changed.
const pairs=new Map<string,Pair[]>(), owed=new Map<string,Pair[]>();
export const pairsOf=(name:string)=>pairs.get(name)??[];
const setPairs=(name:string,list:Pair[])=>{if(list.length)pairs.set(name,list);else pairs.delete(name);};
export function choosePairs(name:string,list:Pair[]){
  setPairs(name,list);
  owed.set(name,list);
}
function withPairs<T extends Entry | Project>(doc:T,left?:ReadonlyMap<string,Pair[]>):T{
  if(!left)return doc;
  if('chapters' in doc)return {...doc,chapters:doc.chapters.map(c=>left.has(nameOf.chapter(c))?{...c,pairs:left.get(nameOf.chapter(c))}:c)};
  return left.has(nameOf.day(doc))?{...doc,pairs:left.get(nameOf.day(doc))}:doc;
}
let pending: Pending | null=null, writing: Promise<boolean> | null=null;
// The editor can cross midnight while a save is still in flight. Freeze the
// old prose for its dated draft, retaining live references for revision stamps.
const earlierDays: (Attempt & {key:string})[]=[];
export function endWritingDay(){
  if(!pending)return;
  cache(true,true);
  earlierDays.push({...capture(pending),key:draftKey});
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
  return keepDraft(newDraftKey(),{entry,project:null,editedChapter:null});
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
  removeFile(key);
  try{localStorage.removeItem('ink:'+key);}catch{}
}
// A draft can hold the whole book, and later writing may change any of it.
// Note which chapters, titles and page this draft changed: only those are lost.
function changes({project,editedChapter,editedPage}: Pending){
  if(!hasFiles || !project)return {};
  const old=projects.get(project.id), texts=savedChapters.get(project.id), titles=new Map(old?.chapters.map(c=>[c.id,c.title]));
  const changed=project.chapters.filter(c=>c.id===editedChapter || texts?.get(c.id)?.text!==c.text).map(c=>c.id);
  for(const c of project.chapters)if(titles.has(c.id) && titles.get(c.id)!==c.title)changed.push('title:'+c.id);
  if(old && old.title!==project.title)changed.push('title');
  if(old && old.chapters.map(c=>c.id).join()!==project.chapters.map(c=>c.id).join())changed.push('order');
  if(editedPage)changed.push('page');
  return {changed};
}
// The clock can be set back between two copies of a draft, so number them. A
// key belongs to one page, which writes its copies in order.
let copies=0;
const nextCopy=()=>hasFiles?{copy:++copies}:{};
const CACHE_INTERVAL=900;
let cacheTimer: number | undefined, lastCache=0;
function largeBook(project: Project) {
  let chars=0;
  return project.chapters.some(c=>(chars+=c.text.length)>=65536);
}
// Retained drafts must stand on their own. Only the active tab's compact
// cache can borrow unchanged chapters from its acknowledged baseline.
function proseOnly(key:string,draft:Pending,when:number,retained=false){
  const {entry,project:book}=draft;
  const saved=!retained && book?savedChapters.get(book.id):undefined;
  const keepText=writing || unconfirmed || earlierDays.length?draft.editedChapter:null;
  const prose={...draft,...changes(draft),when,journalId,compact:true,...(retained && {retained}),
    entry:entry && {date:entry.date,title:entry.title,text:entry.text,revision:entry.revision,updatedAt:entry.updatedAt},
    project:book && {id:book.id,kind:book.kind,title:book.title,archived:book.archived,
      target:isProjectTarget(book.target)?book.target:undefined,cast:isCast(book.cast)?book.cast:undefined,...projectLook(book),
      revision:book.revision,updatedAt:book.updatedAt,chapters:book.chapters.map(({id,title,text})=>
        ({id,title,text:id===keepText || saved?.get(id)?.text!==text?text:undefined}))}};
  if(remember(key,prose))return true;
  if(!prose.project?.target && !prose.project?.cast)return false;
  prose.project.target=prose.project.cast=undefined;
  return remember(key,prose);
}
function keepDraft(key:string,draft:Pending){
  const when=Date.now();
  const kept={...draft,...changes(draft),...nextCopy(),when,journalId,retained:true};
  keepFile(key,()=>JSON.stringify(kept),true);
  return remember(key,kept) || proseOnly(key,kept,when,true);
}
// A chapter whose text and provenance still match the last save can be read
// back from the journal, so a draft only needs its name and place.
function changedChapters(book: Project,baseline: Map<string,ChapterText>,keepText: string | null){
  return book.chapters.map(chapter=>{
    if(chapter.id===keepText)return chapter;
    const saved=baseline.get(chapter.id);
    if(saved?.text!==chapter.text || !sameValue(saved.ids,chapter.ids) ||
        !sameValue(saved.origins,chapter.origins) || !sameValue(saved.sources,chapter.sources) ||
        !sameValue(saved.tokens,chapter.tokens) || !sameValue(saved.credit?.live,chapter.credit?.live) || !rangeKeys.every(key=>sameValue(saved[key],chapter[key])))return chapter;
    const {text,origins,sources,ids,tokens,...metadata}=chapter;
    if(metadata.credit?.live){
      metadata.credit={...metadata.credit};
      delete metadata.credit.live;
    }
    for(const key of rangeKeys)delete metadata[key];
    return metadata;
  });
}
// Undo can match the last acknowledgement while an earlier edit is
// still on its way to disk, or already there with a lost reply.
const inFlight=(draft: Pending)=>writing || unconfirmed || earlierDays.length?draft.editedChapter:null;
function draftFile(){
  if(!pending)return;
  const {project}=pending, draft={...pending,...changes(pending),...nextCopy(),when:Date.now(),journalId}, baseline=project && savedChapters.get(project.id);
  return JSON.stringify(project && baseline?
    {...draft,compact:true,project:{...project,chapters:changedChapters(project,baseline,inFlight(pending))}}:draft);
}
// The app may be about to close, or words just moved here from another draft.
export function keepDraftNow(){
  if(pending)cache(true,true);
}
function cache(immediate=false,leaving=false) {
  // Files keep their own time, so a long book is never more than a second behind.
  if(pending)keepFile(draftKey,draftFile,leaving);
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
  const draft={...pending,...changes(pending),...nextCopy(),when:now,journalId};
  const keepText=inFlight(draft);
  // Local recovery and HTTP autosave serialize the same manuscript. Reuse
  // the immutable runs for both, even when local storage is nearly full.
  try{
    const {project,entry,...fields}=draft;
    const page=entry?fitWriting(entry,pageLimit).json:'null';
    const manuscript=project?fitWriting(project,requestLimit,manuscriptJSON).json:'null';
    const json=JSON.stringify(fields).slice(0,-1)+',"entry":'+page+',"project":'+manuscript+'}';
    localStorage.setItem('ink:'+draftKey,json);
    return;
  }catch{}

  // If the whole manuscript exceeds the browser quota, retain all changed
  // chapters plus their order, headings, credit and the associated daily entry.
  // Never truncate the live draft, even when storage is entirely unavailable.
  const baseline=book && savedChapters.get(book.id);
  if(!book || !baseline)return proseOnly(draftKey,draft,now);
  const chapters=changedChapters(book,baseline,keepText);
  if(!remember(draftKey,{...draft,compact:true,project:{...book,chapters}}))proseOnly(draftKey,draft,now);
}
function cacheAndFlush(){
  if(!dirty())return;
  cache(true,true);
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
const openDay=({survivors,live,...fields}: Entry)=>fields;
function matches<T extends Entry | Project>(local: T | null,saved?: T | null) {
  if(!local)return true;
  if(!saved)return false;
  // The day may have ended since. That alone is nothing to bring back.
  if('date' in local && 'date' in saved && saved.survivors && !local.survivors)return sameValue(content(openDay(local) as Entry),content(openDay(saved) as Entry));
  return sameValue(content(local),content(saved));
}
// Drafts an earlier page left as files. The app has only one page at a time.
let leftFiles=new Map<string,Record<string,unknown>>();
export async function findDraftFiles(){
  if(hasFiles)leftFiles=await readFiles();
}
// The browser's copy and the file are written separately. The newer one wins,
// and either is enough when the other is missing or damaged.
function storedDraft(key:string){
  const local=read(key), file=leftFiles.get(key);
  for(const d of [local,file])if(isRecord(d) && integer(d.copy))copies=Math.max(copies,d.copy);
  if(!isRecord(local) || !integer(local.when))return file?structuredClone(file):local;
  if(!file)return local;
  const newer=integer(file.copy) && integer(local.copy)?file.copy>local.copy:integer(file.when) && file.when>local.when;
  return newer?structuredClone(file):local;
}
// Words typed while another chapter opens. The key is only listed once this
// page has gone away without placing them.
let heldKey:string|undefined;
// A word the keyboard is still composing, or a sentence it is still hearing.
// The page's own text gets it only at the end.
let composedKey:string|undefined;
function looseDraft(text:string,date:string,title:string){
  return {project:null,editedChapter:null,loose:true,entry:{...blankEntry(date),title,text}};
}
export function keepHeld(text:string,date:string,title:string){
  if(text)keepDraft(heldKey??=newDraftKey(),looseDraft(text,date,title));
  else if(heldKey){
    removeDraft(heldKey);
    heldKey=undefined;
  }
}
export function keepComposed(text:string,date:string,title:string){
  if(text)keepDraft(composedKey??=newDraftKey(),looseDraft(text,date,title));
  else if(composedKey){
    removeDraft(composedKey);
    composedKey=undefined;
  }
}
export function keepLoose(text:string,date:string,title:string){
  return keepDraft(newDraftKey(),looseDraft(text,date,title));
}
export function drafts() {
  try {
    const list: Recovery[]=[];
    let names:string[]=[];
    try{names=Object.keys(localStorage);}catch{}
    const keys=new Set([...names,...[...leftFiles.keys()].map(key=>'ink:'+key)]);
    for(const k of keys) if(k.startsWith('ink:draft-')&&k!=='ink:'+draftKey&&k!=='ink:'+heldKey&&k!=='ink:'+composedKey) {
      if(earlierDays.some(day=>'ink:'+day.key===k))continue;
      const d=storedDraft(k.slice(4));
      if(!isRecord(d) || !integer(d.when) || (d.journalId!==undefined && d.journalId!==journalId))continue;
      const {entry,project}=d;
      if(d.compact && isRecord(project) && isString(project.id) && isList(project.chapters)) {
        const base=savedChapters.get(project.id);
        for(const c of project.chapters) if(isRecord(c) && isString(c.id) && c.text==null){
          // Older compact drafts kept ranges even when omitting the text.
          // Another window may have shortened or removed this chapter.
          delete c.origins;
          delete c.sources;
          delete c.ids;
          delete c.tokens;
          for(const key of rangeKeys)delete c[key];
          Object.assign(c,copyText(base?.get(c.id)??{text:''}));
        }
      }
      // Recovery only needs the writer's prose. A damaged run or counter
      // must never hide the journal page or the accompanying manuscript.
      const e=isEntry(entry)?entry:isRecord(entry) && isString(entry.date) && isString(entry.text)?
        {...blankEntry(entry.date),text:entry.text,origins:uniform(entry.text,'pasted'),title:isString(entry.title)?entry.title:'',
          revision:integer(entry.revision)?entry.revision:0,updatedAt:integer(entry.updatedAt)?entry.updatedAt:0}:null;
      let p=isProject(project)?project:null;
      if(!p && isRecord(project) && isList(project.chapters)){
        const {id,title,kind,archived,revision,updatedAt,chapters,target,cast}=project;
        const prose={id,title,kind,archived,revision,updatedAt,...(isProjectTarget(target) && {target}),...(isCast(cast) && {cast}),...projectLook(project),chapters:chapters.map(c=>
          isRecord(c)?{id:c.id,title:c.title,text:c.text}:c)};
        if(isProject(prose))p=prose;
      }
      if(!p && !e)continue;
      // A damaged look must not reach the store, which would drop it.
      if(p){const look=projectLook(p);delete p.sceneBreak;delete p.icon;Object.assign(p,look);}
      const book=p && projects.get(p.id), day=e && entries.get(e.date);
      if(d.retained || !matches(p,book) || !matches(e,day))list.push({project:p,entry:e,key:k,when:d.when,retained:d.retained===true,...(d.loose===true && {loose:true}),
        ...(isList(d.changed) && {changed:d.changed.filter(isString)}),...(isList(d.used) && {used:d.used.filter(isString)}),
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
    if((pending && !keepDraft(draftKey,pending)) || earlierDays.some(day=>!keepDraft(day.key,day.sent)))return false;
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
    const name=key.slice(4), stored=storedDraft(name);
    if(!isRecord(stored) || stored.when!==when)return false;
    try{localStorage.removeItem(key);}catch(error){if(!leftFiles.has(name))throw error;}
    leftFiles.delete(name);
    removeFile(name);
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
// Some of a draft is back in the journal. Keep the rest, and don't offer that
// part again after the writer edits it.
export function usedPart(key:string,part:string){
  const name=key.slice(4), stored=storedDraft(name);
  if(!isRecord(stored))return;
  Object.assign(stored,nextCopy(),{used:[...isList(stored.used)?stored.used:[],part]});
  if(leftFiles.has(name)){
    leftFiles.set(name,stored);
    keepFile(name,()=>JSON.stringify(stored),true);
  }
  try{if(localStorage.getItem(key)!==null)remember(name,stored);}catch{}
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
  const editedPage=hasFiles && project && (pending?.editedPage || pending?.entry && !pending.project);
  pending={project,entry:entry||pending?.entry||null,editedChapter:editedChapter||pending?.editedChapter||null,
    ...(pending?.keepPrevious && {keepPrevious:true}),...(editedPage && {editedPage})};
  cache();
  clearTimeout(debounce);
  debounce=setTimeout(flush,450);
  deadline??=setTimeout(flush,2800);
  notify();
}
// A chapter operation can finish on a timer or at Quit. Its callback stays
// separate from the serializable draft and the frozen copy used for retries.
interface ChapterResult { finish(error?: SaveError):void, deleting:boolean, joinedChapter?:string }
let chapterResult: ChapterResult | undefined;
// Dialog edits use the same retry and recovery path, but only replace the
// displayed objects after confirmation. The staged copy owns its generated IDs.
export function stage(document: Project | Entry, activity?: Entry, editedChapters?: string[], result?: ChapterResult, keepPrevious=result?.deleting) {
  if(dirty())throw new Error('Save the current document before switching.');
  chapterResult=result;
  pending={staged:true,editedChapter:null,project:'chapters' in document?document:null,
    entry:'date' in document?document:activity??null,editedChapters,joinedChapter:result?.joinedChapter,
    ...(keepPrevious && {keepPrevious})};
  cache(true);
  notify();
}
// Autosaves soon push an old version out of history. Call this after an edit
// that replaced much of the text at once.
export function keepPrevious(){
  if(pending)pending.keepPrevious=true;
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
function update(target:Chapter|Entry|Project,source:Chapter|Entry|Project){
  for(const key of Object.keys(target))if(!Object.hasOwn(source,key))Reflect.deleteProperty(target,key);
  Object.assign(target,source);
}
// A stale tab can legitimately save prose with an identity another book
// now owns. Publish the store's projection to badge history and to the live
// editor, keeping both editor references and any newer input intact.
function settledRevision(live:Pending,sent:Pending,book:Project|null,page:Entry|null){
  if(sent.entry && (!page || sent.entry.text!==page.text || sent.entry.title!==page.title) ||
      sent.project && (!book || sent.project.title!==book.title || sent.project.chapters.length!==book.chapters.length ||
        sent.project.chapters.some((c,i)=>{
          const saved=book.chapters[i];
          return c.id!==saved?.id || c.text!==saved.text || c.title!==saved.title;
        })))throw Error('Couldn’t confirm the saved text.');
  const current=matches(sent.entry,live.entry) && matches(sent.project,live.project);
  if(page && sent.entry){
    // The next input mutates the live timeline and manuscript subtotals.
    // Keep those separate from the confirmed revision queued for badges.
    if(current && live.entry)update(live.entry,structuredClone(page));
    update(sent.entry,page);
  }
  if(book && sent.project){
    if(current && live.project){
      const chapters=live.project.chapters;
      // Runs and bank offsets are immutable. Reuse them on settlement so
      // cutting one word doesn't evict the rest of the novel from cache.
      for(const [id,offsets] of Object.entries(live.project.bank??{}))
        if(book.bank && sameValue(book.bank[id],offsets))book.bank[id]=offsets;
      chapters.forEach((c,i)=>{
        const chapter=book.chapters[i];
        if(chapter && !sameValue(c,chapter))update(c,chapter);
      });
      update(live.project,{...book,chapters});
    }
    update(sent.project,book);
  }
  draftHistory=undefined;
  if(current)window.dispatchEvent(new Event('creditsettled'));
}

function stamp(target: Version,from: Version){target.revision=from.revision;target.updatedAt=from.updatedAt;}
export async function flush(recheck=false): Promise<boolean> {
  // A queued edit to today's writing must use the goal transaction's revision.
  if(changingGoal)try{await changingGoal;}catch{if(!dirty())return false;}
  // The words from another device have to be here first, or this save would be stale.
  while(merging)await merging.catch(()=>{});
  if(writing)return writing;
  if(!dirty())return true;
  if(canReopen() && !recheck)return false;
  clearTimeout(retry);
  writing=(async()=>{
    let retriedGoal=false;
    while(dirty()) {
      clearTimeout(debounce);clearTimeout(deadline);deadline=undefined;
      const attempt: Attempt | null=unconfirmed??earlierDays[0]??(pending && capture(pending));
      if(!attempt)break;
      // The app can be killed once the journal has these words but before the
      // page hears of it. An older draft would then look like lost writing.
      if(attempt.live===pending)keepFile(draftKey,draftFile,true);
      const {live,sent}=attempt;
      const {project,entry,editedChapter,editedChapters}=sent;
      const wasDifferent=differentJournal;
      try{
        // A restarted HTTP server may own the same port. The private scheme
        // stays in process and checks the ID against SQLite on every write.
        if(retryPending && globalThis.location?.protocol==='http:')await verifyJournal();
        retryPending=false;
        if(project) {
          const payload: ProjectUpdate={...withPairs(project,attempt.pairs)};
          if(entry)payload.activity=entry;
          if(editedChapter)payload.editedChapter=editedChapter;
          if(editedChapters)payload.editedChapters=editedChapters;
          if(sent.joinedChapter)payload.joinedChapter=sent.joinedChapter;
          if(attempt.size!==undefined)payload.projectSize=attempt.size;
          if(sent.keepPrevious)payload.keepPrevious=true;
          const saved=await api(`projects/${project.id}`,'PUT',{...payload,saveId:attempt.saveId});
          if(live.staged || saved.settled){
            const {activity,backfilled,settled,...book}=saved;
            if(settled)settledRevision(live,sent,book,activity??null);
            else if(!matches(project,book) || !matches(entry,activity))throw Error('Couldn’t confirm the manuscript contents.');
          }
          if(live.entry && saved.activity)stamp(live.entry,saved.activity);
          if(live.project)stamp(live.project,saved);
        } else if(entry && live.entry){
          const saved=await api(`entries/${entry.date}`,'PUT',{...withPairs(entry,attempt.pairs),saveId:attempt.saveId,...(sent.keepPrevious && {keepPrevious:true})});
          if(saved.settled){
            const {settled,...page}=saved;
            settledRevision(live,sent,null,page);
          }
          stamp(live.entry,saved);
        }
      }catch(error) {
        if(error instanceof SaveError && error.currentGoal!==undefined && live.entry){
          // Neither half was written. Rebuild from the live draft so edits
          // made while waiting also use the newly confirmed goal.
          unconfirmed=null;
          goal=error.currentGoal;
          // Staged changes report goal crossings only after a confirmed save.
          const incomplete=!live.staged && !done(live.entry);
          applyGoal(live.entry,goal);
          const first=earlierDays[0];
          if(first?.live.entry===live.entry && first.sent.entry)applyGoal(first.sent.entry,goal);
          const original=entries.get(live.entry.date);
          if(original && !original.revision && original!==live.entry)applyGoal(original,goal);
          cache(true);
          const reached=incomplete && done(live.entry)?live.entry.date:undefined;
          window.dispatchEvent(new CustomEvent('goalupdated',{detail:reached}));
          if(!retriedGoal){retriedGoal=true;continue;}
        }
        // A retry can get a 409 after the server committed but the reply was
        // lost. Check both halves of the original transaction, never live text.
        const current=error instanceof SaveError && error.conflict;
        if(!current || !matches(project,current.project) || !matches(entry,current.entry)) {
          // Another window's journal page or other book is no conflict.
          const day=current && current.entry, page=entry?.revision?savedPage:entry && blankEntry(entry.date);
          if(day && live.entry && page?.date===day.date && page.revision===entry?.revision && (current.project?.revision??0)===(project?.revision??0) &&
             [live.entry,entry].every(e=>joinDay(e,page,day,project?.id))){
            savedPage=day;unconfirmed=null;
            window.dispatchEvent(new Event('creditsettled'));
            continue;
          }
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
        if(live.project && current.project){
          stamp(live.project,current.project);
          trackBook(current.project);
          // A lost acknowledgement may have included a credit backfill.
          draftHistory=undefined;
        }
        if(live.entry && current.entry)stamp(live.entry,current.entry);
      }
      // Structural changes can remove a dated chapter from the cache.
      // Normal typing is covered by the live chapter's dated credit.
      if(project && (live.staged || entry && entry.date!==draftHistory?.today))draftHistory=undefined;
      if(entry && live.entry)stamp(entry,live.entry);
      if(project && live.project)stamp(project,live.project);
      for(const [name,list] of attempt.pairs??[])if((project || name===(entry && nameOf.day(entry))) && owed.get(name)===list)owed.delete(name);
      // The page answers this event by asking whether saving still fails.
      failed=null;
      if(!attempt.provisional)window.dispatchEvent(new SavedRevision(entry,project));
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
      // Whatever was typed meanwhile now follows the version just saved. The
      // file has to say so, or a kill would seem to leave two versions.
      cache(false,true);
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
// ---- What other devices wrote. sync.ts decides when.
let merging: Promise<unknown> | undefined;
export const mergeUnderWay=()=>merging;
export const quiet=()=>!dirty() && !writing && !changingGoal && !merging && !failed && !chapterResult;
/** Undefined when this store knows nothing about sync. */
export async function waitingWork(){
  const {response,data}=await localRequest('sync/work','GET');
  if(response.status===404)return;
  if(!response.ok || !isRecord(data) || !isString(data.id) || !isList(data.items) || !isRecord(data.pairs) || !isList(data.gone))
    throw Error('Couldn’t read what the other devices sent.');
  const work=data as unknown as Work;
  // One that is still on its way to the store is newer here.
  pairs.clear();
  for(const [name,list] of [...Object.entries(work.pairs),...owed])setPairs(name,list);
  return work;
}
/** Some couldn't be merged here. True once the store has put those aside. */
export async function reportFailure(work:FailedWork){
  return (await localRequest('sync/apply','PUT',work)).response.status===422;
}
/** What the store knows about sync. A path under /api/sync, without changing anything. */
export async function syncRead(path:string){
  const {response,data}=await localRequest('sync/'+path,'GET');
  return {status:response.status,data};
}
/** What the writer decided. True once the store has it. */
export const syncAnswer=async(answers:Record<string,string>)=>(await localRequest('sync/apply','PUT',{answers})).response.ok;
export async function syncClose(note:string){
  if(!(await localRequest('sync/notes/'+note,'PUT',{closed:true})).response.ok)throw Error('Couldn’t close it.');
}
/** What is different now, with the text from before. A document that is new here had none. */
export interface Changes { days:Map<string,string>, chapters:Map<string,string>, books:Set<string>, gone:Set<string>, badges:string[] }
export type MergeResult = {changes:Changes, applied:boolean} | {refused:string};
/**
 * Stores a merge. `open` is what the editor writes to. Someone may start to
 * type before the answer comes, so `settled` runs first if its text changed.
 */
export function storeMerge(work:MergedWork,open:Pick<Pending,'entry'|'project'|'editedChapter'>,settled:()=>Promise<unknown>|undefined):Promise<MergeResult>{
  if(!quiet())throw Error('Save the current document first.');
  const before=frozen({...open});
  const run=(async():Promise<MergeResult>=>{
    let reply:Applied|undefined, refused:string|undefined;
    try{
      const {response,data}=await localRequest('sync/apply','PUT',work);
      if(response.ok && isRecord(data) && isList(data.entries) && data.entries.every(isEntry) && isList(data.projects) && data.projects.every(isProject))
        reply=data as unknown as Applied;
      else if(response.status===422 && isRecord(data) && isString(data.reason))refused=data.reason;
    }catch{}
    if(refused)return {refused};
    // Out of date, or the answer was lost. See what the store has.
    const now=reply??await storedChanges(3), {chapter}=openIn(before);
    if(reply)for(const name of new Set([...work.names,...Object.keys(work.pairs)])){if(!owed.has(name))setPairs(name,work.pairs[name]??[]);}
    else await waitingWork();
    const text=chapter?now.projects.find(p=>p.id===before.project?.id)?.chapters.find(c=>c.id===chapter.id)?.text:now.entries.find(e=>e.date===before.entry?.date)?.text;
    if((chapter || !before.project) && text!==(chapter??before.entry)?.text)await settled();
    return {changes:publish(now,before,open),applied:!!reply};
  })();
  merging=run;
  return run.finally(()=>{merging=undefined;notify();});
}
function openIn({entry,project,editedChapter}:Pick<Pending,'entry'|'project'|'editedChapter'>){
  return {entry,project,chapter:project?.chapters.find(c=>c.id===editedChapter)??null};
}
async function storedChanges(tries:number):Promise<Omit<Applied,'names'>>{
  let days,books,settings;
  try{[days,books,settings]=await Promise.all([api('entries'),api('projects'),api('settings')]);}
  catch(error){
    if(tries<2)throw error;
    await new Promise(resolve=>setTimeout(resolve,1000));
    return storedChanges(tries-1);
  }
  // Counts can change without a new revision.
  return {settings:{goal:settings.goal??750,earned:settings.earned??{}},entries:days.entries.filter(e=>{const here=entries.get(e.date);return here?.revision!==e.revision || !matches(e,here);}),
    projects:books.projects.filter(p=>{const here=projects.get(p.id);return here?.revision!==p.revision || !matches(p,here);})};
}
// The editor holds on to the documents it writes in. Put the new version into
// those same objects, and then what was typed in the meantime. Everything
// else looks its documents up, so those are replaced like after a load.
function publish({entries:days,projects:books,settings}:Pick<Applied,'entries'|'projects'|'settings'>,before:Pending,live:Pick<Pending,'entry'|'project'>):Changes{
  const changes:Changes={days:new Map(),chapters:new Map(),books:new Set(),gone:new Set(),badges:[]};
  const old=openIn(before), now=openIn({...live,editedChapter:before.editedChapter});
  const was=(old.chapter??old.entry)?.text??'', is=(now.chapter??now.entry)?.text??'', typed=!!pending && !pending.staged && was!==is;
  if(typed){
    // Take it out first, so it isn't compared with the version from before.
    if(before.entry && !days.some(e=>e.date===before.entry?.date))days=[...days,before.entry];
    if(before.project && !books.some(p=>p.id===before.project?.id))books=[...books,before.project];
  }
  for(const day of days){
    migrateCredit(day,[]);
    const here=entries.get(day.date), known=day.date===before.entry?.date?before.entry:here;
    if(day.text!==(known?.text??'') || (day.title??'')!==(known?.title??''))changes.days.set(day.date,known?.text??'');
    if(here && here===live.entry){update(here,day);forgetProgress(here);}
    else entries.set(day.date,day);
  }
  migrateCredit(undefined,books);
  for(const book of books){
    const here=projects.get(book.id), known=book.id===before.project?.id?before.project:here, chapters=new Map(known?.chapters.map(c=>[c.id,c]));
    if(!known || known.title!==book.title || known.archived!==book.archived || known.kind!==book.kind ||
      known.sceneBreak!==book.sceneBreak || known.icon!==book.icon ||
      known.chapters.map(c=>c.id).join()!==book.chapters.map(c=>c.id).join())changes.books.add(book.id);
    for(const c of book.chapters){
      const own=chapters.get(c.id);
      chapters.delete(c.id);
      if(c.text!==(own?.text??'') || c.title!==(own?.title??''))changes.chapters.set(c.id,own?.text??'');
    }
    for(const id of chapters.keys())changes.gone.add(id);
    trackBook(book);
    if(!here || here!==live.project){projects.set(book.id,book);continue;}
    if(typed && old.chapter && chapters.has(old.chapter.id)){
      // Deleted elsewhere, but someone has just gone on writing it here.
      changes.gone.delete(old.chapter.id);
      book.chapters.splice(before.project?.chapters.findIndex(c=>c.id===old.chapter?.id)??0,0,old.chapter);
      // A chapter that is there can't be in the list of removed ones as well.
      const removed=book.removedChapters?.filter(c=>c.id!==old.chapter?.id);
      if(removed?.length)book.removedChapters=removed;else delete book.removedChapters;
    }
    const mine=new Map(here.chapters.map(c=>[c.id,c]));
    update(here,{...book,chapters:book.chapters.map(chapter=>{
      const own=mine.get(chapter.id);
      if(!own)return chapter;
      if(!sameValue(own,chapter))update(own,chapter);
      return own;
    })});
  }
  if(settings){
    if(integer(settings.goal))goal=settings.goal;
    if(validEarned(settings.earned)){
      changes.badges=Object.keys(settings.earned).filter(key=>!Object.hasOwn(earned,key));
      Object.assign(earned,settings.earned);
    }
  }
  draftHistory=undefined;
  if(typed && live.entry && (!live.project || now.chapter)){
    beginEdit(live.entry,entries);
    typedSince({entry:live.entry,project:live.project,chapter:now.chapter},was,is,Date.now(),0);
    cache(true);
  }
  window.dispatchEvent(new Event('journalloaded'));
  return changes;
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
