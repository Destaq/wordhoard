// JSON values can come from either server, a backup, or local storage.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export const isList = (value: unknown): value is unknown[] => Array.isArray(value)

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export interface Version {
  revision: number
  updatedAt: number
}

export type TimelinePoint = [time: number, words: number]

export type OriginKind = 'typed' | 'dictated' | 'short paste' | 'pasted' | 'imported' | 'legacy'
export type OriginRun = [start:number, end:number, kind:OriginKind, date?:string]
// A stable address within one uninterrupted insertion. Splitting a run
// changes its local position but preserves its original UTF-16 offset.
export type RunId = [id:string, offset:number]
export type WordSet = Record<string,number[]>
export interface TextRanges {
  ids?: Record<string,RunId>
  origins?: OriginRun[] | string
  // After a move, split or join, a run can belong to a different chapter's
  // writing session. Keys are indices in origins, never text offsets.
  sources?: Record<string,string>
  // UTF-16 pairs from older backups, read during migration only.
  typed?: number[]
  writing?: number[]
  importRanges?: number[]
}

export interface EditSelection {
  start: number
  end: number
  internal?: boolean
  ids?: TextRanges['ids']
  // Find may replace several identical passages in one undo step. Each quote
  // mark can have a replacement of its own.
  matches?: readonly {start:number, end:number, from?:number, to?:number, replacement?:string}[]
  replacement?: string
  origins?: OriginRun[]
  sources?: Record<string,string>
  // The journal fills in the editor's undo snapshot during input, and
  // reads the target snapshot on undo or redo. Ranges are replaced, never mutated.
  capture?: TextRanges
  restore?: TextRanges
  // The text as this edit left it, and the quotes in it that were brought in
  // line with the writer's own right after. They are all one undo step.
  quotes?: {text:string, matches:readonly {start:number, end:number, replacement:string}[]}
}

export interface Entry extends Version, Pick<TextRanges,'typed'|'importRanges'|'ids'> {
  // Presence, including an empty set, closes this date permanently.
  survivors?: WordSet
  tokens?: string
  pageWords?: number
  live?: WordSet
  date: string
  title?: string
  text: string
  goal: number
  projectWords: number
  origins?: OriginRun[]
  // Frozen pre-upgrade credit and this day's last projection per manuscript.
  // The legacy manuscript share is already included in the floor.
  floor?: number
  manuscripts?: Record<string,number>
  // The following input and growth counters exist only in older documents.
  entered?: number
  projectEntered?: number
  projectGrowth?: number
  // Net size changes from editing existing prose, separate from eligible growth.
  projectEdits?: number
  journalEdits?: number
  // Badge progress excludes restores and imports credited by earlier versions.
  nonWriting?: number
  projectNonWriting?: number
  badgePeak?: number
  badgeTimeline?: TimelinePoint[]
  sessionTimeline?: TimelinePoint[]
  badgeActiveMs?: number
  // Fixed floor on the upgrade day only. New edits never change it.
  legacyCredit?: number
  // Older entries stored deductions instead of words entered.
  projectDeficit?: number
  journalBulk?: number
  timeline: TimelinePoint[]
  activeMs: number
  breaks: number
  breaksAtGoal?: number
  completedAt: number | null
  timeTo750Ms: number | null
  startedAt: number | null
  peakWords: number
}

export interface WritingCounts {
  editGrowth?: number
  entered?: number
  growth?: number
  // Raw growth includes the imported words still in the document for
  // the size chart. Only the balance above them can earn credit.
  remainingImport?: number
  nonWriting?: number
  // A join must preserve cuts and keep rewrites from borrowing pasted growth.
  joinedCuts?: number
  joinedRewrites?: number
  // Net transfer across a boundary. Subtract it to recover the activity
  // at the original chapter ID without tracking every edit twice.
  movedEntered?: number
  movedGrowth?: number
}

export interface Credit extends WritingCounts {
  // Word starts in the settled daily projection, grouped by insertion.
  live?: WordSet
  // Migrated daily subtotals are already included in the frozen floor.
  base?: number
  baseActivity?: number
  activity?: number
  date: string
  words: number
  // Starting size of a manuscript imported on this date.
  imported?: number
  // Excluded credit already included in previous days' written totals.
  pastNonWriting?: number
  // Kept for reading and exporting older backups.
  chapterEntered?: number
  chapterGrowth?: number
  removed?: number
  marks?: string
  clipboard?: string
  pasted?: number
  cut?: number
}

export function validLegacyOrigins(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 10_000_000 && /^[bpteg]*$/.test(value)
}

export interface Chapter extends TextRanges {
  // UTF-16 gaps and lengths of eligible letters. A negative length continues the
  // same visible word past intervening Markdown syntax.
  tokens?: string
  id: string
  title: string
  text: string
  written?: number
  frozen?: number
  credit?: Credit
  joinedIds?: string[]
  // Preserve older backup fields. New writing uses origins.
  startedHere?: boolean
  firstPaste?: {date: string, words: number}
  split?: {from: string, date: string, at: number, before: number, words: number, midWord?: boolean}
}

