import { findMatches, type FindOptions, type Match } from './find-text.ts'
import { host } from './host.ts'
import { fullDate, hasEntry, number, plural } from './journal.ts'
import { bookDefinitions, type Definitions } from './references.ts'
import { isArticle } from './articles.ts'
import { chapterName, scenes, workOf, type Scene } from './scenes.ts'
import { asTyped } from './glass.ts'
import { searchText } from './search-text.ts'
import { appleKeyboard, shortcutModifier } from './shortcuts.ts'
import type { Entries, Project } from './types.ts'
import { $, escape, icon, modal, popup, tell } from './ui.ts'

// Search every scene of one manuscript, or every journal entry. Find uses
// the same matches, so both agree about case, whole words and formatting.
interface Passage { id: string, title: string, detail: string, text: string }
export interface Group { title: string, detail: string, count: number, first: number }
export interface Hit extends Match { id: string, group: Group, passage: Passage }

export function manuscriptPassages(project: Project): Passage[] {
  return project.chapters.map(c => ({id:c.id, title:chapterName(project, c), detail:'', text:c.text}))
}
export function journalPassages(entries: Entries): Passage[] {
  return [...entries.values()].filter(hasEntry).sort((a, b) => b.date.localeCompare(a.date))
    .map(({date, title, text}) => ({id:date, title:title || fullDate(date), detail:title ? fullDate(date) : '', text}))
}

// Parsing the prose is most of the work. Keep it for the next letter typed
// and for the next visit, and read again only the scenes that have changed.
interface Parsed { key: string, view: ReturnType<typeof searchText>, scenes?: Scene[] }
let parsed = new Map<string, Parsed>(), parsedFor = ''

export function searcher(scope: string, project?: Project) {
  if (parsedFor !== scope) { parsed = new Map(); parsedFor = scope }
  const cache = parsed
  let definitions: Definitions | undefined, signature = ''
  if (project) {
    definitions = bookDefinitions(project.chapters.map(c => c.text))
    signature = JSON.stringify([...definitions])
  }
  function read(passage: Passage) {
    const key = passage.text + (passage.text.includes('[') ? '\0' + signature : '')
    let found = cache.get(passage.id)
    if (found?.key !== key) {
      found = {key, view:searchText(passage.text, definitions)}
      cache.set(passage.id, found)
    }
    return found
  }
  return {
    text: (hit: Hit) => read(hit.passage).view.text,
    // Appends to one list, so a long journal can arrive in short steps.
    add(passage: Passage, query: string, options: FindOptions, hits: Hit[], groups: Group[]) {
      const item = read(passage), matches = findMatches(item.view, query, options)
      if (!matches.length) return
      const list = project ? item.scenes ??= scenes(passage.text, definitions, project.kind === 'script', isArticle(project) ? 'Section' : 'Scene') : []
      let at = -1, group: Group | undefined
      for (const match of matches) {
        let scene = Math.max(0, at)
        while ((list[scene + 1]?.start ?? Infinity) <= match.start) scene++
        if (!group || scene !== at) {
          at = scene
          const name = list.length > 1 ? list[scene]?.title ?? '' : passage.detail
          group = {title:passage.title, detail:name === passage.title ? '' : name, count:0, first:hits.length}
          groups.push(group)
        }
        group.count++
        hits.push({...match, id:passage.id, group, passage})
      }
    },
  }
}

// One line around the match, cut between words.
export function context(text: string, {from, to}: Match) {
  let before = text.slice(Math.max(0, from - 60), from), after = text.slice(to, to + 120)
  const start = before.lastIndexOf('\n'), end = after.indexOf('\n')
  if (start >= 0) before = before.slice(start + 1)
  else if (from > 60) before = '…' + before.replace(/^\S*\s+/u, '')
  if (end >= 0) after = after.slice(0, end)
  else if (to + 120 < text.length) after = after.replace(/[.,;:]?\s+\S*$/u, '') + '…'
  return {before:before.trimStart(), match:text.slice(from, to), after:after.trimEnd()}
}

const matched = (n: number) => number(n) + (n === 1 ? ' match' : ' matches')

interface Place extends FindOptions { query: string, id: string, start: number, scroll: number, limit: number }
const places = new Map<string, Place>()

