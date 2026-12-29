// Dates after an @. A date written out in full, such as "@December 31, 2026",
// is a link to that day. The text stays plain: nothing is stored beside it,
// so every version of the app shows the same words, and a date typed by hand
// works like a chosen one. A date without its year, or "@today", would mean
// another day later on. Neither is a link, and neither is 12/31/2026, which
// is read differently from country to country.
import { dateOf, iso, pad, shift } from './journal.ts'

const english = ['en-US', 'en-GB']
// The languages of the reader, most preferred first. English follows, since
// the app is in English and a journal can move between devices.
export function readerLanguages(): readonly string[] {
  const own = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]
  return [...new Set([...own.slice(0, 3), ...english])].filter(tag => {
    try { return !!tag && Intl.DateTimeFormat.supportedLocalesOf(tag).length > 0 } catch { return false }
  })
}
export const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[‘’]/g, "'").replace(/[“”„]/g, '"').toLowerCase()
const quoted = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const calendar = {calendar:'gregory', numberingSystem:'latn', timeZone:'UTC'} as const
const long = {...calendar, day:'numeric', month:'long', year:'numeric'} as const
const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day, 12))

// Only a day that exists. February 30 stays as typed.
export function realDay(year: number, month: number, day: number) {
  const text = [String(year).padStart(4, '0'), pad(month), pad(day)].join('-')
  return year > 0 && month > 0 && month < 13 && day > 0 && day < 32 && iso(dateOf(text)) === text ? text : undefined
}

interface Reading { forms: {re: RegExp, order: string}[], months: Map<string, number>, tag: string }
// Built once for a set of languages, and only when a text has an @ in it.
const readings = new Map<string, Reading>()
function reading(languages = readerLanguages()): Reading {
  const key = languages.join()
  const known = readings.get(key)
  if (known) return known
  const months = new Map<string, number>(), written = new Set<string>()
  const part = (tag: string, options: Intl.DateTimeFormatOptions, month: number) =>
    new Intl.DateTimeFormat(tag, {...calendar, ...options}).formatToParts(utc(2026, month, 1)).find(p => p.type === 'month')?.value ?? ''
  for (const tag of languages) for (let i = 0; i < 12; i++) {
    // Some languages write a month differently beside its day.
    for (const month of ['long', 'short'] as const) for (const beside of [{day:'numeric'} as const, {}]) {
      const own = part(tag, {month, ...beside}, i).replace(/\.$/, ''), name = fold(own)
      if (name.length < 3 || /\d/.test(name)) continue
      if (!months.has(name)) months.set(name, i + 1)
      // With its accents, however they are encoded, and without them.
      for (const form of [name, own.normalize('NFC').toLowerCase(), own.normalize('NFD').toLowerCase()]) written.add(form)
    }
  }
  const month = '(' + [...written].sort((a, b) => b.length - a.length).map(quoted).join('|') + ')\\.?'
  const day = '(\\d{1,2})(?:st|nd|rd|th|er|º|ª|\\.)?', year = '(\\d{4})', of = '\\s+(?:(?:de|of|del)\\s+)?'
  const end = '(?![\\p{L}\\p{N}_]|[-/:]\\d)'
  const forms = [
    ['(\\d{4})-(\\d{2})-(\\d{2})' + end, 'ymd'],
    ['(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s?(\\d{4})' + end, 'dmy'],
    [month + '\\s+' + day + ',?\\s+' + year + end, 'mdy'],
    [day + of + month + ',?' + of + year + end, 'dmy'],
    ['(\\d{4})\\s?[年년]\\s?(\\d{1,2})\\s?[月월]\\s?(\\d{1,2})\\s?[日일]', 'ymd'],
  ].map(([source = '', order = '']) => ({re:new RegExp(source, 'iuy'), order}))
  // Whatever else is usual in a language, such as "2026. december 31."
  for (const tag of languages) {
    let order = '', source = ''
    for (const {type, value} of new Intl.DateTimeFormat(tag, long).formatToParts(utc(2026, 11, 28))) {
      if (type === 'literal') source += value.split(/\s+/).map(quoted).join('\\s+')
      else if (type === 'year' || type === 'day') { order += type[0]; source += type === 'year' ? year : '(\\d{1,2})' }
      else if (type === 'month') { order += 'm'; source += /\d/.test(value) ? value.split(/\d+/).map(quoted).join('(\\d{1,2})') : month }
      else source += quoted(value)
    }
    if (order.length === 3 && !forms.some(form => form.re.source === source + end)) forms.push({re:new RegExp(source + end, 'iuy'), order})
  }
  const result = {forms, months, tag:languages[0] ?? 'en-US'}
  readings.set(key, result)
  return result
}

