import { loading as loadingScreen } from './loading.ts';
import { isRecord } from './types.ts';
import { formatOf,isArticle,isWhole,lookOf,oldLook,readingMinutes,type Format } from './articles.ts';
import type { Chapter, DatedChapter, EditSelection, EntriesResponse, Entry, ImportRequest, ImportResponse, Project, ProjectsResponse, Version } from './types.ts';
import type { Pending,Recovery } from './store.ts';
import type { Editor, EchoSelection } from './editor.ts';
import { $,escape as esc,icon,ib,btn,art,modal,dialogId,popup,dismiss,recovery as recoveryScreen,showRecovery,say,tell,download,remember,read,newPlace,whenSaved,weekdays,startOfWeek } from './ui.ts';
import { blankEntry,iso,fullDate,pad,monthTitle,daysInMonth,monthShift,dailyCount,countWords,chapterSize,projectSize,prepareManuscript,plural,number,recordEdit,recordManuscriptEdit,replaceChapters,splitChapter,joinChapters,restoreChapters,restoreEntry,movePage,importProject,recordImport,done,hasEntry,placeholder,closeDay,beginEdit,holdingProgress,settleProgress,writingToday,calendarLabel,shift } from './journal.ts';
import { journalDevice,readHost,saves,tellHost,wording } from './host.ts';
import { asTyped,glass,setCorrections,typing } from './glass.ts';
import { heldText } from './held-text.ts';
import { isCommand,reportState,runCommand,showHeader,watchKeyboard } from './commands.ts';
import { differences,draftView } from './unsaved.ts';
import { unreadable } from './recovery-files.ts';
import { api,journalHeaders,listenForLaunch,differentJournal,expired,loadAll,importWriting,checkImport,UnconfirmedImport,SaveError,entries,projects,earned,goal,entryFor,setGoal,finishDay,endWritingDay,canMark,mark,stage,keepPrevious,rejected,flush,dirty,problem,discardLocal,canReopen,pendingDrafts,reopenSaved,keepDictation,discardDraft,usedPart,drafts,findDraftFiles,keepDraftNow,keepComposed,keepHeld,keepLoose,unsaved,badgeDrafts,mergeUnderWay,pairsOf,choosePairs } from './store.ts';
import { datedTexts } from './drafts.ts';
import { ownTexts,ownTitle } from './own-quotes.ts';
import { keyboardCurls, straighten } from './quotes.ts';
import { chapterError,exportBackup,exportRecovery,exportText,isCompressed,previewImport,readCompressed,readWritingFile,recoveryError } from './transfer.ts';
import { bookSource,chapterName,chapterTexts } from './manuscript.ts';
import { exportEntry,exportJournal,exportMenu,submissionDetails } from './submission.ts';
import { renderInsights,scoringHelp,scoringRules } from './insights.ts';
import { mountSearch,type SearchState } from './library-search.ts';
import { searchText } from './search-text.ts';
import { readerRange,paintMatch } from './highlight.ts';
import { setupFocusRings } from './focus-ring.ts';
import { acknowledgments } from './acknowledgments.ts';
import { setupSelectionRows,splitRows } from './selection-rows.ts';
import { canHighlight,setupSpelling } from './spelling.ts';
import { setupOutline } from './outline.ts';
import { breakAt,editedChapters,exportDay,exportPassage,firstHeading,formatName,importPassage,markedChapters,openingHeading,readDay,scenes,splitScenes,startScene,textName,unitOf,unitTitle,withoutMarkers,workOf } from './scenes.ts';
import { fountainActs,readFountain,scriptHtml } from './script.ts';
import { draftFiles,isDocument,leftOut,readDraft,type Draft } from './import-file.ts';
import { plainText } from './prose.ts';
import { dateText } from './at-dates.ts';
import { atList } from './at-list.ts';
import { follow, linkDates, manuscriptLink, movedTo, otherWords, placeOf, type Follow, type Place } from './places.ts';
import type { ImportedText } from './rich-text.ts';
import { breakForm,projectIcon,readBreakForm } from './project-look.ts';
import { quickSwitch,rememberDocument } from './switcher.ts';
import { appleKeyboard,shortcutModifier } from './shortcuts.ts';
import { bookOrder,bookOrders,browseJournal,cacheHistory,entryRows,onThisDay,progress,sortBooks } from './browse.ts';
import { openFind,openPastFind,refreshPastFind,closeFind,findEdge,findQuery,previewReplacement,selectedProse,type Actions,type ReaderDraft } from './find.ts';
import { openSearch } from './search-all.ts';
import { collectionStats,renderBadges } from './badges.ts';
import { watchBadges } from './celebrate.ts';
import { earlierBadges,claimBadges,knowBadges } from './badge-records.ts';
import { promptsPending,restSprint,setupTools,sprinting } from './tools.ts';
import { dictating,nativeProgress,printPage,setupNative,showNativeSettings,spellingHost,stopDictation } from './native.ts';
import { latestManuscript,widgetBadges,widgetProgress,type WidgetPage } from './widgets.ts';
import { PROMPTS } from './prompts.ts';
import { createEditor,installClipboard,selectEcho,sourceRange,speechEdit,splitMarkdown,formattingHelp,placeNames,type History } from './editor.ts';
import { markdown,readingPage,safeLink,headingTitle } from './markdown.ts';
import {normalizeTyping,setOrigins} from './origins.ts';
import { blocks,splitPoint } from './blocks.ts';
import { bookPage } from './book-page.ts';
import { hangAgain } from './hanging.ts';
import { bookDefinitions,chapterMarkdown } from './references.ts';
import { afterMerge,merge,startSync,type PageSide } from './sync.ts';
import { chosenText,samePlace,type Choice } from './sync-work.ts';
import { chosen,drawLine,openWasDeleted,showSyncSettings,offerSync,startSyncUI,syncAction,syncSection,type Kept } from './sync-ui.ts';
import type { Pair } from './records.ts';

type Page = 'write' | 'library' | 'stats' | 'badges' | 'settings';
type Destination = Page | 'today' | 'day' | 'project';
interface Options {
  date?: string
  day?: string
  id?: string
  chapter?: string
  pos?: number
  end?: number
  y?: number
  // The line to hold at y, if it isn't the one at pos.
  line?: number
  near?: boolean
  scene?: boolean
  echo?: EchoSelection
  // Open it at its start to read, or to write in.
  mode?: 'read'|'write'
  shelf?: string
  search?: SearchState
  journalMonth?: string
  rowLimit?: number
  scroll?: number
  // Which link of a page for reading to hold at y.
  link?: number
  // Opened by a link in the text: where its page goes back to, and how it was.
  back?: Back
}
interface Back { route: string, label: string, place?: Options }
// replacement keeps the version from before in history and labels it there.
// With still, the Library stays as it is after a save: same scroll position, same focus.
interface Route { where: Destination, options: Options, replacement?: boolean, keepPrevious?: boolean, still?: boolean, before?: string }
interface Manuscript { readonly project: Project, readonly chapter: Chapter }
interface Writer { editor: Editor, manuscript: Manuscript | null, entry: Entry }

const host=readHost(), inApp=host.platform!=='web', ios=host.platform==='ios', phone=host.idiom==='phone';
const main=$('#main'), dock=$('#dock'), root=document.documentElement;
let initialized=false;
// A new iPhone or iPad starts on the paper that goes with the system. Whoever
// was here before keeps the white one until they choose.
if(ios && newPlace())remember('theme','auto');
const prefs={theme:'day',face:'serif',size:21,spacing:1.75,typewriter:true,count:true,spell:false,...(ios && {autocorrect:glass.autocorrect})};
function setPreference(key: string, value: unknown){
  if((key==='theme' || key==='face') && typeof value==='string')prefs[key]=value;
  if((key==='size' || key==='spacing') && typeof value==='number')prefs[key]=value;
  if((key==='typewriter' || key==='count' || key==='spell' || ios && key==='autocorrect') && typeof value==='boolean')prefs[key]=value;
}
const style=read('style');
if(isRecord(style))for(const [key,value] of Object.entries(style))setPreference(key,value);
const theme=read('theme',prefs.theme);
if(['day','cream','night','auto'].includes(theme))prefs.theme=theme;
const editor=()=>document.querySelector<Editor>('#editor');
const input=(selector: string)=>$<HTMLInputElement>(selector);
let today=writingToday(entries), date=today, month=today.slice(0,7), page: Page='write', previousInput=0, pinned='', focusMode=false;
let active: Manuscript | null=null, managed: Project | undefined;
let writer: Writer | undefined, finishing: Promise<boolean> | undefined;
let flushBadges: ReturnType<typeof watchBadges> | undefined;
let tool: ReturnType<typeof setupTools>;
let unplaced='';
let shelf='projects', journalMonth='', rowLimit=60;
let order=bookOrder(read('library-order'));
// The manuscripts listed since the writer came to the Library or chose an
// order. They keep their places when one of them changes, so no row slips
// away under the pointer.
let listed: string[]=[];
let search: SearchState | undefined;
let upload: ReturnType<typeof prepareImport> | null=null, preview: Project | Entry | undefined;
let insights: ReturnType<typeof renderInsights> | undefined, disposeSearch: (()=>void) | undefined;
let outline: ReturnType<typeof setupOutline> | undefined;
let clearFlash: (()=>void) | undefined, clearReader: (()=>void) | undefined;

const sortedDays=()=>[...entries.values()].filter(hasEntry).sort((a,b)=>b.date.localeCompare(a.date));
const monthKeys=()=>Array.from({length:daysInMonth(month)},(_,i)=>month+'-'+pad(i+1));
const target=()=>active?.chapter??entryFor(date);
const otherChapters=({project,chapter}: Manuscript)=>project.chapters.filter(c=>c!==chapter).map(c=>c.text);
function readingText(text: string){
  if(!active || !text.includes('['))return text;
  const {project,chapter}=active;
  return chapterMarkdown(project.chapters.map(c=>c===chapter?text:c.text),project.chapters.indexOf(chapter));
}
const downloadMarkdown=(name: string,text: string)=>download(name+'.md',exportPassage(text));
const downloadDay=(name: string,day: Pick<Entry,'title' | 'text'>)=>download(name+'.md',exportDay(day));
const writing=()=>page==='write' && (!!active || date===today);
// The page as it is, with nothing that changes it. Over once the app closes.
let reading=false;

