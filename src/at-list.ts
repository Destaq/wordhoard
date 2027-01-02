// A small list at the caret after an @: days as they are typed, and the
// titles of manuscripts. It only ever offers. Typing on, Escape or a click
// elsewhere leave the text as typed, and a key belongs to the list only while
// a row is marked for it. So an @ that means something else, an address, a
// name or a time, behaves as if there were no list.
import { dateChoices, dateLinks, dateText, fold, startsWord, weekdayText } from './at-dates.ts'
import type { Editor } from './editor.ts'
import { isArticle } from './articles.ts'
import { manuscriptLink } from './places.ts'
import type { Project } from './types.ts'
import { escape as esc } from './ui.ts'

export interface Titled extends Partial<Pick<Project, 'kind' | 'icon'>> { id: string, title: string, archived: boolean, updatedAt: number }
interface Row { label: string, detail: string, text: string, sure?: boolean }
interface Sources { today: () => string, manuscripts: () => Iterable<Titled> }

export function atRows(typed: string, today: string, manuscripts: Iterable<Titled>): Row[] {
  const q = fold(typed).trim().replace(/\s+/g, ' ')
  // Return takes the first row only when the letters are unlikely to be
  // anything else. "@sara" at the end of a line is a name, even if a title
  // begins with Sarah, and so is "@frida" before a Friday.
  const letters = q.length > 3 && /\p{L}/u.test(q), several = letters && q.includes(' ')
  // A full date is a link already. Its Return is a new line.
  const [written] = dateLinks('@' + typed), whole = written?.end === typed.length + 1
  const rows: Row[] = dateChoices(typed, today).map(({day, name, exact}) => {
    const words = dateText(day)
    return {label:name ?? words, detail:name ? words : weekdayText(day), text:'@' + words, sure:!whole && (exact || several || letters && !!name)}
  }).filter(row => row.text !== '@' + typed)
  if (/^\s/.test(typed)) return rows
  const titles = [...manuscripts].flatMap(({id, title, archived, updatedAt, kind, icon}) => {
    const text = manuscriptLink(title, id), name = fold(title).trim().replace(/\s+/g, ' ')
    if (!text || (q ? !(' ' + name).includes(' ' + q) : archived)) return []
    return [{label:title.trim(), detail:archived ? 'Archived' : kind && isArticle({kind, icon}) ? 'Article' : 'Manuscript', text, exact:name === q, archived, updatedAt, first:name.startsWith(q)}]
  }).sort((a, b) => Number(b.exact) - Number(a.exact) || Number(a.archived) - Number(b.archived) || Number(b.first) - Number(a.first) || b.updatedAt - a.updatedAt).slice(0, q ? 6 : 4)
  // Two with one title are told apart by when they were last changed.
  const twin = (label: string) => titles.filter(row => row.label === label).length > 1
  return rows.concat(titles.map(({label, detail, text, exact, archived, updatedAt}) => ({label, text, sure:exact || several,
    detail:twin(label) ? (archived ? 'Archived, last changed ' : 'Last changed ') + new Date(updatedAt).toLocaleString('en-GB', {day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'}) : detail})))
}
// After a space or a full stop the writer has gone on.
const ended = (typed: string) => /[^\p{L}\p{N}\p{M}.]$/u.test(typed) || typed.endsWith('.') && !/^\d{1,2}\. ?\d{1,2}\.$/.test(typed)
const longest = 60

let count = 0
export function atList(ed: Editor, {today, manuscripts}: Sources) {
  // Where the @ is, and what stood between it and the caret.
  let open: {at: number, typed: string} | undefined
  let rows: Row[] = [], picked = -1, composing = false, rtl = false, over: boolean | undefined
  let box: HTMLElement | undefined
  const id = 'at-list-' + ++count

  // On a phone only the visual viewport tells when the keyboard changes.
  const moves = () => [window, window.visualViewport].flatMap(target => target ? [[target, 'scroll'], [target, 'resize']] as const : [])
  function hide() {
    if (!box) return
    box.remove()
    box = undefined
    over = undefined
    rows = []
    picked = -1
    for (const name of ['aria-activedescendant', 'aria-controls', 'aria-autocomplete']) ed.removeAttribute(name)
    for (const [target, name] of moves()) target.removeEventListener(name, place)
  }
  function close() {
    open = undefined
    document.removeEventListener('selectionchange', moved)
    hide()
  }
  function mark(next: number) {
    picked = next
    box?.querySelectorAll('[role=option]').forEach((row, i) => {
      row.setAttribute('aria-selected', String(i === picked))
      if (i === picked) row.scrollIntoView?.({block:'nearest'})
    })
    if (picked < 0) ed.removeAttribute('aria-activedescendant')
    else ed.setAttribute('aria-activedescendant', id + '-' + picked)
  }
  // Under the @, or over it where the dock or the keyboard leaves no room.
  function place() {
    const list = box?.firstElementChild
    if (!box || !open || !(list instanceof HTMLElement)) return
    const {scrollTop} = list
    list.style.maxHeight = ''
    const caret = ed.caretRect(open.at), {offsetWidth:width} = box
    let {offsetHeight:height} = box
    const view = window.visualViewport, dock = document.querySelector('#dock')?.getBoundingClientRect()
    const top = view?.offsetTop ?? 0, floor = Math.min(top + (view?.height ?? innerHeight), dock?.height ? dock.top : Infinity) - 6
    const below = caret.bottom + 6
    // Where neither side has room for all of it, it scrolls on the wider one.
    const room = Math.floor(Math.max(floor - below, caret.top - 6 - top)) - 1
    if (height > room && room > 0) {
      list.style.maxHeight = Math.max(room - (height - list.offsetHeight), 60) + 'px'
      list.scrollTop = scrollTop
      height = box.offsetHeight
    }
    const above = caret.top - 6 - height
    box.style.left = Math.max(8, Math.min(rtl ? caret.left - width : caret.left, innerWidth - width - 8)) + 'px'
    // It stays on its side while it gets shorter, and changes only if it must.
    if (over ? above < top : below + height > floor) over = above >= top
    box.style.top = (over ? above : below) + 'px'
    // Scrolled away with its line
    box.style.visibility = caret.bottom < top || caret.top > floor ? 'hidden' : ''
  }
  function show() {
    if (!box) {
      const node = document.getSelection()?.focusNode
      rtl = getComputedStyle((node instanceof Element ? node : node?.parentElement) ?? ed).direction === 'rtl'
      box = document.createElement('div')
      box.className = 'at-list'
      box.innerHTML = `<div id="${id}" role="listbox" aria-label="Link to a day or manuscript"></div><span class="quiet" role="status"></span>`
      // Focus and the caret stay in the text.
      box.addEventListener('mousedown', ev => ev.preventDefault())
      box.addEventListener('click', ev => {
        const row = ev.target instanceof Element ? ev.target.closest<HTMLElement>('[role=option]') : null
        if (row) choose(Number(row.dataset.row))
      })
      document.body.append(box)
      ed.setAttribute('aria-controls', id)
      ed.setAttribute('aria-autocomplete', 'list')
      for (const [target, name] of moves()) target.addEventListener(name, place, {passive:true})
    }
    const list = box.firstElementChild
    if (list) list.innerHTML = rows.map(({label, detail}, i) =>
      `<div role="option" id="${id}-${i}" data-row="${i}" aria-selected="false"><span dir="auto">${esc(label)}</span><small>${esc(detail)}</small></div>`).join('')
    const status = box.lastElementChild
    if (status) status.textContent = rows.length === 1 ? '1 link to choose' : rows.length + ' links to choose'
    mark(rows[0]?.sure ? 0 : -1)
    place()
  }
  function update() {
    if (!open) return
    const {selectionStart:at, selectionEnd:end, value} = ed, typed = value.slice(open.at + 1, at)
    if (at !== end || at <= open.at || value[open.at] !== '@' || ed.readOnly || typed.length > longest ||
      /^\s|\n/.test(typed) || !ed.plainAt(at)) return close()
    open.typed = typed
    // The rest of a word can follow the caret after a correction.
    rows = ended(typed) || /^[\p{L}\p{N}]/u.test(value.slice(at, at + 2)) ? [] : atRows(typed, today(), manuscripts())
    if (rows.length) show()
    else hide()
  }
  function start() {
    const {selectionStart:at, selectionEnd:end, value} = ed
    if (at !== end || value[at - 1] !== '@' || !startsWord(value.slice(Math.max(0, at - 2), at - 1))) return
    open = {at:at - 1, typed:''}
    // Only while it is open, so that a page that has gone is not kept in memory.
    document.addEventListener('selectionchange', moved)
    update()
  }
  function choose(index: number) {
    const row = rows[index], from = open
    close()
    if (!row || !from) return
    const end = from.at + 1 + from.typed.length
    if (ed.selectionEnd === end && ed.value.slice(from.at, end) === '@' + from.typed) ed.choose(from.at, end, row.text)
  }

  ed.addEventListener('input', ev => {
    if (!(ev instanceof InputEvent) || composing) return
    // Deleting back to another @ or pasting one doesn't call for a list.
    if (/^insert(Text|CompositionText)$/.test(ev.inputType) && ev.data?.endsWith('@')) { close(); start() }
    else update()
  })
  ed.addEventListener('compositionstart', () => { composing = true; hide() })
  ed.addEventListener('compositionend', ev => {
    composing = false
    if (ev.data.endsWith('@')) { close(); start() }
    else update()
  })
  ed.addEventListener('blur', close)
  // The caret went somewhere else without typing. The input event for a letter
  // can still be on its way, so look once it has been.
  const moved = () => {
    if (open && !composing) setTimeout(() => {
      if (open && !composing && (!ed.isConnected || ed.selectionStart !== ed.selectionEnd || ed.selectionEnd !== open.at + 1 + open.typed.length)) close()
    })
  }
  ed.addEventListener('keydown', ev => {
    // Safari calls the Return that ends a composition an ordinary key, except for its code.
    if (!box || ev.isComposing || ev.keyCode === 229 || composing || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return
    const act = () => { ev.preventDefault(); ev.stopImmediatePropagation() }
    if (ev.key === 'Escape') { act(); close() }
    else if (ev.key === 'ArrowDown') { act(); mark((picked + 1) % rows.length) }
    else if (ev.key === 'ArrowUp') { act(); mark((picked < 1 ? rows.length : picked) - 1) }
    else if (ev.key === 'Enter' && picked >= 0 || ev.key === 'Tab' && (picked >= 0 || open?.typed)) {
      act()
      if (!ev.repeat) choose(Math.max(0, picked))
    }
  })
}
