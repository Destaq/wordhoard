import { isRecord } from './types.ts';
import type { Chapter, DatedChapter, EditSelection, EntriesResponse, Entry, ImportRequest, ImportResponse, Project, ProjectsResponse } from './types.ts';
import type { Pending } from './store.ts';
import type { Editor } from './editor.ts';
import { $,escape as esc,icon,ib,btn,art,modal,dialogId,popup,recovery as recoveryScreen,showRecovery,tell,download,remember,read } from './ui.ts';
import { blankEntry,iso,fullDate,pad,monthTitle,daysInMonth,monthShift,dailyCount,countWords,plainWords,chapterSize,projectSize,plural,number,recordEdit,recordManuscriptEdit,splitChapter,joinChapters,restoreChapters,restoreEntry,importProject,done,hasEntry,placeholder } from './journal.ts';
import { api,listenForLaunch,differentJournal,expired,loadAll,importWriting,checkImport,UnconfirmedImport,SaveError,entries,projects,goal,entryFor,setGoal,endWritingDay,canMark,mark,stage,rejected,flush,dirty,problem,discardLocal,canReopen,pendingDrafts,reopenSaved,keepDictation,discardDraft,drafts,unsaved } from './store.ts';
import { chapterError,exportBackup,exportText,previewImport } from './transfer.ts';
import { renderInsights } from './insights.ts';
import { searchFor,highlight,chapterHits } from './search.ts';
import { renderBadges } from './badges.ts';
import { watchBadges } from './celebrate.ts';
import { setupTools } from './tools.ts';
import { nativeProgress,setupNative,showNativeSettings,stopDictation } from './native.ts';
import { createEditor,installClipboard,plainText,speechEdit,splitMarkdown,formattingHelp } from './editor.ts';
import { markdown,htmlDocument,safeLink,combineChapters,exportMarkdown } from './markdown.ts';
import { blocks,splitPoint } from './blocks.ts';
import { bookDefinitions,chapterMarkdown } from './references.ts';

type Page = 'write' | 'library' | 'stats' | 'badges' | 'settings';
type Destination = Page | 'today' | 'day' | 'project';
interface Options {
  date?: string
  day?: string
  id?: string
  chapter?: string
  pos?: number
  shelf?: string
  query?: string
  journalMonth?: string
  rowLimit?: number
  scroll?: number
}
interface Route { where: Destination, options: Options }
interface Manuscript { readonly project: Project, readonly chapter: Chapter }
interface Writer { editor: Editor, manuscript: Manuscript | null, entry: Entry }

const desktop=location.protocol==='wordhoard:' || navigator.userAgent.endsWith(' Wordhoard');
const main=$('#main'), dock=$('#dock'), root=document.documentElement;
let initialized=false;
const prefs={theme:'day',face:'serif',size:21,spacing:1.75,typewriter:true,count:true,spell:false};
function setPreference(key: string, value: unknown){
  if((key==='theme' || key==='face') && typeof value==='string')prefs[key]=value;
  if((key==='size' || key==='spacing') && typeof value==='number')prefs[key]=value;
  if((key==='typewriter' || key==='count' || key==='spell') && typeof value==='boolean')prefs[key]=value;
}
const style=read('style');
if(isRecord(style))for(const [key,value] of Object.entries(style))setPreference(key,value);
const theme=read('theme',prefs.theme);
if(['day','cream','night','auto'].includes(theme))prefs.theme=theme;
const editor=()=>document.querySelector<Editor>('#editor');
const input=(selector: string)=>$<HTMLInputElement>(selector);
let today=iso(), date=today, month=today.slice(0,7), page: Page='write', previousInput=0, pinned='', focusMode=false;
let active: Manuscript | null=null, managed: Project | undefined;
let writer: Writer | undefined, finishing: Promise<boolean> | undefined;
let tool: ReturnType<typeof setupTools>;
let unplaced='';
let shelf='projects', query='', journalMonth='', rowLimit=60;
let upload: ReturnType<typeof previewImport> | null=null, preview: Project | Entry | undefined;
let pendingCursor: number | undefined, disposeInsights: (()=>void) | undefined;

const sortedDays=()=>[...entries.values()].filter(hasEntry).sort((a,b)=>b.date.localeCompare(a.date));
const sortedBooks=()=>[...projects.values()].sort((a,b)=>b.updatedAt-a.updatedAt);
const chapterName=(p: Project,c: Chapter)=>c.title||(p.kind==='book'?'Chapter ':'Scene ')+(p.chapters.indexOf(c)+1);
const monthKeys=()=>Array.from({length:daysInMonth(month)},(_,i)=>month+'-'+pad(i+1));
const target=()=>active?.chapter??entryFor(date);
const otherChapters=({project,chapter}: Manuscript)=>project.chapters.filter(c=>c!==chapter).map(c=>c.text);
function readingText(text: string){
  if(!active || !text.includes('['))return text;
  const {project,chapter}=active;
  return chapterMarkdown(project.chapters.map(c=>c===chapter?text:c.text),project.chapters.indexOf(chapter));
}
const downloadMarkdown=(name: string,text: string)=>download(name+'.md',exportMarkdown(text));
const writing=()=>page==='write' && (!!active || date===today);

