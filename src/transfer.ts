import { isRecord, isList, uuid, isProjectTarget, isCast, projectLook, validDraftCounts, validLegacyOrigins } from './types.ts'
import type { Backup, BackupHistory, Chapter, Credit, DatedChapter, DayDraft, Earned, Entries, Entry, ImportRequest, Project, TextRanges } from './types.ts'
import { blankEntry, countWords, dailyCount, fullDate, GOAL, recordImport, writingToday } from './journal.ts'
import { rangeKeys, validTokens, validRanges, validOrigins, validSources, validIds, validWordSet } from './origins.ts'
import { fitWriting, requestLimit } from './credit-size.ts'
import { withoutPlaces } from './places.ts'
import { importPassage, readDay } from './scenes.ts'

function checkedDate(date: unknown) {
  // Date.parse alone silently turns February 30 into a day in March.
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date.startsWith('0000') || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid entry date. Use YYYY-MM-DD.')
  }
  return date
}

function textEntry(date: unknown, text: unknown, activeMs = 0, title?: unknown): Entry {
  if (!validText(text, 2 * 1024 ** 2)) throw new Error('The entry contains invalid text or exceeds 2 MiB.')
  if (title !== undefined && !validText(title, 4096)) throw new Error('Invalid entry title.')
  return {
    ...blankEntry(checkedDate(date)), text, activeMs,
    ...(title === undefined ? {} : {title}),
  }
}

export function validEarned(value: unknown): value is Earned {
  if (!isRecord(value) || Object.keys(value).length > 256) return false
  try {
    return Object.entries(value).every(([key, date]) => /^[a-z][a-z0-9-]{0,63}$/.test(key) && checkedDate(date))
  } catch { return false }
}

export async function readWritingFile(file: File) {
  const bytes = await file.arrayBuffer()
  try {
    return new TextDecoder('utf-8', {fatal:true}).decode(bytes)
  } catch {
    throw new Error(`“${file.name}” contains invalid UTF-8. Save a copy as UTF-8 and try again.`)
  }
}

