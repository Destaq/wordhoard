import { asTyped } from './glass.ts'
import { host } from './host.ts'
import { hasEntry, plural } from './journal.ts'
import { libraryIndex, searchYear, type SearchDocument, type SearchResult, type Snippet } from './search.ts'
import { projectIcon } from './project-look.ts'
import { workOf } from './scenes.ts'
import type { Chapter, Entries, Project, Projects } from './types.ts'
import { $, escape as esc, icon } from './ui.ts'

export interface SearchState { query: string, scope: string, year: string, limit: number }

interface Library {
  entries: Entries
  projects: Projects
  chapterName(project: Project, chapter: Chapter): string
  search?: SearchState
  scroll?: number
  onSearch(search: SearchState): void
}

function documents({entries, projects, chapterName}: Library) {
  const docs: SearchDocument[] = []
  for (const entry of entries.values()) if (hasEntry(entry)) {
    const {date, title = '', text, updatedAt} = entry
    docs.push({date, title, text, updatedAt})
  }
  for (const project of projects.values()) for (const chapter of project.chapters) {
    const {id, archived, updatedAt} = project
    const name = chapterName(project, chapter)
    docs.push({id, archived, updatedAt, chapter:chapter.id, text:chapter.text,
      title:name === project.title ? name : project.title + ' · ' + name})
  }
  return docs
}

function highlighted({text, marks}: Snippet) {
  let html = '', at = 0
  for (const {start, end} of marks) {
    html += esc(text.slice(at, start)) + '<mark>' + esc(text.slice(start, end)) + '</mark>'
    at = end
  }
  return html + esc(text.slice(at))
}

function result({destination, heading, hits}: SearchResult, projects: Projects) {
  const journal = 'date' in destination
  const target = journal ? `data-action="date" data-day="${esc(destination.date)}"` :
    `data-action="open" data-id="${esc(destination.id)}" data-chapter="${esc(destination.chapter)}"`
  const jump = (hit?: {start: number, end: number}) => hit ? `${target} data-pos="${hit.start}" data-end="${hit.end}"` : target
  const project = journal ? undefined : projects.get(destination.id), work = project ? workOf(project) : 'manuscript'
  const kind = journal ? 'Journal' : destination.archived ? 'Archived ' + work : work === 'article' ? 'Article' : 'Manuscript'
  return `<section class="passages">
    <h2><button type="button" ${jump(hits[0])}>${icon(journal ? 'notebook-text' : project ? projectIcon(project) : 'book')}<span>${highlighted(heading)}</span>
      <small>${kind}</small></button></h2>
    ${hits.map(hit => `<button type="button" class="passage" ${jump(hit)}>
      <span>${highlighted(hit)}</span>${icon('chevron-right')}</button>`).join('')}
    </section>`
}

export function mountSearch(root: HTMLElement, browse: HTMLElement, library: Library) {
  const docs = documents(library)
  const years = new Set(docs.map(searchYear))
  if (library.search?.year) years.add(library.search.year)
  root.innerHTML = `<div class="find-row">
    <label class="search">${icon('search')}<input id="find" type="search" aria-label="Search library"
      aria-describedby="search-help" autocomplete="off" maxlength="4096" placeholder="Search all writing"${asTyped}></label>
    <div class="library-filters">
      <select id="search-scope" aria-label="Search in"><option value="">All writing</option>
        <option value="journal">Journal</option><option value="manuscripts">Manuscripts</option></select>
      <select id="search-year" aria-label="Journal year or last manuscript edit" title="Journal year or last manuscript edit">
        <option value="">All years</option>${[...years].sort().reverse().map(year => `<option>${esc(year)}</option>`).join('')}</select>
    </div></div>
    <p class="hint" id="search-help"${docs.length ? '' : ' hidden'}>Try ${host.platform === 'ios' ? '“night train”' : '"night train"'} OR station -bus.</p>
    <div id="search-summary" hidden><p role="status"></p><button type="button" class="text-btn">Clear search</button></div>
    <div id="search-results"></div>`
  const input = $<HTMLInputElement>('#find', root)
  const scope = $<HTMLSelectElement>('#search-scope', root), year = $<HTMLSelectElement>('#search-year', root)
  const summary = $('#search-summary', root), status = $('[role=status]', summary)
  const results = $('#search-results', root)
  input.value = library.search?.query ?? ''
  scope.value = library.search?.scope ?? ''
  year.value = library.search?.year ?? ''
  let limit = library.search?.limit ?? 30, scroll = library.scroll, moreFrom: number | undefined
  const index = libraryIndex(docs, page => {
    status.textContent = page.total ? plural(page.total, 'document') : 'No matches'
    results.innerHTML = page.results.map(r => result(r, library.projects)).join('')
    if (page.total > limit) {
      const more = document.createElement('button')
      more.type = 'button'
      more.className = 'btn more-results'
      more.textContent = 'Show more (' + (page.total - limit) + ' left)'
      more.onclick = () => { more.disabled = true; moreFrom = limit; limit += 30; update() }
      results.append(more)
    }
    // Back can only reach its saved position once the worker has returned
    // all previously visible pages. Only a new Show more click moves focus.
    if (scroll) window.scrollTo(0, scroll)
    if (moreFrom !== undefined) results.children[moreFrom]?.querySelector('button')?.focus()
    scroll = moreFrom = undefined
  })
  function update() {
    const query = (scope.value ? 'in:' + scope.value + ' ' : '') +
      (year.value ? 'year:' + year.value + ' ' : '') + input.value
    library.onSearch({query:input.value, scope:scope.value, year:year.value, limit})
    browse.hidden = !!query.trim()
    summary.hidden = !browse.hidden
    if (limit === 30) results.replaceChildren()
    status.textContent = browse.hidden ? 'Searching…' : ''
    index.search(query.trim(), limit)
  }
  const reset = () => { scroll = moreFrom = undefined; limit = 30; update() }
  input.oninput = scope.onchange = year.onchange = reset
  $('button', summary).onclick = () => {
    input.value = scope.value = year.value = ''
    reset()
    input.focus()
  }
  update()
  return index.dispose
}
