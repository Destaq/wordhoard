import { unitOf } from './scenes.ts'
import type { Editor } from './editor.ts'
import type { Chapter, Project } from './types.ts'
import { $, escape, icon, modal, popup, tell } from './ui.ts'
import { host } from './host.ts'
import { asTyped, leaveWriting, returnToWriting } from './glass.ts'
import { number, plural } from './journal.ts'
import { searchText } from './search-text.ts'
import { clearMatch, markMatches, readerRange } from './highlight.ts'
import { chapterError } from './transfer.ts'
import { appleKeyboard } from './shortcuts.ts'
import { context } from './search-all.ts'
import { curlText, marksFor, quoteStyle } from './quotes.ts'
import { findMatches, manuscriptChanges, quoteChanges, replacementEdit, type ChapterChanges, type FindOptions, type Match } from './find-text.ts'

interface Replacement { matches: readonly Match[], replacement?: string }
export interface Actions {
  replace(text: string, caret: number, current: () => boolean, plan: Replacement): Promise<void>
  replaceBook(changes: Map<string, string>, current: () => boolean, plan: ReadonlyMap<string, Replacement>): void
  chapterName(project: Project, chapter: Chapter): string
  found?(pos: number): void
}
interface Writer { editor: Editor, project?: Project, actions: Actions }
export interface ReaderDraft { article: HTMLElement, view: ReturnType<typeof searchText> }
type Reveal = (start?: number, end?: number, draft?: ReaderDraft) => void

export function previewReplacement(project: Project, actions: Actions, query: string, replacement: string, options: FindOptions) {
  const changes = manuscriptChanges(project, query, replacement, options)
  if (!changes.length) return popup('Replace in manuscript', '<p>No changes in this manuscript.</p>')
  preview('Replace in manuscript', count => plural(count, 'change'), actions, changes, project, undefined, replacement)
}

// One kind of quotes in the whole manuscript, or in the open journal entry.
export const quoteCommand = () => quoteStyle() === 'straight' ? 'Change curly quotes to straight' : 'Change straight quotes to curly'
export function previewQuotes(editor: Editor, project: Project | undefined, actions: Actions) {
  const title = quoteCommand(), straight = quoteStyle() === 'straight', texts = project?.chapters.map(c => c.text) ?? [editor.value]
  const changes = quoteChanges(project ?? {chapters:[{id:'', title:'', text:editor.value}]})
  const [old, other] = straight ? ['curly', 'straight'] : ['straight', 'curly']
  if (!changes.length) return popup(title, `<p>There are no ${old} quotes or apostrophes to change in this ${project ? 'manuscript' : 'entry'}.</p>`)
  // Show the marks of the language the text is in.
  const typed = '"It\'s late"', curly = straight ? '“It’s late”' : curlText(typed, '', '', marksFor(texts)), [from, to] = straight ? [curly, typed] : [typed, curly]
  preview(title, count => (count === 1 ? '1 quote or apostrophe' : number(count) + ' quotes and apostrophes') + ' will change', actions, changes, project, editor, undefined,
    `<p>${old === 'curly' ? 'Curly' : 'Straight'} quotes and apostrophes will become ${other}.<br>${escape(from)} → ${escape(to)}</p>`)
}

