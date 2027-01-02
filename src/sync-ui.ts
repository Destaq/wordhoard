// What a writer sees of sync: its place in Settings, one quiet line at the top
// of a page, and a few dialogs. It never changes a page someone is writing in.
import { hash } from './hash.ts'
import { device, fromDevice, onDevice, readHost, saves, syncsWith, wording } from './host.ts'
import { fullDate, iso, number, plural } from './journal.ts'
import { linesOf, type Note } from './merge.ts'
import { nameOf, type DeviceKind, type Pair } from './records.ts'
import { isArticle, isWhole } from './articles.ts'
import { chapterName, textName } from './scenes.ts'
import { entries, pairsOf, projects, syncAnswer, syncClose, syncRead } from './store.ts'
import type { Choice } from './sync-work.ts'
import { isRecord, type Chapter, type Entry, type Project } from './types.ts'
import { $, btn, dialogId, dismiss, escape, modal, popup, read, remember, tell } from './ui.ts'

interface Counts { days: number, books: number }
interface Listed { name: string, title?: string, start?: string }
/** `there`: what iCloud holds, if it's only a few pages. */
export type Question = { kind: 'first', cloud: Counts, here: Counts, together: Counts, both?: number, kept?: boolean, there?: Listed[] } |
  { kind: 'clock', name: string, date: string, from: DeviceKind } |
  { kind: 'deleted' | 'shortened', name: string, title: string, words: number, from: DeviceKind }
/** `kept`: iCloud lost the other version, and this device kept it. */
type Stop = { name: string, why: string, kept?: boolean }
/** SPEC 11.3. A newer app can send a state this page doesn't know. */
export interface SyncStatus {
  enabled: boolean
  state: string
  waiting: number
  // Something was saved here since the app last looked.
  unsent?: boolean
  // Nobody has looked since the app was opened, or the last look failed. More may be unsent than is counted.
  unsure?: boolean
  ready: number
  notes: number
  held: Record<string, number>
  lastSent?: number
  lastReceived?: number
  question?: Question
  ahead?: { date: string, from: DeviceKind }
  later?: string
  // When what waits for a missing part goes in without it.
  until?: number
  // iCloud wants to be left alone until then.
  again?: number
  // It waits because of a file from another device.
  file?: boolean
  // Nothing in iCloud came from another device so far.
  alone?: boolean
  // The Mac's copy of the journal from before anything was sent.
  copy?: string
  rejected?: string[]
  stopped?: Stop[]
  failed?: string
  // Answers and messages can overtake each other. The higher, the newer.
  number?: number
}
/** The text of a day or a chapter, as a store keeps it. */
export type Kept = Partial<Pick<Entry & Chapter, 'origins' | 'ids' | 'sources' | 'frozen'>> & { text: string, title?: string, date?: string, id?: string, book?: string }
interface Copy { id: string, name: string, title: string, at: number, reason?: string, book?: string, start?: string, body?: Kept }

/** What only the page can do. */
export interface SyncPage {
  // The document on screen, if Write is open.
  open(): { today: string, entry: Entry, project: Project | null, chapter: Chapter | null } | undefined
  // Someone may be about to go on with a sentence.
  busy(): boolean
  // Today is on screen, and nobody has begun anything yet.
  fresh(): boolean
  // Runs a change of the layout without moving what is being read.
  still(change: () => void): void
  go(name: string): void
  settings(): void
  choose(name: string, pair: Pair, choice: Choice): void
  restore(name: string, copy: Kept): void
}
/** The button pressed to begin again. The app takes it only for the question it belongs to. */
type StartAgain = 'combine' | 'upload' | 'account' | 'place'
type Order = { do: 'status' | 'now' | 'enable' | 'disable' | 'resume' | 'choose' | 'showCopy', choice?: StartAgain }

const day = 86_400_000
let page: SyncPage | undefined, status: SyncStatus | undefined, missing = false, unread = false
// How often a status came, and the highest number one had.
let told = 0, newest = 0
// Copies stay readable after sync was turned off.
let copies: Copy[] = []

export function startSyncUI(side: SyncPage) {
  if (!readHost().can.sync || page) return
  page = side
  window.addEventListener('wordhoard-native', event => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : null
    if (!isRecord(detail) || detail.kind !== 'sync' || typeof detail.status !== 'string') return
    try { take(JSON.parse(detail.status)) } catch { /* The next one will do. */ }
  })
  // The line stays in view until someone writes, scrolls or looks for something.
  // Letting it go moves nothing.
  for (const type of ['input', 'keydown', 'pointerdown', 'wheel', 'touchmove']) window.addEventListener(type, event => {
    const line = document.querySelector('#sync-line')
    if (line && !(event.target instanceof Node && line.contains(event.target))) line.classList.add('passed')
  }, { passive: true })
  if (onIphone()) {
    for (const type of ['input', 'keydown', 'pointerdown']) window.addEventListener(type, () => { touched = true }, { passive: true, capture: true })
    // The next time the app comes to the front is a new beginning.
    document.addEventListener('visibilitychange', () => { if (document.hidden) touched = asked = false })
  }
  // Away from the window, nobody is reading. A line can come or go.
  for (const type of ['blur', 'savedrevision']) window.addEventListener(type, () => { drawLine() })
  void refresh()
}
// Nothing goes to iCloud until the writer does something.
const pausedStates = ['signedOut', 'otherAccount', 'otherPlace', 'otherLibrary', 'zoneLost', 'update', 'unsupported']

/** Whatever a store or an app sends, the page must be able to show it. */
export function readStatus(value: unknown): SyncStatus | undefined {
  if (!isRecord(value) || typeof value.enabled !== 'boolean') return
  const count = (n: unknown) => typeof n === 'number' && n > 0 ? n : 0
  const held: Record<string, number> = {}
  if (isRecord(value.held)) for (const [why, n] of Object.entries(value.held)) if (count(n)) held[why] = count(n)
  return { ...value, enabled: value.enabled, state: typeof value.state === 'string' ? value.state : 'idle', waiting: count(value.waiting),
    ready: count(value.ready), notes: count(value.notes), held }
}
function take(value: unknown) {
  const next = readStatus(value)
  if (!next) return false
  // An answer that something newer has overtaken.
  if (typeof next.number === 'number') { if (next.number < newest) return true; newest = next.number }
  told++
  const before = status
  status = next
  unread = missing = false
  // What sync replaces while Settings is open belongs in the list there too.
  if (before && before.lastReceived !== next.lastReceived && document.querySelector('#sync')) void readCopies().then(drawSettings, () => {})
  const { waiting, rejected } = next, since = read('sync-waiting', 0)
  if (!next.enabled || !waiting && !rejected?.length && next.state !== 'signedOut') { if (since) remember('sync-waiting', 0) }
  else if (!since) remember('sync-waiting', Date.now())
  // Whoever has had it on knows where it is.
  if (next.enabled) answered()
  drawSettings()
  drawLine()
  void offerSync()
  return true
}
/** Reads the store's own account, which needs no network. */
export async function refresh() {
  if (!page) return
  const before = told
  try {
    const { status: code, data } = await syncRead('status')
    // The app has said something in the meantime, and it knows more.
    if (told !== before) return
    missing = code === 404
    // The store can't know whether the app has looked since the last word was saved.
    unread = !missing && !take(isRecord(data) ? { ...data, unsure: true } : data)
  } catch { unread = true }
  if (missing || unread) drawSettings()
}

// ---- The app around the page

interface Bridge { postMessage(message: Record<string, unknown>): Promise<unknown> }
async function ask(order: Order): Promise<SyncStatus> {
  const app: Bridge | undefined = window.webkit?.messageHandlers?.wordhoard
  const reply = await app?.postMessage({ action: 'sync', ...order }), next = readStatus(reply)
  if (!next) throw Error('The app didn’t answer.')
  take(reply)
  return next
}
/** The app knows what was saved a moment ago. The store hasn't counted it yet. */
async function look() {
  try { await ask({ do: 'status' }) } catch { await refresh() }
}
async function now() {
  try { await ask({ do: 'now' }) } catch { await refresh() }
}

