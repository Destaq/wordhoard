import type { Projects, Entries } from './types.ts'
import { $, escape as esc, icon, popup, modal, read, remember } from './ui.ts'
import { iso, dateOf, fullDate, hasEntry, shift } from './journal.ts'
import { chapterName } from './scenes.ts'
import { asTyped } from './glass.ts'
import { isWhole } from './articles.ts'
import { projectIcon } from './project-look.ts'
import { straighten } from './quotes.ts'

interface Destination {
  label: string
  context: string
  icon: string
  day?: string
  project?: string
  chapter?: string
  updated: number
}
function recent() {
  const list = read('recent')
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []
}
export function rememberDocument(key: string) {
  remember('recent', [key, ...recent().filter(id => id !== key)].slice(0, 50))
}
const fold = (s: string) => straighten(s.toLowerCase()).normalize('NFD').replace(/\p{M}/gu, '')
const dayRow = (day: string, title = '', updated = 0): Destination =>
  ({day, label:title || fullDate(day), context:title ? fullDate(day) : 'Journal', icon:'notebook-text', updated})

export function destinations(entries: Entries, projects: Projects, today: string) {
  const rows: Destination[] = []
  for (const e of entries.values()) {
    if (e.date <= today && (e.date === today || hasEntry(e))) rows.push(dayRow(e.date, e.title, e.updatedAt))
  }
  if (!entries.has(today)) rows.push(dayRow(today))
  for (const project of projects.values()) {
    for (const chapter of project.chapters) {
      rows.push({project:project.id, chapter:chapter.id, label:chapterName(project, chapter),
        context:(isWhole(project) ? 'Article' : project.title) + (project.archived ? ' · Archived' : ''), icon:projectIcon(project), updated:project.updatedAt})
    }
  }
  const history = recent()
  const rank = (r: Destination) => {
    const i = history.indexOf(r.day ?? r.project + '/' + r.chapter)
    return i < 0 ? Infinity : i
  }
  const sorted = rows.sort((a,b) => rank(a) - rank(b) || b.updated - a.updated)
    .map(row => ({row, text:fold([row.label, row.context === 'Journal' ? '' : row.context, row.day, row.day === today ? 'today' : ''].join(' '))}))
  return (query: string) => {
    const q = fold(query.trim()), terms = q.split(/\s+/)
    const matches = sorted.filter(({text}) => terms.every(t => text.includes(t))).map(({row}) => row)
    if (!q.startsWith('0000') && /^\d{4}-\d{2}-\d{2}$/.test(q) && q <= today && iso(dateOf(q)) === q && !matches.some(row => row.day === q))
      matches.unshift(dayRow(q))
    return matches
  }
}

export function quickSwitch(entries: Entries, projects: Projects, today: string) {
  const example = dateOf(shift(today, -2)).toLocaleDateString('en-US', {month:'long', day:'numeric'})
  popup('Open another day or chapter', `<label for="switch-query">Manuscript, chapter or journal date</label>
    <input id="switch-query" type="search" autocomplete="off" autofocus role="combobox" aria-autocomplete="list"
      aria-expanded="true" aria-controls="switch-results" placeholder="Title or date, like ${example}"${asTyped}>
    <div id="switch-results" role="listbox" aria-label="Documents"></div>
    <p class="hint" id="switch-hint" role="status"></p>`)
  const search = destinations(entries, projects, today)
  const field = $<HTMLInputElement>('#switch-query', modal), box = $('#switch-results', modal)
  let matches = search(''), selected = 0, limit = 40
  // Under the titles and dates, the way to the same words in the text.
  const text = () => field.value.trim(), count = () => matches.length + (text() ? 1 : 0)
  function draw() {
    box.innerHTML = matches.slice(0, limit).map((r, i) =>
      `<button type="button" role="option" tabindex="-1" aria-selected="${i === selected}" id="pick-${i}" class="row"
        ${r.day ? `data-action="date" data-day="${r.day}"` : `data-action="open" data-id="${r.project}" data-chapter="${r.chapter}"`}>
        ${icon(r.icon)}<span><strong>${esc(r.label)}</strong><small>${esc(r.context)}</small></span></button>`
    ).join('') + (text() && matches.length <= limit ? `<button type="button" role="option" tabindex="-1" aria-selected="${selected === matches.length}" id="pick-${matches.length}" class="row"
        data-action="search-text" data-query="${esc(text())}">${icon('search')}<span><strong>Search your writing for “${esc(text())}”</strong></span></button>` : '')
    $('#switch-hint', modal).textContent = matches.length ? '↑ ↓ to choose · Enter to open' : 'No matching documents.'
    if (count()) field.setAttribute('aria-activedescendant', 'pick-' + selected)
    else field.removeAttribute('aria-activedescendant')
  }
  field.oninput = () => {
    matches = search(field.value)
    selected = box.scrollTop = 0
    limit = 40
    draw()
  }
  field.onkeydown = ev => {
    if (ev.isComposing || !count()) return
    if (ev.key === 'Enter') {
      ev.preventDefault()
      box.querySelector<HTMLButtonElement>('[aria-selected=true]')?.click()
    }
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return
    ev.preventDefault()
    selected = Math.max(0, Math.min(count() - 1, selected + (ev.key === 'ArrowDown' ? 1 : -1)))
    if (selected >= limit) { limit += 40; draw() }
    box.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false')
    const row = $('#pick-' + selected, box)
    row.setAttribute('aria-selected', 'true')
    field.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView({block:'nearest'})
  }
  box.onscroll = () => {
    if (matches.length > limit && box.scrollHeight - box.scrollTop - box.clientHeight < 50) { limit += 40; draw() }
  }
  draw()
}
