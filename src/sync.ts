// Fits in what other devices wrote. The app fetches and sends. This decides
// when the page can change, merges, and has the store write it all at once.
// It knows only the addresses under /api/sync, so any store can answer them.
import type { Editor } from './editor.ts'
import { fromDevice, onDevice, type Host } from './host.ts'
import { countWords } from './journal.ts'
import { linesOf } from './merge.ts'
import type { DeviceKind } from './records.ts'
import { bookDefinitions } from './references.ts'
import { chapterName } from './scenes.ts'
import { entries, mergeUnderWay, projects, quiet, reportFailure, storeMerge, waitingWork, type Changes } from './store.ts'
import { tryMerge, type MergedWork, type Work } from './sync-work.ts'
import { isRecord, type Chapter, type Entry, type Project } from './types.ts'

/** The document that can be written in now. */
export interface Writing { editor: Editor, entry: Entry, project: Project | null, chapter: Chapter | null }
export interface PageSide {
  writing(): Writing | undefined
  // A dialog, a sprint, a change of chapter or anything else that must finish first.
  busy(): boolean
  // Ends the unfinished sentence that holds back word credit, and saves.
  settle(): Promise<unknown>
  // Runs right after the documents changed.
  show(changes: Changes, order: string[], news: News): void
}
/** What the writer hears of it. */
export interface News {
  message?: string
  // The chapter that was open, if it was deleted elsewhere.
  gone?: { name: string, title: string, from: DeviceKind | undefined }
}
export type MergeAnswer = 'applied' | 'busy' | 'noPage' | (string & {})

const pause = 3000, still = 60_000
let host: Host | undefined, page: PageSide | undefined
let lastInput = 0, returned = 0, left = false, dragging = false, waiting = false, timer: number | undefined
// The document that kept the last merge from being stored.
let blocked: Entry | Chapter | undefined
// How often in a row the store couldn't be asked, or didn't take the answer.
let misses = 0

export function startSync(device: Host, side: PageSide) {
  if (!device.can.sync || page) return
  host = device
  page = side
  const input = () => { lastInput = Date.now() }
  for (const type of ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'wheel', 'touchmove', 'scroll'])
    window.addEventListener(type, input, { capture: true, passive: true })
  window.addEventListener('pointerdown', () => { input(); dragging = true }, { capture: true, passive: true })
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => { input(); dragging = false }, { capture: true, passive: true })
  // A button let go outside the window.
  window.addEventListener('pointermove', event => { if (dragging && event.pointerType === 'mouse' && !event.buttons) dragging = false }, { capture: true, passive: true })
  const back = () => { if (left && !document.hidden) { left = false; returned = Date.now(); misses = 0; clearTimeout(timer); timer = undefined; soon() } }
  window.addEventListener('blur', () => { left = true })
  window.addEventListener('focus', back)
  document.addEventListener('visibilitychange', () => { if (document.hidden) left = true; else back() })
  window.addEventListener('wordhoard-native', event => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : null
    if (!isRecord(detail) || detail.kind !== 'sync' || typeof detail.status !== 'string') return
    let status: unknown
    try { status = JSON.parse(detail.status) } catch { return }
    if (isRecord(status) && typeof status.ready === 'number' && status.ready > 0) { waiting = true; soon() }
  })
  // Which paragraphs were kept in two versions. A merge would ask again.
  void waitingWork().catch(() => {})
}

// ---- When

function ready() {
  const rest = Date.now() - lastInput, selection = document.getSelection()
  return !!page && quiet() && !page.busy() && !dragging && !page.writing()?.editor.composition && rest >= pause &&
    // Words that are marked are about to be copied or replaced.
    (rest >= still || !selection?.rangeCount || selection.isCollapsed)
}
/** Someone may be about to go on with the sentence at the caret. */
function atWork({ editor }: Writing) {
  // Nobody writes on a page that is only being read.
  if (editor.reading) return false
  if (document.activeElement !== editor && document.activeElement?.id !== 'held-text') return false
  // Back in the app, and nothing written since.
  if (returned > lastInput || !document.hasFocus()) return false
  return !!document.documentElement.dataset.keyboard || Date.now() - lastInput < still
}
function soon() {
  if (!waiting || timer !== undefined) return
  timer = window.setTimeout(() => {
    timer = undefined
    void tryAgain()
  }, Math.min(1000 * 2 ** misses, 300_000))
}
async function tryAgain() {
  const writing = page?.writing()
  if (ready() && !(writing && blocked === (writing.chapter ?? writing.entry) && atWork(writing))) await merge()
  soon()
}