// ---- Names

const quoted = (title: string) => '“' + title + '”'
function parts(name: string): [kind: string, key: string] {
  const at = name.indexOf('.')
  return at < 0 ? [name, ''] : [name.slice(0, at), name.slice(at + 1)]
}
function chapterAt(id: string) {
  for (const project of projects.values()) {
    const chapter = project.chapters.find(c => c.id === id)
    if (chapter) return { project, chapter }
  }
}
/** What a writer calls this document. */
export function named(name: string, title = ''): string {
  const [kind, key] = parts(name)
  if (kind === 'day') {
    const own = entries.get(key)?.title || title, date = /^\d{4}-\d\d-\d\d$/.test(key) ? fullDate(key) : 'a page'
    return own ? `${quoted(own)} (${date})` : date
  }
  if (kind === 'chapter') {
    const found = chapterAt(key)
    if (found) return isWhole(found.project) || found.project.kind === 'story' && found.project.chapters.length === 1 ? quoted(found.project.title) :
      `${quoted(chapterName(found.project, found.chapter))} in ${quoted(found.project.title)}`
    return title ? quoted(title) : 'a chapter'
  }
  if (kind === 'book') return projects.has(key) || title ? quoted(projects.get(key)?.title ?? title) : 'a manuscript'
  if (kind === 'bookday' || kind === 'part') {
    const date = /\d{4}-\d\d-\d\d/.exec(key)?.[0], of = date ? ' for ' + fullDate(date) : ''
    if (kind === 'part') return 'the word count' + of
    return (projects.has(key.slice(11)) || title ? quoted(projects.get(key.slice(11))?.title ?? title) : 'a manuscript') + (date ? ' on ' + fullDate(date) : '')
  }
  return kind === 'goal' ? 'your daily goal' : kind === 'badges' ? 'your badges' : 'some of your writing'
}
const isText = (name: string) => /^(day|chapter)\./.test(name)
const opens = (name: string) => name.startsWith('chapter.') ? !!chapterAt(parts(name)[1]) : name.startsWith('day.') && entries.has(parts(name)[1])
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
// Dates look the same as at the top of a page: Friday, January 8th, 2027. This
// year goes without saying.
const thisYear = (date: string, today = new Date()) => date.replace(`, ${today.getFullYear()}`, '')
const dayOf = (at: number, today = new Date()) => thisYear(fullDate(iso(new Date(at))).replace(/^\w+, /, ''), today)
/** 9:14, or January 8th, 9:14 for another day. */
export function moment(at: number, today = new Date()) {
  const then = new Date(at), time = then.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return then.toDateString() === today.toDateString() ? time : dayOf(at, today) + ', ' + time
}

// ---- What to say

interface Button { action: string, label: string, primary?: boolean, data?: Record<string, string> }
interface Card { text: string[], names?: Stop[], buttons?: Button[] }
const buttons = (list: Button[] = [], close = '') => list.length || close ? `<div class="actions">${close ? btn('close', close) : ''}${
  list.map(({ action, label, primary, data = {} }) => btn(action, label, '', primary ? 'btn primary' : 'btn',
    Object.entries(data).map(([key, value]) => `data-${key}="${escape(value)}"`).join(' '))).join('')}</div>` : ''
const paragraphs = (text: string[]) => text.map(line => `<p>${escape(line)}</p>`).join('')
const changes = (n: number) => plural(n, 'change')
const isWaiting = (n: number) => changes(n) + (n === 1 ? ' is' : ' are') + ' waiting to go to iCloud'
const savedHere = () => `Your writing is saved on ${device()}`

// ---- What is on this device

const written = (entry: Entry) => entry.text.trim() !== ''
/** No page and no manuscript. A new iPhone, or one that nobody has written on. */
const nothingHere = () => !projects.size && ![...entries.values()].some(written)
const few = 8
/** Everything written here, if it's only a few pages. */
function whatIsHere(): Listed[] {
  const list = [...[...entries.values()].filter(written).map(entry => ({ name: nameOf.day(entry), start: entry.text })),
    ...[...projects.values()].map(book => ({ name: nameOf.book(book), start: '' }))]
  return list.length > few ? [] : list
}
function listed(heading: string, list: Listed[] = []) {
  const row = ({ name, title, start }: Listed) => {
    const words = firstWords(start)
    return `<li>${escape(upper(named(name, title)))}${words ? `<br><small>${escape(words)}</small>` : ''}</li>`
  }
  return list.length ? `<h3>${escape(heading)}</h3><ul class="sync-few">${list.map(row).join('')}</ul>` : ''
}
/** Sync works here, and nothing came from another device. One that has written nothing may have joined. */
const isAlone = (s: SyncStatus) => s.alone === true && s.state === 'idle'
const onIphone = () => readHost().platform === 'ios'
const hereOnly: Button = { action: 'sync-off', label: 'Turn off sync' }

/** One line on how things stand. It never says more than the store knows. */
export function statusText(s: SyncStatus): string {
  const { waiting, ready } = s, last = Math.max(s.lastSent ?? 0, s.lastReceived ?? 0)
  switch (s.state) {
    case 'syncing': return waiting ? `Syncing with iCloud. ${changes(waiting)} to go.` : 'Syncing with iCloud…'
    case 'offline': return `Wordhoard can’t reach iCloud right now. ${waiting ? `${isWaiting(waiting)}. ` : ''}${savedHere()}. Wordhoard keeps trying.`
    case 'signedOut': case 'otherAccount': case 'otherPlace': case 'otherLibrary': case 'zoneLost': case 'update': case 'unsupported': return `Sync has paused. ${savedHere()}.`
    case 'full': return `iCloud is full. ${savedHere()}.`
    case 'ask': return 'Sync needs an answer from you.'
    // Only in the app from the App Store. Two apps on one journal are one device.
    // The download sends what waits when it looks again, which it doesn't do in the background.
    case 'otherApp': return `The downloaded Wordhoard has this journal open, so this app leaves sync to it. ${waiting ?
      `${isWaiting(waiting)}. That app sends ${waiting === 1 ? 'it' : 'them'} the next time you switch to it. ` : ''}When you quit it, this app takes over.`
  }
  if (waiting) return `${isWaiting(waiting)}. ${waiting === 1 ? 'It’s' : 'They’re'} saved on ${device()}.`
  const missed = s.state === 'waiting' && s.again ? `Wordhoard couldn’t check iCloud just now. It tries again at ${moment(s.again)}.` :
    s.state === 'waiting' && !ready && last ? 'Wordhoard couldn’t check iCloud just now. It keeps trying.' : ''
  if (s.unsent) return missed ? `Your latest words are saved on ${device()}. ${missed}` : `Your latest words are saved on ${device()} and go to iCloud in a moment.`
  if (ready) return 'Writing from another device has arrived. It goes into your pages in a moment.'
  if (missed) return missed
  // An app that is just being opened looks at once.
  if (s.unsure && last) return 'Syncing with iCloud…'
  if (isAlone(s) && last && nothingHere()) return `Connected to iCloud, ${moment(last)}. There’s no Wordhoard writing in it yet.`
  const left = s.rejected?.length || s.stopped?.length || Object.keys(s.held).length
  return last ? `${left ? 'Everything else is up' : 'Up'} to date with iCloud, ${moment(last)}.` : 'Looking in iCloud for the first time…'
}

