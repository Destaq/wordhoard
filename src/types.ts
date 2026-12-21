// JSON values can come from either server, a backup, or local storage.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export const isList = (value: unknown): value is unknown[] => Array.isArray(value)

export interface Version {
  revision: number
  updatedAt: number
}

export type TimelinePoint = [time: number, words: number]

export interface EditSelection {
  start: number
  end: number
  internal?: boolean
}

export interface Entry extends Version {
  date: string
  title?: string
  text: string
  goal: number
  projectWords: number
  entered?: number
  projectEntered?: number
  projectGrowth?: number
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

export interface Credit {
  date: string
  words: number
  entered?: number
  growth?: number
  // Kept for reading and exporting older backups.
  removed?: number
  marks?: string
  clipboard?: string
  pasted?: number
  cut?: number
}

export interface Chapter {
  id: string
  title: string
  text: string
  written?: number
  credit?: Credit
}

export interface RemovedChapter {
  id: string
  written: number
  credit: Credit
}

export interface Project extends Version {
  id: string
  title: string
  kind: 'book' | 'story'
  archived: boolean
  chapters: Chapter[]
  removedChapters?: RemovedChapter[]
  credit?: Credit
  written?: number
}

export interface DayDraft {
  date: string
  projectId: string
  chapterId: string
  projectTitle: string
  title: string
  text: string
  updatedAt: number
}

export type Entries = ReadonlyMap<string, Entry>
export type Projects = ReadonlyMap<string, Project>
export interface Settings { goal?: number, moved?: boolean }
export interface EntriesResponse { entries: Entry[] }
export interface ProjectsResponse { projects: Project[] }
export type DatedChapter = Omit<DayDraft, 'date'>
export interface ChaptersResponse { chapters: DatedChapter[] }
export interface DraftsResponse { dayDrafts: DayDraft[] }
export interface ProjectUpdate extends Project { activity?: Entry, editedChapter?: string, editedChapters?: string[] }
export interface SavedProject extends Project { activity?: Entry }
export interface Conflict { entry?: Entry | null, project?: Project | null }

export interface ImportRequest {
  entries: (Entry & {plainText?: true})[]
  projects: Project[]
  dayDrafts?: DayDraft[]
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
}

export interface HabitRow {
  e: Entry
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
  readability: { ease: number, grade: number, wordLength: number } | null
}

// The worker replaces raw sentence lengths with a bounded rhythm chart.
export interface ProseAnalysis extends ProseStats {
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
  total: number
  quoted: number
  paragraphs: number
  sentences: number
  means: number[]
}

export interface Badge {
  id: number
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
