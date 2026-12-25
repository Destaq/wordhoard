// A modal dialog closes off the page behind it. WebKit then draws the page's
// highlights in the dialog, and never puts them back. So take them out while
// one is open, and paint new ranges once it closes.
export function watchModal(change: (open: boolean) => void) {
  const modal = () => [...document.getElementsByTagName('dialog')].some(dialog => dialog.matches(':modal'))
  let open = modal()
  const observer = new MutationObserver(() => { if (modal() !== open) change(open = !open) })
  observer.observe(document.body, {subtree:true, attributeFilter:['open']})
  change(open)
  return () => observer.disconnect()
}

// The page has one match at most. Closing Find clears it, whoever painted it.
let clearPainted: (() => void) | undefined
export function clearMatch() {
  clearPainted?.()
  clearPainted = undefined
}
// The highlight never becomes part of the editable DOM, Markdown or clipboard.
// Older WebKit versions can still show a range behind the text.
export function paintMatch(range: Range) {
  clearMatch()
  const clear = clearPainted = paint(range)
  return () => { if (clearPainted === clear) clearMatch() }
}
function matchBoxes(range: Range) {
  return Array.from(range.getClientRects(), rect => {
    const box = document.createElement('span')
    Object.assign(box.style, {top:rect.top + window.scrollY + 'px', left:rect.left + window.scrollX + 'px',
      width:rect.width + 'px', height:rect.height + 'px'})
    return box
  })
}
function paint(range: Range) {
  if (typeof Highlight !== 'undefined' && CSS.highlights) {
    const match = new Highlight()
    match.priority = 2 // Drawn over the other matches and misspelled words.
    // Up to macOS 26, WebKit leaves a deleted highlight on the screen until
    // its line is drawn again. Taking the range out first redraws the line.
    const clear = () => { match.clear(); CSS.highlights.delete('match') }
    const unwatch = watchModal(open => {
      clear()
      if (open) return
      match.add(range.cloneRange())
      CSS.highlights.set('match', match)
    })
    return () => { unwatch(); clear() }
  }
  const layer = document.createElement('div')
  layer.className = 'match-layer'
  layer.setAttribute('aria-hidden', 'true')
  const place = () => {
    layer.replaceChildren(...matchBoxes(range))
  }
  place()
  document.body.append(layer)
  window.addEventListener('resize', place)
  return () => {
    window.removeEventListener('resize', place)
    layer.remove()
  }
}

// All the other matches of an open search. The first and the last one near the
// screen are found by halving, as one letter can be in a chapter 30,000 times.
// WebKit goes through every mark for each line it draws, so the rest have none.
export type RangeAt = (match: number) => Range | undefined
export function markMatches(root: Element) {
  const marks = typeof Highlight !== 'undefined' && CSS.highlights ? new Highlight() : undefined
  if (marks) marks.priority = 1
  const layer = marks ? undefined : document.createElement('div')
  let count = 0, current = 0, rangeAt: RangeAt = () => undefined
  let from = 0, to = 0, y = 0, frame = 0, stale = true, held = false, behind = false

  // A space at the end of a line has no place on the page, but a match just
  // after it does.
  function place(match: number) {
    for (let i = match; i < Math.min(match + 20, count); i++) {
      const rect = rangeAt(i)?.getBoundingClientRect()
      if (rect?.height) return rect
    }
    const node = rangeAt(match)?.startContainer
    return (node instanceof Element ? node : node?.parentElement)?.getBoundingClientRect()
  }
  // The lowest match that passes, given that all after it do as well.
  function first(test: (rect: DOMRect) => boolean) {
    let a = 0, b = count
    while (a < b) {
      const middle = a + b >> 1, rect = place(middle)
      if (!rect || test(rect)) b = middle
      else a = middle + 1
    }
    return a
  }
  const near = (margin: number) =>
    [first(rect => rect.bottom >= -margin), first(rect => rect.top > window.innerHeight + margin)] as const

  function update() {
    frame = 0
    // The layout for printing hides the editor.
    if (held || behind || window.matchMedia('print').matches) return
    if (!stale) {
      const [a, b] = near(window.innerHeight / 2)
      if (a >= from && b <= to) { y = window.scrollY; return }
    }
    // A screen above and below as well, so a scroll finds its marks ready.
    const [a, b] = near(window.innerHeight)
    // While they are few, the marks a scroll leaves behind can stay.
    const more = marks && !stale && a <= to && b >= from && Math.max(b, to) - Math.min(a, from) < 2 * (b - a)
    const had = more ? [from, to] as const : undefined
    from = more ? Math.min(a, from) : a
    to = more ? Math.max(b, to) : b
    y = window.scrollY
    stale = false
    if (!more) wipe()
    const boxes: HTMLElement[] = []
    for (let i = from; i < to; i++) {
      if (had && i >= had[0] && i < had[1]) continue
      const range = rangeAt(i)
      if (!range) continue
      if (marks) marks.add(new StaticRange(range))
      else if (i !== current) boxes.push(...matchBoxes(range))
    }
    layer?.replaceChildren(...boxes)
  }
  // WebKit redraws every mark before the one that is deleted, so never delete
  // them one by one.
  function wipe() {
    marks?.clear()
    layer?.replaceChildren()
  }
  // WebKit draws several times slower when it has to follow the marks, so only
  // those in the lines about to change move along with their words.
  function follow() {
    const selection = document.getSelection()
    if (!marks?.size || !selection?.rangeCount) return
    const {startContainer, endContainer} = selection.getRangeAt(0)
    const edited = [startContainer, endContainer].map(node => {
      let line: Node | null = node
      while (line && line.parentNode !== root) line = line.parentNode
      return line
    })
    const all = [...marks], still = all.filter(mark =>
      !(mark instanceof StaticRange && edited.some(line => line?.contains(mark.startContainer))))
    if (still.length === all.length) return
    wipe()
    for (const mark of still) marks.add(mark)
    // In a paragraph of many pages they come back when the writer pauses.
    if (all.length - still.length > 200) return redraw()
    for (const mark of all) {
      if (still.includes(mark)) continue
      const range = document.createRange()
      range.setStart(mark.startContainer, mark.startOffset)
      range.setEnd(mark.endContainer, mark.endOffset)
      marks.add(range)
    }
  }
  const schedule = () => { if (!held && !behind) frame ||= requestAnimationFrame(update) }
  const redraw = () => { stale = true; schedule() }
  const onScroll = () => { if (Math.abs(window.scrollY - y) > window.innerHeight / 3) schedule() }
  const onSize = marks ? schedule : redraw

  if (marks) CSS.highlights.set('found', marks)
  if (layer) {
    layer.className = 'match-layer found'
    layer.setAttribute('aria-hidden', 'true')
    document.body.append(layer)
  }
  const unwatch = marks && watchModal(open => {
    behind = open
    if (open) wipe()
    else redraw()
  })
  // Lines drawn again for another reason than an edit, such as a new footnote
  // in another chapter, lose their marks.
  const lines = new MutationObserver(redraw)
  lines.observe(root, {childList:true, characterData:true, subtree:true})
  const size = new ResizeObserver(onSize)
  size.observe(root)
  size.observe(document.body)
  root.addEventListener('beforeinput', follow, true)
  window.addEventListener('scroll', onScroll, {passive:true})
  window.addEventListener('resize', onSize)
  return {
    // In the order of the page.
    show(length: number, find: RangeAt) {
      count = length
      rangeAt = find
      held = false
      if (!count) wipe()
      redraw()
    },
    step(match: number) {
      if (layer && match !== current) redraw()
      current = match
    },
    // Until the next search. Boxes can't move along with the words.
    hold() {
      held = true
      if (layer) wipe()
    },
    clear() {
      held = true
      cancelAnimationFrame(frame)
      unwatch?.()
      lines.disconnect()
      size.disconnect()
      root.removeEventListener('beforeinput', follow, true)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onSize)
      wipe()
      layer?.remove()
      if (marks && CSS.highlights.get('found') === marks) CSS.highlights.delete('found')
    },
  }
}

