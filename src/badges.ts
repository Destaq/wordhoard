import { loading as loadingScreen } from './loading.ts';
import {number,plural,calendarLabel,dateOf,shift,daysInMonth,badgeCount,badgeDuration,badgeWritten,metGoal,streaks} from './journal.ts';
import {formatOf} from './articles.ts';
import {manuscriptHistory,TextCache,type Measure} from './badge-history.ts';
import {createSessions} from './sessions.ts';
import {Vocabulary,type JournalVocabulary} from './vocabulary.ts';
import type {Badge,BadgeStats,DayDraft,Entries,Entry,Project,Projects} from './types.ts';

type CollectionStats=BadgeStats & JournalVocabulary;
type BadgeRequest={days?:Entry[],current?:Entry,books:Project[],today:string,drafts?:DayDraft[],weekStart:number};

function measureDays(rows:Entries,today:string,books:ReturnType<typeof manuscriptHistory>,
    measure:Measure,weekStart:number){
  const weekdays=new Set<number>(),daily=new Map<string,number>();
  const dates=new Set([...rows.keys(),...books.dates.keys()]);
  const sessions=createSessions();
  const vocabulary=new Vocabulary(), goals:string[]=[];
  const stats={words:0,days:0,goals:0,best:0,early:0,late:0,sitting:0,hummingbird:0,perfect:0,
    minutes:0,dayWords:0,monthWords:0,yearWords:0,months:0,hours:0,nest:0,distinct:0,draft:0,
    newYear:0,returned:0,weekdays:0,leapDay:0,nightjar:0,salmon:0,weaverbird:0,
    newInMonth:0,newStreak:0};
  const history:(typeof stats & {date:string})[]=[];
  let previousGoal,previousDay,current=0,active=0,words=0;
  let month,year,monthLength=0,monthGoals=0,monthWords=0,yearWords=0,months=0;
  let lastNew, newRun=0, newWords=0;
  for(const date of [...dates].sort()){
    if(date>today)break;
    const e=rows.get(date);
    const page=measure(e??{text:''},undefined,date,e?.survivors);
    const count=e?badgeCount(e,page.size):0;
    // Even a date with no credit introduces words and can reset a
    // chapter's inactivity period.
    const {fresh,budget,typed,salmon,weaverbird,hummingbird}=books.day(date,e,page,count,weekStart);
    if(!e)continue;
    vocabulary.record(date,{size:page.size,vocabulary:typed});
    const reached=metGoal(e,count);
    if(reached)goals.push(date);
    if(count || reached)daily.set(date,count);
    words+=count;
    const duration=badgeDuration(e);
    active+=duration;
    stats.hours=Math.floor(active/3600000);
    stats.minutes=Math.max(stats.minutes,Math.floor(duration/60000));
    const {startedAt}=e;
    const {sitting,nightjar}=sessions(e,count);
    // A later cut can take the day below its goal, not the sitting with it.
    stats.sitting=sitting;
    if(count || e.peakWords>0)stats.nest=1;
    if(count || reached){
      stats.nightjar=nightjar;
      stats.hummingbird=Math.max(stats.hummingbird,hummingbird);
      stats.salmon=Math.max(stats.salmon,salmon);
      stats.weaverbird=weaverbird;
      if(count && date.endsWith('-02-29'))stats.leapDay=1;
      if(fresh){
        stats.distinct+=fresh;
        newRun=lastNew && shift(lastNew,1)===date?newRun+1:1;
        lastNew=date;
        stats.newStreak=Math.max(stats.newStreak,newRun);
      }
      if(count>0 && startedAt!=null){
        const hour=new Date(startedAt).getHours();
        if(hour>=4 && hour<8)stats.early++;
        if(hour>=22 || hour<4)stats.late++;
      }
      stats.days++;
      stats.words+=count;
      stats.dayWords=Math.max(stats.dayWords,count);
      if(budget)stats.draft=1;
      if(date.endsWith('-01-01'))stats.newYear=1;
      if(previousDay && shift(previousDay,8)<=date)stats.returned=1;
      previousDay=date;
      weekdays.add(dateOf(date).getDay());
      stats.weekdays=weekdays.size;

      if(year!==date.slice(0,4)){
        year=date.slice(0,4);
        yearWords=months=0;
      }
      if(month!==date.slice(0,7)){
        month=date.slice(0,7);
        monthLength=daysInMonth(month);
        monthWords=monthGoals=newWords=0;
        months++;
        stats.months=Math.max(stats.months,months);
      }
      newWords+=fresh;
      stats.newInMonth=Math.max(stats.newInMonth,newWords);
      monthWords+=count;
      yearWords+=count;
      stats.monthWords=Math.max(stats.monthWords,monthWords);
      stats.yearWords=Math.max(stats.yearWords,yearWords);
      if(reached){
        stats.goals++;
        current=previousGoal && shift(previousGoal,1)===date?current+1:1;
        previousGoal=date;
        stats.best=Math.max(stats.best,current);
        monthGoals++;
        if(monthGoals===monthLength)stats.perfect++;
      }
    }
    // The first snapshot to cross a threshold gives the original earning date.
    history.push({date,...stats});
  }
  const streak=streaks(goals,today);
  const totals={words,days:daily.size,current:streak.current,best:streak.longest,goals:streak.total};
  return {stats,daily,history,totals,report:vocabulary.report};
}