function rememberPlace(){
  const ed=editor();
  if(!active || !ed || ed.dataset.chapter!==active.chapter.id)return;
  const {project,chapter}=active;
  remember('place-'+project.id,{id:chapter.id,pos:ed.selectionStart});
  remember('cursor-'+chapter.id,ed.selectionStart);
}
window.addEventListener('pagehide',rememberPlace);
document.addEventListener('visibilitychange',()=>{if(document.hidden)rememberPlace();});
// Keep navigation in memory so search phrases and private titles stay out of URLs.
const routes=new Map<string,Route>();
let route: string | undefined, pendingPop: string | undefined;
let navigation=0;
function currentRoute(): Route | undefined {
  if(page==='library')return {where:page,options:{shelf,query,journalMonth,rowLimit,scroll:scrollY}};
  if(page==='write')return active?{where:'project',options:{id:active.project.id,chapter:active.chapter.id}}:{where:'day',options:{date}};
  return route?routes.get(route):undefined;
}
function pushRoute(where: Destination,options: Options,pop?: string){
  if(pop){route=pop;return;}
  // Back/Forward already moved the browser while this save was in flight.
  // Don't push a new entry over the destination (and lose Forward).
  if(pendingPop)return;
  const replace=!route;
  route=crypto.randomUUID();
  routes.set(route,{where,options});
  window.history[replace?'replaceState':'pushState']({route},'');
}
window.addEventListener('popstate',ev=>{
  const id: unknown=ev.state?.route;
  if(typeof id!=='string')return;
  const dest=routes.get(id);
  if(!dest)return;
  pendingPop=id;
  go(dest.where,dest.options,id).catch(report).finally(()=>{
    if(pendingPop!==id)return;
    pendingPop=undefined;
    if(route!==id)window.history.pushState({route},'');
  });
});
function applyStyle(){
  root.dataset.theme=prefs.theme;
  root.dataset.face=prefs.face;
  root.style.setProperty('--size',(prefs.size/16)+'rem');
  root.style.setProperty('--leading',String(prefs.spacing));
  const ed=editor();
  if(ed)ed.spellcheck=prefs.spell;
  $('#wordcount').hidden=!prefs.count;
}
function status(){
  const issue=problem(),pending=dirty();
  $('#save').classList.toggle('error',!!issue);
  $('#save').innerHTML=issue?icon('history')+'Save failed · Review':pending?icon('clock-3')+'Saving…':icon('lock-keyhole')+(active?.project.revision||entries.get(date)?.revision?'Saved locally':'Private');
}
function updateCount(){
  const e=entries.get(date),count=dailyCount(e);
  if(date===today)nativeProgress(today,count);
  const el=$('#wordcount');
  el.classList.toggle('complete',done(e));
  el.innerHTML=(done(e)?icon('circle-check'):'')+plural(count,'word')+(active?' today':'');
  el.title=(e?.projectWords?plural(e.projectWords,'word')+' from manuscripts · ':'')+'Daily goal of '+number(e?.goal||goal)+' · View stats';
  const total=document.querySelector('#chapterTotal');
  if(active && total)total.textContent=plural(chapterSize(active.chapter,editor()?.definitions),'word');
  status();
}
window.addEventListener('savestate',status);
window.addEventListener('goalupdated',()=>{
  if(writing()){calendar();updateCount();}
});
const changeStatus=()=>$('#change-status');
const freshLink='Double-click Open Wordhoard.command for a fresh link.';
const otherVersion=desktop?'A different version was saved on this Mac.':'Another tab saved a different version.';
function journalRecovery(retry:string,options=''){
  return recoveryScreen('This is a different journal',
    dirty()?'Your draft is still here. Wordhoard won’t save it to the other journal.':'This tab belongs to another journal.',
    retry,'Reopen the original journal and try again.',options);
}
function recovery(title:string,reason:string,retry:string,detail:string,options=''){
  if(differentJournal)return journalRecovery(retry,options);
  return recoveryScreen(title,reason,retry,!desktop && expired?freshLink:detail,options);
}
let reviewId: number | undefined;
function speechIssue(){
  popup('Copy your dictation',`<p>The original document changed and there’s no room for a draft. Copy these words before continuing.</p>
    <label>Unsaved dictation<textarea readonly rows="6">${esc(unplaced)}</textarea></label>
    <div class="actions">${btn('copied-speech','I’ve copied it')}</div>`);
}
// Block new recordings while navigation, rollover or Quit waits for the
// current recognition result and its save. Concurrent requests share the wait.
function finishWriting(){
  finishing??=(stopDictation()??flush()).finally(()=>{finishing=undefined;});
  return finishing;
}
function saveIssue(){
  const issue=problem(), conflict=issue?.conflict;
  if(!modal.open){
    popup('Couldn’t save your writing','');
    reviewId=dialogId;
  }
  const reason=conflict?otherVersion:!issue?'Your latest edits are still waiting to be saved.':
    desktop?'Wordhoard couldn’t write your latest changes to this Mac.':'This tab couldn’t send your latest edits to Wordhoard.';
  const detail=canReopen()?'If you open the saved version, your draft will stay in Settings until you discard it.':
    !issue?'Once your writing is saved, submit this change again.':
    !desktop && issue instanceof SaveError && issue.status===403?freshLink:
    rejected()?issue.message:'Keep this '+(desktop?'window':'tab')+' open until your writing is saved.';
  showRecovery(recovery(issue?'Couldn’t save your writing':'Save your writing first',reason,'retry',detail,
    btn('draft','Download my draft','download','text-btn')+(canReopen()?btn('reload-version','Open saved version','','text-btn'):'')));
}
async function go(where: Destination,options: Options={},pop?: string){
  if(!initialized)return;
  if(pop){
    const original=writer;
    while(operation){
      if(!await operation || pendingPop!==pop || modal.open)return;
    }
    // Back then Forward can return to the same history entry after a
    // chapter change has already replaced the editor underneath it.
    if(pop===route && writer===original)return;
  }
  if(locked())return;
  if(page==='write')rememberPlace();
  const owner=dialogId, request=++navigation;
  const ready=await finishWriting();
  if(locked() || owner!==dialogId || request!==navigation || (pop && pendingPop!==pop))return;
  if(unplaced)return speechIssue();
  if(!ready || dirty())return saveIssue();
  showPage(where,options,pop);
}
function showPage(where: Destination,options: Options={},pop?: string){
  const current=currentRoute();
  today=iso();
  if(route && current)routes.set(route,current);
  if(where==='write') {
    where=active?'project':'today';
    if(active)options={id:active.project.id,chapter:active.chapter.id};
  }
  let next: Manuscript | undefined;
  let cursor=options.pos;
  if(where==='project'){
    const project=options.id?projects.get(options.id):undefined;
    const first=project?.chapters[0];
    if(!project || !first)return tell('This project has no chapters.');
    const place=read('place-'+project.id);
    const last=isRecord(place)?place.id:undefined;
    const chapter=project.chapters.find(c=>c.id===(options.chapter||last))||first;
    next={project,chapter};
    const position=isRecord(place) && last===chapter.id && typeof place.pos==='number'?place.pos:0;
    cursor??=read('cursor-'+chapter.id,position);
  }
  pushRoute(where,options,pop);
  disposeInsights?.();disposeInsights=undefined;
  pendingCursor=cursor;
  modal.close(); setFocus(false,false);
  previousInput=0;
  writer?.editor.dispose();writer=undefined;
  if(where==='today' || where==='day' || where==='project'){
    active=next??null;
    if(active)remember('last-book',active.project.id);
    date=active?today:options.date||today;
    month=date.slice(0,7);
    page='write';
  }else page=where;
  document.querySelectorAll<HTMLElement>('[data-go]').forEach(el=>{
    if(el.dataset.go===page)el.setAttribute('aria-current','page');
    else el.removeAttribute('aria-current');
  });
  const title=page==='write'?active?.project.title||fullDate(date):page.charAt(0).toUpperCase()+page.slice(1);
  document.title=title+' · Wordhoard';
  dock.hidden=page!=='write';
  main.className=page;
  main.innerHTML='';
  if(page==='write') showWriter();
  if(page==='library'){
    shelf=options.shelf||'projects';query=options.query||'';rowLimit=options.rowLimit||60;
    journalMonth=options.journalMonth||'';showLibrary();
  }
  if(page==='stats'){
    main.innerHTML='<h1>Stats</h1><div id="insights"></div>';
    disposeInsights=renderInsights($('#insights'),{entries,projects,today,day:options.day,projectId:options.id,onDay:d=>go('day',{date:d})});
  }
  if(page==='badges')renderBadges(main,entries,projects,today);
  if(page==='settings')settings();
  if(page!=='write')main.focus({preventScroll:true});
  window.scrollTo(0,options.scroll||0);
}
function manuscriptHeading({project}: Manuscript){
  return `<div class="project-top"><div class="trail"><button class="back" data-go="library" aria-label="Back to Library">${icon('chevron-left')}Library</button><button class="text-btn" data-go="today">Today</button></div>
    <div>${ib('craft','chart-no-axes-column','Manuscript stats')}${ib('versions','history','Version history')}${ib('project-menu','ellipsis','Manuscript options')}</div></div>
    <div class="heading-wrap"><h1><button data-action="rename" title="Rename manuscript">${esc(project.title)}</button></h1></div>
    <div class="chapter-bar"><button class="text-btn" data-action="chapters"></button>
    ${ib('add-chapter','plus',project.kind==='book'?'Add chapter':'Add scene')}<span id="chapterTotal" ${prefs.count?'':'hidden'}></span><div id="neighbors"></div></div>`;
}
function showWriter(){
  const e=entryFor(date);
  main.innerHTML=active?manuscriptHeading(active):
    `<div class="day-top">
      <h1>${date===today?`<button data-action="name-day" title="Edit entry title">${esc(e.title||fullDate(date))}</button>`:esc(e.title||fullDate(date))}</h1>
      <div class="month-nav"></div>
    </div><div class="days" role="group" aria-label="Days of the month"></div>`;
  if(!active)calendar();
  main.insertAdjacentHTML('beforeend','<div id="pinned"></div>');
  if(writing()){
    const ed=createEditor(askLink,active?otherChapters(active):[],()=>startWriting(ed));
    ed.id='editor';ed.setAttribute('aria-label',active?chapterName(active.project,active.chapter)+' manuscript':'Daily writing');
    ed.placeholder='Write something here…';ed.spellcheck=prefs.spell;
    ed.setAttribute('autocorrect','off');ed.setAttribute('dir','auto');
    ed.value=target().text;
    if(active){
      ed.dataset.project=active.project.id;
      ed.dataset.chapter=active.chapter.id;
    }else ed.dataset.date=date;
    main.append(ed);
    if(active)chapterLinks();
    const source={editor:ed,manuscript:active,entry:e};
    writer=source;
    ed.addEventListener('input',ev=>{
      if(currentWriter(source) && !locked())onInput(source,ed.value,ev.inputType,ev.data,ed.selectionBeforeInput);
    });
    ed.addEventListener('blur',rememberPlace);
    ed.addEventListener('keydown',ev=>{
      if(ev.target===ed&&ev.key==='Tab'&&!ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey){
        ev.preventDefault();ed.insertText('\t');
      }
    });
    drawPrompt();
    const pos=pendingCursor??ed.value.length;
    ed.setSelectionRange(pos,pos);pendingCursor=undefined;
    if(matchMedia('(pointer:fine)').matches)ed.focus({preventScroll:true});
    if(active)rememberPlace();
    requestAnimationFrame(()=>{fitEditor();if(ed.value && ed.isConnected) centerCursor(true);});
  }else{
    showPast(e);
  }
  $('#tools').hidden=!writing();
  document.querySelector('#writer-more')?.remove();
  $('.dock-inner').insertAdjacentHTML('beforeend',ib('more','ellipsis','Entry options','id="writer-more"'));
  updateCount();
}