export function question(q: Question): { title: string, card: Card } {
  if (q.kind === 'first') return { title: 'Combine your writing?', card: { text: [] } }
  if (q.kind === 'clock') return { title: 'A page from the future?', card: {
    text: [`${upper(fromDevice(q.from))} sent a page dated ${fullDate(q.date)}. The date on one of your devices is probably wrong.`,
      `The page is safe on ${device()} either way.`],
    buttons: [{ action: 'sync-answer', label: 'Wait until that day', data: { key: 'wait', value: q.date } },
      { action: 'sync-answer', label: 'Add the page now', primary: true, data: { key: 'bring', value: q.date } }] } }
  const name = named(q.name, q.title), words = plural(q.words, 'word'), gone = q.kind === 'deleted'
  return { title: gone ? 'Delete it here too?' : 'Remove these words here too?', card: {
    text: [gone ? `${upper(name)} was deleted ${onDevice(q.from)}. It’s still here, with ${words}.` :
      `${words} were removed from ${name} ${onDevice(q.from)}. They’re still here.`,
      gone ? 'If you keep it, it comes back on your other devices. If you delete it, you can still read it here for 30 days.' :
        'If you keep them, they come back on your other devices. If you remove them, you can still read them here for 30 days.'],
    buttons: [{ action: 'sync-answer', label: gone ? 'Delete here too' : 'Remove here too', data: { key: q.name, value: 'take' } },
      { action: 'sync-answer', label: gone ? 'Keep it' : 'Keep the words', primary: true, data: { key: q.name, value: 'keep' } }] } }
}

/** `kept`: it had arrived from another device before iCloud lost it. */
const bothSides = (kept?: boolean) => `There’s writing ${kept ? 'from your other devices' : 'in iCloud'} and here. Nothing has been combined yet.`
/** Everything that needs the writer, the most important first. */
export function cards(s: SyncStatus): Card[] {
  const { state, question: q, waiting, held, stopped = [], rejected = [] } = s, list: Card[] = [], here = device()
  const add = (text: string[], buttons?: Button[], names?: Stop[]) => { list.push({ text, buttons, names }) }
  if (state === 'signedOut') add([`You’re signed out of iCloud on ${here}. ${waiting ? `${isWaiting(waiting)}. ` : ''}What you write is saved only here.`,
    `Open ${wording.icloud} and sign in to iCloud. Then sync goes on by itself.`],
    [{ action: 'sync-resume', label: 'Check again' }])
  if (state === 'otherAccount') add([`A different iCloud account is signed in on ${here}. Nothing has been sent to it.`,
    'You can sign in to your earlier account again and check, or choose what happens to your journal.'],
    [{ action: 'sync-resume', label: 'Check again' }, { action: 'sync-account', label: 'Use this account' }, hereOnly])
  if (state === 'otherPlace') add([`The Wordhoard you had before was for testing and used a different place in iCloud. Nothing has been sent to the new place, and your writing on ${here} hasn’t changed.`,
    nothingHere() ? `There’s no writing on ${here} yet. Connect, and the writing in the new place comes here.` : 'Before it sends anything, Wordhoard shows you what is here and asks you to confirm.'],
    [{ action: 'sync-place', label: 'Connect to the new place' }, hereOnly])
  if (state === 'otherLibrary') add([`Another device started sync again from the beginning. Your writing on ${here} hasn’t changed.`],
    [{ action: 'sync-choose', label: 'Combine again', primary: true, data: { choice: 'combine' } }, hereOnly])
  if (state === 'zoneLost') add([`Your writing is no longer in iCloud. Everything on ${here} is still here.`,
    'This happens when Wordhoard’s data is deleted in the iCloud settings, or when iCloud’s security is reset. After a reset nobody can read the old copy in iCloud, so Wordhoard deletes it before it uploads your writing again.'],
    [{ action: 'sync-choose', label: 'Upload it again', primary: true, data: { choice: 'upload' } }, hereOnly])
  if (state === 'update') add([`Another device uses a newer Wordhoard. Update Wordhoard on ${here} and sync goes on.`])
  if (state === 'unsupported') add([`iCloud won’t work with Wordhoard for this account. Your journal and manuscripts stay on ${here}, so keep a backup.`],
    [{ action: 'sync-resume', label: 'Check again' }, { action: 'backup', label: 'Full backup' }, hereOnly])
  if (state === 'full') add([`${waiting ? isWaiting(waiting) + '. ' : ''}Writing from your other devices still arrives.`,
    'Free some space in iCloud, then choose Sync now. While it’s open, Wordhoard also tries every hour.'])
  if (q) {
    if (q.kind === 'first') add([bothSides(q.kept)], [{ action: 'sync-ask', label: 'Look at both', primary: true }])
    else list.push(question(q).card)
  }
  if (isAlone(s)) add(wording.joinOther)
  // Without this one record nothing can go in or out.
  if (stopped.some(stop => stop.name === 'library')) add(['Wordhoard can’t read something it needs in iCloud, so sync has stopped for now.',
    `Your writing is saved on ${here}. Sync goes on by itself as soon as Wordhoard can read it again.`])
  const why = (reason: string) => stopped.filter(stop => stop.why === reason && stop.name !== 'library')
  const refused = why('refused').filter(stop => !stop.kept), kept = why('refused').filter(stop => stop.kept), size = why('size'), damaged = why('damaged'), unread = why('unread')
  // iCloud no longer holds what had arrived from it.
  const lost = state === 'zoneLost' || state === 'otherLibrary'
  const again = 'Wordhoard tries again each day, and when either version changes.', two = 'Wordhoard couldn’t combine the two versions of:'
  if (lost && why('refused').length) add([two, `Both are on ${here}, and neither has changed.`], [], why('refused'))
  else {
    if (refused.length) add([two, `The version here hasn’t changed, and the other is in iCloud. ${again}`], [], refused)
    if (kept.length) add([two, `Both are on ${here}, and neither has changed. ${again}`], [], kept)
  }
  if (size.length) add(['Two long versions that Wordhoard couldn’t combine:',
    'Neither has changed. Move part of the text to another page or chapter, and Wordhoard tries again.'], [], size)
  if (damaged.length) add(['Wordhoard can’t read one of the two versions of:',
    'Neither has been changed or replaced.'], [], damaged)
  if (unread.length) add([`Wordhoard can’t read ${unread.length === 1 ? 'this' : 'these'} on ${here}, so ${unread.length === 1 ? 'it isn’t' : 'they aren’t'} sent to iCloud:`,
    'Nothing has been deleted, and everything else still syncs.'], [], unread)
  if (rejected.length) add([rejected.length === 1 ? 'iCloud didn’t take this, probably because it’s too large:' : 'iCloud didn’t take these, probably because they’re too large:',
    `${rejected.length === 1 ? 'It’s' : 'They’re'} saved on ${here}, but your other devices don’t have the latest text. Make the page or chapter shorter and Wordhoard tries again.`],
    [], rejected.map(name => ({ name, why: 'rejected' })))
  const { group = 0, linked = 0 } = held, arrived = s.ready + group + linked, waits = (n: number) => `${plural(n, 'item')} ${n === 1 ? 'waits' : 'wait'} here`
  // Only a pass adds it, so without iCloud no time can be promised. Neither can one that is over.
  const until = typeof s.until === 'number' && s.until > Date.now() && ['idle', 'syncing', 'waiting', 'full'].includes(state) ? moment(s.until) : ''
  if (lost) { if (arrived) add([`${plural(arrived, 'item')} from your other devices ${arrived === 1 ? 'isn’t' : 'aren’t'} in your pages yet. ${
    arrived === 1 ? 'It’s' : 'They’re'} saved on ${here}, and Wordhoard keeps ${arrived === 1 ? 'it' : 'them'} when you ${state === 'zoneLost' ? 'upload your writing again' : 'combine again'}.`]) }
  else if (group) add([`Another device is still sending a lot of writing. ${waits(group + linked)} until all of it has arrived.`,
    ...until ? [`If the rest hasn’t come by ${until}, Wordhoard adds what is here, and removes nothing from your pages.`] : []])
  else if (linked && s.file) add([`${waits(linked)}, because iCloud and the file from your other device have different versions of the same page or chapter.`,
    until ? `Wordhoard adds what came from iCloud by ${until} at the latest, and removes nothing from your pages.` : 'Nothing has been deleted.'])
  if (!s.later && held.later) add([s.ahead ? `${upper(fromDevice(s.ahead.from))} is already on ${plainDate(s.ahead.date)}. That page waits here until the day begins.` :
    `${waits(held.later)}, because ${held.later === 1 ? 'its date hasn’t' : 'their dates haven’t'} come yet.`],
    s.ahead ? [{ action: 'sync-answer', label: 'Start that page here', data: { key: 'ahead', value: s.ahead.date } }] : [])
  if (held.format && state !== 'update') add([`${waits(held.format)} from a device with a newer Wordhoard. Update Wordhoard on ${here}, and ${held.format === 1 ? 'it goes' : 'they go'} into your pages.`])
  if (s.later) add([`A page dated ${fullDate(s.later)} waits until that day.`], [{ action: 'sync-answer', label: 'Add it now', data: { key: 'bring', value: s.later } }])
  // Text may have moved from one to the other, so they go in together.
  if (linked && !group && !s.file && !lost) add([`${plural(linked, 'more item')} from your other devices ${linked === 1 ? 'waits' : 'wait'} here too, because text may have moved between ${linked === 1 ? 'it' : 'them'} and what hasn’t arrived or can’t be added yet.`,
    ...until ? [`Wordhoard adds ${linked === 1 ? 'it' : 'them'} by ${until} at the latest.`] : []])
  return list
}