// Manuscript badges use the credit still present in each chapter.
function measureManuscripts(projects:Project[]){
  let biggest=0,chapters=0,library=0,story=0,anthology=0;
  for(const p of projects){
    const written=badgeWritten(p);
    biggest=Math.max(biggest,written);
    if(written>=100)library++;
    if(formatOf(p)==='book')chapters=Math.max(chapters,p.chapters.filter(c=>badgeWritten(c)>=100).length);
    if(p.kind==='story'){
      story=Math.max(story,written);
      if(written>=1000)anthology++;
    }
  }
  return {biggest,chapters,library,story,anthology};
}

export function badgeStats(entries:Entries|Entry[],projects:Projects|Project[],today:string,
    drafts:DayDraft[]=[],weekStart=1,cache=new TextCache()):CollectionStats{
  const measure=cache.begin();
  const books=[...projects.values()];
  const rows=Array.isArray(entries)?new Map(entries.map(e=>[e.date,e])):entries;
  const historyBooks=manuscriptHistory(books,drafts,today,measure,!!rows.get(today)?.survivors);
  const {manuscripts}=historyBooks;
  const {stats,daily,history,totals,report}=measureDays(rows,today,historyBooks,measure,weekStart);
  const {biggest,chapters,library,story,anthology}=measureManuscripts(books);
  const badges:Badge[]=[];
  let group:string;
  // A numeric measurement comes from current manuscript contents, with no
  // reliable date. Named measurements have a history in the daily entries.
  function add(id:number,key:string,name:string,desc:string,metric:keyof typeof stats|number,limit=1,unit='day'){
    const dated=typeof metric==='string';
    const value=dated?stats[metric]:metric;
    const earned=value>=limit;
    const earnedOn=earned && dated?history.find(row=>row[metric]>=limit)?.date??null:null;
    badges.push({id,key,name,desc,group,earned,value,limit,unit,earnedOn});
  }
  group='Beginnings';
  add(0,'the-nest','The nest','Write your first words.','nest',1,'word');
  add(1,'hatchling','Hatchling','Reach your daily goal.','goals',1,'goal');
  add(12,'first-draft','First draft','Write in a manuscript.','draft',1,'word');
  add(13,'storyteller','Storyteller','Write 500 words of a short story.',story,500,'word');

  group='Streaks';
  for(const [id,key,name,n] of [[2,'robin','Robin',3],[16,'wren','Wren',5],[3,'swallow','Swallow',7],[4,'kingfisher','Kingfisher',14],
    [18,'arctic-tern','Arctic tern',30],[17,'heron','Heron',60],[6,'peacock','Peacock',100],[32,'crane','Crane',180],[19,'condor','Condor',365],
    [33,'golden-eagle','Golden eagle',500],[34,'lyrebird','Lyrebird',750],[35,'quetzal','Quetzal',1000]] as const)
    add(id,key,name,`Meet your goal ${number(n)} days in a row.`,'best',n);

  group='Days at the desk';
  for(const [id,key,name,n] of [[11,'slow-and-steady','Slow and steady',30],[36,'badger','Badger',100],[37,'beaver','Beaver',250],
    [38,'elephant','Elephant',365],[39,'wolf','Wolf',500],[40,'moose','Moose',750],[41,'blue-whale','Blue whale',1000]] as const)
    add(id,key,name,`Write on ${number(n)} different days.`,'days',n);

  group='Writing habits';
  add(8,'early-bird','Early bird','Start between 4 am and 8 am on three days.','early',3);
  add(9,'night-owl','Night owl','Start between 10 pm and 4 am on three days.','late',3);
  add(10,'busy-bee','Busy bee','Write on all seven days of the week. They don’t have to be in a row.','weekdays',7);
  add(24,'the-return','The return','Write again after at least a week away.','returned',1,'return');
  add(53,'new-page','New page','Write on New Year’s Day.','newYear');
  add(62,'leapfrog','Leapfrog','Write on February 29.','leapDay');
  add(63,'nightjar','Nightjar','Write past midnight in the same session.','nightjar',1,'session');
  add(50,'workhorse','Workhorse','Write 2,500 words in one day.','dayWords',2500,'word');
  add(20,'hummingbird','Hummingbird','Write at least 100 words in each of three manuscripts in one day.','hummingbird',3,'manuscript');
  add(5,'still-fox','Still as a fox','Write 1,000 words in one sitting with no pause longer than five minutes.','sitting',1000,'word');
  add(51,'deep-focus','Deep focus','Log an hour of active writing in a day.','minutes',60,'minute');
  add(57,'hundred-hours','A hundred hours','Spend 100 hours actively writing.','hours',100,'hour');
  add(15,'full-moon','Full moon','Meet your goal every day of a calendar month.','perfect',1,'month');
  add(56,'three-full-moons','Three full moons','Meet your goal every day of three calendar months.','perfect',3,'month');
  add(52,'all-seasons','All seasons','Write in every month of a calendar year.','months',12,'month');

  group='Manuscripts';
  add(14,'small-library','Small library','Write at least 100 words in each of three manuscripts.',library,3,'manuscript');
  add(49,'anthology','Anthology','Write at least 1,000 words in each of five short stories.',anthology,5,'story');
  add(60,'salmon','Salmon',"Leave a chapter alone for 30 days, then add 500 words in a day.",'salmon',500,'word');
  add(61,'weaverbird','Weaverbird','Write 1,000 words a week for four weeks in a row, each week on a different short story.','weaverbird',4,'week');
  add(7,'swan','Swan','Write ten chapters with at least 100 words each in one book.',chapters,10,'chapter');
  add(48,'cartographer','Cartographer','Write 20 chapters with at least 100 words each in one book.',chapters,20,'chapter');
  for(const [id,key,name,n] of [[28,'acorn','Acorn',1000],[29,'sapling','Sapling',10000],[22,'novella','Novella',25000],
    [30,'mighty-oak','Mighty oak',50000],[46,'novel','Novel',80000],[47,'epic','Epic',100000]] as const)
    add(id,key,name,`Write ${number(n)} words in one manuscript.`,biggest,n,'word');

  group='Lifetime words';
  for(const [id,key,name,n] of [[25,'mushroom','Mushroom',1000],[26,'forget-me-not','Forget-me-not',5000],[27,'poppy','Poppy',10000],
    [42,'bluebell','Bluebell',25000],[21,'foxglove','Foxglove',50000],[43,'sunflower','Sunflower',100000],[44,'lotus','Lotus',250000],
    [23,'rowan','Rowan',500000],[31,'baobab','Baobab',1000000],[45,'giant-sequoia','Giant sequoia',2000000]] as const)
    add(id,key,name,`Write ${number(n)} words in total.`,'words',n,'word');

  // Different forms count separately (king, kings). Shakespeare's complete
  // works have about 31,500 (Efron and Thisted, 1976). Texts up to 350,000
  // words by single novelists have at most about 22,000. The first 1,000
  // take a few thousand words of prose, then new words come ever slower.
  group='Word hoard';
  add(65,'jackdaw','Jackdaw',"For 30 days in a row, use at least one word you haven’t used here before.",'newStreak',30);
  add(64,'bowerbird','Bowerbird',"In one calendar month, use 1,000 words you haven’t used here before.",'newInMonth',1000,'word');
  add(54,'wordsmith','Wordsmith','Use 5,000 different words.','distinct',5000,'word');
  add(66,'lexicon','Lexicon','Use 10,000 different words.','distinct',10000,'word');
  add(55,'unlocked','Unlocked','Use 20,000 different words.','distinct',20000,'word');
  add(58,'the-hoard','The hoard','Write 50,000 words in one calendar month.','monthWords',50000,'word');
  add(67,'wyrm','Wyrm','Write 100,000 words in one calendar month.','monthWords',100000,'word');
  add(59,'dragons-hoard',"Dragon's hoard",'Write 250,000 words in one calendar year.','yearWords',250000,'word');

  return {badges,totals,daily,manuscripts,today,...report};
}