export function isSplit(v: unknown): v is NonNullable<Chapter['split']> {
  return isRecord(v) && typeof v.from==='string' && typeof v.date==='string' &&
    Number.isSafeInteger(v.at) && Number.isSafeInteger(v.before) && Number.isSafeInteger(v.words) &&
    (v.midWord===undefined || typeof v.midWord==='boolean')
}

export function hasValidSplits(draft: Record<string, unknown>) {
  return (draft.joinedIds===undefined || (isList(draft.joinedIds) && draft.joinedIds.every(id=>typeof id==='string' && uuid.test(id)))) &&
    (draft.split===undefined || isSplit(draft.split)) &&
    (draft.splitIds===undefined || (isList(draft.splitIds) && draft.splitIds.every(id=>typeof id==='string')))
}

export interface ProjectTarget {
  words: number
  mode: 'atLeast' | 'atMost'
  deadline?: string
}

export function isProjectTarget(value: unknown): value is ProjectTarget {
  if (!isRecord(value)) return false
  const {words, mode, deadline} = value
  return typeof words === 'number' && Number.isSafeInteger(words) && words >= 1 && words <= 10_000_000 &&
    (mode === 'atLeast' || mode === 'atMost') &&
    (deadline === undefined || (typeof deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(deadline) &&
      !deadline.startsWith('0000') && Number.isFinite(Date.parse(deadline)) &&
      new Date(deadline).toISOString().slice(0, 10) === deadline))
}

// A correction to the Cast: count the first name as the second. An empty
// second name hides it, and the same name twice keeps it on its own.
export type CastEdit = [name: string, as: string]
export const castLimit = 200
export function isCast(value: unknown): value is CastEdit[] {
  return isList(value) && value.length <= castLimit && value.every(pair => isList(pair) && pair.length === 2 &&
    typeof pair[0] === 'string' && typeof pair[1] === 'string' && pair[0].length >= 1 && pair[0].length <= 120 && pair[1].length <= 120)
}

// The look of a manuscript: the mark drawn for its scene breaks ("blank" for
// an empty space) and the name of its icon. The checks match project_look in
// server.py and look in JournalValidation.swift. Without a valid mark, breaks
// look as typed. An unknown icon is kept, since a newer version may know it.
export const isSceneMark = (value: unknown): value is string => typeof value === 'string' && !value.endsWith(' ') &&
  /^(?! )[^\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]{1,40}$/u.test(value)
export const isIconName = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value)
export function projectLook({sceneBreak, icon}: {sceneBreak?: unknown, icon?: unknown}) {
  return {...(isSceneMark(sceneBreak) && {sceneBreak}), ...(isIconName(icon) && {icon})}
}

export interface RemovedChapter {
  id: string
  written: number
  credit: Credit
}

export interface Project extends Version {
  bank?: WordSet
  // Original ownership when restoring a version written before the upgrade.
  // words is the frozen total, base its share on the migration day.
  legacyFloors?: Record<string,Credit>
  frozen?: number
  id: string
  title: string
  kind: 'book' | 'story' | 'script'
  archived: boolean
  chapters: Chapter[]
  target?: ProjectTarget
  cast?: CastEdit[]
  sceneBreak?: string
  icon?: string
  removedChapters?: RemovedChapter[]
  credit?: Credit
  written?: number
}

interface DraftCounts extends WritingCounts {
  // One draft per book and date carries the active IDs in manuscript order.
  chapterOrder?: string[]
  projectSize?: number
  // Structural copies are readable, removals have only a ledger balance.
  kind?: 'structure' | 'removal'
}

export function validDraftCounts(draft: Record<string, unknown>): draft is Record<string, unknown> & DraftCounts {
  const count=(n: unknown, min=0) => typeof n==='number' && Number.isSafeInteger(n) && n>=min && n<=10_000_000
  const order=draft.chapterOrder
  return (order===undefined || (isList(order) && order.length<=10_000 && new Set(order).size===order.length &&
      order.every(id=>typeof id==='string' && uuid.test(id)))) &&
    (draft.kind===undefined || draft.kind==='structure' ||
      (draft.kind==='removal' && draft.text==='' && draft.projectSize!==undefined && (draft.entered!==undefined || (isList(draft.origins) && draft.chapterWords===0)))) &&
    (draft.chapterWords===undefined || count(draft.chapterWords)) &&
    (draft.activity===undefined || count(draft.activity)) &&
    (draft.editGrowth===undefined || count(draft.editGrowth,-10_000_000)) &&
    (draft.projectSize===undefined || count(draft.projectSize)) &&
    (draft.remainingImport===undefined || count(draft.remainingImport)) &&
    (draft.nonWriting===undefined || count(draft.nonWriting)) &&
    (draft.movedEntered===undefined || count(draft.movedEntered,-10_000_000)) &&
    (draft.movedGrowth===undefined || count(draft.movedGrowth,-10_000_000)) &&
    (draft.joinedCuts===undefined || count(draft.joinedCuts)) &&
    (draft.joinedRewrites===undefined || count(draft.joinedRewrites)) &&
    ((draft.entered===undefined && draft.growth===undefined) || (count(draft.entered) && count(draft.growth,-10_000_000)))
}