function rememberPlace(){
  const ed=editor();
  // Looking through a book doesn't move the place where the writing goes on.
  if(reading || !active || !ed || ed.dataset.chapter!==active.chapter.id)return;
  const {project,chapter}=active;
  remember('place-'+project.id,{id:chapter.id,pos:ed.selectionStart});
  remember('cursor-'+chapter.id,ed.selectionStart);
}
window.addEventListener('pagehide',rememberPlace);
window.addEventListener('beforeunload',event=>{
  // The browser cannot await the native flush bridge. The store only
  // sees committed writing, so guard the in-progress candidate here.
  if(writer?.editor.composition || typed)event.preventDefault();
});
document.addEventListener('visibilitychange',()=>{if(document.hidden)rememberPlace();});
// Keep navigation in memory so search phrases and private titles stay out of URLs.
const routes=new Map<string,Route>();
// The manuscript on screen, and the undo history of the chapters visited in it.
let book: ReturnType<typeof bookPage> | undefined;
const histories=new Map<string,History>();
// After following a link, also of the page it was on.
let linked=false;
let route: string | undefined, pendingPop: string | undefined;
let navigation=0;
function currentRoute(): Route | undefined {
  const {before,options:{back}={}}=routes.get(route??'')??{};
  if(page==='library')return {where:page,options:{shelf,search,journalMonth,rowLimit,scroll:scrollY}};
  if(page==='write')return active?{where:'project',options:{id:active.project.id,chapter:active.chapter.id,back},before}:{where:'day',options:{date,back},before};
  return route?routes.get(route):undefined;
}
function pushRoute(where: Destination,options: Options,pop?: string){
  if(pop){route=pop;return;}
  // Back/Forward already moved the browser while this save was in flight.
  // Don't push a new entry over the destination (and lose Forward).
  if(pendingPop)return;
  const replace=!route, before=route;
  route=crypto.randomUUID();
  routes.set(route,{where,options,before});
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
// Off on the Mac, where its own settings correct the writer's typing.
function typingAids(ed: Editor){
  ed.spellcheck=browserSpelling();
  ed.setAttribute('autocorrect',prefs.autocorrect?'on':'off');
  if(ios)for(const [name,value] of Object.entries(glass.attributes))ed.setAttribute(name,value);
}
// In the apps the page marks misspelled words itself. Elsewhere the browser does.
let spelling=spellingHost && canHighlight?setupSpelling(main,spellingHost,(range,text,y)=>{correctSpelling(range,text,y).catch(report);},()=>{
  spelling=undefined;
  applyStyle();
}):undefined;
// iOS only offers its corrections where its own check is on. style.css hides its marks.
const browserSpelling=()=>prefs.spell && (ios || !spelling);
async function correctSpelling(range: Range,text: string,y: number){
  const word=sourceRange(range);
  if(!word || locked() || reading)return;
  if(word.el!==editor()){
    // The word is in a chapter next to the one being written.
    const chapter=word.el.closest('section')?.querySelector<HTMLElement>('[data-chapter]')?.dataset.chapter;
    if(!active || !chapter)return;
    await moveTo({id:active.project.id,chapter,pos:word.end,y});
    if(active?.chapter.id!==chapter)return;
  }
  const ed=editor();
  if(ed?.value===word.text)ed.correct(word.start,word.end,text);
}
function applyStyle(){
  root.dataset.theme=prefs.theme;
  root.dataset.face=prefs.face;
  root.style.setProperty('--size',(prefs.size/16)+'rem');
  root.style.setProperty('--leading',String(prefs.spacing));
  hangAgain();
  spelling?.show(prefs.spell && !reading);
  if(ios){
    root.toggleAttribute('data-spelling',!!spelling);
    setCorrections(!!prefs.autocorrect);
    keyboardCurls(prefs.spell);
  }
  const ed=editor();
  if(ed && ios)typingAids(ed);
  else if(ed)ed.spellcheck=browserSpelling();
  $('#wordcount').hidden=!prefs.count;
}
// Autosave runs at least every 2.8 seconds. Mention it only when a save is
// taking longer, or the label would change back and forth while typing.
const slowSave=4000;
let slowTimer: ReturnType<typeof setTimeout> | undefined, slow=false, statusShown='';
function settled(){
  clearTimeout(slowTimer);
  slowTimer=undefined;
  slow=false;
}
// The label is at the end of the page, so say a failure too. Say it once, not
// again for each try.
let saveFailed=false;
function saveAlert(failed: boolean){
  if(failed===saveFailed)return;
  saveFailed=failed;
  $('#save-alert').textContent=!failed?'':ios?'Save failed. Tap Save failed to review.':'Save failed. Press '+(appleKeyboard()?'Command':'Control')+' S to review.';
}
function status(){
  const issue=problem(),pending=dirty();
  if(issue || !pending)saveAlert(!!issue);
  if(!pending || issue)settled();
  else slowTimer??=setTimeout(()=>{slow=true;status();},slowSave);
  const shown=issue?icon('history')+'Save failed · Review':slow?icon('clock-3')+'Saving…':icon(ios?'check':'lock-keyhole')+(active?.project.revision||entries.get(date)?.revision?'Saved locally':'Private');
  if(shown===statusShown)return;
  statusShown=shown;
  $('#save').classList.toggle('error',!!issue);
  $('#save').innerHTML=shown;
}
// What each part of the page shows. The word count and the calendar are
// redrawn while the writer types, and an icon that stays must not blink.
const drawn=new WeakMap<Element,string>();
function draw(el: Element,html: string){
  if(drawn.get(el)===html)return;
  drawn.set(el,html);
  el.innerHTML=html;
}
function updateCount(){
  const e=entries.get(date),count=dailyCount(e);
  if(date===today)nativeProgress(today,count);
  const el=$('#wordcount');
  el.classList.toggle('complete',done(e));
  // On a phone nothing else on the page says what the goal is.
  const check=done(e)?icon('circle-check'):'',label=active?plural(count,'word')+' today':
    ios && !check && date===today?number(count)+' of '+plural(e?.goal||goal,'word'):plural(count,'word');
  // Change only the number while the check stays. WebKit leaves a new icon
  // blank for a few frames, so drawing it on every keystroke made it flicker.
  if(drawn.get(el)===check && el.lastChild)el.lastChild.nodeValue=label;
  else{
    drawn.set(el,check);
    el.innerHTML=check+label;
  }
  el.title=(e?.projectWords?plural(e.projectWords,'word')+' from manuscripts · ':'')+'Daily goal of '+number(e?.goal||goal)+' · View stats';
  const total=document.querySelector('#chapterTotal');
  if(active && total)total.textContent=plural(chapterSize(active.chapter,editor()?.definitions),'word');
  status();
}
window.addEventListener('savestate',status);
// Typing during a save leaves newer words pending, but this one still finished.
window.addEventListener('savedrevision',()=>{
  if(saveFailed)say('Your writing is saved again.');
  saveAlert(false);
  settled();status();
});
window.addEventListener('backupwarning',event=>{
  if(!(event instanceof CustomEvent) || typeof event.detail!=='string')return;
  // Let the save finish its normal confirmation before showing the warning.
  const message=event.detail;
  setTimeout(()=>tellOutside(message,10000),0);
});
function whenClosed(run:()=>void){
  if(modal.open)modal.addEventListener('close',run,{once:true});
  else run();
}
// An open window covers the message at the foot of the page, so wait for it to close.
const tellOutside=(message:string,delay?:number)=>whenClosed(()=>tell(message,delay));
window.addEventListener('creditsettled',()=>{
  if(writing()){calendar();updateDays();updateCount();}
});
window.addEventListener('goalupdated',()=>{
  if(writing()){calendar();updateDays();updateCount();}
});
const changeStatus=()=>$('#change-status');
const freshLink='Double-click Open Wordhoard.command for a fresh link.';
const otherVersion=inApp?'A different version was saved on '+journalDevice()+'.':'Another tab saved a different version.';
function journalRecovery(retry:string,options=''){
  return recoveryScreen('This is a different journal',
    dirty()?'Your draft is still here. Wordhoard won’t save it to the other journal.':ios?'This isn’t the journal you were writing in.':'This tab belongs to another journal.',
    retry,'Reopen the original journal and try again.',options);
}
function recovery(title:string,reason:string,retry:string,detail:string,options=''){
  if(differentJournal)return journalRecovery(retry,options);
  return recoveryScreen(title,reason,retry,!inApp && expired?freshLink:detail,options);
}
let reviewId: number | undefined;
function speechIssue(){
  popup('Copy your dictation',`<p>The original document changed and there’s no room for a draft. Copy these words before continuing.</p>
    <label>Unsaved dictation<textarea readonly rows="6">${esc(unplaced)}</textarea></label>
    <div class="actions">${btn('copied-speech','I’ve copied it')}</div>`);
}
// Block new recordings while navigation, rollover or Quit waits for the
// current recognition result and its save. Concurrent requests share the wait.
async function settleWriting(){
  // A composition may start while an earlier autosave is still in flight.
  do{
    while(writer?.editor.composition)await writer.editor.composition;
    finishBlock();
    const ready=await (stopDictation()??flush());
    if(!ready)return false;
  }while(writer?.editor.composition);
  return true;
}
function finishWriting(){
  finishing??=settleWriting().finally(()=>{finishing=undefined;});
  return finishing;
}
function saveIssue(){
  const issue=problem(), conflict=issue?.conflict;
  if(!modal.open){
    popup('Couldn’t save your writing','');
    reviewId=dialogId;
  }
  const reason=conflict?otherVersion:!issue?'Your latest edits are still unsaved.':
    inApp?'Wordhoard couldn’t write your latest changes to '+journalDevice()+'.':'This tab couldn’t send your latest edits to Wordhoard.';
  const detail=canReopen()?'If you open the saved version, your draft will stay in Settings until you discard it.':
    !issue?'After saving, try this change again.':
    !inApp && issue instanceof SaveError && issue.status===403?freshLink:
    rejected() || issue instanceof SaveError && issue.lasting?issue.message:'Keep '+(ios?'Wordhoard':inApp?'this window':'this tab')+' open until your writing is saved.';
  const {hint,buttons}=draftDownloads();
  const held=unsaved()?.staged && heldWords().trim();
  showRecovery(recovery(issue?'Couldn’t save your writing':'Save your writing first',reason,'retry',
    detail+hint+(held?' The draft leaves out what you typed last: “'+held+'”':''),
    buttons+(canReopen()?btn('reload-version','Open saved version','','text-btn'):'')));
}
async function go(where: Destination,options: Options={},pop?: string,held=false){
  if(!initialized)return;
  const original=writer;
  if(!held){
    // Words typed for a chapter that is still opening reach it before the page
    // goes anywhere else. Only the writer's last choice goes ahead.
    const wish=++choice, owner=dialogId;
    while(settling)await settling;
    if(wish!==choice || owner!==dialogId || (pop && pendingPop!==pop))return;
  }
  if(pop){
    while(operation){
      if(!await operation || pendingPop!==pop || modal.open)return;
    }
    // Back then Forward can return to the same history entry after a
    // chapter change has already replaced the editor underneath it.
    if(pop===route && writer===original)return;
  }
  if(locked())return;
  // Leaving the manuscript ends a move, so what is typed stays here.
  const leaves=!!active && (where!=='project' || options.id!==active.project.id);
  if(leaves && moving){
    releaseKeys();
    typeHeld(true);
    editor()?.focus({preventScroll:true});
  }
  if(page==='write')rememberPlace();
  const owner=dialogId, request=++navigation;
  if(leaves)leaving++;
  const ready=await finishWriting().finally(()=>{if(leaves)leaving--;});
  if(locked() || owner!==dialogId || request!==navigation || (pop && pendingPop!==pop))return;
  if(unplaced)return speechIssue();
  if(!ready || dirty())return saveIssue();
  showPage(where,options,pop);
}
// A switch waits for the save in progress. Keep what is typed meanwhile
// for the chapter the writer chose. Each \r stands for one of the pastes.
let moving=0, leaving=0, typed='', pastes: DataTransfer[]=[];
// The dialog a chapter was chosen in stays open until the chapter does.
let chosenIn: number | undefined;
const inField=(target: EventTarget | null)=>modal.open?chosenIn!==dialogId:target instanceof HTMLInputElement;
function holdKey(ev: KeyboardEvent){
  const deletes=ev.key==='Backspace' || ev.key==='Delete';
  // WebKit names the letter that starts a composition. Only its code differs.
  if(inField(ev.target) || modal.open && ev.key==='Escape' || ev.isComposing || ev.keyCode===229 || (ev.metaKey || ev.ctrlKey) && !deletes)return;
  ev.preventDefault();ev.stopImmediatePropagation();
  // A second press of New chapter is not text.
  if(!typed && ev.target instanceof HTMLElement && ev.target.matches('button') && /^( |Enter)$/.test(ev.key))return;
  if(ev.key==='Enter')typed+=ev.repeat?'':'\n';
  else if(ev.key==='Tab')typed+=ev.shiftKey?'':'\t';
  else if(ev.key==='Backspace'){
    const shorten=(text: string)=>ev.metaKey?text.replace(/[^\r\n]*$/,''):ev.ctrlKey || ev.altKey?text.replace(/\S*[^\S\r]*$/,''):[...text].slice(0,-1).join('');
    if(!typed.endsWith('\r'))typed=shorten(typed);
    else{
      // What is left of the paste goes in as plain text.
      const data=pastes.pop(), text=shorten(data?.getData('text/plain').replace(/\r\n?/g,'\n')??'');
      if(text)pastes.push(clipboard([['text/plain',text]]));
      else typed=typed.slice(0,-1);
    }
  }else if([...ev.key].length===1)typed+=ev.key;
}
function clipboard(items: [string,string][]){
  const data=new DataTransfer();
  for(const [type,text] of items)data.setData(type,text);
  return data;
}
// A clipboard can only be read during its event. Keep every form of it, so
// formatting and the credit for moved words survive.
function holdPaste(ev: ClipboardEvent){
  const data=ev.clipboardData;
  if(inField(ev.target) || !data)return;
  ev.preventDefault();ev.stopImmediatePropagation();
  pastes.push(clipboard(data.types.filter(type=>type!=='Files').map(type=>[type,data.getData(type)])));
  typed+='\r';
}
// The emoji picker and other tools insert text without a key.
function holdText(ev: InputEvent){
  if(ev.target!==writer?.editor || ev.inputType!=='insertText' || !ev.data || !ev.cancelable || ev.isComposing)return;
  ev.preventDefault();ev.stopImmediatePropagation();
  typed+=ev.data.replace(/\r\n?/g,'\n');
}
function heldWords(){
  let i=0;
  return typed.replace(/\r/g,()=>pastes[i++]?.getData('text/plain')??'');
}
function releaseKeys(){
  window.removeEventListener('keydown',holdKey,true);
  window.removeEventListener('paste',holdPaste,true);
  window.removeEventListener('beforeinput',holdText,true);
}
function typeHeld(now=false){
  const ed=writer?.editor, text=typed, clips=pastes;
  // The chapter is locked while a failed change waits for another try.
  if(moving && !now || locked() || ed?.readOnly)return;
  if(typed && ed?.composition){void ed.composition.then(()=>typeHeld());return;}
  typed='';pastes=[];
  // A passage selected before the move is not what these words replace.
  if(text)ed?.setSelectionRange(ed.selectionEnd);
  if(ed)for(const part of text.split(/([\r\n])/)){
    if(part==='\r')ed.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clips.shift() ?? null,bubbles:true,cancelable:true}));
    else if(part==='\n')ed.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertParagraph',bubbles:true,cancelable:true}));
    // A plain line break, which never continues a list.
    else if(part)ed.insertText(part.replace(/\v/g,'\n'));
  }
}
const moveTo=(place: Options)=>holdKeys(()=>go('project',place,undefined,true));
async function holdKeys(run: ()=>Promise<unknown> | undefined){
  // Nothing typed while reading is meant for the next chapter.
  if(reading){
    try{await run();}finally{chosenIn=undefined;}
    return;
  }
  if(glass.holdTyping)return holdTyping(run);
  // Someone already on the way out does not want another chapter.
  if(leaving)return editor()?.focus({preventScroll:true});
  moving++;
  window.addEventListener('keydown',holdKey,true);
  window.addEventListener('paste',holdPaste,true);
  window.addEventListener('beforeinput',holdText,true);
  const from=writer;
  try{
    // The editor keeps the focus, so an accent or a composition is not lost.
    await run();
  }finally{
    if(!--moving){
      releaseKeys();
      chosenIn=undefined;
      if(writer && writer===from && !modal.open)writer.editor.focus({preventScroll:true});
      // A move can fail. What was typed meanwhile then belongs where it began.
      typeHeld();
    }
  }
}
// A phone keyboard sends no useful keydown and closes when nothing has focus.
const held=heldText(text=>keepHeld(text,date,active?chapterName(active.project,active.chapter):''));
let holding=0, choice=0;
// Every chapter change under way, until its words have been placed.
let settling: Promise<unknown> | undefined;
function holdTyping(run: ()=>Promise<unknown> | undefined){
  // Words typed for the chapter chosen before this one have to reach it first.
  const divided=holding>0 && (held.waiting || held.divided), before=divided?settling:undefined;
  if(divided)held.cut();
  holding++;
  choice++;
  held.hold();
  async function move(){
    if(before)await before;
    try{await run();}
    finally{
      holding--;
      // Someone else's move is still running and will place the words.
      if(!holding || held.divided)await placeHeld(!holding);
    }
  }
  const job=move();
  const all=Promise.allSettled([settling,job]).then(()=>{if(settling===all)settling=undefined;});
  settling=all;
  return job;
}
// The words on their way belong to no editor yet, and the one in the page is
// about to close.
const changingChapter=()=>holding>0 || !held.empty;
// After a failed save this is still the old chapter, which keeps the words.
async function placeHeld(focus: boolean){
  const text=await held.take(), source=writer, ed=source?.editor;
  // More may have been chosen while the last word was being finished.
  if(focus && !holding && ed && !modal.open)ed.focus({preventScroll:true});
  let left=text;
  for(const part of text.split(/(\n)/)){
    if(!part)continue;
    if(!source || !ed || ed.readOnly || locked() || !currentWriter(source) || !canEdit(source))break;
    const before=ed.value;
    if(part==='\n')ed.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertParagraph',bubbles:true,cancelable:true}));
    else ed.insertText(part);
    if(ed.value===before)break;
    left=left.slice(part.length);
  }
  // Only let go of a word once another draft holds it.
  if(text.length>left.length)keepDraftNow();
  if(left.trim()){
    keepLoose(left,date,active?chapterName(active.project,active.chapter):'');
    showUnsaved();
  }
  held.placed();
  // With no editor to go to, a focused hidden field would swallow typing.
  const field=document.activeElement;
  if(!holding && field instanceof HTMLElement && field.id==='held-text')field.blur();
}
// Clearing a page mid-draft can't send the writer to another day. Keep the
// open page after flying west even while it has no words.
function currentDay(){
  if(today===shift(iso(),1) && entries.get(today)?.startedAt!=null)return today;
  return writingToday(entries);
}
function updateDay(day=currentDay()){
  if(day===today)return;
  // Only earlier days close here. A page from a clock set ahead stays open
  // until a manuscript holding its words is edited. Then closeDay() and the
  // store both close it, so the book keeps those words.
  if(today<day){
    const previous=entries.get(today);
    if(previous)void finishDay(previous).then(()=>{if(host.can.sync && page==='write'){calendar();updateDays();}}).catch(report);
    for(const project of projects.values())closeDay(project,day);
  }
  today=day;
}
const monthName=calendarLabel('en-US',{month:'long'});
const weekday=calendarLabel('en-US',{weekday:'long'}), dayMonth=calendarLabel('en-GB',{day:'numeric',month:'long'});
function showHeldDay(){
  document.querySelector('#held-day')?.remove();
  if(active || page!=='write' || date!==today || today<=iso())return;
  document.querySelector('.day-top h1')?.insertAdjacentHTML('afterend',
    `<p id="held-day" class="hint">Still ${weekday(today)} ${dayMonth(today)} here. The next page starts on ${weekday(shift(today,1))}.</p>`);
}
function showPage(where: Destination,options: Options={},pop?: string){
  const current=currentRoute();
  updateDay();
  if(route && current)routes.set(route,options.back?.place?{...current,options:{...current.options,...options.back.place}}:current);
  // Another chapter of the manuscript a link opened still leads back.
  if(!pop && !options.back && where==='project' && options.id && options.id===active?.project.id && current?.options.back)
    options={...options,back:current.options.back};
  // It has served. The copy in the route only needs to know the way back.
  if(options.back?.place)options={...options,back:{...options.back,place:undefined}};
  if(where==='write') {
    where=active?'project':'today';
    if(active)options={id:active.project.id,chapter:active.chapter.id};
  }
  let next: Manuscript | undefined;
  let cursor=options.pos;
  if(where==='project'){
    const project=options.id?projects.get(options.id):undefined;
    const first=project?.chapters[0];
    if(!project || !first)return tell('This manuscript has no chapters.');
    const place=read('place-'+project.id);
    const last=isRecord(place)?place.id:undefined;
    const chapter=project.chapters.find(c=>c.id===(options.chapter||last))||first;
    if(options.echo && (chapter.id!==options.chapter || chapter.text!==options.echo.source))
      return tell(`The ${workOf(project)} changed. Reopen Craft to refresh this echo.`);
    next={project,chapter};
    const position=isRecord(place) && last===chapter.id && typeof place.pos==='number'?place.pos:0;
    cursor??=read('cursor-'+chapter.id,position);
  }
  // Never replay a selection or keep an old chapter in navigation history.
  pushRoute(where,options.echo?{id:options.id,chapter:options.chapter}:{...options,mode:undefined},pop);
  if(options.mode)switchMode(options.mode==='read');
  // Reading is for the manuscript or the day on the page, and the next one
  // opens to write. A link and the way back are still part of reading.
  else if(reading && !pop && !options.back && (next || where==='today' || where==='day') &&
    (next?.project.id??(where==='day' && options.date || today))!==(active?.project.id??date))switchMode(false);
  // Another chapter of the same manuscript only moves the editor.
  const same=!!book && page==='write' && !!next && active?.project.id===next.project.id && main.contains(book.root);
  // A new format changes the words around the text.
  const stay=same && !!next && !!active && formatOf(active.project)===formatOf(next.project);
  const keepUndo=same || linked || !!options.back;
  if(!keepUndo)histories.clear();
  if(!stay){book?.dispose();book=undefined;linked=!!options.back;}
  insights?.dispose();insights=undefined;
  disposeSearch?.();disposeSearch=undefined;
  // WebKit loses the next focus() if the button that opened the dialog has gone.
  modal.close();
  clearFlash?.();clearReader?.();clearReader=undefined;closeFind();
  outline?.dispose();outline=undefined;
  if(!stay)setFocus(false,false);
  previousInput=0;
  const previous=writer?.editor;
  const left=previous?.dataset.chapter??previous?.dataset.date;
  if(keepUndo && previous && left)histories.set(left,previous.history());
  previous?.dispose();writer=undefined;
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
  // Other pages look the same in both modes.
  document.body.classList.toggle('reading',reading && writing());
  if(!stay)main.innerHTML='';
  // Past pages are read-only, but browsing them doesn't leave Write.
  if(page==='write'){
    showWriter(cursor,options.end,options.echo,options);
    // Saving a title rebuilds the same document. Explicit search results,
    // changed text and different documents supply their own positions.
    const ed=editor();
    if(ed && previous && options.pos===undefined && !options.echo && ed.value===previous.value &&
        ed.dataset.date===previous.dataset.date && ed.dataset.project===previous.dataset.project &&
        ed.dataset.chapter===previous.dataset.chapter)
      ed.setSelectionRange(previous.selectionStart,previous.selectionEnd);
  }
  if(page==='library'){
    shelf=options.shelf||'projects';search=options.search;rowLimit=options.rowLimit||60;
    journalMonth=options.journalMonth||'';listed=[];showLibrary(options.scroll);
  }
  if(page==='stats'){
    main.innerHTML='<h1>Stats</h1><div id="insights"></div>';
    insights=renderInsights($('#insights'),{entries,projects,today,journalHeaders,day:options.day,projectId:options.id,
      onDay:d=>d===today?go('today'):go('day',{date:d}),onChapter:(id,chapter,echo)=>go('project',{id,chapter,echo}),
      saveTarget:async(project,target)=>saveDialogChange(async()=>{
        reviewId=dialogId;
        if(target)project.target=target;else delete project.target;
        mark(project);
        if(!await flush(true))throw problem();
      })??false,
      saveCast:async(project,cast)=>saveDialogChange(async()=>{
        reviewId=dialogId;
        if(cast.length)project.cast=cast;else delete project.cast;
        mark(project);
        if(!await flush(true))throw problem();
      })??false});
  }
  if(page==='badges')renderBadges(main,entries,projects,today,flushBadges);
  if(page==='settings')settings();
  if(page!=='write')main.focus({preventScroll:true});
  if(options.mode==='read' || !stay && options.y===undefined && !options.scene)window.scrollTo(0,options.scroll||0);
  drawBack(options.back);
  if(ios){
    // Only places, never titles or searches.
    remember('last-page',active && page==='write'?{where:'project',id:active.project.id,chapter:active.chapter.id}:
      page==='write'?date===today?{where:'today'}:{where:'day',date}:{where:page});
    showUnsaved();
    updateState();
  }
  drawLine(true);
}
function manuscriptHeading({project}: Manuscript){
  const name=isArticle(project)?'Article':'Manuscript';
  return `<div class="project-top"><div class="trail"><button class="back" data-go="library" aria-label="Back to Library">${icon('chevron-left')}Library</button><button class="text-btn" data-go="today">Today</button>
    <button class="text-btn" data-action="chapters"></button><span id="chapterTotal" ${prefs.count?'':'hidden'}></span></div>
    <div>${btn('outline','Outline','panel-left','text-btn','aria-expanded="false" title="Outline'+(ios?'':' ('+(appleKeyboard()?'⌘':'Ctrl')+' O)')+'"')}${phone?'':modeButton()}${ib('craft','chart-no-axes-column',name+' stats')}${ib('versions','history','Version history')}${ib('project-menu','ellipsis',name+' options')}</div></div>
    <div class="heading-wrap"><h1><button data-action="rename" title="Rename ${workOf(project)}">${esc(project.title)}</button></h1></div>`;
}
let historyReady=false;
async function prepareHistory(){
  const day=today, snapshot=[...entries.values()];
  try{
    // Manuscript credit is on the entries. The permanent badge check
    // already measures the full books from its confirmed snapshot.
    const {daily}=await collectionStats(entries,new Map(),day);
    cacheHistory(snapshot,day,daily);
  }catch{ /* The writer can still calculate its own counts. */ }
  historyReady=true;
  updateDays();
}
function updateDays(){
  if(!historyReady)return;
  const line=document.querySelector('#writing-days');
  // In large text the line breaks after a dot, not before it or in "Day 185".
  if(line)draw(line,ios?progress(entries,today,!active).replaceAll(' · ','\u00a0· ').replace(/Day (?=\d)/,'Day\u00a0'):progress(entries,today,!active));
}
function showWriter(cursor?:number,end?:number,echo?: EchoSelection,hold: Pick<Options,'pos'|'y'|'line'|'near'|'scene'|'link'|'mode'>={}){
  try{renderWriter(cursor,end,echo,hold);}
  catch{
    // Leave a failed render outside the save path. Even a document the
    // Markdown parser can't handle can be downloaded byte for byte.
    writer?.editor.dispose();writer=undefined;
    outline?.dispose();outline=undefined;
    book?.dispose();book=undefined;
    dock.hidden=true;
    const name=active?active.project.title+' - '+(active.chapter.title||'Draft'):date;
    const text=target().text;
    main.innerHTML=recoveryScreen('Couldn’t display this '+(active?'chapter':'page'),
      saves('Your writing is unchanged. You can download the original text or open another document.'),
      'retry-document','The rest of your writing is available in the Library.',
      btn('download-source',saves('Download original text'),'download'));
    $('[data-action="download-source"]',main).onclick=()=>download(name+'.md',text);
    main.focus();
  }
}
function renderWriter(cursor?:number,end?:number,echo?: EchoSelection,{pos:asked,y,line,near,scene,link,mode}: Pick<Options,'pos'|'y'|'line'|'near'|'scene'|'link'|'mode'>={}){
  const e=entryFor(date);
  // A reader has no use for a selection. Show the word like a match.
  if(reading && echo){cursor=echo.start;end=echo.end;echo=undefined;}
  if(active && book)$('.heading-wrap button').textContent=active.project.title;
  else main.innerHTML=active?manuscriptHeading(active):
    `<div class="day-top">
      <h1>${date===today?`<button data-action="name-day" title="Edit entry title">${esc(e.title||fullDate(date))}</button>`:esc(e.title||fullDate(date))}</h1>
      <div class="month-nav"></div>
    </div>${phone?'':'<div class="days" role="group" aria-label="Days of the month"></div>'}`;
  if(!active){calendar();showHeldDay();}
  rememberDocument(active?active.project.id+'/'+active.chapter.id:date);
  if(writing()){
    beginEdit(e,entries);
    const pin=document.createElement('div');pin.id='pinned';
    if(!book){
      main.insertAdjacentHTML('beforeend','<div id="writing-days"></div>');
      updateDays();
    }
    const definitions=active?prepareManuscript(active.project,active.chapter):undefined;
    const ed=createEditor(askLink,active?otherChapters(active):[],()=>{
      // A newer draft may arrive between selecting the echo and typing.
      if(echo && (!currentWriter(source) || active?.chapter.text!==echo.source || ed.value!==echo.source.replace(/\r\n?/g,'\n'))){
        ed.setReadOnly(true);
        return tell(`The ${active?workOf(active.project):'manuscript'} changed. Reopen Craft to refresh this echo.`);
      }
      startWriting(ed);
    },definitions,()=>currentWriter(source)?target():undefined,active?.project.kind==='script');
    const source={editor:ed,manuscript:active,entry:e};
    writer=source;
    ed.id='editor';ed.setAttribute('aria-label',active?chapterName(active.project,active.chapter)+' '+workOf(active.project):'Daily writing');
    // A phone has neither key, and VoiceOver would read this every time.
    if(!ios)ed.setAttribute('aria-description','Press Escape, then Tab, to leave the text.');
    typingAids(ed);
    ed.value=target().text;
    ed.reading=reading;
    if(active){
      ed.dataset.project=active.project.id;
      ed.dataset.chapter=active.chapter.id;
    }else ed.dataset.date=date;
    const saved=histories.get(active?.chapter.id??date);
    if(saved)ed.resume(saved);
    if(active){
      if(!book){
        const id=active.project.id;
        book=bookPage(place=>{moveTo({id,...place}).catch(report);});
        main.append(book.root);
      }
      showBook(ed,[pin]);
      chapterLinks();
    }else main.append(pin,ed);
    ed.addEventListener('input',ev=>{
      echo=undefined;
      if(!currentWriter(source) || locked())return;
      onInput(source,ed.value,ev.inputType,ev.data,ed.selectionBeforeInput);
      if(ev.inputType==='insertParagraph' && active?.project.kind==='story' && breakAt(ed.value,ed.selectionStart,ed.definitions))
        holdKeys(()=>sceneChange('start')).catch(report);
    });
    ed.addEventListener('blur',rememberPlace);
    if(active?.project.kind!=='script')atList(ed,{today:()=>today,
      manuscripts:()=>[...projects.values()].filter(p=>p!==active?.project)});
    let leaving=false;
    for(const name of ['pointerdown','blur'])ed.addEventListener(name,()=>{leaving=false;});
    ed.addEventListener('keydown',ev=>{
      if(reading)return;
      const leave=leaving;
      leaving=ev.key==='Escape' && !focusMode && !ev.defaultPrevented && !ev.isComposing && !document.querySelector('.outline');
      if(ev.target===ed&&ev.key==='Tab'&&!ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey){
        ev.preventDefault();
        if(leave)$('button:not([hidden])',dock).focus();
        else ed.insertText('\t');
      }
      else if(ev.target===ed && !ev.defaultPrevented && currentWriter(source)){
        // Backspace at the top of a scene takes the break away again.
        if(ev.key==='Backspace' && !ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.isComposing && active?.project.kind==='story' &&
          !active.chapter.title && ed.selectionStart===0 && ed.selectionEnd===0 && active.project.chapters[0]!==active.chapter){
          ev.preventDefault();
          if(!ev.repeat)holdKeys(()=>sceneChange('join')).catch(report);
        }else book?.cross(ev);
      }
    });
    drawPrompt();
    // An edit made elsewhere can leave a remembered place inside an emoji.
    const place=cursor??ed.value.length, pos=/[\uD800-\uDBFF]/.test(ed.value.charAt(place-1))?place-1:place;
    if(echo){
      if(!selectEcho(ed,echo))tell('Couldn’t select the word. Check the passage before editing.');
    }else{
      if(!ios && matchMedia('(pointer:fine)').matches)ed.focus({preventScroll:true});
      ed.setSelectionRange(pos);
    }
    if(active){
      rememberPlace();
      if(book)outline=setupOutline(ed,active.project,active.chapter,book,chapterLinks);
    }
    if(y!==undefined){
      // The line that was clicked stays under the pointer.
      fitEditor();
      const caret=ed.caretRect(line);
      scrollBy(0,(caret.top+caret.bottom)/2-y);
    }else if(near){
      fitEditor();
      const caret=ed.caretRect(), bar=document.querySelector('.project-top')?.getBoundingClientRect().bottom??0;
      scrollBy(0,Math.min(0,caret.top-bar-16)+Math.max(0,caret.bottom-innerHeight+dock.offsetHeight+30));
    }else if(scene){
      fitEditor();
      // A reader starts at the top of a chapter, not at a caret that isn't shown.
      outline?.land(reading && asked===undefined?0:undefined);
    }
    requestAnimationFrame(()=>{
      if(!ed.isConnected || writer!==source)return;
      fitEditor();
      if(y===undefined && !near && !scene){
        if(!reading || asked!==undefined || active && mode!=='read')centerCursor(true);
        outline?.hold();
        showHeader();
      }
      if(end!==undefined){
        ed.highlight(pos,end);
        flash(()=>ed.highlight());
      }
    });
  }else{
    showPast(e,cursor,end,{y,link});
  }
  $('#tools').hidden=!writing();
  document.querySelector('#writer-more')?.remove();
  $('.dock-inner').insertAdjacentHTML('beforeend',ib('more','ellipsis','Writing options','id="writer-more"'));
  drawMode();
  updateCount();
}

