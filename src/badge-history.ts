import {badgeCredit,chapterCredit,manuscriptGrowth,credit,dateOf,iso,shift,vocabularyWords,countWords} from './journal.ts';
import {isArticle} from './articles.ts';
import {draftDays} from './drafts.ts';
import {movedTo} from './places.ts';
import {bookDefinitions,type Definitions} from './references.ts';
import type {DayDraft,Entry,Project,WordSet} from './types.ts';

interface TextStats {size:number, vocabulary:Set<string>}
type Page=Pick<DayDraft,'text'|'origins'|'ids'>;
export type Measure=(page:Page,definitions?:Definitions,date?:string,survivors?:WordSet)=>TextStats;

const fold=(word:string)=>word.toLowerCase().replaceAll('’',"'");
const measureText:Measure=(page,definitions,date,survivors)=>{
  const size=countWords(page.text,definitions);
  const typed=page.origins && date?vocabularyWords(page,date,definitions,survivors):[];
  return {size,vocabulary:new Set(typed.map(fold))};
};

// Keep the last collection's parses in the worker. Unchanged pages and
// chapters survive a save, and superseded prose falls out on the next pass.
export class TextCache {
  private texts=new Map<string,TextStats>();

  begin():Measure{
    const old=this.texts, current=new Map<string,TextStats>();
    this.texts=current;
    return (page,definitions,date,survivors)=>{
      const {text,origins,ids}=page;
      // Only reference labels affect which words the counter can see.
      const labels=definitions?.size && text.includes('[')?[...definitions.keys()]:undefined;
      // A closed day can have many chapters. Only include identities in this one.
      const runs=new Set<string>();
      if(survivors && ids)for(const [id] of Object.values(ids))runs.add(id);
      const closed=survivors && [ids,[...runs].map(id=>survivors[id])];
      const key=(origins || labels?JSON.stringify([origins,date,labels,closed]):'')+'\0'+text;
      const stats=current.get(key)??old.get(key)??measureText(page,definitions,date,survivors);
      current.set(key,stats);
      return stats;
    };
  }
}

interface ChapterDay extends Page {activity?:number, words?:number, kind?:DayDraft['kind'], liveRefs?:Definitions}
interface BookDay {chapters:Map<string,ChapterDay>, words?:number}