// Wordhoard compresses its automatic backups. Unpacked, one is read like a
// backup saved by hand. A small file can unpack to far more than memory holds,
// so count what comes out.
export const backupLimit = 512 * 1024 ** 2
export const isCompressed = (name: string) => /\.gz$/i.test(name)
export async function readCompressed(file: File, limit = backupLimit) {
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  const fail = (what: string) => {
    reader.cancel().catch(() => {})
    return new Error(`“${file.name}” ${what}`)
  }
  const decoder = new TextDecoder('utf-8', {fatal:true}), parts: string[] = []
  let isText = true
  for (let size = 0;;) {
    let part
    try { part = await reader.read() } catch { throw fail('is damaged or incomplete. Choose another backup.') }
    // The Mac app also keeps whole copies of the database beside these.
    if (!size && part.value && String.fromCharCode(...part.value.subarray(0, 16)) === 'SQLite format 3\0') {
      throw fail('is a copy of the whole journal, which Import can’t read. Choose a daily backup, with a date as its name, or see wordhoard.simonilincev.com/support for how to go back to this copy.')
    }
    // Damage can also turn text into something else, so read on to the end.
    if (isText) {
      try { parts.push(decoder.decode(part.value, {stream:!part.done})) } catch { isText = false }
    }
    if (part.done) break
    size += part.value.length
    if (size > limit) throw fail(`holds more than ${Math.floor(limit / 1024 ** 2)} MB of text, which is too much to import.`)
  }
  if (!isText || !/^\uFEFF?\s*\{/.test(parts[0] ?? '')) throw fail('isn’t a Wordhoard backup. Choose another file.')
  return {name:file.name.replace(/\.gz$/i, '').replace(/(?:\.json)?$/i, '.json'), data:parts.join('')}
}

function readBackup(source: string) {
  let backup: unknown
  try {
    backup = JSON.parse(source.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('The JSON backup is incomplete or invalid.')
  }
  if (!isRecord(backup) || !isList(backup.entries) ||
      (backup.version != null && backup.version !== 1 && backup.version !== 2)) {
    throw new Error('Choose a Wordhoard backup in a supported format.')
  }
  // Also accepts the server’s older unversioned snapshots. Never discard
  // version history just because the version tag is missing or inconsistent.
  if (backup.version !== 2 && ('goal' in backup || 'revisions' in backup || 'projectRevisions' in backup)) {
    throw new Error('Expected a version 2 backup.')
  }
  const {entries, projects, dayDrafts, earned, snapshotDates} = backup
  if (earned !== undefined && !validEarned(earned)) throw new Error('Invalid earned badges in the backup.')
  const history = backup.version === 2 ? backup : undefined
  return {entries, projects, dayDrafts, earned, recovery: backup.recovery === true, snapshotDates, history}
}

// Keep import errors specific before sending a single batch to the local server.
const maxTime = 253402300799999
const maxWords = 10_000_000
const maxChapters = 10_000
const maxManuscriptBytes = 16 * 1024 ** 2
const maxDuration = 366 * 86400000
const maxRevision = Number.MAX_SAFE_INTEGER - 1
const limits = [
  ['goal', 100_000], ['floor', maxWords], ['pageWords', maxWords], ['projectWords', maxWords], ['revision', maxRevision],
  ['journalBulk', maxWords], ['projectDeficit', maxWords],
  ['nonWriting', maxWords], ['projectNonWriting', maxWords], ['badgePeak', maxWords],
  ['badgeActiveMs', maxDuration],
  ['legacyCredit', maxWords], ['entered', maxWords], ['projectEntered', maxWords], ['projectGrowth', maxWords],
  ['journalEdits', maxWords], ['projectEdits', maxWords],
  ['updatedAt', maxTime], ['activeMs', maxDuration], ['breaks', 1e9], ['breaksAtGoal', 1e9], ['completedAt', maxTime],
  ['timeTo750Ms', maxDuration], ['startedAt', maxTime], ['peakWords', maxWords],
] as const
function within(value: unknown, limit: number, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= limit
}
export function validManuscripts(value:unknown):value is Record<string,number>{
  return isRecord(value) && Object.entries(value).every(([id,n])=>(id==='legacy' || uuid.test(id)) && within(n,maxWords,1))
}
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

export function validTimeline(value: unknown): value is Entry['timeline'] {
  return isList(value) && value.length <= 5000 && value.every(sample =>
    isList(sample) && sample.length === 2 &&
    within(sample[0], maxTime) && within(sample[1], maxWords))
}

function readRanges(doc: TextRanges & {text:string}, raw: Record<string, unknown>, keys: readonly (typeof rangeKeys)[number][]) {
  if (raw.ids !== undefined) {
    if (!validIds(raw.ids, raw.origins)) throw new Error('Invalid writing addresses.')
    doc.ids = raw.ids
  }
  for (const key of keys) {
    const value = raw[key]
    if (value === undefined) continue
    if (!validRanges(value, doc.text)) {
      const label = key === 'importRanges' ? 'imported' : key === 'writing' ? 'credited' : 'typed'
      throw new Error(`Invalid ${label} text ranges in the backup.`)
    }
    doc[key] = value
  }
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

function readEntries(entries: unknown[], defaults?: ImportDefaults) {
  return entries.map(item => {
    if (!isRecord(item)) throw new Error('Invalid backup entry.')
    const entry = textEntry(item.date, item.text, 0, item.title)
    if (item.origins !== undefined) {
      if (!validOrigins(item.origins, entry.text)) throw new Error('Invalid journal origins.')
      entry.origins = item.origins
    }
    if (item.tokens !== undefined) {
      if (!validTokens(item.tokens, entry.text, entry.origins)) throw new Error('Invalid journal word boundaries.')
      entry.tokens = item.tokens
    }
    if (item.survivors !== undefined) {
      if (!validWordSet(item.survivors)) throw new Error('Invalid closing word positions.')
      entry.survivors = item.survivors
    }
    if (item.live !== undefined) {
      if (!validWordSet(item.live)) throw new Error('Invalid journal word positions.')
      entry.live = item.live
    }
    if (item.manuscripts !== undefined) {
      if (!validManuscripts(item.manuscripts)) throw new Error('Invalid daily manuscript totals.')
      entry.manuscripts = item.manuscripts
    }
    readRanges(entry, item, ['typed', 'importRanges'])
    for (const [key, limit] of limits) {
      const value = item[key]
      if (value === undefined || (value === null && entry[key] === null)) continue
      const signed = key === 'projectGrowth' || key === 'journalEdits' || key === 'projectEdits'
      if (!within(value, limit, key === 'goal' ? 1 : signed ? -maxWords : 0)) {
        throw new Error(`Invalid ${key} in the backup entry for ${entry.date}.`)
      }
      entry[key] = value
    }
    for (const key of ['timeline', 'badgeTimeline', 'sessionTimeline'] as const) {
      const value = item[key]
      if (value === undefined) continue
      if (!validTimeline(value)) throw new Error(`Invalid ${key} in the backup entry for ${entry.date}.`)
      entry[key] = value
    }
    // An archived page can be the original legacy revision zero. Its text
    // and counters belong to history, even if it resembles an untracked import.
    if (!defaults) return entry
    if (item.goal === undefined) inferGoal(entry, defaults)
    // A Wordhoard backup can carry genuine credit from any day.
    // Treat only untracked text like a fresh import.
    if (!entry.origins && !entry.revision && (entry.text || entry.activeMs) && entry.entered === undefined &&
        entry.nonWriting === undefined && entry.projectNonWriting === undefined &&
        entry.badgePeak === undefined && entry.badgeTimeline === undefined &&
        entry.projectGrowth === undefined && entry.projectEntered === undefined &&
        entry.legacyCredit === undefined && entry.journalBulk === undefined && entry.projectDeficit === undefined && !entry.projectWords &&
        entry.startedAt == null && entry.completedAt == null && !entry.timeline.length && !item.peakWords) {
      recordImport(entry)
    } else if (item.peakWords === undefined) {
      entry.peakWords = dailyCount(entry)
    }
    return entry
  })
}

function checkedSplit(split: unknown, id: string) {
  if (!isRecord(split) || typeof split.from !== 'string' || !uuid.test(split.from) || split.from === id ||
      !within(split.at, maxTime) || !within(split.before, maxWords) || !within(split.words, maxWords) ||
      (split.midWord !== undefined && typeof split.midWord !== 'boolean')) throw new Error('Invalid chapter split.')
  return { from: split.from, date: checkedDate(split.date), at: split.at, before: split.before, words: split.words,
    ...(split.midWord === undefined ? {} : { midWord: split.midWord }) }
}

export function parseDayDrafts(filename: string, rawText: string): DayDraft[] {
  if (!/\.json$/i.test(filename)) return []
  return readDrafts(readBackup(rawText).dayDrafts)
}
const writingCounts = ['entered', 'growth', 'editGrowth', 'joinedCuts', 'joinedRewrites',
  'nonWriting', 'remainingImport', 'movedEntered', 'movedGrowth'] as const
const draftCounts = [...writingCounts, 'projectSize'] as const
export const chapterFields = [...draftCounts, 'origins', 'ids', 'activity', 'typed', 'kind', 'chapterWords', 'chapterOrder', 'split', 'splitIds', 'joinedIds'] as const
// Early manuscript totals have no associated chapter, prose or typed ranges.
export function validDraftContent(draft: DatedChapter) {
  return !!draft.chapterId || (!!draft.projectWords && !draft.title && !draft.text &&
    chapterFields.every(key => draft[key] === undefined))
}
function readDrafts(dayDrafts: unknown = []) {
  if (!isList(dayDrafts)) throw new Error('Invalid daily draft list in the backup.')
  // Old chapters can outlive their project. The server skips duplicate date/project/chapter keys.
  return dayDrafts.map((draft, index) => {
    if (!isRecord(draft) || typeof draft.projectId !== 'string' || !uuid.test(draft.projectId) ||
        typeof draft.chapterId !== 'string' || (draft.chapterId !== '' && !uuid.test(draft.chapterId)) ||
        !validText(draft.projectTitle, 4096) || !validText(draft.title, 4096) ||
        !validText(draft.text, maxManuscriptBytes) || !within(draft.updatedAt, maxTime) || !validDraftCounts(draft)) {
      throw new Error(`Invalid daily draft ${index + 1} in the backup.`)
    }
    const { projectId, chapterId, projectTitle, title, text, updatedAt } = draft
    const result: DayDraft = { date: checkedDate(draft.date), projectId, chapterId, projectTitle, title, text, updatedAt }
    readRanges(result, draft, ['typed'])
    if (draft.origins !== undefined) {
      if (!validOrigins(draft.origins, text)) throw new Error('Invalid draft origins.')
      result.origins = draft.origins
    }
    for (const key of ['chapterWords', 'projectWords', 'activity'] as const) {
      const value = draft[key]
      if (value === undefined) continue
      if (!within(value, maxWords)) throw new Error(`Invalid ${key} in daily draft ${index + 1}.`)
      result[key] = value
    }
    for (const key of draftCounts) if (draft[key] !== undefined) result[key] = draft[key]
    if (draft.kind !== undefined) result.kind = draft.kind
    if (draft.chapterOrder !== undefined) result.chapterOrder = draft.chapterOrder
    if (draft.split !== undefined) result.split = checkedSplit(draft.split, chapterId)
    for (const key of ['splitIds','joinedIds'] as const) {
      const ids=draft[key]
      if (ids===undefined) continue
      if (!isList(ids) || ids.length > 10_000) throw new Error('Invalid chapter list.')
      const seen = new Set([chapterId])
      result[key] = ids.map(id => uniqueId(id, seen, 'chapter'))
    }
    if (!validDraftContent(result)) {
      throw new Error(`Invalid manuscript total in daily draft ${index + 1}.`)
    }
    return result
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
  return currentProjects(readBackup(rawText))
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
  if (credit.live !== undefined) {
    if (!validWordSet(credit.live)) throw new Error('Invalid chapter word positions.')
    result.live = credit.live
  }
  if (credit.marks !== undefined) {
    if (!validMarks(credit.marks)) throw new Error('Invalid word credit.')
    result.marks = credit.marks
  }
  if (credit.clipboard !== undefined) {
    if (!validClipboard(credit.clipboard)) throw new Error('Invalid cut credit.')
    result.clipboard = credit.clipboard
  }
  for (const key of [...writingCounts, 'activity', 'base', 'baseActivity', 'imported', 'pastNonWriting', 'removed', 'pasted', 'cut',
    'chapterEntered', 'chapterGrowth'] as const) {
    const value = credit[key]
    if (value === undefined) continue
    const signed = key === 'growth' || key === 'chapterGrowth' || key === 'editGrowth' || key === 'movedEntered' || key === 'movedGrowth'
    if (!within(value, maxWords, signed ? -maxWords : 0)) throw new Error(`Invalid ${key} word count.`)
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

function currentProjects(backup: ReturnType<typeof readBackup>) {
  return readProjects(backup.projects, backup.history || backup.recovery ? 'current' : 'legacy')
}

function readProjects(projects: unknown = [], mode: 'current' | 'legacy' | 'history') {
  if (!isList(projects)) throw new Error('Invalid project list in the backup.')
  const projectIds = new Set<string>()
  return projects.map(project => {
    if (!isRecord(project) || !validText(project.title, 4096) ||
        project.kind !== 'story' && project.kind !== 'book' && project.kind !== 'script' || typeof project.archived !== 'boolean' ||
        !isList(project.chapters) || project.chapters.length > maxChapters) {
      throw new Error('A project in the backup is incomplete or invalid.')
    }
    // Both stores default unstamped current manuscripts on import. History
    // always needs its original revision number and timestamp.
    const { title, kind, archived, revision = 0, updatedAt = 0 } = project
    if (!within(revision, maxRevision) || !within(updatedAt, maxTime) ||
        (mode === 'history' && (revision === 0 || project.updatedAt === undefined))) {
      throw new Error('Invalid version number or timestamp.')
    }
    const id = uniqueId(project.id, mode === 'current' ? projectIds : new Set(), 'project')
    const chapterIds = new Set<string>()
    const chapters = project.chapters.map(chapter => {
      if (!isRecord(chapter) || typeof chapter.title !== 'string' || typeof chapter.text !== 'string') {
        throw new Error('Invalid chapter data.')
      }
      const id = uniqueId(chapter.id, chapterIds, 'chapter')
      const result: Chapter = { id, title: chapter.title, text: chapter.text }
      if (chapter.origins !== undefined) {
        if (!validLegacyOrigins(chapter.origins) && !validOrigins(chapter.origins, chapter.text)) throw new Error('Invalid word origins.')
        result.origins = chapter.origins
      }
      if (chapter.tokens !== undefined) {
        if (!validTokens(chapter.tokens, chapter.text, chapter.origins)) throw new Error('Invalid chapter word boundaries.')
        result.tokens = chapter.tokens
      }
      if (chapter.sources !== undefined) {
        if (!validSources(chapter.sources, chapter.origins)) throw new Error('Invalid chapter sources.')
        result.sources = chapter.sources
      }
      if (chapter.frozen !== undefined) {
        if (!within(chapter.frozen, maxWords)) throw new Error('Invalid chapter history.')
        result.frozen = chapter.frozen
      }
      readRanges(result, chapter, rangeKeys)
      if (chapter.credit !== undefined) result.credit = readCredit(chapter.credit)
      if (chapter.written !== undefined) {
        // Older backups may contain negative net counts.
        if (!within(chapter.written, maxWords, -maxWords)) throw new Error('Invalid chapter word count.')
        result.written = chapter.written
      }
      if (chapter.startedHere !== undefined) {
        if (typeof chapter.startedHere !== 'boolean') throw new Error('Invalid chapter origin.')
        result.startedHere = chapter.startedHere
      }
      if (chapter.firstPaste !== undefined) {
        const paste = chapter.firstPaste
        if (!isRecord(paste) || !within(paste.words, maxWords)) throw new Error('Invalid chapter origin.')
        result.firstPaste = { date: checkedDate(paste.date), words: paste.words }
      }
      if (chapter.split !== undefined) result.split = checkedSplit(chapter.split, id)
      if (chapter.joinedIds !== undefined) {
        if (!isList(chapter.joinedIds) || chapter.joinedIds.length > maxChapters) throw new Error('Invalid joined chapters.')
        const seen = new Set([id])
        result.joinedIds = chapter.joinedIds.map(key => uniqueId(key, seen, 'joined chapter'))
      }
      return result
    })
    if (chapters.some(c => c.split && !chapterIds.has(c.split.from))) {
      throw new Error('A chapter split refers to a missing chapter.')
    }
    const error = chapterError(chapters)
    if (error) throw new Error(error)
    const result: Project = { id, title, kind, revision, updatedAt, archived, chapters }
    if (project.target !== undefined) {
      if (!isProjectTarget(project.target)) throw new Error('Invalid manuscript target.')
      const { words, mode, deadline } = project.target
      result.target = { words, mode, ...(deadline ? { deadline } : {}) }
    }
    if (project.cast !== undefined) {
      if (!isCast(project.cast)) throw new Error('Invalid cast in the manuscript.')
      result.cast = project.cast.map(([name, as]) => [name, as])
    }
    Object.assign(result, projectLook(project))
    if (project.removedChapters !== undefined) {
      result.removedChapters = readRemovedChapters(project.removedChapters, chapterIds)
    }
    if (!chapters.length) {
      // Both stores use the same stable ID when opening an empty manuscript.
      let key = id
      while (chapterIds.has(key)) {
        const prefix = (parseInt(key.slice(0,4),16) + 1) % 65536
        key = prefix.toString(16).padStart(4,'0') + id.slice(4)
      }
      chapters.push({id:key, title:'', text:''})
    }
    if (project.legacyFloors !== undefined) {
      if (!isRecord(project.legacyFloors)) throw new Error('Invalid legacy chapter history.')
      result.legacyFloors = {}
      for (const [id, credit] of Object.entries(project.legacyFloors)) {
        if (!uuid.test(id)) throw new Error('Invalid legacy chapter ID.')
        result.legacyFloors[id] = readCredit(credit)
      }
    }
    if (project.bank !== undefined) {
      if (!validWordSet(project.bank)) throw new Error('Invalid chapter history.')
      result.bank = project.bank
    }
    if (project.frozen !== undefined) {
      if (!within(project.frozen, maxWords)) throw new Error('Invalid manuscript history.')
      result.frozen = project.frozen
    }
    if (project.written !== undefined) {
      if (!within(project.written, maxWords)) throw new Error('Invalid project word count.')
      result.written = project.written
    }
    if (project.credit !== undefined) result.credit = readCredit(project.credit)
    return result
  })
}

const textHeader = 'Wordhoard journal text v2'
const entryMarker = /^[ \t]*={3,}[ \t]*ENTRY[ \t]*={3,}[ \t]*(?:\n|$)/im
const bodyMarker = /^[ \t]*={3,}[ \t]*BODY[ \t]*={3,}[ \t]*(?:\n|$)/im
const dateHeader = /^[ \t]*={3,}[ \t]*DATE[ \t]*:/im

function readMonthly(source: string) {
  const sections = source.split(entryMarker)
  const escaped = sections.length > 1 && sections[0]?.trim() === textHeader
  if (sections.length > 1) {
    const preamble = sections.shift()?.trim()
    // Some monthly journal exports include this literal header before the first ENTRY line.
    if (preamble && !escaped && !/^All \d+ words entries for [^\n]+$/i.test(preamble)) {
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
    if (escaped) text = text.replace(/^\\(?=[ \t]*={3,}|\\)/gm, '')
    const field = fields.get('TITLE')
    let title: unknown = field && field !== fullDate(date) ? field : undefined
    if (escaped && field?.startsWith('"')) {
      try { title = JSON.parse(field) }
      catch { throw new Error(`Invalid title in entry ${index + 1}.`) }
    }
    return textEntry(date, text, Math.round(Number(minutes) * 60000), title)
  })
}

export function parseFile(filename: string, rawText: string, day?: string, goal = GOAL, existing?: Entries): Entry[] {
  const source = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!source.trim()) throw new Error('This file is empty.')
  if (source.includes('\0')) throw new Error('Choose a text, Markdown, or JSON file.')
  const today = day ?? writingToday(existing ?? new Map())
  const defaults = {today, goal, existing}
  if (/\.json$/i.test(filename)) return readEntries(readBackup(source).entries, defaults)
  let entries
  if (!/^(?:# [^\n]+\n\n)?\[wordhoard-chapter/.test(source) && (entryMarker.test(source) || dateHeader.test(source) || bodyMarker.test(source))) {
    entries = readMonthly(source)
  } else {
    const dates = filename.match(/(?<!\d)\d{4}-(?=[\d.-]|$)\d*(?:-\d+)?/g) ?? []
    if (dates.length > 1) throw new Error('Use just one date in the file name.')
    // A page saved as Markdown comes back as it was typed.
    const {title, text} = dates[0] && /\.(?:md|markdown)$/i.test(filename) ? readDay(source) : {text:importPassage(source)}
    entries = [textEntry(dates[0] ?? today, text.replace(/\r\n?/g, '\n'), 0, title)]
  }
  for (const entry of entries) {
    inferGoal(entry, defaults)
    // The monthly WORDS header describes visible text, including pastes.
    recordImport(entry)
  }
  return entries
}

function textTitle(entry: Entry) {
  // Keep even multiline titles on a single header line.
  if (entry.title === undefined) return fullDate(entry.date)
  return JSON.stringify(entry.title).replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')
}

export function exportText(entries: Entry[]) {
  return textHeader + '\n' + entries.map(entry => [
    '===== ENTRY =====',
    `=== DATE: ${entry.date} ===`,
    `=== TITLE: ${textTitle(entry)} ===`,
    `=== WORDS: ${countWords(entry.text)} ===`,
    `=== MINUTES: ${Math.round(entry.activeMs / 60000)} ===`,
    '=== BODY ===',
    withoutPlaces(entry.text).replace(/^(?=[ \t]*={3,}|\\)/gm, '\\'),
  ].join('\n')).join('\n\n')
}

export function exportBackup(source: Backup | Entry[], projects: Project[] = [], dayDrafts: DayDraft[] = [], earned?: Earned) {
  const backup: Backup = Array.isArray(source)
    ? {version:2, entries:source, projects, dayDrafts, earned, revisions:[], projectRevisions:[]}
    : source
  return JSON.stringify(backup, null, 2)
}

// Assign IDs at download so importing the same file twice still finds the
// first copy. Never transfer the original's counters, split links or revisions.
function recoveryProject({id, title, kind, archived, target, cast, chapters, ...rest}: Project, identify = (id: string) => id): Project {
  return {
    id: identify(id), title, kind, archived, revision: 0, updatedAt: 0, ...(target ? {target} : {}), ...(cast ? {cast} : {}), ...projectLook(rest),
    chapters: chapters.map(({id, title, text}) => ({id: identify(id), title, text})),
  }
}
export function exportRecovery(snapshots: {project: Project, date: string}[]) {
  const projects = snapshots.map(({project}) => recoveryProject(project, () => crypto.randomUUID()))
  const snapshotDates = snapshots.map(({date}) => date)
  return JSON.stringify({ version: 1, recovery: true, snapshotDates, entries: [], projects, dayDrafts: [] }, null, 2)
}

export function recoveryError(project: Project) {
  if (!validText(project.title, 4096)) return 'Invalid manuscript title.'
  if (!project.chapters.length) return 'This manuscript has no chapters.'
  if (project.target && !isProjectTarget(project.target)) return 'Invalid manuscript target.'
  return chapterError(project.chapters)
}

type CompleteImport = ImportRequest & {dayDrafts: DayDraft[]}

function checkVersions<T extends Entry | Project>(versions: T[], current: T[], key: (doc:T)=>string) {
  // Both stores reserve the upper half of the revision range for future saves.
  if (current.some(doc => doc.revision > maxRevision / 2))
    throw new Error('A revision number in this backup is too high to restore safely.')
  const parents = new Map(current.map(doc => [key(doc),Math.max(1,doc.revision)]))
  if (parents.size !== current.length) throw new Error('Duplicate document in the backup.')
  const seen = new Set<string>()
  for (const doc of versions) {
    const id = key(doc), version = id + '/' + doc.revision
    if (doc.revision >= (parents.get(id) ?? 0) || seen.has(version))
      throw new Error('Invalid or duplicate version in the backup.')
    seen.add(version)
  }
}

function readHistory(raw: Record<string,unknown>, entries: Entry[], projects: Project[]): BackupHistory {
  const {goal, revisions = [], projectRevisions = []} = raw
  if (goal !== undefined && !within(goal,100_000,1)) throw new Error('Invalid daily goal in the backup.')
  const history: BackupHistory = {version:2, revisions:[], projectRevisions:[], ...(goal && {goal})}
  // As on restore, either archive can be absent. Check duplicate current
  // documents even in automatic snapshots that omit both lists.
  if (!isList(revisions) || !isList(projectRevisions)) throw new Error('Invalid version history in the backup.')
  if (revisions.some(doc => !isRecord(doc) || !within(doc.updatedAt,maxTime) || !within(doc.revision,maxRevision)))
    throw new Error('Invalid version number or timestamp.')
  history.revisions = readEntries(revisions)
  history.projectRevisions = readProjects(projectRevisions, 'history')
  checkVersions(history.revisions, entries, entry => entry.date)
  checkVersions(history.projectRevisions, projects, project => project.id)
  return history
}

// Validate a large backup once. Keep the original entries intact for a goal retry.
export function previewImport(filename: string, data: string, today: string, goal = GOAL, existing?: Entries) {
  const backup = /\.json$/i.test(filename) ? readBackup(data) : null
  const entries: ImportRequest['entries'] = backup
    ? readEntries(backup.entries, {today, goal, existing})
    : parseFile(filename, data, today, goal, existing)
  const projects = backup ? currentProjects(backup) : [], dayDrafts = readDrafts(backup?.dayDrafts)
  const earned = backup?.earned
  const history = backup?.history && readHistory(backup.history, entries, projects)
  let recovery: string[] | undefined
  if (backup?.recovery) {
    if (history || entries.length || dayDrafts.length || !projects.length || (earned && Object.keys(earned).length))
      throw new Error('A recovered draft must contain manuscripts and no writing history.')
    const dates = backup.snapshotDates
    // Original recovery files held one undated copy.
    if (dates === undefined && projects.length === 1) recovery = []
    else if (isList(dates) && dates.length === projects.length) recovery = dates.map(checkedDate)
    else throw new Error('Invalid manuscript recovery dates.')
    projects.forEach((project, i) => { projects[i] = recoveryProject(project) })
  }
  function submit(defaults: ImportDefaults): CompleteImport {
    const days = entries.map(entry => {
      if (!entry.plainText) return entry
      const day = {...entry}
      inferGoal(day, defaults)
      return day
    })
    return {entries: days, projects, dayDrafts, ...(earned && {earned}), ...history}
  }
  return {today, entries, projects, dayDrafts, earned, submit, recovery, history}
}

export function parseImport(filename: string, data: string, today: string, goal = GOAL, existing?: Entries) {
  return previewImport(filename, data, today, goal, existing).submit({today, goal, existing})
}

export function importBatches(data: ImportRequest) {
  const batches: CompleteImport[] = []
  const empty = (): CompleteImport => ({entries: [], projects: [], dayDrafts: [],
    ...(data.version === 2 && {version:2, revisions:[], projectRevisions:[]})})
  // Reserve the sequence header even before we know the final batch count.
  const overhead = JSON.stringify({...empty(), batch: {id: '0'.repeat(36), index: maxRevision, total: maxRevision}}).length
  let bytes = overhead
  function add<T extends Entry | Project | DayDraft>(items:T[], rows:(batch:CompleteImport)=>T[] | undefined,
      reduced?:(item:T)=>void) {
    for (const [i, original] of items.entries()) {
      const {item,json} = fitWriting(original, requestLimit - overhead)
      // A lost reply is checked against exactly the version we uploaded.
      if (item !== original) {
        items[i] = item
        reduced?.(item)
      }
      rows(roomFor(byteLength(json)))?.push(item)
    }
  }
  function roomFor(size:number) {
    // Measure the encoded JSON including escapes. A large manuscript or
    // draft travels alone. Never split an individual document across writes.
    if (overhead + size > requestLimit) throw Error('One item exceeds the 64 MiB import limit.')
    let batch = batches.at(-1)
    if (!batch || bytes + size + 1 > 8 * 1024 ** 2) {
      batch = empty()
      batches.push(batch)
      bytes = overhead
    }
    bytes += size + 1
    return batch
  }
  // Keep the open page's share in sync before staging it. Otherwise merge
  // reconciliation would write a new revision just to lower this count.
  add(data.projects,b=>b.projects,book=>{
    const i = data.entries.findIndex(e=>e.date === book.credit?.date)
    const page = data.entries[i], prior = page?.manuscripts?.[book.id]
    if (!page || page.survivors || !prior) return
    const words = Math.max(0,(book.credit?.words ?? 0) - (book.credit?.base ?? 0))
    if (words >= prior) return
    const manuscripts = {...page.manuscripts}
    if (words) manuscripts[book.id] = words
    else delete manuscripts[book.id]
    data.entries[i] = {...page,manuscripts,projectWords:Math.max(0,page.projectWords-prior+words)}
  })
  add(data.entries,b=>b.entries)
  add(data.dayDrafts ?? [],b=>b.dayDrafts)
  add(data.revisions ?? [],b=>b.revisions)
  add(data.projectRevisions ?? [],b=>b.projectRevisions)
  if (data.earned || data.goal !== undefined) {
    const metadata = {earned:data.earned, goal:data.goal}
    if (!batches.length || bytes + byteLength(JSON.stringify(metadata)) > 8 * 1024 ** 2) batches.push(empty())
    const last = batches.at(-1)
    if (last && data.earned) last.earned = data.earned
    if (last && data.goal !== undefined) last.goal = data.goal
  }
  return batches
}
