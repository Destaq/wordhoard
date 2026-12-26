import {calendarLabel,dateOf,daysInMonth,number,pad,plural} from './journal.ts';
import {host,saves} from './host.ts';
import {$,download,escape as esc,icon,modal,popup,read,remember,startOfWeek,weekdays} from './ui.ts';
import type {Badge, BadgeStats} from './types.ts';

interface ProfileOptions {
  name?: string
  year?: string | number
  totals: boolean
  heatmap: boolean
  badges: boolean
  manuscripts?: boolean
}

type Profile=ReturnType<typeof selectProfile>;
type Palette=ReturnType<typeof palette>;
type Illustrations=Map<number,HTMLCanvasElement>;

const levels=[0,1,250,750,1500];
const monthName=calendarLabel('en-US',{month:'short'});
function calendar(daily:ReadonlyMap<string,number>,year:string|number){
  const start=startOfWeek();
  const months=Array.from({length:12},(_,i)=>{
    const key=year+'-'+pad(i+1), first=dateOf(key+'-01');
    const offset=(first.getDay()-start+7)%7;
    const days=Array.from({length:daysInMonth(key)},(_,j)=>{
      const date=key+'-'+pad(j+1), count=daily.get(date)||0;
      return {date,count,written:daily.has(date),level:levels.findLastIndex(n=>count>=n)};
    });
    return {name:monthName(key),offset,days};
  });
  return {year,months,legend:weekdays[start]+' first'};
}

// All three formats use the same opt-ins. No entries, chapters, excerpts or
// vocabulary lists reach the renderers, even when titles are requested.
function selectProfile(data:BadgeStats,options:ProfileOptions){
  const {today,totals,daily,badges,manuscripts}=data;
  return {
    name:options.name?.trim()||'Writing profile',
    date:dateOf(today).toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'}),
    totals:options.totals?totals:null,
    heatmap:options.heatmap?calendar(daily,options.year||today.slice(0,4)):null,
    badges:options.badges?badges.filter(b=>b.earned).map(({id,name})=>({id,name})):null,
    manuscripts:options.manuscripts?manuscripts.map(({title,words})=>({title,words})):null
  };
}

export function summary(data:BadgeStats,options:ProfileOptions){
  const {name,totals,heatmap,badges,manuscripts}=selectProfile(data,options);
  const lines=[name+' · Wordhoard'];
  if(totals){
    const {words,days,current,best,goals}=totals;
    lines.push(`${plural(words,'word')} · ${plural(days,'day')} written · ${plural(goals,'goal')} met`,
      `Current streak ${plural(current,'day')} · Best streak ${plural(best,'day')}`);
  }
  if(heatmap){
    const days=heatmap.months.flatMap(m=>m.days).filter(d=>d.written);
    lines.push(`${heatmap.year} · ${plural(days.reduce((sum,d)=>sum+d.count,0),'word')} across ${plural(days.length,'day')}`);
  }
  if(badges)lines.push(plural(badges.length,'badge')+' earned');
  if(manuscripts)for(const book of manuscripts)lines.push(book.title+' · '+plural(book.words,'word'));
  return lines.join('\n');
}

function metrics({words,days,current,best,goals}:BadgeStats['totals']):[string,number][]{
  return [['Words',words],['Days written',days],['Current streak',current],['Best streak',best],['Goals met',goals]];
}

function palette(){
  const style=getComputedStyle(document.documentElement);
  const color=(name:string)=>style.getPropertyValue('--'+name).trim();
  const heat=style.colorScheme==='dark'?['#315446','#46795f','#63a784','#93dfb4']:['#b2d9c4','#76b494','#408c69','#18583e'];
  return {paper:color('paper'),ink:color('ink'),muted:color('muted'),line:color('line'),accent:color('accent'),
    serif:color('serif'),sans:color('sans'),heat:[color('line'),...heat]};
}

// Crop once per earned badge. Missing sheets leave the badge name available.
async function illustrations(badges:Pick<Badge,'id'>[]){
  const crops:Illustrations=new Map();
  const sheets=new Set(badges.map(b=>Math.floor(b.id/16)));
  await Promise.all(Array.from(sheets,async sheet=>{
    const image=new Image();
    image.src='/collection'+(sheet?sheet+1:'')+'.webp';
    try{await image.decode();}catch{return;}
    const w=image.naturalWidth/4,h=image.naturalHeight/4;
    for(const {id} of badges){
      if(Math.floor(id/16)!==sheet)continue;
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=128;
      const context=canvas.getContext('2d');
      if(!context)continue;
      context.imageSmoothingQuality='high';
      context.drawImage(image,id%4*w,Math.floor(id%16/4)*h,w,h,0,0,128,128);
      crops.set(id,canvas);
    }
  }));
  return crops;
}