/** The one thing worth a line above the page, if there is any. */
export function pageLine(s: SyncStatus, open: ReturnType<SyncPage['open']>, time: number): { key: string, text: string, button: Button } | undefined {
  if (!s.enabled || !open) return
  const { question: q, state, waiting, rejected = [] } = s
  const look = (label = 'Look'): Button => ({ action: 'sync-look', label })
  if (q) return { key: 'ask', button: { action: 'sync-ask', label: q.kind === 'first' ? 'Look at both' : 'Look' }, text:
    q.kind === 'first' ? bothSides(q.kept) :
    q.kind === 'clock' ? `${upper(fromDevice(q.from))} sent a page dated ${fullDate(q.date)}.` :
    q.kind === 'deleted' ? `${upper(named(q.name, q.title))} was deleted ${onDevice(q.from)}. It’s still here.` :
    `${plural(q.words, 'word')} were removed from ${named(q.name, q.title)} ${onDevice(q.from)}. They’re still here.` }
  const paused: Record<string, string> = {
    otherAccount: 'Sync has paused, because a different iCloud account is signed in.',
    otherPlace: 'Sync has paused, because this version of Wordhoard uses a different place in iCloud.', otherLibrary: 'Sync has paused, because iCloud no longer matches this journal.',
    zoneLost: `Your writing is no longer in iCloud. Everything on ${device()} is still here.`, update: 'Sync has paused until you update Wordhoard.',
    unsupported: 'Sync has paused, because iCloud won’t work with Wordhoard for this account.' }
  const seen = read('sync-seen', 0)
  // Someone who has looked and left it that way isn't told every hour.
  if (Object.hasOwn(paused, state) && time - seen > day) return { key: state, text: paused[state] ?? '', button: look() }
  // Signed out by accident is the likeliest way to go on for weeks without a second copy.
  if (state === 'signedOut') return read('sync-waiting', 0) && time - Math.max(read('sync-waiting', 0), seen) >= day ?
    { key: state, text: `You’re signed out of iCloud. What you write is saved only on ${device()}.`, button: look() } : undefined
  if (isAlone(s) && wording.joinLine && nothingHere()) return { key: 'alone', text: wording.joinLine, button: look('How') }
  const { entry, project, chapter, today } = open
  if (!project && s.ahead && entry.date === today) return { key: 'ahead' + s.ahead.date, text: `${upper(fromDevice(s.ahead.from))} is already on ${plainDate(s.ahead.date)}.`,
    button: { action: 'sync-answer', label: 'Start that page here', data: { key: 'ahead', value: s.ahead.date } } }
  const docs = project && chapter ? [chapter, ...project.chapters.filter(c => c !== chapter)] : [entry]
  for (const doc of docs) {
    const name = 'date' in doc ? nameOf.day(doc) : nameOf.chapter(doc), [pair] = pairsOf(name)
    if (pair) return { key: 'pair' + pair.a + pair.b, button: { action: 'sync-pair', label: 'Compare', data: { of: name, a: pair.a, b: pair.b } },
      text: `A paragraph ${doc === chapter ? `in this ${project && isArticle(project) ? textName(project) : 'chapter'}` : 'date' in doc ? 'on this page' : `in ${quoted(chapterName(project!, doc))}`} was changed on two devices. Both versions are here.` }
  }
  // A day of waiting, not counting the time without a connection.
  const since = Math.max(read('sync-waiting', 0), waiting ? s.lastSent ?? 0 : 0)
  const online = state === 'full' || state !== 'offline' && state !== 'syncing' && time - (s.lastReceived ?? 0) < day / 24
  if (!since || time - Math.max(since, seen) < day || !online) return
  if (rejected[0] && !waiting) return { key: 'large', text: rejected.length === 1 ? `${upper(named(rejected[0]))} isn’t in iCloud yet. It’s saved here.` :
    `${plural(rejected.length, 'document')} aren’t in iCloud yet. They’re saved here.`, button: look() }
  return { key: 'waiting', text: `${changes(waiting)} ${waiting === 1 ? 'isn’t' : 'aren’t'} in iCloud yet. ${waiting === 1 ? 'It’s' : 'They’re'} saved here.`, button: look() }
}
const plainDate = (date: string) => thisYear(fullDate(date))

// ---- The line above a page

// The chapter that was open here, until another page is.
let gone: { name: string, text: string, drawn: boolean } | undefined
/** It was deleted on another device while it was open here. */
export function openWasDeleted(name: string, title: string, from: DeviceKind | undefined) {
  gone = { name, drawn: false, text: `${quoted(title)} was deleted ${onDevice(from)}. You can still read it here for 30 days.` }
  drawLine(true)
}
const shown = (key: string) => document.querySelector('#sync-line')?.getAttribute('data-key') === key
/** `drawn` when the page itself has just changed, so a line may come or go at once. */
export function drawLine(drawn = false) {
  if (!page) return
  const line = document.querySelector('#sync-line'), open = page.open()
  // Words that were nearly lost come first. One line is enough.
  if (gone && (drawn && gone.drawn || !open)) gone = undefined
  if (gone) gone.drawn = true
  const next = document.querySelector('#unsaved') ? undefined :
    gone ? { key: 'gone', text: gone.text, button: { action: 'sync-gone', label: 'Read it', data: { name: gone.name } } } :
    status && pageLine(status, open, Date.now())
  if (!next && !line || next && shown(next.key + next.text)) return
  const change = () => {
    line?.remove()
    if (!next) return
    const { key, text, button } = next, attrs = Object.entries(button.data ?? {}).map(([name, value]) => `data-${name}="${escape(value)}"`).join(' ')
    // Under the bar of a manuscript, which stays at the top too.
    const bar = document.querySelector('.project-top')
    ;(bar ?? $('main')).insertAdjacentHTML(bar ? 'afterend' : 'afterbegin', `<p id="sync-line" class="notice" role="status" data-key="${escape(key + text)}"><span>${escape(text)}</span> ${
      btn(button.action, button.label, '', 'text-btn', attrs)}</p>`)
  }
  if (!open || drawn && !scrollY) return change()
  if (drawn || !page.busy()) page.still(change)
}

// ---- Settings

