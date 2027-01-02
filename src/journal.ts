import type { Chapter, Credit, EditSelection, Entry, OriginKind, OriginRun, Project, RemovedChapter, TimelinePoint, WordSet, WritingCounts } from './types.ts';
import { copiedSource, reclaim, sliceDocument, takeDropped, uniqueSource, type Claim, joinTyping, splitTyping, splitSceneTyping, legacyOrigins, projected, setOrigins, spliceRange, transform, uniform, wordPattern } from './origins.ts';
export {wordConnector, vocabularyWords} from './origins.ts';
import { bodyText } from './prose.ts';
import type { BookBody, ChapterBody, DayBody, Provenance } from './records.ts';
import { linkLabels, listMarkers, literalMarker, renderMarkdown } from './markdown.ts';
import { bookDefinitions, joinChapterText, type Definitions } from './references.ts';

// Calendar math stays in the writer's local time zone, including on DST changes.
export const GOAL = 750;
export const pad = (n: number) => String(n).padStart(2, '0');
export const iso = (d = new Date()) => [String(d.getFullYear()).padStart(4,'0'), pad(d.getMonth()+1), pad(d.getDate())].join('-');
export const dateOf = (day: string) => new Date(day + 'T12:00:00');
export const shift = (day: string, offset: number) => {
  const d = dateOf(day);
  d.setDate(d.getDate() + offset);
  return iso(d);
};
// The date being written, which can be tomorrow's after flying west. A page
// already started there stays open until the local date catches up. Both
// stores apply the same rule before closing earlier days.
export function writingToday(entries: ReadonlyMap<string,Entry>, now = new Date()) {
  const local = iso(now), next = shift(local, 1), page = entries.get(next);
  return page && (page.text || page.title || page.projectWords > 0) ? next : local;
}
export const monthShift = (month: string, offset: number) => {
  const d = dateOf(month + '-01');
  d.setMonth(d.getMonth() + offset);
  return iso(d).slice(0,7);
};
export const daysInMonth = (month: string) => {
  const d = dateOf(month + '-01');
  d.setMonth(d.getMonth()+1,0);
  return d.getDate();
};
// Cache the formatter for long indexes. ISO calendar dates (YYYY-MM or
// YYYY-MM-DD) parse at UTC midnight, independent of changes to the local zone.
export function calendarLabel(locale: string, options: Intl.DateTimeFormatOptions) {
  const formatter=new Intl.DateTimeFormat(locale,{...options,timeZone:'UTC'});
  return (day: string)=>formatter.format(Date.parse(day));
}
export const monthTitle = calendarLabel('en-US', {month:'long',year:'numeric'});
const dayLabel = calendarLabel('en-US', {weekday:'long',month:'long',day:'numeric'});
export function fullDate(day: string) {
  const n = Number(day.slice(-2));
  const suffix = n>10 && n<14 ? 'th' : ['','st','nd','rd'][n%10] || 'th';
  return dayLabel(day) + suffix + ', ' + Number(day.slice(0,4));
}
export const blankEntry = (date: string): Entry => ({
  date, text:'', goal:GOAL, projectWords:0, timeline:[], revision:0, updatedAt:0, activeMs:0, breaks:0, completedAt:null,
  timeTo750Ms:null, startedAt:null, peakWords:0
});
export const plainWords = (text: string): string[] => text.match(wordPattern) || [];
export const words = (text: string, definitions?: Definitions) => plainWords(bodyText(text,definitions));

// Keep Markdown context while isolating hand-written prose. Taking
// substrings can turn a typed link destination into a visible word.
function typedWords(text:string,ranges:number[],definitions?:Definitions){
  if(!ranges.length)return [];
  // Use a letter so mixed words remain one token, then discard them.
  let mask='ʰ';
  while(text.includes(mask))mask+=mask;
  const hide=(s:string)=>s.replace(/[\p{L}\p{M}\p{N}]+/gu,mask);
  let source='', at=0;
  for(let i=0;i<ranges.length;i+=2){
    const from=ranges[i],to=ranges[i+1];
    if(from===undefined || to===undefined)break;
    source+=hide(text.slice(at,from))+text.slice(from,to);
    at=to;
  }
  const refs=text.includes(']:')?bookDefinitions([text],definitions):definitions;
  return words(source+hide(text.slice(at)),refs).filter(token=>!token.includes(mask));
}

// One input checks the goal, records the edit and redraws the totals. Share
// counts for the day and the two chapter versions only during that event.
interface Count {text: string, count: number, body: string, tokens: string[], labels: ReturnType<typeof linkLabels>}
const recentCounts: Count[] = [];
const matchesCount=(item: Count,text: string,definitions?: Definitions)=>item.text===text &&
  item.labels.every(({id,defined})=>defined===!!definitions?.get(id)?.link);
function measure(text: string, definitions?: Definitions) {
  const cached=recentCounts.find(item=>matchesCount(item,text,definitions));
  if (cached) return cached;
  const body=bodyText(text,definitions), tokens=plainWords(body);
  const item={text,count:tokens.length,body,tokens,labels:linkLabels(text,definitions)};
  if (!recentCounts.length) queueMicrotask(()=>{ recentCounts.length=0; });
  if (recentCounts.length===3) recentCounts.shift();
  recentCounts.push(item);
  return item;
}
export const countWords=(text: string, definitions?: Definitions)=>text?measure(text,definitions).count:0;

// Only the presence of a referenced link changes visible prose. Destinations,
// footnotes and unrelated definitions can change without a second parse.
const counts = new WeakMap<Pick<Chapter,'text'>,Count>();
function chapterCount(c: Pick<Chapter,'text'>, definitions?: Definitions) {
  let val=counts.get(c);
  if (!val || !matchesCount(val,c.text,definitions)) counts.set(c,val=measure(c.text,definitions));
  return val;
}
export function chapterSize(c: Pick<Chapter,'text'>, definitions?: Definitions) {
  return chapterCount(c,definitions).count;
}
export function projectSize(p: Project) {
  const definitions=p.chapters.length>1?bookDefinitions(p.chapters):undefined;
  return p.chapters.reduce((sum,c)=>sum+chapterSize(c,definitions),0);
}

// Older journals and dated drafts used net growth. Only the migration
// readers need these formulas. A modern document always has runs.
export const credit = (entered: number, growth: number) => Math.max(0,Math.min(entered,growth));
// Read a joined draft saved before origins were introduced.
export function chapterActivity(entered: number, growth: number, {joinedCuts=0,joinedRewrites=0,editGrowth=0}: Pick<Credit,'joinedCuts'|'joinedRewrites'|'editGrowth'>) {
  growth-=Math.max(0,editGrowth);
  return {added:credit(entered-joinedRewrites,growth+joinedCuts),removed:Math.max(joinedCuts,-growth)};
}
export const PASTE_WORDS = 100;
type Ledger = Pick<Entry,'survivors'|'pageWords'|'ids'|'text'|'date'|'origins'|'floor'|'manuscripts'|'entered'|'projectGrowth'|'projectWords'|'projectEdits'|'journalEdits'|'legacyCredit'|'journalBulk'|'projectDeficit'|'importRanges'>;

