import { asTheWriterTypes, leaveWriting, returnToWriting } from './glass.ts';
import { host } from './host.ts';
import { laterDrawings } from './icon-names.ts';
import { isRecord } from './types.ts';
export function $<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error('Missing element: '+selector);
  return element;
}
export const escape = (s: unknown) => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c] ?? c);
export const icon = (name: string) => '<svg class="icon" aria-hidden="true"><use href="/'+(laterDrawings.has(name)?'manuscript-icons':'icons')+'.svg#'+name+'"/></svg>';
export const ib = (action: string, name: string, label: string, attrs='') => '<button type="button" class="ib" data-action="'+action+'" aria-label="'+escape(label)+'" title="'+escape(label)+'" '+attrs+'>'+icon(name)+'</button>';
export const btn = (action: string,label: string,name='',style='btn',attrs='') => '<button type="button" class="'+style+'" data-action="'+action+'" '+attrs+'>'+(name?icon(name):'')+escape(label)+'</button>';
export const modal = $<HTMLDialogElement>('#modal');
const ios = host.platform==='ios';
export function recovery(title: string,reason: string,retry: string,detail: string,options=''){
  const heading=retry==='reopen'||retry==='retry-badges'?'h1':'h2';
  return `<div class="recovery">
    <span class="emblem" aria-hidden="true"></span>
    <${heading}>${escape(title)}</${heading}>
    <p>${escape(reason)}</p>
    ${btn(retry,'Try again','','btn primary')}
    <p class="hint">${escape(detail)}</p>
    ${options?'<div class="actions">'+options+'</div>':''}
  </div>`;
}
export function showRecovery(content: string){
  $('#change-status').innerHTML=content;
  modal.scrollTop=0;
  modal.querySelector<HTMLElement>('.recovery .primary')?.focus();
}
export let dialogId=0;
export function popup(title: string,body: string,wide=false) {
  if(modal.dataset.saving)return;
  dialogId++;
  modal.className=wide?'wide':'';
  modal.innerHTML='<header><h2 id="modal-heading" tabindex="-1">'+escape(title)+'</h2>'+ib('close','x','Close')+'</header><div id="change-status" role="status"></div><div class="modal-body">'+body+'</div>';
  asTheWriterTypes(modal);
  // Only the initial showModal() moves focus into the dialog automatically.
  const focus=modal.querySelector<HTMLElement>('[autofocus]') ??
    (modal.open ? modal.querySelector<HTMLElement>('#modal-heading') : null);
  if (!modal.open) {leaveWriting(); modal.showModal();}
  modal.scrollTop=0;
  focus?.focus();
}
// A dialog opened by a toolbar button returns focus to that button.
// Restore the editor synchronously so even the first keystroke reaches it.
// On a phone, do so only for a writer who had the keyboard up.
export function dismiss(){
  if(modal.dataset.saving)return;
  modal.close();
  // A preview opened from Find goes back there, not into the chapter.
  if(document.activeElement?.closest('#document-find'))return;
  returnToWriting();
}
modal.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
// A thumb easily lands beside a dialog. It mustn't take a filled form with it.
const edited=()=>[...modal.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('form :is(input,textarea)')].some(field=>field.value!==field.defaultValue);
modal.addEventListener('click',e=>{
  if(e.target!==modal || modal.dataset.saving || ios && edited()) return;
  const r=modal.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dismiss();
});
let timeout: number | undefined;
export function tell(message: string,delay=3300) {
  const toast=$('#toast');
  toast.textContent=message;
  toast.classList.add('visible');
  clearTimeout(timeout);
  timeout=setTimeout(()=>toast.classList.remove('visible'),delay);
}
let spoken: number | undefined;
// Tell a screen reader about a change the page already shows. Clear it
// afterwards, or closing a dialog would repeat the old message.
export function say(message: string) {
  const line=$('#spoken');
  line.textContent=message;
  clearTimeout(spoken);
  spoken=setTimeout(()=>{line.textContent='';},3000);
}
export function download(name: string,content: string | Blob) {
  const link=document.createElement('a');
  // The importer takes any file with a NUL in it for a binary one.
  const blob=typeof content==='string'?new Blob([content.replaceAll('\0','')],{type:name.endsWith('.json')?'application/json':'text/plain;charset=utf-8'}):content;
  link.href=URL.createObjectURL(blob);
  link.download=name.replace(/[\\/:*?"<>|]+/g,'-');
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
// On an iPhone or iPad a file goes to the share sheet, which can be closed
// without saving it anywhere. Record an export only once the file has gone.
export function whenSaved(record: () => void) {
  if(!ios)return record();
  window.addEventListener('wordhoard-native',function shared(event){
    const detail: unknown=event instanceof CustomEvent?event.detail:null;
    if(!isRecord(detail) || detail.kind!=='shared')return;
    window.removeEventListener('wordhoard-native',shared);
    if(detail.done==='yes')record();
  });
}
export const art = (index: number) => '<span aria-hidden="true" class="art '+(['','second','third','fourth','fifth'][Math.floor(index/16)]||'')+'" style="background-position:'+((index%4)*100/3)+'% '+(Math.floor(index%16/4)*100/3)+'%"></span>';
export function read(key: string): unknown;
export function read(key: string, fallback: string): string;
export function read(key: string, fallback: number): number;
export function read(key: string, fallback?: string | number): unknown {
  try {
    const raw=localStorage.getItem('ink:'+key);
    if(raw===null)return fallback;
    const value: unknown=JSON.parse(raw);
    return fallback===undefined || typeof value===typeof fallback ? value : fallback;
  } catch {return fallback}
}
// Nothing was ever remembered here.
export function newPlace(){
  try {return !Object.keys(localStorage).some(key=>key.startsWith('ink:'));}
  catch {return false;}
}
export const remember=(key: string,value: unknown)=>{try {localStorage.setItem('ink:'+key,JSON.stringify(value));return true;}catch{return false;}};


export const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export function startOfWeek(){
  const day=read('weekStart',1);
  return Number.isInteger(day) && day>=0 && day<7?day:1;
}