const drawn = new WeakMap<Element, string>()
/** Settings calls this for its text, then `showSyncSettings` once it is on the page. */
export function syncSection() {
  if (!page || missing) return ''
  return `<section id="sync"><h2>iCloud sync</h2>
    <label class="pref"><span>Sync with iCloud<small>Keeps your journal and manuscripts the same on your ${syncsWith}.</small></span>
      <input type="checkbox" id="sync-on"></label>
    <p class="sync-status" role="status"></p><div class="sync-more"></div></section>`
}
export function showSyncSettings() {
  const toggle = document.querySelector<HTMLInputElement>('#sync-on')
  if (!toggle) return
  toggle.onchange = () => {
    // It shows what is true. The question comes first.
    toggle.checked = !!status?.enabled
    if (status?.enabled) turnOff()
    else turnOn()
  }
  drawSettings()
  void look()
  void readCopies().then(drawSettings, () => {})
}
async function readCopies() {
  const { data } = await syncRead('copies')
  if (isRecord(data) && Array.isArray(data.copies)) copies = data.copies as Copy[]
}
function put(el: Element, html: string) {
  if (drawn.get(el) === html) return
  drawn.set(el, html)
  // Someone using the keyboard stays on the button they were on.
  const active = document.activeElement, held = active instanceof HTMLElement && el.contains(active) ? active : undefined
  const place = held && [held.dataset.action, held.dataset.name, held.dataset.key, held.dataset.value].join()
  el.innerHTML = html
  if (!held) return
  const same = [...el.querySelectorAll<HTMLElement>('button')].find(b => [b.dataset.action, b.dataset.name, b.dataset.key, b.dataset.value].join() === place)
  ;(same ?? document.querySelector<HTMLElement>('#sync-on'))?.focus({ preventScroll: true })
}
function drawSettings() {
  const section = document.querySelector('#sync')
  if (!section) return
  if (missing) return section.remove()
  const toggle = $<HTMLInputElement>('#sync-on', section), line = $('.sync-status', section), more = $('.sync-more', section)
  toggle.checked = !!status?.enabled
  toggle.disabled = !status
  if (!status) {
    put(line, unread ? 'Wordhoard couldn’t read how sync stands. Your writing isn’t affected.' : '')
    return put(more, unread ? `<div class="actions">${btn('sync-reload', 'Try again')}</div>` : '')
  }
  const replaced = copies.length ? btn('sync-copies', 'Text that sync replaced', '', 'text-btn') : ''
  // He may have seen it nowhere else, and it doesn't stay for ever.
  const beside = copies.some(couldnt) ? cardView({ text: [`Some text from your other devices couldn’t go into your pages. It stays on ${device()} for 30 days, under “Text that sync replaced”.`] }) : ''
  if (!status.enabled) {
    put(line, `Nothing leaves ${escape(device())} until you turn it on.`)
    return put(more, replaced && `${beside}<div class="actions">${replaced}</div>`)
  }
  put(line, escape(statusText(status)))
  const copy = status.copy ? `<p class="hint sync-backup">Before sync started, Wordhoard saved a full copy of your journal on ${escape(device())}: <span>${escape(status.copy)}</span> ${
    btn('sync-show-copy', 'Show in Finder', '', 'text-btn')}</p>` : ''
  const { state, notes } = status, stopped = state === 'otherApp' || pausedStates.includes(state)
  put(more, cards(status).map(cardView).join('') + beside + (stopped && !notes && !replaced ? '' : `<div class="actions">
    ${stopped ? '' : btn('sync-now', 'Sync now', '', 'btn', state === 'syncing' ? 'aria-disabled="true"' : '')}
    ${notes ? btn('sync-notes', `Changed on two devices (${number(notes)})`, '', 'text-btn') : ''}${replaced}</div>`) + copy)
}
function cardView({ text, names, buttons: list }: Card) {
  const [first = '', ...rest] = text, few = 4
  const row = ({ name, why }: Stop) => `<li><span>${escape(upper(named(name)))}</span>${
    isText(name) && why !== 'rejected' && why !== 'unread' ? btn('sync-versions', 'Read both', '', 'text-btn', `data-name="${escape(name)}" aria-label="Read both versions of ${escape(named(name))}"`) :
    opens(name) ? btn('sync-open', 'Open', '', 'text-btn', `data-name="${escape(name)}" aria-label="Open ${escape(named(name))}"`) : ''}</li>`
  const several = names?.length ? `<ul>${names.slice(0, few).map(row).join('')}</ul>${names.length > few ?
    `<details><summary>${number(names.length - few)} more</summary><ul>${names.slice(few).map(row).join('')}</ul></details>` : ''}` : ''
  return `<div class="sync-card"><p>${escape(first)}</p>${several}${paragraphs(rest)}${buttons(list)}</div>`
}

// ---- One offer, on an iPhone or iPad

// Someone has touched the page, or the app was asked about iCloud, since it came to the front.
let touched = false, asked = false
const offer = 'sync-offered'
function answered() { if (!read(offer, 0)) remember(offer, Date.now()) }
/** Sync stays off until the writer says so, and few would look for it in Settings. So
 *  Wordhoard asks once, on opening Today. Whoever has begun something isn't interrupted.
 *  Until the answer nothing goes to iCloud, and the app only asks if someone is signed in. */
export async function offerSync() {
  const now = () => !!page && !!status && !status.enabled && !touched && !read(offer, 0) && page.fresh()
  if (!onIphone() || asked || !now()) return
  asked = true
  const app: Bridge | undefined = window.webkit?.messageHandlers?.wordhoard
  let reply: unknown
  try { reply = await app?.postMessage({ action: 'sync', do: 'offer' }) } catch { return }
  if (!isRecord(reply) || reply.available !== true || !now()) return
  popup('Write on all your devices', `<p>Wordhoard can keep your journal and manuscripts the same on your ${syncsWith}, through your own iCloud account.</p>
    ${buttons([{ action: 'sync-enable', label: 'Sync with iCloud', primary: true }], 'Not now')}`)
  // Closed in any way, it doesn't come back. The switch stays in Settings.
  modal.addEventListener('close', answered, { once: true })
}

// ---- Turning it on and off

