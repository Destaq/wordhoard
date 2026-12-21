import { isRecord, isList } from './types.ts'
import type { Chapter, Credit, DayDraft, Entries, Entry, ImportRequest, Project } from './types.ts'
import { blankEntry, countWords, dailyCount, fullDate, GOAL, iso, recordImport } from './journal.ts'

function checkedDate(date: unknown) {
  // Date.parse alone silently turns February 30 into a day in March.
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date.startsWith('0000') || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid entry date. Use a valid calendar day in YYYY-MM-DD format.')
  }
  return date
}

function textEntry(date: unknown, text: unknown, activeMs = 0, words = 0, title?: unknown): Entry {
  if (!validText(text, 2 * 1024 ** 2)) throw new Error('Invalid entry text or entry over 2 MiB.')
  if (title !== undefined && !validText(title, 4096)) throw new Error('Invalid entry title.')
  return {
    ...blankEntry(checkedDate(date)), text, activeMs,
    ...(title === undefined ? {} : {title}),
    peakWords: Math.max(words, countWords(text)),
  }
}

function readBackup(source: string) {
  let backup: unknown
  try {
    backup = JSON.parse(source.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('The JSON backup is incomplete or invalid.')
  }
  if (!isRecord(backup) || !isList(backup.entries) || (backup.version != null && backup.version !== 1)) {
    throw new Error('Choose a Wordhoard backup with a supported file format.')
  }
  // Also accepts the server’s automatic, unversioned snapshots.
  return { entries: backup.entries, projects: backup.projects, dayDrafts: backup.dayDrafts }
}

// Keep import errors specific before sending a single batch to the local server.
const maxTime = 253402300799999
const maxWords = 10_000_000
const maxChapters = 10_000
const maxManuscriptBytes = 16 * 1024 ** 2
const maxDuration = 366 * 86400000
const maxRevision = Number.MAX_SAFE_INTEGER - 1
const limits = [
  ['goal', 100_000], ['projectWords', maxWords], ['timeline', 5000], ['revision', maxRevision],
  ['journalBulk', maxWords], ['projectDeficit', maxWords],
  ['legacyCredit', maxWords], ['entered', maxWords], ['projectEntered', maxWords], ['projectGrowth', maxWords],
  ['updatedAt', maxTime], ['activeMs', maxDuration], ['breaks', 1e9], ['breaksAtGoal', 1e9], ['completedAt', maxTime],
  ['timeTo750Ms', maxDuration], ['startedAt', maxTime], ['peakWords', maxWords],
] as const
function within(value: unknown, limit: number, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= limit
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const encoder = new TextEncoder()
function byteLength(text: string) {
  if (/[\uD800-\uDFFF]/u.test(text)) return Infinity
  return encoder.encode(text).length
}

function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && byteLength(value) <= limit
}

// Both stores limit the sum of the chapter texts in UTF-8, including
// any new paragraph breaks added by Join.
export function chapterError(chapters: Chapter[]) {
  if (chapters.length > maxChapters) return 'A manuscript can have up to 10,000 chapters or scenes.'
  let size = 0
  for (const chapter of chapters) {
    if (!validText(chapter.title, 4096)) return 'Invalid chapter title.'
    size += byteLength(chapter.text)
    if (!Number.isFinite(size)) return 'Invalid character in the chapter text.'
    if (size > maxManuscriptBytes) return 'The manuscript exceeds the 16 MiB text limit.'
  }
}

function validTimeline(value: unknown, limit: number): value is Entry['timeline'] {
  return isList(value) && value.length <= limit && value.every(sample =>
    isList(sample) && sample.length === 2 &&
    within(sample[0], maxTime) && within(sample[1], maxWords))
}

interface ImportDefaults { today: string, goal: number, existing?: Entries }
// The store checks this inferred goal again when publishing the import.
// An explicit backup goal always travels with the entry.
export function importGoal(date: string, {today, goal, existing}: ImportDefaults) {
  const saved = existing?.get(date)
  return saved?.revision ? saved.goal : date === today ? goal : GOAL
}
function inferGoal(entry: ImportRequest['entries'][number], defaults: ImportDefaults) {
  entry.goal = importGoal(entry.date, defaults)
  entry.plainText = true
}

function readEntries(entries: unknown[], defaults: ImportDefaults, record = recordImport) {
  return entries.map(item => {
    if (!isRecord(item)) throw new Error('Invalid backup entry.')
    const entry = textEntry(item.date, item.text, 0, 0, item.title)
    for (const [key, limit] of limits) {
      const value = item[key]
      if (value === undefined || (value === null && entry[key] === null)) continue
      if (key === 'timeline') {
        if (!validTimeline(value, limit)) throw new Error(`Invalid timeline in the backup entry for ${entry.date}.`)
        entry.timeline = value
      } else {
        if (!within(value, limit, key === 'goal' ? 1 : key === 'projectGrowth' ? -maxWords : 0)) {
          throw new Error(`Invalid ${key} in the backup entry for ${entry.date}.`)
        }
        entry[key] = value
      }
    }
    if (item.goal === undefined) inferGoal(entry, defaults)
    // A Wordhoard backup can carry genuine credit from earlier today.
    // Treat only untracked text like a fresh import.
    if (entry.date === defaults.today && entry.text && entry.entered === undefined &&
        entry.projectGrowth === undefined && entry.projectEntered === undefined &&
        entry.legacyCredit === undefined && entry.journalBulk === undefined && entry.projectDeficit === undefined && !entry.projectWords &&
        entry.startedAt == null && entry.completedAt == null && !entry.timeline.length && !item.peakWords) {
      record(entry)
    } else if (item.peakWords === undefined) {
      entry.peakWords = dailyCount(entry)
    }
    return entry
  })
}

export function parseDayDrafts(filename: string, rawText: string): DayDraft[] {
  if (!/\.json$/i.test(filename)) return []
  return readDrafts(readBackup(rawText).dayDrafts)
}
function readDrafts(dayDrafts: unknown = []) {
  if (!isList(dayDrafts)) throw new Error('Invalid daily draft list in the backup.')
  // Old chapters can outlive their project. The server skips duplicate date/project/chapter keys.
  return dayDrafts.map((draft, index) => {
    if (!isRecord(draft) || typeof draft.projectId !== 'string' || !uuid.test(draft.projectId) ||
        typeof draft.chapterId !== 'string' || !uuid.test(draft.chapterId) ||
        !validText(draft.projectTitle, 4096) || !validText(draft.title, 4096) ||
        !validText(draft.text, maxManuscriptBytes) || !within(draft.updatedAt, maxTime)) {
      throw new Error(`Invalid daily draft ${index + 1} in the backup.`)
    }
    const { projectId, chapterId, projectTitle, title, text, updatedAt } = draft
    return { date: checkedDate(draft.date), projectId, chapterId, projectTitle, title, text, updatedAt }
  })
}

function uniqueId(id: unknown, seen: Set<string>, label: string) {
  if (typeof id !== 'string' || !uuid.test(id) || seen.has(id)) {
    throw new Error(`Invalid or duplicate ${label} ID in the backup.`)
  }
  seen.add(id)
  return id
}

export function parseProjects(filename: string, rawText: string): Project[] {
  if (!/\.json$/i.test(filename)) return []
  return readProjects(readBackup(rawText).projects)
}
export function validMarks(value: unknown): value is string {
  return typeof value === 'string' && value.length <= maxWords && /^[012]*$/.test(value)
}
export function validClipboard(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{16}:/.test(value) && validMarks(value.slice(17))
}
function readCredit(credit: unknown): Credit {
  if (!isRecord(credit) || !within(credit.words, maxWords)) throw new Error('Invalid writing credit.')
  const result: Credit = { date: checkedDate(credit.date), words: credit.words }
  if (credit.marks !== undefined) {
    if (!validMarks(credit.marks)) throw new Error('Invalid word credit.')
    result.marks = credit.marks
  }
  if (credit.clipboard !== undefined) {
    if (!validClipboard(credit.clipboard)) throw new Error('Invalid cut credit.')
    result.clipboard = credit.clipboard
  }
  for (const key of ['removed', 'pasted', 'cut', 'entered', 'growth'] as const) {
    const value = credit[key]
    if (value === undefined) continue
    if (!within(value, maxWords, key === 'growth' ? -maxWords : 0)) throw new Error(`Invalid ${key} word count.`)
    result[key] = value
  }
  return result
}

export function readRemovedChapters(value: unknown, chapterIds: Set<string>) {
  if (!isList(value) || value.length > 10_000) throw new Error('Invalid removed chapter list.')
  return value.map(chapter => {
    if (!isRecord(chapter) || !within(chapter.written, maxWords)) throw new Error('Invalid removed chapter counters.')
    const id = uniqueId(chapter.id, chapterIds, 'chapter')
    return { id, written: chapter.written, credit: readCredit(chapter.credit) }
  })
}

function readProjects(projects: unknown = []) {
  if (!isList(projects)) throw new Error('Invalid project list in the backup.')
  const projectIds = new Set<string>()
  return projects.map(project => {
    if (!isRecord(project) || !validText(project.title, 4096) ||
        (project.kind !== 'story' && project.kind !== 'book') || typeof project.archived !== 'boolean' ||
        !within(project.revision, maxRevision) || !within(project.updatedAt, maxTime) ||
        !isList(project.chapters) || project.chapters.length > maxChapters) {
      throw new Error('A project in the backup is incomplete or invalid.')
    }
    const { title, kind, archived, revision, updatedAt } = project
    const id = uniqueId(project.id, projectIds, 'project')
    const chapterIds = new Set<string>()
    const chapters = project.chapters.map(chapter => {
      if (!isRecord(chapter) || typeof chapter.title !== 'string' || typeof chapter.text !== 'string') {
        throw new Error('Invalid chapter data.')
      }
      const id = uniqueId(chapter.id, chapterIds, 'chapter')
      const result: Chapter = { id, title: chapter.title, text: chapter.text }
      if (chapter.credit !== undefined) result.credit = readCredit(chapter.credit)
      if (chapter.written !== undefined) {
        // Older backups may contain negative net counts.
        if (!within(chapter.written, maxWords, -maxWords)) throw new Error('Invalid chapter word count.')
        result.written = chapter.written
      }
      return result
    })
    const error = chapterError(chapters)
    if (error) throw new Error(error)
    const result: Project = { id, title, kind, revision, updatedAt, archived, chapters }
    if (project.removedChapters !== undefined) {
      result.removedChapters = readRemovedChapters(project.removedChapters, chapterIds)
    }
    if (project.written !== undefined) {
      if (!within(project.written, maxWords)) throw new Error('Invalid project word count.')
      result.written = project.written
    }
    if (project.credit !== undefined) result.credit = readCredit(project.credit)
    return result
  })
}

const entryMarker = /^[ \t]*={3,}[ \t]*ENTRY[ \t]*={3,}[ \t]*(?:\n|$)/im
const bodyMarker = /^[ \t]*={3,}[ \t]*BODY[ \t]*={3,}[ \t]*(?:\n|$)/im
const dateHeader = /^[ \t]*={3,}[ \t]*DATE[ \t]*:/im

function readMonthly(source: string) {
  const sections = source.split(entryMarker)
  if (sections.length > 1) {
    const preamble = sections.shift()?.trim()
    // Some monthly journal exports include this literal header before the first ENTRY line.
    if (preamble && !/^All 750 words entries for [^\n]+$/i.test(preamble)) {
      throw new Error('Unexpected text before the first entry in the journal export.')
    }
  }
  return sections.map((section, index) => {
    const body = bodyMarker.exec(section)
    if (!body) throw new Error(`Missing BODY marker in entry ${index + 1}.`)
    const fields = new Map<string, string>()
    for (const line of section.slice(0, body.index).split('\n')) {
      if (!line.trim()) continue
      const field = /^={3,}\s*([\w ]+?):\s*(.*?)\s*={3,}$/.exec(line.trim())
      if (!field?.[1] || field[2] === undefined) throw new Error(`Invalid header in entry ${index + 1}.`)
      const key = field[1].trim().toUpperCase()
      if (fields.has(key)) throw new Error(`Duplicate ${key} in entry ${index + 1}.`)
      fields.set(key, field[2])
    }
    const date = checkedDate(fields.get('DATE'))
    const words = fields.get('WORDS') ?? '0'
    const minutes = fields.get('MINUTES') ?? '0'
    if (!/^\d+$/.test(words) || Number(words) > 1e7 ||
        !/^\d+(?:\.\d+)?$/.test(minutes) || Number(minutes) > 366 * 1440) {
      throw new Error(`Invalid word count or duration for ${date}.`)
    }
    let text = section.slice(body.index + body[0].length)
    // Remove only the delimiter between entries, never indenting or trailing spaces.
    if (index < sections.length - 1) text = text.replace(/\n\n?$/, '')
    if (dateHeader.test(text) && bodyMarker.test(text)) {
      throw new Error('The journal export is missing an ENTRY separator.')
    }
    const title = fields.get('TITLE')
    return textEntry(date, text, Math.round(Number(minutes) * 60000), Number(words),
      title && title !== fullDate(date) ? title : undefined)
  })
}

export function parseFile(filename: string, rawText: string, today = iso(), goal = GOAL, existing?: Entries, record = recordImport): Entry[] {
  const source = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!source.trim()) throw new Error('This file is empty.')
  if (source.includes('\0')) throw new Error('Choose a text, Markdown, or JSON file.')
  const defaults = {today, goal, existing}
  if (/\.json$/i.test(filename)) return readEntries(readBackup(source).entries, defaults, record)
  let entries
  if (entryMarker.test(source) || dateHeader.test(source) || bodyMarker.test(source)) {
    entries = readMonthly(source)
  } else {
    const dates = filename.match(/(?<!\d)\d{4}-(?=[\d.-]|$)\d*(?:-\d+)?/g) ?? []
    if (dates.length > 1) throw new Error('Use just one date in the file name.')
    entries = [textEntry(dates[0] ?? today, source)]
  }
  for (const entry of entries) {
    inferGoal(entry, defaults)
    if (entry.date === today) record(entry)
  }
  return entries
}

