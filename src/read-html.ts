import { canLink, maxText, plain, richText, tableBlocks, type Block, type Format, type RichText, type Run } from './rich-text.ts'
import { shaded } from './read-docx.ts'

// Web pages saved from Google Docs or Word, and what those apps put on the
// clipboard. The page is parsed without running or loading anything in it.
interface Look extends Format { spaces?: boolean }
interface Place { quote?: boolean, list?: Element }

const blocksOf = /^(?:P|DIV|H[1-6]|LI|BLOCKQUOTE|PRE|UL|OL|DL|DT|DD|TABLE|SECTION|ARTICLE|MAIN|HEADER|FOOTER|FIGURE|FIGCAPTION|ASIDE|ADDRESS|CENTER|BODY)$/
const ignored = /^(?:SCRIPT|STYLE|META|LINK|TITLE|HEAD|TEMPLATE|NOSCRIPT|IFRAME|OBJECT|SVG|VIDEO|AUDIO|SELECT|TEXTAREA|BUTTON|NAV|RT|RP|XML|O:P)$/
const parsePage = (html: string) => new DOMParser().parseFromString(html, 'text/html')

// The note or comment that a link in the text goes to.
function noteKey(link: Element) {
  const [, kind = '', id] = /^#(cmnt|_msocom_|_?(?:ftn|edn|fn)t?)(\d+)$/.exec(link.getAttribute('href') ?? '') ?? []
  return id && (/cmnt|msocom/.test(kind) ? 'c' : /edn/.test(kind) ? 'e' : 'f') + id
}

// The last rule wins, as on the page.
const rule = (css: string, name: string) =>
  [...css.matchAll(new RegExp('(?:^|;)\\s*(?:' + name + ')\\s*:\\s*([^;]+)', 'gi'))].at(-1)?.[1]?.trim().toLowerCase() ?? ''

