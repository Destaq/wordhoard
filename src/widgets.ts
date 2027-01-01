import { dayTotals } from './browse.ts'
import { host, tellHost } from './host.ts'
import { dailyCount, done, number, plural, projectSize, shift, writingToday } from './journal.ts'
import { projectIcon } from './project-look.ts'
import { entries, goal, projects } from './store.ts'
import type { Badge } from './types.ts'
import { read } from './ui.ts'
import { laterDrawings } from './icon-names.ts'

// What the widgets of an iPhone or iPad show: the day, the streak, the words of
// a year, the badges and the latest manuscript. Of the writing, only that one
// title leaves the page, and the app keeps it to itself while the lock is on.

/** What a tap opens besides today's page. */
export type WidgetPage = 'manuscript' | 'stats' | 'badges' | 'idea'
export const isWidgetPage = (kind: unknown): kind is WidgetPage => kind === 'manuscript' || kind === 'stats' || kind === 'badges' || kind === 'idea'

/** The one that "Continue" on today's page offers, or the last one changed. */
export function latestManuscript() {
  const all = [...projects.values()].filter(p => !p.archived && p.chapters.length)
  return all.find(p => p.id === read('last-book', '')) ?? all.sort((a, b) => b.updatedAt - a.updatedAt)[0]
}

// The app draws the widgets again when the writer leaves, so typing only has to
// keep them roughly up to date.
let last = '', timer: ReturnType<typeof setTimeout> | undefined
export function widgetsSoon() {
  if (host.platform === 'ios') timer ??= setTimeout(widgetProgress, 2000)
}
export function widgetProgress() {
  clearTimeout(timer)
  timer = undefined
  if (host.platform !== 'ios') return
  // Runs in the middle of a save, which matters more than any widget.
  try { send(writingToday(entries)) } catch { last = '' }
}
function send(day: string) {
  // Just after midnight the writer can still be on yesterday's page, so its
  // totals aren't final and mustn't be remembered.
  const before = (back: number) => {
    const entry = entries.get(shift(day, -back))
    return back === 1 ? {count: dailyCount(entry), met: done(entry)} : dayTotals(entry, day)
  }
  const entry = entries.get(day), year: number[] = []
  let streak = 0, days = ''
  while (before(streak + 1).met) streak++
  for (let i = 370; i; i--) {
    const {count, met} = before(i)
    year.push(count)
    if (i <= 34) days += met ? 2 : count > 0 ? 1 : 0
  }
  const message = {action: 'widget', day, words: dailyCount(entry), goal: entry?.goal ?? goal, next: goal, met: done(entry), streak, days, year,
    ...book(), ...(badges && {badges})}
  const key = JSON.stringify(message)
  if (last === key) return
  last = key
  tellHost(message)?.catch(() => { last = '' })
}

function book() {
  const latest = latestManuscript()
  if (!latest) return {}
  const {title, target} = latest, name = projectIcon(latest), picture = pictures.get(name)
  if (picture === undefined) void draw(name)
  return {book: {title: title.trim().slice(0, 200), words: projectSize(latest), ...(target?.mode === 'atLeast' && {goal: target.words}), ...(picture && {icon: picture})}}
}

// An icon as the widgets can show it: a small picture that they color themselves.
const pictures = new Map<string, string>()
async function draw(name: string) {
  pictures.set(name, '')
  try {
    const file = await fetch(`/${laterDrawings.has(name) ? 'manuscript-icons' : 'icons'}.svg`)
    const symbol = new DOMParser().parseFromString(await file.text(), 'image/svg+xml').getElementById(name)
    const context = Object.assign(document.createElement('canvas'), {width: 120, height: 120}).getContext('2d')
    if (!symbol || !context) return
    const image = new Image()
    image.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 24 24"
      fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${symbol.innerHTML}</svg>`)
    await image.decode()
    context.drawImage(image, 0, 0)
    pictures.set(name, context.canvas.toDataURL('image/png').split(',')[1] ?? '')
    widgetsSoon()
  } catch {} // The widget has a book of its own.
}

let badges: Record<string, unknown> | undefined
/** The last ones earned, and the one that is closest. */
export function widgetBadges(all: Badge[]) {
  if (host.platform !== 'ios') return
  const short = ({id, name}: Badge) => ({id, name})
  // Only the day is known. Of two from the same day, the one further down the list usually came later.
  const earned = all.filter(b => b.earned).reverse().sort((a, b) => (b.earnedOn ?? '').localeCompare(a.earnedOn ?? ''))
  const part = (b: Badge) => Math.min(1, b.value / b.limit)
  const next = all.filter(b => !b.earned).sort((a, b) => part(b) - part(a) || a.limit - b.limit || a.id - b.id)[0]
  badges = {earned: earned.slice(0, 9).map(short), count: earned.length, total: all.length, ...(next && {next: short(next), progress: part(next),
    left: `${number(next.value)} of ${next.unit === 'story' ? `${next.limit} stories` : plural(next.limit, next.unit)}`})}
  widgetProgress()
}