export interface DayDraft extends DraftCounts {
  ids?: TextRanges['ids']
  origins?: OriginRun[]
  activity?: number
  date: string
  projectId: string
  // Empty only for historical manuscript totals with no chapter activity.
  chapterId: string
  // Final surviving credit at the close of this date.
  chapterWords?: number
  // Last projection for the whole book on this date.
  projectWords?: number
  split?: Chapter['split']
  splitIds?: string[]
  joinedIds?: string[]
  projectTitle: string
  title: string
  text: string
  typed?: number[]
  updatedAt: number
}

export type Entries = ReadonlyMap<string, Entry>
export type Projects = ReadonlyMap<string, Project>
export type Earned = Record<string,string>
export interface BadgeRecords { earned: Earned }
export interface Settings { goal?: number, earned?: Earned }
export interface EntriesResponse { entries: Entry[] }
export interface ProjectsResponse { projects: Project[] }
export type DatedChapter = Omit<DayDraft, 'date'>
export interface ChaptersResponse { chapters: DatedChapter[] }
export interface DraftsResponse { dayDrafts: DayDraft[] }
export interface ProjectUpdate extends Project { activity?: Entry, editedChapter?: string, editedChapters?: string[], joinedChapter?: string, projectSize?: number, keepPrevious?: boolean }
export interface SavedProject extends Project { activity?: Entry, backfilled?: boolean, settled?: boolean }
export interface Conflict { entry?: Entry | null, project?: Project | null }

export interface BackupHistory {
  version: 2
  revisions: Entry[]
  projectRevisions: Project[]
  goal?: number
}
export interface Backup extends EntriesResponse, ProjectsResponse, DraftsResponse, Partial<BadgeRecords>, BackupHistory {}

export interface ImportRequest extends Partial<BackupHistory> {
  entries: (Entry & {plainText?: true})[]
  projects: Project[]
  dayDrafts?: DayDraft[]
  earned?: Earned
}

export interface ImportBatch extends ImportRequest {
  batch?: { id: string, index: number, total: number }
}

export interface ImportResponse {
  imported: number
  skipped: number
  projectsImported: number
  projectsSkipped: number
  dayDraftsImported?: number
  dayDraftsSkipped?: number
  badgesImported?: number
}

export interface HabitRow {
  e: Entry
  journal?: number
  count: number
  met: boolean
}

export interface HabitStats {
  rows: HabitRow[]
  weekdays: number[][]
  starts: number[]
  best: HabitRow | null
  total: number
  streak: { current: number, longest: number, total: number }
  byDate: Map<string, HabitRow>
}

export type Frequency = [word: string, count: number]

export interface SectionStats {
  total: number
  quoted: number
  sentences: number
  positive: number
  negative: number
  cast: number[]
  distinctive: string[]
}

export interface ProseStats {
  craft?: import('./craftstats.ts').CraftStats
  total: number
  quoted: number
  paragraphs: number
  unique: number
  passages: number
  variety: number | null
  recurring: number
  top: Frequency[]
  repeated: Frequency[]
  openers: Frequency[]
  cast: Frequency[]
  // How the text writes each of those names.
  castForms: Frequency[][]
  sensory: Frequency[]
  voice: Frequency[]
  examples: Map<string, string[]>
  sections: SectionStats[]
  longest: { words: number, text: string, part: number }[]
  paragraphLengths: [number, number, number, number, number]
  tags: { plain: number, other: number, top: Frequency[] }
  tense: { past: number, present: number }
  time: { past: number, present: number, future: number }
  tone: { positive: number, negative: number }
  feelings: Record<string, number>
  flags: Record<'adverbs' | 'filters' | 'hedges' | 'passive', { count: number, rate: number, top: Frequency[] }>
  readability: { ease: number, grade: number, wordLength: number, syllables: number } | null
}

// The worker replaces raw sentence lengths with a bounded rhythm chart.
export interface ProseAnalysis extends ProseStats {
  script?: boolean
  journalDays?: number
  rhythm: {
    count: number
    strokes: { start: number, end: number, mean: number }[]
    median: number
    mean: number
    min: number | undefined
    max: number | undefined
  }
}

export interface WorkSummary {
  script?: boolean
  journalDays?: number
  total: number
  quoted: number
  paragraphs: number
  sentences: number
  means: number[]
}

export interface Badge {
  id: number
  key: string
  name: string
  desc: string
  group: string
  earned: boolean
  value: number
  limit: number
  unit: string
  earnedOn: string | null
}

export interface BadgeStats {
  badges: Badge[]
  totals: {words: number, days: number, current: number, best: number, goals: number}
  daily: Map<string, number>
  manuscripts: {title: string, words: number}[]
  today: string
}
