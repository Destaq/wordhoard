import type { Chapter, EditSelection, Entries, Entry, Project, TimelinePoint } from './types.ts';
import { bodyText } from './prose.ts';
import { bookDefinitions, combineChapters, type Definitions } from './references.ts';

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
export const monthTitle = (month: string) => dateOf(month+'-01').toLocaleDateString('en-US', {month:'long',year:'numeric'});
export function fullDate(day: string) {
  const d = dateOf(day);
  const n = d.getDate();
  const suffix = n>10 && n<14 ? 'th' : ['','st','nd','rd'][n%10] || 'th';
  const date = d.toLocaleDateString('en-US', {weekday:'long', month:'long', day:'numeric'});
  return date + suffix + ', ' + d.getFullYear();
}
export const blankEntry = (date: string): Entry => ({
  date, text:'', goal:GOAL, projectWords:0, timeline:[], revision:0, updatedAt:0, activeMs:0, breaks:0, completedAt:null,
  timeTo750Ms:null, startedAt:null, peakWords:0
});
const wordPart = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/u;
export const wordConnector = /[’'‐‑-]/u;
const wordPattern = new RegExp(wordPart.source+'(?:'+wordConnector.source+wordPart.source+')*','gu');
export const plainWords = (text: string): string[] => text.match(wordPattern) || [];
export const words = (text: string, definitions?: Definitions) => plainWords(bodyText(text,definitions));

// One input checks the goal, records the edit and redraws the totals. Share
// counts for the day and the two chapter versions only during that event.
const recentCounts: {text: string, count: number}[] = [];
export function countWords(text: string, definitions?: Definitions) {
  if (definitions?.size && text.includes('[')) return words(text,definitions).length;
  if (!text) return 0;
  const cached = recentCounts.find(item=>item.text===text);
  if (cached) return cached.count;
  const count = words(text).length;
  if (!recentCounts.length) queueMicrotask(()=>{ recentCounts.length=0; });
  if (recentCounts.length===3) recentCounts.shift();
  recentCounts.push({text,count});
  return count;
}

// Only cache counts that cannot depend on a definition in another chapter.
const counts = new WeakMap<Chapter,{text: string, count: number}>();
export function chapterSize(c: Chapter, definitions?: Definitions) {
  if (definitions?.size && c.text.includes('[')) return words(c.text,definitions).length;
  let val=counts.get(c);
  if (!val || val.text!==c.text) counts.set(c,val={text:c.text,count:countWords(c.text)});
  return val.count;
}
export function projectSize(p: Project) {
  const definitions=bookDefinitions(p.chapters.map(c=>c.text));
  return p.chapters.reduce((sum,c)=>sum+chapterSize(c,definitions),0);
}

// A day's credit is the smaller of (a) the words the writer entered by hand
// today and (b) how much their writing grew today, never below zero.
const credit = (entered: number, growth: number) => Math.max(0,Math.min(entered,growth));
export const PASTE_WORDS = 100;
type Ledger = Pick<Entry,'text'|'entered'|'projectGrowth'|'projectWords'|'legacyCredit'|'journalBulk'|'projectDeficit'>;

// The journal starts empty. A signed running change across manuscripts lets
// the editor count just the chapter being edited, even for a long book.
export const journalGrowth = (e: Ledger, size=countWords(e.text)) => e.entered===undefined?size-(e.journalBulk||0):size;
export const manuscriptGrowth = (e: Ledger) => e.projectGrowth??e.projectWords-(e.projectDeficit||0);
export function dailyCount(e?: Ledger, size?: number) {
  if(!e)return 0;
  const growth=journalGrowth(e,size)+manuscriptGrowth(e);
  return Math.max(e.legacyCredit??0,credit(e.entered??growth,growth));
}
export const done = (e?: Entry) => Boolean(e && (e.completedAt != null || e.peakWords >= (e.goal || GOAL) || dailyCount(e) >= (e.goal || GOAL)));
// A structural save may be the only link to dated drafts. Show it in history,
// but allow an import to fill its blank journal just as both stores do.
export const placeholder = (e: Entry) => e.text==='' && !e.title && !e.projectWords && !e.projectDeficit && !e.journalBulk &&
  !e.entered && !e.projectGrowth && !e.projectEntered && !e.legacyCredit && e.startedAt==null && e.completedAt==null && e.timeTo750Ms==null &&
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

// A destination or note label can look like prose until its final keystroke.
// Complete trailing fragments in a temporary copy so the same lexer can
// exclude them. In code the extra punctuation is literal and adds no words.
function completeFragment(source: string, continuing: boolean) {
  if (/<\/?[a-z][^<>\n]*$/i.test(source)) source += '>';
  // Until the closing marker arrives, st**ar looks like two words.
  source = source.replace(/[\p{L}\p{N}](\*+|~~|==)[\p{L}\p{N}]+([*~=]*)$/u,
    (raw, mark: string, closing: string)=>mark.startsWith(closing) ? raw+mark.slice(closing.length) : raw);
  if (!source.includes('[')) return source;
  // Treat a reference in progress as an inline link until its definition
  // arrives. Complete possible definition lines and adjacent labels too.
  const reference = /(\[[^\[\]\n^]*\])\[([^\[\]\n^]+)(?:\]|$)/g;
  return source
    .replace(reference, (raw, label: string, id: string, at: number)=>
      continuing || at+raw.length===source.length ? label+'('+id.replace(/[ \t]+/g,'/')+')' : raw)
    .replace(/(^|\n)( {0,3}\[[^\n\[\]^]+)(?:\]:?[ \t]*)?$/, '$1$2]: /')
    .replace(/((?:[-*+]|\d+[.)])[ \t]+\[[xX])\]?[ \t]*$/, '$1] .')
    .replace(/(\[\^[^\s\]]+)$/, '$1]')
    .replace(/(\[[^\[\]\n^]+)\]?$/, '$1]()')
    .replace(/\]\((\S*)[ \t]*(?:(["'])(.*))?$/, (raw, url: string, quote?: string, title?: string)=>{
      const open = 1 + url.split('(').length - url.split(')').length;
      if (open < 1 || (quote && title?.includes(quote+')'))) return raw;
      return raw+(quote && !title?.includes(quote) ? quote : '')+')'.repeat(open);
    });
}

// Compare successive insertions at the same caret against the original
// text. A footnote definition can temporarily swallow the entire next
// paragraph, and a bare number can still turn into a list marker.
const provisional = new WeakMap<Entry,{
  doc:Entry | Chapter, text:string, at:number, base:number, count:number, peak:number, completed:boolean
}>();
const endingDefinition=/(?:^|\n)[> \t]*\[[^\n\[\]]+\]:[^\n]*$/;

const smallAddition = (growth: number, incoming=growth) => incoming<PASTE_WORDS?Math.max(0,growth):0;
function measureEdit(entry: Entry, doc: Entry | Chapter, text: string, type: string, data?: string | null, selection?: EditSelection, definitions?: Definitions) {
  const original=doc.text, before=countWords(original,definitions), size=countWords(text,definitions);
  const change={before,size,growth:size-before,entered:0};
  if(text===original && selection?.start===selection?.end)return change;
  const last=provisional.get(entry);
  provisional.delete(entry);
  if(selection?.internal || (type && !type.startsWith('insert')))return change;

  // Keep the two unselected words apart when the selection includes
  // their separator. A gap inside a single word cannot raise the baseline.
  const base=selection && selection.start!==selection.end?
    Math.min(before,countWords(original.slice(0,selection.start)+' '+original.slice(selection.end),definitions)):before;
  if(type.startsWith('insertFromPaste') || type.startsWith('insertFromDrop')){
    if(!data && selection)data=text.slice(selection.start,selection.end+text.length-original.length);
    change.entered=smallAddition(size-base,data?countWords(data,definitions):size-base);
    return change;
  }

  // Only hand-entered words use the temporary parse. Growth always
  // compares the two actual, visible documents.
  // Try the previous caret first. A shared suffix alone can mistake the
  // second closing asterisk in **Simon** for the first one.
  const continuation=last?.doc===doc && last.text===original && text.length>original.length &&
    (!selection || selection.start===last.at && selection.end===last.at) &&
    text.startsWith(original.slice(0,last.at)) && text.endsWith(original.slice(last.at))?last:undefined;
  let at=text.length, old=original.length;
  if(continuation)at+=continuation.at-old;
  else if(!text.startsWith(original))while(at && old && text[at-1]===original[old-1]){ at--; old--; }
  let baseline=continuation?.base??base;
  // After reopening a draft partway through a definition there is no
  // previous caret. Reveal its untouched suffix on both sides of the edit.
  if(!continuation && old<original.length && original.includes(']:') && endingDefinition.test(original.slice(0,old))){
    baseline=Math.max(base,countWords(original.slice(0,old)+'\n'+original.slice(old),definitions));
  }
  const previous=continuation?.count??baseline;
  const prefix=text.slice(0,at);
  let completed=completeFragment(prefix,previous<before);
  // Complete a definition on its own line even if the writer is inserting
  // it immediately before existing prose.
  if(at<text.length && endingDefinition.test(completed))completed+='\n';
  let count=size;
  if(prefix!==completed)count=Math.min(size,countWords(completed+text.slice(at),definitions));
  count=Math.max(baseline,count);
  change.entered=count-previous;

  // Undo only a peak or goal that depended on newly recognised syntax.
  // A deletion or undo starts a new run and preserves earned milestones.
  const peak=continuation?.peak??entry.peakWords;
  const met=continuation?.completed??(entry.completedAt!=null);
  if(change.entered<0 && entry.peakWords>peak){
    entry.peakWords=Math.max(peak,entry.peakWords+change.entered);
    if(!met && entry.peakWords<entry.goal){
      entry.completedAt=entry.timeTo750Ms=null;
      delete entry.breaksAtGoal;
    }
  }
  provisional.set(entry,{doc,text,at,base:baseline,count,peak,completed:met});
  return change;
}

// Older journals kept paste allowances and deficits per book. On upgrade
// preserve today's credited total, even if the combined growth was smaller.
export function migrateCredit(entry: Entry | undefined, projects: Iterable<Project>) {
  if(!entry || entry.entered!==undefined || entry.projectGrowth!==undefined)return;
  let pasted=0, removed=0;
  for(const {credit} of projects){
    if(credit?.date!==entry.date || credit.growth!==undefined)continue;
    pasted+=credit.pasted||0;
    removed+=credit.removed||0;
  }
  if(!pasted && !removed && !entry.projectWords && !entry.projectDeficit && !entry.journalBulk &&
      !entry.peakWords && entry.startedAt==null && !entry.text.trim())return;
  const floor=dailyCount(entry);
  if(floor)entry.legacyCredit=floor;
  entry.entered=Math.max(0,journalGrowth(entry))+entry.projectWords;
  entry.projectEntered=entry.projectWords;
  // Some versions already combined all deficits in the daily entry.
  entry.projectGrowth=entry.projectWords+pasted-(entry.projectDeficit??removed);
  delete entry.projectDeficit;
  delete entry.journalBulk;
}

function addEntered(entry: Entry, amount: number, size: number, project?: Project) {
  if(entry.entered===undefined)migrateCredit(entry,project?[project]:[]);
  entry.entered=(entry.entered??Math.max(0,journalGrowth(entry,size))+entry.projectWords)+amount;
  delete entry.journalBulk;
}

function counters(item: Pick<Chapter,'written'|'credit'>, date: string) {
  const prior=item.credit?.date===date?item.credit:undefined;
  const words=prior?.words??0;
  return {
    entered:prior?.entered??words, growth:prior?.growth??words+(prior?.pasted||0)-(prior?.removed||0),
    past:Math.max(0,(item.written??0)-words)
  };
}
function creditFields(date: string, {entered,growth,past}: ReturnType<typeof counters>) {
  const words=credit(entered,growth);
  return {credit:{date,entered,growth,words},written:past+words};
}
function changeCounts(item: Project | Chapter, date: string, entered: number, growth: number) {
  const old=counters(item,date);
  return creditFields(date,{entered:old.entered+entered,growth:old.growth+growth,past:old.past});
}

function changeManuscript(entry: Entry, project: Project, entered: number, growth: number, now: number, previousInput?: number) {
  const size=countWords(entry.text), prior=dailyCount(entry,size);
  addEntered(entry,entered,size,project);
  Object.assign(project,changeCounts(project,entry.date,entered,growth));
  entry.projectEntered=(entry.projectEntered??entry.projectWords)+entered;
  entry.projectGrowth=manuscriptGrowth(entry)+growth;
  entry.projectWords=credit(entry.projectEntered,entry.projectGrowth);
  delete entry.projectDeficit;
  // Ordinary edits track time even without growth. A structural operation
  // only affects the writing timeline when it changes the day's count.
  const count=dailyCount(entry,size);
  if(previousInput!==undefined || prior!==count)recordProgress(entry,count,now,previousInput);
}

function prepareChapter(project: Project, chapter: Chapter, date: string) {
  if(project.removedChapters && project.removedChapters[0]?.credit.date!==date)delete project.removedChapters;
  // Some early single-chapter books have only a manuscript total.
  if(!chapter.credit && project.chapters.length===1 && project.credit && project.credit.entered===undefined)
    chapter.credit=project.credit;
}

// While typing, parse references in the rest of a novel only once. Keep
// just the latest set per book and invalidate it on content or order changes.
const background=new WeakMap<Project,{texts:string[],definitions:Definitions}>();
function otherDefinitions(project: Project, chapters: Chapter[]) {
  const cached=background.get(project);
  if(cached?.texts.length===chapters.length && chapters.every((c,i)=>c.text===cached.texts[i]))
    return cached.definitions;
  const texts=chapters.map(c=>c.text), definitions=bookDefinitions(texts);
  background.set(project,{texts,definitions});
  return definitions;
}

export function recordManuscriptEdit(entry: Entry, project: Project, chapter: Chapter, text: string, now: number, inputType='', data?: string | null, previousInput=0, selection?: EditSelection) {
  const others=project.chapters.filter(c=>c!==chapter);
  const definitions=otherDefinitions(project,others);
  const {growth,entered}=measureEdit(entry,chapter,text,inputType,data,selection,definitions);
  prepareChapter(project,chapter,entry.date);
  Object.assign(chapter,changeCounts(chapter,entry.date,entered,growth));
  // Changing a definition can change the visible words in other chapters.
  // Those are changes in growth only, never newly typed words.
  let total=growth;
  if(others.length && (chapter.text.includes(']:') || text.includes(']:'))){
    const before=bookDefinitions([chapter.text],definitions);
    const after=bookDefinitions([text],definitions);
    // Destinations don't affect the prose. Only a new or missing label can.
    const changed=before.size!==after.size || [...before.keys()].some(id=>!after.has(id));
    if(changed)for(const other of others){
      if(!other.text.includes('['))continue;
      const delta=chapterSize(other,after)-chapterSize(other,before);
      if(!delta)continue;
      Object.assign(other,changeCounts(other,entry.date,0,delta));
      total+=delta;
    }
  }
  chapter.text=text;
  changeManuscript(entry,project,entered,total,now,previousInput);
}

// Moving chapter boundaries divides the existing counters in proportion
// to the prose. A split inside a word adds a fragment to growth alone.
function repartition(before: Chapter[], after: Chapter[], project: Project, entry: Entry, now: number, oldDefs: Definitions, newDefs: Definitions, restored=0) {
  let entered=0, growth=0, past=0, original=0;
  for(const chapter of before){
    const old=counters(chapter,entry.date);
    entered+=old.entered;
    growth+=old.growth;
    past+=old.past;
    original+=chapterSize(chapter,oldDefs);
  }
  const sizes=after.map(c=>chapterSize(c,newDefs));
  let remaining=sizes.reduce((sum,n)=>sum+n,0);
  const change=remaining-original;
  const added=restored?smallAddition(change,restored):0;
  entered+=added;
  growth+=change;
  after.forEach((chapter,i)=>{
    const size=sizes[i]??0;
    const share=(n: number)=>remaining?Math.round(n*size/remaining):n;
    const portion={entered:share(entered),growth:share(growth),past:share(past)};
    Object.assign(chapter,creditFields(entry.date,portion));
    entered-=portion.entered;
    growth-=portion.growth;
    past-=portion.past;
    remaining-=size;
  });
  if(change)changeManuscript(entry,project,added,change,now);
}

export function splitChapter(chapter: Chapter, next: Chapter, at: number, project: Project, entry: Entry, parts?: readonly [string,string]) {
  prepareChapter(project,chapter,entry.date);
  const before={...chapter};
  const definitions=bookDefinitions(project.chapters.map(c=>c.text));
  [chapter.text,next.text]=parts??[chapter.text.slice(0,at),chapter.text.slice(at)];
  repartition([before],[chapter,next],project,entry,Date.now(),definitions,definitions);
}

// Joining preserves word boundaries. Even an empty chapter can carry a
// deficit from earlier today or a count from previous days.
export function joinChapters(chapter: Chapter, next: Chapter, date: string) {
  const a=counters(chapter,date), b=counters(next,date);
  chapter.text=combineChapters([chapter.text,next.text].filter(Boolean));
  Object.assign(chapter,creditFields(date,{entered:a.entered+b.entered,growth:a.growth+b.growth,past:a.past+b.past}));
}

// Count the restored span, excluding the unchanged words on either end.
// A large replacement can grow the document by only a few words.
function restoreSize(before: string, after: string, oldDefs?: Definitions, newDefs?: Definitions) {
  const old=words(before,oldDefs), next=words(after,newDefs);
  const shared=Math.min(old.length,next.length);
  let start=0, end=0;
  while(start<shared && old[start]===next[start])start++;
  while(end<shared-start && old.at(-1-end)===next.at(-1-end))end++;
  return {growth:next.length-old.length, restored:next.length-start-end, size:next.length};
}

// Compare a split and a merge in the same direction. A surviving chapter
// must have given some of its prose to a new ID. Ignore changes in markup.
function movedBoundary(whole: Chapter[], split: Chapter[], oldDefs: Definitions, newDefs: Definitions) {
  if(whole.length===split.length)return false;
  if(whole.length>split.length)return movedBoundary(split,whole,newDefs,oldDefs);
  const originals=new Map(whole.map(c=>[c.id,c]));
  const fragments=split.filter(c=>!originals.has(c.id)).map(c=>words(c.text,newDefs).join(' ')).filter(Boolean);
  return split.some(c=>{
    const old=originals.get(c.id);
    if(!old || chapterSize(old,oldDefs)<=chapterSize(c,newDefs))return false;
    const source=' '+words(old.text,oldDefs).join(' ')+' ';
    return fragments.some(part=>source.includes(' '+part+' '));
  });
}

export function restoreChapters(entry: Entry, project: Project, chapters: Chapter[], now=Date.now()) {
  const oldDefs=bookDefinitions(project.chapters.map(c=>c.text));
  const newDefs=bookDefinitions(chapters.map(c=>c.text));
  const previous=new Map(project.chapters.map(c=>[c.id,c]));
  const removed=new Map(project.removedChapters?.filter(c=>c.credit.date===entry.date).map(c=>[c.id,c]));
  const unchanged=new Set(chapters.filter(c=>previous.get(c.id)?.text===c.text &&
    chapterSize(c,oldDefs)===chapterSize(c,newDefs)).map(c=>c.id));
  const before=project.chapters.filter(c=>!unchanged.has(c.id));
  let retained=chapters.some(c=>removed.has(c.id));
  // Even an unchanged chapter can hold a merged chapter's history. Restore
  // only past credit that hasn't already been carried into the live book.
  let available=project.written===undefined?Infinity:counters(project,entry.date).past;
  for(const c of [...project.chapters,...removed.values()])available-=counters(c,entry.date).past;
  project.chapters=chapters.map(snapshot=>{
    const {id,title,text}=snapshot;
    const old=previous.get(id)??removed.get(id);
    removed.delete(id);
    if(old)return {...old,id,title,text};
    const written=Math.max(0,Math.min(available,counters(snapshot,entry.date).past));
    if(written)retained=true;
    available-=written;
    return {id,title,text,written};
  });
  const after=project.chapters.filter(c=>!unchanged.has(c.id));
  // A split or merge can also revise the prose. A surviving chapter already
  // carries the old counters, so divide them again instead of adding the
  // snapshot's lifetime totals to them. A returning chapter with retained
  // counters or recovered history still owns its own balance.
  const sameText=before.length && after.length && before.map(c=>c.text).join('')===after.map(c=>c.text).join('');
  if(!retained && (sameText || movedBoundary(before,after,oldDefs,newDefs))){
    const incoming=sameText?0:after.reduce((n,c)=>n+restoreSize(previous.get(c.id)?.text??'',c.text,oldDefs,newDefs).restored,0);
    repartition(before,after,project,entry,now,oldDefs,newDefs,incoming);
  }else if(before.length || after.length){
    let growth=0, restored=0;
    const changes=after.map(chapter=>{
      const change=restoreSize(previous.get(chapter.id)?.text??'',chapter.text,oldDefs,newDefs);
      growth+=change.growth;
      restored+=change.restored;
      return {chapter,delta:change.growth};
    });
    // Treat a missing chapter as empty until the day changes. Keep only
    // its counters so restoring another version can reuse its opening size.
    const incoming=new Set(after.map(c=>c.id));
    for(const chapter of before)if(!incoming.has(chapter.id)){
      const delta=-chapterSize(chapter,oldDefs);
      removed.set(chapter.id,{id:chapter.id,...changeCounts(chapter,entry.date,0,delta)});
      growth+=delta;
    }
    for(const {chapter,delta} of changes){
      Object.assign(chapter,changeCounts(chapter,entry.date,sameText?0:smallAddition(delta,restored),delta));
    }
    changeManuscript(entry,project,sameText?0:smallAddition(growth,restored),growth,now);
  }
  if(removed.size)project.removedChapters=[...removed.values()];
  else delete project.removedChapters;
}

export function restoreEntry(entry: Entry, text: string, now=Date.now()) {
  const {growth,restored,size}=restoreSize(entry.text,text);
  const prior=dailyCount(entry,size-growth);
  addEntered(entry,smallAddition(growth,restored),size-growth);
  entry.text=text;
  const count=dailyCount(entry,size);
  if(prior!==count)recordProgress(entry,count,now);
}

// A file is one import, even when headings divide it into short chapters.
export function importProject(entry: Entry, project: Project, now=Date.now()) {
  const definitions=bookDefinitions(project.chapters.map(c=>c.text));
  const sizes=project.chapters.map(c=>chapterSize(c,definitions));
  const growth=sizes.reduce((sum,n)=>sum+n,0);
  if(!growth)return false;
  const entered=smallAddition(growth);
  project.chapters.forEach((chapter,i)=>{
    const size=sizes[i]??0;
    Object.assign(chapter,changeCounts(chapter,entry.date,entered?size:0,size));
  });
  changeManuscript(entry,project,entered,growth,now);
  return true;
}

export function recordImport(entry: Entry, now=Date.now()) {
  const size=countWords(entry.text);
  entry.entered=smallAddition(size);
  entry.peakWords=0;
  if(entry.entered)recordProgress(entry,dailyCount(entry,size),now);
}

export function recordEdit(entry: Entry, text: string, now: number, previousInput=0, inputType='', data?: string | null, selection?: EditSelection) {
  const {size,before,entered}=measureEdit(entry,entry,text,inputType,data,selection);
  addEntered(entry,entered,before);
  entry.text=text;
  if(!text.trim() && !entry.projectWords && entry.startedAt==null)return dailyCount(entry,size);
  return recordProgress(entry,dailyCount(entry,size),now,previousInput);
}

function recordProgress(entry: Entry, count: number, now: number, previousInput=0) {
  entry.startedAt ??= now;
  const prev = previousInput || (entry.timeline.at(-1)?.[0] ?? entry.startedAt);
  const pause = Math.max(0,now - prev);
  if (pause >= 180000) entry.breaks++;
  else if (previousInput) entry.activeMs += pause;
  const previousPeak=entry.peakWords;
  entry.peakWords = Math.max(count,previousPeak);
  const point: TimelinePoint = [now,count];
  const last = entry.timeline.at(-1);
  if (last && Math.floor(last[0]/60000) === Math.floor(now/60000)) entry.timeline[entry.timeline.length-1] = point;
  else if (entry.timeline.length < 5000) entry.timeline.push(point);
  if (entry.completedAt==null && previousPeak < entry.goal && count >= entry.goal) {
    entry.completedAt = now;
    entry.timeTo750Ms = entry.activeMs;
    entry.breaksAtGoal = entry.breaks;
  }
  return count;
}
export function points(entries: Entries, day: string) {
  function base(d: string) {
    const e = entries.get(d);
    if (done(e)) return 2;
    return e && dailyCount(e)>=Math.min(100,e.goal) ? 1 : 0;
  }
  const b = base(day);
  return b + (b>0 ? base(shift(day,-1)) : 0) + (b===2 ? base(shift(day,-2)) : 0);
}
export function streaks(entries: Entries, today: string) {
  const dates = [...entries.values()].filter(e=>done(e) && e.date<=today).map(e=>e.date).sort();
  let current = 0, longest = 0, previous;
  for (const day of dates) {
    current = previous && shift(previous,1)===day ? current+1 : 1;
    longest = Math.max(longest,current);
    previous = day;
  }
  if (!previous || previous < shift(today,-1)) current = 0;
  return {current, longest, total:dates.length};
}