function chapterLinks(){
  if(!active)return;
  const {project,chapter}=active;
  const name=chapterName(project,chapter);
  $('.chapter-bar .text-btn').innerHTML=icon('list')+esc(name)+icon('chevron-down');
  editor()?.setAttribute('aria-label',name+' manuscript');
  const idx=project.chapters.indexOf(chapter);
  const term=project.kind==='book'?'chapter':'scene';
  const link=(delta: number,label: string,name: string)=>{
    const dest=project.chapters[idx+delta];
    return ib('open','chevron-'+name,label+' '+term,dest?`data-id="${project.id}" data-chapter="${dest.id}" data-pos="0"`:'disabled');
  };
  $('#neighbors').innerHTML=project.chapters.length>1?link(-1,'Previous','left')+link(1,'Next','right'):'';
}
function showPast(e: Entry){
  const days=sortedDays().map(en=>en.date);
  const older=days.find(d=>d<date), newer=days.filter(d=>d>date).at(-1);
  const move=(d: string | undefined,label: string,arrow: string)=>ib('date','chevron-'+arrow,label,d?`data-day="${d}"`:'disabled');
  main.insertAdjacentHTML('beforeend',`<div class="past-info"><div class="trail">
    ${move(older,'Previous entry','left')}${btn('journal','All entries','','text-btn')}${move(newer,'Next entry','right')}</div>
    <button class="text-btn" data-go="today">Write today ${icon('arrow-right')}</button></div>
    <div id="past-drafts"></div><article class="prose"></article>`);
  const article=$('.prose');
  article.innerHTML=e.text?markdown(e.text):'<p class="muted">No journal entry for this day.</p>';
  if(e.title)article.insertAdjacentHTML('afterbegin',`<p class="hint">${esc(fullDate(date))}</p>`);
  if(hasEntry(e))loadPastChapters(e,$('#past-drafts'),article).catch(report);
}
async function loadPastChapters(e: Entry,box: HTMLElement,article: HTMLElement){
  if(e.projectWords)box.textContent='Opening dated drafts…';
  let chapters: DatedChapter[];
  try {({chapters}=await api(`entries/${e.date}/chapters`));}
  catch{
    if(box.isConnected)box.innerHTML=recovery('Couldn’t open your drafts',
      'Wordhoard couldn’t read the manuscripts saved on '+fullDate(e.date)+'.','retry-drafts',
      'Your current manuscripts are still in the Library.');
    return;
  }
  if(!box.isConnected)return;
  if(!chapters.length){
    box.textContent=e.projectWords?plural(e.projectWords,'word')+' from manuscripts. No draft saved for this day.':'';
    return;
  }
  if(!e.text.trim()&&!e.title)article.hidden=true;
  box.innerHTML=`<h2>Manuscripts</h2><p class="hint">Read the last version saved on ${esc(fullDate(e.date))}.</p>`;
  chapters.forEach((c,i)=>{
    const p=projects.get(c.projectId),live=p?.chapters.find(item=>item.id===c.chapterId);
    const label=c.title||(live && p?chapterName(p,live):'Draft '+(i+1));
    const details=document.createElement('details');
    details.innerHTML=`<summary>${esc(c.projectTitle)} <span>· ${esc(label)}</span></summary>
    <div class="actions">${live?btn('open','Open current version','pen-line','text-btn',`data-id="${c.projectId}" data-chapter="${c.chapterId}"`):''}
    ${btn('copy-day','Download dated copy','download','text-btn')}</div><article class="prose"></article>`;
    $('[data-action="copy-day"]',details).onclick=()=>downloadMarkdown(`${e.date} - ${c.projectTitle} - ${label}`,c.text);
    details.addEventListener('toggle',()=>{
      if(details.open&&!details.dataset.loaded){
        $('.prose',details).innerHTML=markdown(c.text)||'<p class="muted">Empty draft</p>';
        details.dataset.loaded='1';
      }
    });
    box.append(details);
    if(chapters.length===1&&!e.text.trim())details.open=true;
  });
}
function askLink(accept: (url: string)=>void,linked: boolean){
  popup('Add link',`<form id="link-form"><label>Address<input id="address" inputmode="url" autocomplete="off" required autofocus placeholder="https://"></label>
    <p class="hint">Use an address beginning with https:// or http://.</p>
    <div class="actions"><button type="submit" class="btn primary">Add link</button>${linked?btn('unlink','Remove link'):''}</div></form>`);
  if(linked)$('[data-action="unlink"]',modal).onclick=()=>{modal.close();accept('');};
  const field=input('#address');
  field.oninput=()=>field.setCustomValidity('');
  $<HTMLFormElement>('#link-form').onsubmit=ev=>{
    ev.preventDefault();
    const url=field.value.trim();
    if(!safeLink(url)){field.setCustomValidity('Enter an HTTP or HTTPS address.');field.reportValidity();return;}
    modal.close();accept(url);
  };
}
function readingView(title: string,text: string|string[]){
  popup(title,`<div class="actions">${btn('html','Download HTML','download')}${btn('print','Print')}</div>
    <article class="prose">${markdown(text)||'<p class="muted">Nothing written yet.</p>'}</article>`,true);
  $('[data-action="html"]',modal).onclick=()=>download(title+'.html',htmlDocument(title,text));
  $('[data-action="print"]',modal).onclick=()=>window.print();
}
// Printing directly from the writer uses the same layout as Reading view.
window.addEventListener('beforeprint',()=>{
  const ed=editor();
  if(ed&&!modal.open&&!document.querySelector('#print-copy'))
    ed.insertAdjacentHTML('afterend',`<article id="print-copy" class="prose">${markdown(readingText(ed.value))}</article>`);
});
window.addEventListener('afterprint',()=>document.querySelector('#print-copy')?.remove());
function calendar(){
  const nav=document.querySelector('.month-nav');
  if(!nav)return;
  nav.innerHTML=`${ib('prev','chevron-left','Previous month')}<button data-action="month" class="month-title" title="View month and export">${monthTitle(month)}</button>${ib('next','chevron-right','Next month',month>=today.slice(0,7)?'disabled':'')}${date!==today||month!==today.slice(0,7)?btn('today','Today','','text-btn today-link'):''}`;

  const resume=projects.get(read('last-book',''));
  if(resume && !resume.archived && date===today && month===today.slice(0,7)) {
    nav.insertAdjacentHTML('beforeend',`<button class="resume" data-action="open" data-id="${resume.id}" title="${esc(resume.title)}">${icon('bookmark')}<span>Continue ${esc(resume.title)}</span></button>`);
  }
  const strip=$('.days');

  strip.style.setProperty('--days',String(daysInMonth(month)));
  strip.innerHTML=monthKeys().map(key=>{
    const d=entries.get(key),words=dailyCount(d),title=fullDate(key)+(words?' · '+plural(words,'word'):'')+(done(d)?' · Goal reached':'');
    return `<button class="day ${key===date?'selected':''} ${done(d)?'done':words?'partial':''}" data-action="date" data-day="${key}" aria-label="${title}" title="${title}" ${key===today?'aria-current="date"':''} ${key>today?'disabled':''}>${done(d)?icon('check'):+key.slice(-2)}</button>`;
  }).join('');
}
function drawPrompt(){
  const box=document.querySelector('#pinned');
  if(box)box.innerHTML=pinned&&writing()?`<aside class="pin">${icon('lightbulb')}<span>${esc(pinned)}</span>${ib('unpin','x','Dismiss prompt')}</aside>`:'';
  fitEditor();
}
function fitEditor(){
  const ed=editor();if(!ed)return;
  const top=ed.getBoundingClientRect().top+scrollY;
  ed.style.minHeight=Math.max(170,window.innerHeight-top-dock.offsetHeight-16)+'px';
}
function centerCursor(force=false){
  const ed=editor();if(!ed || !ed.value)return;
  if(!force && (!prefs.typewriter || ed.selectionEnd<ed.value.length-20))return;
  const mid=innerHeight*.49;
  const caret=ed.caretRect(),y=(caret.top+caret.bottom)/2;
  if(y>innerHeight-dock.offsetHeight-30 || (prefs.typewriter&&y>mid+30)|| (force && y<20)){
    scrollBy(0,y-(prefs.typewriter?mid:innerHeight*.72));
  }
}
function stored({manuscript,entry}: Writer){
  return entries.get(entry.date)===entry && (!manuscript ||
    (projects.get(manuscript.project.id)===manuscript.project && manuscript.project.chapters.includes(manuscript.chapter)));
}
function currentWriter(source: Writer){
  const {editor:ed,manuscript,entry}=source;
  return writer===source && ed===editor() && ed.isConnected && !ed.disposed &&
    manuscript===active && entry.date===date && stored(source) &&
    ed.dataset.project===manuscript?.project.id && ed.dataset.chapter===manuscript?.chapter.id &&
    ed.dataset.date===(manuscript?undefined:date);
}
function canEdit({manuscript,entry}: Writer){
  return canMark(manuscript?.project??null,entry,manuscript?.chapter.id);
}
function speechTarget(){
  const source=writer;
  if(finishing || locked() || unplaced || !source || source.editor.readOnly || !currentWriter(source))return;
  startWriting(source.editor);
  if(!canEdit(source))return;
  const {editor:ed,entry,manuscript}=source;
  const doc=manuscript?.chapter??entry;
  let expected=doc.text, normalized=expected.replace(/\r\n?/g,'\n');
  return {editor:ed,insert(phrase: string,start: number,end: number){
    // Refuse a replaced document or an edit which would overwrite newer
    // work. Keep the phrase in the same private recovery list as other drafts.
    const live=currentWriter(source);
    if(source.entry!==entry || !stored(source) || doc.text!==expected || (live && ed.value!==normalized) || !canEdit(source)){
      const finishing=stopDictation();
      if(keepDictation({...blankEntry(entry.date),title:'Dictation',text:phrase})){
        tell('The document changed. Your dictation is in Settings under Unsaved drafts.',8000);
      }else{
        unplaced+=phrase;
        finishing?.then(speechIssue);
      }
      return start;
    }
    if(live){
      const caret=ed.insertSpeech(phrase,start,end);
      expected=doc.text;
      normalized=ed.value;
      return caret;
    }
    // A disposed editor cannot emit input. Use the same Markdown edit and
    // accounting directly on its original chapter or journal entry.
    const edit=speechEdit(normalized,start,end,phrase,ed.definitions);
    normalized=edit.text;
    expected=normalized;
    onInput(source,expected,'insertText',phrase,{start,end});
    return edit.caret;
  }};
}
// The clock check may be waiting for yesterday's save. Switch before the
// editor takes its selection and undo snapshot, keeping the first keystroke.
function startWriting(ed: Editor){
  const day=iso();
  if(day===today || !writer || writer.editor!==ed || !currentWriter(writer) || locked())return;
  endWritingDay();
  today=date=day;
  month=date.slice(0,7);
  previousInput=0;
  const entry=writer.entry=entryFor(day);
  if(!active){
    ed.dataset.date=day;
    ed.value=entry.text;
    ed.setSelectionRange(ed.value.length);
    $('.day-top h1 button').textContent=entry.title||fullDate(day);
    document.title=fullDate(day)+' · Wordhoard';
    calendar();
  }
  updateCount();
  tell('A new writing day has started.');
}
function onInput(source: Writer,text: string,inputType: string,data: string | null,selection?: EditSelection){
  const {entry:e,manuscript}=source,now=Date.now();
  const complete=done(e),started=dailyCount(e)>0, previous=source===writer?previousInput:0;
  if(manuscript)recordManuscriptEdit(e,manuscript.project,manuscript.chapter,text,now,inputType,data,previous,selection);
  else recordEdit(e,text,now,previous,inputType,data,selection);
  mark(manuscript?.project??null,e,manuscript?.chapter.id);
  if(source!==writer)return;
  previousInput=now;
  if(!complete&&done(e))tell('Daily goal reached. '+number(e.goal)+' words.',4000);
  if(complete!==done(e)||started!==dailyCount(e)>0)calendar();
  updateCount(); fitEditor(); centerCursor();
}
function setFocus(value: boolean,refocus=true){
  focusMode=!!value;
  document.body.classList.toggle('focusing',focusMode);
  const control=document.querySelector<HTMLElement>('[data-action="focus"]');
  if(control){
    control.title=focusMode?'Exit focus mode (Esc)':'Focus mode (F11)';
    control.setAttribute('aria-label',control.title);
    control.innerHTML=icon(focusMode?'minimize':'maximize');
  }
  if(refocus){editor()?.focus({preventScroll:true});fitEditor();centerCursor(true);}
}