function heatmapHTML({year,months,legend:first}:ReturnType<typeof calendar>){
  const legend=levels.map((n,i)=>`<span><i class="l${i}"></i>${number(n)}${n?'+':''}</span>`).join('');
  const monthHTML=months.map(m=>{
    const cells=m.days.map(({date,count,level},i)=>{
      const label=date+' · '+plural(count,'word');
      return `<i class="l${level}" ${i?'':`style="grid-column:${m.offset+1}"`} role="img" aria-label="${label}" title="${label}"></i>`;
    }).join('');
    return `<div>${m.name}<div class="month">${cells}</div></div>`;
  }).join('');
  return `<section><h2>Daily words · ${year}</h2><div class="months">${monthHTML}</div>
    <div class="legend">${first} ${legend}</div></section>`;
}

function page({name,date,totals,heatmap,badges,manuscripts}:Profile,art:Illustrations,c:Palette){
  const stats=totals?metrics(totals).map(([label,value])=>`<div><dt>${label}</dt><dd>${number(value)}</dd></div>`).join(''):'';
  const collection=badges?.map(({id,name})=>{
    const crop=art.get(id);
    return `<li>${crop?`<img alt="" src="${crop.toDataURL()}">`:'<b aria-hidden="true">✦</b>'}${esc(name)}</li>`;
  }).join('');
  const books=manuscripts?.map(b=>`<li><span>${esc(b.title)}</span><span>${plural(b.words,'word')}</span></li>`).join('');
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<link rel="icon" href="data:,">
<title>${esc(name)} · Wordhoard</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:${c.paper};color:${c.ink};font:1rem/1.45 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:56rem;margin:auto;padding:clamp(1.25rem,6vw,4rem)}
header,.legend,.books li{display:flex;align-items:center;justify-content:space-between;gap:.6rem;flex-wrap:wrap}
header,.legend,.months,dt,.books span+span{font-size:.87rem;color:${c.muted}}
strong{letter-spacing:.14em;text-transform:uppercase;color:${c.accent}}
h1,h2,dd,.badges{font-family:Georgia,serif;letter-spacing:-.025em;line-height:1.2}
h1{font-size:clamp(2.3rem,6vw,3.7rem);margin:1.3rem 0}
h2{margin:0 0 1.35rem;font-size:1.6rem}
dl,section{border-top:1px solid ${c.line};padding-top:1.65rem;margin:1.8rem 0 0}
dl,.months,.badges{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:1.25rem}
dl{grid-template-columns:repeat(5,auto);justify-content:space-between}
dl div{display:flex;flex-direction:column-reverse;justify-content:end;gap:.25rem}
dd{font-size:clamp(1.45rem,3.7vw,2rem);color:${c.accent};margin:0;font-weight:bold}
.month{display:grid;grid-template-columns:repeat(7,1fr);gap:2px;margin-top:.45rem}
.month i{width:100%}
i{aspect-ratio:1;border-radius:2px}
${c.heat.map((color,i)=>`.l${i}{background:${color}}`).join('')}
.legend{justify-content:end;margin-top:1rem;gap:.5rem 1rem;font-size:.8rem}
.legend i{display:inline-block;width:.8rem;vertical-align:middle;margin-right:.3rem}
ul{padding:0;margin:0;list-style:none}
.badges{text-align:center;font-weight:bold}
.badges img,.badges b{display:block;width:min(100%,5rem);aspect-ratio:1;margin:0 auto .6rem}
.badges b{display:grid;place-items:center;font-size:2rem;color:${c.accent}}
.books li{padding:.4rem 0}
@media(max-width:43rem){.badges,.months{grid-template-columns:repeat(3,minmax(0,1fr))}dl{grid-template-columns:repeat(2,1fr)}.legend{justify-content:start}}
</style></head><body><main>
<header><strong>Wordhoard</strong>${date}</header>
<h1 dir="auto">${esc(name)}</h1>
${totals?`<dl>${stats}</dl>`:''}
${heatmap?heatmapHTML(heatmap):''}
${badges?`<section><h2>Earned badges · ${badges.length}</h2><ul class="badges">${collection}</ul></section>`:''}
${manuscripts?`<section><h2>Manuscripts</h2><ul class="books">${books}</ul></section>`:''}
</main></body></html>`;
}

function card({name,date,totals,heatmap,badges,manuscripts}:Profile,art:Illustrations,c:Palette){
  const canvas=document.createElement('canvas');
  const width=1200,left=72,right=width-left,span=right-left;
  const rows=Math.ceil((badges?.length||0)/6);
  canvas.width=width;
  canvas.height=246+(totals?144:0)+(heatmap?488:0)+(badges?100+rows*152:0)+(manuscripts?104+manuscripts.length*52:0);
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error(saves('Could not create the image. Try downloading a page.'));
  const text=(value:string,x:number,y:number,font:string,color=c.ink,align:CanvasTextAlign='left',max=span)=>{
    ctx.font=font;
    ctx.fillStyle=color;
    ctx.textAlign=align;
    ctx.fillText(value,x,y,max);
  };
  const line=(y:number)=>{
    ctx.fillStyle=c.line;
    ctx.fillRect(left,y,span,2);
  };
  const tile=(x:number,y:number,level:number)=>{
    ctx.fillStyle=c.heat[level]??c.line;
    ctx.beginPath();
    ctx.roundRect(x,y,18,18,3);
    ctx.fill();
  };
  ctx.fillStyle=c.paper;
  ctx.fillRect(0,0,width,canvas.height);
  ctx.strokeStyle=c.line;
  ctx.lineWidth=2;
  ctx.strokeRect(24,24,width-48,canvas.height-48);
  ctx.letterSpacing='4px';
  text('WORDHOARD',left,83,'700 22px '+c.sans,c.accent);
  ctx.letterSpacing='0px';
  text(date,right,83,'500 22px '+c.sans,c.muted,'right');
  text(name,left,168,'650 72px '+c.serif);
  let y=210;
  function heading(label:string){
    line(y);
    text(label,left,y+58,'650 38px '+c.serif);
  }
  if(totals){
    line(y);
    metrics(totals).forEach(([label,value],i)=>{
      const x=left+122+i*204;
      text(number(value),x,y+66,'650 46px '+c.serif,c.accent,'center',i?184:244);
      text(label,x,y+104,'500 22px '+c.sans,c.muted,'center');
    });
    y+=144;
  }
  if(heatmap){
    heading('Daily words · '+heatmap.year);
    heatmap.months.forEach(({name,offset,days},i)=>{
      const x=left+i%6*181,top=y+109+Math.floor(i/6)*174;
      text(name,x,top,'600 21px '+c.sans,c.muted);
      days.forEach(({level},j)=>{
        const cell=j+offset;
        tile(x+cell%7*22,top+14+Math.floor(cell/7)*22,level);
      });
    });
    text(heatmap.legend,left,y+450,'500 20px '+c.sans,c.muted);
    levels.forEach((n,i)=>{
      const x=right-510+i*102;
      tile(x,y+434,i);
      text(number(n)+(n?'+':''),x+26,y+450,'500 20px '+c.sans,c.muted);
    });
    y+=488;
  }
  if(badges){
    heading('Earned badges · '+badges.length);
    badges.forEach(({id,name},i)=>{
      const x=left+(i%6+.5)*span/6,top=y+82+Math.floor(i/6)*152;
      const crop=art.get(id);
      if(crop)ctx.drawImage(crop,x-50,top,100,100);
      else text('✦',x,top+70,'48px '+c.serif,c.accent,'center');
      text(name,x,top+126,'600 22px '+c.serif,c.ink,'center',162);
    });
    y+=100+rows*152;
  }
  if(manuscripts){
    heading('Manuscripts');
    for(const {title,words} of manuscripts){
      text(title,left,y+110,'550 28px '+c.serif,c.ink,'left',span-245);
      text(plural(words,'word'),right,y+110,'500 24px '+c.sans,c.muted,'right',225);
      y+=52;
    }
  }
  return canvas;
}

async function downloadImage(canvas:HTMLCanvasElement){
  const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!blob)throw Error(saves('Could not create the image. Try downloading a page.'));
  const link=document.createElement('a');
  link.download='wordhoard-profile.png';
  link.href=URL.createObjectURL(blob);
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export function shareProfile(data:BadgeStats){
  const years=new Set([data.today.slice(0,4)]);
  for(const day of data.daily.keys())years.add(day.slice(0,4));
  const choices=[...years].sort().reverse().map(year=>`<option>${year}</option>`).join('');
  const count=data.badges.filter(b=>b.earned).length;
  popup('Share profile',`<div class="profile">
    <label>Display name<input type="text" name="display" maxlength="60" autocomplete="off" ${host.platform==='ios'?'':'autofocus'}
      placeholder="Writing profile" value="${esc(read('profile-name',''))}"></label>
    <fieldset><legend>Include in your profile</legend>
      <label><input type="checkbox" name="totals" checked><span>Writing totals<small>Words, days, streaks and goals met</small></span></label>
      <div class="profile-year"><label><input type="checkbox" name="heatmap" checked>Daily word heatmap</label>
        <select aria-label="Heatmap year">${choices}</select></div>
      <label><input type="checkbox" name="badges" checked>Earned badges (${count})</label>
      <label><input type="checkbox" name="manuscripts"><span>Manuscript titles and word counts<small>Includes archived manuscripts</small></span></label>
    </fieldset>
    <p class="hint">${icon('lock-keyhole')} Your profile leaves out the text of your entries and manuscripts. Wordhoard won’t post it online.</p>
    <div class="profile-actions">
      <button type="button" class="btn primary" data-format="image">${icon('download')}${saves('Download image')}</button>
      <button type="button" class="btn" data-format="page">${icon('file-down')}${saves('Download page')}</button>
      <button type="button" class="text-btn" data-format="copy">${icon('copy')}Copy summary</button>
    </div>
    <div role="status"></div>
    <textarea hidden readonly aria-label="Profile summary" rows="5"></textarea>
  </div>`);
  const panel=$('.profile',modal),display=$<HTMLInputElement>('[name=display]',panel),year=$<HTMLSelectElement>('select',panel);
  const message=$('[role=status]',panel),fallback=$<HTMLTextAreaElement>('textarea',panel);
  const actions=panel.querySelectorAll<HTMLButtonElement>('[data-format]'),choicesPanel=$<HTMLFieldSetElement>('fieldset',panel);
  const checked=(name:string)=>$<HTMLInputElement>('[name='+name+']',panel).checked;
  function setBusy(busy:boolean){
    display.disabled=busy;
    choicesPanel.disabled=busy;
    for(const action of actions)action.disabled=busy;
  }
  function update(){
    year.disabled=!checked('heatmap');
    const empty=!panel.querySelector('input:checked');
    for(const button of actions)button.disabled=empty;
    message.textContent=empty?'Choose at least one item to include.':'';
    fallback.hidden=true;
    fallback.value='';
  }
  display.oninput=()=>remember('profile-name',display.value);
  panel.oninput=update;
  for(const button of actions)button.onclick=async()=>{
    const options={name:display.value,year:year.value,totals:checked('totals'),heatmap:checked('heatmap'),
      badges:checked('badges'),manuscripts:checked('manuscripts')};
    const format=button.dataset.format;
    update();
    setBusy(true);
    message.textContent='Preparing profile…';
    try{
      if(format==='copy'){
        // Use the same copy event as selected prose so a summary pasted
        // back into the editor also carries Wordhoard's clipboard type.
        fallback.value=summary(data,options);
        fallback.hidden=false;
        fallback.focus();
        fallback.select();
        try{
          if(document.activeElement!==fallback || !document.execCommand('copy'))throw Error();
          fallback.hidden=true;
          message.textContent='Summary copied.';
        }catch{
          message.textContent='Copy the selected summary below.';
        }
      }else{
        const profile=selectProfile(data,options);
        const art=await illustrations(profile.badges||[]);
        if(!panel.isConnected || !modal.open)return;
        if(format==='image'){
          await document.fonts.ready;
          await downloadImage(card(profile,art,palette()));
        }else download('wordhoard-profile.html',page(profile,art,palette()));
        message.textContent=host.platform==='ios'?'':'Download started.';
      }
    }catch{
      message.textContent='Couldn’t export your profile. Try another format.';
    }finally{
      setBusy(false);
      if(fallback.hidden && panel.isConnected && modal.open)button.focus();
    }
  };
}