// Dated drafts are the last copy of each edited chapter on a given day.
// A live credit can also supply a date for older books without drafts.
export function manuscriptHistory(books:Project[],drafts:DayDraft[],today:string,measure:Measure,closedToday=false){
  const openDate=closedToday?undefined:today;
  const dates=new Map<string,Map<string,BookDay>>();
  const stories=new Set<string>(), articles=new Set<string>();
  const latest=new Map<string,string>();
  // Chapters by the days their words were written on.
  const origin=new Map<string,Map<Page,{id:string,refs:Definitions}>>();
  function bookOn(date:string,id:string){
    let day=dates.get(date);
    if(!day)dates.set(date,day=new Map());
    let book=day.get(id);
    if(!book)day.set(id,book={chapters:new Map()});
    return book;
  }
  for(const {date,projectId,rows} of draftDays(drafts)){
    const book=date<=today?bookOn(date,projectId):undefined;
    let updatedAt=0, totalEntered=0, totalGrowth=0, complete=true;
    for(const d of rows.values()){
      const {chapterId,entered,growth,text,kind}=d;
      if(chapterId)latest.set(projectId+'/'+chapterId,date);
      if(!book)continue;
      // Each save carries a running total for the entire manuscript.
      if(d.projectWords!==undefined && d.updatedAt>=updatedAt){
        book.words=d.projectWords;
        updatedAt=d.updatedAt;
      }
      if(!chapterId)continue;
      let amount=d.chapterWords;
      if(!d.origins && entered!==undefined && growth!==undefined){
        amount??=chapterCredit({...d,entered,growth});
        totalEntered+=entered-(d.nonWriting??0);
        totalGrowth+=growth-(d.remainingImport??0)-Math.max(0,d.editGrowth??0);
      }else complete=false;
      book.chapters.set(chapterId,{text,ids:d.ids,origins:d.origins,kind,words:amount,activity:d.activity});
    }
    // Main saved the individual balances without a manuscript total.
    // A cut in one chapter can offset writing in another.
    if(book && complete)book.words??=credit(totalEntered,totalGrowth);
  }
  const manuscripts=books.map(p=>{
    if(p.kind==='story')stories.add(p.id);
    if(isArticle(p))articles.add(p.id);
    const refs=bookDefinitions(p.chapters);
    if(p.credit && p.credit.date<=today){
      const book=bookOn(p.credit.date,p.id);
      if(p.credit.date===openDate || book.words===undefined)book.words=p.frozen===undefined?badgeCredit(p.credit):p.credit.words;
    }
    // Today's drafts can be cached from before a deletion or join.
    const current=openDate && dates.get(openDate)?.get(p.id);
    if(current && p.frozen!==undefined){
      const ids=new Set(p.chapters.map(c=>c.id));
      for(const key of current.chapters.keys())if(!ids.has(key))current.chapters.delete(key);
    }
    let size=0;
    for(const c of p.chapters){
      const tracked=c.written || p.chapters.length===1 && (p.written || p.credit?.words || p.credit?.entered);
      const origins=Array.isArray(c.origins)?c.origins:undefined;
      size+=measure({text:c.text},refs).size;
      const page={text:c.text,ids:c.ids,origins};
      for(const [,,,date] of c.ids && origins || [])if(date){
        let written=origin.get(date);
        if(!written)origin.set(date,written=new Map());
        written.set(page,{id:p.id,refs});
      }
      const last=latest.get(p.id+'/'+c.id);
      if(last && (!c.credit || last>c.credit.date))continue;
      const date=c.credit?.date??p.credit?.date??iso(new Date(p.updatedAt));
      if(date>today)continue;
      const book=bookOn(date,p.id);
      // A newer chapter can change which labels resolve in the live
      // manuscript. Keep the closed day's own text and definitions.
      if(date!==openDate && book.chapters.get(c.id)?.origins)continue;
      const activity=c.credit?(origins?c.credit.activity??c.credit.words:chapterCredit(c.credit)):tracked?undefined:0;
      const amount=origins?c.credit?.words:activity;
      // Historical drafts outlive deleted chapters. Only the manuscript
      // still on the shelf can define links in its current prose.
      // A save after a split can outpace the cached structural draft.
      // Credit at this ID establishes that it has since been edited.
      const kind=activity?undefined:book.chapters.get(c.id)?.kind;
      book.chapters.set(c.id,{text:c.text,ids:c.ids,origins,words:amount,activity,kind,liveRefs:refs});
    }
    return {title:p.title,words:size};
  });
  // Replay definition changes too. Removing a reference from a later
  // chapter mustn't turn yesterday's link label into vocabulary.
  const definitions=new Map<string,Map<string,Definitions>>();
  function references(id:string,book:BookDay){
    let saved=definitions.get(id);
    if(!saved)definitions.set(id,saved=new Map());
    for(const [chapter,row] of book.chapters){
      if(row.text.includes(']:'))saved.set(chapter,bookDefinitions([row]));
      else saved.delete(chapter);
    }
    if(!saved.size)return;
    return new Map([...saved.values()].flatMap(refs=>[...refs]));
  }

  const seen=new Set<string>(), touched=new Map<string,string>();
  const storyWeeks=weeklyStories(stories);
  function day(date:string,entry:Entry|undefined,page:TextStats,count:number,weekStart:number){
    // Compare against earlier dates only. A word may appear in several
    // sources today, including an uncredited one, in any order.
    const introduced=new Set<string>();
    function additions(text:TextStats){
      for(const word of text.vocabulary)if(!seen.has(word))introduced.add(word);
    }
    additions(page);
    const left=entry && movedTo(entry.text);
    // Only main's undivided legacy share needs the manuscript totals in
    // drafts. Modern entries name the accepted manuscripts directly.
    const modern=entry?.origins && entry.manuscripts?.legacy===undefined;
    const writing=new Map(modern?Object.entries(entry.manuscripts??{}):[]);
    // A page can be moved after its day. Devices that hear of it by sync count
    // its words in the manuscript, which has no draft from that day.
    const late=modern && left && ![...dates.get(date)?.get(left)?.chapters.values()??[]].some(c=>c.words)?writing.get(left)??0:0;
    if(left && late)writing.delete(left);
    const budget=Math.min(count,entry?Math.max(0,manuscriptGrowth(entry)-late):0);
    const measured=new Set<string>();
    let hummingbird=0,salmon=0;
    for(const [id,book] of dates.get(date)??[]){
      const limit=modern?writing.get(id)??0:undefined;
      let chapterTotal=0;
      const refs=references(id,book);
      for(const [chapterId,chapter] of book.chapters){
        const key=id+'/'+chapterId, previous=touched.get(key);
        if(!chapter.kind)touched.set(key,date);
        chapterTotal+=chapter.words??0;
        if(!chapter.kind && previous && shift(previous,30)<=date)
          salmon=Math.max(salmon,Math.min(limit??budget,chapter.activity??chapter.words??0));
        if(limit!==0 && chapter.words){
          measured.add(id);
          additions(measure(chapter,chapter.liveRefs??refs,date,entry?.survivors));
        }
      }
      const amount=book.words??chapterTotal;
      if(!modern && amount)writing.set(id,amount);
    }
    // A page turned into an article takes the words of its day along. They
    // were new that day, and they were written on the page.
    const typed=new Set(page.vocabulary);
    for(const [chapter,{id,refs}] of entry && origin.get(date)||[]){
      const own=id===left && articles.has(id);
      if(!own && (!entry?.survivors || measured.has(id)))continue;
      const text=measure(chapter,refs,date,entry?.survivors);
      if(!measured.has(id))additions(text);
      if(own)for(const word of text.vocabulary)typed.add(word);
    }
    for(const amount of writing.values())if(amount>=100)hummingbird++;
    for(const word of introduced)seen.add(word);
    const fresh=introduced.size;
    return {fresh,budget,typed,salmon:Math.min(salmon,budget),
      hummingbird:Math.min(hummingbird,Math.floor(budget/100)),weaverbird:storyWeeks(date,writing,budget,weekStart)};
  }
  return {dates,manuscripts,day};
}