function color(css: string) {
  const value = rule(css, 'background|background-color|mso-highlight')
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(value)
  if (rgb) return rgb[4] !== undefined && !Number(rgb[4]) ? false : shaded(rgb.slice(1, 4).map(n => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join(''))
  return shaded(value) || /^(?:yellow|lime|aqua|cyan|fuchsia|magenta|red|blue|green|orange|pink|turquoise|darkyellow|teal|olive|navy|purple|maroon)$/.test(value)
}
const size = (css: string, side: string) => {
  const match = new RegExp('(?:^|;)\\s*margin-' + side + '\\s*:\\s*(-?[\\d.]+)(pt|in|px|cm)', 'i').exec(css) ??
    (/(?:^|;)\s*margin\s*:/i.test(css) ? new RegExp('(?:^|;)\\s*margin\\s*:\\s*\\S+\\s+' + (side === 'left' ? '\\S+\\s+\\S+\\s+' : '') + '([\\d.]+)(pt|in|px|cm)', 'i').exec(css) : null)
  return match ? Number(match[1]) * ({pt:20, in:1440, px:15, cm:567}[(match[2] ?? '').toLowerCase()] ?? 0) : 0
}

export function readHtml(html: string, parse = parsePage): RichText {
  const page = parse(html), result = richText()
  // Google Docs keeps bold and italics in a style sheet of short class names.
  const rules = new Map<string, string>()
  for (const sheet of page.querySelectorAll('style')) {
    // Split instead of one long pattern, which takes seconds on a damaged sheet.
    const [start = '', ...rest] = (sheet.textContent ?? '').slice(0, 2 ** 20).split('/*')
    const text = start + rest.map(part => part.split('*/').slice(1).join('*/')).join('')
    for (const rule of text.replace(/<!--|-->/g, '').split('}')) {
      const parts = rule.split('{'), body = parts.pop() ?? '', selectors = parts.pop()
      if (!selectors) continue
      for (const selector of selectors.split(',')) {
        const name = /^\s*[a-z]*\.([\w-]+)\s*$/i.exec(selector)?.[1]
        if (name) rules.set(name, (rules.get(name) ?? '') + ';' + body)
      }
    }
  }
  const css = (el: Element) => {
    let text = ''
    for (const name of (el.getAttribute('class') ?? '').split(/\s+/)) text += rules.has(name) ? rules.get(name) + ';' : ''
    return text + (el.getAttribute('style') ?? '')
  }

  // Notes and comments sit at the end of the page, linked both ways. Take only
  // the note, never a block around it that also holds some of the writing.
  const marks = new Map<string, Element[]>()
  for (const link of page.querySelectorAll('a[href^="#"]')) {
    const key = noteKey(link)
    // Google Docs puts an empty link to a note at the start of that note.
    if (key && link.textContent?.trim()) marks.set(key, [...marks.get(key) ?? [], link])
  }
  const leads = (block: Element, link: Element) => {
    for (let node: Node = link; node !== block && node.parentNode; node = node.parentNode)
      for (let before = node.previousSibling; before; before = before.previousSibling) if (before.textContent?.trim()) return false
    return true
  }
  for (const back of page.querySelectorAll('a[href^="#"]')) {
    const [, comment, id] = /^#(?:(cmnt)_ref|_?(?:ftn|edn|fn)(?:t_?)?ref)(\d+)$/.exec(back.getAttribute('href') ?? '') ?? []
    if (!id) continue
    const key = comment ? 'c' + id : (/_?edn/.test(back.getAttribute('href') ?? '') ? 'e' : 'f') + id, from = marks.get(key) ?? []
    // Without its number in the text, the note would be lost.
    if (!comment && !from.length) continue
    const own = (el: Element | null) => !!el && el.nodeName !== 'BODY' && el.querySelectorAll('a[href*="ref"]').length === 1 &&
      !from.some(link => el.contains(link)) && (el.nodeName !== 'DIV' || /^_?(?:ftn|edn|fn)t?\d+$/.test(el.id) || leads(el, back))
    const block = [back.closest('li'), back.closest('div'), back.closest('p')].find(own)
    if (!block) continue
    if (!comment) {
      back.remove()
      result.notes.set(key, readBlocks(block).flatMap((part, i) => [...(i ? [{text:' '}] : []), ...part.runs]))
    }
    block.remove()
  }
  for (const el of page.querySelectorAll('[style*="mso-element"]')) {
    if (/mso-element:\s*(?:comment|footnote|endnote)-list/i.test(el.getAttribute('style') ?? '')) el.remove()
  }

  function readBlocks(root: Element) {
    let blocks: Block[] = [], runs: Run[] = [], kind: Pick<Block, 'kind' | 'level' | 'list' | 'indent'> = {kind:'body'}
    const counts = new Map<number, number>()
    let length = 0
    function flush(empty = false) {
      if (runs.length || empty) {
        // A final line break only gives an empty paragraph its height.
        const last = runs.at(-1)
        if (last?.text.endsWith('\n')) last.text = last.text.slice(0, -1)
        blocks.push({...kind, runs})
      }
      runs = []
    }
    function add(text: string, look: Look) {
      if (!look.spaces) {
        text = text.replace(/[ \t\r\n\f]+/g, ' ')
        const last = runs.at(-1)?.text
        if (last === undefined || /\s$/.test(last)) text = text.trimStart()
      }
      if (!text) return
      length += text.length
      if (length > maxText) throw new RangeError('Too much text')
      // Google Docs and Word use these as ordinary spaces. Keep the ones
      // French puts beside its punctuation.
      const {spaces: _, ...format} = look
      runs.push({...format, text:text.replace(/(?<!«)\u00a0(?![!?;:»%])/g, ' ')})
    }
    function format(el: Element, style: string, look: Look): Look {
      const next = {...look}, tag = el.nodeName
      const weight = rule(style, 'font-weight')
      if (tag === 'B' || tag === 'STRONG') next.bold = true
      if (weight) next.bold = weight === 'bold' || weight === 'bolder' || Number(weight) >= 600
      if (tag === 'I' || tag === 'EM' || tag === 'CITE') next.italic = true
      const slant = rule(style, 'font-style')
      if (slant) next.italic = slant !== 'normal'
      if (/^(?:S|DEL|STRIKE)$/.test(tag) || /text-decoration(?:-line)?:[^;]*line-through/i.test(style)) next.strike = true
      if (tag === 'MARK' || color(style)) next.highlight = true
      if (tag === 'A') {
        let href = el.getAttribute('href') ?? ''
        // Links in a saved Google Doc go through a redirect.
        if (/^https:\/\/www\.google\.com\/url\?/.test(href)) try { href = new URL(href).searchParams.get('q') ?? href } catch {}
        if (canLink(href)) next.href = href
      } else if (!next.href && !el.closest('a') && (tag === 'U' || /text-decoration(?:-line)?:[^;]*underline/i.test(style))) next.italic = true
      if (/white-space:\s*(?:pre|break-spaces)|white-space-collapse:\s*(?:preserve|break-spaces)/i.test(style) || tag === 'PRE') next.spaces = true
      return next
    }
    const clean = (look: Look): Look => ({href:look.href, spaces:look.spaces})
    function walk(node: Element, look: Look, place: Place) {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) { add(child.nodeValue ?? '', look); continue }
        if (child.nodeType !== 1) continue
        const el = child as Element, tag = el.nodeName.toUpperCase()
        if (ignored.test(tag)) continue
        const own = el.getAttribute('style') ?? '', style = css(el), names = ' ' + (el.getAttribute('class') ?? '') + ' '
        if (/(?:^|;)\s*display:\s*none|mso-hide:\s*all/i.test(style)) continue
        // The bullet or number that Word writes before each item.
        if (/mso-list:\s*Ignore/i.test(own)) continue
        // A tracked deletion says who made it and when.
        if (tag === 'DEL' && (el.hasAttribute('cite') || el.hasAttribute('datetime'))) { result.left.deletions++; continue }
        if (tag === 'BR') { if (!/page-break-before:\s*always/i.test(own)) add('\n', {spaces:true}); continue }
        if (tag === 'IMG') { if (el.getAttribute('role') !== 'presentation') result.left.pictures++; continue }
        if (tag === 'HR') { flush(); blocks.push({kind:'break', runs:[]}); continue }
        const mark = tag === 'A' ? noteKey(el) : undefined
        if (mark) {
          if (mark.startsWith('c')) result.left.comments++
          else runs.push({text:'', note:mark})
          continue
        }
        if (/ (?:msocomoff|MsoCommentReference) /.test(names) && !el.querySelector('a')) continue
        if (tag === 'TABLE') {
          flush()
          const rows = [...el.querySelectorAll('tr')].filter(row => row.closest('table') === el)
          const saved = blocks
          const cells = rows.map(row => [...row.children].filter(cell => /^T[DH]$/.test(cell.nodeName)).flatMap(cell => {
            blocks = []
            kind = {kind:'body'}
            walk(cell, look, {})
            flush()
            const span = Math.min(20, Number(cell.getAttribute('colspan')) || 1)
            return [blocks, ...Array.from({length:span - 1}, (): Block[] => [])]
          }))
          blocks = saved
          for (const block of tableBlocks(cells)) blocks.push(block)
          continue
        }
        if (!blocksOf.test(tag)) { walk(el, format(el, style, look), place); continue }

        flush()
        const next: Place = {...place, quote:place.quote || tag === 'BLOCKQUOTE' || / (?:MsoQuote|MsoIntenseQuote) /.test(names)}
        const level = /^H([1-6])$/.exec(tag)?.[1] ?? (el.getAttribute('role') === 'heading' ? el.getAttribute('aria-level') ?? '1' : undefined)
        const wordList = /mso-list:\s*l\d+\s+level(\d+)/i.exec(own), count = blocks.length
        const outer = kind
        let inner = format(el, style, look)
        if (/ (?:MsoToc\d|MsoTocHeading) /.test(names)) continue
        const named = / (?:MsoTitle|MsoSubtitle|title|subtitle) /.test(names)
        if (level || named) {
          kind = level && !named ? {kind:'heading', level:Number(level) || 1} : {kind:/subtitle/i.test(names) ? 'subtitle' : 'title'}
          inner = clean(inner)
        } else if (tag === 'LI' || wordList) {
          const parent = el.parentElement
          const depth = Math.min(8, wordList ? Number(wordList[1]) - 1 : el.getAttribute('aria-level') ? Number(el.getAttribute('aria-level')) - 1 :
            /lst-[\w-]+?-(\d)(?:\s|$)/.exec(parent?.getAttribute('class') ?? '') ? Number(/lst-[\w-]+?-(\d)(?:\s|$)/.exec(parent?.getAttribute('class') ?? '')?.[1]) : nesting(el))
          const label = wordList ? [...el.querySelectorAll('span')].find(span => /mso-list:\s*Ignore/i.test(span.getAttribute('style') ?? ''))?.textContent?.trim() ?? '' : ''
          const ordered = wordList ? /^\(?(?:\d+|[a-z]{1,4})[.)]/i.test(label) : parent?.nodeName === 'OL' && !/list-style-type:\s*(?:disc|circle|square|none)/i.test(css(el))
          const first = parent?.nodeName === 'OL' && parent.firstElementChild === el
          if (first && !/lst-/.test(parent.getAttribute('class') ?? '') || first && / start /.test(' ' + parent.getAttribute('class') + ' ')) counts.set(depth, (Number(parent.getAttribute('start')) || 1) - 1)
          for (const other of counts.keys()) if (other > depth) counts.delete(other)
          const value = Number(el.getAttribute('value')) || (wordList && /^\d+/.test(label) ? parseInt(label, 10) : 0) || (counts.get(depth) ?? 0) + 1
          if (ordered) counts.set(depth, value)
          const checked = el.getAttribute('aria-checked')
          kind = {kind:'body', list:{depth, ordered, number:value, ...(el.getAttribute('role') === 'checkbox' && {done:checked === 'true'})}}
        } else if (next.quote || tag === 'P' && size(style, 'left') >= 360 && size(style, 'right') >= 360) {
          if (/MsoQuote|MsoIntenseQuote/.test(names)) inner = clean(inner)
          kind = {kind:'quote'}
        } else if (!(tag === 'P' || tag === 'DIV') || !place.list) kind = {kind:'body'}
        else if (!kind.list) kind = {kind:'body'}
        const item = tag === 'LI' ? el : place.list
        walk(el, inner, {...next, list:item})
        if (runs.length) flush()
        else if (blocks.length === count && (tag === 'P' || tag === 'DIV')) blocks.push({kind:'blank', runs:[]})
        // Only the first paragraph of an item has its bullet.
        if (tag === 'LI') kind = {kind:'body'}
        else if (item && blocks.length > count) kind = {kind:'body'}
        else kind = outer
      }
    }
    const root_look = root.nodeName === 'BODY' ? {} : format(root, css(root), {})
    walk(root, root_look, {})
    flush()
    return blocks
  }
  const nesting = (el: Element) => {
    let depth = -1
    for (let up = el.parentElement; up; up = up.parentElement) if (up.nodeName === 'UL' || up.nodeName === 'OL') depth++
    return Math.max(0, depth)
  }
  result.blocks = readBlocks(page.body)
  // The line above the footnotes isn't a scene break.
  while (result.notes.size && /^(?:break|blank)$/.test(result.blocks.at(-1)?.kind ?? '')) result.blocks.pop()
  return result
}
export const hasText = ({blocks, notes}: RichText) => notes.size > 0 || blocks.some(block => block.rows || plain(block.runs).trim())