interface Library {
  entries: Entries
  // The manuscript as it is now, or nothing for the journal.
  project?: () => Project | undefined
  // From Find or the words selected on the page.
  find?: FindOptions & {query: string}
  open(id: string, start: number, end: number): void
  replace?: (query: string, replacement: string, options: FindOptions) => void
}

export function openSearch({entries, project, find, open, replace}: Library) {
  const book = project?.(), scope = book?.id ?? 'journal'
  const place = places.get(scope) ?? {query:'', id:'', start:0, scroll:0, limit:60}
  places.set(scope, place)
  if (find?.query && (find.query !== place.query || !!find.caseSensitive !== !!place.caseSensitive || !!find.wholeWord !== !!place.wholeWord))
    Object.assign(place, {caseSensitive:false, wholeWord:false}, find, {id:'', start:0, scroll:0, limit:60})
  const what = book ? workOf(book) : 'journal', keys = appleKeyboard() ? '⌘' : 'Ctrl'
  popup('Search ' + what, `<div id="search-all" role="search">
    <input id="all-query" autofocus role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="all-results"
      aria-label="Search ${escape(book?.title ?? 'your journal')}" placeholder="Search ${escape(book?.title ?? 'your journal')}"
      autocomplete="off" spellcheck="false" maxlength="4096"${asTyped}>
    <div class="find-options">
      <label><input type="checkbox" id="all-case">Match case</label>
      <label><input type="checkbox" id="all-word">Whole word</label>
      <button type="button" class="text-btn" id="all-toggle" aria-controls="all-replace" aria-expanded="false" ${replace ? '' : 'hidden'}>Replace ${icon('chevron-down')}</button>
    </div>
    <div id="all-replace" hidden><input id="all-with" aria-label="Replace with" placeholder="Replace with" autocomplete="off" spellcheck="false"${asTyped}>
      <button type="button" class="btn" id="all-preview">Preview changes…</button></div>
    <p id="all-count" role="status"></p>
    <div id="all-results" role="listbox" aria-label="Matches"></div>
    ${host.platform === 'ios' ? '' : `<p class="hint">↑ ↓ to choose · Enter to open · ${keys} + Shift + F to return here</p>`}</div>`, true)
  const root = $('#search-all', modal), field = $<HTMLInputElement>('#all-query', root), box = $('#all-results', root)
  const matchCase = $<HTMLInputElement>('#all-case', root), word = $<HTMLInputElement>('#all-word', root)
  const preview = $<HTMLButtonElement>('#all-preview', root), replacement = $<HTMLInputElement>('#all-with', root)
  const status = $('#all-count', root)
  let hits: Hit[] = [], groups: Group[] = [], selected = 0, drawn = 0, timer: number | undefined
  let search: ReturnType<typeof searcher>, returning = !!place.id
  field.value = place.query
  matchCase.checked = !!place.caseSensitive
  word.checked = !!place.wholeWord

  // Draw the rows as they are reached. A common word in a long book has
  // thousands of matches, and the count above includes every one.
  function draw() {
    const end = Math.min(place.limit, hits.length)
    let html = ''
    for (const [g, {title, detail, count, first}] of groups.entries()) {
      if (first >= end) break
      html += `<div role="group" aria-labelledby="all-group-${g}"><h3 id="all-group-${g}"><span>${escape(title)}${
        detail ? ` <span class="scene">${escape(detail)}</span>` : ''}</span><small aria-label="${matched(count)}">${number(count)}</small></h3>`
      for (let i = first; i < Math.min(first + count, end); i++) {
        const hit = hits[i]
        if (!hit) break
        const {before, match, after} = context(search.text(hit), hit)
        html += `<button type="button" role="option" tabindex="-1" id="hit-${i}" data-hit="${i}" aria-selected="${i === selected}"><span>${
          escape(before)}<mark>${escape(match)}</mark>${escape(after)}</span></button>`
      }
      html += '</div>'
    }
    box.innerHTML = html
    drawn = end
    mark()
  }
  function mark() {
    if (hits.length) field.setAttribute('aria-activedescendant', 'hit-' + selected)
    else field.removeAttribute('aria-activedescendant')
  }
  function select(next: number) {
    if (!hits.length) return
    returning = false
    box.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false')
    selected = Math.max(0, Math.min(hits.length - 1, next))
    if (selected >= drawn) { place.limit = selected + 60; draw() }
    const row = $('#hit-' + selected, box), hit = hits[selected]
    row.setAttribute('aria-selected', 'true')
    // The first match brings its heading back into view with it.
    if (hit?.group.first === selected) row.parentElement?.querySelector('h3')?.scrollIntoView({block:'nearest'})
    row.scrollIntoView({block:'nearest'})
    if (hit) Object.assign(place, {id:hit.id, start:hit.start})
    mark()
  }
  function run() {
    clearTimeout(timer)
    const live = project?.(), passages = live ? manuscriptPassages(live) : project ? [] : journalPassages(entries)
    const options = {caseSensitive:place.caseSensitive, wholeWord:place.wholeWord}
    search = searcher(scope, live)
    hits = []
    groups = []
    selected = drawn = 0
    preview.disabled = !place.query
    if (!place.query) {
      status.textContent = ''
      box.replaceChildren()
      return mark()
    }
    let next = 0
    // The match opened last. It may have moved, or gone, with later edits.
    function back() {
      let at = hits.findIndex(h => h.id === place.id && h.start >= place.start)
      if (at < 0) at = hits.findLastIndex(h => h.id === place.id)
      return Math.max(0, at)
    }
    function step() {
      if (!root.isConnected) return
      const until = performance.now() + 24
      do {
        const passage = passages[next++]
        if (passage) search.add(passage, place.query, options, hits, groups)
      } while (next < passages.length && performance.now() < until)
      const finished = next >= passages.length
      if (finished && returning) {
        const {scroll} = place
        selected = back()
        place.limit = Math.max(place.limit, selected + 30)
        draw()
        box.scrollTop = scroll
        if (hits.length) $('#hit-' + selected, box).scrollIntoView({block:'nearest'})
      } else if (!returning && drawn < Math.min(place.limit, hits.length) || finished && !hits.length) draw()
      if (finished) returning = false
      status.textContent = !finished ? 'Searching…' : !hits.length ? 'No matches' :
        matched(hits.length) + ' in ' + plural(groups.length, book ? isArticle(book) ? 'section' : 'scene' : 'day')
      if (!finished) timer = window.setTimeout(step)
    }
    step()
  }
  function changed() {
    returning = false
    Object.assign(place, {query:field.value, caseSensitive:matchCase.checked, wholeWord:word.checked, id:'', start:0, scroll:0, limit:60})
    box.scrollTop = 0
    run()
  }
  function choose(index: number) {
    const hit = hits[index]
    if (!hit) return
    select(index)
    const live = project?.()
    const text = live ? live.chapters.find(c => c.id === hit.id)?.text : entries.get(hit.id)?.text
    // A match belongs to the text it was found in.
    if (text !== hit.passage.text) {
      returning = true
      run()
      return tell('The text changed. The results are up to date now.')
    }
    open(hit.id, hit.start, hit.end)
  }
  field.oninput = matchCase.onchange = word.onchange = changed
  box.onclick = ev => {
    const row = ev.target instanceof Element ? ev.target.closest<HTMLElement>('[data-hit]') : null
    if (row) choose(Number(row.dataset.hit))
  }
  box.onscroll = () => {
    place.scroll = box.scrollTop
    if (hits.length > drawn && box.scrollHeight - box.scrollTop - box.clientHeight < 200) { place.limit = drawn + 60; draw() }
  }
  const toggle = $('#all-toggle', root), panel = $('#all-replace', root)
  toggle.onclick = () => {
    panel.hidden = !panel.hidden
    toggle.setAttribute('aria-expanded', String(!panel.hidden))
    if (!panel.hidden) replacement.focus()
  }
  preview.onclick = () => {
    if (place.query) replace?.(place.query, replacement.value, {caseSensitive:place.caseSensitive, wholeWord:place.wholeWord})
  }
  root.onkeydown = ev => {
    if (ev.isComposing) return
    if (shortcutModifier(ev) && !ev.altKey && ev.key.toLowerCase() === 'f') {
      ev.preventDefault()
      field.focus()
      return field.select()
    }
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return
    const step = {ArrowDown:1, ArrowUp:-1, PageDown:10, PageUp:-10}[ev.key]
    if (step) {
      ev.preventDefault()
      select(selected + step)
    } else if (ev.key === 'Enter' && ev.target === field) {
      ev.preventDefault()
      choose(selected)
    } else if (ev.key === 'Enter' && ev.target === replacement) {
      ev.preventDefault()
      preview.click()
    }
  }
  field.select()
  run()
}