export const awards=(entries:Entries,projects:Projects,today:string,drafts?:DayDraft[],weekStart?:number)=>
  badgeStats(entries,projects,today,drafts,weekStart).badges;

// Reuse the worker's vocabulary cache across saves. Dated drafts only
// need to cross the worker boundary when a new history has been loaded.
if(typeof DedicatedWorkerGlobalScope!=='undefined' && self instanceof DedicatedWorkerGlobalScope){
  const scope=self, cache=new TextCache();
  let history:DayDraft[]=[], past:Entry[]=[];
  scope.onmessage=({data}:MessageEvent<BadgeRequest>)=>{
    if(data.drafts)history=data.drafts;
    if(data.days)past=data.days;
    const days=data.current?[...past,data.current]:past;
    scope.postMessage(badgeStats(days,data.books,data.today,history,data.weekStart,cache));
  };
}

const noDrafts:DayDraft[]=[];
let cached:{key:string,entries:Entries,projects:Projects,drafts:DayDraft[],result:CollectionStats|Promise<CollectionStats>}|null=null;
export function collectionStats(entries:Entries,projects:Projects,today:string,drafts=noDrafts,weekStart=1){
  const days=[...entries.values()].filter(e=>e.date<today), current=entries.get(today), books=[...projects.values()];
  const pastKey=JSON.stringify(days.map(e=>[e.date,e.revision,e.updatedAt,!!e.survivors]));
  const key=JSON.stringify([today,weekStart,current?.revision,current?.updatedAt,!!current?.survivors,books.map(p=>[p.id,p.revision,p.updatedAt])])+pastKey;
  if(cached?.key===key && cached.entries===entries && cached.projects===projects && cached.drafts===drafts)return cached.result;
  const result=typeof Worker==='undefined'?badgeStats(entries,books,today,drafts,weekStart):
    inWorker({days,current,books,today,drafts,weekStart},entries,pastKey);
  cached={key,entries,projects,drafts,result};
  return result;
}

