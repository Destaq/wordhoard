import { host } from './host.ts'
import { words } from './icon-words.ts'
import { straighten } from './quotes.ts'

export interface IconChoice { name: string, label: string, group: string }
interface Term { text: string, stem: string }
// A word or phrase that finds an icon. Early ones say best what it stands for.
interface Entry { terms: Term[], text: string, weight: number, named: boolean }
interface Icon extends IconChoice { entries: Entry[] }

// Both spellings find the same words.
const spellings: [RegExp, string][] = [
  [/(col|fav|hon|harb|neighb|lab|hum|rum|arm|val|behavi|flav|parl|sav|glam|vap|od)our/g, '$1or'], [/theatre/g, 'theater'], [/centre/g, 'center'],
  [/\bgrey/g, 'gray'], [/aeroplane/g, 'airplane'], [/jewellery/g, 'jewelry'], [/\bcosy/g, 'cozy'], [/pyjama/g, 'pajama'], [/plough/g, 'plow'],
  [/whisky/g, 'whiskey'], [/(def|off|lic|pret)ence/g, '$1ense'], [/\bmum(s|my)?\b/g, 'mom$1'], [/maths/g, 'math'], [/\btyre/g, 'tire'],
  [/(trave|counse|jewe|marve)ll(e|i)/g, '$1l$2'], [/([a-z]{3})is(e|ed|es|ing|ation)\b/g, '$1iz$2'], [/spectre/g, 'specter'], [/catalogue/g, 'catalog'],
]
export function fold(text: string) {
  text = straighten(text.toLowerCase()).normalize('NFD').replace(/\p{M}/gu, '').replace(/'s?\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  for (const [from, to] of spellings) text = text.replace(from, to)
  return text
}

// "Wolves" and "wolf", "sailing" and "sail". Only compared with one another.
function stem(word: string) {
  if (word.length > 4) {
    if (word.endsWith('ies')) word = word.slice(0, -3) + 'y'
    else if (word.endsWith('ves')) word = word.slice(0, -3) + 'f'
    else if (/(ss|sh|ch|x|z)es$/.test(word)) word = word.slice(0, -2)
  }
  if (word.length > 3 && /[^siu]s$/.test(word)) word = word.slice(0, -1)
  const ending = /^(.*[aeiouy].*?)(ing|ed)$/.exec(word)
  if (ending?.[1] && ending[1].length > 2) {
    // "Baking" comes from "bake". "Caring" has nothing to do with "car".
    word = ending[1].length === 3 ? ending[1] + 'e' : ending[1].replace(/([bdgklmnprt])\1$/, '$1')
  }
  return word.length > 4 ? word.replace(/e$/, '') : word
}
const small = new Set('a an the of in on at because however moreover although if as so to for from with by and or my your his her their our is it its about be was were are not'.split(' '))
const genre = new Set('book novel story tale fiction'.split(' '))
function terms(text: string) {
  const all = text.split(' ').filter(Boolean).map(text => ({text, stem:stem(text)}))
  const most = all.filter(t => !small.has(t.text)), main = most.filter(t => !genre.has(t.stem === 'stori' ? 'story' : t.stem))
  return main.length ? main : most.length ? most : all
}

// Apple counts a picture of a weapon, a drink or a drug toward the age rating,
// and the apps in the App Store are rated 4+. They don't offer these. A manuscript
// from a backup or another device that has one still shows it.
export const notForStore = new Set(('sword swords axe bomb bow-arrow crosshair pocket-knife beer martini wine bottle-wine ' +
  'cigarette pill syringe').split(' '))
const icons: Icon[] = words.flatMap(([group, lines]) => lines.trim().split('\n').map(line => {
  const [name = '', label = '', list = ''] = line.split('|'), found = [label, ...list.split(', ')]
  return {name, label, group, entries:found.map((entry, i) => {
    const text = fold(entry)
    return {text, terms:text.split(' ').map(text => ({text, stem:stem(text)})), weight:1 - i / found.length, named:i === 0}
  })}
})).filter(icon => host.platform !== 'ios' && !host.store || !notForStore.has(icon.name))
export const choices: readonly IconChoice[] = icons
/** The single words of every list, once each, for the app to compare with what was typed. */
export const vocabulary = [...new Set(icons.flatMap(icon => icon.entries.flatMap(e => e.terms.length === 1 && e.text.length > 2 ? e.text : [])))]
const places = new Map(vocabulary.map((word, i) => [word, i]))

// One letter wrong, missing or too many, or two in the wrong order.
export function nearly(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1 || a === b) return a === b
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const rest = (x: string, y: string) => a.slice(i + x.length) === b.slice(i + y.length)
  const swapped = a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  return rest('x', '') || rest('', 'x') || rest('x', 'x') || swapped
}

