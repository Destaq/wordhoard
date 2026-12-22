import { unitOf } from './scenes.ts'
import type { Editor } from './editor.ts'
import type { Chapter, Project } from './types.ts'
import { $, escape, icon, modal, popup, tell } from './ui.ts'
import { number, plural } from './journal.ts'
import { searchText } from './search-text.ts'
import { chapterError } from './transfer.ts'
import { findMatches, manuscriptChanges, replacementEdit, type FindOptions, type Match } from './find-text.ts'

interface Replacement { matches: readonly Match[], replacement: string }
interface Actions {
  replace(text: string, caret: number, current: () => boolean, plan: Replacement): Promise<void>
  replaceBook(changes: Map<string, string>, current: () => boolean, plan: ReadonlyMap<string, Replacement>): void
  chapterName(project: Project, chapter: Chapter): string
}
interface Writer { editor: Editor, project?: Project, actions: Actions }
export interface ReaderDraft { article: HTMLElement, view: ReturnType<typeof searchText> }
type Reveal = (start?: number, end?: number, draft?: ReaderDraft) => void

function preview(project: Project, actions: Actions, query: string, replacement: string, options: FindOptions) {
  const changes = manuscriptChanges(project, query, replacement, options)
  const count = changes.reduce((n, c) => n + c.matches.length, 0)
  if (!count) return popup('Replace in manuscript', '<p>No changes in this manuscript.</p>')
  const drafts = project.chapters.map(({id, text}) => ({id, text}))
  const term = unitOf(project)
  const size = 50
  let start = 0
  popup('Replace in manuscript', `
    <p>${plural(count, 'change')} in ${plural(changes.length, term)} of “${escape(project.title)}”. You can undo this in Version history.</p>
    <div class="actions" ${count <= size ? 'hidden' : ''}>
      <button type="button" class="btn" id="changes-prev">Previous</button>
      <span id="changes-count" role="status"></span>
      <button type="button" class="btn" id="changes-next">Next</button>
    </div>
    <div id="changes-list" aria-label="Proposed changes" role="region" tabindex="0"></div>
    <div class="actions"><button type="button" class="btn" data-action="close">Cancel</button>
      <button type="button" class="btn primary" id="changes-apply">Apply ${plural(count, 'change')}</button></div>`, true)
  const prev = $<HTMLButtonElement>('#changes-prev'), next = $<HTMLButtonElement>('#changes-next')
  const list = $('#changes-list')
  // Page the contexts, not the replacements. Even a frequent word in a long
  // novel can be reviewed in full without creating thousands of DOM nodes.
  function render() {
    const end = Math.min(start + size, count)
    let html = '', i = 0
    for (const {chapter, visible, matches} of changes) {
      const a = Math.max(0, start - i), b = Math.min(matches.length, end - i)
      i += matches.length
      if (a >= b) continue
      html += '<h3>' + escape(actions.chapterName(project, chapter)) + '</h3><ol start="' + (a + 1) + '">'
      for (const {from, to} of matches.slice(a, b)) {
        const before = visible.slice(Math.max(0, from - 55), from).split('\n').at(-1)
        const after = visible.slice(to, to + 55).split('\n')[0]
        html += '<li>' + escape(before) + '<del>' + escape(visible.slice(from, to)) + '</del>' +
          (replacement ? ' → <ins>' + escape(replacement) + '</ins>' : '') + escape(after) + '</li>'
      }
      html += '</ol>'
    }
    list.innerHTML = html
    list.scrollTop = 0
    $('#changes-count').textContent = number(start + 1) + '–' + number(end) + ' of ' + number(count)
    prev.disabled = !start
    next.disabled = end === count
  }
  prev.onclick = () => { start -= size; render(); if (prev.disabled) next.focus() }
  next.onclick = () => { start += size; render(); if (next.disabled) prev.focus() }
  function current() {
    if (!modal.open || !list.isConnected) return false
    if (project.chapters.length !== drafts.length ||
        project.chapters.some((c, i) => c.id !== drafts[i]?.id || c.text !== drafts[i]?.text)) {
      $('#change-status').textContent = 'The manuscript changed. Close this preview and open a new one.'
      return false
    }
    return true
  }
  $('#changes-apply').onclick = () => {
    if (!current()) return
    const plan = new Map(changes.map(c => [c.chapter.id, {matches:c.matches, replacement}]))
    actions.replaceBook(new Map(changes.map(c => [c.chapter.id, c.text])), current, plan)
  }
  render()
  list.focus()
}