function showLibrary(){
  const months=[...new Set(sortedDays().map(e=>e.date.slice(0,7)))];
  if(!months.includes(journalMonth))journalMonth='';
  main.innerHTML=`<div class="page-top"><h1>Library</h1><div class="actions">${btn('import','Import','upload')}${btn('new','New project','plus','btn primary')}</div></div>
    <div class="tabs">${([['projects','Manuscripts'],['journal','Journal'],['archived','Archived']] as const).map(([key,title])=>btn('shelf',title,'','tab',`data-shelf="${key}" aria-pressed="${shelf===key}"`)).join('')}</div>
    <div class="find-row"><label class="search">${icon('search')}<input id="find" type="search" placeholder="Search ${shelf==='journal'?'dates and journal text':'titles and text'}" aria-label="Search library" value="${esc(query)}"></label>
    ${shelf==='journal'&&months.length?`<select id="filter-month" aria-label="Show journal month"><option value="">All months</option>${months.map(m=>`<option value="${m}" ${m===journalMonth?'selected':''}>${monthTitle(m)}</option>`).join('')}</select>`:''}</div>
    <div id="results"></div>`;
  const find=input('#find'), filter=document.querySelector<HTMLSelectElement>('#filter-month');
  find.addEventListener('input',()=>{query=find.value;rowLimit=60;showResults();});
  filter?.addEventListener('change',()=>{journalMonth=filter.value;rowLimit=60;showResults();});
  showResults();
}
function showResults(){
  const q=query.trim();
  const search=searchFor(q);
  const show=(text: string,excerpt=false)=>highlight(text,search,esc,excerpt);
  let rows='',total=0;
  if(shelf==='journal'){
    let lastMonth;
    for(const e of sortedDays()){
      if(!e.date.startsWith(journalMonth))continue;
      const title=fullDate(e.date);
      if(search&&![e.text,e.title||'',e.date,title].some(s=>search.test(s)))continue;
      if(++total>rowLimit)continue;
      const group=e.date.slice(0,7);
      if(lastMonth!==group){
        rows+=`<h2 class="group-name">${monthTitle(group)}</h2>`;lastMonth=group;
      }
      const pos=search?e.text.search(search):-1;
      rows+=`<button class="row" data-action="date" data-day="${e.date}" ${pos<0?'':`data-pos="${pos}"`}>
        ${icon(done(e)?'circle-check':'notebook-text')}<span><strong>${show(e.title||title)}</strong><small>${e.title?show(title)+' · ':''}${show(plainText(e.text),true)||(e.projectWords?'Manuscript writing':'Revision day')}</small></span><span class="meta">${plural(dailyCount(e),'word')}</span>${icon('chevron-right')}</button>`;
    }
  }else{
    for(const p of sortedBooks()){
      if(p.archived!==(shelf==='archived'))continue;
      const matches=q?chapterHits(p,search,chapterName):[];
      if(search&&!matches.length&&!search.test(p.title))continue;
      if(++total<=rowLimit)rows+=`<div class="book-row"><button class="row" data-action="open" data-id="${p.id}">
        ${icon(p.kind==='book'?'book':'file-text')}<span><strong>${show(p.title)}</strong><small>${(p.kind==='book'?'Book':'Short story')+' · '+plural(p.chapters.length,p.kind==='book'?'chapter':'scene')+' · '+new Date(p.updatedAt).toLocaleDateString('en-GB',{month:'short',day:'numeric',year:'numeric'})}</small></span>
        <span class="meta">${plural(projectSize(p),'word')}</span></button>${ib('manage','ellipsis','Options for '+p.title,`data-id="${p.id}"`)}</div>`;
      for(const {chapter:c,pos} of matches){
        if(++total>rowLimit)continue;
        rows+=`<button class="row hit" data-action="open" data-id="${p.id}" data-chapter="${c.id}" data-pos="${Math.max(0,pos)}"><span>
        <strong>${show(chapterName(p,c))}</strong><small>${show(plainText(c.text),true)}</small></span>${icon('chevron-right')}</button>`;
      }
    }
  }
  if(total>rowLimit)rows+=btn('more-results','Show more ('+number(total-rowLimit)+' left)','chevron-down','btn more-results');
  $('#results').innerHTML=rows||`<div class="empty">${art(shelf==='journal'?13:14)}<h2>${q?'No matching writing':shelf==='journal'?'No journal entries yet':shelf==='archived'?'Nothing archived':'Start a story or a book'}</h2><p>${q?'Try another word or title.':shelf==='projects'?'New words in your manuscripts count toward your daily goal.':shelf==='journal'?'Your daily entries will live here.':'You can archive a manuscript from its options.'}</p>${q||shelf==='archived'?'':shelf==='journal'?btn('today','Write today','pen-line','btn primary'):btn('new','New project','plus','btn primary')}</div>`;
}
function newProject(){
  popup('New project',`<form id="create">
    <label>Title<input id="title" required maxlength="250" placeholder="Untitled" autofocus></label>
    <fieldset class="choose"><legend>Format</legend><label><input type="radio" name="kind" value="story" checked>${icon('file-text')}Short story</label><label><input type="radio" name="kind" value="book">${icon('book')}Book</label></fieldset>
    <label class="load-draft">Start with a draft (optional)<input type="file" id="source" accept=".txt,.md,.markdown"></label>
    <p class="hint">Import a text or Markdown file from Flow. Imports of 100 words or more don’t count toward today’s goal.</p>
    <button class="btn primary" type="submit">Create project</button></form>`);
  const source=input('#source'), title=input('#title');
  source.onchange=()=>{if(!title.value)title.value=source.files?.[0]?.name.replace(/\.[^.]+$/,'')||'';};
}
const newChapter=(title='',text=''): Chapter=>({title,text,id:crypto.randomUUID()});
// Split on level-two headings, leaving examples in code blocks intact.
function importBook(source: string){
  if(!/^## [^\n]+$/m.test(source))return [newChapter('',source)];
  const lines=source.split('\n'), context=blocks(lines);
  const chapters: Chapter[]=[];
  let at=0, body=0, chapter: Chapter | undefined;
  for(const [i,line] of lines.entries()){
    const start=at;
    at+=line.length+1;
    if(context[i]?.heading!==2||!line.startsWith('## ')||!line.slice(3).trim())continue;
    const previous=source.slice(body,start);
    if(chapter)chapter.text=previous;
    else if(previous.trim())chapters.push(newChapter('Opening',previous));
    chapter=newChapter(line.slice(3).trimEnd());
    chapters.push(chapter);
    body=at;
  }
  if(!chapter)return [newChapter('',source)];
  chapter.text=source.slice(body);
  return chapters;
}
async function createProject(kind: FormDataEntryValue | null){
  const title=input('#title').value.trim();
  if(kind!=='story' && kind!=='book')return;
  if(!title)throw Error('Enter a project title.');
  const f=input('#source').files?.[0];
  const text=f?(await f.text()).replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n'):'';
  if(text.includes('\0'))throw Error('Choose a text or Markdown document.');
  const chapters=kind==='book'?importBook(text):[newChapter('',text)];
  const p: Project={id:crypto.randomUUID(),title,kind,chapters,revision:0,updatedAt:Date.now(),archived:false};
  const e=structuredClone(entryFor());
  const activity=importProject(e,p)?e:undefined;
  return saveChange(p,{where:'project',options:{id:p.id,pos:0}},activity,activity?chapters.map(c=>c.id):undefined);
}
function projectOptions(p?: Project){
  if(!p)return;
  managed=p;
  popup(p.title,`<div class="menu-list">
    ${btn('view-book','Read manuscript','book-open','menu-btn')}
    ${btn('rename','Rename project','pencil','menu-btn')}
    ${btn('book-stats','Craft stats','chart-no-axes-column','menu-btn')}
    ${btn('book-export','Export Markdown','download','menu-btn')}
    ${btn('archive',p.archived?'Restore to Library':'Archive project',p.archived?'archive-restore':'archive','menu-btn')}</div>`);
}
const chapterTexts=(p: Project)=>p.chapters.map(c=>`## ${chapterName(p,c)}\n\n${c.text}`);
const manuscript=(p: Project)=>`# ${p.title}\n\n`+combineChapters(chapterTexts(p));
function nameForm(which: string){
  const isJournal=which==='name-day',isChapter=which==='name-chapter',isNew=which==='add-chapter'||which==='split';
  if(which==='rename' && page==='write')managed=active?.project;
  const project=active?.project;
  const term=project?.kind==='book'?'chapter':'scene';
  const label=isJournal?'Entry title':isChapter?'Rename '+term:isNew?(which==='split'?'Split at cursor':'New '+term):'Rename project';
  const placeholder=isJournal?fullDate(date):isChapter && active?chapterName(active.project,active.chapter):isNew && project?(term==='chapter'?'Chapter ':'Scene ')+(project.chapters.length+1):'Project title';
  const value=isJournal?entryFor(date).title:isNew?'':isChapter?active?.chapter.title:managed?.title;
  const point=which==='split'&&active?splitPoint($<Editor>('#editor').value,cutAt):cutAt;
  if(which==='split'&&!point)return popup(label,`<p>There’s no paragraph break before the cursor. Move the cursor to the start of a later paragraph to split this ${term}.</p>`);
  popup(label,`<form id="naming" data-kind="${which}">${point!==cutAt?'<p class="hint">The split moved back to the nearest paragraph start before the cursor.</p>':''}<label>Title<input id="title" maxlength="250" autofocus ${which==='rename'?'required':''} value="${esc(value)}" placeholder="${esc(placeholder)}"></label>
    <div class="actions">${isJournal?btn('use-date','Use date'):''}<button class="btn primary">${isNew?'Create':'Save'}</button></div></form>`);
  input('#title').select();
}
// A dialog starts a single request from a clean document. A prerequisite
// retry only saves the draft. It never schedules the form for submission.
let operation: Promise<boolean> | undefined;
let retryRoute: Route | undefined;
let refreshNeeded: {request: ImportRequest, submitted: number, receipt?: ImportResponse, rejection?: string} | undefined;
let failedGoalDialog: number | undefined, checkingGoal=false;
async function checkGoal(){
  checkingGoal=true;
  await loadAll();
  checkingGoal=false;
}
function retryGoalCheck(){
  return saveDialogChange(async()=>{await checkGoal();modal.close();},true);
}
let retryChange: (()=>Promise<void>) | undefined;
class ImportFailure extends Error {}
modal.onclose=()=>{
  if(modal.open)return;
  retryChange=undefined;
  if(failedGoalDialog===dialogId && page==='settings')input('#goal').value=String(goal);
  failedGoalDialog=undefined;
};
const locked=()=>!!operation || !!retryRoute || !!refreshNeeded || checkingGoal;
function saveDialogChange(run: ()=>Promise<void>,retry=false){
  if(operation)return;
  navigation++;
  if(!retry && (dirty() || problem()))return saveIssue();
  if(!retry)retryChange=run;
  if(page==='write')rememberPlace();
  const ed=editor(), owner=dialogId;
  if(ed)ed.readOnly=true;
  modal.dataset.saving='true';
  const body=$('.modal-body',modal), close=$<HTMLButtonElement>('[data-action="close"]',modal);
  body.inert=close.disabled=true;
  const button=changeStatus().querySelector<HTMLButtonElement>('.recovery .primary');
  if(button){button.disabled=true;button.textContent='Trying again…';}
  else changeStatus().textContent='Saving…';
  modal.scrollTop=0;
  operation=Promise.resolve().then(run).then(()=>true,error=>{
    if(checkingGoal){
      showRecovery(recovery('Couldn’t check your goal','Wordhoard couldn’t read the saved goal and today’s entry.',
        'check-goal','Check the saved goal before you continue writing.'));
    }else if(refreshNeeded){
      showRecovery(recovery('Couldn’t check your import','Wordhoard couldn’t read back the imported writing.',
        'refresh','Check the import before editing or making a backup.'));
    }else if(problem())saveIssue();
    else if(error instanceof ImportFailure){
      showRecovery(recovery('Couldn’t import your writing','Wordhoard stopped before adding anything to your library.',
        'retry-import',error.message,btn('edit-change','Return to import','','text-btn')));
    }else if(failedGoalDialog===owner){
      showRecovery(recovery('Couldn’t save your goal',error instanceof SaveError && error.conflict?otherVersion:
        'Wordhoard couldn’t confirm your new daily goal.','retry-change','Try again to check the saved goal, or close this screen to stop retrying.'));
    }else if(error instanceof SaveError){
      showRecovery(recovery('Couldn’t save this change','Wordhoard couldn’t update your writing.',
        'retry-change',error.message,btn('edit-change','Return to your changes','','text-btn')));
    }else changeStatus().innerHTML='<p role="alert">'+esc(message(error))+'</p>';
    return false;
  }).finally(()=>{
    operation=undefined;
    if(locked())return; // An uncertain write can only retry its original request.
    if(ed)ed.readOnly=!!unsaved()?.staged;
    if(owner===dialogId){
      delete modal.dataset.saving;
      body.inert=close.disabled=false;
    }
  });
  return operation;
}
function saveChange(document: Project | Entry,next: Route,activity?: Entry,editedChapters?: string[]){
  if('chapters' in document){
    const error=chapterError(document.chapters);
    if(error)throw Error(error);
  }
  stage(document,activity,editedChapters);
  return finishChange(next);
}
async function finishChange(next: Route){
  const book=unsaved()?.project;
  const incoming=book?.revision===0?projectSize(book):0;
  if(!await flush(true)){
    const error=problem();
    if(rejected()){
      discardLocal();
      retryRoute=undefined;
      status();
    }else retryRoute=next;
    throw error;
  }
  retryRoute=undefined;
  showPage(next.where,next.options);
  if(next.where==='library' && active && projects.get(active.project.id)?.archived)active=null;
  tell(incoming?'Imported one manuscript · '+plural(incoming,'word')+'.':'Saved on this Mac.');
}
async function retrySave(){
  if(retryRoute)return finishChange(retryRoute);
  if(!dirty() && differentJournal){
    try{await api('settings');}catch{return showRecovery(journalRecovery('retry'));}
  }
  if(unsaved()?.staged){
    if(!await flush(true) && problem())throw problem();
    return;
  }
  if(!await flush(true))throw problem();
  if(dialogId!==reviewId)changeStatus().textContent='Writing saved. You can submit your change now.';
  else modal.close();
}
async function openSavedVersion(discard=false){
  if(!canReopen())return;
  if(!discard)exportPending();
  if(!await reopenSaved(discard)){
    showRecovery(recovery('Keep your draft safe','Wordhoard couldn’t keep a full copy in local storage.',
      'reload-version','Check that you have a copy before discarding your unsaved writing.',
      btn('draft','Download my draft','download','text-btn')+btn('discard-version','Discard and open saved version','','text-btn')));
    return;
  }
  retryRoute=undefined;
  const current=currentRoute();
  if(current && (current.where!=='project' || projects.get(current.options.id??'')?.chapters.length))
    showPage(current.where,current.options);
  else showPage('today');
}
let cutAt=0;
async function saveName(kind: string,day: string){
  const name=input('#title').value.trim();
  if(kind==='rename'){
    if(!name || !managed)throw Error('Enter a project title.');
    const next=currentRoute();
    if(next)return saveChange({...managed,title:name},next);
    return;
  }
  if(kind==='name-day')return saveChange({...entryFor(day),title:name},{where:'today',options:{}});
  if(!active)return;
  const project=structuredClone(active.project);
  const index=active.project.chapters.indexOf(active.chapter);
  const chapter=project.chapters[index];
  if(!chapter)return;
  let id=chapter.id, activity: Entry | undefined, edited: string[] | undefined;
  if(kind==='name-chapter')chapter.title=name;
  else{
    const next=newChapter(name);
    if(kind==='split'){
      activity=structuredClone(entryFor());
      // The caret is a UTF-16 offset in the editor's LF-normalized text.
      chapter.text=$<Editor>('#editor').value;
      const parts=splitMarkdown(chapter.text,cutAt,otherChapters(active));
      splitChapter(chapter,next,cutAt,project,activity,parts);
      edited=[chapter.id,next.id];
    }
    project.chapters.splice(index+1,0,next);
    id=next.id;
  }
  const options={id:project.id,chapter:id};
  if(edited)return saveChange(project,{where:'project',options},activity,edited);
  return saveChapters(project,()=>showPage('project',options));
}
function chapterRows({project,chapter}: Manuscript){
  const definitions=bookDefinitions(project.chapters.map(c=>c.text));
  return project.chapters.map((c,i)=>`<div class="chapter-row ${c===chapter?'chosen':''}">
    <button class="pick" data-action="open" data-id="${project.id}" data-chapter="${c.id}">${esc(chapterName(project,c))}<small>${plural(chapterSize(c,definitions),'word')}</small></button>
    ${ib('move-up','arrow-up','Move up',`data-i="${i}" ${!i?'disabled':''}`)}
    ${ib('move-down','arrow-down','Move down',`data-i="${i}" ${i===project.chapters.length-1?'disabled':''}`)}</div>`).join('');
}
function chapters(){
  if(!active)return;
  const ed=$<Editor>('#editor');
  cutAt=ed.selectionStart;
  const label=active.project.kind==='book'?'chapter':'scene';
  popup(label==='chapter'?'Chapters':'Scenes',`<div class="chapters">${chapterRows(active)}</div>
    <div class="menu-list">${btn('name-chapter','Rename current '+label,'pencil','menu-btn')}
    ${btn('split','Split at cursor','scissors','menu-btn',cutAt<1||cutAt>=ed.value.length?'disabled':'')}
    ${btn('add-chapter','Add '+label,'plus','menu-btn')}
    ${btn('join','Join with next '+label,'arrow-down','menu-btn',active.chapter===active.project.chapters.at(-1)?'disabled':'')}
    ${btn('delete','Delete current '+label,'trash-2','menu-btn',active.project.chapters.length<2?'disabled':'')}</div>`);
}
// A chapter change may finish in the background while the writer is using
// a tool. Leave its dialog untouched and the old chapter read-only until then.
async function saveChapters(book: Project,commit: ()=>void,deletion?: Entry){
  const error=chapterError(book.chapters);
  if(error)throw Error(error);
  const owner=dialogId, source=writer;
  function finish(error?: SaveError){
    if(modal.open && dialogId!==owner && dialogId!==reviewId){
      modal.addEventListener('close',()=>finish(error),{once:true});
      return;
    }
    if(source!==writer)return;
    source?.editor.setReadOnly(false);
    if(!error)return commit();
    if(!modal.open)popup('Couldn’t update the manuscript','');
    showRecovery(recovery('Couldn’t update the manuscript',error.conflict?otherVersion:error.message,
      'chapters','Your original manuscript is still open.'));
  }
  stage(book,deletion,undefined,{finish,deleting:!!deletion});
  if(!await flush(true) && problem())throw problem();
}
function combineOrDelete(join: boolean,confirmed: boolean){
  if(!active)return;
  const {project,chapter}=active;
  const list=project.chapters.slice(),i=list.indexOf(chapter),next=list[i+1];
  const dest=join?chapter:next??list[i-1];
  if(i<0 || !dest || (join && !next))return;
  if(!confirmed){
    const title=esc(chapterName(project,chapter));
    const question=join && next?'Append “'+esc(chapterName(project,next))+'” to “'+title+'”?':'Remove “'+title+'” from this manuscript?';
    const label=project.kind==='book'?'chapter':'scene';
    return popup(join?'Join '+label+'s':'Delete '+label,`<p>${question} The previous version will be in Version history.</p>
      <div class="actions">${btn('chapters','Cancel')}${btn(join?'confirm-join':'confirm-delete',join?'Join':'Delete','','btn primary')}</div>`);
  }
  return saveDialogChange(async()=>{
    const book={...project};
    const open=()=>showPage('project',{id:book.id,chapter:dest.id});
    if(join && next){
      const merged={...chapter};
      joinChapters(merged,next,iso());
      list.splice(i,2,merged);
      book.chapters=list;
      return saveChapters(book,open);
    }
    // Keep the last dated copy of the deleted prose. Carry the chapter's
    // opening balance through deletion so a restore can reuse it.
    const activity=structuredClone(entryFor());
    list.splice(i,1);
    restoreChapters(activity,book,list);
    return saveChapters(book,open,activity);
  });
}
function monthPanel(){
  const days=monthKeys().map(key=>entries.get(key)).filter(e=>e!==undefined).filter(hasEntry);
  popup(monthTitle(month),`<div class="month-pick">${ib('month-prev','chevron-left','Previous month')}
    <input id="jump" type="month" aria-label="Go to month" value="${month}" max="${today.slice(0,7)}">${ib('month-next','chevron-right','Next month',month>=today.slice(0,7)?'disabled':'')}</div>
    <p>${plural(days.reduce((n,e)=>n+dailyCount(e),0),'word')} over ${plural(days.length,'day')} · ${days.filter(done).length} goals reached</p>
    <div class="month-list">${days.map(e=>`<button class="row" data-action="date" data-day="${e.date}"><span>${esc(e.title||fullDate(e.date))}</span><small>${number(dailyCount(e))}</small></button>`).join('')}</div>
    <div class="actions">${btn('export-month','Export journal','download','btn',days.some(e=>e.text)?'':'disabled')}${btn('journal','All entries','notebook-text')}</div>`);
  const jump=input('#jump');
  jump.onchange=()=>{
    if(jump.value && jump.value<=today.slice(0,7)){month=jump.value;calendar();monthPanel();}
  };
}
async function dialogRead<T>(request: Promise<T>){
  const owner=dialogId;
  const current=()=>modal.open && owner===dialogId && !locked();
  try{
    const result=await request;
    if(current())return result;
  }catch{
    if(current())showRecovery(recovery('Couldn’t open version history',
      'Wordhoard couldn’t read the earlier drafts of this '+(active?'manuscript.':'entry.'),'versions',
      'Your current draft is still open.'));
  }
}
async function versions(){
  preview=undefined;
  if(dirty() || problem()){
    popup('Version history',btn('versions','Open versions','history'));
    return saveIssue();
  }
  popup('Version history','<p role="status">Opening versions…</p>');
  // Fetch only the dates first. A long writing day can hold dozens of full manuscripts.
  const result=await dialogRead(api(active?`projects/${active.project.id}/revisions/list`:`entries/${date}/revisions/list`));
  if(!result)return;
  const {versions}=result;
  let rows='',group='';
  for(const {revision,updatedAt} of versions){
    const time=new Date(updatedAt), day=iso(time);
    if(group!==day){
      rows+=`<h3 class="group-name">${day===today?'Today':esc(time.toLocaleDateString(undefined,{dateStyle:'long'}))}</h3>`;
      group=day;
    }
    rows+=`<button class="row" data-action="version" data-i="${revision}"><strong>${esc(time.toLocaleTimeString())}</strong><span class="meta">Version ${revision}</span>${icon('chevron-right')}</button>`;
  }
  popup('Version history',`<p class="hint">Wordhoard keeps the last five versions, the start of today’s work, ten-minute snapshots from today and daily copies for the previous 30 days.</p>${rows||'<p>No earlier versions yet.</p>'}`);
}
async function viewVersion(revision: number){
  const result=await dialogRead<ProjectsResponse | EntriesResponse>(active?api(`projects/${active.project.id}/revisions/${revision}`):
    api(`entries/${date}/revisions/${revision}`));
  if(!result)return;
  const old='projects' in result?result.projects[0]:result.entries[0];
  if(!old || old.revision!==revision)return showRecovery(recovery('Couldn’t open this version',
    'This draft is no longer in version history.','versions','Try again to see the versions still on this Mac.'));
  preview=old;
  popup('Version '+old.revision,`<p class="hint">${esc(new Date(old.updatedAt).toLocaleString())} · ${plural('chapters' in old?projectSize(old):countWords(old.text),'word')}</p>
    <div class="actions">${btn('versions','All versions','arrow-left')}${writing()?btn('restore','Restore this version','history','btn primary'):btn('old-download','Download version','download')}</div>
    <article class="prose">${markdown('chapters' in old?['# '+old.title,...chapterTexts(old)]:old.text)}</article>`,true);
}
async function restore(){
  const old=preview;
  if(!old)return;
  if('chapters' in old){
    if(!active || old.id!==active.project.id)return;
    if(!old.chapters.length)throw Error('This version has no chapters to restore.');
    const {project,chapter}=active;
    const restored={...project,title:old.title}, activity=structuredClone(entryFor());
    const live=new Map(project.chapters.map(c=>[c.id,c]));
    const edited=old.chapters.filter(c=>{
      const current=live.get(c.id);
      return current?.text!==c.text || current.title!==c.title || old.title!==project.title;
    }).map(c=>c.id);
    // A restore can remove a chapter without changing any surviving text.
    // Include the restored drafts so both stores retire the superseded IDs.
    if(!edited.length && old.chapters.length<project.chapters.length)edited.push(...old.chapters.map(c=>c.id));
    restoreChapters(activity,restored,old.chapters);
    return saveChange(restored,{where:'project',options:{id:project.id,chapter:chapter.id}},activity,edited.length?edited:undefined);
  }
  if(active || old.date!==date)return;
  if(date!==iso())throw Error('This entry is now from a previous day. Close this window to start today’s writing.');
  const restored={...structuredClone(entryFor(date)),title:old.title||''};
  restoreEntry(restored,old.text);
  return saveChange(restored,{where:'day',options:{date}});
}

// Preview the typeface with the writer's own most recent prose, never stock text.
function sampleLine(){
  const texts=[...sortedBooks().flatMap(p=>p.archived?[]:p.chapters.map(c=>c.text)),...sortedDays().map(e=>e.text)];
  for(const text of texts){
    for(const para of plainText(text).split(/\n+/)){
      const plain=para.trim();
      if(plainWords(plain).length<8)continue;
      const cut=plain.length>220?plain.slice(0,plain.lastIndexOf(' ',220))+'…':plain;
      return `<p class="sample" title="A line from your writing">${esc(cut)}</p>`;
    }
  }
  return '';
}
function settings(){
  const choice=(key: keyof typeof prefs,label: string,values: [string | number,string][])=>`<label class="pref"><span>${label}</span><select data-opt="${key}">${values.map(([k,l])=>`<option value="${k}" ${prefs[key]==k?'selected':''}>${l}</option>`).join('')}</select></label>`;
  const toggle=(key: keyof typeof prefs,label: string)=>`<label class="pref"><span>${label}</span><input type="checkbox" data-opt="${key}" ${prefs[key]?'checked':''}></label>`;
  const recovery=drafts();
  main.innerHTML=`<h1>Settings</h1>
    <section><h2>Daily writing</h2>
      <form class="pref" id="goal-form"><label for="goal">Daily word goal<small>Applies to today and future days. Past goals stay the same.</small></label><div class="actions"><input id="goal" type="number" value="${goal}" min="1" max="100000" required><button class="btn primary">Save</button></div></form>
      ${toggle('count','Show the word count while writing')}
      ${toggle('typewriter','Keep the current line near the middle')}
      ${toggle('spell','Browser spell check')}
    </section>
    <section><h2>Appearance</h2>
      ${choice('theme','Paper',[['day','White'],['cream','Parchment'],['night','Night'],['auto','Use system theme']])}
      ${choice('face','Typeface',[['serif','Source Serif'],['lora','Lora'],['sans','DM Sans'],['mono','Monospace']])}
      ${choice('size','Text size',[16,18,19,20,21,22,24,26,28,32].map(n=>[n,n+' px']))}
      ${choice('spacing','Line spacing',[[1.45,'Compact'],[1.75,'Regular'],[2,'Open']])}
      ${sampleLine()}
    </section>
    <section><h2>Your writing</h2><p>Entries and manuscripts are saved on this Mac. Anyone with access to your macOS account can read them. Your files and backups are unencrypted.</p>
    <div class="actions">${btn('backup','Full backup','download')}${btn('import','Import','upload')}${btn('all-text','Journal text','file-down')}</div>
    ${recovery.length?`<h3>Unsaved drafts</h3>${recovery.map(d=>{
      const key=`data-key="${esc(d.key)}"`, label=new Date(d.when).toLocaleString();
      return `<div class="actions">${btn('recover',label,'download','btn',key)}
        ${btn('discard-draft','Discard','','text-btn',key+` aria-label="Discard draft from ${esc(label)}"`)}</div>`;
    }).join('')}`:''}</section>
    <section><h2>Keyboard shortcuts</h2><div class="pref">${btn('formatting','Formatting','','text-btn')}<kbd>?</kbd></div><p class="pref">Save<kbd>⌘ / Ctrl + S</kbd></p><p class="pref">Focus mode<kbd>F11 or ⌘ + Shift + Enter</kbd></p><p class="pref">Exit focus mode<kbd>Esc</kbd></p><p class="pref">Leave editor<kbd>Shift + Tab</kbd></p></section>`;
  showNativeSettings(main);
  main.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-opt]').forEach(control=>control.onchange=()=>{
    const k=control.dataset.opt;
    if(!k)return;
    const value=control instanceof HTMLInputElement?control.checked:
      k==='size' || k==='spacing'?Number(control.value):control.value;
    setPreference(k,value);
    const {theme,...style}=prefs;
    remember('theme',theme);
    remember('style',style);applyStyle();
  });
}
function prepareImport(name: string,data: string,day=iso()){
  const result=previewImport(name,data,day,goal,entries);
  result.entries.sort((a,b)=>a.date.localeCompare(b.date));
  if(result.entries.some(e=>e.date>day))throw Error('This file includes a future date. Check the dates and try again.');
  if(result.projects.some(b=>!b.chapters.length))throw Error('A manuscript has no chapters.');
  return result;
}
async function rereadImport(day: string){
  const file=input('#file').files?.[0];
  if(!file)throw Error('Choose the file again.');
  return prepareImport(file.name,await file.text(),day);
}
function importPanel(){
  upload=null;
  popup('Import writing',`<div class="menu-list">${btn('new','Manuscript from text or Markdown','book-open','menu-btn')}</div>
    <p>Choose a plain-text journal export (one file per month, entries separated by ENTRY lines), a Markdown file or a Wordhoard backup. Existing writing will be kept. You can fill a blank journal day that only has manuscript drafts.</p>
    <label>Journal, Markdown or backup<input type="file" id="file" accept=".txt,.md,.json,.markdown"></label>
    <p class="hint">For a single text or Markdown entry, Wordhoard uses the date in the filename or today’s date.</p><div id="import-result" role="status"></div>`);
  const file=input('#file');
  file.onchange=async ()=>{
    const f=file.files?.[0];if(!f)return;
    changeStatus().textContent='';
    const result=$('#import-result');result.textContent='Checking file…';upload=null;
    try{
      const data=await f.text();
      if(!file.isConnected || file.files?.[0]!==f)return;
      upload=prepareImport(f.name,data);
      const {entries:incoming,projects:books,dayDrafts}=upload;
      const skip=incoming.filter(e=>{
        const saved=entries.get(e.date);
        return saved?.revision && (!placeholder(saved) || placeholder(e));
      }).length+books.filter(p=>projects.has(p.id)).length;
      result.innerHTML=`<p>${incoming.length} journal days${incoming.length?` (${incoming[0]?.date}${incoming.length>1?' – '+incoming.at(-1)?.date:''})`:''} and ${plural(books.length,'project')}. ${skip} existing.${dayDrafts.length?' Includes '+plural(dayDrafts.length,'dated draft')+'.':''}</p>${btn('do-import','Import new writing','import','btn primary',incoming.length+books.length+dayDrafts.length?'':'disabled')}`;
    }catch(err){result.textContent=message(err);}
  };
}
function entryOptions(){
  popup('Writing options',`<div class="menu-list">
    ${btn('daily','Daily stats','chart-no-axes-column','menu-btn')}
    ${btn('preview','Reading view','book-open','menu-btn')}
    ${btn('formatting','Formatting','','menu-btn')}
    ${btn('versions','Version history','history','menu-btn')}
    ${btn('export-one','Download Markdown','download','menu-btn')}
    ${!active?btn('journal','All journal entries','notebook-text','menu-btn'):''}
    ${btn('settings','Writing settings','settings','menu-btn')}</div>`);
}
function exportPending(){
  const list=pendingDrafts();
  if(list.length<2)return exportDraft(list[0]);
  const text=list.map(({project,entry})=>'# '+entry?.date+'\n\n'+(project?manuscript(project):entry?.text)).join('\n\n');
  downloadMarkdown('wordhoard-drafts',text);
}
function exportDraft(d?: Pending | null){
  if(d?.project){
    const p=d.project;
    downloadMarkdown((p.title||d.entry?.date||date)+'-draft','# '+p.title+'\n\n'+chapterTexts(p).join('\n\n'));
  }else if(d?.entry)downloadMarkdown(d.entry.date+'-draft',(d.entry.title?"# "+d.entry.title+"\n\n":"")+d.entry.text);
}
async function handle(action: string,el: HTMLButtonElement){
  if(!initialized){
    if(action==='use-tab')elsewhere=false;
    if(action==='reopen' || action==='use-tab')return init();
    return;
  }
  if(operation || (checkingGoal && action!=='check-goal') || (refreshNeeded && action!=='refresh') ||
      (retryRoute && !['retry','draft','reload-version','discard-version'].includes(action)))return;
  if(action.startsWith('tool-'))return tool(action,el);
  // A dismissed chapter retry still owns the editor. Reopen it before
  // another form can mistake its pending change for a writing autosave.
  if(!modal.open && unsaved()?.staged)return saveIssue();
  if(['chapters','add-chapter','join','delete'].includes(action) && dirty() && !problem())void flush();
  const ds=el.dataset, index=Number(ds.i);
  const project=active?.project;
  switch(action){
    case 'close':modal.close();break;
    case 'copied-speech':unplaced='';modal.close();break;
    case 'today':return go('today');
    case 'settings':return go('settings');
    case 'save':{
      if(problem())return saveIssue();
      const owner=dialogId, ready=await finishWriting();
      if(!locked() && owner===dialogId){
        if(!ready)saveIssue();else if(!dirty())tell('Saved on this Mac.');
      }
      break;
    }
    case 'draft':exportPending();break;
    case 'retry':return saveDialogChange(retrySave,true);
    case 'check-goal':return retryGoalCheck();
    case 'retry-change':if(retryChange)return saveDialogChange(retryChange);break;
    case 'edit-change':changeStatus().textContent='';break;
    case 'reload-version':return saveDialogChange(openSavedVersion,true);
    case 'discard-version':return saveDialogChange(()=>openSavedVersion(true),true);
    case 'recover':exportDraft(drafts().find(d=>d.key===ds.key));break;
    case 'discard-draft':{
      const draft=drafts().find(d=>d.key===ds.key);
      if(draft)popup('Discard this draft?',`<p>This will permanently remove the unsaved copy from ${esc(new Date(draft.when).toLocaleString())}. Your saved writing will stay as it is.</p>
        <div class="actions">${btn('close','Cancel')}${btn('confirm-discard','Discard draft','','btn',`data-key="${esc(draft.key)}"`)}</div>`);
      break;
    }
    case 'confirm-discard':
      if(ds.key && !await discardDraft(ds.key))tell('Couldn’t discard the draft. It may still be open in another tab.');
      modal.close();settings();break;
    case 'more':entryOptions();break;
    case 'focus':setFocus(!focusMode);break;
    case 'unpin':pinned='';drawPrompt();break;
    case 'prev':case 'next':case 'month-prev':case 'month-next':
      month=monthShift(month,action.endsWith('prev')?-1:1);calendar();
      if(action.startsWith('month-'))monthPanel();
      break;
    case 'month':monthPanel();break;
    case 'date':return go('day',{date:ds.day,pos:ds.pos!=null?+ds.pos:undefined});
    case 'retry-badges':return renderBadges(main,entries,projects,today);
    case 'retry-drafts':return loadPastChapters(entryFor(date),$('#past-drafts'),$('.prose'));
    case 'daily':return go('stats',{day:date});
    case 'craft':return go('stats',{id:project?.id});
    case 'book-stats':return go('stats',{id:managed?.id});
    case 'journal':return go('library',{shelf:'journal'});
    case 'shelf':return go('library',{shelf:ds.shelf});
    case 'more-results':rowLimit+=60;showResults();break;
    case 'open':return go('project',{id:ds.id,chapter:ds.chapter,pos:ds.pos!=null?+ds.pos:undefined});
    case 'new':newProject();break;
    case 'manage':projectOptions(projects.get(ds.id??''));break;
    case 'project-menu':projectOptions(project);break;
    case 'archive':return saveDialogChange(async()=>{
      if(!managed)return;
      const book={...managed,archived:!managed.archived};
      return saveChange(book,{where:'library',options:{shelf:book.archived?'archived':'projects'}});
    });
    case 'view-book':if(managed)readingView(managed.title,chapterTexts(managed));break;
    case 'preview':readingView(active?chapterName(active.project,active.chapter):entryFor(date).title||fullDate(date),readingText(target().text));break;
    case 'formatting':popup('Formatting',formattingHelp,true);break;
    case 'chapters':chapters();break;
    case 'join':case 'delete':return combineOrDelete(action==='join',false);
    case 'confirm-join':case 'confirm-delete':return combineOrDelete(action==='confirm-join',true);
    case 'move-up':case 'move-down':return saveDialogChange(async()=>{
      const i=index, j=i+(action==='move-up'?-1:1);
      if(!project || !active)return;
      const list=[...project.chapters], from=list[i], to=list[j];
      if(!from || !to)return;
      [list[i],list[j]]=[to,from];
      const reordered={...project,chapters:list}, chapter=active.chapter;
      return saveChapters(reordered,()=>{
        // Only the order changed. Keep the editor, its selection and its undo stack.
        active={project:reordered,chapter};
        if(writer)writer.manuscript=active;
        chapterLinks();
        if(!modal.open)return;
        if(dialogId===reviewId)return modal.close();
        changeStatus().textContent='';
        $('.chapters',modal).innerHTML=chapterRows(active);
        requestAnimationFrame(()=>{
          const move=modal.querySelector<HTMLElement>(`[data-action="${action}"][data-i="${j}"]:enabled`);
          (move??modal.querySelector<HTMLElement>(`.pick[data-chapter="${from.id}"]`))?.focus();
        });
      });
    });
    case 'name-day':case 'add-chapter':case 'rename':case 'split':case 'name-chapter':nameForm(action);break;
    case 'use-date':{
      const day=date;
      input('#title').value='';
      return saveDialogChange(()=>saveName('name-day',day));
    }
    case 'versions':return versions();
    case 'version':return viewVersion(index);
    case 'restore':return saveDialogChange(restore);
    case 'old-download':{
      const old=preview;
      if(old && 'text' in old)downloadMarkdown(date+'-v'+old.revision,old.text);
      break;
    }
    case 'export-one':downloadMarkdown(active?active.project.title+' - '+chapterName(active.project,active.chapter):date,readingText(target().text));break;
    case 'book-export':if(managed)downloadMarkdown(managed.title,manuscript(managed));break;
    case 'export-month':case 'all-text':{
      const days=sortedDays().filter(e=>e.text.trim()&&(action==='all-text'||e.date.startsWith(month))).reverse();
      if(!days.length)return tell('No journal text to export yet.');
      download('wordhoard-'+(action==='all-text'?'journal':month)+'.txt',exportText(days));break;
    }
    case 'backup':{
      const owner=dialogId;
      el.disabled=true;
      try{
        const snapshot=await api('backup');
        if(locked() || owner!==dialogId || dirty())return tell('Writing changed. Start the backup again.');
        download('wordhoard-backup-'+today+'.json',exportBackup(snapshot.entries,snapshot.projects,snapshot.dayDrafts));
        modal.close();
      }catch{
        if(locked() || owner!==dialogId || dirty() || page!=='settings')return;
        popup('Full backup','');
        showRecovery(recovery('Couldn’t save your backup','Wordhoard couldn’t gather all your writing into one file.',
          'backup','No partial backup was downloaded.'));
      }finally{el.disabled=false;}
      break;
    }
    case 'import':importPanel();break;
    case 'refresh':return saveDialogChange(verifyUpload,true);
    case 'retry-import':case 'do-import':return saveDialogChange(async()=>{
      if(!upload)return;
      const submitted=Date.now(), day=iso(new Date(submitted));
      let receipt, request;
      try{
        // The goal may have changed since preview. Recompute inferred goals
        // and completion times together before retrying a rejected import.
        if(action==='retry-import' && upload.entries.some(e=>e.plainText)){
          await loadAll();
          if(page==='settings')input('#goal').value=String(goal);
        }
        if(day!==upload.today)upload=await rereadImport(day);
        request=upload.submit({today:day,goal,existing:entries},submitted);
        receipt=await importWriting(request,(batch,total)=>{
          changeStatus().textContent=`Importing batch ${batch} of ${total}…`;
        });
      }catch(error){
        // Batches are private until the final request. Keep the file and
        // the submit button intact if staging was interrupted.
        if(!request || !(error instanceof UnconfirmedImport))throw new ImportFailure(message(error));
      }
      refreshNeeded={request,submitted,receipt};
      await verifyUpload();
    });
  }
}
async function verifyUpload(){
  if(!upload || !refreshNeeded)return;
  const {receipt,submitted}=refreshNeeded;
  changeStatus().textContent='Checking imported writing…';
  let check=await checkImport(refreshNeeded.request);
  if(!receipt && !refreshNeeded.rejection && check.missing.length){
    // A reader may have seen the old database while the final request
    // was committing. An insert under the same duplicate checks waits for
    // that writer. Read back the content again even after a successful reply.
    try{
      // Recheck inferred goals, retaining the original date and submission time.
      refreshNeeded.request=upload.submit({today:iso(),goal,existing:entries},submitted);
      await importWriting(refreshNeeded.request,()=>{});
    }catch(error){
      if(error instanceof UnconfirmedImport)throw error;
      // Don't keep posting a rejected upload if the next read also fails.
      refreshNeeded.rejection=message(error);
    }
    check=await checkImport(refreshNeeded.request);
  }
  const {rejection}=refreshNeeded;
  refreshNeeded=undefined;
  active=null;date=today=iso();month=today.slice(0,7);
  nativeProgress();
  if(page==='settings')input('#goal').value=String(goal);
  if(page==='library')showLibrary();
  const {matching,conflicts,missing}=check;
  if(rejection && missing.length)throw new ImportFailure(rejection);
  const summary=receipt?
    `Store report · Imported ${plural(receipt.imported,'journal day')}, ${plural(receipt.projectsImported,'manuscript')} and ${plural(receipt.dayDraftsImported??0,'dated draft')}. Skipped ${receipt.skipped+receipt.projectsSkipped+(receipt.dayDraftsSkipped??0)}.` :
    'The import reply was lost. Couldn’t confirm how many items were newly imported or skipped.';
  const list=(label:string,items:string[])=>items.length?
    `<details><summary>${label} (${items.length})</summary><ul>${items.map(name=>'<li>'+esc(name)+'</li>').join('')}</ul></details>`:'';
  changeStatus().innerHTML=`<p>${summary}</p><p>${plural(matching.length,'item')} matched on disk.</p>`+
    list('Conflicts · different writing on disk',conflicts)+list('Missing from the store',missing)+
    list('Verified matches',matching);
  $('#import-result').innerHTML=btn('close','Done','','btn primary');
  upload=null;
}
function message(error: unknown){
  return error instanceof Error?error.message:'Something went wrong.';
}
function report(error: unknown){
  if(modal.open){
    let out=modal.querySelector<HTMLElement>('[role=alert]');
    if(!out){out=document.createElement('p');out.setAttribute('role','alert');$('.modal-body').append(out);}
    out.textContent=message(error);
  }else tell(message(error)||'Something went wrong.',6000);
}
async function command(action: string,button: HTMLButtonElement){
  // A tool may use the original click gesture to start audio. Only wait
  // when speech actually owns the editor and may still insert a phrase.
  if(!modal.open && !['focus','unpin','prev','next'].includes(action)){
    const speech=stopDictation();
    if(speech){
      const owner=dialogId, ready=await speech;
      if(owner!==dialogId)return;
      if(!ready && !action.startsWith('tool-'))return saveIssue();
    }
    if(unplaced)return speechIssue();
  }
  return handle(action,button);
}
document.addEventListener('click',ev=>{
  if(!(ev.target instanceof Element))return;
  const button=ev.target.closest('button');
  if(!button || button.disabled)return;
  const where=button.dataset.go;
  if(where==='today' || where==='write' || where==='stats' || where==='library' || where==='badges' || where==='settings')go(where).catch(report);
  else if(button.dataset.action)command(button.dataset.action,button).catch(report);
});
document.addEventListener('submit',ev=>{
  ev.preventDefault();const f=ev.target;
  if(!initialized || locked() || !(f instanceof HTMLFormElement))return;
  const kind=f.dataset.kind, day=date;
  if(f.id==='create'){
    const format=new FormData(f).get('kind');
    saveDialogChange(()=>createProject(format));
  }
  if(f.id==='naming' && kind)saveDialogChange(()=>saveName(kind,day));
  if(f.id==='goal-form'){
    const value=+input('#goal').value;
    popup('Daily word goal','<p>'+plural(value,'word')+'</p><button type="submit" form="goal-form" class="btn">Save goal</button>');
    saveDialogChange(async()=>{
      try{
        if(failedGoalDialog===dialogId)await loadAll();
        await setGoal(value);
      }catch(error){
        // A lost reply may have advanced the entry revision on disk.
        // Reconcile both parts before Close can return to the editor.
        failedGoalDialog=dialogId;
        await checkGoal();
        if(goal!==value || entryFor().goal!==value)throw error;
      }
      failedGoalDialog=undefined;
      nativeProgress();
      modal.close();
      tell('Daily goal saved.');
    });
  }
});
document.addEventListener('keydown',ev=>{
  if(!initialized||modal.open||ev.isComposing)return;
  const mod=ev.ctrlKey||ev.metaKey;
  if(ev.key==='?'&&!mod&&!ev.altKey&&!(ev.target instanceof Element&&ev.target.closest('input,textarea,select,[contenteditable]'))){
    ev.preventDefault();popup('Formatting',formattingHelp,true);return;
  }
  if(page!=='write')return;
  if(mod && ev.key.toLowerCase()==='s'){ev.preventDefault();command('save',$<HTMLButtonElement>('#save')).catch(report);}
  if(ev.key==='Escape'&&focusMode)setFocus(false);
  if(writing()&&(ev.key==='F11'||(mod&&ev.shiftKey&&ev.key==='Enter'))){ev.preventDefault();setFocus(!focusMode);}
});
async function midnight(){
  if(!initialized || iso()===today)return;
  while(operation){
    if(!await operation || iso()===today || modal.open)return;
  }
  if(locked() || modal.open)return;
  const owner=dialogId, start=route;
  const ready=await finishWriting();
  if(iso()===today || modal.open || locked() || dialogId!==owner || route!==start || pendingPop)return;
  if(unplaced)return speechIssue();
  if(!ready)return saveIssue();
  if(dirty())return;
  const wasCurrent=date===today;
  today=iso();previousInput=0;
  nativeProgress();
  if(wasCurrent){
    date=today;month=today.slice(0,7);
    if(page==='write'){
      if(active && writer){writer.entry=entryFor(date);updateCount();}
      else showPage('today');
      tell('A new writing day has started.');
    }
  }else if(page==='write')calendar();
}
async function openTodayFromReminder(){
  await finishing;
  await midnight();
  // AppKit has already brought the window forward. Keep unfinished forms
  // and the current daily editor's selection, dictation and undo history.
  if(modal.open)return;
  if(writer && !active && date===today && currentWriter(writer)){
    writer.editor.focus({preventScroll:true});
    return;
  }
  await go('today');
}
// Quit waits for dictation and any dialog transaction, including a goal change.
window.wordhoard={flush:async()=>{
  do{
    while(operation)if(!await operation)return false;
    if(locked())return false;
    // A rejected structural retry leaves the original chapter intact.
    // Only a live draft, conflict or unplaced speech still needs recovery.
    await finishWriting();
    if(dirty() || unplaced)return false;
  }while(operation || dirty());
  return !locked() && !(modal.open && failedGoalDialog===dialogId);
}};
let opening=false, newLink=false, elsewhere=false, installed=false;
function openedElsewhere(){
  // A late reply must never interrupt a writer who already started here.
  if(navigation || previousInput || dirty() || modal.open)return;
  elsewhere=true;
  initialized=false;
  editor()?.dispose();
  $('#mast').hidden=dock.hidden=true;
  main.className='opening';
  main.innerHTML=`<div class="recovery"><span class="emblem" aria-hidden="true"></span>
    <h1>Your writing is already open in another tab</h1>
    <p>You can close this tab and continue writing there.</p>
    ${btn('use-tab','Use this tab instead','','btn primary')}</div>`;
  main.focus();
}
async function init(){
  if(initialized || elsewhere)return;
  if(opening){newLink=true;return;}
  opening=true;
  let moved=false;
  const retry=document.querySelector<HTMLButtonElement>('[data-action="reopen"]');
  if(retry){retry.disabled=true;retry.textContent='Opening…';}
  // Only one startup may publish its reads or install the editor and listeners.
  // If the link changes during a read, repeat the whole read with the new key.
  do{
    newLink=false;
    try{if((await loadAll()).moved)moved=true;}
    catch(error){
      if(newLink)continue;
      opening=false;
      if(elsewhere)return;
      const fileError=error instanceof SaveError && error.status===500;
      const reason=desktop || fileError?'Wordhoard couldn’t read the writing saved on this Mac.':
        error instanceof SaveError && error.status===403?'This tab needs a current launch link to open your writing.':
        'Wordhoard couldn’t reach your writing on this Mac.';
      main.innerHTML=recovery('Couldn’t open your writing',reason,'reopen',
        desktop && fileError?error.message:
        desktop?'If this keeps happening, quit Wordhoard and reopen it.':
        fileError?'Check that your journal folder is private and you have permission to read and write it. Then try again.':freshLink);
      main.focus();
      return;
    }
  }while(newLink);
  opening=false;
  if(elsewhere)return;
  today=iso();
  if(!installed)install();
  showPage('today');
  initialized=true;
  $('#mast').hidden=false;
  const notices: string[]=[];
  if(moved)notices.push('Your journal moved to Wordhoard. The old folder name still opens the same files.');
  if(drafts().length)notices.push('An unsaved draft is available in Settings.');
  if(notices.length)tell(notices.join(' '),moved?10000:7000);
}
function install(){
  installed=true;
  installClipboard();
  tool=setupTools({getTotal:(day=iso())=>dailyCount(entries.get(day)),setPrompt:text=>{pinned=text;drawPrompt();}});
  $('#tools').insertAdjacentHTML('beforeend',ib('focus','maximize','Focus mode (F11)'));
  setupNative(()=>openTodayFromReminder().catch(report),speechTarget);
  window.history.scrollRestoration='manual';
  watchBadges(()=>({entries,projects,today}),()=>go('badges'));
  setInterval(midnight,5000);
  window.addEventListener('focus',midnight);
  window.addEventListener('resize',fitEditor);
  document.fonts.ready.then(fitEditor);
}
window.addEventListener('differentjournal',async()=>{
  while(operation)await operation;
  if(!differentJournal)return;
  if(dirty())return saveIssue();
  // Preserve the operation's own retry button, for example a pending import.
  const button=(modal.open?modal:main).querySelector<HTMLButtonElement>('.recovery .primary');
  if(button?.dataset.action){
    const panel=button.closest('.recovery');
    if(panel)panel.outerHTML=journalRecovery(button.dataset.action,panel.querySelector('.actions')?.innerHTML);
  }else if(initialized){
    if(!modal.open){
      popup('This is a different journal','');
      reviewId=dialogId;
    }
    showRecovery(journalRecovery('retry'));
  }
});
window.addEventListener('launchkey',async()=>{
  if(!initialized)return init();
  // A retry already under way may still be using the previous key.
  while(operation)await operation;
  if(checkingGoal)return retryGoalCheck();
  if(refreshNeeded)return saveDialogChange(verifyUpload,true);
  if(!dirty())return;
  if(modal.open && modal.querySelector('[data-action="retry"]'))saveDialogChange(retrySave,true);
  else if(!retryRoute)flush();
});
applyStyle();
if(!desktop)listenForLaunch(()=>!elsewhere && (
  !!document.querySelector('[data-action="reopen"]') || dirty() || checkingGoal || !!refreshNeeded
),openedElsewhere);
init();
