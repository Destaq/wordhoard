import type { Chapter, Project } from './types.ts'

// Escape literal search input. Original offsets remain usable as textarea
// selection indices across Unicode case mappings and curly apostrophes.
function searchFor(query:string){
  return query?new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/['’]/g,"['’]"),'iu'):null;
}
function chapterHits(project:Project,search:RegExp|null,name:(project:Project,chapter:Chapter)=>string){
  if(!search)return [];
  const matches=[];
  for(const chapter of project.chapters){
    const pos=chapter.text.search(search);
    if(pos>=0||search.test(name(project,chapter)))matches.push({chapter,pos});
  }
  return matches;
}
function highlight(text:string,search:RegExp|null,escape:(text:string)=>string,short=false){
  const found=search?.exec(text);
  if(!found)return escape(short?text.slice(0,155):text);
  const start=short?Math.max(0,found.index-24):0;
  const end=found.index+found[0].length;
  return (start?'…':'')+escape(text.slice(start,found.index))+
    '<mark>'+escape(found[0])+'</mark>'+escape(text.slice(end,short?end+120:undefined));
}

export {searchFor,chapterHits,highlight};