let idle:{worker:Worker,drafts?:DayDraft[],entries:Entries,pastKey:string}|undefined;
function inWorker(request:BadgeRequest,entries:Entries,pastKey:string){
  const {books,today,drafts,weekStart}=request;
  return new Promise<CollectionStats>((resolve,reject)=>{
    const available=idle;
    idle=undefined;
    let worker:Worker;
    function fallback(){
      worker?.terminate();
      try{resolve(badgeStats(entries,books,today,drafts,weekStart));}catch(error){reject(error);}
    }
    try{
      worker=available?.worker??new Worker(import.meta.url,{type:'module',name:'Badge collection'});
      worker.onmessage=(event:MessageEvent<CollectionStats>)=>{
        worker.onmessage=worker.onerror=null;
        if(idle)worker.terminate();
        else idle={worker,drafts,entries,pastKey};
        resolve(event.data);
      };
      worker.onerror=event=>{event.preventDefault();fallback();};
      // A typical save changes today's trace only. Keep the older
      // timelines in the worker instead of copying years of samples.
      if(available?.entries===entries && available.pastKey===pastKey)delete request.days;
      if(available?.drafts===drafts)delete request.drafts;
      worker.postMessage(request);
    }catch{fallback();}
  });
}

export async function savedBadges(entries:Entries,projects:Projects,today:string){
  const [{badgeDrafts,unsaved},{startOfWeek},{permanentBadges}]=await Promise.all([
    import('./store.ts'),import('./ui.ts'),import('./badge-records.ts')
  ]);
  // A backup may include dated chapters without their live manuscript.
  const drafts=await badgeDrafts(today);
  // A writer may have resumed while history was loading. The next save
  // will schedule a check against the confirmed version.
  if(unsaved())throw Error('Waiting for your edits to save.');
  return permanentBadges(await collectionStats(entries,projects,today,drafts,startOfWeek()));
}