function legacyDaily(e:Ledger,size=countWords(e.text)){
  let page=size;
  if(e.entered===undefined)page-=e.journalBulk??0;
  else if(e.importRanges?.length){
    const rest=e.importRanges.slice();
    if(rest[0]===0)rest.shift();else rest.unshift(0);
    if(rest.at(-1)===e.text.length)rest.pop();else rest.push(e.text.length);
    page=typedWords(e.text,rest).length;
  }
  const growth=page+(e.projectGrowth??e.projectWords-(e.projectDeficit??0))-
    Math.max(0,e.journalEdits??0)-Math.max(0,e.projectEdits??0);
  return Math.max(e.legacyCredit??0,credit(e.entered??growth,growth));
}

const liveCounts=new WeakMap<OriginRun[],{text:string,date:string,live:number}>();
function pageWords(e:Ledger){
  if(e.survivors)return e.pageWords??0;
  if(!e.origins)return 0;
  const cached=liveCounts.get(e.origins);
  if(cached?.text===e.text && cached.date===e.date)return cached.live;
  const {live}=projected(e,e.date);
  liveCounts.set(e.origins,{text:e.text,date:e.date,live});
  return live;
}
export const manuscriptGrowth=(e:Ledger)=>e.origins?
  Object.values(e.manuscripts??{}).reduce((sum,n)=>sum+n,0):e.projectWords;
export function dailyCount(e?: Ledger,size?:number){
  if(!e)return 0;
  if(!e.origins)return legacyDaily(e,size);
  return (e.floor??0)+pageWords(e)+manuscriptGrowth(e)-(e.manuscripts?.legacy??0);
}
export const journalGrowth=(e:Ledger,size?:number)=>Math.max(0,dailyCount(e,size)-manuscriptGrowth(e));
export const badgeCount=dailyCount;

// Main retained the minutes in a monthly text import. With no writing
// session those minutes belong only to Stats, including after a first edit.
export function badgeDuration(e:Entry) {
  if(e.badgeActiveMs!==undefined)return e.badgeActiveMs;
  return e.entered===0 && e.startedAt==null && !e.timeline.length && !e.peakWords && !e.projectWords?0:e.activeMs;
}
export function badgeCredit(c:Credit) {
  return credit((c.entered??c.words)-(c.nonWriting??0),c.words);
}
// Recover the activity recorded in either generation of older split drafts.
function transfers(c: Credit) {
  if(c.movedEntered===undefined && c.movedGrowth===undefined && c.chapterEntered!==undefined && c.chapterGrowth!==undefined){
    return {movedEntered:(c.entered??c.words)-(c.nonWriting??0)-c.chapterEntered,
      movedGrowth:(c.growth??c.words)-c.chapterGrowth};
  }
  return {movedEntered:c.movedEntered??0,movedGrowth:c.movedGrowth??0};
}
export function chapterCredit(c: Credit | WritingCounts & {entered:number,growth:number}) {
  if('words' in c && c.activity!==undefined)return c.activity;
  const {movedEntered=0,movedGrowth=0}='words' in c?transfers(c):c;
  const growth=(c.growth??('words' in c?c.words:0))-(c.remainingImport??0)-Math.max(0,c.editGrowth??0);
  const words='words' in c?c.words:credit(c.entered-(c.joinedRewrites??0),growth);
  const entered=(c.entered??words)-(c.nonWriting??0);
  return movedEntered || movedGrowth?credit(entered-movedEntered,growth-movedGrowth):credit(entered,words);
}
export function badgeWritten(item:Project|Chapter) {
  const {written=item.frozen??0,credit:c}=item;
  if(item.frozen!==undefined)return written;
  return c?Math.max(0,written-(c.pastNonWriting??0)-c.words+badgeCredit(c)):written;
}
export const metGoal = (e: Omit<Entry,'timeline'>, count?: number) =>
  e.completedAt != null || e.peakWords >= (e.goal || GOAL) || (!holdingProgress(e) && (count ?? dailyCount(e)) >= (e.goal || GOAL));
export const done = (e?: Entry) => Boolean(e && metGoal(e));
// A structural save may be the only link to dated drafts. Show it in history,
// but allow an import to fill its blank journal just as both stores do.
export const placeholder = (e: Entry) => !e.survivors && e.text==='' && !e.title && !e.projectWords && !e.floor && !Object.keys(e.manuscripts??{}).length && !e.projectDeficit && !e.journalBulk &&
  !e.nonWriting && !e.projectNonWriting && !e.badgePeak && !e.badgeTimeline?.length && !e.sessionTimeline?.length && !e.badgeActiveMs &&
  !e.entered && !e.projectGrowth && !e.projectEdits && !e.journalEdits && !e.projectEntered && !e.legacyCredit && e.startedAt==null && e.completedAt==null && e.timeTo750Ms==null &&
  !e.breaks && e.breaksAtGoal==null && !e.activeMs && !e.peakWords && !e.timeline.length;
export const hasEntry = (e?: Entry) => Boolean(e && (e.revision || e.text.trim() || e.projectWords || e.startedAt!=null || done(e)));
export const number = (n: number) => n.toLocaleString('en-US');
export const plural = (n: number, term: string) => number(n)+' '+term+(n === 1 ? '' : 's');
export function duration(ms: number) {
  if (!ms) return '0 min';
  const m = Math.floor(ms/60000);
  if (!m) return Math.max(1, Math.floor(ms/1000))+' sec';
  return m < 60 ? m+' min' : Math.floor(m/60)+' hr '+m%60+' min';
}

// Freeze the last stored daily result once. Old text is never guessed to
// be typed, including when a backup contains no ranges at all.
export function migrateCredit(entry:Entry|undefined,projects:Iterable<Project>){
  if(entry && !entry.origins){
    const floor=legacyDaily(entry);
    if(entry.activeMs && !badgeDuration(entry))entry.badgeActiveMs=0;
    if(entry.badgeTimeline)entry.sessionTimeline??=sessionSamples(entry.badgeTimeline);
    if(floor)entry.floor=floor;
    if(entry.projectWords)entry.manuscripts??={legacy:entry.projectWords};
    entry.origins=uniform(entry.text,'legacy');
    entry.projectWords=manuscriptGrowth(entry);
    for(const key of ['typed','importRanges','entered','journalBulk','legacyCredit','nonWriting','projectNonWriting',
      'projectEntered','projectGrowth','projectDeficit','journalEdits','projectEdits','badgePeak','badgeTimeline'] as const)delete entry[key];
  }
  for(const p of projects){
    migrateProject(p);
    if(entry)trackProjects(entry,[p]);
  }
}

function migrateChapter(c:Chapter,defs?:Definitions){
  if(Array.isArray(c.origins))return;
  c.origins=legacyOrigins(c,defs);
  c.frozen=Math.max(0,c.written??c.credit?.words??0);
  if(c.written!==undefined)c.written=c.frozen;
  if(c.credit){
    const activity=chapterCredit(c.credit);
    c.credit=migrated(c.credit,activity);
  }
  delete c.typed;
  delete c.writing;
  delete c.importRanges;
}