// Reassign earlier weeks when a later week needs the same story. Choosing
// the first title greedily would miss [A or B], [A], [C], [D].
function distinctStories(weeks:Set<string>[]){
  const assigned=new Map<string,Set<string>>();
  function match(week:Set<string>,tried:Set<string>):boolean{
    for(const id of week){
      if(tried.has(id))continue;
      tried.add(id);
      const prior=assigned.get(id);
      if(!prior || match(prior,tried)){
        assigned.set(id,week);
        return true;
      }
    }
    return false;
  }
  return weeks.every(week=>match(week,new Set()));
}

function weeklyStories(stories:Set<string>){
  const totals=new Map<string,number>(), weeks:Set<string>[]=[];
  let start='', best=0;
  return (date:string,writing:Map<string,number>,budget:number,weekStart:number)=>{
    if(!budget || best===4)return best;
    const week=shift(date,-((dateOf(date).getDay()-weekStart+7)%7));
    if(start!==week){
      if(!start || shift(start,7)!==week)weeks.length=0;
      weeks.push(new Set());
      if(weeks.length>4)weeks.shift();
      totals.clear();
      start=week;
    }
    const current=weeks.at(-1);
    if(!current)return best;
    for(const [id,amount] of writing){
      if(!stories.has(id) || current.has(id))continue;
      const n=(totals.get(id)??0)+Math.min(budget,amount);
      totals.set(id,n);
      if(n>=1000)current.add(id);
    }
    for(let n=weeks.length;n>best;n--)if(distinctStories(weeks.slice(-n)))best=n;
    return best;
  };
}
