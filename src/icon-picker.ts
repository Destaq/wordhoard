import { asTyped } from './glass.ts'
import { choices, combine, findIcons, meant, nearIcons, vocabulary } from './icon-search.ts'
import { closeness } from './native.ts'
import { knownIcon, standardIcon } from './project-look.ts'
import type { Project } from './types.ts'
import { $, escape as esc, icon, modal, popup } from './ui.ts'

const pause = 250
// As many as fit on one screen. The first ones fit best.
const most = 30

export function chooseIcon(project: Project) {
  const current = project.icon !== undefined && knownIcon(project.icon) ? project.icon : '', standard = standardIcon(project)
  const labels = new Map(choices.map(c => [c.name, c.label]))
  const tile = (name: string) => {
    const label = esc(name ? labels.get(name) : 'Standard')
    return `<button type="button" tabindex="-1" data-action="set-icon" data-icon="${name}" aria-label="${label}" title="${label}" aria-pressed="${name === current}">${icon(name || standard)}</button>`
  }
  const grid = (label: string, names: string[]) => `<div class="icon-grid" role="group" aria-label="${esc(label)}">${names.map(tile).join('')}</div>`
  const names = new Map<string, string[]>()
  for (const {group, name} of choices) names.set(group, [...names.get(group) ?? (names.size ? [] : ['']), name])
  const groups = [...names].map(([group, names]) => `<h3>${esc(group)}</h3>` + grid(group, names)).join('')
  // On a phone or a tablet the keyboard would cover half the icons.
  const typing = !matchMedia('(pointer:coarse)').matches
  popup('Choose icon', `<div id="icon-picker"><label class="search">${icon('search')}<input id="icon-query" type="search" aria-label="Search icons"
      autocomplete="off" spellcheck="false" maxlength="60" placeholder="Search by name or theme"${asTyped}${typing ? ' autofocus' : ''}></label>
    <div id="icon-list">${groups}</div><p class="quiet" id="icon-count" role="status"></p></div>`)
  const field = $<HTMLInputElement>('#icon-query', modal), list = $('#icon-list', modal), count = $('#icon-count', modal)
  const tiles = () => [...list.querySelectorAll<HTMLButtonElement>('.icon-grid button')]
  let timer: number | undefined

  // Tab reaches one icon. The arrow keys move on from there.
  function ready() {
    const all = tiles()
    const start = all.find(b => b.getAttribute('aria-pressed') === 'true') ?? all[0]
    if (start) start.tabIndex = 0
    return start
  }
  function tell(total: number) {
    count.textContent = total ? total + (total === 1 ? ' icon' : ' icons') : 'No matching icons.'
  }
  function show(names: string[], searching = false) {
    list.innerHTML = names.length ? grid('Results', names.slice(0, most)) : `<p class="hint">${searching ? 'Searching…' : 'No matching icons.'}</p>`
    list.scrollTop = 0
    if (searching) count.textContent = ''
    else tell(tiles().length)
    ready()
  }
  function all() {
    list.innerHTML = groups
    count.textContent = ''
    const start = ready()
    // Only the list scrolls. The window and its search stay in place.
    if (start) list.scrollTop = start.offsetTop - list.offsetTop - (list.clientHeight - start.offsetHeight) / 2
  }
  field.oninput = () => {
    clearTimeout(timer)
    const query = field.value, text = meant(query)
    if (!query.trim()) return all()
    const found = findIcons(query), ask = text && found.sure.length < 6 ? closeness : undefined
    // While the app looks up a word of its own, a guess could be far off.
    show(ask ? found.sure : combine(found, null), !!ask && !found.sure.length)
    if (ask) timer = setTimeout(async () => {
      const near = await ask(text, vocabulary)
      // The writer went on typing, or closed the window.
      if (!field.isConnected || field.value !== query) return
      const names = combine(found, near && nearIcons(near))
      if (!found.sure.length) return show(names)
      // Add to the icons already there. The writer may be on one of them.
      $('.icon-grid', list).insertAdjacentHTML('beforeend', names.slice(found.sure.length).map(tile).join(''))
      tell(names.length)
    }, pause)
  }
  field.onkeydown = ev => {
    if (ev.isComposing) return
    if (ev.key === 'Enter') {
      ev.preventDefault()
      // The keyboard on the screen covers most of the icons. Show them first.
      if (document.documentElement.dataset.keyboard) field.blur()
      else if (field.value.trim()) tiles()[0]?.click()
    } else if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      const start = tiles().find(b => b.tabIndex === 0)
      start?.focus()
    }
  }
  list.onkeydown = ev => {
    if (!(ev.target instanceof HTMLElement) || ev.metaKey || ev.ctrlKey || ev.altKey) return
    const next = move(tiles(), ev.target, ev.key)
    if (next === undefined) return
    ev.preventDefault()
    if (!next) return ev.key === 'ArrowUp' ? field.focus() : undefined
    ev.target.tabIndex = -1
    next.tabIndex = 0
    next.focus({preventScroll:true})
    next.scrollIntoView({block:'nearest'})
  }
  // Escape clears the search first, then closes the window.
  $('#icon-picker', modal).onkeydown = ev => {
    if (ev.key !== 'Escape' || ev.isComposing || !field.value) return
    ev.preventDefault()
    field.value = ''
    field.oninput?.(new InputEvent('input'))
    field.focus()
  }
  all()
}

// The icon an arrow key leads to, null at an edge and undefined for other keys.
function move(tiles: HTMLElement[], from: HTMLElement, key: string) {
  const at = tiles.indexOf(from)
  if (key === 'ArrowLeft' || key === 'ArrowRight') return tiles[at + (key === 'ArrowLeft' ? -1 : 1)] ?? null
  if (key === 'Home') return tiles[0]
  if (key === 'End') return tiles.at(-1)
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return
  const down = key === 'ArrowDown', {left, top} = from.getBoundingClientRect(), row = {top, tile:from, off:Infinity}
  for (let i = at; ; i += down ? 1 : -1) {
    const tile = tiles[i]
    if (!tile) break
    const box = tile.getBoundingClientRect()
    if (Math.abs(box.top - top) < 2) continue
    if (row.tile !== from && Math.abs(box.top - row.top) >= 2) break
    const off = Math.abs(box.left - left)
    if (off < row.off) Object.assign(row, {top:box.top, tile, off})
  }
  return row.tile === from ? null : row.tile
}