function migrated({date,words}:Credit,activity=words):Credit{
  const result:Credit={date,words};
  if(words)result.base=words;
  if(activity!==words)result.activity=result.baseActivity=activity;
  return result;
}

function migrateProject(p:Project){
  let total=0;
  if(p.frozen===undefined){
    const first=p.chapters[0];
    // Before chapter accounting, an only chapter shared the book's credit.
    // Later formats can have a single untouched chapter after a deletion.
    if(first && p.chapters.length===1 && p.credit?.entered===undefined && !first.credit && !first.origins){
      first.written??=p.written??p.credit?.words??0;
      if(p.credit)first.credit=p.credit;
    }
    if(p.written!==undefined)p.written=Math.max(0,p.written);
    // A damaged book can lose its migration marker. Tracked words are
    // counted again from origins, so only their frozen share belongs here.
    const tracked=p.chapters.some(c=>Array.isArray(c.origins));
    total=p.chapters.reduce((sum,c)=>sum+(Array.isArray(c.origins)?c.frozen??0:Math.max(0,c.written??c.credit?.words??0)),0);
    p.frozen=tracked?total:p.written??p.credit?.words??total;
    if(p.credit && !tracked)p.credit=migrated(p.credit);
  }
  // Main capped growth across the entire manuscript. Apportion that
  // ceiling once, before recording the floors used by version restores.
  const cap=p.frozen;
  let defs:Definitions|undefined,at=0;
  for(const c of p.chapters)if(!Array.isArray(c.origins)){
    if(c.written || c.credit?.words)defs??=bookDefinitions(p.chapters);
    migrateChapter(c,defs);
    if(total>cap){
      const end=at+(c.frozen??0);
      c.written=c.frozen=Math.round(end*cap/total)-Math.round(at*cap/total);
      at=end;
    }
    if(c.frozen || c.credit?.base){
      const floor:Credit={date:c.credit?.date??'0001-01-01',words:c.frozen??0};
      if(c.credit?.base)floor.base=c.credit.base;
      if(c.credit?.baseActivity!==undefined)floor.baseActivity=c.credit.baseActivity;
      (p.legacyFloors??={})[c.id]??=floor;
    }
  }
}

function mergeStarts(target:WordSet,starts:WordSet){
  for(const [id,values] of Object.entries(starts)){
    const prior=target[id];
    target[id]=prior?[...new Set([...prior,...values])].sort((a,b)=>a-b):values;
  }
}

// Freeze the whole day's membership, including words that ended the
// day in another document. An empty survivor set is still a closed day.
export function closeEntry(entry:Entry,projects:Iterable<Project>){
  if(entry.survivors)return;
  settleProgress(entry);
  const survivors={...entry.live};
  for(const p of projects)for(const c of p.chapters){
    if(c.credit?.date===entry.date && c.credit.live)mergeStarts(survivors,c.credit.live);
  }
  entry.survivors=survivors;
}

// A saved projection remains the closing snapshot if the app quit before
// midnight. A change in either direction closes the previous writing day.
const writingDay=new WeakMap<Project,Entry>();
export function closeDay(p:Project,date?:string){
  const day=p.credit?.date;
  if(!day || day===date)return;
  const previous=writingDay.get(p);
  if(previous?.date===day)closeEntry(previous,notebooks.get(previous)?.values()??[p]);
  let bank:WordSet|undefined;
  for(const c of p.chapters)if(c.credit?.date===day && c.credit.live)
    mergeStarts(bank??={...p.bank},c.credit.live);
  if(bank)p.bank=bank;
}

// Only working copies can settle a local move. A tab's other saved
// documents may be stale, so leave their claims to the write transaction.
const notebooks=new WeakMap<Entry,Map<string,Project>>();
const journals=new WeakMap<Entry,{pages:ReadonlyMap<string,Entry>,local:boolean}>();
const owners=new WeakMap<Chapter,Project>();
export function beginEdit(entry:Entry,pages:ReadonlyMap<string,Entry>){
  notebooks.delete(entry);
  journals.set(entry,{pages,local:false});
}
export function trackProjects(entry:Entry,books:Iterable<Project>,pages?:ReadonlyMap<string,Entry>){
  if(pages)journals.set(entry,{pages,local:true});
  let known=notebooks.get(entry);
  if(!known)notebooks.set(entry,known=new Map());
  for(const p of books)known.set(p.id,p);
}
function* otherDocuments(entry:Entry,doc?:Chapter,exclude?:Project){
  if(doc || exclude)yield entry;
  const journal=journals.get(entry);
  if(journal?.local)for(const page of journal.pages.values())if(page.date!==entry.date)yield page;
  for(const p of notebooks.get(entry)?.values()??[]){
    if(p.id===exclude?.id)continue;
    for(const c of p.chapters)if(c!==doc)yield c;
  }
}

// Only consult a different book's bank for the IDs that actually moved.
// An origin date alone cannot establish that the word survived that day.
function inheritBank(entry:Entry,p:Project,chapter:Chapter){
  if(!chapter.ids)return;
  const incoming=new Set(Object.values(chapter.ids).map(([id])=>id));
  const additions:WordSet={};
  // A cut can finish the day on the journal page. Its closing snapshot
  // is already immutable, so use just the addresses that survived there.
  const pages=journals.get(entry)?.pages;
  if(pages && Array.isArray(chapter.origins)){
    for(const [index,[id]] of Object.entries(chapter.ids)){
      const date=chapter.origins[Number(index)]?.[3];
      const page=date?pages.get(date):undefined;
      const offsets=page?.survivors?.[id]??(date!==entry.date?page?.live?.[id]:undefined);
      if(offsets)additions[id]=offsets;
    }
  }
  for(const other of notebooks.get(entry)?.values()??[]){
    if(other.id===p.id)continue;
    closeDay(other,entry.date);
    for(const id of incoming){
      const starts=other.bank?.[id];
      if(starts)mergeStarts(additions,{[id]:starts});
    }
  }
  if(Object.keys(additions).length){
    const bank={...p.bank};
    mergeStarts(bank,additions);
    p.bank=bank;
  }
}
function prepare(entry:Entry,p:Project){
  migrateCredit(entry,[p]);
  closeDay(p,entry.survivors?undefined:entry.date);
  writingDay.set(p,entry);
  entry.tokens??='';
  for(const c of p.chapters)owners.set(c,p);
}

// While typing, parse references in the rest of a novel only once. Keep
// just the latest set per book and invalidate it on content or order changes.
const background=new WeakMap<Project,{texts:string[],definitions:Definitions}>();
function otherDefinitions(project: Project, chapters: Chapter[]) {
  const cached=background.get(project);
  if(cached?.texts.length===chapters.length && chapters.every((c,i)=>c.text===cached.texts[i]))
    return cached.definitions;
  const texts=chapters.map(c=>c.text), definitions=bookDefinitions(chapters);
  background.set(project,{texts,definitions});
  return definitions;
}

