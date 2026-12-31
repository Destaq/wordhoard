// Books need three things from a language: where words may break at the end
// of a line, which quotation marks to print and the code for the file itself.
const common: Record<string, string> = {
  en: 'the and of was that his her with had not you she they were said',
  de: 'der die und das nicht sie ist ein ich mit den war auf eine dem auch',
  fr: 'les des est que une dans qui pas elle vous pour était avec nous sur mais',
  es: 'los que las una con por para del como pero había más ella muy sus',
  it: 'che non per una sono con era come più della gli nel anche aveva suo',
  pt: 'que não uma com para mais por como ela seu foi dos mas era você',
  nl: 'het een van niet dat zijn haar maar hij met ook was naar voor aan',
  pl: 'nie się jest że był jak ale jego tylko była przez jej już tak ich',
  cs: 'že se byl ale jsem jako když jeho její bylo nebo ještě která jen byla',
  sk: 'že sa bol ale som ako keď jeho bolo alebo ešte ktorá len bola nie',
  sv: 'och att det som inte jag hon var för med han den sig men ett',
  da: 'og det ikke jeg var til hun han med der den som af på blev',
  nb: 'og det ikke jeg var til hun han med som ble noe etter bare meg',
  fi: 'ja oli hän että mutta kun niin minä ollut sen hänen joka olin ovat vain',
  ro: 'și nu că era mai din care pentru sunt fost este într ea lui cum',
  hu: 'hogy nem egy volt csak még meg már mint azt vagy neki olyan amikor ez',
  hr: 'je nije bio što kao sam ali bila koji samo kad ili bilo ne još',
  sl: 'je bil pa da tudi kot ni bila sem ko kaj samo bilo če ki',
  tr: 'bir ve bu için çok gibi ama daha değil sonra kadar ne olan dedi var',
  ru: 'и не что он на как было она его это все но был ее',
  uk: 'і не що він на як було вона його це все але був її та',
  bg: 'и не че той на как беше тя го това все но си ще от',
}
const scripts: [string, RegExp][] = [
  ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu], ['ko', /\p{Script=Hangul}/gu], ['zh', /\p{Script=Han}/gu],
  ['ar', /\p{Script=Arabic}/gu], ['he', /\p{Script=Hebrew}/gu], ['th', /\p{Script=Thai}/gu],
  ['hi', /\p{Script=Devanagari}/gu], ['el', /\p{Script=Greek}/gu],
]

export const rightToLeft = (language: string) => language === 'ar' || language === 'he'

// Read a sample from the whole book, since a novel can open with a letter in
// another language.
export function bookLanguage(texts: readonly string[], locale = 'en-US') {
  const step = Math.max(1, Math.ceil(texts.length / 40))
  const sample = texts.filter((_, i) => i % step === 0).map(text => text.slice(0, 4000)).join('\n')
  const letters = sample.match(/\p{L}/gu)?.length ?? 0
  for (const [language, script] of scripts)
    if ((sample.match(script)?.length ?? 0) > letters * (language === 'ja' ? .1 : .3)) return language
  const counts = new Map<string, number>()
  for (const [word] of sample.toLowerCase().matchAll(/\p{L}+/gu)) counts.set(word, (counts.get(word) ?? 0) + 1)
  let best = '', most = 0
  for (const [language, words] of Object.entries(common)) {
    const score = words.split(' ').reduce((n, word) => n + (counts.get(word) ?? 0), 0)
    if (score > most) { best = language; most = score }
  }
  const home = /^en-(?:GB|IE|AU|NZ|ZA|IN)\b/i.test(locale) ? 'en-GB' : 'en-US'
  // A few words in one language aren't enough to change every line of a book.
  return best && best !== 'en' && most > 2 ? best : home
}

const cache = new Map<string, Promise<(word: string) => number[]>>()
const files = new Set(['en-us', 'en-gb', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'sv', 'da', 'fi', 'ru', 'uk', 'el'])
const exceptions: Record<string, string[]> = {
  'en-us': ['as-so-ciate', 'as-so-ciates', 'dec-li-na-tion', 'oblig-a-tory', 'phil-an-thropic', 'dem-o-crat', 'dem-o-crats', 'dem-o-cratic', 'present', 'presents',
    'project', 'projects', 'reci-procity', 're-cog-ni-zance', 'ref-or-ma-tion', 'ret-ri-bu-tion', 'ta-ble'],
}

