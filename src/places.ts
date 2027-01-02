// Links to a place in the app: a day of the journal, or a manuscript.
//
// A day is the date itself, read from the text (at-dates.ts). A title can
// change and two manuscripts can share one, so a manuscript is an ordinary
// Markdown link to its id: [The Lighthouse](wordhoard:manuscript/<id>). The
// words are the writer's and stay as they are after a rename. Versions that
// don't know the address show just those words, since safeLink refuses it. It
// never becomes the href of a page or a book, and copies for other apps leave
// it out.
import { dateLinks } from './at-dates.ts'
import type { Entry } from './types.ts'

export type Place = {day: string} | {manuscript: string}
const scheme = 'wordhoard:manuscript/'
export const manuscriptOf = (address: string) => /^wordhoard:manuscript\/([\w-]{1,64})$/.exec(address)?.[1]
export function manuscriptLink(title: string, id: string) {
  const words = title.trim().replace(/\s+/g, ' ')
  if (!words || !manuscriptOf(scheme + id)) return
  // Nothing in a title may read as Markdown or end the link, nor start a list
  // or a heading once the address has been taken away.
  const plain = words.replace(/[\\`*_[\]<>~=|&^]/g, '\\$&').replace(/^[#+-]/, '\\$&').replace(/^(\d{1,9})([.)])/, '$1\\$2')
  return '[' + plain + '](' + scheme + id + ')'
}
// The words without the address, for text that leaves the app.
const link = /\[((?:\\[^\n]|\[[^[\]\n]*\]|[^[\]\\])*)\]\(wordhoard:manuscript\/([\w-]{1,64})\)/g
export const withoutPlaces = (text: string) => text.includes('](' + scheme) ? text.replace(link, '$1') : text
const alone = RegExp('^' + link.source + '$')
/** The manuscript a page was moved to, if the link to it is all that is left there. */
export const movedTo = (text: string) => alone.exec(text.trim())?.[2]
/**
 * A day's words from other manuscripts. After a sync, the words of a page that
 * was moved count as words of the manuscript they went to.
 */
export function otherWords({text, projectWords, manuscripts}: Pick<Entry, 'text' | 'projectWords' | 'manuscripts'>) {
  const id = movedTo(text)
  return Math.max(0, projectWords - (id ? manuscripts?.[id] ?? 0 : 0))
}
// How long a link is that has no word of its title left.
export const emptied = (text: string) => /^\[\]\(wordhoard:manuscript\/[\w-]{1,64}\)/.exec(text)?.[0].length

export function placeOf(link: Element | null): Place | undefined {
  const {day, manuscript} = (link as HTMLElement | null)?.dataset ?? {}
  return day ? {day} : manuscript ? {manuscript} : undefined
}
// The app decides what a place opens, so its pages only announce one.
export interface Follow { place: Place, link: Element }
export const follow = (link: Element, place: Place) =>
  link.dispatchEvent(new CustomEvent<Follow>('follow', {bubbles:true, detail:{place, link}}))

// The dates in a page for reading. Their words stay a single run of text, so
// find and copying see what they saw before.
export function linkDates(root: Element) {
  if (!root.textContent.includes('@')) return
  const walker = document.createTreeWalker(root, 4 /* text */), nodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (node instanceof Text && node.data.includes('@') && !node.parentElement?.closest('a,code,pre,.link')) nodes.push(node)
  for (const node of nodes) for (const {day, start, end} of dateLinks(node.data).reverse()) {
    const words = node.splitText(start), el = document.createElement('span')
    words.splitText(end - start)
    el.className = 'link'
    el.dataset.day = day
    el.setAttribute('role', 'link')
    el.tabIndex = 0
    words.replaceWith(el)
    el.append(words)
  }
}