// A direct link can open a chapter without first visiting the Library.
// Prime the same counts before the editor accepts input on either route.
export function prepareManuscript(project: Project, chapter: Chapter) {
  projectSize(project);
  return otherDefinitions(project,project.chapters.filter(c=>c!==chapter));
}


// Changes to one chapter can affect reference labels in another. Reuse
// projections only while the source, date and those definitions agree.
const projections=new WeakMap<Chapter,{runs:Chapter['origins'],date:string,bank?:WordSet,count:Count,result:ReturnType<typeof projected>}>();
function projection(c:Chapter,date:string,defs:Definitions,bank?:WordSet){
  const cached=projections.get(c);
  if(cached && cached.runs===c.origins && cached.date===date && matchesCount(cached.count,c.text,defs) &&
      (cached.bank===bank || Object.values(c.ids??{}).every(([id])=>cached.bank?.[id]===bank?.[id]))){
    cached.bank=bank;
    return cached.result;
  }
  const count=chapterCount(c,defs);
  const result=projected(c,date,defs,bank);
  projections.set(c,{runs:c.origins,date,bank,count,result});
  return result;
}
function dailyBase(item:Chapter|Project,date:string){
  return item.credit?.date===date?item.credit.base??0:0;
}
function subtotal(date:string,base:number,live:number,activity=live,baseActivity=base,starts?:WordSet){
  const credit:Credit={date,words:base+live};
  if(base)credit.base=base;
  if(baseActivity!==base)credit.baseActivity=baseActivity;
  if(activity+baseActivity!==credit.words)credit.activity=activity+baseActivity;
  if(starts && Object.keys(starts).length)credit.live=starts;
  return credit;
}
function summarize(entry:Entry,p:Project,chapters=p.chapters,defs=bookDefinitions(chapters),changed:Chapter[]=[]){
  const date=entry.date,liveDate=entry.survivors?'':date,activity=new Map<string,number>();
  // Main tracked the book independently. A cut between chapters may
  // leave part of its balance with no chapter, even after a restore.
  let words=0,written=p.frozen??0;
  for(const c of chapters){
    owners.set(c,p);
    const result=projection(c,liveDate,defs,p.bank);
    c.tokens=result.tokens;
    words+=result.live;
    let own=result.live;
    for(const [id,n] of result.activity){
      activity.set(id,(activity.get(id)??0)+n);
      own-=n;
    }
    if(result.live)activity.set(c.id,(activity.get(c.id)??0)+own);
    const total=(c.frozen??0)+result.past+result.live;
    if(total || c.written!==undefined || changed.includes(c))c.written=total;
    written+=result.past+result.live;
  }
  for(const c of chapters){
    if(c.credit?.date!==date && !activity.has(c.id) && !changed.includes(c))continue;
    const result=projection(c,liveDate,defs,p.bank),base=dailyBase(c,date);
    const original=c.credit?.date===date?c.credit.baseActivity:undefined;
    c.credit=subtotal(date,base,result.live,activity.get(c.id)??0,original,result.starts);
  }
  p.credit=subtotal(date,dailyBase(p,date),words);
  p.written=written;
  if(entry.survivors)return;
  const books=entry.manuscripts??={};
  if(words)books[p.id]=words;
  else delete books[p.id];
  entry.projectWords=manuscriptGrowth(entry);
}

// Credit and vocabulary always describe the actual text. Only permanent
// awards wait for the writer to finish the current paragraph.
const pending=new WeakMap<Omit<Entry,'timeline'>,{from:number,to:number,count:number}>();
export const holdingProgress=(e:Omit<Entry,'timeline'>)=>pending.has(e);
export function settleProgress(entry:Entry,caret?:number){
  const block=pending.get(entry);
  if(!block || caret!==undefined && caret>=block.from && caret<=block.to)return false;
  pending.delete(entry);
  typing.delete(entry);
  const count=dailyCount(entry),now=entry.timeline.at(-1)?.[0]??Date.now();
  advance(entry,count,now);
  if(entry.sessionTimeline && count>block.count)
    sample(entry.sessionTimeline,now,(entry.sessionTimeline.at(-1)?.[1]??0)+count-block.count);
  return true;
}