/** Shows progress in this dialog and what went wrong. It can be closed at any time. */
async function during(message: string, run: () => Promise<unknown>, again: Button, alone = false) {
  const owner = dialogId, still = () => modal.open && owner === dialogId, line = $('#change-status'), body = $('.modal-body', modal)
  line.innerHTML = `<p>${escape(message)}</p>`
  body.inert = true
  if (alone) body.hidden = true
  let problem = ''
  try { await run() } catch (error) { problem = error instanceof Error && error.message ? error.message : notDone }
  if (!still()) { if (problem) tell(problem, 8000); return false }
  body.inert = body.hidden = false
  line.textContent = ''
  if (!problem) return true
  line.innerHTML = `<p role="alert">${escape(problem)}</p>${again.action === 'close' ? '' : `<div class="actions">${btn(again.action, again.label, '', 'btn primary',
    Object.entries(again.data ?? {}).map(([key, value]) => `data-${key}="${escape(value)}"`).join(' '))}</div>`}`
  // The question and its buttons would only be in the way of the answer.
  if (again.action !== 'close') body.hidden = true
  line.querySelector('button')?.focus()
  return false
}
const notDone = 'Wordhoard couldn’t do that just now. Your writing is safe. Try again.'
function refusal(failed: string, on: boolean, uploading = false) {
  // What was in iCloud can be gone by then, and only that.
  const end = uploading ? `Everything on ${device()} is still here.` : on ? 'Nothing has changed.' : 'Sync is still off, and nothing has changed.'
  return ({
    signedOut: `You’re not signed in to iCloud on ${device()}. Open ${wording.icloud} and sign in to iCloud, then try again. ${end}`,
    offline: `Wordhoard couldn’t reach iCloud. ${end}`,
    full: `There’s no space left in iCloud. Free some, then try again. ${end}`,
    backup: `Wordhoard couldn’t save a backup first, so it didn’t start. ${end}`,
    unsupported: `iCloud won’t work with Wordhoard for this account. ${end}`,
    otherApp: `The downloaded Wordhoard has this journal open. Do this there, or quit it and try again here. ${end}`,
  } as Record<string, string>)[failed] ?? `Wordhoard couldn’t do that just now. ${end}`
}
async function carryOut(order: Order) {
  const before = !!status?.enabled, uploading = order.choice === 'upload'
  let reply: SyncStatus
  try { reply = await ask(order) } catch {
    await refresh()
    // The answer may have been lost, not the order.
    if (order.do === 'enable' && status?.enabled || order.do === 'disable' && status && !status.enabled) return status
    throw Error(refusal('', before, uploading))
  }
  if (reply.failed) throw Error(refusal(reply.failed, before, uploading))
  return reply
}
function turnOn() {
  answered()
  popup('Turn on iCloud sync?', nothingHere() ? `<p>There’s no writing on ${device()} yet. If your journal and manuscripts are in iCloud, they come here, and sync keeps them the same from then on.</p>
    ${wording.joinFirst && `<p>${wording.joinFirst}</p>`}
    ${buttons([{ action: 'sync-enable', label: 'Turn on sync', primary: true }], 'Keep sync off')}` : `<p>Wordhoard first saves a backup on ${device()}. Then it puts your writing in your iCloud account.</p>
    <p>Your writing stays here too, so you can always write offline.</p>
    ${buttons([{ action: 'sync-enable', label: 'Turn on sync', primary: true }], 'Keep sync off')}`)
}
/** Some of it may have been written only to try Wordhoard. A manuscript can't be deleted, so on an iPhone a new start is the way. */
function onlyATry(here: Listed[]) {
  if (onIphone()) return here.length ? `<p>If you wrote all of this only to try Wordhoard and don’t want it in your journal, choose Cancel. Then delete Wordhoard from ${device()}, install it again and turn on sync. That deletes everything in the list above for good.</p>` : ''
  return '<p>Combining keeps the writing from both places. If some of it was only a try, you can delete that text afterward, and archive a manuscript. That changes your other devices too.</p>'
}
function newPlace() {
  const here = whatIsHere()
  popup('Connect to the new place?', `${nothingHere() ? `<p>There’s no writing on ${device()}, so nothing is sent. The writing in the new place comes here.</p>` :
    `<p>Your whole journal and all manuscripts go to the new place in iCloud and are combined with what is there. That includes everything you wrote to try sync.</p>
    ${listed(`On ${device()} now`, here)}${onIphone() ? onlyATry(here) : ''}`}
    <p>What is in the earlier place stays there. Wordhoard saves a backup here first.</p>
    ${buttons([{ action: 'sync-choose', label: 'Connect', primary: true, data: { choice: 'place' } }], 'Cancel')}`)
}
function otherAccount() {
  popup('Put your journal in this account?', `<p>A different iCloud account is signed in on ${device()}. Your whole journal and all manuscripts will go into it. Anyone who uses that account can read them.</p>
    <p>What is in your earlier account stays there. Wordhoard saves a backup here first.</p>
    ${buttons([{ action: 'sync-choose', label: 'Use this account', primary: true, data: { choice: 'account' } }], 'Cancel')}`)
}
async function begin(order: Order, retry: Button) {
  const done = await during('Saving a backup and looking in iCloud. This can take a few minutes. You can close this window and go on.', () => carryOut(order), retry, true)
  const q = status?.question
  if (q?.kind === 'first') {
    if (done) return askQuestion()
    return tell(`There’s writing ${q.kept ? 'from your other devices' : 'in iCloud'} too. Settings asks before anything is combined.`, 6000)
  }
  if (!done) return
  // Nothing is sent there before the writer has said so.
  if (status?.state === 'otherAccount') return otherAccount()
  if (status?.state === 'otherPlace') return newPlace()
  dismiss()
  tell(status && isAlone(status) && nothingHere() ? 'Sync is on. There’s no writing in iCloud yet.' : 'Sync is on. The first time can take a while.', 5000)
}
/** Where the writing is once sync is off. It claims iCloud only for what is really there. */
function whereItStays(s: SyncStatus) {
  const here = `Your writing stays on ${device()}`, { lastSent = 0, waiting, rejected, unsent, stopped = [] } = s
  if (!lastSent || s.question?.kind === 'first' || ['otherAccount', 'otherPlace', 'otherLibrary', 'zoneLost'].includes(s.state)) return here + '.'
  // What can't be read here was never sent, and of two versions that couldn't be combined only the other one is there.
  const kept = stopped.some(stop => stop.why !== 'damaged')
  if (!waiting && !rejected?.length && !unsent && !kept) return here + (s.unsure || s.state === 'waiting' || stopped.length ? '.' : ' and in iCloud.')
  return `${here}. ${waiting && !rejected?.length && !kept && iso(new Date(lastSent)) !== iso(new Date(Date.now())) ?
    `What you wrote since ${dayOf(lastSent)} isn’t in iCloud.` : 'Some of it isn’t in iCloud yet.'}`
}
function turnOff() {
  if (!status) return
  popup('Turn off iCloud sync?', `<p>${escape(whereItStays(status))} What you write from now on stays only here.</p>
    <p>Your other devices keep syncing with each other. You can turn sync on again here at any time.</p>
    ${buttons([{ action: 'sync-disable', label: 'Turn off sync', primary: true }], 'Keep syncing')}`)
}
async function askQuestion() {
  const q = status?.question
  if (!q) await refresh()
  const now = status?.question
  if (!now) {
    dismiss()
    return tell('That’s already settled.')
  }
  if (now.kind !== 'first') {
    const { title, card } = question(now)
    return popup(title, paragraphs(card.text) + buttons(card.buttons))
  }
  const here = whatIsHere(), row = (label: string, { days, books }: Counts) => `<tr><th scope="row">${escape(label)}</th><td>${number(days)}</td><td>${number(books)}</td></tr>`
  popup('Combine your writing?', `<p>There’s writing ${now.kept ? 'from your other devices' : 'in iCloud'} and on ${device()}. Nothing has been combined yet. Wordhoard has saved a backup here, and you can keep a copy of your own first.</p>
    <p>${btn('backup', 'Full backup', 'download', 'text-btn', 'data-stay="yes"')}</p>
    <table class="sync-table"><thead><tr><td></td><th scope="col">Days</th><th scope="col">Manuscripts</th></tr></thead>
      <tbody>${row(now.kept ? 'Other devices' : 'iCloud', now.cloud)}${row(upper(device()), now.here)}${row('Together', now.together)}</tbody></table>
    <p>A page that’s in both places becomes one. ${now.both === 0 ? 'Nothing was changed in both places, so no paragraph appears twice.' :
      'Where a paragraph was changed in both, you’ll find the two versions one after the other.'}</p>
    ${listed(now.kept ? 'From your other devices' : 'In iCloud now', now.there)}${listed(`On ${device()} now`, here)}
    ${here.length || !onIphone() && now.there?.length ? onlyATry(here).replace('Cancel', 'Not now') : ''}
    ${buttons([{ action: 'sync-disable', label: 'Not now', data: { first: 'yes' } }, { action: 'sync-answer', label: 'Combine', primary: true, data: { key: 'first', value: 'combine' } }])}`)
}
async function answer({ key = '', value = '' }: DOMStringMap) {
  const send = async () => { if (!await syncAnswer({ [key]: value })) throw Error(notDone) }
  if (modal.open) {
    if (!await during('One moment…', send, { action: 'close', label: '' })) return
    dismiss()
  } else try { await send() } catch { return tell(notDone, 6000) }
  tell(key === 'first' ? 'Combining your writing. You can go on writing.' : key === 'ahead' ? 'The page opens here in a moment.' :
    key === 'wait' ? 'The page waits until that day.' : key === 'bring' ? 'Adding the page.' : value === 'keep' ? 'Kept.' :
    'Done. You can read it for 30 days in Settings.', 5000)
  await now()
}

// ---- Two versions