const dateLabel=calendarLabel('en-US',{month:'short',day:'numeric',year:'numeric'});
function status(b:Badge){
  if(b.earned){
    const date=b.earnedOn?` <time datetime="${b.earnedOn}">${dateLabel(b.earnedOn)}</time>`:'';
    return `<small>Earned${date}</small>`;
  }
  const target=b.unit==='story'?`${b.limit} stories`:plural(b.limit,b.unit);
  return `<small>${number(b.value)} of ${target}</small><progress aria-hidden="true" max="${b.limit}" value="${b.value}"></progress>`;
}

export async function renderBadges(root:HTMLElement,entries:Entries,projects:Projects,today:string,flush?:()=>Promise<void>){
  root.innerHTML=loadingScreen('Loading badges…');
  const loading=root.firstElementChild;
  if(!loading)return;
  const {$,art,icon,recovery}=await import('./ui.ts');
  let modules;
  try{
    await flush?.();
    modules=await Promise.all([import('./share.ts'),savedBadges(entries,projects,today)]);
  }catch{
    cached=null;
    if(root.contains(loading))root.innerHTML=recovery('Couldn’t open your badges',
      'Wordhoard couldn’t check which badges you’ve earned.','retry-badges','Your writing is still in the Library.');
    return;
  }
  if(!root.contains(loading))return;
  const [{shareProfile},data]=modules;
  const {badges}=data;
  const count=badges.filter(b=>b.earned).length;
  root.innerHTML=`<div class="page-top">
      <div class="badge-title"><h1>Badges</h1><span class="muted">${count} of ${badges.length} earned</span></div>
      <button type="button" class="btn" id="share-profile" aria-haspopup="dialog">${icon('image')}Share profile</button>
    </div>
    <div class="tabs" role="group" aria-label="Filter badges">${['All','Earned','To discover'].map((f,i)=>
      `<button type="button" class="tab" aria-pressed="${i===0}" data-filter="${i}">${f}</button>`).join('')}</div>
    <div id="collection"></div>`;
  $('#share-profile',root).onclick=()=>shareProfile(data);
  const badge=(b:Badge)=>`<div class="badge ${b.earned?'earned':''}">
    <div>${art(b.id)}${b.earned?icon('circle-check'):''}</div>
    <h3>${b.name}</h3><span>${b.desc}</span>${status(b)}</div>`;
  function draw(f:number){
    const groups=new Map<string,string[]>();
    for(const b of badges){
      if(f && b.earned!==(f===1))continue;
      const items=groups.get(b.group)??[];
      items.push(badge(b));
      groups.set(b.group,items);
    }
    $('#collection',root).innerHTML=Array.from(groups,([group,items])=>
      `<section class="award-group"><h2>${group}</h2><div class="collection">${items.join('')}</div></section>`).join('') ||
      `<div class="empty">${art(f===1?0:31)}<h2>${f===1?'Your first badge awaits':'Collection complete'}</h2>
      <p>${f===1?'Write a few words to earn the nest.':'You earned every badge.'}</p></div>`;
  }
  const filters=root.querySelectorAll<HTMLButtonElement>('[data-filter]');
  filters.forEach(button=>button.onclick=()=>{
    filters.forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
    draw(Number(button.dataset.filter));
  });
  draw(0);
}