function preview(title: string, summary: (count: number) => string, actions: Actions, changes: ChapterChanges[],
    project?: Project, editor?: Editor, replacement?: string, before = '') {
  const count = changes.reduce((n, c) => n + c.matches.length, 0)
  const drafts = project?.chapters.map(({id, text}) => ({id, text})) ?? [], draft = editor?.value
  const size = 50
  let start = 0
  popup(title, `${before}
    <p>${summary(count)}${project ? ` in ${plural(changes.length, unitOf(project))} of “${escape(project.title)}”. You can undo this in Version history` : editor ? '. You can undo this' : ''}.</p>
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
      html += (project ? '<h3>' + escape(actions.chapterName(project, chapter)) + '</h3>' : '') + '<ol start="' + (a + 1) + '">'
      for (const found of matches.slice(a, b)) {
        const {before, match, after} = context(visible, found), next = found.replacement ?? replacement
        html += '<li>' + escape(before) + '<del>' + escape(match) + '</del>' +
          (next ? ' → <ins>' + escape(next) + '</ins>' : '') + escape(after) + '</li>'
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
    if (project ? (project.chapters.length !== drafts.length ||
        project.chapters.some((c, i) => c.id !== drafts[i]?.id || c.text !== drafts[i]?.text)) : editor?.value !== draft) {
      $('#change-status').textContent = 'The ' + (project ? 'manuscript' : 'entry') + ' changed. Close this preview and open a new one.'
      return false
    }
    return true
  }
  $('#changes-apply').onclick = () => {
    if (!current()) return
    const [first] = changes
    if (!project && editor && first) {
      return void actions.replace(first.text, editor.selectionStart, current, {matches:first.matches, replacement}).then(() => {
        if (editor.value !== first.text || !list.isConnected) return
        modal.close()
        editor.focus()
      })
    }
    const plan = new Map(changes.map(c => [c.chapter.id, {matches:c.matches, replacement}]))
    actions.replaceBook(new Map(changes.map(c => [c.chapter.id, c.text])), current, plan)
  }
  render()
  list.focus()
}

// The words and options in the open Find bar.
export const findQuery = () => current?.query()
// The words selected on the page, as the reader sees them.
export function selectedProse({selectionStart: start, selectionEnd: end}: Editor, view: ReturnType<typeof searchText>, limit = 4096) {
  if (end <= start || end - start > limit) return ''
  const text = view.text.slice(view.visibleOffset(start), view.visibleOffset(end))
  return text.includes('\n') ? '' : text
}

let current: {focus(replacing: boolean): void, query(): FindOptions & {query: string}, refreshPast?: () => void, dispose(): void} | undefined
export function closeFind() {
  current?.dispose()
  current = undefined
  clearMatch()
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

const atBottom = ({top, bottom}: DOMRect) => top > window.innerHeight - bottom
// Where a bar at the bottom starts to cover the text.
export function findEdge() {
  const box = document.querySelector('#document-find')?.getBoundingClientRect()
  return box && atBottom(box) ? box.top : window.innerHeight
}
function show(source: string, reveal: Reveal, replacing: boolean, writer?: Writer, drafts?: () => ReaderDraft[]) {
  // A word can still be in another scene of the same page.
  const none = writer?.project && writer.project.chapters.length > 1 ? 'None in this ' + unitOf(writer.project) : 'No matches'
  const editor = writer?.editor, whole = writer?.project ? 'manuscript' : 'journal'
  leaveWriting()
  const bar = document.createElement('section')
  bar.id = 'document-find'
  bar.setAttribute('role', 'search')
  bar.setAttribute('aria-label', 'Find in this document')
  // An iPhone or iPad shows one row, with the rest behind a button.
  const compact = host.platform === 'ios'
  bar.innerHTML = `<div class="find-term">
      <input id="find-query" aria-label="Find" placeholder="Find" autocomplete="off" spellcheck="false" maxlength="4096"${asTyped}>
      <span id="find-count" role="status"></span>
      <button type="button" class="ib" id="find-prev" aria-label="Previous match" title="Previous match (Shift + Enter)">${icon('arrow-up')}</button>
      <button type="button" class="ib" id="find-next" aria-label="Next match" title="Next match (Enter)">${icon('arrow-down')}</button>
      ${compact ? `<button type="button" class="ib" id="find-toggle" aria-label="${editor ? 'Replace and options' : 'Options'}">${icon('chevron-down')}</button>` : ''}
    </div>
    <div class="find-options">
      <label><input type="checkbox" id="find-case">Match case</label>
      <label><input type="checkbox" id="find-word">Whole word</label>
      <span><button type="button" class="text-btn" id="find-all" data-action="search-all" title="Search the whole ${whole}${compact ? '' : ` (${appleKeyboard() ? '⌘' : 'Ctrl'} Shift F)`}">Search ${whole}</button>
      ${compact ? '' : `<button type="button" class="text-btn" id="find-toggle" aria-controls="find-replace" ${editor ? '' : 'hidden'}>Replace ${icon('chevron-down')}</button>`}</span>
    </div>
    <button type="button" class="ib" id="find-close" aria-label="Close find" title="Close find (Esc)">${icon('x')}</button>
    <div id="find-replace" hidden>
      <input id="find-with" aria-label="Replace with" placeholder="Replace with" autocomplete="off" spellcheck="false"${asTyped}>
      <button type="button" class="btn" id="replace-one">Replace</button>
      <button type="button" class="btn" id="replace-all">Replace all</button>
      <button type="button" class="text-btn" id="replace-book" ${writer?.project ? '' : 'hidden'}>Preview in manuscript…</button>
    </div>`
  const target = editor ?? $('#main > .prose')
  target.before(bar)
  // However the bar leaves the page, the search and its mark end with it.
  const watcher = new MutationObserver(() => { if (!bar.isConnected) closeFind() })
  for (let el = bar.parentElement; el; el = el.parentElement) watcher.observe(el, {childList:true})
  const input = (id: string) => $<HTMLInputElement>(id, bar)
  const button = (id: string) => $<HTMLButtonElement>(id, bar)
  const query = input('#find-query'), replacement = input('#find-with')
  const prev = button('#find-prev'), next = button('#find-next'), toggle = button('#find-toggle')
  const one = button('#replace-one'), all = button('#replace-all'), book = button('#replace-book')
  const panel = $('#find-replace', bar)
  const options = () => ({caseSensitive:input('#find-case').checked, wholeWord:input('#find-word').checked})
  let view = searchText(source, editor?.definitions)
  let matches: (Match & {draft?: ReaderDraft})[] = [], index = 0, saving = false, timer: number | undefined
  // Whether the writer has gone back to the text since the last search.
  let writing = false

  // The page may already have a newer text than the matches.
  const marks = markMatches(target)
  const markable = editor ? () => editor.value === source : () => true
  function rangeAt(i: number) {
    const match = matches[i]
    if (!match || !markable()) return
    if (editor) return editor.rangeAt(match.start, match.end)
    const draft = match.draft ?? {article:target, view}
    return readerRange(draft.article, draft.view.text, match.from, match.to)
  }

  function display(scroll = true) {
    const match = matches[index]
    marks.step(index)
    $('#find-count', bar).textContent = match ? number(index + 1) + ' of ' + number(matches.length) : query.value ? none : ''
    prev.disabled = next.disabled = one.disabled = all.disabled = !match || saving
    book.disabled = !query.value || saving
    reveal(match?.start, match?.end, match?.draft ?? (editor ? undefined : {article:target, view}))
    if (scroll) writing = false
    if (editor && match && scroll) {
      const rect = editor.caretRect(match.start)
      const box = bar.getBoundingClientRect()
      // On a phone the bar sits just above the keyboard.
      if (atBottom(box)) {
        const top = (document.querySelector('.project-top')?.getBoundingClientRect().bottom ?? 0) + 10, bottom = box.top - 12
        if (rect.top < top || rect.bottom > bottom) window.scrollBy(0, (rect.top + rect.bottom - top - bottom) / 2)
        return
      }
      const top = box.bottom + 10, bottom = window.innerHeight - $('#dock').offsetHeight - 12
      if (rect.top < top || rect.bottom > bottom) window.scrollBy(0, rect.top - (bar.offsetHeight + bottom) / 2)
      writer?.actions.found?.(match.start)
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
    marks.show(matches.length, rangeAt)
    display(scroll)
  }
  function move(delta: number) {
    if (!matches.length || saving) return
    index = (index + delta + matches.length) % matches.length
    display()
  }
  function toggleReplace(show: boolean) {
    panel.hidden = !show || compact && !editor
    if (compact) $('.find-options', bar).hidden = !show
    toggle.setAttribute('aria-expanded', String(show))
  }
  function focus(show: boolean) {
    toggleReplace(show || toggle.getAttribute('aria-expanded') === 'true')
    syncView()
    const selection = editor && selectedProse(editor, view, query.maxLength)
    if (selection) query.value = selection
    query.focus()
    query.select()
    refresh()
  }
  // The keyboard moves a phone's bar up over the page. The Mac's stays put.
  // A closing keyboard covers nothing, and a writer who has gone back to the
  // text needs to see that line instead.
  let width = window.innerWidth, height = window.innerHeight
  function resized() {
    if (!bar.isConnected) return window.removeEventListener('resize', resized)
    const less = window.innerHeight < height || window.innerWidth !== width
    width = window.innerWidth
    height = window.innerHeight
    if (less && bar.contains(document.activeElement) && atBottom(bar.getBoundingClientRect())) display()
  }
  function dismiss() {
    const match = !writing && matches[index]
    const fallback = target.hidden ? drafts?.()[0]?.article : target
    const destination = matches[index]?.draft?.article ?? fallback ?? target
    closeFind()
    if (!editor) destination.tabIndex = -1
    // Go on writing after the word found. Selected, it would still look marked
    // and the next key would replace it. WebKit scrolls to the caret it finds
    // on focus, so put it there first.
    if (editor && match && editor.value === source) editor.setSelectionRange(match.end)
    if (editor) returnToWriting(editor)
    else destination.focus({preventScroll:true})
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
    marks.hold()
    $('#find-count', bar).textContent = ''
    prev.disabled = next.disabled = one.disabled = all.disabled = true
    clearTimeout(timer)
    if (saving) return
    timer = window.setTimeout(() => refresh(false), 180)
  }
  function wrote() { writing = true }
  function escapeKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing || modal.open || document.querySelector('.outline:modal')) return
    e.preventDefault()
    e.stopPropagation()
    dismiss()
  }
  document.addEventListener('keydown', escapeKey, true)
  editor?.addEventListener('focus', wrote)
  editor?.addEventListener('input', edited)
  window.addEventListener('resize', resized)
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
    try { previewReplacement(writer.project, writer.actions, query.value, replacement.value, options()) }
    catch (error) { tell(error instanceof Error ? error.message : 'Couldn’t preview these changes.') }
  }
  bar.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing || (e.target !== query && e.target !== replacement)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.target === replacement) void replace(false)
    else move(e.shiftKey ? -1 : 1)
  }
  current = {focus, query:() => ({query:query.value, ...options()}), refreshPast:drafts ? refresh : undefined, dispose() {
    clearTimeout(timer)
    watcher.disconnect()
    marks.clear()
    document.removeEventListener('keydown', escapeKey, true)
    editor?.removeEventListener('input', edited)
    editor?.removeEventListener('focus', wrote)
    reveal()
    bar.remove()
  }}
  focus(replacing)
}