function dateAt(text: string, at: number, {forms, months}: Reading): {day: string, end: number} | undefined {
  let longest: {day: string, end: number} | undefined
  for (const {re, order} of forms) {
    re.lastIndex = at
    const m = re.exec(text)
    if (!m || re.lastIndex <= (longest?.end ?? 0)) continue
    const end = re.lastIndex
    const value = (part: string) => {
      const found = m[order.indexOf(part) + 1] ?? ''
      return /^\d+$/.test(found) ? Number(found) : months.get(fold(found)) ?? 0
    }
    const day = realDay(value('y'), value('m'), value('d'))
    if (day) longest = {day, end}
  }
  return longest
}

export interface DateLink { day: string, start: number, end: number }
// An @ inside a word belongs to an address or a handle.
export const startsWord = (before: string) => !before || /[\s([{<"'“‘«„—–*_~=|，。、：「（]$/u.test(before)
export function dateLinks(text: string, languages?: readonly string[]): DateLink[] {
  const found: DateLink[] = []
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (!startsWord(text.slice(0, at).slice(-1))) continue
    const date = dateAt(text, at + 1, reading(languages))
    if (date) found.push({day:date.day, start:at, end:date.end})
  }
  return found
}

// The date in the words of the reader. A language whose form isn't read back
// as the same day gets the international one.
export function dateText(day: string, languages = readerLanguages()) {
  const read = reading(languages)
  const text = new Intl.DateTimeFormat(read.tag, long).format(Date.parse(day)).replace(/\s/g, ' ')
  const again = dateAt(text, 0, read)
  return again?.day === day && again.end === text.length ? text : day
}
export const weekdayText = (day: string) => new Intl.DateTimeFormat('en-US', {weekday:'long', timeZone:'UTC'}).format(Date.parse(day))

export interface DateChoice {
  day: string
  // Today, Tomorrow or Yesterday
  name?: string
  // What was typed already says this and nothing else.
  exact?: boolean
}
const near = [['Today', 0], ['Tomorrow', 1], ['Yesterday', -1]] as const
const names = new Map<string, {near: string[][], weekdays: string[][], monthFirst: boolean}>()
function dayNames(languages: readonly string[]) {
  const key = languages.join()
  let found = names.get(key)
  if (!found) {
    const relative = languages.map(tag => new Intl.RelativeTimeFormat(tag, {numeric:'auto'}))
    const order = new Intl.DateTimeFormat(languages[0], {day:'numeric', month:'numeric'}).formatToParts(utc(2026, 11, 28))
    found = {near:near.map(([name, offset]) => [...new Set([fold(name), ...relative.map(r => fold(r.format(offset, 'day')))])]),
      weekdays:Array.from({length:7}, (_, i) => [...new Set(languages.flatMap(tag => (['long', 'short'] as const)
        .map(weekday => fold(new Intl.DateTimeFormat(tag, {weekday, timeZone:'UTC'}).format(utc(2026, 1, 1 + i))).replace(/\.$/, ''))))]),
      monthFirst:order.findIndex(p => p.type === 'month') < order.findIndex(p => p.type === 'day')}
    names.set(key, found)
  }
  return found
}
const distance = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b))

// The days meant by what stands after the @. A date without its year offers
// the nearest one first, then the next nearest. A number alone is a time or a
// price far more often than a day.
export function dateChoices(typed: string, today: string, languages = readerLanguages()): DateChoice[] {
  const q = fold(typed).trim().replace(/\s+/g, ' ')
  if (/^\s/.test(typed)) return []
  const words = dayNames(languages)
  if (!q) return near.map(([name, offset]) => ({name, day:shift(today, offset)}))
  const found = near.flatMap(([name, offset], i): DateChoice[] => {
    const spelled = words.near[i] ?? []
    return spelled.some(word => word.startsWith(q)) ? [{name, day:shift(today, offset), exact:spelled.includes(q)}] : []
  })

  const [, side = '', weekday = ''] = /^(?:(next|last|this) )?(.+)$/.exec(q) ?? []
  const index = weekday.length > 2 ? words.weekdays.findIndex(list => list.some(name => name.startsWith(weekday))) : -1
  if (index >= 0) {
    const now = dateOf(today).getDay(), ahead = (index - now + 7) % 7
    const exact = !!words.weekdays[index]?.includes(weekday) && weekday.length > 3 || !!side
    // "Next Friday" is the one of next week, as a week starts on Monday.
    const week = shift(today, (index + 6) % 7 - (now + 6) % 7)
    const days = side === 'next' ? [shift(week, 7), shift(today, ahead || 7)]
      : side === 'last' ? [shift(today, ahead - 7), shift(week, -7)]
      : side === 'this' ? [week, shift(today, ahead)]
      : ahead ? [shift(today, ahead), shift(today, ahead - 7)] : [today, shift(today, 7), shift(today, -7)]
    found.push(...[...new Set(days)].map(day => ({day, exact})))
  }

  const day = '(\\d{1,2})(?:st|nd|rd|th|\\.)?', month = '([^\\d\\s.,/-]{3,})\\.?', year = '(?:,? ?(\\d{0,4}))?'
  const read = (source: string) => new RegExp('^' + source + '$', 'u').exec(q)
  const {months} = reading(languages)
  const numbers = (m: string, d: string, y = '', exact = true) => {
    const named = /^\d+$/.test(m) ? [Number(m)] : [...new Set([...months].filter(([name]) => name.startsWith(m)).map(([, n]) => n))]
    for (const n of named) {
      if (y.length === 4) {
        const date = realDay(Number(y), n, Number(d))
        if (date) found.push({day:date, exact})
        continue
      }
      const now = Number(today.slice(0, 4))
      // Leap days are up to eight years apart.
      const days = Array.from({length:17}, (_, i) => now - 8 + i).filter(value => String(value).startsWith(y) || y.length === 2 && String(value).endsWith(y))
        .flatMap(value => realDay(value, n, Number(d)) ?? []).sort((a, b) => distance(a, today) - distance(b, today))
      found.push(...days.slice(0, 2).map(date => ({day:date, exact:exact && named.length === 1})))
    }
  }
  let m
  if ((m = read('(\\d{4})-(\\d{1,2})-(\\d{1,2})'))) numbers(m[2] ?? '', m[3] ?? '', m[1])
  else if ((m = read('(\\d{1,2})\\. ?(\\d{1,2})\\. ?(\\d{0,4})'))) numbers(m[2] ?? '', m[1] ?? '', m[3])
  else if ((m = read('(\\d{1,2})/(\\d{1,2})(?:/(\\d{0,4}))?'))) {
    const [a = '', b = ''] = m.slice(1)
    if (words.monthFirst) numbers(a, b, m[3], m[3]?.length === 4)
    else numbers(b, a, m[3], m[3]?.length === 4)
  } else if ((m = read('(\\d{4}) ?[年년] ?(\\d{1,2}) ?[月월] ?(\\d{1,2}) ?[日일]?'))) numbers(m[2] ?? '', m[3] ?? '', m[1])
  else if ((m = read(month + ' ' + day + year))) numbers(m[1] ?? '', m[2] ?? '', m[3])
  else if ((m = read(day + ' ?(?:de |of |del )?' + month + '(?:,? (?:de |of |del )?(\\d{0,4}))?'))) numbers(m[2] ?? '', m[1] ?? '', m[3])
  if (!found.length) {
    const date = dateAt(typed, 0, reading(languages))
    if (date?.end === typed.trimEnd().length) found.push({day:date.day, exact:true})
  }
  return found.filter((choice, i) => found.findIndex(other => other.day === choice.day) === i).slice(0, 5)
}
