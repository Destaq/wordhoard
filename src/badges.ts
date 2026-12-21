import {GOAL, words, projectSize, number, plural, dateOf, shift, daysInMonth, dailyCount} from './journal.ts';
import type {Badge, BadgeStats, Entries, Entry, Project, Projects} from './types.ts';

type BadgeDay=Omit<Entry,'timeline'>;
type BadgeRequest={days:BadgeDay[],books:Project[],today:string};

function measure(text:string,vocabulary:Set<string>){
  const tokens=words(text);
  for(const word of tokens)vocabulary.add(word.toLowerCase().replaceAll('’',"'"));
  return tokens.length;
}

function measureDays(entries:Entries|BadgeDay[],today:string,vocabulary:Set<string>){
  const weekdays=new Set<number>(),daily=new Map<string,number>();
  const sorted=[...entries.values()].filter(e=>e.date<=today).sort((a,b)=>a.date.localeCompare(b.date));
  const stats={words:0,days:0,goals:0,best:0,early:0,late:0,fast:0,steady:0,perfect:0,
    minutes:0,dayWords:0,monthWords:0,yearWords:0,months:0,hours:0,nest:0,distinct:0,draft:0,
    newYear:0,returned:0,weekdays:0};
  const history:(typeof stats & {date:string})[]=[];
  let previousGoal,previousDay,current=0,active=0;
  let month,year,monthLength=0,monthGoals=0,monthWords=0,yearWords=0,months=0;
  for(const e of sorted){
    const date=e.date, count=dailyCount(e,measure(e.text,vocabulary));
    // Same as done(), using the count already measured above.
    const met=e.completedAt!=null || Math.max(count,e.peakWords||0)>=(e.goal||GOAL);
    active+=e.activeMs||0;
    stats.hours=Math.floor(active/3600000);
    stats.minutes=Math.max(stats.minutes,Math.floor((e.activeMs||0)/60000));
    if(count || e.peakWords>0)stats.nest=1;
    // Count writing days the same way Stats does, including a goal that
    // was reached before the writer cut the day's text.
    if(count || met){
      if(count>0 && e.startedAt!=null){
        const hour=new Date(e.startedAt).getHours();
        if(hour>=4 && hour<8)stats.early++;
        if(hour>=22 || hour<4)stats.late++;
      }
      daily.set(date,count);
      stats.days++;
      stats.words+=count;
      stats.dayWords=Math.max(stats.dayWords,count);
      stats.distinct=vocabulary.size;
      if(e.projectWords>0)stats.draft=1;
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
        monthWords=monthGoals=0;
        months++;
        stats.months=Math.max(stats.months,months);
      }
      monthWords+=count;
      yearWords+=count;
      stats.monthWords=Math.max(stats.monthWords,monthWords);
      stats.yearWords=Math.max(stats.yearWords,yearWords);
      if(met){
        stats.goals++;
        current=previousGoal && shift(previousGoal,1)===date?current+1:1;
        previousGoal=date;
        stats.best=Math.max(stats.best,current);
        monthGoals++;
        if(monthGoals===monthLength)stats.perfect++;
        if(e.timeTo750Ms!=null && e.timeTo750Ms>0 && e.timeTo750Ms<=1200000)stats.fast++;
        if(!(e.breaksAtGoal??e.breaks) && (e.timeTo750Ms??e.activeMs)>0 && e.startedAt!=null)stats.steady++;
      }
    }
    // The first snapshot to cross a threshold gives the original earning date.
    history.push({date,...stats});
  }
  if(!previousGoal || previousGoal<shift(today,-1))current=0;
  return {stats,daily,history,current};
}

// Badges use accumulated daily credit (`written`).
function measureManuscripts(projects:Projects|Project[]){
  const manuscripts:BadgeStats['manuscripts']=[];
  let biggest=0,chapters=0,library=0,story=0,anthology=0;
  for(const p of projects.values()){
    manuscripts.push({title:p.title,words:projectSize(p)});
    const written=p.written||0;
    biggest=Math.max(biggest,written);
    if(written>=100)library++;
    if(p.kind==='book')chapters=Math.max(chapters,p.chapters.filter(c=>(c.written||0)>=100).length);
    if(p.kind==='story'){
      story=Math.max(story,written);
      if(written>=1000)anthology++;
    }
  }
  return {manuscripts,biggest,chapters,library,story,anthology};
}