export type Load = (path: string) => Promise<Uint8Array<ArrayBuffer>>

// Returns the places inside a word where a line can end.
export function hyphenator(language: string, load: Load): Promise<(word: string) => number[]> {
  const key = language.toLowerCase()
  if (key === 'cs' || key === 'sk') return Promise.resolve(syllables)
  if (!files.has(key)) return Promise.resolve(() => [])
  let found = cache.get(key)
  if (!found) {
    found = load('hyphen/' + key + '.txt').then(bytes => patterns(new TextDecoder().decode(bytes), exceptions[key], key.startsWith('en') ? 3 : 2))
    cache.set(key, found)
    found.catch(() => cache.delete(key))
  }
  return found
}

// Liang's method, as in TeX. Digits between the letters of each pattern vote
// for (odd) or against (even) a break there.
export function patterns(source: string, special: readonly string[] = [], right = 2) {
  const rules = new Map<string, number[]>()
  let longest = 0
  for (const pattern of source.split(/\s+/)) {
    if (!pattern) continue
    let letters = ''
    const votes = [0]
    for (const c of pattern) {
      if (c >= '0' && c <= '9') votes[votes.length - 1] = Number(c)
      else { letters += c; votes.push(0) }
    }
    rules.set(letters, votes)
    longest = Math.max(longest, letters.length)
  }
  const known = new Map(special.map(word => {
    const at: number[] = []
    let n = 0
    for (const part of word.split('-').slice(0, -1)) at.push(n += part.length)
    return [word.replaceAll('-', ''), at]
  }))
  return (word: string) => {
    const lower = word.toLowerCase().replaceAll('’', "'")
    if (lower.length !== word.length) return []
    let breaks = known.get(lower)
    if (!breaks) {
      const text = '.' + lower + '.', votes = new Uint8Array(text.length + 1)
      for (let i = 0; i < text.length; i++) for (let n = 1; n <= longest && i + n <= text.length; n++) {
        const rule = rules.get(text.slice(i, i + n))
        if (rule) for (const [k, vote] of rule.entries()) if (vote > (votes[i + k] ?? 0)) votes[i + k] = vote
      }
      breaks = []
      for (let i = 2; i <= lower.length - right; i++) if ((votes[i + 1] ?? 0) & 1) breaks.push(i)
      known.set(lower, breaks)
    }
    return breaks
  }
}

// Czech and Slovak divide by syllable. Break before a consonant and its
// vowel, and inside a group of consonants that couldn't start a word.
const vowel = /[aeiouyáéíóúůýěäôľĺŕ]/, onset = /^(?:[bpvfkgdthcs][rlř]|s[tkpvmn]|š[tkpvl]|[zv][dlnr]|[dt]v|kv|hv|ch|ml|mn|př|tř|kř|stř|str|skr|spr)$/
export function syllables(word: string) {
  const text = word.toLowerCase(), breaks: number[] = []
  if (text.length !== word.length) return []
  for (let i = 1; i < text.length - 2; i++) {
    if (!vowel.test(text.charAt(i - 1)) || vowel.test(text.charAt(i))) continue
    let end = i
    while (end < text.length && !vowel.test(text.charAt(end))) end++
    if (end >= text.length) break
    const group = text.slice(i, end)
    const at = group.length === 1 || onset.test(group) ? i : group.startsWith('ch') ? i + 2 : i + 1
    if (at >= 2 && at <= text.length - 2) breaks.push(at)
  }
  return breaks
}

// Around speech, then around a quotation inside it.
export type Marks = readonly [open: string, close: string, openInner: string, closeInner: string, language?: string]
const marks: Record<string, Marks> = {
  en: ['“', '”', '‘', '’'], sv: ['”', '”', '’', '’'], fi: ['”', '”', '’', '’'],
  pl: ['„', '”', '‚', '’'], ro: ['„', '”', '«', '»'], hu: ['„', '”', '»', '«'],
  fr: ['«\xa0', '\xa0»', '“', '”'], ja: ['“', '”', '‘', '’'],
}
for (const language of ['de', 'cs', 'sk', 'sl', 'hr', 'bg']) marks[language] = ['„', '“', '‚', '‘']
for (const language of ['ru', 'uk']) marks[language] = ['«', '»', '„', '“']
for (const language of ['it', 'es', 'pt', 'el', 'nb']) marks[language] = ['«', '»', '“', '”']