// ---- What

/** Would this change a letter in the open editor, or what its links and notes point to? */
function changesText({ entry, project, chapter }: Writing, merged: MergedWork) {
  if (!project || !chapter) return merged.entries.some(e => e.date === entry.date && e.text !== entry.text)
  const next = merged.projects.find(p => p.id === project.id)
  if (!next) return false
  if (next.chapters.find(c => c.id === chapter.id)?.text !== chapter.text) return true
  const definitions = (chapters: Chapter[]) => JSON.stringify([...bookDefinitions(chapters.filter(c => c.id !== chapter.id))])
  return chapter.text.includes('[') && definitions(next.chapters) !== definitions(project.chapters)
}

let running: Promise<MergeAnswer> | undefined
/**
 * One try. The app calls this while a pass waits for the page. If the page is
 * busy the merge happens later by itself, and the store shows when it has.
 */
export function merge(): Promise<MergeAnswer> {
  // Whatever went wrong, both versions are still in the store.
  return running ??= attempt().catch(missed).finally(() => { running = undefined })
}
const later = () => { waiting = true; soon(); return 'busy' as const }
const missed = () => { misses++; return later() }
async function attempt(): Promise<MergeAnswer> {
  if (!page || !host) return 'noPage'
  if (!ready()) return later()
  await page.settle()
  if (!ready()) return later()
  const work = await waitingWork()
  if (!work) return 'noPage'
  waiting = false
  blocked = undefined
  // Joining two libraries for the first time is a question of its own.
  if (!work.items.length || work.first) return 'busy'
  if (!ready()) return later()
  const writing = page.writing(), merged = tryMerge(work, entries.values(), projects.values(), kind(host))
  if ('failed' in merged) {
    if (!await reportFailure(merged)) return missed()
    // The others are ready now.
    later()
    return 'failed'
  }
  if (writing && atWork(writing) && changesText(writing, merged)) {
    blocked = writing.chapter ?? writing.entry
    return later()
  }
  const order = writing?.project?.chapters.map(c => c.id) ?? [], title = writing?.project && writing.chapter ? chapterName(writing.project, writing.chapter) : ''
  const result = await storeMerge(merged, { entry: writing?.entry ?? null, project: writing?.project ?? null, editedChapter: writing?.chapter?.id ?? null },
    () => writing?.editor.composition)
  if ('refused' in result) { later(); return result.refused }
  page.show(result.changes, order, result.applied && writing ? news(result.changes, work, writing, title) : {})
  if (!result.applied) return missed()
  misses = 0
  if (work.more) waiting = true
  return 'applied'
}
/** Starts now, or as soon as a merge that is being stored has reached the page. */
export async function afterMerge<Result>(run: () => Promise<Result> | Result): Promise<Result> {
  while (mergeUnderWay()) await mergeUnderWay()?.catch(() => {})
  return run()
}

function kind({ platform, idiom }: Host): DeviceKind {
  return platform === 'ios' ? idiom === 'pad' ? 'ipad' : 'iphone' : platform
}

// Only the page that is open. A word about another one would only make someone
// look for a change that isn't in front of them.
function news({ days, chapters }: Changes, { items }: Work, { entry, project, chapter }: Writing, title: string): News {
  const name = chapter ? 'chapter.' + chapter.id : 'day.' + entry.date, from = items.find(item => item.name === name)?.cloud.from
  const now = project && chapter ? projects.get(project.id)?.chapters.find(c => c.id === chapter.id) : entries.get(entry.date)
  if (chapter && !now) return { gone: { name, title, from } }
  const before = chapter ? chapters.get(chapter.id) : days.get(entry.date), after = now?.text ?? ''
  if (before === undefined || before === after) return {}
  const page = chapter ? 'chapter' : 'page'
  if (!missing(after, before)) return { message: `Some of this ${page} was removed ${onDevice(from)}.` }
  return { message: countWords(after) > countWords(before) ? `This ${page} has new writing from ${fromDevice(from)}.` : `This ${page} was changed ${onDevice(from)}.` }
}
/** How many paragraphs of a text the other one doesn't have. */
function missing(text: string, other: string) {
  const left = new Map<string, number>()
  for (const { text: line } of linesOf({ text: other }).lines) left.set(line, (left.get(line) ?? 0) + 1)
  return linesOf({ text }).lines.filter(({ text: line }) => {
    const n = left.get(line) ?? 0
    if (n) left.set(line, n - 1)
    return !n
  }).length
}