const prose = (text: string, other = '') => {
  if (!text.trim()) return '<p class="muted">Nothing written.</p>'
  if (!other) return `<div class="sync-text">${escape(text)}</div>`
  // Marks what differs, from the first different word to the last.
  const a = text.split(/(\s+)/), b = other.split(/(\s+)/)
  let start = 0, end = 0
  while (start < a.length && a[start] === b[start]) start++
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const cut = a.length - end, middle = a.slice(start, cut).join('')
  return `<div class="sync-text">${escape(a.slice(0, start).join(''))}${middle && cut - start < a.length ? `<mark>${escape(middle)}</mark>` : escape(middle)}${escape(a.slice(cut).join(''))}</div>`
}
function textOf(name: string) {
  const [kind, key] = parts(name)
  return kind === 'day' ? entries.get(key)?.text : chapterAt(key)?.chapter.text
}
/** The two paragraphs of a pair, if both are still in the text. */
export function bothVersions(text: string, pair: Pair) {
  const { lines } = linesOf({ text }), find = (h: string) => lines.find(line => hash(line.text) === h)?.text
  const first = find(pair.a), second = find(pair.b)
  return first !== undefined && second !== undefined ? { first, second } : undefined
}
const pairWith = (name: string, a = '', b = '') => pairsOf(name).find(pair => pair.a === a && pair.b === b)
function showPair({ of: name = '', a, b }: DOMStringMap) {
  const pair = pairWith(name, a, b), both = pair && bothVersions(textOf(name) ?? '', pair)
  if (!pair || !both) {
    drawLine()
    return tell('The text has changed since, so there’s nothing left to choose.')
  }
  const data = { of: name, a: pair.a, b: pair.b }
  popup('Two versions of a paragraph', `<p class="hint">${escape(upper(named(name)))}</p><p>This paragraph was changed on two devices. Both versions are in the text, one after the other.</p>
    <h3>First</h3>${prose(both.first, both.second)}<h3>Second</h3>${prose(both.second, both.first)}
    <p class="hint">The one you don’t keep stays in Version history.</p>
    ${buttons([{ action: 'sync-keep', label: 'Keep the first', data: { ...data, choice: 'first' } }, { action: 'sync-keep', label: 'Keep the second', data: { ...data, choice: 'second' } },
      { action: 'sync-keep', label: 'Keep both', data: { ...data, choice: 'both' } }])}`)
}
async function keep({ of: name = '', a, b, choice }: DOMStringMap) {
  const pair = pairWith(name, a, b)
  if (!pair || choice !== 'first' && choice !== 'second' && choice !== 'both') return
  page?.choose(name, pair, choice)
}
/** The page calls this when a choice has been saved. */
export async function chosen(name: string, pair: Pair) {
  try {
    for (const { note } of await readNotes()) if (note.kind === 'pair' && note.of === name && (note.pair === pair.id || !pairsOf(name).some(p => p.id === note.pair))) await syncClose(note.id)
  } catch { /* It can be closed in Settings. */ }
  await look()
}

interface NoteRow { at: number, note: Note }
async function readNotes(): Promise<NoteRow[]> {
  const { data } = await syncRead('notes')
  if (!isRecord(data) || !Array.isArray(data.notes)) throw Error(notDone)
  return (data.notes as NoteRow[]).filter(({ note }) => isRecord(note) && typeof note.id === 'string' && typeof note.of === 'string')
}
/** What happened, in one or two sentences. */
export function noteText({ kind, of, cloud = '', here = '' }: Note): string[] {
  const name = named(of), upperName = upper(name)
  switch (kind) {
    case 'pair': return [`A paragraph was changed on two devices. Both versions are in the text.`]
    case 'title': return [cloud && here ? `The title was different on two devices. It’s ${quoted(cloud)} now. The other was ${quoted(here)}.` : 'The title was different on two devices.']
    case 'returned': return [`${upperName} was deleted on one device and changed on another, so it’s back.`]
    case 'beside': return [`You wrote this on two devices before they synced. Both versions are there, one after the other.`]
    case 'lastChapter': return [`Two devices each deleted a chapter, and none would have been left. ${upperName} is back.`]
    case 'cast': return ['Some changes to the cast list didn’t fit together. Check that the names are right.']
    case 'row': return ['A draft was different on two devices. Both are kept.']
    default: return ['This was changed on two devices. Nothing was lost.']
  }
}
async function showNotes() {
  popup('Changed on two devices', '<p id="sync-list">Reading…</p>', true)
  const owner = dialogId
  let rows: NoteRow[]
  try { rows = await readNotes() } catch { if (owner === dialogId && modal.open) $('#sync-list').textContent = 'Couldn’t read the list. Close this window and try again.'; return }
  if (owner !== dialogId || !modal.open) return
  // Someone has settled it in the text since.
  const over = rows.filter(({ note }) => note.kind === 'pair' && textOf(note.of) !== undefined && !openPair(note))
  for (const { note } of over) void syncClose(note.id).catch(() => {})
  rows = rows.filter(row => !over.includes(row))
  const long = (text = '') => text.length > 80
  const view = ({ at, note }: NoteRow) => {
    const pair = openPair(note), { of, id, cloud, here } = note, name = named(of), attrs = `data-name="${escape(of)}"`
    const both = note.kind !== 'title' && note.kind !== 'pair' && (long(cloud) || long(here)) ? `<details><summary>Read both versions</summary>${prose(cloud ?? '')}${prose(here ?? '')}</details>` : ''
    return `<section class="sync-note" data-note="${escape(id)}"><h3>${escape(upper(name))}</h3><p class="hint">${escape(moment(at))}</p>${paragraphs(noteText(note))}${both}
      <div class="actions">${pair ? btn('sync-pair', 'Compare', '', 'btn', `data-of="${escape(of)}" data-a="${escape(pair.a)}" data-b="${escape(pair.b)}" aria-label="Compare the versions in ${escape(name)}"`) : ''}
      ${opens(of) ? btn('sync-open', 'Open', '', 'text-btn', `${attrs} aria-label="Open ${escape(name)}"`) : ''}
      ${pair ? '' : btn('sync-done', 'Done', '', 'text-btn', `data-id="${escape(id)}" aria-label="Done with ${escape(name)}"`)}</div></section>`
  }
  const list = $('#sync-list')
  list.outerHTML = `<div id="sync-list">${rows.length ? rows.map(view).join('') : '<p>Nothing left to look at.</p>'}</div>`
  if (over.length) void look()
}
const openPair = (note: Note) => note.kind === 'pair' ? pairsOf(note.of).find(pair => pair.id === note.pair) : undefined
async function closeNote(el: HTMLElement) {
  const { id } = el.dataset
  if (!id) return
  try { await syncClose(id) } catch { return tell(notDone, 6000) }
  const row = el.closest('.sync-note'), next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>('button')
  row?.remove()
  if (!document.querySelector('.sync-note')) $('#sync-list').innerHTML = '<p>Nothing left to look at.</p>'
  ;(next ?? $('#modal-heading')).focus()
  await look()
}

/** Two versions that couldn't be combined. Reading and saving them is always possible. */
async function showVersions(name: string) {
  popup('Both versions', '<p id="sync-list">Reading…</p>', true)
  const owner = dialogId
  let data: unknown
  try { ({ data } = await syncRead('versions/' + name)) } catch { data = undefined }
  if (owner !== dialogId || !modal.open) return
  const texts = isRecord(data) ? data : {}, body = (value: unknown) => isRecord(value) && typeof value.text === 'string' ? value as unknown as Kept : undefined
  const here = body(texts.here), cloud = body(texts.cloud)
  versions = { name, here, cloud, kept: texts.kept === true }
  const side = (label: string, text: Kept | undefined, which: string) => `<h3>${escape(label)}</h3>${text ? prose(text.text) + `<div class="actions">${
    btn('sync-save', saves('Download'), 'download', 'btn', `data-which="${which}" aria-label="${escape(`${saves('Download')}: ${label}`)}"`)}</div>` :
    '<p class="muted">Wordhoard can’t read this version.</p>'}`
  $('#sync-list').outerHTML = `<div id="sync-list"><p>${escape(upper(named(name)))}. Nothing has been replaced on either side.</p>
    ${side('On ' + device(), here, 'here')}${side(versions.kept ? 'From another device' : 'In iCloud', cloud, 'cloud')}</div>`
}
let versions: { name: string, here?: Kept, cloud?: Kept, kept?: boolean } | undefined, opened: Copy | undefined