export function exportText(entries: Entry[]) {
  return entries.map(entry => [
    '===== ENTRY =====',
    `=== DATE: ${entry.date} ===`,
    `=== TITLE: ${entry.title || fullDate(entry.date)} ===`,
    `=== WORDS: ${countWords(entry.text)} ===`,
    `=== MINUTES: ${Math.round(entry.activeMs / 60000)} ===`,
    '=== BODY ===',
    entry.text,
  ].join('\n')).join('\n\n')
}

export function exportBackup(entries: Entry[], projects: Project[] = [], dayDrafts: DayDraft[] = []) {
  return JSON.stringify({ version: 1, entries, projects, dayDrafts }, null, 2)
}

// Validate a large backup once. Defer activity for untracked writing until
// submission and keep the original entries intact for a possible goal retry.
export function previewImport(filename: string, data: string, today: string, goal = GOAL, existing?: Entries) {
  const pending = new Set<Entry>()
  const defer = (entry: Entry) => { pending.add(entry) }
  const backup = /\.json$/i.test(filename) ? readBackup(data) : null
  const entries: ImportRequest['entries'] = backup
    ? readEntries(backup.entries, {today, goal, existing}, defer)
    : parseFile(filename, data, today, goal, existing, defer)
  const projects = readProjects(backup?.projects), dayDrafts = readDrafts(backup?.dayDrafts)
  function submit(defaults: ImportDefaults, now: number): Required<ImportRequest> {
    const days = entries.map(entry => {
      if (!entry.plainText && !pending.has(entry)) return entry
      const day = {...entry}
      if (day.plainText) inferGoal(day, defaults)
      if (pending.has(entry)) {
        day.timeline = []
        recordImport(day, now)
      }
      return day
    })
    return {entries: days, projects, dayDrafts}
  }
  return {today, entries, projects, dayDrafts, submit}
}