export const quoteMarks = (language: string): Marks => marks[language.slice(0, 2)] ?? marks.en!

// Words that begin with an apostrophe. Some of them are other words in German,
// and 'Er or 'Ow can be what someone says.
const dropped = /^(?:\d\ds?|tisn?|twasn?|tweren?|twouldn?|twill|em|til|cause|cos|course|bout|round|neath|fraid|nough|n)(?![\p{L}\p{N}])/iu
const dialect = /^(?:[Ii]m|[Ee]llo|er|ow|(?:Er|Ow)(?!\s*[!?,.…—–-]))(?![\p{L}\p{N}])/u
export const elided = (text: string, language: string) => dropped.test(text) || language.startsWith('en') && dialect.test(text)

// The names of the contents and notes pages.
const pageNames: Record<string, [string, string]> = {
  en:['Contents', 'Notes'], cs:['Obsah', 'Poznámky'], sk:['Obsah', 'Poznámky'], de:['Inhalt', 'Anmerkungen'], fr:['Table des matières', 'Notes'],
  es:['Índice', 'Notas'], it:['Indice', 'Note'], pt:['Índice', 'Notas'], nl:['Inhoud', 'Noten'], pl:['Spis treści', 'Przypisy'],
  sv:['Innehåll', 'Noter'], da:['Indhold', 'Noter'], fi:['Sisällys', 'Viitteet'], ru:['Оглавление', 'Примечания'], uk:['Зміст', 'Примітки'],
  he:['תוכן העניינים', 'הערות'], ar:['المحتويات', 'ملاحظات'],
}
export function namesFor(language: string) {
  const [contents, notes] = pageNames[language.slice(0, 2)] ?? pageNames.en!
  return {contents, notes}
}

// Addresses stay as they were typed, or they'd lead nowhere. While the text
// around one is set, a rare letter stands for it, and for itself.
const stand = 'ʘ', addresses = /(?:\b[a-z][a-z\d+]{0,20}:\/\/|\bwww\.)(?:[^\s\0<>"]|"(?=[\p{L}\p{N}&=]))*[^\s\0<>"'.,;:!?)\]}]|\b\w[\w.+'-]{0,63}@\w[\w-]{0,63}(?:\.\w[\w-]{0,63}(?<=\w))+|ʘ/giu

// Set typewriter quotes, dashes and dots the way a book prints them. Changing
// only the copy being exported leaves the writer's own text alone.
export function typeset(parts: readonly string[], language: string) {
  if (!parts.length) return []
  const kept: string[] = []
  const text = parts.map(part => part.replaceAll('\0', '')).join('\0').replace(addresses, address => { kept.push(address); return stand }), [open, close, openInner, closeInner] = quoteMarks(language)
  let double = false, single = false
  const beside = (at: number, step: number) => {
    let i = at + step
    while (text[i] === '\0') i += step
    return text.charAt(i)
  }
  const quoted = text.replace(/["']/g, (mark, at: number) => {
    const before = beside(at, -1), after = beside(at, 1)
    const starts = !before || /[\s([{—–\-“‘„‚«"']/.test(before), ends = !after || /\s/.test(after)
    if (mark === '"') {
      if (/\d/.test(before) && !double) return '″'
      double = starts && !ends || !double && !ends && !/[\p{L}\p{N}]/u.test(before)
      return double ? open : close
    }
    if (/[\p{L}\p{N}]/u.test(before) && /\p{L}/u.test(after)) return '’'
    if (/\d/.test(before) && !single) return '′'
    if (starts && !ends && !elided(text.slice(at + 1, at + 40).replaceAll('\0', ''), language)) { single = true; return openInner }
    if (!single || starts) return '’'
    single = false
    return closeInner
  })
  const tight = language === 'cs' || language === 'sk' || language === 'pl'
  return quoted.replace(/(?<!-)-{2,3}(?!-)/g, '—').replace(/(?<!\.)\.{3}(?!\.)/g, '…')
    // Keep marks with their word, so none starts a line on its own.
    .replace(/(?<=«) | (?=[»!?;:](?:[\s\0”"]|$))/g, '\xa0')
    .replace(tight ? /(?<=(?:^|[\s\0(„])[ksvzouaiKSVZOUAIw]) (?=\S)/g : /(?!)/g, '\xa0')
    .replaceAll(stand, () => kept.shift() ?? '')
    .split('\0')
}