export function badgeStats(entries:Entries|BadgeDay[],projects:Projects|Project[],today:string):BadgeStats{
  const vocabulary=new Set<string>();
  const {stats,daily,history,current}=measureDays(entries,today,vocabulary);
  const {manuscripts,biggest,chapters,library,story,anthology}=measureManuscripts(projects);
  const badges:Badge[]=[];
  let group:string;
  // A numeric measurement comes from current manuscript contents, with no
  // reliable date. Named measurements have a history in the daily entries.
  function add(id:number,name:string,desc:string,metric:keyof typeof stats|number,limit=1,unit='day'){
    const dated=typeof metric==='string';
    const value=dated?stats[metric]:metric;
    const earned=value>=limit;
    const earnedOn=earned && dated?history.find(row=>row[metric]>=limit)?.date??null:null;
    badges.push({id,name,desc,group,earned,value,limit,unit,earnedOn});
  }
  group='Beginnings';
  add(0,'The nest','Write your first words.','nest',1,'word');
  add(1,'Hatchling','Reach your daily goal.','goals',1,'goal');
  add(12,'First draft','Write in a manuscript.','draft',1,'word');
  add(13,'Storyteller','Write 500 words of a short story.',story,500,'word');

  group='Streaks';
  for(const [id,name,n] of [[2,'Robin',3],[16,'Wren',5],[3,'Swallow',7],[4,'Kingfisher',14],
    [18,'Arctic tern',30],[17,'Heron',60],[6,'Peacock',100],[32,'Crane',180],[19,'Condor',365],
    [33,'Golden eagle',500],[34,'Lyrebird',750],[35,'Quetzal',1000]] as const)
    add(id,name,`Meet your goal ${number(n)} days in a row.`,'best',n);

  group='Days at the desk';
  for(const [id,name,n] of [[11,'Slow and steady',30],[36,'Badger',100],[37,'Beaver',250],
    [38,'Elephant',365],[39,'Wolf',500],[40,'Moose',750],[41,'Blue whale',1000]] as const)
    add(id,name,`Write on ${number(n)} different days.`,'days',n);

  group='Writing habits';
  add(8,'Early bird','Start between 4 am and 8 am on three days.','early',3);
  add(9,'Night owl','Start between 10 pm and 4 am on three days.','late',3);
  add(10,'Busy bee','Write on every day of the week, over any number of weeks.','weekdays',7);
  add(24,'The return','Start again after seven or more days away.','returned',1,'return');
  add(53,'New page','Write on New Year’s Day.','newYear');
  add(50,'Workhorse','Write 2,500 words in one day.','dayWords',2500,'word');
  add(20,'Hummingbird','Reach your goal in 20 active minutes or less on 10 days.','fast',10);
  add(5,'Still as a fox','Reach your goal without a three-minute pause on 10 days.','steady',10);
  add(51,'Deep focus','Write for 60 active minutes in one day.','minutes',60,'minute');
  add(57,'Hundred hours','Spend 100 hours actively writing.','hours',100,'hour');
  add(15,'Full moon','Meet your goal every day of a calendar month.','perfect',1,'month');
  add(56,'Three full moons','Meet your goal every day of three calendar months.','perfect',3,'month');
  add(52,'All seasons','Write in every month of a calendar year.','months',12,'month');

  group='Manuscripts';
  add(14,'Small library','Write at least 100 words in each of three manuscripts.',library,3,'manuscript');
  add(49,'Anthology','Write at least 1,000 words in each of five short stories.',anthology,5,'story');
  add(7,'Swan','Write ten chapters with at least 100 words each in one book.',chapters,10,'chapter');
  add(48,'Cartographer','Write 20 chapters with at least 100 words each in one book.',chapters,20,'chapter');
  for(const [id,name,n] of [[28,'Acorn',1000],[29,'Sapling',10000],[22,'Novella',25000],
    [30,'Mighty oak',50000],[46,'Novel',80000],[47,'Epic',100000]] as const)
    add(id,name,`Write ${number(n)} words of a single manuscript.`,biggest,n,'word');

  group='Lifetime words';
  for(const [id,name,n] of [[25,'Mushroom',1000],[26,'Forget-me-not',5000],[27,'Poppy',10000],
    [42,'Bluebell',25000],[21,'Hare',50000],[23,'Bear',100000],[43,'Sunflower',250000],
    [44,'Lotus',500000],[31,'Crowned',1000000],[45,'Giant sequoia',2000000]] as const)
    add(id,name,`Write ${number(n)} words across all days.`,'words',n,'word');

  group='Word hoard';
  add(54,'Wordsmith','Use 10,000 different words in your daily pages.','distinct',10000,'word');
  add(58,'The hoard','Write 50,000 words in one calendar month.','monthWords',50000,'word');
  add(59,"Dragon's hoard",'Write 250,000 words in one calendar year.','yearWords',250000,'word');

  const {words:total,days,best,goals}=stats;
  return {badges,totals:{words:total,days,current,best,goals},daily,manuscripts,today};
}