// The characters of an article that aren't spaces, by number.
interface Letters { text: string, before: Uint32Array, nodes: {node: Text, at: number, places?: number[]}[], count: number }
const articles = new WeakMap<HTMLElement, Letters>()
const space = /\s/
function lettersOf(article: HTMLElement, text: string) {
  const known = articles.get(article)
  if (known?.text === text && article.contains(known.nodes[0]?.node ?? article) &&
    article.contains(known.nodes.at(-1)?.node ?? article)) return known
  const before = new Uint32Array(text.length + 1), nodes: Letters['nodes'] = []
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (!space.test(text.charAt(i))) count++
    before[i + 1] = count
  }
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT)
  count = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || node.parentElement?.closest('.hint, .marker, sup, .footnotes')) continue
    const letters = node.data.replace(/\s/g, '').length
    if (letters) nodes.push({node, at:count})
    count += letters
  }
  const letters = {text, before, nodes, count}
  articles.set(article, letters)
  return letters
}

// Reader HTML adds whitespace between blocks and numbers the notes. Count
// non-space characters in the same visible prose used to find the match.
export function readerRange(article: HTMLElement, text: string, start: number, end: number) {
  const {before, nodes, count} = lettersOf(article, text)
  function letter(n: number) {
    if (n < 0 || n >= count) return
    let a = 0, b = nodes.length
    while (b - a > 1) {
      const middle = a + b >> 1
      if ((nodes[middle]?.at ?? 0) <= n) a = middle
      else b = middle
    }
    const found = nodes[a]
    if (!found) return
    found.places ??= Array.from(found.node.data.matchAll(/\S/g), m => m.index)
    return {node:found.node, offset:found.places[n - found.at] ?? 0}
  }
  const from = before[start] ?? 0, to = before[end] ?? from
  const range = document.createRange()
  if (from === to) {
    // Only spaces. They end one piece of text or begin the next.
    const last = letter(from - 1), next = letter(from)
    const after = last && /^\s*/.exec(last.node.data.slice(last.offset + 1))?.[0].length
    if (last && after) {
      range.setStart(last.node, last.offset + 1)
      range.setEnd(last.node, last.offset + 1 + Math.min(after, end - start))
    } else if (next && next.offset && next.node !== last?.node) {
      range.setStart(next.node, Math.max(0, next.offset - (end - start)))
      range.setEnd(next.node, next.offset)
    } else if (last && next) {
      // Between two formatted words the space is a text of its own.
      range.setStart(last.node, last.offset + 1)
      range.setEnd(next.node, next.offset)
      if (!/^[^\S\n]+$/.test(range.toString())) return
    } else return
    return range
  }
  const a = letter(from), b = letter(to - 1)
  if (!a || !b) return
  range.setStart(a.node, a.offset)
  range.setEnd(b.node, b.offset + 1)
  return range
}