let current: {focus(replacing: boolean): void, refreshPast?: () => void, dispose(): void} | undefined
export function closeFind() {
  current?.dispose()
  current = undefined
}
export function openFind(editor: Editor, project: Project | undefined, replacing: boolean, actions: Actions) {
  if (current) return current.focus(replacing)
  show(editor.value, editor.highlight, replacing, {editor, project, actions})
}
export function refreshPastFind() {
  current?.refreshPast?.()
}
export function openPastFind(source: string, reveal: Reveal, drafts?: () => ReaderDraft[]) {
  if (current) return current.focus(false)
  show(source, reveal, false, undefined, drafts)
}

function show(source: string, reveal: Reveal, replacing: boolean, writer?: Writer, drafts?: () => ReaderDraft[]) {
  const editor = writer?.editor
  const bar = document.createElement('section')
  bar.id = 'document-find'
  bar.setAttribute('role', 'search')
  bar.setAttribute('aria-label', 'Find in this document')
  bar.innerHTML = `<div class="find-term">
      <input id="find-query" aria-label="Find" placeholder="Find" autocomplete="off" spellcheck="false" maxlength="4096">
      <span id="find-count" role="status"></span>
      <button type="button" class="ib" id="find-prev" aria-label="Previous match" title="Previous match (Shift + Enter)">${icon('arrow-up')}</button>
      <button type="button" class="ib" id="find-next" aria-label="Next match" title="Next match (Enter)">${icon('arrow-down')}</button>
    </div>
    <div class="find-options">
      <label><input type="checkbox" id="find-case">Match case</label>
      <label><input type="checkbox" id="find-word">Whole word</label>
      <button type="button" class="text-btn" id="find-toggle" aria-controls="find-replace" ${editor ? '' : 'hidden'}>Replace ${icon('chevron-down')}</button>
    </div>
    <button type="button" class="ib" id="find-close" aria-label="Close find" title="Close find (Esc)">${icon('x')}</button>
    <div id="find-replace" hidden>
      <input id="find-with" aria-label="Replace with" placeholder="Replace with" autocomplete="off" spellcheck="false">
      <button type="button" class="btn" id="replace-one">Replace</button>
      <button type="button" class="btn" id="replace-all">Replace all</button>
      <button type="button" class="text-btn" id="replace-book" ${writer?.project ? '' : 'hidden'}>Preview in manuscript…</button>
    </div>`
  const target = editor ?? $('#main > .prose')
  target.before(bar)
  const input = (id: string) => $<HTMLInputElement>(id, bar)
  const button = (id: string) => $<HTMLButtonElement>(id, bar)
  const query = input('#find-query'), replacement = input('#find-with')
  const prev = button('#find-prev'), next = button('#find-next'), toggle = button('#find-toggle')
  const one = button('#replace-one'), all = button('#replace-all'), book = button('#replace-book')
  const panel = $('#find-replace', bar)
  const options = () => ({caseSensitive:input('#find-case').checked, wholeWord:input('#find-word').checked})
  let view = searchText(source, editor?.definitions)
  let matches: (Match & {draft?: ReaderDraft})[] = [], index = 0, saving = false, timer: number | undefined

  function display(scroll = true) {
    const match = matches[index]
    $('#find-count', bar).textContent = match ? number(index + 1) + ' of ' + number(matches.length) : query.value ? 'No matches' : ''
    prev.disabled = next.disabled = one.disabled = all.disabled = !match || saving
    book.disabled = !query.value || saving
    reveal(match?.start, match?.end, match?.draft ?? (editor ? undefined : {article:target, view}))
    if (editor && match && scroll) {
      const rect = editor.caretRect(match.start)
      const top = bar.getBoundingClientRect().bottom + 10, bottom = window.innerHeight - $('#dock').offsetHeight - 12
      if (rect.top < top || rect.bottom > bottom) window.scrollBy(0, rect.top - (bar.offsetHeight + bottom) / 2)
    }
  }
  function syncView() {
    if (editor && source !== editor.value) {
      source = editor.value
      view = searchText(source, editor.definitions)
    }
  }
  function refresh(scroll = true, at = editor?.selectionStart ?? 0) {
    clearTimeout(timer)
    syncView()
    const settings = options()
    matches = findMatches(view, query.value, settings)
    // Keep each draft's Markdown definitions and offsets local to its article.
    if (drafts && query.value) {
      const expanded = drafts().flatMap(draft =>
        findMatches(draft.view, query.value, settings).map(match => ({...match, draft})))
      matches = [...expanded, ...matches]
    }
    index = Math.max(0, matches.findIndex(m => m.start >= at))
    display(scroll)
  }
  function move(delta: number) {
    if (!matches.length || saving) return
    index = (index + delta + matches.length) % matches.length
    display()
  }
  function toggleReplace(show: boolean) {
    panel.hidden = !show
    toggle.setAttribute('aria-expanded', String(show))
  }
  function focus(show: boolean) {
    toggleReplace(show || !panel.hidden)
    syncView()
    const start = editor?.selectionStart ?? 0, end = editor?.selectionEnd ?? 0
    if (end > start && end - start <= query.maxLength) {
      const selection = view.text.slice(view.visibleOffset(start), view.visibleOffset(end))
      if (selection && !selection.includes('\n')) query.value = selection
    }
    query.focus()
    query.select()
    refresh()
  }
  function dismiss() {
    const match = bar.contains(document.activeElement) && matches[index]
    const fallback = target.hidden ? drafts?.()[0]?.article : target
    const destination = matches[index]?.draft?.article ?? fallback ?? target
    closeFind()
    if (!editor) destination.tabIndex = -1
    destination.focus({preventScroll:true})
    if (editor && match && editor.value === source) editor.setSelectionRange(match.start, match.end)
  }
  async function replace(every: boolean) {
    const match = matches[index]
    if (!writer || !editor || !match || saving || editor.readOnly) return
    if (source !== editor.value) return refresh()
    const value = replacement.value
    const edits = (every ? matches : [match]).filter(m => view.text.slice(m.from, m.to) !== value)
    if (!edits.length) return every ? tell('No changes.') : move(1)
    let resume: number | undefined
    try {
      const original = source
      const {text, caret} = replacementEdit(original, view.text, edits, value, editor.definitions)
      if (writer.project) {
        const error = chapterError(writer.project.chapters.map(c => c.id === editor.dataset.chapter ? {...c, text} : c))
        if (error) throw Error(error)
      } else if (new TextEncoder().encode(text).length > 2 * 1024 ** 2) {
        throw Error('This change would put the entry over 2 MiB.')
      }
      if (document.activeElement === one || document.activeElement === all) replacement.focus({preventScroll:true})
      saving = true
      display(false)
      // Saving the original draft may take time. Escape removes the bar,
      // and changing the query or editing the document retires this match.
      await writer.actions.replace(text, caret, () => bar.isConnected && matches[index] === match &&
        editor.value === original && replacement.value === value, {matches:edits, replacement:value})
      if (editor.value === text) resume = caret
      if (bar.isConnected && editor.value === text && every) tell('Made ' + plural(edits.length, 'change') + '.')
    } catch (error) {
      tell(error instanceof Error ? error.message : 'Couldn’t replace this text.')
    } finally {
      saving = false
      if (bar.isConnected) refresh(!every, resume)
    }
  }
  function edited() {
    // A replacement changes the editor before its save settles. Escape
    // must never select the old range while that request is in flight.
    matches = []
    $('#find-count', bar).textContent = ''
    prev.disabled = next.disabled = one.disabled = all.disabled = true
    clearTimeout(timer)
    if (saving) return
    timer = window.setTimeout(() => refresh(false), 180)
  }
  function escapeKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing || modal.open || document.querySelector('.outline:modal')) return
    e.preventDefault()
    e.stopPropagation()
    dismiss()
  }
  document.addEventListener('keydown', escapeKey, true)
  editor?.addEventListener('input', edited)
  query.oninput = () => refresh()
  input('#find-case').onchange = input('#find-word').onchange = () => refresh()
  prev.onclick = () => move(-1)
  next.onclick = () => move(1)
  toggle.onclick = () => {
    toggleReplace(!!panel.hidden)
    if (!panel.hidden) replacement.focus()
    display()
  }
  button('#find-close').onclick = dismiss
  one.onclick = () => replace(false)
  all.onclick = () => replace(true)
  book.onclick = () => {
    if (!writer?.project || saving || editor?.readOnly) return
    try { preview(writer.project, writer.actions, query.value, replacement.value, options()) }
    catch (error) { tell(error instanceof Error ? error.message : 'Couldn’t preview these changes.') }
  }
  bar.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing || (e.target !== query && e.target !== replacement)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.target === replacement) void replace(false)
    else move(e.shiftKey ? -1 : 1)
  }
  current = {focus, refreshPast:drafts ? refresh : undefined, dispose() {
    clearTimeout(timer)
    document.removeEventListener('keydown', escapeKey, true)
    editor?.removeEventListener('input', edited)
    reveal()
    bar.remove()
  }}
  focus(replacing)
}