function unfinished(text:string,old:string,range:ReturnType<typeof spliceRange>,held:boolean,defs?:Definitions){
  const {start,end,after:at}=range;
  const left=at<2?-1:text.lastIndexOf('\n\n',at-2),right=text.indexOf('\n\n',at);
  const from=left<0?0:left+2,to=right<0?text.length:right;
  const block=text.slice(from,to);
  if(/^ {0,3}(?:~~~|```)/.test(block))return;
  // Removing a delimiter can expose the whole old destination, even
  // when no recognizable syntax remains on the edited side.
  if(end>start && /[\[\](:]/.test(old.slice(start,end)) &&
      /\](?:\(|\[|:)/.test(old.slice(from,to+old.length-text.length)))return {from,to};
  // Ordinary typing before the first marker needs no extra Markdown pass.
  if(!held && !/[\[<&*]/.test(text.slice(from,at)))return;
  // A complete destination, title or definition is absent from the
  // reader's prose. Look on both sides of a correction, including []:.
  if(block.includes('][') && text.includes(']:'))defs=bookDefinitions([text],defs);
  const visible=bodyText(block,defs);
  if(block.includes(']:') && /^\s*\[[^\n]*\]:/m.test(visible) ||
      /\]\(|\]\[|\[\^[^\s\]]*$/m.test(visible) ||
      /^\s*\[[^\]]*$/.test(visible) || /(?:<[^<>]*|&#?[\da-z]+)$/i.test(visible) ||
      /\p{L}\*+\p{L}[^*]*$/u.test(visible) || /[-*+] \[x\]?\s*$/i.test(block))return {from,to};
}

// Copies made in this session. If a writer deletes the original, its copy
// takes over the credit, just as it would after a cut. Keep the claims so
// the credit can go back and forth with undo.
let copies:{key:string,claim:Claim}[]=[];
export const forgetCopies=()=>{copies=[];};
const keyOf=(doc:Entry|Chapter)=>'id' in doc?doc.id:doc.date;
const removes=(selection?:EditSelection)=>!selection || !!selection.restore || !!selection.matches || selection.start!==selection.end;
function takeOver(entry:Entry,docs:readonly (Entry|Chapter)[]){
  const byKey=new Map(docs.map(doc=>[keyOf(doc),doc]));
  const claims=copies.flatMap(copy=>{
    const doc=byKey.get(copy.key);
    return doc?[{doc,claim:copy.claim}]:[];
  });
  if(!claims.length)return [];
  const changed=reclaim(claims,[entry,...otherDocuments(entry)]);
  return docs.filter(doc=>changed.has(doc));
}

const typing=new WeakMap<Entry,{doc:Entry|Chapter,at:number,peak:number,completed:boolean,sessionBase?:number}>();
function edit(entry:Entry,doc:Entry|Chapter,text:string,type:string,data?:string|null,selection?:EditSelection,defs?:Definitions):OriginKind{
  if(selection?.quotes){
    const {quotes,...own}=selection,kind=edit(entry,doc,quotes.text,type,data,own,defs);
    evenQuotes(entry,doc,text,quotes.matches,defs);
    return kind;
  }
  const original=doc.text;
  takeDropped();
  const range=spliceRange(original,text,selection,type),{start,after}=range;
  const paste=/^insertFrom(Paste|Drop)/.test(type);
  let kind:OriginKind='pasted';
  if(!selection?.internal && paste){
    let incoming=data??text.slice(start,after);
    const first=incoming.search(/\S/);
    if(first>=0 && listMarkers(incoming).get(first)===1 && !listMarkers(text,defs).has(start+first))
      incoming=literalMarker(incoming);
    if(countWords(incoming,defs)<PASTE_WORDS){
      kind='short paste';
      const markers=listMarkers(incoming);
      if(markers.size){
        const origins:OriginRun[]=[];
        let at=0;
        for(const index of markers.keys()){
          const marker=/^\d+[.)]/.exec(incoming.slice(index))?.[0];
          if(!marker)continue;
          if(index>at)origins.push([at,index,kind,entry.date]);
          at=index+marker.length;
          origins.push([index,at,'pasted']);
        }
        if(at<incoming.length)origins.push([at,incoming.length,kind,entry.date]);
        const ids:NonNullable<Entry['ids']>={};
        for(const [i,run] of origins.entries())if(run[3])ids[i]=[crypto.randomUUID(),0];
        selection={start,end:start+original.length-text.length+incoming.length,...selection,origins,ids};
      }
    }
  }else if(!selection?.internal && /^insert(FromDictation|DictationText)$/.test(type))kind='dictated';
  else if(!selection?.internal && (!type || /^insert(Text|FromComposition|CompositionText|Paragraph|LineBreak)$/.test(type)))kind='typed';
  const date=kind==='pasted'?undefined:entry.date;
  const last=typing.get(entry);
  const continuing=last?.doc===doc && last.at===start?last:undefined;
  const block=unfinished(text,original,range,holdingProgress(entry),defs);
  if(block && !entry.survivors)pending.set(entry,{...block,count:pending.get(entry)?.count??dailyCount(entry)});
  else pending.delete(entry);
  const result=transform(doc,text,kind,date,selection,data,defs,type);
  setOrigins(doc,result);
  doc.text=text;
  typing.delete(entry);
  if(selection?.restore || selection?.ids)
    uniqueSource(doc,otherDocuments(entry,'id' in doc?doc:undefined));
  const claims=takeDropped();
  if(paste && selection?.internal && claims.length)
    copies=[...copies,...claims.map(claim=>({key:keyOf(doc),claim}))].slice(-2000);
  // Once the writer leaves the paragraph, later syntax can change the
  // visible count but cannot retract that paragraph's settled peak.
  if(kind==='typed' && text.length>original.length && !text.slice(Math.max(0,start-1),after).includes('\n\n')){
    typing.set(entry,{doc,at:after,peak:continuing?.peak??entry.peakWords,
      completed:continuing?.completed??(entry.completedAt!=null),sessionBase:continuing?.sessionBase});
  }
  return kind;
}

// The words are the same ones, so nothing about who wrote them, or when, may
// change. Only the quotes of a few languages have another length.
function evenQuotes(entry:Entry,doc:Entry|Chapter,text:string,matches:NonNullable<EditSelection['quotes']>['matches'],defs?:Definitions){
  const moved=(at:number)=>matches.reduce((n,m)=>m.end<=at?n+m.replacement.length-(m.end-m.start):n,at);
  if(text.length!==doc.text.length || matches.some(m=>m.replacement.length!==m.end-m.start))
    setOrigins(doc,transform(doc,text,'pasted',undefined,{start:0,end:0,internal:true,matches},null,defs));
  doc.text=text;
  const run=typing.get(entry),block=pending.get(entry);
  if(run?.doc===doc)run.at=moved(run.at);
  if(block)pending.set(entry,{...block,from:moved(block.from),to:moved(block.to)});
}

function progress(entry:Entry,doc:Entry|Chapter,now:number,previousInput:number,prior:number,kind:OriginKind,
    type:string,selection?:EditSelection){
  const count=dailyCount(entry);
  if(entry.survivors)return count;
  if(selection?.internal && /^(insertReplacementText|historyUndo|historyRedo)$/.test(type)){
    recordBalance(entry,now);
    return count;
  }
  if(!doc.text.trim() && !entry.projectWords && entry.startedAt==null)return count;
  const run=typing.get(entry);
  if(run && count<entry.peakWords && entry.peakWords>run.peak){
    entry.peakWords=Math.max(run.peak,count);
    if(!run.completed && entry.peakWords<entry.goal){
      entry.completedAt=entry.timeTo750Ms=null;
      delete entry.breaksAtGoal;
    }
  }
  const change=holdingProgress(entry) || kind==='pasted' || selection?.restore?0:count-prior;
  return recordProgress(entry,count,now,previousInput,change);
}

function settlePage(e:Entry){
  if(!e.origins)return;
  const {starts,live,tokens}=projected(e,e.date);
  e.tokens=tokens;
  if(e.survivors)return;
  e.pageWords=live;
  if(live)e.live=starts;
  else delete e.live;
  liveCounts.set(e.origins,{text:e.text,date:e.date,live});
}

export function recordEdit(entry:Entry,text:string,now:number,previousInput=0,inputType='',data?:string|null,selection?:EditSelection){
  migrateCredit(entry,[]);
  if(entry.text===text && selection?.start===selection?.end && !selection?.restore)return dailyCount(entry);
  const prior=pending.get(entry)?.count??dailyCount(entry);
  const kind=edit(entry,entry,text,inputType,data,selection);
  if(removes(selection))takeOver(entry,[entry]);
  settlePage(entry);
  return progress(entry,entry,now,previousInput,prior,kind,inputType,selection);
}

export function recordManuscriptEdit(entry:Entry,project:Project,chapter:Chapter,text:string,now:number,inputType='',
    data?:string|null,previousInput=0,selection?:EditSelection){
  prepare(entry,project);
  const prior=pending.get(entry)?.count??dailyCount(entry);
  const other=otherDefinitions(project,project.chapters.filter(c=>c!==chapter));
  const kind=edit(entry,chapter,text,inputType,data,selection,other);
  if(selection?.ids || selection?.restore)inheritBank(entry,project,chapter);
  const defs=chapter.text.includes(']:')?bookDefinitions([chapter],other):other;
  const moved=removes(selection)?takeOver(entry,project.chapters).filter(doc=>'id' in doc):[];
  if(moved.length)inheritBank(entry,project,chapter);
  summarize(entry,project,project.chapters,defs,[chapter,...moved]);
  progress(entry,chapter,now,previousInput,prior,kind,inputType,selection);
}

export function replaceChapters(entry:Entry,project:Project,changes:ReadonlyMap<string,string>,now=Date.now(),
    plan?:ReadonlyMap<string,Pick<EditSelection,'matches'|'replacement'>>){
  prepare(entry,project);
  pending.delete(entry);
  typing.delete(entry);
  const changed:Chapter[]=[],defs=bookDefinitions(project.chapters);
  for(const c of project.chapters){
    const text=changes.get(c.id);
    if(text===undefined || text===c.text)continue;
    const selection={...spliceRange(c.text,text),internal:true,...plan?.get(c.id)};
    setOrigins(c,transform(c,text,'pasted',undefined,selection,null,defs));
    c.text=text;
    changed.push(c);
  }
  if(changed.length){
    summarize(entry,project,project.chapters,undefined,changed);
    recordBalance(entry,now);
  }
  return changed.map(c=>c.id);
}

function split(project:Project,chapter:Chapter,parts:Chapter[],starts:number[],entry:Entry){
  const chapters=project.chapters.flatMap(c=>c===chapter?parts:[c]);
  const defs=bookDefinitions(chapters),before=chapterSize(chapter,defs);
  // Apportion a legacy balance by the saved location hints when known,
  // otherwise by visible size. Rounding cumulative shares conserves the sum.
  const weights=parts.map(part=>projection(part,entry.date,defs,project.bank).legacy);
  if(!weights.some(Boolean))parts.forEach((part,i)=>{weights[i]=chapterSize(part,defs);});
  const total=weights.reduce((a,b)=>a+b,0),base=dailyBase(chapter,entry.date);
  let at=0;
  for(const [i,part] of parts.entries()){
    if(i)part.split={from:chapter.id,date:entry.date,at:starts[i]??0,before,words:chapterSize(part,defs)};
    const end=at+(weights[i]??0);
    const share=(n:number)=>total?Math.round(end*n/total)-Math.round(at*n/total):i?0:n;
    part.frozen=share(chapter.frozen??0);
    if(base)part.credit=subtotal(entry.date,share(base),0,0,i?0:chapter.credit?.baseActivity??base);
    at=end;
  }
  summarize(entry,project,chapters,defs,parts);
}
export function applySplit(project:Project,chapter:Chapter,parts:Chapter[],starts:number[],entry:Entry){
  prepare(entry,project);
  splitSceneTyping(chapter,parts,starts,entry.date,chapter.text.includes(']:')?bookDefinitions(project.chapters):undefined);
  split(project,chapter,parts,starts,entry);
}
export function splitChapter(chapter:Chapter,next:Chapter,at:number,project:Project,entry:Entry,parts?:readonly [string,string]){
  const [left,right]=parts??[chapter.text.slice(0,at),chapter.text.slice(at)];
  // Moving a definition can turn the next paragraph into literal code.
  // Compare the reader's blocks, links and shared notes before assigning credit.
  const references=chapter.text.includes('[');
  if(parts || references){
    const chapters=references?project.chapters:[chapter];
    const before=chapters.map(c=>c.text);
    const after=chapters.flatMap(c=>c===chapter?[left,right]:[c.text]);
    if(renderMarkdown(before)!==renderMarkdown(after))
      throw Error('Move the cursor to the start of another paragraph to keep the text and formatting intact.');
  }
  prepare(entry,project);
  const first={...chapter,text:left};
  next.text=right;
  const defs=bookDefinitions(project.chapters);
  splitTyping(chapter,first,next,at,entry.date,defs);
  // Splitting through a single word must not manufacture a second award.
  if(chapterSize(first,defs)+chapterSize(next,defs)>chapterSize(chapter,defs)){
    const word=next.text.matchAll(wordPattern).next().value;
    if(word)setOrigins(next,transform(next,next.text,'pasted',undefined,{start:word.index,end:word.index+word[0].length}));
  }
  split(project,chapter,[first,next],[0,at],entry);
  Object.assign(chapter,first);
  if(!first.ids)delete chapter.ids;
  if(!first.sources)delete chapter.sources;
}

export function joinChapters(chapter: Chapter, next: Chapter, date: string, chapters: readonly Chapter[] = [chapter,next],project=owners.get(chapter)) {
  const index=chapters.indexOf(chapter);
  if(index<0 || chapters[index+1]!==next)throw Error('These chapters are no longer adjacent.');
  // A list can absorb an indented paragraph as a hidden definition.
  // Check the joined Markdown before changing either chapter.
  const text=joinChapterText(chapters,index), definitions=bookDefinitions(chapters);
  const left=chapterCount(chapter,definitions), right=chapterCount(next,definitions);
  const joined=measure(text,bookDefinitions([...chapters.slice(0,index),text,...chapters.slice(index+2)]));
  const visible=(s: string)=>s.trim().replace(/\s+/g,' ');
  if(joined.count!==left.count+right.count || visible(joined.body)!==visible(left.body+' '+right.body))
    throw Error('Couldn’t join safely. Markdown would change the text. Check the lines where the chapters meet.');
  const ids=new Set([...(chapter.joinedIds??[]),...(next.joinedIds??[]),next.id]);
  ids.delete(chapter.id);
  chapter.joinedIds=[...ids].slice(-10000);
  migrateChapter(chapter,definitions);
  migrateChapter(next,definitions);
  if(project)closeDay(project,date);
  chapter.frozen=(chapter.frozen??0)+(next.frozen??0);
  const base=dailyBase(chapter,date)+dailyBase(next,date);
  const baseActivity=chapter.credit?.date===date?chapter.credit.baseActivity??chapter.credit.base??0:0;
  joinTyping(chapter,next,text,date);
  chapter.text=text;
  const entry=project && writingDay.get(project);
  const result=projected(chapter,entry?.date===date && entry.survivors?'':date,definitions,project?.bank);
  chapter.tokens=result.tokens;
  const activity=result.live-[...result.activity].reduce((n,[id,count])=>n+(id===chapter.id?0:count),0);
  chapter.credit=subtotal(date,base,result.live,activity,baseActivity,result.starts);
  chapter.written=chapter.frozen+result.past+result.live;
}

export function restoreChapters(entry:Entry,project:Project,chapters:Chapter[],now=Date.now()){
  prepare(entry,project);
  pending.delete(entry);
  typing.delete(entry);
  const previous=new Map(project.chapters.map(c=>[c.id,c]));
  const incoming=new Set(chapters.map(c=>c.id));
  const removed=new Map(project.removedChapters?.map(c=>[c.id,c]));
  const defs=bookDefinitions(chapters);
  // A snapshot records the distribution of the legacy floor at its own
  // boundaries. A later joined balance must never be applied to that layout.
  const other=[...otherDocuments(entry,undefined,project)];
  let remaining=project.frozen??0;
  project.chapters=chapters.map(snapshot=>{
    const c={...snapshot};
    migrateChapter(c,defs);
    if(!Array.isArray(snapshot.origins)){
      // A version from before migration may have completely different
      // counters. Only the floor saved for this ID at upgrade can apply.
      const floor=project.legacyFloors?.[c.id];
      const base=floor?.date===entry.date?floor.base??0:0;
      c.frozen=floor?.words??0;
      c.credit=subtotal(entry.date,base,0,0,floor?.date===entry.date?floor.baseActivity:undefined);
    }
    c.frozen=Math.min(remaining,c.frozen??0);
    remaining-=c.frozen;
    uniqueSource(c,other);
    inheritBank(entry,project,c);
    other.push(c);
    removed.delete(c.id);
    if(c.split && !incoming.has(c.split.from))delete c.split;
    return c;
  });
  noteRemoved(project,previous,removed,entry.date);
  summarize(entry,project,project.chapters,defs,replaced(project,previous,entry.date));
  recordBalance(entry,now);
}
function noteRemoved(project:Project,previous:ReadonlyMap<string,Chapter>,removed:Map<string,RemovedChapter>,date:string){
  const present=new Set(project.chapters.map(c=>c.id));
  for(const old of previous.values()){
    if(present.has(old.id))continue;
    if(project.chapters.some(c=>c.joinedIds?.includes(old.id) ||
        old.split?.from===c.id && c.text!==previous.get(c.id)?.text))continue;
    // Old stores use these tombstones to retain dated deletion activity.
    // They are never a source of credit when a chapter reappears.
    removed.set(old.id,{id:old.id,written:Math.max(0,old.written??0),credit:{date,words:0}});
  }
  if(removed.size)project.removedChapters=[...removed.values()];
  else delete project.removedChapters;
}
const replaced=(project:Project,previous:ReadonlyMap<string,Chapter>,date:string)=>project.chapters.filter(c=>{
  const old=previous.get(c.id);
  return !old || old.text!==c.text || c.frozen!==old.frozen || c.written!==old.written || old.credit?.date===date;
});

// The next three build documents from what other devices sent. A merge is
// not writing: it adds no typed words, minutes or points on the pace chart.
function assign<T extends object>(target:T,values:Partial<T>,keys:readonly (keyof T)[]){
  for(const key of keys)if(values[key]===undefined)delete target[key];else target[key]=values[key];
}
/** A page as it was sent. Keeps the minutes and totals only this journal knows. */
export function syncEntry(body:DayBody,before?:Entry):Entry{
  const entry:Entry & Pick<Provenance,'sources'>=before?{...before}:blankEntry(body.date),{legacy={}}=body;
  assign(entry,body,['title','origins','ids','sources']);
  entry.text=body.text;
  entry.goal=body.goal;
  delete entry.tokens;
  assign(entry,legacy,['typed','importRanges','legacyCredit','projectDeficit','journalBulk','entered','projectEntered','projectGrowth',
    'projectEdits','journalEdits','nonWriting','projectNonWriting','floor']);
  if(!body.origins){
    // Counted the way the version that wrote it did.
    assign(entry,{projectWords:0,peakWords:0,...legacy},['pageWords','projectWords','peakWords','manuscripts']);
    return entry;
  }
  const {legacy:_,...books}=entry.manuscripts??{};
  const manuscripts={...books,...legacy.manuscripts};
  if(Object.keys(manuscripts).length)entry.manuscripts=manuscripts;
  else delete entry.manuscripts;
  entry.projectWords=manuscriptGrowth(entry);
  settlePage(entry);
  return entry;
}
/** The book and its live chapters, before any counting. */
export function plainProject(before:Project|undefined,book:BookBody,chapters:readonly ChapterBody[]):Project{
  const {id,title,kind,archived,legacy={}}=book;
  const project:Project={revision:0,updatedAt:0,...before,id,title,kind,archived,chapters:[]};
  assign(project,book,['target','cast','sceneBreak','icon','frozen','legacyFloors']);
  if(book.legacy)assign(project,legacy,['written','credit','removedChapters']);
  const bodies=new Map(chapters.map(c=>[c.id,c])),prior=new Map(before?.chapters.map(c=>[c.id,c]));
  const live=book.order.flatMap(key=>bodies.get(key)??[]),known=new Set(live.map(c=>c.id));
  let remaining=book.frozen??Infinity;
  project.chapters=live.map(body=>{
    const c:Chapter={...prior.get(body.id),id:body.id,title:body.title,text:body.text};
    delete c.tokens;
    assign(c,body,['origins','ids','sources','split','joinedIds','frozen','firstPaste','startedHere']);
    assign(c,body.legacy??{},['typed','writing','importRanges']);
    if(body.legacy)assign(c,body.legacy,['written','credit','origins']);
    if(Array.isArray(c.origins) || c.frozen!==undefined)remaining-=c.frozen=Math.min(remaining,c.frozen??0);
    if(c.split && !known.has(c.split.from))delete c.split;
    return c;
  });
  return project;
}
/** A manuscript as it was sent, with its words for the open day counted again. */
export function syncProject(entry:Entry,before:Project|undefined,book:BookBody,chapters:readonly ChapterBody[]):Project{
  const project=plainProject(before,book,chapters),previous=new Map(before?.chapters.map(c=>[c.id,c]));
  const removed=new Map(project.removedChapters?.map(c=>[c.id,c]));
  for(const c of project.chapters)removed.delete(c.id);
  noteRemoved(project,previous,removed,entry.date);
  prepare(entry,project);
  pending.delete(entry);
  typing.delete(entry);
  summarize(entry,project,project.chapters,undefined,replaced(project,previous,entry.date));
  return project;
}

/** Gives a paragraph its own word credit back. Nobody wrote or removed anything. */
export function handOver(entry:Entry,project:Project|null,doc:Entry|Chapter,source:Pick<Provenance,'origins'|'ids'|'sources'>){
  assign(doc as Pick<Provenance,'origins'|'ids'|'sources'>,source,['origins','ids','sources']);
  // Another page or chapter may hold these words by now.
  uniqueSource(doc,otherDocuments(entry,'id' in doc?doc:undefined));
  if(project && 'id' in doc){
    inheritBank(entry,project,doc);
    summarize(entry,project,project.chapters,undefined,[doc]);
  }else settlePage(entry);
  recordBalance(entry,entry.timeline.at(-1)?.[0]??Date.now());
}
/**
 * Moves a page into the only chapter of a new article, as if it had been cut there
 * and pasted. Every word keeps its day, kind and address, and the day its count.
 * `link` is what stays on the page. If the page opens with its title, that line
 * doesn't go into the article. Its words are the words of the link then.
 */
export function movePage(entry:Entry,project:Project,link:string,heading?:{title:string,start:number,end:number,next?:number},now=Date.now()){
  const [chapter]=project.chapters;
  if(!chapter)return;
  prepare(entry,project);
  forgetProgress(entry);
  const title=heading?.next!==undefined && heading.title===project.title.trim().replace(/\s+/g,' ')?heading:undefined;
  const moved=sliceDocument(entry,title?.next??0,entry.text.length);
  const left=title?copiedSource(entry,title.start,title.end,link):{text:link,origins:uniform(link,'pasted')};
  chapter.text=moved.text;
  setOrigins(chapter,moved);
  entry.text=link;
  setOrigins(entry,left);
  settlePage(entry);
  inheritBank(entry,project,chapter);
  summarize(entry,project,project.chapters,undefined,[chapter]);
  // A copy made on the page is in the article now. It can still take over there.
  copies=[...copies,...copies.filter(copy=>copy.key===entry.date).map(({claim})=>({key:chapter.id,claim:{...claim}}))].slice(-2000);
  // The pace chart of an earlier day has no place for today.
  if(iso(new Date(now))<=entry.date)recordBalance(entry,now);
}
/** A page whose saved version was replaced has no unfinished sentence. */
export function forgetProgress(entry:Entry){
  pending.delete(entry);
  typing.delete(entry);
}

export function restoreEntry(entry:Entry,text:string,now=Date.now(),origins?:OriginRun[],ids?:Entry['ids'],books:Iterable<Project>=[]){
  migrateCredit(entry,[]);
  pending.delete(entry);
  typing.delete(entry);
  entry.text=text;
  entry.origins=origins??uniform(text,'legacy');
  if(ids)entry.ids=ids;else delete entry.ids;
  uniqueSource(entry,otherDocuments(entry));
  settlePage(entry);
  // Some of these words may be in a manuscript by now. The store leaves them
  // there when it saves. Until then, don't chart them twice.
  const own={...entry};
  uniqueSource(own,[...books].flatMap(p=>p.chapters));
  recordBalance(entry,now,dailyCount(entry)-pageWords(entry)+projected(own,entry.date).live);
}
export function importProject(entry:Entry,project:Project){
  delete project.bank;
  delete project.legacyFloors;
  const size=projectSize(project);
  for(const c of project.chapters){
    c.origins=uniform(c.text,'imported');
    delete c.tokens;
    c.frozen=c.written=0;
    c.credit={date:entry.date,words:0};
    delete c.sources;
    delete c.ids;
    delete c.typed;
    delete c.importRanges;
    delete c.writing;
  }
  project.credit={date:entry.date,words:0};
  project.frozen=project.written=0;
  return size>0;
}
export function recordImport(entry:Entry){
  entry.origins=uniform(entry.text,'imported');
  delete entry.tokens;
  delete entry.survivors;
  delete entry.ids;
  delete entry.pageWords;
  delete entry.live;
  entry.badgeActiveMs=entry.peakWords=0;
}

function sample(timeline:TimelinePoint[],now:number,count:number) {
  // Keep both ends of each minute so the pause before typing resumed
  // doesn't grow by up to a minute as the writer continues.
  const sameMinute=(p?:TimelinePoint)=>p && Math.floor(p[0]/60000)===Math.floor(now/60000);
  if(timeline.at(-1)?.[0]===now || (sameMinute(timeline.at(-1)) && sameMinute(timeline.at(-2))))timeline[timeline.length-1]=[now,count];
  else if(timeline.length<5000)timeline.push([now,count]);
}
function sessionSamples(timeline:TimelinePoint[]):TimelinePoint[]{
  let peak=0;
  return timeline.map(([time,n])=>[time,peak=Math.max(peak,n)]);
}
// A restore or replacement changes the pace chart, but isn't a writing
// sample. Keep it out of hourly gains, writing runs and break timing.
function recordBalance(entry:Entry,now:number,count=dailyCount(entry)){
  if(entry.survivors || count===(entry.timeline.at(-1)?.[1]??0))return;
  entry.sessionTimeline??=sessionSamples(entry.timeline);
  sample(entry.timeline,now,count);
}
function recordProgress(entry:Entry,count:number,now:number,previousInput:number,change:number) {
  entry.startedAt ??= now;
  const prev = previousInput || ((entry.sessionTimeline??entry.timeline).at(-1)?.[0] ?? entry.startedAt);
  const pause = Math.max(0,now - prev);
  if (pause >= 180000) entry.breaks++;
  else if (previousInput) {
    entry.activeMs += pause;
    if(entry.badgeActiveMs!==undefined)entry.badgeActiveMs+=pause;
  }
  // A cut followed by fresh input can earn the same level of credit
  // in another sitting. Undo and restored text add no entered words.
  entry.sessionTimeline??=sessionSamples(entry.timeline);
  let prior=entry.sessionTimeline.at(-1)?.[1]??0;
  const run=typing.get(entry);
  if(run)run.sessionBase??=prior;
  if(change<0 && run?.sessionBase!==undefined){
    // Newly recognized syntax can span samples. Retract its gains
    // only as far back as this uninterrupted sequence of insertions.
    prior=Math.max(run.sessionBase,prior+change);
    for(let i=entry.sessionTimeline.length-1;i>=0;i--){
      const point=entry.sessionTimeline[i];
      if(!point || point[1]<=prior)break;
      entry.sessionTimeline[i]=[point[0],prior];
    }
  }
  sample(entry.sessionTimeline,now,prior+Math.max(0,change));
  sample(entry.timeline,now,count);
  if(!holdingProgress(entry))advance(entry,count,now);
  return count;
}
function advance(entry:Entry,count:number,now:number){
  const previousPeak=entry.peakWords;
  entry.peakWords=Math.max(count,previousPeak);
  if (entry.completedAt==null && previousPeak < entry.goal && count >= entry.goal) {
    entry.completedAt = now;
    entry.timeTo750Ms = entry.activeMs;
    entry.breaksAtGoal = entry.breaks;
  }
}
// Add this window's changes since base to the day another window saved,
// unless both of them wrote on the journal page.
export function joinDay(entry:Entry,base:Entry,disk:Entry,project?:string){
  const edited=(e:Entry)=>e.text!==base.text || (e.title||'')!==(base.title||''), own=edited(entry);
  if(edited(disk) && (own || !project))return false;
  const next=structuredClone(disk), {peakWords}=entry;
  const last=(e:Entry)=>(e.sessionTimeline??sessionSamples(e.timeline)).at(-1)??[0,0];
  const now=Math.max(last(entry)[0],last(disk)[0]), written=last(entry)[1]-last(base)[1];
  migrateCredit(next,[]);
  if(own)for(const key of ['text','title','origins','ids','tokens','live','pageWords'] as const){
    delete next[key];
    if(key in entry)Reflect.set(next,key,entry[key]);
  }
  if(project){
    const books=next.manuscripts??={}, words=entry.manuscripts?.[project];
    if(words)books[project]=words;else delete books[project];
    next.projectWords=manuscriptGrowth(next);
  }
  for(const key of ['activeMs','badgeActiveMs','breaks'] as const)
    if(next[key]!==undefined)next[key]+=(entry[key]??0)-(base[key]??0);
  if(entry.startedAt!=null)next.startedAt=Math.min(entry.startedAt,next.startedAt??Infinity);
  const count=dailyCount(next), block=pending.get(entry);
  if(block)block.count+=count-dailyCount(entry);
  typing.delete(entry);
  for(const key of Object.keys(entry))Reflect.deleteProperty(entry,key);
  Object.assign(entry,next);
  if(now)recordProgress(entry,count,now,now,written);
  entry.peakWords=Math.max(entry.peakWords,peakWords);
  return true;
}
// The summary already has the dates that met their goal in calendar order.
export function streaks(dates: string[], today: string) {
  let current = 0, longest = 0, previous;
  for (const day of dates) {
    current = previous && shift(previous,1)===day ? current+1 : 1;
    longest = Math.max(longest,current);
    previous = day;
  }
  if (!previous || previous < shift(today,-1)) current = 0;
  return {current, longest, total:dates.length};
}