// ---- Text that sync replaced

const isGone = (name: string) => name.startsWith('chapter.') && !chapterAt(parts(name)[1])
function copyName(copy: Copy) {
  const { name, title, book = '' } = copy
  if (!isGone(name)) return named(name, title)
  const of = projects.get(book)?.title
  return title ? quoted(title) + (of ? ' in ' + quoted(of) : '') : (couldnt(copy) ? 'a chapter' : 'a deleted chapter') + (of ? ' of ' + quoted(of) : '')
}
// It came from another device, and there was no way to put it into a page.
const couldnt = ({ reason }: Copy) => reason === 'waiting'
const copyWhen = (copy: Copy) => (couldnt(copy) ? 'Not combined ' : isGone(copy.name) ? 'Deleted ' : 'Replaced ') + moment(copy.at)
function firstWords(text = '') {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 60 ? line.slice(0, 60).replace(/ \S*$/, '') + '…' : line
}
/** The text of a copy. A manuscript's page for one day keeps its chapters in rows. */
function copyText({ body }: Copy): Kept | undefined {
  if (!isRecord(body)) return
  if (typeof body.text === 'string') return body
  const { rows } = body as { rows?: unknown }, texts = Array.isArray(rows) ? rows.map(row => isRecord(row) && typeof row.text === 'string' ? row.text : '').filter(Boolean) : []
  return texts.length ? { text: texts.join('\n\n') } : undefined
}
/** The chapter the line above the page is about. */
async function showGone(name = '') {
  popup('Deleted chapter', '<p id="sync-list">Reading…</p>', true)
  const owner = dialogId
  try { await readCopies() } catch { /* The list says so. */ }
  if (owner !== dialogId || !modal.open) return
  const copy = copies.find(copy => copy.name === name)
  return copy ? showCopy(copy.id) : showCopies()
}
async function showCopies() {
  popup('Text that sync replaced', '<p id="sync-list">Reading…</p>', true)
  const owner = dialogId
  try { await readCopies() } catch { if (owner === dialogId && modal.open) $('#sync-list').textContent = 'Couldn’t read the list. Close this window and try again.'; return }
  if (owner !== dialogId || !modal.open) return
  $('#sync-list').outerHTML = `<div id="sync-list"><p>When text is replaced or deleted on another device, the earlier text stays on ${device()} for 30 days.${
    copies.some(couldnt) ? ' So does text from your other devices that Wordhoard couldn’t combine with yours.' : ''}</p>${
    copies.map(copy => `<button type="button" class="row" data-action="sync-copy" data-id="${escape(copy.id)}"><span><strong>${escape(upper(copyName(copy)))}</strong><small>${
      escape([copyWhen(copy), firstWords(copy.start)].filter(Boolean).join(' · '))}</small></span></button>`).join('') ||
    '<p class="muted">Nothing has been replaced.</p>'}</div>`
}
async function showCopy(id = '') {
  const owner = dialogId
  let copy: Copy | undefined, over = false
  try {
    const { status: code, data } = await syncRead('copies/' + id)
    over = code === 404
    if (code === 200 && isRecord(data) && isRecord(data.body)) copy = data as unknown as Copy
  } catch { /* Said below. */ }
  if (owner !== dialogId || !modal.open) return
  if (!copy) return tell(over ? 'That text was kept for 30 days and is gone now.' : 'Couldn’t open that text. Try again.')
  opened = copy
  const { name, title } = copy, kept = copyText(copy), before = copy.body?.title
  copy.book ??= copy.body?.book
  const back = kept && isText(name) && (name.startsWith('day.') || projects.has(kept.book ?? ''))
  popup(upper(copyName(copy)), `<p class="hint">${escape(copyWhen(copy))}</p>${kept ? prose(kept.text) : `<p>${escape(before && before !== title ? `The title was ${quoted(before)} before.` :
    `Only the title, the order or a setting changed.`)} No text was replaced.</p>`}
    ${back ? '<p class="hint">If you put it back, what’s there now stays in Version history.</p>' : ''}
    <div class="actions">${btn('sync-copies', 'Back to the list')}${kept ? btn('sync-save', saves('Download'), 'download', 'btn', 'data-which="copy"') : ''}
    ${back ? btn('sync-restore', 'Put it back', 'history', 'btn primary') : ''}</div>`, true)
}
/** What to call a file, and what goes into it. */
export function fileFor(which = ''): { name: string, text: string } | undefined {
  const source = which === 'copy' ? opened && { name: opened.name, body: copyText(opened) } :
    versions && { name: versions.name, body: which === 'cloud' ? versions.cloud : versions.here }
  if (!source?.body) return
  const { name, body } = source, title = body.title || named(name, body.title).replace(/[“”]/g, '')
  return { name: title + (which === 'copy' ? ' - replaced' : which === 'cloud' ? versions?.kept ? ' - other device' : ' - iCloud' : ' - here'), text: (body.title ? '# ' + body.title + '\n\n' : '') + body.text }
}

/** Every button whose action starts with "sync-". */
export function syncAction(action: string, el: HTMLElement, save: (name: string, text: string) => void): Promise<unknown> | void {
  const { dataset } = el
  switch (action) {
    case 'sync-enable': return begin({ do: 'enable' }, { action, label: 'Try again' })
    case 'sync-off': return turnOff()
    case 'sync-disable': return during('One moment…', () => carryOut({ do: 'disable' }), { action, label: 'Try again' }).then(done => {
      if (!done) return
      dismiss()
      tell(dataset.first ? 'Sync is off. Nothing was combined.' : 'Sync is off. Your writing is all still here.', 5000)
    })
    // Off for a mouse and for a screen reader, but a keyboard keeps its place on it.
    case 'sync-now':
      if (el.getAttribute('aria-disabled')) return
      el.setAttribute('aria-disabled', 'true')
      return now().finally(() => { el.removeAttribute('aria-disabled') })
    case 'sync-reload': return refresh()
    case 'sync-resume': return carryOut({ do: 'resume' }).then(({ state }) => {
      if (state === 'signedOut') tell('You’re still signed out of iCloud.')
      else if (state === 'otherAccount') tell('It’s still a different account.')
    }, (error: unknown) => { tell(error instanceof Error ? error.message : notDone, 8000) })
    case 'sync-account': return otherAccount()
    case 'sync-place': return newPlace()
    case 'sync-choose': {
      const choice = (['upload', 'account', 'place'] as const).find(one => one === dataset.choice) ?? 'combine'
      if (!modal.open) popup(choice === 'upload' ? 'Upload your writing again' : 'Combine again', '')
      return begin({ do: 'choose', choice }, { action, label: 'Try again', data: { choice } })
    }
    case 'sync-ask': return askQuestion()
    case 'sync-answer': return answer(dataset)
    case 'sync-look': remember('sync-seen', Date.now()); return page?.settings()
    case 'sync-pair': return showPair(dataset)
    case 'sync-keep': return keep(dataset)
    case 'sync-notes': return showNotes()
    case 'sync-done': return closeNote(el)
    case 'sync-open': return page?.go(dataset.name ?? '')
    case 'sync-versions': return showVersions(dataset.name ?? '')
    case 'sync-show-copy': return ask({ do: 'showCopy' }).then(() => {}, () => { tell(notDone, 6000) })
    case 'sync-copies': return showCopies()
    case 'sync-gone': gone = undefined; drawLine(true); return showGone(dataset.name)
    case 'sync-copy': return showCopy(dataset.id)
    case 'sync-save': {
      const file = fileFor(dataset.which)
      if (file) save(file.name, file.text)
      return
    }
    case 'sync-restore': if (opened?.body) page?.restore(opened.name, opened.body)
  }
}