function showBook(ed: Editor,extras: Element[]=[]){
  if(active)book?.show(active.project,active.chapter,ed,extras);
  drawMode();
}
const modeTitle=()=>reading?'Switch to editing':'Switch to reading';
const modeButton=()=>ib('reading',reading?'book-open':'pencil',modeTitle()+(ios?'':' ('+(appleKeyboard()?'⌘':'Ctrl')+' Shift E)'));
// What the page offers besides the text. style.css takes away the rest.
function drawMode(){
  document.body.classList.toggle('reading',reading && writing());
  const ed=editor();
  if(ed)ed.placeholder=reading?'Nothing written yet.':'Write something here…';
  // A disabled button can't be reached with Tab or by a screen reader's press.
  for(const el of main.querySelectorAll<HTMLButtonElement>('.heading-wrap button,.day-top h1 button,.book h2 button'))el.disabled=reading;
  const button=main.querySelector('[data-action=reading]');
  if(button)button.outerHTML=modeButton();
}
function switchMode(on: boolean){
  if(on===reading)return;
  reading=on;
  // A sprint counts the minutes of writing.
  if(restSprint(on) && on)tell('Sprint paused while you read.');
  spelling?.show(prefs.spell && !on);
}
// The words at the top of the window, to keep them there while marks come and
// go around them.
function topWords(){
  const ed=editor();
  if(!ed)return;
  const box=ed.getBoundingClientRect(), x=box.left+Math.min(box.width/3,200), bar=document.querySelector('.project-top')?.getBoundingClientRect().bottom??0;
  for(let y=Math.max(0,bar)+12;y<innerHeight-dock.offsetHeight;y+=12){
    const spot=document.caretPositionFromPoint?.(x,y), found=spot?undefined:document.caretRangeFromPoint?.(x,y);
    const node=spot?.offsetNode??found?.startContainer, at=spot?.offset??found?.startOffset??0;
    if(!(node instanceof Text) || !node.parentElement?.closest('.ln') || node.parentElement.closest('.mk'))continue;
    const range=document.createRange();
    range.setStart(node,at);
    const top=()=>range.getClientRects()[0]?.top, before=top();
    if(before!==undefined)return ()=>scrollBy(0,(top()??before)-before);
  }
}
let switching=false;
// Words can change lines when the marks go, so holding one of them may still
// move the page by a line. Someone who only had a look gets the same page back.
let glance: {ed: Editor,at: number,width: number,from: number,to: number} | undefined;
// Finish what is being typed, dictated or saved first. The editor stays the
// same one, so its undo history and its caret are there again afterwards.
async function setReading(on: boolean){
  const source=writer, owner=dialogId, start=navigation;
  if(on===reading || switching || !source || !currentWriter(source))return;
  if(on){
    if(modal.open || locked() || moving || changingChapter())return;
    const ed=source.editor;
    switching=true;
    try{
      let ready;
      do{ready=await finishWriting();}while(ready && (ed.composition || dirty() && !problem()));
      if(owner!==dialogId || start!==navigation || locked() || moving || changingChapter() || !currentWriter(source))return;
      if(unplaced)return speechIssue();
      if(!ready || dirty())return saveIssue();
    }finally{switching=false;}
    rememberPlace();
  }
  const ed=source.editor, hold=topWords(), from=scrollY;
  // This also closes the list after an @, and puts the keyboard away. A tap on
  // the words being read focuses them as well, and iOS only brings the keyboard
  // up for a tap that does.
  if(on || ios)ed.blur();
  switchMode(on);
  ed.reading=on;
  drawMode();
  if(!ios)ed.focus({preventScroll:true});
  fitEditor();
  if(!on && glance?.ed===ed && glance.at===ed.selectionStart && glance.width===window.innerWidth && glance.to===from)scrollTo(0,glance.from);
  else hold?.();
  glance=on?{ed,at:ed.selectionStart,width:window.innerWidth,from,to:scrollY}:undefined;
  if(!on){
    rememberPlace();
    // The day may have ended meanwhile.
    await midnight();
  }
}
function chapterLinks(){
  if(!active)return;
  const name=chapterName(active.project,active.chapter);
  const list=$('.project-top [data-action=chapters]');
  list.innerHTML=icon('list')+'<span>'+esc(name)+'</span>'+icon('chevron-down');
  list.hidden=isWhole(active.project);
  editor()?.setAttribute('aria-label',name+' '+workOf(active.project));
}
function flash(clear: ()=>void){
  const timer=setTimeout(()=>clearFlash?.(),2000);
  clearFlash=()=>{clearTimeout(timer);clear();clearFlash=undefined;};
}
const draftViews=new WeakMap<HTMLElement,{text:string,view?:ReturnType<typeof searchText>}>();
function visibleDrafts(){
  return [...main.querySelectorAll<HTMLElement>('#past-drafts details[open] article')].flatMap(article=>{
    const draft=draftViews.get(article);
    if(!draft)return [];
    draft.view??=searchText(draft.text);
    return {article,view:draft.view};
  });
}
function revealPast(start?:number,end?:number,draft?:ReaderDraft){
  clearReader?.();clearReader=undefined;
  if(start===undefined || end===undefined)return;
  const visible=draft?.view??searchText(entryFor(date).text);
  const range=readerRange(draft?.article??$('.write>article'),visible.text,visible.visibleOffset(start),visible.visibleOffset(end));
  if(!range)return;
  // WebKit adds parts of a pixel to the picture on the screen but not to the
  // page, and steps past the end of the page too. So ask for a whole place.
  window.scrollTo(0,Math.round(scrollY+range.getBoundingClientRect().top-innerHeight*.4));
  clearReader=paintMatch(range);
}
function showPast(e: Entry,pos?:number,end?:number,{y,link}: Pick<Options,'y'|'link'>={}){
  const days=sortedDays().map(en=>en.date);
  const older=days.find(d=>d<date), newer=days.filter(d=>d>date).at(-1);
  const move=(d: string | undefined,label: string,arrow: string)=>ib('date','chevron-'+arrow,label,d?`data-day="${d}"`:'disabled');
  main.insertAdjacentHTML('beforeend',`<div class="past-info"><div class="trail">
    ${move(older,'Previous entry','left')}${btn('journal','All entries','','text-btn')}${move(newer,'Next entry','right')}</div>
    <button class="text-btn" data-go="today">Write today ${icon('arrow-right')}</button></div>
    <div id="past-drafts"></div><article class="prose"></article>`);
  const article=$('.prose');
  article.innerHTML=e.text?markdown(e.text,{places:true}):'<p class="muted">No journal entry for this day.</p>';
  linkDates(article);
  splitRows(article);
  if(e.title)article.insertAdjacentHTML('afterbegin',`<p class="hint">${esc(fullDate(date))}</p>`);
  const drafts=hasEntry(e)?loadPastChapters(e,$('#past-drafts'),article).catch(report):undefined;
  const followed=y!==undefined && link!==undefined?article.querySelectorAll<HTMLElement>('.link')[link]:undefined;
  if(followed && y!==undefined){
    const hold=()=>scrollBy(0,followed.getBoundingClientRect().top-y);
    hold();
    followed.focus({preventScroll:true});
    // The drafts above it arrive a moment later.
    const top=scrollY;
    drafts?.then(()=>{if(followed.isConnected && scrollY===top)hold();});
  }
  if(pos!==undefined && end!==undefined)requestAnimationFrame(()=>{
    if(!article.isConnected)return;
    revealPast(pos,end);
    flash(()=>revealPast());
  });
}
async function loadPastChapters(e: Entry,box: HTMLElement,article: HTMLElement){
  if(e.projectWords)box.innerHTML=loadingScreen('Opening dated drafts…',true);
  let chapters: DatedChapter[];
  try {({chapters}=await api(`entries/${e.date}/chapters`));}
  catch{
    if(box.isConnected)box.innerHTML=recovery('Couldn’t open your drafts',
      'Wordhoard couldn’t read the manuscripts saved on '+fullDate(e.date)+'.','retry-drafts',
      'Your current manuscripts are still in the Library.');
    return;
  }
  if(!box.isConnected)return;
  // The page links to the manuscript it was moved to. What was saved there on
  // a later day is no draft of this one.
  const left=movedTo(e.text), others=otherWords(e);
  chapters=chapters.filter(c=>c.projectId!==left || iso(new Date(c.updatedAt))<=e.date);
  if(!chapters.length){
    box.textContent=others?plural(others,'word')+' from manuscripts. No draft saved for this day.':'';
    return;
  }
  const history=chapters.some(c=>c.text.includes('['))?await badgeDrafts(today).catch(()=>undefined):[];
  if(!box.isConnected)return;
  const texts=datedTexts(chapters,e.date,history??[]);
  if(!e.text.trim()&&!e.title)article.hidden=true;
  box.innerHTML=`<h2>Manuscripts</h2><p class="hint">Read the last version saved on ${esc(fullDate(e.date))}.</p>`;
  if(!history)box.insertAdjacentHTML('beforeend',`<p class="hint">Links and notes from earlier drafts may be missing.
    ${btn('retry-drafts','Try again','','text-btn')}</p>`);
  chapters.forEach((c,i)=>{
    const p=projects.get(c.projectId),live=p?.chapters.find(item=>item.id===c.chapterId);
    const text=texts.get(c)??c.text;
    const label=p && isWhole(p)?'':c.title||firstHeading(text)||'Draft '+(i+1);
    const details=document.createElement('details');
    details.innerHTML=`<summary>${esc(c.projectTitle)}${label && ` <span>· ${esc(label)}</span>`}</summary>
    <div class="actions">${live?btn('open','Open current version','pen-line','text-btn',`data-id="${c.projectId}" data-chapter="${c.chapterId}"`):''}
    ${btn('copy-day',saves('Download dated copy'),'download','text-btn')}</div><article class="prose"></article>`;
    $('[data-action="copy-day"]',details).onclick=()=>downloadMarkdown([e.date,c.projectTitle,label].filter(Boolean).join(' - '),text);
    details.addEventListener('toggle',()=>{
      if(!details.isConnected)return;
      const article=$('.prose',details);
      if(details.open&&!draftViews.has(article)){
        article.innerHTML=markdown(text,p??{})||'<p class="muted">Empty draft</p>';
        splitRows(article);
        draftViews.set(article,{text});
      }
      refreshPastFind();
    });
    box.append(details);
    if(chapters.length===1&&!e.text.trim())details.open=true;
  });
}
function askLink(accept: (url: string)=>void,linked: boolean){
  popup('Add link',`<form id="link-form"><label>Address<input id="address" inputmode="url" autocomplete="off" required autofocus placeholder="https://"${asTyped}></label>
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
// A web page and paper, for one document or a part of it. Both show what
// reading shows, so they aren't among the files a writer fills in first.
function readingFiles(title: string,source: Project|Entry,only?: number){
  const list=modal.querySelector('.menu-list');
  if(!list)return;
  const script='kind' in source && source.kind==='script';
  const page=()=>readingPage(title,'chapters' in source?chapterTexts(source):source.text,only,script?scriptPage(source,only):undefined,'chapters' in source?source:{});
  list.insertAdjacentHTML('beforeend',btn('html','Web page (.html)','file-down','menu-btn')+(host.can.print?btn('print','Print…','printer','menu-btn'):''));
  const choose=(action: string,run: ()=>void)=>{
    const button=list.querySelector<HTMLElement>(`[data-action="${action}"]`);
    if(button)button.onclick=()=>{
      try{run();}
      catch(error){$('.export-error',modal).textContent=message(error);}
    };
  };
  choose('html',()=>{const {name,html}=page();download(name+'.html',html());modal.close();});
  choose('print',()=>{
    const {heading,body}=page();
    modal.close();
    chosenPrint=()=>printCopy(`<h1 dir="auto">${heading}</h1>${body}`,script);
    chosenPrint();
    printPage();
  });
}
// The print window can ask for the pages again, with another paper size for
// example. While it is open nothing reaches the page below.
let chosenPrint: (()=>void) | undefined;
for(const type of ['pointerdown','keydown'])window.addEventListener(type,()=>{chosenPrint=undefined;},true);
function printCopy(html: string,script=false){
  document.querySelector('#print-copy')?.remove();
  main.insertAdjacentHTML('beforeend',`<article id="print-copy" class="prose ${script?'script':''}">${html}</article>`);
}
const scriptPage=(project: Project,only?: number)=>(only===undefined?project.chapters:project.chapters.slice(only,only+1)).map((c,i)=>
  (only===undefined && project.chapters.length>1?`<h2>${esc(chapterName(project,c))}</h2>`:i?'<hr>':'')+scriptHtml(c.text)).join('\n');
// Printing directly from the writer uses the same layout.
window.addEventListener('beforeprint',()=>{
  const ed=editor();
  if(modal.open || document.querySelector('#print-copy'))return;
  if(chosenPrint)chosenPrint();
  else if(!ed)return;
  else if(active?.project.kind==='script')printCopy(`<h1>${esc(active.project.title)}</h1>${scriptPage(active.project)}`,true);
  else printCopy(markdown(active && (active.project.chapters.length>1 || isArticle(active.project))?['# '+headingTitle(active.project.title),...chapterTexts(active.project)]:readingText(ed.value),active?.project??{}));
});
window.addEventListener('afterprint',()=>document.querySelector('#print-copy')?.remove());
function dayTitle(day:string,words:number,complete:boolean){
  return fullDate(day)+(words?' · '+plural(words,'word'):'')+(complete?' · Goal reached':'');
}
function calendar(){
  const nav=document.querySelector('.month-nav');
  if(!nav)return;
  if(phone)return monthLine(nav);
  let top=`${ib('prev','chevron-left','Previous month')}<button data-action="month" class="month-title" title="View month and export">${monthTitle(month)}</button>${ib('next','chevron-right','Next month',month>=today.slice(0,7)?'disabled':'')}${date!==today||month!==today.slice(0,7)?btn('today','Today','','text-btn today-link'):''}${ib('daily','chart-no-axes-column','Stats for this day')}${writing()?modeButton():''}`;

  const resume=projects.get(read('last-book',''));
  if(resume && !resume.archived && date===today && month===today.slice(0,7)) {
    top+=`<button class="resume" data-action="open" data-id="${resume.id}" title="${esc(resume.title)}">${icon(projectIcon(resume))}<span>Continue ${esc(resume.title)}</span></button>`;
  }
  draw(nav,top);
  const strip=$('.days');

  strip.style.setProperty('--days',String(daysInMonth(month)));
  const days=monthKeys().map(key=>{
    const d=entries.get(key),words=dailyCount(d);
    return {title:dayTitle(key,words,done(d)),
      state:`class="day ${key===date?'selected':''} ${done(d)?'done':words?'partial':''}" data-action="date" data-day="${key}" ${key===today?'aria-current="date"':''} ${key>today?'disabled':''}`,
      label:done(d)?icon('check'):key.slice(-2).replace(/^0/,'')};
  });
  // The titles hold the word counts, which change with every save.
  const look=days.map(d=>d.state+d.label).join();
  if(drawn.get(strip)===look)for(const [i,{title}] of days.entries()){
    const day=strip.children[i];
    if(day instanceof HTMLElement && day.title!==title){day.title=title;day.setAttribute('aria-label',title);}
  }else{
    drawn.set(strip,look);
    strip.innerHTML=days.map(d=>`<button ${d.state} aria-label="${d.title}" title="${d.title}">${d.label}</button>`).join('');
  }
}
// A phone has no room for a row of days. One line opens the month instead.
function monthLine(nav: Element){
  const days=monthKeys().filter(key=>key<=today), written=days.filter(key=>hasEntry(entries.get(key))).length;
  const name=month.slice(0,4)===today.slice(0,4)?monthName(month+'-01'):monthTitle(month);
  // The line below counts the days of this month.
  const label=month!==today.slice(0,7) && (written || [...entries.values()].some(hasEntry))?`${name}, ${written} of ${plural(days.length,'day')}`:name;
  let top=`<button data-action="month" class="month-title" title="Open the month" aria-label="${label===name?name:label+' written'}. Open the month">${label}</button>`+
    (date!==today||month!==today.slice(0,7)?btn('today','Today','','text-btn today-link'):'');
  const resume=projects.get(read('last-book',''));
  if(resume && !resume.archived && date===today && month===today.slice(0,7))
    top+=`<button class="resume" data-action="open" data-id="${resume.id}" title="${esc(resume.title)}">${icon('bookmark')}<span>Continue ${esc(resume.title)}</span></button>`;
  draw(nav,top);
}
function drawPrompt(){
  const box=document.querySelector('#pinned');
  if(box)box.innerHTML=pinned&&writing()?`<aside class="pin">${icon('lightbulb')}<span>${esc(pinned)}</span>${ib('unpin','x','Dismiss prompt')}</aside>`:'';
  fitEditor();
}
function fitEditor(){
  const ed=editor();if(!ed)return;
  // Only the end of a manuscript has room to spare below it.
  if(active && active.chapter!==active.project.chapters.at(-1)){ed.style.minHeight='';return;}
  const top=ed.getBoundingClientRect().top+scrollY;
  ed.style.minHeight=Math.max(170,window.innerHeight-top-parseFloat(getComputedStyle(main).paddingBottom))+'px';
}
function centerCursor(force=false){
  const ed=editor(), among=!!active && active.project.chapters.length>1;
  if(!ed || !ed.value && !among)return;
  if(!force && (!prefs.typewriter || ed.selectionEnd<ed.value.length-20))return;
  const mid=innerHeight*(ios && focusMode?glass.focusLine:.49);
  const caret=ed.caretRect(),y=(caret.top+caret.bottom)/2;
  if(y>innerHeight-dock.offsetHeight-30 || (prefs.typewriter&&y>mid+30)|| (force && y<(active?80:20))){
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
  if(finishing || locked() || unplaced || !source || source.editor.composition || source.editor.readOnly || !currentWriter(source))return;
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
    onInput(source,expected,'insertFromDictation',edit.insert,{start,end});
    return edit.caret;
  }};
}
// Someone writing through midnight finishes the sentence on the page it began
// on. The new page waits for a short rest or the next paragraph, but only for
// the first minutes of the day.
const sentenceRest=10000, sentenceLimit=300000;
function midSentence(day: string){
  const now=Date.now(), ed=writer?.editor;
  if(!ed || active || page!=='write' || date!==today || day!==shift(today,1) || entries.get(today)?.survivors ||
    now-previousInput>=sentenceRest || now-Date.parse(day+'T00:00')>=sentenceLimit)return false;
  const at=ed.selectionStart;
  return at>0 && ed.value[at-1]!=='\n';
}
// The clock check may be waiting for yesterday's save. Switch before the
// editor takes its selection and undo snapshot, keeping the first keystroke.
function startWriting(ed: Editor){
  const day=currentDay();
  // A merge still belongs to the day it started on. The next key turns the page.
  if(day===today || midSentence(day) || ed.composition || !writer || writer.editor!==ed || !currentWriter(writer) || locked() || mergeUnderWay())return;
  finishBlock();
  updateDay(day);
  endWritingDay();
  date=day;
  month=date.slice(0,7);
  previousInput=0;
  const entry=writer.entry=entryFor(day);
  beginEdit(entry,entries);
  if(!active){
    ed.dataset.date=day;
    ed.value=entry.text;
    ed.setSelectionRange(ed.value.length);
    $('.day-top h1 button').textContent=entry.title||fullDate(day);
    document.title=fullDate(day)+' · Wordhoard';
    calendar();showHeldDay();
  }
  updateDays();updateCount();
  tell('It’s a new day.');
}
function finishBlock(caret?:number){
  if(!writer || !holdingProgress(writer.entry) || !currentWriter(writer) || !canEdit(writer))return;
  const {entry,manuscript}=writer,complete=done(entry);
  if(!settleProgress(entry,caret))return;
  mark(manuscript?.project??null,entry,manuscript?.chapter.id);
  if(!complete && done(entry)){
    if(ios)goalReached(entry.goal);
    calendar();updateDays();updateCount();
  }
}
document.addEventListener('selectionchange',()=>{
  if(writer && holdingProgress(writer.entry) && !writer.editor.composition && document.activeElement===writer.editor)
    finishBlock(writer.editor.selectionEnd);
});
window.addEventListener('pagehide',()=>{
  // The chapter these words wait for may not open any more.
  const text=heldWords();
  if(text.trim() && keepDictation({...blankEntry(today),title:'Typed last',text})){typed='';pastes=[];}
  finishBlock();
},true);
function onInput(source: Writer,text: string,inputType: string,data: string | null,selection?: EditSelection){
  const {entry:e,manuscript}=source,now=Date.now();
  const complete=done(e),before=dailyCount(e),previous=source===writer?previousInput:0;
  if(manuscript)recordManuscriptEdit(e,manuscript.project,manuscript.chapter,text,now,inputType,data,previous,selection);
  else recordEdit(e,text,now,previous,inputType,data,selection);
  mark(manuscript?.project??null,e,manuscript?.chapter.id);
  const reachedGoal=!complete&&done(e);
  if(source!==writer)return;
  previousInput=now;
  // Dictation inserts text while the keyboard is locked.
  if(reachedGoal)goalReached(e.goal);
  const count=dailyCount(e);
  if(complete!==done(e)||!!before!==!!count){calendar();updateDays();}
  else if(!manuscript && before!==count){
    const day=document.querySelector<HTMLElement>('.days [aria-current="date"]');
    if(day){
      day.title=dayTitle(e.date,count,complete);
      day.setAttribute('aria-label',day.title);
    }
  }
  updateCount(); fitEditor(); centerCursor(); clearCaret();
}
// The keyboard bar turns green. Save anything louder for when it closes.
function goalReached(words: number){
  tellHost({action:'haptic',kind:'goal'})?.catch(()=>{});
  if(!root.dataset.keyboard)tell('Daily goal reached. '+plural(words,'word')+'.',4000);
}
// Keep the line being written clear of the keyboard, which can open or
// grow under it, and of the find bar above that. `turned` also brings it back
// from above the page.
let showingIdea: AbortController | undefined;
function showIdea(){
  if(showingIdea)document.querySelector('#pinned')?.scrollIntoView({block:'center'});
}
function clearCaret(turned=false){
  const ed=editor();
  if(showingIdea && page==='write' && pinned)return showIdea();
  if(!ios || !ed || document.activeElement!==ed)return;
  const caret=ed.caretRect(), line=parseFloat(getComputedStyle(ed).lineHeight) || 30;
  const over=caret.bottom+glass.caretLines*line-Math.min(innerHeight-dock.offsetHeight,findEdge());
  // On a phone's side there may not be room for the lines below as well.
  const room=caret.top-(document.querySelector('.project-top')?.getBoundingClientRect().bottom??0);
  if(over>0 && room>0)scrollBy(0,Math.min(over,room));
  else if(turned && room<0)scrollBy(0,room-line);
}
function setFocus(value: boolean,refocus=true){
  if(value)outline?.close();
  focusMode=!!value;
  const hold=reading && refocus?topWords():undefined;
  const change=()=>document.body.classList.toggle('focusing',focusMode);
  if(book)book.steady(change);else change();
  const control=document.querySelector<HTMLElement>('[data-action="focus"]');
  if(control){
    control.title=focusMode?'Exit focus mode (Esc)':wording.focus;
    control.setAttribute('aria-label',control.title);
    control.innerHTML=icon(focusMode?'minimize':'maximize');
  }
  if(refocus){if(typing())editor()?.focus({preventScroll:true});fitEditor();if(reading)hold?.();else centerCursor(true);}
}

// The icon window has a file of drawings and a long list of words. Fetch them
// while the writer looks at the Library, so that a click shows the window.
let iconWindow: Promise<typeof import('./icon-picker.ts')> | undefined, iconsAsked=false;
function loadIconWindow(){
  // After a failure the next click tries again and says what went wrong.
  return iconWindow??=import('./icon-picker.ts').catch((error: unknown)=>{iconWindow=undefined;throw error;});
}
function readyIcons(){
  if(iconsAsked)return;
  iconsAsked=true;
  setTimeout(()=>{
    loadIconWindow().catch(()=>{});
    // While one drawing stays in the page, WebKit keeps the file they share.
    document.body.insertAdjacentHTML('beforeend','<div hidden>'+icon('anchor')+'</div>');
  },300);
}
function showLibrary(scroll?: number){
  disposeSearch?.();
  // If the Library is already open, only its lists change. An open menu stays open.
  if(!main.querySelector('#browse')){
    main.innerHTML=`<div class="page-top"><h1>Library</h1><div class="actions">${btn('import','Import','upload')}${btn('new','New project','plus','btn primary')}</div></div>
      <div id="library-search"></div><div id="browse">
      <div class="shelves"><div class="tabs">${([['projects','Manuscripts'],['journal','Journal'],['archived','Archived']] as const).map(([key,title])=>btn('shelf',title,'','tab',`data-shelf="${key}" aria-pressed="${shelf===key}"`)).join('')}</div>
      <div class="shelf-order">${ios?`<div aria-hidden="true"><span></span>${icon('chevron-down')}</div>`:''}<select id="library-order" aria-label="Sort by">${bookOrders.map(([key,title])=>`<option value="${key}">${title}</option>`).join('')}</select></div></div>
      <div id="results"></div></div>`;
    const choice=$<HTMLSelectElement>('#library-order');
    // An iPhone would zoom into a menu with text as small as the tabs beside it.
    // So the words are drawn apart from it, and the menu lies over them unseen.
    const words=main.querySelector('.shelf-order span'), name=()=>{if(words)words.textContent=choice.selectedOptions[0]?.label??'';};
    choice.value=order;
    name();
    choice.onchange=()=>{
      order=bookOrder(choice.value);
      name();
      remember('library-order',order);
      listed=[];
      showResults();
    };
  }
  disposeSearch=mountSearch($('#library-search'),$('#browse'),{entries,projects,chapterName,search,scroll,onSearch:value=>{search=value;}});
  showResults();
}
function showResults(){
  const results=$('#results'), focused=document.activeElement?.closest<HTMLElement>('#results [data-action]')?.dataset;
  drawResults(results);
  if(!focused)return;
  const same=[...results.querySelectorAll<HTMLElement>('[data-action]')].find(({dataset:{action,id,day}})=>
    action===focused.action && id===focused.id && day===focused.day);
  (same??main).focus({preventScroll:true});
}
function drawResults(results: HTMLElement){
  let rows='',total=0;
  const books=shelf==='journal'?[]:sortBooks([...projects.values()].filter(p=>p.archived===(shelf==='archived')),order,listed,navigator.languages);
  $('.shelf-order',main).hidden=$('#library-order').hidden=books.length<2;
  if(shelf==='journal'){
    if(browseJournal(results,entries,today,journalMonth,m=>{journalMonth=m;}))return;
  }else{
    listed=books.map(p=>p.id);
    if(books.length)readyIcons();
    for(const p of books){
      if(++total<=rowLimit)rows+=`<div class="book-row"><button type="button" class="book-icon" data-action="change-icon" data-id="${p.id}" aria-label="${esc('Change icon of '+p.title)}" title="Change icon">${icon(projectIcon(p))}</button><button class="row" data-action="open" data-id="${p.id}">
        <span><strong>${esc(p.title)}</strong><small>${[formatName(p),ios?sizeOf(p).replaceAll(' ','\u00a0'):sizeOf(p),new Date(p.updatedAt).toLocaleDateString('en-GB',{month:'short',day:'numeric',year:'numeric'})].filter(Boolean).join(ios?'\u00a0· ':' · ')}</small></span>
        <span class="meta">${plural(projectSize(p),'word')}</span></button>${ib('manage','ellipsis','Options for '+p.title,`data-id="${p.id}"`)}</div>`;
    }
  }
  if(total>rowLimit)rows+=btn('more-results','Show more ('+number(total-rowLimit)+' left)','chevron-down','btn more-results');
  const next=document.createElement('template');
  next.innerHTML=rows||`<div class="empty">${art(shelf==='journal'?13:14)}<h2>${shelf==='journal'?'No journal entries yet':shelf==='archived'?'Nothing archived':'Start a story, article, book or script'}</h2><p>${shelf==='projects'?'New words in your manuscripts count toward your daily goal.':shelf==='journal'?'You’ll find your daily entries here.':'You can archive a manuscript from its options.'}</p>${shelf==='archived'?'':shelf==='journal'?btn('today','Write today','pen-line','btn primary'):btn('new','New project','plus','btn primary')}</div>`;
  // Replace only the rows that changed. An empty list, even for a moment,
  // would send the page back to the top.
  const before=[...results.children], after=[...next.content.children];
  for(const [i,row] of after.entries()){
    const old=before[i];
    if(!old)results.append(row);
    else if(!old.isEqualNode(row))old.replaceWith(row);
  }
  for(const old of before.slice(after.length))old.remove();
}
// How many chapters there are, or how long it takes to read an article.
function sizeOf(p: Project){
  if(!isArticle(p) || p.chapters.length>1)return plural(p.chapters.length,unitOf(p));
  const minutes=readingMinutes(projectSize(p));
  return minutes?minutes+' min read':'';
}
const formatChoice=(format: Format,checked=false)=>{
  const look=lookOf(format);
  return `<label><input type="radio" name="kind" value="${format}" ${checked?'checked':''}>${icon(projectIcon(look))}${formatName(look)}</label>`;
};
function newProject(){
  popup('New project',`<form id="create">
    <label>Title<input id="title" required maxlength="250" placeholder="Untitled" ${ios?'':'autofocus'}></label>
    <fieldset class="choose four"><legend>Format</legend>${formatChoice('story',true)}${formatChoice('book')}${formatChoice('script')}${formatChoice('article')}</fieldset>
    <label class="load-draft">Start with a draft (optional)<input type="file" id="source" accept="${draftFiles}"></label>
    <p class="hint" id="draft-status" role="status">Choose a Word, Markdown, Fountain or text file. ${esc(wording.googleDocs)} first. Imported words don’t count toward your daily goal.</p>
    <button class="btn primary" type="submit">Create project</button></form>`);
  const source=input('#source'), title=input('#title'), status=$('#draft-status'), kinds=[...modal.querySelectorAll<HTMLInputElement>('[name=kind]')];
  const kind=()=>kinds.find(k=>k.checked)?.value;
  let named='', chosen=false, draft: Draft | undefined;
  const suggest=(value: string)=>{if(!title.value || title.value===named)title.value=named=value.slice(0,250);};
  // The name of the file, unless the text has a title. Which one it is depends on the format.
  function suggestTitle(){
    const read=draft?.read(false), text=read?.text??'';
    suggest(read?.title || kind()==='script' && readFountain(text).title || kind()==='article' && readDay(text).title ||
      (source.files?.[0]?.name??'').replace(/\.[^.]+$/,''));
  }
  function describe(){
    if(!draft)return;
    const script=kind()==='script', read=draft.read(script), text=draftText(read,title.value.trim()), chapters=importChapters(kind(),text,title.value);
    const words=chapters.reduce((sum,c)=>sum+countWords(c.text),0);
    const page=script?readFountain(text):undefined, name=page?.title && page.title.slice(0,250)!==title.value.trim()?page.title:'';
    const front=page?[name,page.front].filter(Boolean).join('\n'):read.front && read.title===title.value.trim()?plainText(read.front):'';
    status.textContent=[plural(words,'word')+(chapters.length>1?' in '+plural(chapters.length,unitOf({kind:kind()==='script'?'script':kind()==='book'?'book':'story'})):'')+'.',
      front?'The title page (“'+front.replace(/\n+/g,', ')+'”) won’t be imported.':'',leftOut(draft.left),
      'Imported words don’t count toward your daily goal.'].filter(Boolean).join(' ');
  }
  for(const k of kinds)k.onchange=()=>{chosen=true;if(draft)suggestTitle();describe();};
  title.onchange=describe;
  source.onchange=async ()=>{
    const file=source.files?.[0], name=file?.name??'';
    draft=undefined;
    changeStatus().textContent='';
    if(!file)return;
    suggestTitle();
    const pick=(value: string)=>{for(const k of kinds)k.checked=k.value===value;};
    if(/\.fountain$/i.test(name))pick('script');
    status.textContent='Reading file…';
    try{
      const read=await readDraft(file);
      if(!status.isConnected || source.files?.[0]!==file)return;
      draft=read;
      suggestTitle();
      const {text}=read.read(false);
      // A document with several chapter headings is most likely a book.
      if(!chosen && isDocument(name) && kind()==='story' && (text.match(/^## (?:chapter|part) /gim)??[]).length>1)pick('book');
      describe();
    }catch(error){if(status.isConnected && source.files?.[0]===file)status.textContent=message(error);}
  };
}
// The title page became the project's name. Keep it if the writer chose another.
const withTitle=({title,front,text}: ImportedText)=>(title?'# '+title+'\n\n':'')+(front?front+'\n\n':'')+text;
const draftText=(draft: ImportedText,title: string)=>draft.title===title?draft.text:withTitle(draft);
const newChapter=(title='',text=''): Chapter=>({title,text,id:crypto.randomUUID()});
// An exported manuscript gets its chapters or scenes back as they were.
function importChapters(kind: string | undefined,text: string,title: string){
  if(kind==='book')return importBook(text,title);
  if(kind==='script')return fountainActs(readFountain(text).text).map(act=>newChapter(act.title,chapterText(act.text)));
  // An article stays in one piece. Its own file is the title, then the text
  // exactly as it was typed.
  if(kind==='article'){
    const own=readDay(text);
    return [newChapter('',withoutMarkers(own.title===title?own.text:chapterText(importPassage(text))))];
  }
  text=importPassage(text);
  const scenes=markedChapters(text,'story')??editedChapters(text,'story');
  return scenes?.map(({title,text})=>newChapter(title,text))??[newChapter('',chapterText(withoutMarkers(text)))];
}
// The empty lines around a heading belong to the file, not to the chapter.
const chapterText=(text: string)=>text.replace(/^(?:[^\S\n]*\n)+/,'').trimEnd();
// For ordinary Markdown, split on level-two headings outside code blocks. A
// file from another app may only have headings of level one. In Wordhoard's
// own files those are scenes.
function importBook(source: string,title: string){
  source=bookSource(source,title);
  const marked=markedChapters(source)??editedChapters(source);
  if(marked)return marked.map(({title,text})=>newChapter(title,text));
  const ours=source;
  source=withoutMarkers(source);
  if(!/^##? [^\n]+$/m.test(source))return [newChapter('',chapterText(source))];
  const lines=source.split('\n'), context=blocks(lines);
  const headings=(level: number)=>new Set(lines.flatMap((line,i)=>context[i]?.heading===level && line.startsWith('#'.repeat(level)+' ') && line.slice(level+1).trim()?[i]:[]));
  let starts=headings(2);
  const tops=headings(1), top=!starts.size && tops.size>1 && source===ours;
  if(top)starts=tops;
  const chapters: Chapter[]=[];
  let at=0, body=0, chapter: Chapter | undefined;
  for(const [i,line] of lines.entries()){
    const start=at;
    at+=line.length+1;
    if(!starts.has(i))continue;
    const previous=chapterText(source.slice(body,start));
    if(chapter)chapter.text=previous;
    else if(previous)chapters.push(newChapter('Opening',previous));
    // Google Docs prints its headings in bold.
    chapter=newChapter(top?line.slice(2).trim().replace(/^\*\*([^*]+)\*\*$/,'$1'):line.slice(3).trimEnd());
    chapters.push(chapter);
    body=at;
  }
  if(!chapter)return [newChapter('',chapterText(source))];
  chapter.text=chapterText(source.slice(body));
  return chapters;
}
async function createProject(kind: FormDataEntryValue | null){
  const title=input('#title').value.trim();
  if(kind!=='story' && kind!=='book' && kind!=='script' && kind!=='article')return;
  if(!title)throw Error('Enter a project title.');
  const f=input('#source').files?.[0];
  const text=f?draftText((await readDraft(f)).read(kind==='script'),title):'';
  const chapters=importChapters(kind,text,title);
  const bodies=chapters.map(c=>c.text), own=ownTexts(bodies,kind==='script');
  for(const [i,chapter] of chapters.entries()){
    chapter.title=ownTitle(chapter.title,bodies);
    chapter.text=own[i]??chapter.text;
  }
  const only=chapters.length===1?chapters[0]:undefined;
  const p: Project={id:crypto.randomUUID(),title,...lookOf(kind),chapters,revision:0,updatedAt:Date.now(),archived:false};
  // Each scene of an imported story gets its place in the list. Odd Markdown
  // around a break is no reason to refuse the file.
  if(kind==='story' && only)try{splitScenes(p,only,structuredClone(entryFor(currentDay())));}catch{p.chapters=[newChapter(only.title,only.text)];}
  return saveNewProject(p);
}
function saveNewProject(p: Project){
  const e=structuredClone(entryFor(currentDay()));
  const activity=importProject(e,p)?e:undefined;
  return saveChange(p,{where:'project',options:{id:p.id,pos:0,mode:'write'}},activity,activity?p.chapters.map(c=>c.id):undefined);
}
function projectOptions(p?: Project){
  if(!p)return;
  managed=p;
  readyIcons();
  const change=(html: string)=>reading && writing()?'':html;
  popup(p.title,`<div class="menu-list">
    ${btn('view-book','Read '+workOf(p),'book-open','menu-btn')}
    ${change(btn('rename','Rename project','pencil','menu-btn')+btn('project-icon','Choose icon',projectIcon(p),'menu-btn')+
      (p.kind==='script'?'':btn('scene-breaks',isArticle(p)?'Section breaks':'Scene breaks','separator-horizontal','menu-btn')))}
    ${btn('book-stats','Craft stats','chart-no-axes-column','menu-btn')}
    ${btn('book-export','Export…','download','menu-btn')}
    ${btn('archive',p.archived?'Restore to Library':'Archive project',p.archived?'archive-restore':'archive','menu-btn')}</div>`);
}
function changeLook(look: Pick<Project,'icon' | 'sceneBreak'>){
  if(managed && (Object.keys(look) as (keyof typeof look)[]).every(key=>managed?.[key]===look[key]))return dismiss();
  return saveDialogChange(async()=>{
    const next=currentRoute();
    if(!managed || !next)return;
    const book={...managed,...look};
    for(const key of ['icon','sceneBreak'] as const)if(book[key]===undefined)delete book[key];
    return saveChange(book,{...next,still:page==='library'});
  });
}
function nameForm(which: string){
  const isJournal=which==='name-day',isChapter=which==='name-chapter',isNew=which==='split';
  if(which==='rename' && page==='write')managed=active?.project;
  const project=active?.project;
  const term=project?unitOf(project):'chapter';
  const label=isJournal?'Entry title':isChapter?'Rename '+term:isNew?'Split at cursor':'Rename project';
  const placeholder=isJournal?fullDate(date):isChapter && active?chapterName(active.project,active.chapter):isNew && project?unitTitle(project)+' '+(project.chapters.length+1):'Project title';
  const value=isJournal?entryFor(date).title:isNew?'':isChapter?active?.chapter.title:managed?.title;
  const point=which==='split'&&active?splitPoint($<Editor>('#editor').value,cutAt):cutAt;
  if(which==='split'&&!point)return popup(label,`<p>To split this ${term}, move the cursor to the start of a later paragraph.</p>`);
  // With one text there is nothing to divide or join, so the format can change.
  const chosen=which==='rename' && managed?.kind!=='script' && managed?.chapters.length===1?formatOf(managed):undefined;
  const formats=chosen?`<fieldset class="choose"><legend>Format</legend>${(['story','book','article'] as const).map(f=>formatChoice(f,f===chosen)).join('')}</fieldset>`:'';
  popup(label,`<form id="naming" data-kind="${which}">${point!==cutAt?'<p class="hint">The new section will start at the last paragraph break before the cursor.</p>':''}<label>Title<input id="title" maxlength="250" autofocus ${which==='rename'?'required':''} value="${esc(value)}" placeholder="${esc(placeholder)}"></label>
    ${formats}<div class="actions">${isJournal?btn('use-date','Use date'):''}<button class="btn primary">${isNew?'Create':'Save'}</button></div></form>`);
  input('#title').select();
}
// A dialog starts a single request from a clean document. A prerequisite
// retry only saves the draft. It never schedules the form for submission.
let operation: Promise<boolean> | undefined;
let retryRoute: Route | undefined;
let refreshNeeded: {request: ImportRequest, priorBadges:Set<string>, receipt?: ImportResponse, rejection?: string} | undefined;
interface GoalChange { day:string, value:number }
let failedGoalDialog: number | undefined, checkingGoal: GoalChange | undefined;
function confirmGoal({day,value}:GoalChange){
  const entry=entryFor(day);
  if(goal!==value || !entry.survivors && entry.goal!==value)return false;
  return true;
}
async function checkGoal(change:GoalChange){
  checkingGoal=change;
  await loadAll();
  checkingGoal=undefined;
  return confirmGoal(change);
}
function retryGoalCheck(){
  const change=checkingGoal;
  if(change)return saveDialogChange(async()=>{await checkGoal(change);modal.close();},true);
}
let retryChange: (()=>Promise<void>) | undefined;
class ImportFailure extends Error {}
modal.onclose=()=>{
  if(modal.open)return;
  retryChange=undefined;
  if(failedGoalDialog===dialogId && page==='settings')input('#goal').value=String(goal);
  failedGoalDialog=undefined;
};
const locked=()=>!!operation || !!retryRoute || !!refreshNeeded || !!checkingGoal;
let dialogChanges=0;
function saveDialogChange(run: ()=>Promise<void>,retry=false){
  if(operation)return;
  navigation++;
  if(!retry && (dirty() || problem()))return saveIssue();
  if(!retry)retryChange=run;
  dialogChanges++;
  if(page==='write')rememberPlace();
  const ed=editor(), owner=dialogId;
  if(ed)ed.readOnly=true;
  modal.dataset.saving='true';
  const body=$('.modal-body',modal), close=$<HTMLButtonElement>('[data-action="close"]',modal);
  body.inert=close.disabled=true;
  const status=changeStatus(), saving='Saving…';
  const button=status.querySelector<HTMLButtonElement>('.recovery .primary');
  if(button){button.disabled=true;button.textContent='Trying again…';}
  else status.textContent=saving;
  modal.scrollTop=0;
  operation=Promise.resolve().then(()=>afterMerge(run)).then(()=>true,error=>{
    if(checkingGoal){
      showRecovery(recovery('Couldn’t check your goal','Wordhoard couldn’t read the saved goal and today’s entry.',
        'check-goal','Check the saved goal before you continue writing.'));
    }else if(refreshNeeded){
      showRecovery(recovery('Couldn’t check your import','Wordhoard couldn’t read the writing you imported.',
        'refresh','Check the import before editing or making a backup.'));
    }else if(problem())saveIssue();
    else if(error instanceof ImportFailure){
      showRecovery(recovery('Couldn’t import your writing','Nothing was added to your Library.',
        'retry-import',error.message,btn('edit-change','Return to import','','text-btn')));
    }else if(failedGoalDialog===owner){
      showRecovery(recovery('Couldn’t save your goal',error instanceof SaveError && error.conflict?otherVersion:
        'Wordhoard couldn’t confirm your new daily goal.','retry-change','Try again to check the saved goal, or close this window.'));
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
      if(status.textContent===saving)status.textContent='';
      delete modal.dataset.saving;
      body.inert=close.disabled=false;
    }
    typeHeld();
  });
  return operation;
}
function saveChange(document: Project | Entry,next: Route,activity?: Entry,editedChapters?: string[]){
  if('chapters' in document){
    const error=chapterError(document.chapters);
    if(error)throw Error(error);
  }
  stage(document,activity,editedChapters,undefined,next.replacement || next.keepPrevious);
  return finishChange(next);
}
async function finishChange(next: Route){
  const change=unsaved(), book=change?.project, replacing=next.replacement?book??change?.entry:undefined;
  // A page that became an article is no import.
  const incoming=book?.revision===0 && !next.keepPrevious?projectSize(book):0;
  const replaced=replacing && saveStamp(replacing);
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
  if(replacing && replaced)rememberReplacement(replacing,replaced);
  if(next.still && book){
    modal.close();
    if(page==='library')showLibrary(); // search needs the new title too
  }else showPage(next.where,next.options);
  if(next.where==='library' && active && projects.get(active.project.id)?.archived)active=null;
  tell(incoming?'Imported one '+(book?workOf(book):'manuscript')+' · '+plural(incoming,'word')+'.':'Saved on '+journalDevice()+'.');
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
  else{delete modal.dataset.saving;dismiss();}
}
async function openSavedVersion(discard=false){
  if(!canReopen())return;
  if(!discard)exportPending();
  if(!await reopenSaved(discard)){
    showRecovery(recovery(saves('Download your draft first'),'Wordhoard couldn’t save a full copy on this device.',
      'reload-version','Make sure you have a copy before you discard this draft.',
      draftDownloads().buttons+btn('discard-version','Discard and open saved version','','text-btn')));
    return;
  }
  retryRoute=undefined;
  if(!heldWords().trim()){typed='';pastes=[];}
  const current=currentRoute();
  if(current && (current.where!=='project' || projects.get(current.options.id??'')?.chapters.length))
    showPage(current.where,typed?{...current.options,pos:Infinity}:current.options);
  else showPage('today');
  if(typed){
    if(editor()?.value)typed='\v\v'+typed;
    tell('What you typed last was added at the end.');
  }
}
let cutAt=0;
async function saveName(kind: string,day: string){
  const name=input('#title').value.trim();
  if(kind==='rename'){
    if(!name || !managed)throw Error('Enter a project title.');
    const next=currentRoute();
    const {icon,...book}=managed, was=formatOf(managed), format=modal.querySelector<HTMLInputElement>('[name=kind]:checked')?.value as Format | undefined;
    const look=format && format!==was?lookOf(format,icon):{...(icon!==undefined && {icon})};
    if(next)return saveChange({...book,...look,title:name},{...next,still:page==='library'});
    return;
  }
  if(kind==='name-day')return saveChange({...entryFor(day),title:name},{where:'today',options:{}});
  if(!active)return;
  const project=structuredClone(active.project);
  const index=active.project.chapters.indexOf(active.chapter);
  const chapter=project.chapters[index];
  if(!chapter)return;
  if(kind==='name-chapter'){
    chapter.title=name;
    return saveChapters(project,()=>showPage('project',{id:project.id,chapter:chapter.id}));
  }
  if(kind==='split'){
    const next=newChapter(name), activity=structuredClone(entryFor(currentDay()));
    // The caret is a UTF-16 offset in the editor's LF-normalized text.
    const normalized=normalizeTyping(chapter);
    chapter.text=normalized.text;
    setOrigins(chapter,normalized);
    const parts=splitMarkdown(chapter.text,cutAt,otherChapters(active));
    splitChapter(chapter,next,splitPoint(chapter.text,cutAt),project,activity,parts);
    project.chapters.splice(index+1,0,next);
    return saveChange(project,{where:'project',options:{id:project.id,chapter:next.id}},activity,[chapter.id,next.id]);
  }
}
function renderChapterRows({project,chapter}: Manuscript){
  const definitions=bookDefinitions(project.chapters.map(c=>c.text));
  const join=modal.querySelector<HTMLButtonElement>('[data-action="join"]');
  if(join)join.disabled=chapter===project.chapters.at(-1);
  $('.chapters',modal).innerHTML=project.chapters.map((c,i)=>`<div class="chapter-row ${c===chapter?'chosen':''}">
    <button class="pick" data-action="open" data-id="${project.id}" data-chapter="${c.id}">${esc(chapterName(project,c))}<small>${plural(chapterSize(c,definitions),'word')}</small></button>
    ${reading?'':ib('move-up','arrow-up','Move up',`data-i="${i}" ${!i?'disabled':''}`)+
      ib('move-down','arrow-down','Move down',`data-i="${i}" ${i===project.chapters.length-1?'disabled':''}`)}</div>`).join('');
}
function chapters(){
  if(!active)return;
  const ed=$<Editor>('#editor');
  cutAt=ed.selectionStart;
  const {kind}=active.project, label=unitOf(active.project);
  // A short story split before Return did it can still hold older breaks.
  const splittable=kind==='book' || kind==='story' && scenes(ed.value,ed.definitions).length>1;
  popup(unitTitle(active.project)+'s',`<div class="chapters"></div>
    <div class="menu-list">${reading?btn('export-one','Export this '+label+'…','download','menu-btn'):`${btn('name-chapter','Rename this '+label,'pencil','menu-btn')}
    ${btn('export-one','Export this '+label+'…','download','menu-btn')}
    ${btn('split','Split at cursor','scissors','menu-btn',cutAt<1||cutAt>=ed.value.length?'disabled':'')}
    ${splittable?btn('split-scenes',kind==='book' && !isArticle(active.project)?'Turn scenes into chapters':`Turn breaks into ${label}s`,'split','menu-btn'):''}
    ${btn('add-chapter','New '+label,'plus','menu-btn')}
    ${btn('join','Join with next '+label,'arrow-down','menu-btn')}
    ${btn('delete','Delete this '+label,'trash-2','menu-btn',active.project.chapters.length<2?'disabled':'')}`}</div>`);
  renderChapterRows(active);
}
// A chapter change may finish in the background while the writer is using
// a tool. Leave its dialog untouched and the old chapter read-only until then.
async function saveChapters(book: Project,commit: ()=>void,activity?: Entry,editedChapters?: string[],joinedChapter?: string){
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
    if(!error){commit();return typeHeld();}
    typeHeld();
    if(!modal.open)popup('Couldn’t update the manuscript','');
    showRecovery(recovery('Couldn’t update the manuscript',error.conflict?otherVersion:error.message,
      'chapters','Your original manuscript is still open.'));
  }
  stage(book,activity,editedChapters,{finish,deleting:!!activity && !editedChapters,joinedChapter});
  if(!await flush(true) && problem())throw problem();
}
// Save the exact pre-change draft as a version. A new input while awaiting
// dictation or autosave must never be overwritten by an older replacement.
async function savedWriter(source: Writer){
  const owner=dialogId, start=navigation, dialog=modal.open, text=source.editor.value;
  if(locked() || unsaved()?.staged || !currentWriter(source))return false;
  const ready=await finishWriting();
  if(locked() || start!==navigation || dialogId!==owner || dialog!==modal.open || !currentWriter(source))return false;
  if(unplaced){speechIssue();return false;}
  if(!ready || dirty()){saveIssue();return false;}
  if(text!==source.editor.value || date!==currentDay()){
    tell('This document changed. Try again.');
    return false;
  }
  return true;
}
// Label the version before each replacement without keeping a copy of its prose.
const replacementKey=(doc: Entry|Project)=>'replacement-'+('date' in doc?doc.date:doc.id);
const saveStamp=({revision,updatedAt}: Version)=>revision+'/'+updatedAt;
const recentReplacements=new Map<string,string[]>();
function replacements(doc: Entry|Project){
  const key=replacementKey(doc), stored=recentReplacements.get(key)??read(key);
  if(Array.isArray(stored))return stored.filter((stamp): stamp is string=>typeof stamp==='string');
  return [];
}
function rememberReplacement(doc: Entry|Project,stamp: string){
  const key=replacementKey(doc), history=[stamp,...replacements(doc)].slice(0,200);
  if(remember(key,history))recentReplacements.delete(key);
  else recentReplacements.set(key,history);
}
function trackReplacement(doc: Entry|Project){
  const stamp=saveStamp(doc);
  // An autosave can finish on a retry, including after a lost acknowledgement.
  function confirmed(){
    if(stamp!==saveStamp(doc))rememberReplacement(doc,stamp);
    else if(dirty())return;
    window.removeEventListener('savestate',confirmed);
  }
  window.addEventListener('savestate',confirmed);
}
function replacing(source: Writer): Actions{
  const {editor:ed,manuscript}=source;
  return {
    chapterName,
    found:pos=>outline?.hold(pos),
    async replace(text,caret,current,plan){
      if(!await savedWriter(source) || !current() || ed.readOnly || !canEdit(source))return;
      if((manuscript?.chapter??source.entry).text.replace(/\r\n?/g,'\n')!==ed.value){
        ed.setReadOnly(true);
        return tell('This document changed. Reopen it before editing.');
      }
      ed.applyReplacement(text,caret,plan);
      if(!dirty())return;
      trackReplacement(manuscript?.project??source.entry);
      if((plan?.matches?.length??0)>1)keepPrevious();
      if(!await flush() && currentWriter(source))saveIssue();
    },
    async replaceBook(changes,current,plan){
      if(!manuscript || !changes.size || !await savedWriter(source))return;
      return saveDialogChange(async()=>{
        if(!current())return;
        const book=structuredClone(manuscript.project), activity=structuredClone(source.entry);
        const edited=replaceChapters(activity,book,changes,Date.now(),plan);
        if(!edited.length)return;
        return saveChange(book,{where:'project',options:{id:book.id,chapter:manuscript.chapter.id},replacement:true},activity,edited);
      });
    }
  };
}
function find(replace: boolean){
  clearFlash?.();
  const source=writer;
  if(!source)return openPastFind(entryFor(date).text,revealPast,visibleDrafts);
  openFind(source.editor,source.manuscript?.project,replace && !reading,replacing(source));
}
// The whole manuscript, or every journal entry from a journal day. The
// Library already searches everything from the other pages.
async function searchAll(){
  if(page!=='write'){
    if(page!=='library')await go('library');
    return document.querySelector<HTMLInputElement>('#find')?.focus();
  }
  clearFlash?.();
  const source=writer, book=active?.project.id;
  const selection=source && source.editor.selected.end>source.editor.selected.start?
    selectedProse(source.editor,searchText(source.editor.value,source.editor.definitions)):'';
  const from=findQuery()??(selection?{query:selection}:undefined);
  closeFind();
  openSearch({entries,project:book?()=>projects.get(book):undefined,find:from,
    open:(id,start,end)=>{showMatch(id,start,end).catch(report);},
    replace:source?.manuscript && !reading?(query,replacement,options)=>{
      if(!source.manuscript || locked() || source.editor.readOnly)return;
      try{previewReplacement(source.manuscript.project,replacing(source),query,replacement,options);}catch(error){report(error);}
    }:undefined});
}
async function showMatch(id: string,pos: number,end: number){
  const ed=writer?.editor;
  // Moving within the open document keeps its undo history.
  if(!ed || (ed.dataset.chapter??ed.dataset.date)!==id)
    return go(active?'project':'day',active?{id:active.project.id,chapter:id,pos,end}:{date:id,pos,end});
  dismiss();
  ed.setSelectionRange(pos);
  centerCursor(true);
  ed.highlight(pos,end);
  flash(()=>ed.highlight());
}
// From the keyboard or the Mac app's Edit menu.
function findCommand(action: 'find'|'replace'|'search-all'){
  if(!initialized || modal.open || locked())return;
  command(page==='write'?action:'search-all',$<HTMLButtonElement>('[data-action="switch"]')).catch(report);
}
// The page has no form. Lock just the editor during this save, leaving the
// chapter retry and recovery path identical to a menu edit.
function changeInPlace(source: Writer,change: ()=>Promise<void>){
  rememberPlace();
  source.editor.readOnly=true;
  navigation++;
  operation=change().then(()=>true,error=>{
    if(problem())saveIssue();
    else{
      popup('Couldn’t update the manuscript','');
      changeStatus().innerHTML='<p role="alert">'+esc(message(error))+'</p>';
    }
    return false;
  }).finally(()=>{
    operation=undefined;
    if(currentWriter(source))source.editor.readOnly=!!unsaved()?.staged;
  });
  return operation;
}
// In a short story, a break and Return start the next scene. Save the draft
// with the break first, so a failed change leaves the text as it was typed.
async function sceneChange(action: 'start'|'join'){
  const source=writer;
  if(!source?.manuscript)return;
  const {project,chapter}=source.manuscript, caret=source.editor.selectionStart;
  const at=action==='start'?breakAt(source.editor.value,caret,source.editor.definitions):undefined;
  if(action==='start' && !at || !await savedWriter(source))return;
  const book=structuredClone(project), activity=structuredClone(source.entry), index=project.chapters.indexOf(chapter);
  if(at){
    const current=book.chapters[index], next=current && startScene(book,current,activity,at);
    if(!current || !next)return;
    return changeInPlace(source,()=>saveChapters(book,()=>{showPage('project',{id:book.id,chapter:next.id,pos:0,near:true});outline?.hold();},activity,[current.id,next.id]));
  }
  const first=book.chapters[index-1], second=book.chapters[index];
  if(!first || !second)return;
  const pos=first.text.replace(/\r\n?/g,'\n').length;
  return changeInPlace(source,async()=>{
    const dated=[first,second].some(c=>c.credit?.date===activity.date);
    joinChapters(first,second,activity.date,book.chapters,book);
    if(!dated)delete first.credit;
    book.chapters.splice(index,1);
    for(const c of book.chapters)if(c.split?.from===second.id)delete c.split;
    return saveChapters(book,()=>{showPage('project',{id:book.id,chapter:first.id,pos,near:true});outline?.hold();},activity,[first.id],second.id);
  });
}
async function chapterChange(action: 'add-chapter'|'split-scenes'|'join',atEnd=false){
  const source=writer;
  if(!source?.manuscript)return;
  // The save waits for a merge under way. None can start before this is done:
  // holdKeys or the open dialog keeps the page busy.
  if(!await savedWriter(source))return;
  const {project,chapter}=source.manuscript;
  const index=project.chapters.indexOf(chapter);
  if(action==='add-chapter'){
    const next={...newChapter(),origins:[],frozen:0}, book={...project,chapters:[...project.chapters]};
    book.chapters.splice(atEnd?book.chapters.length:index+1,0,next);
    const create=()=>saveChapters(book,()=>showPage('project',{id:book.id,chapter:next.id}));
    if(modal.open)return saveDialogChange(create);
    return changeInPlace(source,create);
  }
  return saveDialogChange(async()=>{
    const book=structuredClone(project), activity=structuredClone(source.entry);
    const current=book.chapters[index], next=book.chapters[index+1];
    if(!current)return;
    const open=()=>showPage('project',{id:book.id,chapter:current.id});
    if(action==='split-scenes'){
      const edited=splitScenes(book,current,activity).map(c=>c.id);
      if(!edited.length)throw Error('Add a heading or a '+(isArticle(project)?'section':'scene')+' break between passages first.');
      return saveChapters(book,open,activity,edited);
    }
    if(!next)return;
    joinChapters(current,next,activity.date,book.chapters,book);
    if(chapter.credit?.date!==activity.date && next.credit?.date!==activity.date)delete current.credit;
    book.chapters.splice(index+1,1);
    for(const c of book.chapters)if(c.split?.from===next.id)delete c.split;
    // Only the store knows whether a title-only restore created a dated copy.
    return saveChapters(book,open,activity,[current.id],next.id);
  });
}
function deleteChapter(confirmed: boolean){
  if(!active)return;
  const {project,chapter}=active;
  const list=project.chapters.slice(),i=list.indexOf(chapter),dest=list[i+1]??list[i-1];
  if(i<0 || !dest)return;
  if(!confirmed){
    const title=esc(chapterName(project,chapter));
    const label=unitOf(project);
    return popup('Delete '+label,`<p>Remove “${title}” from this ${workOf(project)}? You can get it back from Version history.</p>
      <div class="actions">${btn('chapters','Cancel')}${btn('confirm-delete','Delete','','btn primary')}</div>`);
  }
  return saveDialogChange(async()=>{
    // Stage the deletion without changing the saved chapter history.
    const book=structuredClone(project), activity=structuredClone(entryFor(currentDay()));
    list.splice(i,1);
    restoreChapters(activity,book,list);
    return saveChapters(book,()=>showPage('project',{id:book.id,chapter:dest.id}),activity);
  });
}
function monthPanel(){
  const days=monthKeys().map(key=>entries.get(key)).filter(e=>e!==undefined).filter(hasEntry);
  popup(monthTitle(month),`<div class="month-pick">${ib('month-prev','chevron-left','Previous month')}
    <input id="jump" type="month" aria-label="Go to month" value="${month}" max="${today.slice(0,7)}">${ib('month-next','chevron-right','Next month',month>=today.slice(0,7)?'disabled':'')}</div>
    <p>${plural(days.reduce((n,e)=>n+dailyCount(e),0),'word')} over ${plural(days.length,'day')} · ${plural(days.filter(done).length,'goal')} reached</p>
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
      'Wordhoard couldn’t read the earlier drafts of this '+(active?workOf(active.project):'entry')+'.','versions',
      'Your current draft is still open.'));
  }
}
async function versions(){
  preview=undefined;
  if(dirty() || problem()){
    popup('Version history',btn('versions','Open versions','history'));
    return saveIssue();
  }
  popup('Version history',loadingScreen('Opening versions…',true));
  // Fetch only the dates first. A long writing day can hold dozens of full manuscripts.
  const result=await dialogRead(api(active?`projects/${active.project.id}/revisions/list`:`entries/${date}/revisions/list`));
  if(!result)return;
  const {versions}=result, replaced=new Set(replacements(active?.project??entryFor(date)));
  let rows='',group='';
  for(const {revision,updatedAt} of versions){
    const time=new Date(updatedAt), day=iso(time);
    if(group!==day){
      rows+=`<h3 class="group-name">${day===today?'Today':esc(time.toLocaleDateString(undefined,{dateStyle:'long'}))}</h3>`;
      group=day;
    }
    rows+=`<button class="row" data-action="version" data-i="${revision}"><strong>${esc(time.toLocaleTimeString())}</strong><span class="meta">${replaced.has(saveStamp({revision,updatedAt}))?'Before replacement · ':''}Version ${revision}</span>${icon('chevron-right')}</button>`;
  }
  popup('Version history',`<p class="hint">Wordhoard keeps the last five versions and a copy from before today’s edits. It also keeps one version every ten minutes today and one per day for the past 30 days. A version you replaced or restored over stays for 30 days.</p>${rows||'<p>No earlier versions yet.</p>'}`);
}
async function viewVersion(revision: number){
  const result=await dialogRead<ProjectsResponse | EntriesResponse>(active?api(`projects/${active.project.id}/revisions/${revision}`):
    api(`entries/${date}/revisions/${revision}`));
  if(!result)return;
  const old='projects' in result?result.projects[0]:result.entries[0];
  if(!old || old.revision!==revision)return showRecovery(recovery('Couldn’t open this version',
    'This draft is no longer in version history.','versions','Try again to see the versions still on '+journalDevice()+'.'));
  preview=old;
  const source='chapters' in old?['# '+headingTitle(old.title),...chapterTexts(old)]:old.text;
  popup('Version '+old.revision,`<p class="hint">${esc(new Date(old.updatedAt).toLocaleString())} · ${plural('chapters' in old?projectSize(old):countWords(old.text),'word')}</p>
    <div class="actions">${btn('versions','All versions','arrow-left')}${writing() && !reading?btn('restore','Restore this version','history','btn primary'):'text' in old?btn('old-download',saves('Download version'),'download'):''}</div>
    <article class="prose">${markdown(source,{...active?.project,...('chapters' in old && active && oldLook(active.project,old))})}</article>`,true);
  splitRows(modal);
}
async function restore(){
  const old=preview;
  if(!old)return;
  if('chapters' in old){
    if(!active || old.id!==active.project.id)return;
    if(!old.chapters.length)throw Error('This version has no chapters to restore.');
    const {project,chapter}=active;
    const restored={...structuredClone(project),...oldLook(project,old),title:old.title}, activity=structuredClone(entryFor(currentDay()));
    const live=new Map(project.chapters.map(c=>[c.id,c]));
    const edited=old.chapters.filter(c=>{
      const current=live.get(c.id);
      // An identical paste can change vocabulary without changing the prose.
      return current?.text!==c.text || current.title!==c.title || old.title!==project.title ||
        JSON.stringify(current.origins)!==JSON.stringify(c.origins) ||
        JSON.stringify(current.sources)!==JSON.stringify(c.sources) || JSON.stringify(current.ids)!==JSON.stringify(c.ids);
    }).map(c=>c.id);
    // A restore can remove a chapter without changing any surviving text.
    // Include the restored drafts so both stores retire the superseded IDs.
    if(!edited.length && old.chapters.length<project.chapters.length)edited.push(...old.chapters.map(c=>c.id));
    beginEdit(activity,entries);
    restoreChapters(activity,restored,old.chapters);
    return saveChange(restored,{where:'project',options:{id:project.id,chapter:chapter.id},keepPrevious:true},activity,edited.length?edited:undefined);
  }
  if(active || old.date!==date)return;
  if(date!==currentDay())throw Error('It’s a new day. Close this window to start today’s entry.');
  const restored={...structuredClone(entryFor(date)),title:old.title||''};
  beginEdit(restored,entries);
  restoreEntry(restored,old.text,Date.now(),old.origins,old.ids,projects.values());
  return saveChange(restored,{where:'day',options:{date},keepPrevious:true});
}