export function parseImport(filename: string, data: string, today: string, goal = GOAL, existing?: Entries) {
  return previewImport(filename, data, today, goal, existing).submit({today, goal, existing}, Date.now())
}

export function importBatches(data: ImportRequest) {
  const batches: Required<ImportRequest>[] = []
  const empty = () => ({entries: [], projects: [], dayDrafts: []})
  // Reserve the sequence header even before we know the final batch count.
  const overhead = JSON.stringify({...empty(), batch: {id: '0'.repeat(36), index: maxRevision, total: maxRevision}}).length
  let bytes = overhead
  function roomFor(item: Entry | Project | DayDraft) {
    // Measure the encoded JSON including escapes. A large manuscript or
    // draft travels alone. Never split an individual document across writes.
    const size = byteLength(JSON.stringify(item))
    if (overhead + size > 64 * 1024 ** 2) throw Error('One item exceeds the 64 MiB import limit.')
    let batch = batches.at(-1)
    if (!batch || bytes + size + 1 > 8 * 1024 ** 2) {
      batch = empty()
      batches.push(batch)
      bytes = overhead
    }
    bytes += size + 1
    return batch
  }
  for (const entry of data.entries) roomFor(entry).entries.push(entry)
  for (const project of data.projects) roomFor(project).projects.push(project)
  for (const draft of data.dayDrafts ?? []) roomFor(draft).dayDrafts.push(draft)
  return batches
}