// How well one typed word fits one word of the list. A guess allows for a slip
// or another ending.
function fit(typed: Term, word: Term, guess: boolean) {
  if (typed.text === word.text) return 6
  if (typed.stem === word.stem) return 5.5
  if (typed.text.length > 1 && word.text.startsWith(typed.text)) return typed.text.length > 2 ? 4 : 3
  if (!guess) return 0
  if (word.stem.length > 3 && typed.stem.startsWith(word.stem) && typed.stem.length - word.stem.length < 4) return 2
  return typed.text.length > 3 && word.text.length > 3 && nearly(typed.text, word.text) ? 1.5 : 0
}
const named = 3
function score(term: Term, icon: Icon, guess = false) {
  let best = 0
  for (const entry of icon.entries) for (const word of entry.terms) {
    const value = fit(term, word, guess)
    if (value) best = Math.max(best, value - (entry.terms.length > 1 ? .8 : 0) + entry.weight + (entry.named ? named : 0))
  }
  return best
}

export interface Found {
  // Icons that fit every word typed, those that fit some, and those that fit
  // only if the writer made a slip. Best first.
  sure: string[], some: string[], slips: string[]
}
export function findIcons(query: string): Found {
  const text = fold(query), result: Found = {sure:[], some:[], slips:[]}
  if (!text) return result
  if (text.length === 1) return {...result, sure:icons.filter(icon => icon.entries[0]?.terms.some(t => t.text.startsWith(text))).map(icon => icon.name)}
  let slipped = false
  const typed = terms(text), rows = typed.map(term => {
    const row = icons.map(icon => score(term, icon))
    if (row.some(Boolean)) {
      // The word itself is enough. "Sea" doesn't need "seat" and "search".
      const whole = icons.map(icon => icon.entries.some(e => e.terms.some(word => word.stem === term.stem)))
      const several = whole.filter(Boolean).length > 2
      return whole.some(Boolean) ? row.map((value, i) => whole[i] || !several && icons[i]?.entries[0]?.terms.some(word => fit(term, word, false)) ? value : 0) : row
    }
    slipped = true
    return icons.map(icon => score(term, icon, true))
  })
  // A word that few icons have says more than a common one.
  const rare = rows.map(row => Math.log(1 + icons.length / (1 + row.filter(Boolean).length))), total = rare.reduce((a, b) => a + b, 0)
  const found = icons.map((icon, i) => {
    const phrase = typed.length > 1 ? Math.max(0, ...icon.entries.map(e => e.text === text ? 6 + e.weight : e.text.startsWith(text) ? 4 + e.weight : 0)) : 0
    return {name:icon.name, all:phrase > 0 || rows.every(row => row[i]), value:rows.reduce((sum, row, n) => sum + (row[i] ?? 0) * (rare[n] ?? 1), 0) / total + phrase}
  }).filter(r => r.value).sort((a, b) => b.value - a.value)
  const whole = found.filter(r => r.all).map(r => r.name), part = found.filter(r => !r.all), top = part[0]?.value ?? 0
  result.some = part.filter(r => r.value > top * .75).slice(0, 8).map(r => r.name)
  result[slipped ? 'slips' : 'sure'] = whole
  return result
}

/** What to compare, or an empty string for a letter or two. */
export function meant(query: string) {
  const text = terms(fold(query)).map(t => t.text).join(' ')
  return text.length > 2 ? text : ''
}
// Measured with the queries in tests/icon-queries.txt. Below the first number
// the two words seldom have anything to do with each other.
const close = .47, behind = .12, enough = 8
/** The icons closest in meaning, from how close each word of the vocabulary is. */
export function nearIcons(near: number[]) {
  const found = icons.map(icon => {
    const [best = 0, next = 0] = icon.entries.map(e => near[places.get(e.text) ?? -1] ?? 0).sort((a, b) => b - a)
    return {name:icon.name, best, value:(best + next) / 2}
  }).filter(r => r.best >= close).sort((a, b) => b.value - a.value)
  return found.filter(r => r.value > (found[0]?.value ?? 0) - behind).slice(0, enough).map(r => r.name)
}
/** Everything that fits, best first. Null if the app doesn't know the words or can't be asked. */
export function combine({sure, some, slips}: Found, near: string[] | null) {
  const list = near ? [...sure, ...near, ...sure.length ? [] : some] : sure.length ? sure : [...slips, ...some]
  return [...new Set(list)]
}