export const awards=(entries:Entries,projects:Projects,today:string)=>badgeStats(entries,projects,today).badges;

// Like the Stats view, use this module as a short-lived local worker. Keep
// DOM imports in renderBadges so a worker only needs the analysis functions.
if(typeof DedicatedWorkerGlobalScope!=='undefined' && self instanceof DedicatedWorkerGlobalScope){
  const scope=self;
  scope.onmessage=({data}:MessageEvent<BadgeRequest>)=>scope.postMessage(badgeStats(data.days,data.books,data.today));
}

let cached:{key:string,entries:Entries,projects:Projects,result:BadgeStats|Promise<BadgeStats>}|null=null;
export function collectionStats(entries:Entries,projects:Projects,today:string){
  const days=[...entries.values()],books=[...projects.values()];
  const key=JSON.stringify([today,days.map(e=>[e.date,e.revision,e.updatedAt]),books.map(p=>[p.id,p.revision,p.updatedAt])]);
  if(cached?.key===key && cached.entries===entries && cached.projects===projects)return cached.result;
  let length=days.reduce((n,e)=>n+e.text.length,0);
  for(const book of books)for(const chapter of book.chapters)length+=chapter.text.length;
  const result=length<100000 || typeof Worker==='undefined'?badgeStats(days,books,today):inWorker(days,books,today);
  cached={key,entries,projects,result};
  return result;
}

function inWorker(days:Entry[],books:Project[],today:string){
  return new Promise<BadgeStats>((resolve,reject)=>{
    let worker:Worker;
    function fallback(){
      worker?.terminate();
      try{resolve(badgeStats(days,books,today));}catch(error){reject(error);}
    }
    try{
      worker=new Worker(import.meta.url,{type:'module',name:'Badge collection'});
      worker.onmessage=(event:MessageEvent<BadgeStats>)=>{worker.terminate();resolve(event.data);};
      worker.onerror=event=>{event.preventDefault();fallback();};
      worker.postMessage({days:days.map(({timeline,...entry})=>entry),books,today} satisfies BadgeRequest);
    }catch{fallback();}
  });
}

const dateLabel=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric'});
function status(b:Badge){
  if(b.earned){
    const date=b.earnedOn?` <time datetime="${b.earnedOn}">${dateLabel.format(dateOf(b.earnedOn))}</time>`:'';
    return `<small>Earned${date}</small>`;
  }
  const target=b.unit==='story'?`${b.limit} stories`:plural(b.limit,b.unit);
  return `<small>${number(b.value)} of ${target}</small><progress aria-hidden="true" max="${b.limit}" value="${b.value}"></progress>`;
}

export async function renderBadges(root:HTMLElement,entries:Entries,projects:Projects,today:string){
  root.innerHTML='<p role="status">Gathering your badges…</p>';
  const loading=root.firstElementChild;
  if(!loading)return;
  const {$,art,icon,recovery}=await import('./ui.ts');
  let modules;
  try{
    modules=await Promise.all([import('./share.ts'),collectionStats(entries,projects,today)]);
  }catch{
    cached=null;
    if(root.contains(loading))root.innerHTML=recovery('Couldn’t open your badges',
      'Wordhoard couldn’t gather your writing milestones.','retry-badges','Your writing is still in the Library.');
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
