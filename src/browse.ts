import type { Entry, Entries } from './types.ts'
import { dailyCount, metGoal, shift, hasEntry, monthTitle, fullDate, plural, number } from './journal.ts'
import { bodyText } from './prose.ts'
import { escape as esc, icon, btn } from './ui.ts'

// The reader never edits a past day. Loading a backup replaces the Entry
// objects, which also invalidates these totals for the next visit.
const past = new WeakMap<Entry,{count:number, met:boolean}>()
// The badge worker already counts every day at startup. Seed only the
// immutable entries from that snapshot, even if a save or import intervened.
export function cacheHistory(entries: Entry[], today: string, daily: ReadonlyMap<string,number>) {
  for (const e of entries) if (e.date < today) {
    const count = daily.get(e.date) ?? 0
    past.set(e, {count, met:metGoal(e, count)})
  }
}
function totals(e: Entry, today: string) {
  const cached = e.date < today && past.get(e)
  if (cached) return cached
  const count = dailyCount(e), row = {count, met:metGoal(e, count)}
  if (e.date < today) past.set(e, row)
  return row
}

export function writingDays(entries: Entries, today: string) {
  let total = 0, month = 0, streak = 0
  const goals = new Set<string>()
  for (const e of entries.values()) {
    if (e.date > today) continue
    const {count, met} = totals(e, today)
    if (met) goals.add(e.date)
    if (met || count) {
      total++
      if (e.date.startsWith(today.slice(0, 7))) month++
    }
  }
  let day = goals.has(today) ? today : shift(today, -1)
  while (goals.has(day)) { streak++; day = shift(day, -1) }
  return {total, month, streak}
}

export function onThisDay(entries: Entries, today: string) {
  const prior = [...entries.values()].filter(e => e.date < today && (e.text.trim() || e.title || e.projectWords))
  const anniversary = String(Number(today.slice(0, 4)) - 1).padStart(4, '0') + today.slice(4)
  const suffix = prior.some(e => e.date <= anniversary) ? today.slice(4) : today.slice(7)
  return prior.filter(e => e.date.endsWith(suffix)).sort((a, b) => b.date.localeCompare(a.date))
}

export function progress(entries: Entries, today: string, journal: boolean) {
  const {total, month, streak} = writingDays(entries, today)
  const day = 'Day ' + number(total), run = number(streak) + '-day streak'
  const parts = streak > 1 ? [run, day] : streak ? [day, run] : [day]
  const link = journal && onThisDay(entries, today).length ? btn('memories', 'On this day', 'history', 'text-btn') : ''
  return `<span><strong>${parts[0]}</strong>${parts[1] ? ' · ' + parts[1] : ''} · ${plural(month, 'day')} this month</span>${link}`
}

export function entryRows(days: Entry[], today: string) {
  return days.map(e => {
    const {count, met} = totals(e, today)
    const date = fullDate(e.date), excerpt = bodyText(e.text).trim().slice(0, 155)
    return `<button class="row" data-action="date" data-day="${e.date}">
      ${icon(met ? 'circle-check' : 'notebook-text')}<span><strong>${esc(e.title || date)}</strong>
      <small>${e.title ? esc(date) + ' · ' : ''}${esc(excerpt) || (e.projectWords ? 'Manuscript writing' : 'Revision day')}</small></span>
      <span class="meta">${plural(count, 'word')}</span>${icon('chevron-right')}</button>`
  }).join('')
}

export function journalMonths(entries: Entries, today: string) {
  const months = new Map<string,{days:Entry[], written:number, words:number}>()
  for (const e of [...entries.values()].filter(hasEntry).sort((a,b) => b.date.localeCompare(a.date))) {
    const key = e.date.slice(0, 7)
    const group = months.get(key) ?? {days:[], written:0, words:0}
    const {count, met} = totals(e, today)
    group.words += count
    if (count || met) group.written++
    group.days.push(e)
    months.set(key, group)
  }
  return months
}

// Expand just one month at a time so years of journal pages remain scannable.
export function browseJournal(box: HTMLElement, entries: Entries, today: string, selected: string, remember: (month:string)=>void) {
  const months = journalMonths(entries, today)
  if (!months.size) return false
  let year = '', html = ''
  const current = months.has(selected) ? selected : months.keys().next().value
  for (const [key, {days, written, words}] of months) {
    if (!key.startsWith(year) || !year) {
      year = key.slice(0, 4)
      html += `<h2 class="browse-year">${year}</h2>`
    }
    html += `<details class="browse-month" name="journal" data-month="${key}" ${current === key ? 'open' : ''}>
      <summary><span>${monthTitle(key).slice(0,-5)}</span><small>${plural(words, 'word')} · ${plural(written, 'day')} written</small>${icon('chevron-down')}</summary>
      <div>${current === key ? entryRows(days, today) : ''}</div></details>`
  }
  box.innerHTML = html
  for (const panel of box.querySelectorAll<HTMLDetailsElement>('details')) {
    panel.addEventListener('toggle', () => {
      if (!panel.open || !panel.isConnected) return
      const key = panel.dataset.month ?? '', list = panel.querySelector('div')
      if (list && !list.childElementCount) list.innerHTML = entryRows(months.get(key)?.days ?? [], today)
      remember(key)
    })
  }
  return true
}