const site='wordhoard.simonilincev.com/';
// The App Store wants the privacy policy inside the app too. Both pages have to be
// on the website before a build with these links goes out.
const webPages=[['guide','Read the Wordhoard guide'],['support','Get help'],['privacy','Privacy policy']] as const;
function settings(){
  const apple=appleKeyboard(), mod=apple?'⌘':'Ctrl';
  const choice=(key: keyof typeof prefs,label: string,values: [string | number,string][])=>`<label class="pref"><span>${label}</span><select data-opt="${key}">${values.map(([k,l])=>`<option value="${k}" ${prefs[key]==k?'selected':''}>${l}</option>`).join('')}</select></label>`;
  const toggle=(key: keyof typeof prefs,label: string)=>`<label class="pref"><span>${label}</span><input type="checkbox" data-opt="${key}" ${prefs[key]?'checked':''}></label>`;
  const recovery=drafts();
  const weekStart=startOfWeek();
  main.innerHTML=`<h1>Settings</h1>
    <section><h2>Daily writing</h2>
      <form class="pref" id="goal-form"><label for="goal">Daily word goal<small>Your new goal starts today. Past goals stay the same.</small></label><div class="actions"><input id="goal" type="number" inputmode="numeric" value="${goal}" min="1" max="100000" required><button class="btn primary">Save</button></div></form>
      <p class="hint">${scoringHelp}</p>
      <details class="rules"><summary>What counts</summary><ul>${scoringRules.map(rule=>`<li>${rule}</li>`).join('')}</ul></details>
      <label class="pref"><span>Week starts on</span><select id="week-start">${weekdays.map((name,i)=>
        `<option value="${i}" ${weekStart===i?'selected':''}>${name}</option>`).join('')}</select></label>
      ${toggle('count','Show the word count while writing')}
      ${toggle('typewriter','Keep the current line near the middle')}
      ${ios?toggle('autocorrect','Autocorrect and suggestions'):''}
      ${toggle('spell',wording.spelling)}
    </section>
    <section><h2>Appearance</h2>
      ${choice('theme','Paper',[['day','White'],['cream','Parchment'],['night','Night'],['auto','Use system theme']])}
      ${choice('face','Typeface',[['serif','Serif'],['lora','Soft serif'],['sans','Sans serif'],['mono','Monospace']])}
      ${choice('size','Text size',[16,18,19,20,21,22,24,26,28,32].map(n=>[n,ios?String(n):n+' px']))}
      ${choice('spacing','Line spacing',[[1.45,'Compact'],[1.75,'Regular'],[2,'Open']])}
    </section>
    <section><h2>Manuscript exports</h2><p>Choose a paper size and font for Word exports. Add your contact details and byline for submissions.</p>
      ${btn('submission-details','Submission details','file-text')}</section>
    ${syncSection()}
    <section><h2>Your writing</h2><p>${wording.kept(journalDevice())}</p>
    <div class="actions">${btn('backup','Full backup','download')}${btn('import','Import','upload')}${btn('all-text','Export journal','file-down')}
      ${earlierBadges(today).length?btn('earlier-badges','Review earlier badges','','text-btn'):''}</div>${backupLine()}
    ${recovery.length?`<h3>Unsaved drafts</h3>${recovery.map(d=>{
      const key=`data-key="${esc(d.key)}"`, label=new Date(d.when).toLocaleString();
      const error=d.project && recoveryError(d.project);
      return `${error?'<p class="hint">'+esc(error)+' Keep the plain text for manual recovery.</p>':''}
        <div class="actions">${btn('recover',label,'download','btn',key)}
        ${error?btn('recover-text','Plain text','download','text-btn',key):''}
        ${btn('discard-draft','Discard','','text-btn',key+` aria-label="Discard draft from ${esc(label)}"`)}</div>`;
    }).join('')}`:''}
    ${unreadable.length?`<p class="hint">Wordhoard couldn’t read a draft of words that weren’t saved. A copy of the file may still show some of them.</p>
      <div class="actions">${btn('save-unreadable',saves('Download'),'download')}</div>`:''}</section>
    <section><h2>Help</h2>${ios?`<div class="pref">${btn('formatting','How to format text','','text-btn')}</div>`:''}${webPages.map(([page,label])=>`<p class="pref"><a href="https://${site+page}" target="_blank" rel="noopener noreferrer">${label}</a></p>`).join('')}
      <div class="pref">${btn('acknowledgments','Acknowledgments','','text-btn')}</div>
      ${host.version?`<p class="pref" id="version"><span>Version</span> <span>${esc(host.version)}</span></p>`:''}</section>
    ${ios?'':`<section><h2>Keyboard shortcuts</h2><div class="pref">${btn('formatting','How to format text','','text-btn')}<kbd>?</kbd></div><p class="pref">Open another day or chapter<kbd>${mod} + P</kbd></p>
    <p class="pref">Reading or editing<kbd>${mod} + Shift + E</kbd></p>
    <p class="pref">Outline<kbd>${mod} + O</kbd></p>
    <p class="pref">Previous / next scene<kbd>${mod} + [ / ]</kbd></p>
    <p class="pref">New scene<kbd>---, then Return</kbd></p>
    <p class="pref">Link to a day or manuscript<kbd>@</kbd></p><p class="pref">Open the link at the cursor<kbd>${apple?'Option':'Alt'} + Enter</kbd></p>
    <p class="pref">Previous / next chapter or act<kbd>${mod} + Shift + [ / ]</kbd></p>
    <p class="pref">New chapter or act<kbd>${mod} + Enter</kbd></p>
    <p class="pref">Find<kbd>${mod} + F</kbd></p><p class="pref">Search manuscript or journal<kbd>${mod} + Shift + F</kbd></p><p class="pref">Replace<kbd>${apple?'⌘ + Option + F':'Ctrl + H'}</kbd></p>
    <p class="pref">Save<kbd>${mod} + S</kbd></p><p class="pref">Focus mode<kbd>F11 or ${mod} + Shift + Enter</kbd></p><p class="pref">Exit focus mode<kbd>Esc</kbd></p><p class="pref">Leave editor<kbd>Shift + Tab</kbd></p><p class="pref">Go from the editor to the tools<kbd>Esc, then Tab</kbd></p>${inApp?`<p class="pref">Settings<kbd>${mod} + ,</kbd></p>`:''}</section>`}`;
  showNativeSettings(main);
  showSyncSettings();
  // The browser would only show an error page.
  main.querySelectorAll<HTMLAnchorElement>('a[target]').forEach(link=>link.onclick=ev=>{
    if(navigator.onLine!==false)return;
    ev.preventDefault();
    tell('You’re offline. This page is at '+link.href.replace('https://','')+'.',6000);
  });
  const start=$<HTMLSelectElement>('#week-start');
  start.onchange=()=>{
    if(remember('weekStart',Number(start.value)))window.dispatchEvent(new Event('weekstartchange'));
  };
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
// Only for whoever has made one.
function backupLine(){
  if(!ios)return '';
  const at=read('last-backup');
  return `<p class="hint" id="last-backup"${typeof at==='number'?`>Last full backup: ${esc(fullDate(iso(new Date(at))))}. The file isn’t encrypted.`:' hidden>'}</p>`;
}
// Whoever was on something that has just gone would lose their place, so give
// them another. A pressed button counts: it is off during a backup, and that
// alone can take the focus from it. Safari gives a tapped button's focus to the page.
const stranded=(within:Element)=>{
  const at=document.activeElement;
  return !modal.open && (!at || at===document.body || at===main || within.contains(at));
};
// Change only this line. Drawing Settings again would lose a goal that is
// still being typed.
function recordBackup(started:number){
  whenSaved(()=>{
    remember('last-backup',started);
    whenClosed(()=>{
      const line=document.querySelector('#last-backup');
      if(line)line.outerHTML=backupLine();
    });
  });
}
function prepareImport(name: string,data: string,day=currentDay(),confirmed=false){
  const result=previewImport(name,data,day,goal,entries);
  result.entries.sort((a,b)=>a.date.localeCompare(b.date));
  const future=result.entries.some(e=>e.date>day) || result.dayDrafts.some(d=>d.date>day) ||
    Object.values(result.earned??{}).some(date=>date>day) || result.projects.some(p=>p.credit && p.credit.date>day);
  if(future && !/\.json$/i.test(name))throw Error('This file includes a future date. Check the dates and try again.');
  return {...result,future,confirmed,exact:/\.json$/i.test(name)};
}
// Writing from other places gets the kind of quotes this writer types.
function withOwnQuotes<T extends Entry>(entry: T): T{
  const text=ownTexts([entry.text])[0]??entry.text, title=entry.title && ownTitle(entry.title,[entry.text]);
  if(text===entry.text && title===entry.title)return entry;
  // A day that's already here is skipped. Check it against the words it has.
  const saved=entries.get(entry.date);
  if(saved && !placeholder(saved) && saved.text!==text)return entry;
  const own={...entry,text,...(title!==undefined && {title})};
  recordImport(own);
  return own;
}
async function rereadImport(day: string,confirmed:boolean){
  const file=input('#file').files?.[0];
  if(!file)throw Error('Choose the file again.');
  const {name,data}=await readImport(file);
  return prepareImport(name,data,day,confirmed);
}
// The words in a document become one entry, like a Markdown file.
async function readImport(file: File){
  if(isCompressed(file.name))return readCompressed(file);
  if(!isDocument(file.name))return {name:file.name,data:await readWritingFile(file)};
  return {name:file.name.replace(/\.[^.]+$/,'.md'),data:withTitle((await readDraft(file)).read(false))};
}
function importPanel(){
  upload=null;
  popup('Import writing',`<div class="menu-list">${btn('new','Manuscript from Word, Google Docs or text','book-open','menu-btn')}</div>
    <p>Choose a plain-text journal export, a Word or Markdown file, or a Wordhoard backup. Wordhoard keeps your existing writing and version history. You can import text for a day that has manuscript drafts but no journal entry.</p>
    <label>Journal, document or backup<input type="file" id="file" accept=".json,.gz,${draftFiles}"></label>
    <p class="hint">For a single entry, Wordhoard uses the date in the filename or, if there’s no date, today. Imported text doesn’t count toward your goal. A full backup keeps your writing history.</p><div id="import-result" role="status"></div>`);
  const file=input('#file');
  file.onchange=async ()=>{
    const f=file.files?.[0];if(!f)return;
    changeStatus().textContent='';
    const result=$('#import-result');result.textContent='Checking file…';upload=null;
    try{
      const {name,data}=await readImport(f);
      if(!file.isConnected || file.files?.[0]!==f)return;
      upload=prepareImport(name,data);
      const {entries:incoming,projects:books,dayDrafts,history}=upload;
      const dates=upload.recovery;
      if(dates && books.length>1){
        result.innerHTML='<p>Choose a draft to recover as a separate manuscript.</p><div class="actions">'+
          books.map((book,i)=>btn('do-import',dates[i]??book.title,'import','btn',`data-i="${i}"`)).join('')+'</div>';
        return;
      }
      const awards=Object.keys(upload.earned??{}).length;
      const versions=history?history.revisions.length+history.projectRevisions.length:0;
      const skip=[...books.filter(p=>projects.has(p.id)),...incoming.filter(e=>{
        const saved=entries.get(e.date);
        return saved?.revision && (history || !placeholder(saved) || placeholder(e));
      })];
      // One file with no date could be today's page or a whole book.
      const only=incoming[0];
      if(only && incoming.length===1 && !/\.json$/i.test(name) && !name.includes(only.date) && !/^=== DATE:/m.test(data)){
        result.innerHTML=`<p>This file has ${plural(countWords(only.text),'word')} and no date in its name. ${skip.length?'Today already has a journal entry, so you can only add it as a manuscript.':'Add it as a manuscript or as today’s journal entry?'}</p>
          <div class="actions">${btn('import-draft','New manuscript','book-open','btn primary')}${skip.length?'':btn('do-import','Today’s journal entry','notebook-text')}</div>`;
        return;
      }
      const first=incoming[0]?.date, last=incoming.at(-1)?.date;
      const found=ios?`${plural(incoming.length,'journal day')}${first && last?` (${fullDate(first)}${last===first?'':' – '+fullDate(last)})`:''} and ${plural(books.length,'project')}.`:
        `${plural(incoming.length,'journal day')}${incoming.length?` (${first}${incoming.length>1?' – '+last:''})`:''} and ${plural(books.length,'project')}.`;
      result.innerHTML=`<p>${found}${dayDrafts.length?' Includes '+plural(dayDrafts.length,'dated draft')+'.':''}${awards?' Includes '+plural(awards,'earned badge')+'.':''}</p>`+skippedList(skip)+
        (versions?`<p>${plural(versions,'earlier version')} included. Wordhoard restores version history only for new entries and manuscripts.</p>`:'')+
        (history?.goal?`<p>The daily goal of ${number(history.goal)} words applies only if you haven’t set one.</p>`:'')+
        btn('do-import',history?'Restore backup':'Import new writing','import','btn primary',incoming.length+books.length+dayDrafts.length+awards || history?.goal?'':'disabled');
      // Below the instructions, a small screen would hide it.
      if(skip.length)result.scrollIntoView?.({block:'nearest'});
    }catch(err){if(file.files?.[0]===f)result.textContent=message(err);}
  };
}
// Import never changes writing that is already here. Name it, and say when the
// file has other words, since those are the ones the writer may be after. This
// compares only titles and text, so it can't promise that the rest is the same.
function skippedList(list: (Project | Entry)[]){
  if(!list.length)return '';
  const days=list.filter(item=>'date' in item).length, books=list.length-days;
  const parts=(item?: Project | Entry)=>!item?'':JSON.stringify('chapters' in item?[item.title,item.chapters.map(c=>[c.title,c.text])]:[item.title||'',item.text]);
  // An earlier import can have changed the quotes, and nothing else.
  const plain=(text:string)=>upload?.exact?text:straighten(text).replaceAll('\\"','"');
  const rows=list.map(item=>`<li>${esc('date' in item?fullDate(item.date)+(item.title?' · '+item.title:''):item.title||'Untitled')}${
    plain(parts(item))===plain(parts('date' in item?entries.get(item.date):projects.get(item.id)))?'':' <small>different title or text in this file</small>'}</li>`);
  const what=[books?plural(books,'manuscript'):'',days?plural(days,'journal day'):''].filter(Boolean).join(' and ');
  return `<p>${what} ${list.length>1?'are':'is'} already on ${journalDevice()}, so ${list.length>1?'they’ll':'it’ll'} be skipped. The ${list.length>1?'versions here stay as they are':'version here stays as it is'}.</p>
    <details class="rules" ${list.length>8?'':'open'}><summary>What’s skipped</summary><ul>${rows.join('')}</ul></details>`;
}
// Only what belongs to the open page. The header has Settings and the way to
// another day, and the word count opens the day's stats while it is shown.
function entryOptions(){
  popup('Writing options',`<div class="menu-list">
    ${writing() && !ios && !reading?btn('replace','Find and replace','search','menu-btn'):btn('find','Find in '+(active?textName(active.project):'entry'),'search','menu-btn')}
    ${btn('search-all','Search '+(active?workOf(active.project):'journal'),active?'book-open-text':'notebook-text','menu-btn')}
    ${writing() && !reading?btn('reading','Reading mode','book-open','menu-btn'):''}
    ${btn('versions','Version history','history','menu-btn')}
    ${btn('export-one','Export this '+(active?textName(active.project):'entry')+'…','download','menu-btn')}
    ${canMove()?btn('to-article','Turn into an article','newspaper','menu-btn'):''}
    ${prefs.count?'':btn('daily','Stats for this day','chart-no-axes-column','menu-btn')}</div>`);
}
// A page with text that nothing else is waiting for: no reader, no paragraph
// that two devices changed.
const canMove=()=>!active && !(reading && writing()) && !!entryFor(date).text.trim() && !pairsOf('day.'+date).length;
function articleForm(){
  const {text,title}=entryFor(date);
  popup('Turn into an article',`<form id="to-article"><label>Title<input id="title" maxlength="250" autofocus required value="${esc(openingHeading(text)?.title??title)}"></label>
    <div class="actions"><button class="btn primary">Create article</button></div></form>`);
  input('#title').select();
}
function createArticle(day: string){
  const title=input('#title').value.trim();
  if(!title)throw Error('Enter a title.');
  // Sync may have changed the page while the form was open.
  const entry=structuredClone(entryFor(day)), chapter=newChapter();
  const p: Project={id:crypto.randomUUID(),title,...lookOf('article'),chapters:[chapter],revision:0,updatedAt:Date.now(),archived:false};
  const link=manuscriptLink(title,p.id);
  if(!link || !canMove())throw Error('This page can’t become an article right now.');
  beginEdit(entry,entries);
  movePage(entry,p,link,openingHeading(entry.text));
  return saveChange(p,{where:'project',options:{id:p.id,pos:0},keepPrevious:true},entry,[chapter.id]);
}
function draftDownloads(){
  const list=pendingDrafts();
  const buttons=btn('draft',saves(list.length>1?'Download my drafts':'Download my draft'),'download','text-btn');
  const project=unsaved()?.project;
  if(!project)return {buttons,hint:''};
  const errors=list.map(d=>d.project && recoveryError(d.project));
  const error=errors.find(Boolean);
  if(error){
    // An invalid snapshot must not prevent downloading a valid one on its own.
    const choices=list.map((d,i)=>{
      const suffix=list.length>1?' · '+d.entry?.date:'', attrs=`data-i="${i}"`;
      return btn('draft','Draft JSON'+suffix,'download','text-btn',attrs)+
        (errors[i]?btn('draft-text','Plain text'+suffix,'download','text-btn',attrs):'');
    }).join('');
    return {buttons:choices,hint:' '+error+' Keep the plain text for manual recovery. The JSON keeps the manuscript details.'};
  }
  const target=project.target?` The JSON ${ios?'file':'download'} includes your word target.`:'';
  const hint=list.length>1?' Import the JSON from the Library and choose which day to recover.':
    ' Import the JSON from the Library to recover a separate copy.';
  return {buttons,hint:target+hint};
}
function exportPending(){
  const list=pendingDrafts();
  if(list.length<2)return exportDraft(list[0]);
  const snapshots=list.flatMap(({project,entry})=>project?[{project,date:entry?.date??date}]:[]);
  if(snapshots.length)return download('wordhoard-drafts.json',exportRecovery(snapshots));
  // The journal's own text format brings each day back to its own page.
  download('wordhoard-drafts.txt',exportText(list.flatMap(({entry})=>entry??[])));
}
function exportDraft(d?: Pending | null,plain=false){
  if(d?.project){
    const p=d.project;
    const day=d.entry?.date??date, name=(p.title||'Manuscript')+'-'+day+'-draft';
    if(plain)download(name+'.txt','# '+p.title+'\n\n'+chapterTexts(p).join('\n\n'));
    else download(name+'.json',exportRecovery([{project:p,date:day}]));
  }else if(d?.entry)downloadDay(d.entry.date+'-draft',d.entry);
}
// Words a closed or killed app didn't save. The line stays until they are
// used or discarded.
const savedCopy=({project,entry}: Recovery)=>({project:project?projects.get(project.id):undefined,entry:entry?entries.get(entry.date):undefined});
const passagesOf=(draft: Recovery)=>differences(draft,savedCopy(draft),!lostSave(draft));
const unsavedWords=()=>drafts().map(draft=>({draft,passages:passagesOf(draft)})).filter(d=>d.passages.length)
  .sort((a,b)=>b.draft.when-a.draft.when);
function showUnsaved(){
  if(!ios)return;
  const line=document.querySelector('#unsaved');
  if(page!=='write' || !unsavedWords().length)return line?.remove();
  if(!line)main.insertAdjacentHTML('afterbegin',`<p id="unsaved" role="status">Some words weren’t saved last time. ${btn('show-drafts','Show','','text-btn')}</p>`);
}
// The very save that was lost can still go through if nothing changed since.
function lostSave(draft: Recovery){
  const {project,entry,editedChapter}=draft, saved=savedCopy(draft);
  return (!entry || Array.isArray(entry.origins) && entry.revision===(saved.entry?.revision??0)) &&
    (!project || project.revision===saved.project?.revision && !!entry===!!editedChapter && project.chapters.every(c=>Array.isArray(c.origins)));
}
async function showDrafts(){
  if(dirty() && !await flush())return saveIssue();
  const list=unsavedWords();
  if(!list.length)return showUnsaved();
  popup('Unsaved words',list.map(({draft,passages})=>draftView(draft,passages,
    draft.loose || draft.project && !projects.has(draft.project.id)?'none':lostSave(draft)?'finish':'replace')).join(''),true);
}
async function useDraft(draft: Recovery,part?: string){
  const {project,entry,editedChapter}=draft, saved=savedCopy(draft);
  if(lostSave(draft)){
    const document=project??entry;
    if(!document)return;
    await saveChange(structuredClone(document),draftRoute(draft),project && entry?structuredClone(entry):undefined,editedChapter?[editedChapter]:undefined);
  }else{
    // The journal has moved on. Bring back only the passage that was chosen.
    if(!part)return;
    if(part==='page')await usePage(draft,saved.entry);
    else await useChapter(draft,part,saved.project);
    const rest={...draft,used:[...draft.used??[],part]};
    if(passagesOf(rest).length){
      usedPart(draft.key,part);
      return showUnsaved();
    }
  }
  await discardDraft(draft.key);
  showUnsaved();
}
// A name given since the draft stays, unless the name is what was lost.
const keptTitle=(old: {text: string, title?: string},now?: {text: string, title?: string})=>
  now?.title && now.text!==old.text?now.title:old.title||'';
function usePage(draft: Recovery,saved?: Entry){
  const {entry}=draft;
  if(!entry)return;
  const restored={...structuredClone(entryFor(entry.date)),title:keptTitle(entry,saved)};
  beginEdit(restored,entries);
  restoreEntry(restored,entry.text,Date.now(),entry.origins,entry.ids,projects.values());
  return saveChange(restored,draftRoute({...draft,project:null}));
}
function useChapter({project}: Recovery,id: string,book?: Project){
  const at=project?.chapters.findIndex(c=>c.id===id)??-1, old=project?.chapters[at];
  if(!project || !old || !book)return;
  const list=structuredClone(book.chapters), i=list.findIndex(c=>c.id===id);
  const chapter={...structuredClone(old),title:keptTitle(old,list[i])};
  if(i>=0)list[i]=chapter;
  else{
    // Gone from the manuscript. Put it after the chapter it used to follow.
    const before=project.chapters.slice(0,at).findLast(c=>list.some(b=>b.id===c.id));
    list.splice(before?list.findIndex(c=>c.id===before.id)+1:0,0,chapter);
  }
  const restored=structuredClone(book), activity=structuredClone(entryFor(currentDay()));
  beginEdit(activity,entries);
  restoreChapters(activity,restored,list);
  return saveChange(restored,{where:'project',options:{id:book.id,chapter:id},replacement:true},activity,[id]);
}
function draftRoute({project,entry,editedChapter}: Recovery): Route {
  const options=project?{id:project.id,...(editedChapter && {chapter:editedChapter})}:{};
  if(project)return {where:'project',options,replacement:true};
  return entry && entry.date!==currentDay()?{where:'day',options:{date:entry.date},replacement:true}:{where:'today',options,replacement:true};
}
// Another window may have saved since this one opened. Read the disk before
// anything can be exported, or say that it couldn't be checked.
async function latest<T extends Version>(loaded: T,read: ()=>Promise<T | undefined>,show: (doc: T)=>void){
  show(loaded);
  if(dirty())return loaded;
  const owner=dialogId, open=modal.open, body=$('.modal-body',modal), focused=body.querySelector<HTMLElement>(':focus');
  body.inert=true;
  const slow=setTimeout(()=>{changeStatus().textContent='Checking for newer writing…';},2000);
  let saved: T | undefined, note='';
  try{saved=await read();}
  catch{note='Couldn’t check for newer writing. This is the copy open in this window.';}
  clearTimeout(slow);
  if(owner!==dialogId || open!==modal.open)return;
  body.inert=false;
  if(saved && saved.revision>loaded.revision && !dirty()){show(saved);return saved;}
  changeStatus().textContent=note;
  focused?.focus();
  return loaded;
}
function exportBook(book: Project,only?: number){
  if(isWhole(book))only=undefined;
  exportMenu(book,only);
  const chapter=only===undefined?undefined:book.chapters[only];
  readingFiles(chapter?chapterName(book,chapter):book.title,book,only);
}
const latestDay=(show: (entry: Entry)=>void)=>latest(entryFor(date),async()=>(await api('entries')).entries.find(e=>e.date===date),show);
const latestBook=(book: Project,show: (book: Project,only?: number)=>void,chapter?: Chapter)=>{
  const at=(p: Project)=>chapter && p.chapters.findIndex(c=>c.id===chapter.id);
  return latest(book,async()=>(await api('projects')).projects.find(p=>p.id===book.id && at(p)!==-1),p=>show(p,at(p)));
};
const changes=new Set(['to-article','name-day','rename','name-chapter','split','append-chapter','add-chapter','split-scenes','join','delete','confirm-delete',
  'move-up','move-down','project-icon','scene-breaks','restore','unpin','tool-warmup','tool-timer']);
async function handle(action: string,el: HTMLButtonElement){
  if(!initialized){
    if(action==='use-tab')elsewhere=false;
    if(action==='reopen' || action==='use-tab')return init();
    return;
  }
  // A dialog must not open on a list of chapters that is about to change.
  if(mergeUnderWay())await afterMerge(()=>{});
  if(operation || (checkingGoal && action!=='check-goal') || (refreshNeeded && action!=='refresh') ||
      (retryRoute && !['retry','draft','draft-text','reload-version','discard-version'].includes(action)))return;
  // Most of these aren't on a page that is only read. A command can still ask.
  if(reading && writing() && changes.has(action))return;
  if(action.startsWith('tool-'))return tool(action,el);
  if(action.startsWith('sync-'))return syncAction(action,el,downloadMarkdown);
  // A dismissed chapter retry still owns the editor. Reopen it before
  // another form can mistake its pending change for a writing autosave.
  if(!modal.open && unsaved()?.staged)return saveIssue();
  if(['chapters','name-chapter','delete','to-article'].includes(action) && dirty() && !problem())void flush();
  const ds=el.dataset, index=Number(ds.i);
  const project=active?.project;
  if(page==='write' && ds.pos===undefined && ds.end===undefined && el.closest('#switch-results, .outline-chapters') &&
      (active?ds.id===active.project.id && ds.chapter===active.chapter.id:ds.day===date)){
    outline?.closeOverlay();
    dismiss();
    // The page may be scrolled to another chapter. Bring the caret back.
    if(el.closest('.outline-chapters'))outline?.back();
    return;
  }
  switch(action){
    case 'retry-document':return active?go('write'):go('day',{date});
    case 'close':dismiss();break;
    case 'copied-speech':unplaced='';modal.close();break;
    case 'today':return go('today');
    case 'settings':return go('settings');
    case 'earlier-badges':{
      const names=earlierBadges(today).map(b=>b.name);
      if(!names.length)return settings();
      return popup('Do these badges belong to this journal?',`<p>Older versions of Wordhoard saved badges on ${journalDevice()} without recording which journal they belonged to.</p>
        <p>${esc(names.join(', '))}</p>
        <p class="hint">Wordhoard will permanently add missing badges with today’s date. Existing dates stay the same.</p>
        <div class="actions">${btn('close','Cancel')}${btn('claim-badges','Restore to this journal','','btn primary')}</div>`);
    }
    case 'claim-badges':return saveDialogChange(async()=>{
      await flushBadges?.();
      await claimBadges(currentDay());
      modal.close();
      settings();
    });
    case 'save':{
      if(problem())return saveIssue();
      const owner=dialogId, ready=await flush();
      if(!locked() && owner===dialogId){
        if(!ready)saveIssue();else if(!dirty())tell('Saved on '+journalDevice()+'.');
      }
      break;
    }
    case 'draft':if(ds.i===undefined)exportPending();else exportDraft(pendingDrafts()[index]);break;
    case 'draft-text':exportDraft(pendingDrafts()[index||0],true);break;
    case 'retry':return saveDialogChange(retrySave,true);
    case 'check-goal':return retryGoalCheck();
    case 'retry-change':if(retryChange)return saveDialogChange(retryChange);break;
    case 'edit-change':changeStatus().textContent='';break;
    case 'reload-version':return saveDialogChange(openSavedVersion,true);
    case 'discard-version':return saveDialogChange(()=>openSavedVersion(true),true);
    case 'recover':case 'recover-text':exportDraft(drafts().find(d=>d.key===ds.key),action==='recover-text');break;
    case 'discard-draft':{
      const draft=drafts().find(d=>d.key===ds.key);
      if(draft)popup('Discard this draft?',`<p>Permanently delete the unsaved copy from ${esc(new Date(draft.when).toLocaleString())}? Your saved writing won’t change.</p>
        <div class="actions">${btn('close','Cancel')}${btn('confirm-discard','Discard draft','','btn',`data-key="${esc(draft.key)}"`)}</div>`);
      break;
    }
    case 'confirm-discard':
      if(ds.key && !await discardDraft(ds.key))tell(ios?'Couldn’t discard the draft. Try again.':'Couldn’t discard the draft. It may still be open in another tab.');
      modal.close();
      if(page==='settings')settings();
      showUnsaved();break;
    case 'save-unreadable':download('wordhoard-damaged-draft.txt',unreadable.join('\n\n'));break;
    case 'show-drafts':return showDrafts();
    case 'use-draft':{
      const draft=drafts().find(d=>d.key===ds.key);
      if(draft)return saveDialogChange(()=>useDraft(draft,ds.part));
      break;
    }
    case 'more':entryOptions();break;
    case 'focus':setFocus(!focusMode);break;
    case 'unpin':pinned='';drawPrompt();editor()?.focus({preventScroll:true});break;
    case 'prev':case 'next':case 'month-prev':case 'month-next':
      month=monthShift(month,action.endsWith('prev')?-1:1);calendar();
      if(action.startsWith('month-'))monthPanel();
      break;
    case 'month':monthPanel();break;
    case 'date':return go('day',{date:ds.day,pos:ds.pos!=null?+ds.pos:undefined,end:ds.end!=null?+ds.end:undefined});
    case 'retry-badges':return renderBadges(main,entries,projects,today,flushBadges);
    case 'retry-drafts':return loadPastChapters(entryFor(date),$('#past-drafts'),$('.write>article'));
    case 'memories':popup('On this day',entryRows(onThisDay(entries,today),today));break;
    case 'switch':outline?.closeOverlay();quickSwitch(entries,projects,today);break;
    // What nobody named like that may be in the text. The Library searches all of it.
    case 'search-text':{
      const query=el.dataset.query??'';
      await go('library');
      const field=document.querySelector<HTMLInputElement>('#find');
      if(!field)return;
      field.value=query;
      field.dispatchEvent(new Event('input',{bubbles:true}));
      return field.focus();
    }
    case 'outline':outline?.toggle();break;
    case 'find':case 'replace':outline?.closeOverlay();modal.close();find(action==='replace');break;
    case 'search-all':outline?.closeOverlay();return searchAll();
    case 'daily':return go('stats',{day:date});
    case 'craft':return go('stats',{id:project?.id});
    case 'book-stats':return go('stats',{id:managed?.id});
    case 'journal':return go('library',{shelf:'journal'});
    case 'go-back':return goBack();
    case 'shelf':return go('library',{shelf:ds.shelf});
    case 'more-results':{
      const next=rowLimit;
      rowLimit+=60;
      showResults();
      document.querySelectorAll<HTMLElement>('#results .book-row .row')[next]?.focus({preventScroll:true});
      break;
    }
    case 'open':return openChapter({id:ds.id,chapter:ds.chapter,pos:ds.pos!=null?+ds.pos:undefined,end:ds.end!=null?+ds.end:undefined,scene:!!el.closest('.outline-chapters')});
    case 'new':newProject();break;
    case 'manage':projectOptions(projects.get(ds.id??''));break;
    case 'project-menu':projectOptions(project);break;
    case 'archive':return saveDialogChange(async()=>{
      if(!managed)return;
      const book={...managed,archived:!managed.archived};
      await saveChange(book,{where:'library',options:{shelf:book.archived?'archived':'projects'}});
      // In some orders it is far down the other list, or past the rows shown.
      const place=listed.indexOf(book.id);
      if(place>=rowLimit){rowLimit=Math.ceil((place+1)/60)*60;showResults();}
      main.querySelector<HTMLElement>(`.row[data-id="${book.id}"]`)?.focus();
    });
    case 'change-icon':case 'project-icon':{
      const asked=ds.id?projects.get(ds.id):managed, owner=dialogId, from=navigation;
      if(!asked)return;
      const {chooseIcon}=await loadIconWindow();
      if(mergeUnderWay())await afterMerge(()=>{});
      if(owner!==dialogId || from!==navigation || locked())return;
      // A merge may have put a newer version there while the file loaded.
      managed=projects.get(asked.id);
      if(managed)chooseIcon(managed);
      break;
    }
    case 'set-icon':return managed && changeLook({icon:lookOf(formatOf(managed),ds.icon).icon});
    case 'scene-breaks':{
      if(!managed)return;
      popup(isArticle(managed)?'Section breaks':'Scene breaks',breakForm(managed));
      const read=readBreakForm(managed);
      $<HTMLFormElement>('#scene-breaks').onsubmit=ev=>{
        ev.preventDefault();
        const mark=read();
        if(mark!==undefined)changeLook({sceneBreak:mark||undefined})?.catch(report);
      };
      break;
    }
    case 'view-book':return managed && go('project',{id:managed.id,chapter:managed.chapters[0]?.id,mode:'read'});
    case 'reading':
      if(modal.open)dismiss();
      return setReading(!reading);
    case 'formatting':popup('How to format text',formattingHelp(ios),true);break;
    case 'chapters':chapters();break;
    case 'append-chapter':
      if(glass.holdTyping && modal.open)return chapterChange('add-chapter',true);
      return moving && !leaving?undefined:holdKeys(()=>chapterChange('add-chapter',true));
    case 'add-chapter':case 'split-scenes':case 'join':return chapterChange(action);
    case 'delete':return deleteChapter(false);
    case 'confirm-delete':return deleteChapter(true);
    case 'move-up':case 'move-down':return saveDialogChange(async()=>{
      const i=index, j=i+(action==='move-up'?-1:1);
      if(!project || !active)return;
      const list=[...project.chapters], from=list[i], to=list[j];
      if(!from || !to)return;
      [list[i],list[j]]=[to,from];
      const reordered={...project,chapters:list}, chapter=active.chapter;
      return saveChapters(reordered,()=>{
        // Only the order changed. Keep the editor, its selection and its undo stack.
        closeFind();
        active={project:reordered,chapter};
        if(writer){
          writer.manuscript=active;
          writer.editor.setChapters(otherChapters(active),prepareManuscript(reordered,chapter));
          outline?.dispose();
          const ed=writer.editor, pin=document.querySelector('#pinned');
          book?.steady(()=>showBook(ed,pin?[pin]:[]));
          if(book)outline=setupOutline(ed,reordered,chapter,book,chapterLinks);
        }
        chapterLinks();
        if(!modal.open)return;
        if(dialogId===reviewId)return modal.close();
        changeStatus().textContent='';
        renderChapterRows(active);
        requestAnimationFrame(()=>{
          const move=modal.querySelector<HTMLElement>(`[data-action="${action}"][data-i="${j}"]:enabled`);
          (move??modal.querySelector<HTMLElement>(`.pick[data-chapter="${from.id}"]`))?.focus();
        });
      });
    });
    case 'to-article':if(canMove())articleForm();break;
    case 'name-day':case 'rename':case 'split':case 'name-chapter':nameForm(action);break;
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
      if(old && 'text' in old)downloadDay(date+'-v'+old.revision,old);
      break;
    }
    case 'submission-details':submissionDetails();break;
    case 'export-one':{
      if(active)return latestBook(active.project,exportBook,active.chapter);
      await latestDay(entry=>{
        const {date,title,text}=entry;
        exportEntry({date,title,text},fullDate(date),()=>downloadDay(date,{title,text}));
        readingFiles(title||fullDate(date),entry);
      });
      break;
    }
    case 'book-export':return managed && latestBook(managed,exportBook);
    case 'export-month':case 'all-text':{
      const owner=dialogId, range=action==='all-text'?'':month;
      if(dirty() && !await flush())return saveIssue();
      const {entries}=await api('entries');
      if(locked() || owner!==dialogId || dirty())return tell('Writing changed. Start the export again.');
      const days=entries.filter(e=>(e.text.trim() || e.title) && e.date.startsWith(range)).sort((a,b)=>a.date.localeCompare(b.date));
      if(!days.length)return tell('No journal text to export yet.');
      exportJournal(range?'Journal, '+monthTitle(range):'Journal',days,
        ()=>download('wordhoard-'+(range||'journal')+'.txt',exportText(days)),d=>monthTitle(d.slice(0,7)),fullDate);break;
    }
    case 'acknowledgments':acknowledgments();break;
    case 'backup':{
      if(page!=='settings' && dirty() && !await flush())return saveIssue();
      const owner=dialogId, from=page, text=editor()?.value, changes=dialogChanges, started=Date.now();
      // Someone who is typing, or on another control, has gone on.
      const goneOn=()=>{
        const at=document.activeElement;
        return owner!==dialogId || page!==from || editor()?.value!==text ||
          !!at && at!==document.body && at!==main && !modal.contains(at) && !at.closest('[data-action=backup]');
      };
      const failed='Couldn’t save your backup. Start it again.';
      el.disabled=true;
      try{
        await flushBadges?.();
        const snapshot=await api('backup');
        if(dirty())return tellOutside('Writing changed. Start the backup again.');
        // An import or a restored version since then wouldn't be in it.
        if(locked() || changes!==dialogChanges)return tellOutside(failed,6000);
        // Files may refuse a second one with the same name without a word.
        const now=new Date(), time=ios?'-'+pad(now.getHours())+'.'+pad(now.getMinutes())+'.'+pad(now.getSeconds()):'';
        download('wordhoard-backup-'+today+time+'.json',exportBackup(snapshot));
        if(ios)recordBackup(started);
        if(owner===dialogId && !el.dataset.stay)modal.close(); // Not a window opened since.
      }catch(error){
        // Don't put a window over what they are doing now.
        if(locked() || dirty() || goneOn())return tellOutside(failed,6000);
        popup('Full backup','');
        showRecovery(recovery('Couldn’t save your backup',error instanceof SaveError && error.status===500?
          error.message:'Wordhoard couldn’t include all your writing in the backup.',
          'backup',saves('No file was downloaded.')));
      }finally{
        el.disabled=false;
        // Being off can cost the button the focus.
        if(el.dataset.stay && modal.contains(el))el.focus({preventScroll:true});
        if(ios && page==='settings' && stranded(el))
          (modal.contains(el)?main.querySelector<HTMLElement>('.actions [data-action=backup]'):el)?.focus({preventScroll:true});
      }
      break;
    }
    case 'import':importPanel();break;
    case 'import-draft':{
      const file=input('#file').files?.[0];
      if(!file)return;
      const picked=new DataTransfer();
      picked.items.add(file);
      newProject();
      input('#source').files=picked.files;
      input('#source').dispatchEvent(new Event('change'));
      break;
    }
    case 'refresh':return saveDialogChange(verifyUpload,true);
    case 'retry-import':case 'confirm-import':case 'do-import':return saveDialogChange(async()=>{
      if(!upload)return;
      if(upload.recovery){
        const copy=upload.projects[index||0];
        if(!copy)return;
        if(projects.has(copy.id)){
          modal.close();
          tell('This manuscript is already in the Library.');
        }else await saveNewProject(structuredClone(copy));
        upload=null;
        return;
      }
      const day=currentDay();
      let receipt, request;
      try{
        // The goal may have changed since preview.
        if(action==='retry-import' && upload.entries.some(e=>e.plainText)){
          await loadAll();
          if(page==='settings')input('#goal').value=String(goal);
        }
        if(day!==upload.today)upload=await rereadImport(day,upload.confirmed);
        if(action==='confirm-import')upload.confirmed=true;
        if(upload.future && !upload.confirmed){
          changeStatus().innerHTML='<p>This backup includes future dates. Restore the whole backup, including those dates?</p>'+
            btn('confirm-import','Restore all dates','import','btn primary')+btn('close','Cancel','','text-btn');
          $('#import-result').textContent='';
          $('[data-action="confirm-import"]').focus();
          return;
        }
        request=upload.submit({today:day,goal,existing:entries});
        // A backup comes back exactly as it was.
        if(!upload.exact)request.entries=request.entries.map(withOwnQuotes);
        receipt=await publishImport(request);
      }catch(error){
        // Batches are private until the final request. Keep the file and
        // the submit button intact if staging was interrupted.
        if(!request || !(error instanceof UnconfirmedImport))throw new ImportFailure(message(error));
      }
      refreshNeeded={request,priorBadges:new Set(Object.keys(earned)),receipt};
      await verifyUpload();
    });
  }
}
async function publishImport(request: ImportRequest){
  // Both stores keep the first saved date. Give pending local awards
  // precedence over the backup, including on a retry after a lost reply.
  if(Object.keys(request.earned??{}).length){
    try{await flushBadges?.();}
    catch{throw Error('Wordhoard couldn’t save the dates of your newly earned badges.');}
  }
  return importWriting(request,(batch,total)=>{
    changeStatus().textContent=`Importing batch ${batch} of ${total}…`;
  });
}
async function verifyUpload(){
  if(!upload || !refreshNeeded)return;
  const {receipt,priorBadges}=refreshNeeded;
  changeStatus().textContent='Checking imported writing…';
  let check=await checkImport(refreshNeeded.request,priorBadges,receipt?.badgesImported);
  if(!receipt && !refreshNeeded.rejection && check.missing.length){
    // A reader may have seen the old database while the final request
    // was committing. An insert under the same duplicate checks waits for
    // that writer. Read back the content again even after a successful reply.
    try{
      // Recheck inferred goals, retaining the original date.
      refreshNeeded.request=upload.submit({today:currentDay(),goal,existing:entries});
      await publishImport(refreshNeeded.request);
    }catch(error){
      if(error instanceof UnconfirmedImport)throw error;
      // Don't keep posting a rejected upload if the next read also fails.
      refreshNeeded.rejection=message(error);
    }
    check=await checkImport(refreshNeeded.request,priorBadges);
  }
  // The writer still has the file this came from. Don't ask for another today.
  const {rejection}=refreshNeeded;
  refreshNeeded=undefined;
  active=null;date=today=currentDay();month=today.slice(0,7);
  window.dispatchEvent(new Event('savestate'));
  nativeProgress(today);
  if(page==='settings')input('#goal').value=String(goal);
  if(page==='library'){listed=[];showLibrary();}
  const {matching,conflicts,missing,badges}=check;
  if(rejection && missing.length)throw new ImportFailure(rejection);
  const summary=receipt?
    `Imported ${plural(receipt.imported,'journal day')}, ${plural(receipt.projectsImported,'manuscript')} and ${plural(receipt.dayDraftsImported??0,'dated draft')}. Skipped ${receipt.skipped+receipt.projectsSkipped+(receipt.dayDraftsSkipped??0)}.` :
    'Wordhoard didn’t get a reply, so it couldn’t confirm how many items it imported or skipped.';
  const list=(label:string,items:string[])=>items.length?
    `<details><summary>${label} (${items.length})</summary><ul>${items.map(name=>'<li>'+esc(name)+'</li>').join('')}</ul></details>`:'';
  changeStatus().innerHTML=`<p>${summary}</p><p>${plural(matching.length,'item')} matched on disk.</p>`+
    (check.unverified?'<p>Wordhoard couldn’t verify all the version history and dated drafts. '+esc(check.unverified)+'</p>':'')+
    (check.keptGoal?`<p>Kept your daily goal of ${number(check.keptGoal)} words.</p>`:'')+
    (badges?`<p>${plural(badges.restored,'badge')} restored · ${plural(badges.retained,'badge')} retained with the original date.</p>`:'')+
    list('Conflicts · different writing on disk',conflicts)+list('Missing from this journal',missing)+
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
  while(writer?.editor.composition)await writer.editor.composition;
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
  if(!button){
    if(!ev.target.closest('.skip'))return clickSpace(ev);
    ev.preventDefault();
    return (editor()??main).focus();
  }
  if(button.disabled)return;
  const where=button.dataset.go;
  if(where==='today' || where==='write' || where==='stats' || where==='library' || where==='badges' || where==='settings')go(where).catch(report);
  else if(button.dataset.action)command(button.dataset.action,button).catch(report);
});
placeNames.of=id=>{const p=projects.get(id);return p?workOf(p):'manuscript';};
// A link to a day or manuscript, in the editor or on a page for reading.
document.addEventListener('follow',ev=>{
  if(!(ev instanceof CustomEvent))return;
  const {place,link}=ev.detail as Follow;
  followLink(place,link).catch(report);
});
document.addEventListener('click',ev=>{
  const link=ev.target instanceof Element?ev.target.closest('.prose .link'):null, place=placeOf(link);
  // Letting go of a selection is not a click on the link under it.
  if(link && place && (!ev.detail || document.getSelection()?.isCollapsed!==false))follow(link,place);
});
document.addEventListener('keydown',ev=>{
  const link=ev.target instanceof Element && ev.target.matches('.prose .link')?ev.target:null, place=placeOf(link);
  if(ev.key!=='Enter' || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey || !link || !place)return;
  ev.preventDefault();
  if(!ev.repeat)follow(link,place);
});
async function followLink(place: Place,link: Element){
  while(writer?.editor.composition)await writer.editor.composition;
  const speech=stopDictation();
  if(speech && !await speech)return saveIssue();
  if(!initialized || modal.open || page!=='write')return;
  const now=currentDay();
  if('day' in place){
    const {day}=place, words=dateText(day);
    if(day>now)return tell(`There’s no page yet for ${words}.`);
    if(!active && day===date)return tell('This link goes to the page you’re on.');
    await go(day===now?'today':'day',{date:day,back:wayBack(link)});
  }else{
    const project=projects.get(place.manuscript);
    if(!project)return tell('This manuscript isn’t in your Library'+(host.can.sync?' on this device.':'.'),5000);
    if(project===active?.project)return tell(`This link goes to the ${workOf(project)} you’re in.`);
    await go('project',{id:project.id,back:wayBack(link)});
    if(project.archived && active?.project.id===project.id)tell(`This ${workOf(project)} is archived.`);
  }
}
// Where the page is now, down to the line, so that Back shows it the same.
function wayBack(link: Element): Back | undefined {
  if(!route)return;
  const label=active?active.project.title:date===today?'today':dateText(date);
  const ed=editor(), {top}=link.getBoundingClientRect();
  const back=(place: Options)=>({route:route??'',label,place});
  if(!ed)return back({link:[...main.querySelectorAll('.write>article .link')].indexOf(link),y:top});
  const other=ed.contains(link)?null:link.closest('section')?.querySelector<HTMLElement>('h2>button')?.dataset.chapter;
  if(other && active){
    const range=document.createRange();
    range.selectNodeContents(link);
    const box=range.getClientRects()[0], pos=sourceRange(range)?.start;
    if(box && pos!==undefined)return back({chapter:other,pos,y:(box.top+box.bottom)/2});
  }
  const caret=ed.caretRect(ed.selectionEnd), y=(caret.top+caret.bottom)/2;
  // A click on a link leaves the cursor alone, even far up the page.
  if(ed.contains(link) && (y<0 || y>window.innerHeight)){
    const range=document.createRange();
    range.selectNodeContents(link);
    const box=range.getClientRects()[0], pos=sourceRange(range)?.start;
    // Reading moves it even less. It waits where the writing goes on.
    if(box && pos!==undefined)return back({pos:reading?ed.selectionEnd:pos,line:pos,y:(box.top+box.bottom)/2});
  }
  return back({pos:ed.selectionEnd,y});
}
// The apps have no Back button of their own. This one stays until the writer
// starts typing on the page the link opened.
function drawBack(back?: Back){
  dock.querySelector('.go-back')?.remove();
  if(!back || page!=='write' || !routes.has(back.route))return;
  dock.insertAdjacentHTML('afterbegin',`<div class="go-back">${btn('go-back','Back to '+back.label,'chevron-left','text-btn')}</div>`);
  editor()?.addEventListener('input',()=>{
    dock.querySelector('.go-back')?.remove();
    delete routes.get(route??'')?.options.back;
  },{once:true});
}
function goBack(){
  const {before,options:{back}={}}=routes.get(route??'')??{}, dest=back && routes.get(back.route);
  if(!back || !dest)return;
  // A save on this page can have added a step since.
  if(before===back.route)window.history.back();
  else return go(dest.where,dest.options);
}
// Clicking the empty part of the page keeps the caret in the writing.
function clickSpace(ev: MouseEvent){
  const ed=editor(), at=ev.target;
  if(page!=='write' || !ed || reading || ev.button || ev.shiftKey || ev.metaKey || ev.ctrlKey || ev.altKey)return;
  if(at!==main && at!==book?.root && !(at instanceof Element && at.parentElement===book?.root && at.matches('section')))return;
  if(document.getSelection()?.isCollapsed===false)return;
  if(book)book.space(ev.clientY);
  else if(ev.clientY>=ed.getBoundingClientRect().bottom){
    ed.focus({preventScroll:true});
    ed.setSelectionRange(ed.value.length);
  }
}
document.addEventListener('submit',ev=>{
  ev.preventDefault();const f=ev.target;
  if(!initialized || locked() || !(f instanceof HTMLFormElement))return;
  const kind=f.dataset.kind, day=date;
  if(f.id==='create'){
    const format=new FormData(f).get('kind');
    saveDialogChange(()=>createProject(format));
  }
  if(f.id==='to-article')saveDialogChange(async()=>createArticle(day));
  if(f.id==='naming' && kind)saveDialogChange(()=>saveName(kind,day));
  if(f.id==='goal-form'){
    const value=+input('#goal').value;
    popup('Daily word goal','<p>'+plural(value,'word')+'</p><button type="submit" form="goal-form" class="btn">Save goal</button>');
    saveDialogChange(async()=>{
      const day=currentDay(), change={day,value};
      try{
        if(failedGoalDialog===dialogId)await loadAll();
        await setGoal(value,day);
        confirmGoal(change);
      }catch(error){
        // A lost reply may have advanced the entry revision on disk.
        // Reconcile both parts before Close can return to the editor.
        failedGoalDialog=dialogId;
        if(!await checkGoal(change))throw error;
      }
      failedGoalDialog=undefined;
      nativeProgress(day);
      modal.close();
      tell('Daily goal saved.');
    });
  }
});
// iPhone and iPad draw the color and the handles themselves, in whole blocks.
// The marks for the Mac only broke those up.
if(!ios)setupSelectionRows();
setupFocusRings();
// A click on a button leaves the caret in the text. Without it, WebKit puts the
// next letter in the wrong place, and other browsers give it to the button.
document.addEventListener('mousedown',ev=>{
  if(ev.target instanceof Element && ev.target.closest('button') && document.activeElement===editor())ev.preventDefault();
});
// Escape and then Tab may have been meant for the text. A letter means nothing
// to a button, so the writing goes on.
dock.addEventListener('keydown',ev=>{
  if(ev.target instanceof HTMLButtonElement && [...ev.key].length===1 && !/[ ?]/.test(ev.key) && !ev.metaKey && !ev.ctrlKey && !ev.isComposing)
    editor()?.focus({preventScroll:true});
});
document.addEventListener('keydown',ev=>{
  if(!initialized||modal.open||ev.isComposing||ev.defaultPrevented)return;
  const mod=shortcutModifier(ev);
  if(ev.key==='?'&&!ev.ctrlKey&&!ev.metaKey&&!ev.altKey&&!(ev.target instanceof Element&&ev.target.closest('input,textarea,select,[contenteditable]'))){
    ev.preventDefault();popup('How to format text',formattingHelp(ios),true);return;
  }
  // WebKit goes back a page where there is nothing to delete.
  if(ev.key==='Backspace' && reading && !(ev.target instanceof Element && ev.target.closest('input,textarea')))ev.preventDefault();
  const key=ev.key.toLowerCase();
  // With no caret, WebKit would select the menus along with the text.
  if(mod && !ev.shiftKey && !ev.altKey && key==='a' && reading && writing() && !(ev.target instanceof Element && ev.target.closest('input,textarea'))){
    const at=document.getSelection()?.anchorNode, text=(at instanceof Element?at:at?.parentElement)?.closest('.chapter-copy')??editor();
    if(text){ev.preventDefault();document.getSelection()?.selectAllChildren(text);}
    return;
  }
  if(mod && !ev.shiftKey && !ev.altKey && key==='p'){
    ev.preventDefault();
    if(!locked())command('switch',$<HTMLButtonElement>('[data-action="switch"]')).catch(report);
    return;
  }
  if(mod && ev.shiftKey && !ev.altKey && key==='f'){
    ev.preventDefault();findCommand('search-all');return;
  }
  if(page!=='write')return;
  if(mod && ev.shiftKey && !ev.altKey && key==='e' && writing()){
    ev.preventDefault();
    if(!ev.repeat && !locked())command('reading',$<HTMLButtonElement>('#edit')).catch(report);
    return;
  }
  // The Option versions still work. Option changes the typed letter on a
  // Mac, so match those by position. Elsewhere Ctrl+Alt can be AltGr.
  const option=appleKeyboard() && ev.altKey && !ev.shiftKey;
  const letter=(name:string)=>mod && (option ? key===name||ev.code==='Key'+name.toUpperCase() : !ev.altKey && key===name);
  if(letter('f') || mod && !appleKeyboard() && !ev.shiftKey && !ev.altKey && key==='h'){
    ev.preventDefault();findCommand(option||key==='h'?'replace':'find');return;
  }
  if(outline && !locked() && letter('o')){
    ev.preventDefault();outline.toggle(true);return;
  }
  if(mod && outline && active && !locked()){
    const back=key==='['||key==='{', bracket=!ev.altKey && (back||key===']'||key==='}'), arrow=ev.altKey && !ev.shiftKey && key.startsWith('arrow');
    if(bracket && !ev.shiftKey || arrow && (key==='arrowdown'||key==='arrowup')){
      if(active.project.kind!=='story'){ev.preventDefault();outline.step(back||key==='arrowup'?-1:1);return;}
    }
    if(bracket || arrow){
      ev.preventDefault();
      stepChapter(back||key==='arrowleft'||key==='arrowup'?-1:1);
      return;
    }
    if(key==='enter' && !ev.shiftKey){
      ev.preventDefault();
      if(!ev.repeat && !moving && !reading && !isWhole(active.project))holdKeys(()=>chapterChange('add-chapter')).catch(report);
      return;
    }
  }
  if(ev.key==='Escape' && outline?.close()){ev.preventDefault();return;}
  if(mod && !ev.altKey && !ev.shiftKey && key==='s'){ev.preventDefault();command('save',$<HTMLButtonElement>('#save')).catch(report);}
  if(ev.key==='Escape'&&focusMode)setFocus(false);
  if(writing()&&!ev.altKey&&((ev.key==='F11'&&!ev.ctrlKey&&!ev.metaKey)||(mod&&ev.shiftKey&&ev.key==='Enter'))){
    ev.preventDefault();setFocus(!focusMode);
  }
});
// On a phone, moving to another chapter keeps the keyboard if it was up.
function openChapter(place: Options){
  if(reading && place.chapter && place.pos===undefined)place={...place,scene:true};
  // On a phone, only someone with the keyboard up can type meanwhile.
  if(glass.holdTyping)return page==='write' && !modal.open && typing()?moveTo(place):go('project',place);
  if(page!=='write' || leaving || active?.project.id!==place.id)return go('project',place);
  if(modal.open)chosenIn=dialogId;
  return moveTo(place);
}
function stepChapter(delta: number){
  if(!active || !outline)return;
  const {project,chapter}=active, dest=outline.beside(delta);
  if(dest===chapter)outline.back();
  else if(dest)(glass.holdTyping?openChapter:moveTo)({id:project.id,chapter:dest.id,scene:true}).catch(report);
  else if(project.kind==='story')tell(delta<0?'At the first scene.':'At the last scene.');
}
async function midnight(arrived=false){
  // Yesterday's page stays for as long as someone reads it.
  if(!initialized || reading && !arrived && !active && writing())return;
  if(currentDay()===today){
    // Landing or the next midnight can change just the local date.
    if(page==='write' && !!document.querySelector('#held-day')!==(!active && date===today && today>iso()))showHeldDay();
    return;
  }
  while(operation){
    if(!await operation || currentDay()===today || modal.open)return;
  }
  if(locked() || modal.open || midSentence(currentDay()))return;
  const owner=dialogId, start=route;
  const ready=await finishWriting();
  if(currentDay()===today || modal.open || locked() || dialogId!==owner || route!==start || pendingPop)return;
  if(unplaced)return speechIssue();
  if(!ready)return saveIssue();
  if(dirty())return;
  const wasCurrent=date===today;
  updateDay();
  insights?.updateDay(today);
  previousInput=0;
  nativeProgress(today);
  if(wasCurrent){
    date=today;month=today.slice(0,7);
    if(page==='write'){
      if(active && writer){
        writer.entry=entryFor(date);
        beginEdit(writer.entry,entries);
        updateDays();updateCount();
      }
      else showPage('today');
      tell('It’s a new day.');
    }
  }else if(page==='write')calendar();
}
// From a widget.
async function openFromWidget(where: WidgetPage,id: string){
  if(where==='manuscript')return openLastManuscript();
  if(where==='idea'){
    await openTodayFromReminder();
    const idea=PROMPTS.find(p=>String(p.id)===id);
    if(!idea || modal.open || !writer || active || date!==today)return;
    pinned=idea.text;
    drawPrompt();
    // Above a long day, and after the page has gone to the cursor at its end.
    // It stays in sight when the keyboard comes back, until the writer does something.
    const seen=showingIdea=new AbortController(), done=()=>{seen.abort();if(showingIdea===seen)showingIdea=undefined;};
    for(const type of ['pointerdown','touchstart','keydown','beforeinput'])document.addEventListener(type,done,{capture:true,passive:true,signal:seen.signal});
    requestAnimationFrame(showIdea);
    return;
  }
  // The first opening of a day shows Today, unless the writer asked for this.
  remember('opened',currentDay());
  while(settling)await settling;
  await finishing;
  await midnight(true);
  if(!modal.open && page!==where)await go(where);
}
async function openLastManuscript(){
  const book=latestManuscript();
  if(!book)return openTodayFromReminder();
  // The first opening of a day shows Today, unless the writer asked for this.
  remember('opened',currentDay());
  while(settling)await settling;
  await finishing;
  await midnight(true);
  if(modal.open)return;
  if(!reading && writer && active?.project.id===book.id && currentWriter(writer)){
    if(typing())writer.editor.focus({preventScroll:true});
    return;
  }
  await go('project',{id:book.id,mode:'write'});
}
async function openTodayFromReminder(){
  while(settling)await settling;
  await finishing;
  await midnight(true);
  // AppKit has already brought the window forward. Keep unfinished forms
  // and the current daily editor's selection, dictation and undo history.
  if(modal.open)return;
  if(!reading && writer && !active && date===today && currentWriter(writer)){
    if(typing())writer.editor.focus({preventScroll:true});
    return;
  }
  await go('today',{mode:'write'});
}
// ---- What other devices wrote, once sync.ts has put it into the documents.
function lineAt(){
  // The line at the caret, or else the first one he can read.
  const ed=writer?.editor;
  if(ed && !reading && document.activeElement===ed){
    const {top,bottom}=ed.caretRect();
    if(bottom>0 && top<innerHeight)return {top,find:()=>ed.caretRect().top};
  }
  const lines=()=>[...main.querySelectorAll<HTMLElement>('.ln,.prose>*')], all=lines();
  const index=all.findIndex(line=>line.getBoundingClientRect().bottom>90 && line.textContent.trim()), line=all[index];
  if(!line)return;
  const text=line.textContent, before=all.slice(0,index).filter(l=>l.textContent===text).length, {top}=line.getBoundingClientRect();
  return {top,find:()=>{
    const same=lines().filter(l=>l.textContent===text);
    return (same[before]??same.at(-1))?.getBoundingClientRect().top;
  }};
}
const showMerged: PageSide['show']=(changes,order,{message,gone})=>{
  knowBadges(changes.badges,today);
  for(const id of [...changes.days.keys(),...changes.chapters.keys(),...changes.gone])histories.delete(id);
  const line=page==='write' && scrollY>0?lineAt():undefined;
  if(page==='write' && writer){
    const ed=writer.editor, place=active;
    if(place && !place.project.chapters.includes(place.chapter)){
      // Deleted on another device. The one before it is the nearest.
      const at=order.indexOf(place.chapter.id), left=order.slice(0,at).findLast(id=>place.project.chapters.some(c=>c.id===id));
      showPage('project',{id:place.project.id,chapter:left??place.project.chapters[0]?.id},route);
      if(gone)openWasDeleted(gone.name,gone.title,gone.from);
      return;
    }
    const text=target().text.replace(/\r\n?/g,'\n');
    if(ed.value!==text){
      const {selectionStart:start,selectionEnd:end,value}=ed;
      ed.value=text;
      ed.setSelectionRange(samePlace(value,text,start),samePlace(value,text,end));
      closeFind();
    }
    if(place && (changes.books.has(place.project.id) || place.project.chapters.some(c=>changes.chapters.has(c.id)))){
      const pin=document.querySelector('#pinned');
      const names=()=>ed.setChapters(otherChapters(place),prepareManuscript(place.project,place.chapter));
      // Never touch the line while a word is being composed in it.
      if(ed.composition)void ed.composition.then(()=>{if(writer?.editor===ed && active===place)names();});
      else names();
      $('.heading-wrap button').textContent=place.project.title;
      document.title=place.project.title+' · Wordhoard';
      outline?.dispose();
      showBook(ed,pin?[pin]:[]);
      if(book)outline=setupOutline(ed,place.project,place.chapter,book,chapterLinks);
      chapterLinks();
    }else if(!place && changes.days.has(date)){
      const title=entryFor(date).title||fullDate(date);
      $('.day-top h1 button').textContent=title;
      document.title=title+' · Wordhoard';
    }
    fitEditor();
  }else if(page==='write' && changes.days.has(date))showPage('day',{date,scroll:scrollY},route);
  else if(page==='library' && !document.querySelector('#library-search')?.contains(document.activeElement)){
    const top=scrollY;
    showLibrary(top);
    scrollTo(0,top);
  }
  else if(page==='badges')renderBadges(main,entries,projects,today,flushBadges);
  else if(page==='settings' && document.activeElement?.id!=='goal'){
    const field=document.querySelector<HTMLInputElement>('#goal');
    if(field)field.value=String(goal);
  }
  if(page==='write')calendar();
  updateDays();updateCount();
  // Words from the Mac count for the reminder too, whatever page is open here.
  // iOS may stop the app right after this, so the widgets can't wait.
  nativeProgress(today);
  widgetProgress();
  const top=line?.find();
  if(line && top!==undefined && top!==line.top)scrollBy(0,top-line.top);
  drawLine();
  if(message)tell(message,5000);
};
// ---- What the writer decides about it. Each one is an ordinary edit.
function documentNamed(name: string){
  const [kind,key='']=name.split('.');
  if(kind==='day')return {date:key};
  for(const book of projects.values()){
    const chapter=book.chapters.find(c=>c.id===key);
    if(kind==='chapter' && chapter)return {book,chapter};
  }
}
function openNamed(name: string){
  const found=documentNamed(name);
  if(!found)return;
  const {date:day,book,chapter}=found;
  (day?go('day',{date:day}):go('project',{id:book?.id,chapter:chapter?.id})).catch(report);
}
function choosePair(name: string,pair: Pair,choice: Choice){
  return saveDialogChange(async()=>{
    const found=documentNamed(name), now=Date.now();
    if(!found)return;
    const day=found.date??currentDay(), activity=structuredClone(entryFor(day)), project=found.book && structuredClone(found.book);
    const chapter=project?.chapters.find(c=>c.id===found.chapter?.id), before=(chapter??activity).text;
    const text=chosenText(before,pair,choice), list=pairsOf(name);
    let start=0,end=before.length;
    while(start<text.length && before[start]===text[start])start++;
    while(end>start && before.length-end<text.length-start && before[end-1]===text[text.length-before.length+end-1])end--;
    beginEdit(activity,entries);
    if(text!==before){
      const cut={start,end};
      if(project && chapter)recordManuscriptEdit(activity,project,chapter,text,now,'deleteContentBackward',null,0,cut);
      else recordEdit(activity,text,now,0,'deleteContentBackward',null,cut);
    }else choosePairs(name,list.filter(p=>p.id!==pair.id));
    const pos=Math.min(start,text.length), route: Route=project && chapter?{where:'project',options:{id:project.id,chapter:chapter.id,pos},keepPrevious:true}:
      {where:'day',options:{date:day,pos},keepPrevious:true};
    try{await (project && chapter?saveChange(project,route,activity,[chapter.id]):saveChange(activity,route));}
    catch(error){
      if(!unsaved())choosePairs(name,list);
      throw error;
    }
    void chosen(name,pair);
  });
}
function restoreCopy(name: string,copy: Kept){
  return saveDialogChange(async()=>{
    const [kind,key='']=name.split('.'), {title='',text,origins,ids}=structuredClone(copy);
    if(kind==='day'){
      const page={...structuredClone(entryFor(key)),title:keptTitle({text,title},entries.get(key))};
      beginEdit(page,entries);
      restoreEntry(page,text,Date.now(),origins,ids,projects.values());
      return saveChange(page,{where:'day',options:{date:key},replacement:true});
    }
    const book=projects.get(copy.book??'');
    if(!book)throw Error('This manuscript isn’t here any more. You can still save the text.');
    const list=structuredClone(book.chapters), old=list.find(c=>c.id===key);
    const chapter: Chapter={...old??newChapter(),id:key,title:keptTitle({text,title},old),text,origins,...(old?{}:{frozen:copy.frozen??0}),...(ids && {ids}),...(copy.sources && {sources:structuredClone(copy.sources)})};
    if(!ids)delete chapter.ids;
    if(!copy.sources)delete chapter.sources;
    delete chapter.tokens;
    // A deleted chapter comes back at the end, where it moves nothing else.
    if(old)list[list.indexOf(old)]=chapter;else list.push(chapter);
    const restored=structuredClone(book), activity=structuredClone(entryFor(currentDay()));
    beginEdit(activity,entries);
    restoreChapters(activity,restored,list);
    return saveChange(restored,{where:'project',options:{id:book.id,chapter:key},replacement:true},activity,[key]);
  });
}
// Quit waits for dictation and any dialog transaction, including a goal change.
window.wordhoard={flush:async()=>{
  if(ios){
    // iOS allows a few seconds. Keep what is there before waiting for a word
    // that is still being composed.
    keepDraftNow();
    if(writer?.editor.composition)await flush();
    if(initialized)widgetProgress();
  }
  do{
    while(settling)await settling;
    while(operation)if(!await operation)return false;
    if(locked())return false;
    // A rejected structural retry leaves the original chapter intact.
    // Only a live draft, conflict or unplaced speech still needs recovery.
    await finishWriting();
    // An unfinished paragraph counts for the goal only now.
    if(initialized)widgetProgress();
    if(dirty() || unplaced)return false;
    try{await flushBadges?.();}catch{return false;}
  }while(operation || dirty() || writer?.editor.composition);
  return !locked() && !promptsPending() && held.empty && !(modal.open && failedGoalDialog===dialogId);
}};
const pages=['today','write','library','stats','badges','settings'] as const;
// The app can ask for a page before the journal has opened.
let asked: (()=>void) | undefined;
function whenOpen(run: ()=>void){if(initialized)run();else asked=run;}
if(host.can.sync)Object.assign(window.wordhoard,{merge});
if(ios)Object.assign(window.wordhoard,{
  command(name: unknown){
    if(!initialized || !isCommand(name))return;
    runCommand(name,{
      editor(){
        // Until the next chapter opens, the last one is still here.
        if(!writer || !currentWriter(writer) || changingChapter() || locked() || writer.editor.readOnly || writer.editor.composition)return;
        startWriting(writer.editor);
        return writer.editor;
      },
      run:action=>{
        if(!locked() && (page==='write' || action==='today' || action==='switch') && (action!=='focus' || writing()))
          command(action,document.createElement('button')).catch(report);
      },
      step:delta=>{if(!locked())stepChapter(delta);},
      dismiss,
    });
    updateState();
  },
  go(name: unknown){
    const where=pages.find(known=>known===name);
    if(where)whenOpen(()=>go(where).catch(report));
  },
  open(place: unknown){
    if(!isRecord(place))return;
    const {day,project,chapter,pos}=place;
    whenOpen(()=>{
      const at=typeof pos==='number'?pos:undefined;
      if(typeof project==='string')openChapter({id:project,chapter:typeof chapter==='string'?chapter:undefined,pos:at}).catch(report);
      else if(typeof day==='string' && /^\d{4}-\d{2}-\d{2}$/.test(day))go('day',{date:day}).catch(report);
    });
  },
});
const updateState=reportState(()=>{
  const ed=editor(), {past,future}=ed && !ed.readOnly && !changingChapter()?ed.history():{past:[],future:[]}, styles=ed?.styles??[], entry=entries.get(today);
  return {page,title:page==='write'?active?.project.title??(entries.get(date)?.title||fullDate(date)):page.charAt(0).toUpperCase()+page.slice(1),
    words:dailyCount(entry),goal:entry?.goal??goal,count:prefs.count,editing:document.activeElement===ed && !!ed && !reading || document.activeElement?.id==='held-text',
    canUndo:past.length>0,canRedo:future.length>0,bold:styles.includes('**'),italic:styles.includes('*'),
    dialog:modal.open || !!document.querySelector('dialog.outline:modal')};
});
let opening=false, newLink=false, elsewhere=false, installed=false;
function openedElsewhere(){
  // A late reply must never interrupt a writer who already started here.
  if(navigation || previousInput || dirty() || modal.open || writer?.editor.composition)return;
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
  const retry=document.querySelector<HTMLButtonElement>('[data-action="reopen"]');
  if(retry){retry.disabled=true;retry.textContent='Opening…';}
  // Only one startup may publish its reads or install the editor and listeners.
  // If the link changes during a read, repeat the whole read with the new key.
  do{
    newLink=false;
    try{await loadAll();}
    catch(error){
      if(newLink)continue;
      opening=false;
      if(elsewhere)return;
      const fileError=error instanceof SaveError && error.status===500;
      const reason=inApp || fileError?'Wordhoard couldn’t read the writing saved on '+journalDevice()+'.':
        error instanceof SaveError && error.status===403?'Open this journal with the latest launch link.':
        'Wordhoard couldn’t reach your writing on '+journalDevice()+'.';
      main.innerHTML=recovery('Couldn’t open your writing',reason,'reopen',
        fileError && (inApp || error.lasting)?error.message:
        inApp?'If this keeps happening, '+(ios?'close':'quit')+' Wordhoard and reopen it.':
        fileError?'Check that your journal folder is private and you have permission to read and write it. Then try again.':freshLink);
      main.focus();
      return;
    }
  }while(newLink);
  opening=false;
  if(elsewhere)return;
  today=writingToday(entries);
  for(const entry of entries.values())if(entry.date<today)void finishDay(entry).catch(report);
  if(!installed)install();
  if(ios)openLastPage();
  else showPage('today');
  initialized=true;
  $('#mast').hidden=false;
  if(ios){
    // Never keep the page waiting for them.
    findDraftFiles().then(showUnsaved).catch(()=>{});
    const run=asked;asked=undefined;
    run?.();
  }else if(drafts().length)tell('You have an unsaved draft in Settings.',7000);
}
// The first time the app is opened in a writing day it shows Today. After
// that it returns to where the writer was.
function firstOpening(){
  if(read('opened')===today)return false;
  remember('opened',today);
  return true;
}
function openLastPage(){
  const last=read('last-page');
  if(firstOpening() || !isRecord(last))return showPage('today');
  if(last.where==='project' && typeof last.id==='string' && projects.get(last.id)?.chapters.length)
    return showPage('project',{id:last.id,chapter:typeof last.chapter==='string'?last.chapter:undefined});
  if(last.where==='day' && typeof last.date==='string' && last.date<today && hasEntry(entries.get(last.date)))return showPage('day',{date:last.date});
  const where=pages.find(name=>name===last.where);
  showPage(where && where!=='write'?where:'today');
}
async function returned(){
  if(!initialized || document.hidden)return;
  await midnight(true);
  // Unfinished forms and drafts that can't be saved stay on screen.
  if(document.hidden || modal.open || locked() || !firstOpening())return;
  if(reading || page!=='write' || active || date!==today)await go('today',{mode:'write'});
}
function install(){
  installed=true;
  if(ios){
    root.dataset.idiom=host.idiom;
    document.addEventListener('visibilitychange',()=>returned().then(offerSync).catch(report));
    watchKeyboard(()=>{
      fitEditor();clearCaret();
      // A badge may have waited for the keyboard to close.
      window.dispatchEvent(new Event('savestate'));
    });
    let width=window.innerWidth, turned: ReturnType<typeof setTimeout> | undefined;
    window.addEventListener('resize',()=>{
      clearCaret();
      if(window.innerWidth===width)return;
      width=window.innerWidth;
      // When the device turns, every line breaks elsewhere, and iOS moves the
      // page once more after this. In a long chapter that can be far from the caret.
      // A slow phone with iOS 26 does it later. Once a finger is down, nothing moves.
      clearTimeout(turned);
      turned=setTimeout(()=>{clearCaret(true);turned=setTimeout(()=>clearCaret(true),1000);},400);
    });
    window.addEventListener('pointerdown',()=>clearTimeout(turned),{capture:true,passive:true});
    const composed=(text: string)=>keepComposed(text,date,active?chapterName(active.project,active.chapter):'');
    main.addEventListener('compositionupdate',event=>{if(event.target===writer?.editor)composed(event.data);});
    main.addEventListener('compositionend',()=>{
      // The editor has the word by now. Let its own draft hold it first.
      keepDraftNow();
      composed('');
    });
    // iOS only sends taps from places that listen for them.
    main.addEventListener('click',()=>{});
    $('[data-action="switch"]').title='Open another day or chapter';
    $('#save').title='Save now';
  }else if(!appleKeyboard()){
    $('[data-action="switch"]').title='Open another day or chapter (Ctrl+P)';
    $('#save').title='Save now (Ctrl+S)';
  }
  installClipboard();
  tool=setupTools({getTotal:day=>dailyCount(entries.get(day)),setPrompt:text=>{pinned=text;drawPrompt();}});
  $('#tools').insertAdjacentHTML('beforeend',ib('focus','maximize',wording.focus));
  $('#tools').insertAdjacentHTML('afterbegin',btn('reading','Edit','pencil','text-btn','id="edit"'));
  setupNative(()=>openTodayFromReminder().catch(report),speechTarget,()=>{
    if(!modal.open && page!=='settings')go('settings').catch(report);
  },findCommand,(where,id)=>openFromWidget(where,id).catch(report));
  window.history.scrollRestoration='manual';
  flushBadges=watchBadges(()=>({entries,projects,today:currentDay()}),()=>go('badges'),widgetBadges);
  requestAnimationFrame(()=>requestAnimationFrame(()=>void prepareHistory()));
  startSync(host,{
    writing(){
      if(!writer || !currentWriter(writer))return;
      const {editor,entry,manuscript}=writer;
      return {editor,entry,project:manuscript?.project??null,chapter:manuscript?.chapter??null};
    },
    busy:()=>!initialized || modal.open || locked() || !!finishing || !!settling || moving>0 || holding>0 || !held.empty || !!unplaced || !!pendingPop ||
      !!unsaved()?.staged || dictating() || sprinting() || !!writer && !currentWriter(writer),
    settle(){finishBlock();return flush();},
    show:showMerged,
  });
  startSyncUI({
    open:()=>initialized && page==='write'?{today,entry:entryFor(date),project:active?.project??null,chapter:active?.chapter??null}:undefined,
    // Nobody is writing in a window that isn't in front, or while reading.
    busy:()=>modal.open || holding>0 || !!writer?.editor.composition || !reading && document.hasFocus() && document.activeElement===writer?.editor,
    // Not on the first day, when there is hardly anything to sync yet.
    fresh:()=>initialized && page==='write' && !active && date===today && [...entries.values()].some(e=>e.date<today && hasEntry(e)) && !!writer && !document.hidden && !modal.open && !locked() && !previousInput && !dirty() &&
      !root.dataset.keyboard && document.activeElement!==writer?.editor && !document.querySelector('#unsaved'),
    still(change){
      const line=lineAt();
      change();
      const top=line?.find();
      if(line && top!==undefined && top!==line.top)scrollBy(0,top-line.top);
    },
    go:openNamed,
    settings:()=>{go('settings').then(()=>document.querySelector('#sync')?.scrollIntoView(),report);},
    choose:choosePair,
    restore:restoreCopy,
  });
  setInterval(midnight,5000);
  window.addEventListener('focus',()=>midnight());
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
if(!inApp)listenForLaunch(()=>!elsewhere && (
  !!document.querySelector('[data-action="reopen"]') || dirty() || !!checkingGoal || !!refreshNeeded
),openedElsewhere);
init();
