// WebKit colors the rest of a row once the line break after it is selected.
// style.css ends that color at the last word, for the lines marked here with
// data-sel. Only lines near the window are marked, and only while something is
// selected, so a caret never meets the extra boxes and long chapters stay fast.
// Words that run to the left keep a colored last row: the box only works for a
// row that ends on the right.
const pages = '.live-editor,.chapter-copy,.prose'
const blocks = '.prose :is(p,h1,h2,h3,h4,h5,h6,hr[data-mark],pre,li):not(:has(>p))'
const parts = 'p,h1,h2,h3,h4,h5,h6,hr,pre,ul,ol,blockquote,div,table'
const inside = `:scope>:is(${parts})`

// On a page for reading, a row can also end inside its paragraph, or above a
// list or quote in the same item. Give the words before that an element of
// their own.
export function splitRows(root: ParentNode) {
  const wrap = (node: ChildNode | null) => {
    const row = document.createElement('span')
    row.dataset.row = ''
    while (node && !(node instanceof Element && node.matches('br,input,.marker,' + parts))) {
      const before = node.previousSibling
      row.prepend(node)
      node = before
    }
    return row.textContent?.trim() ? [row] : [...row.childNodes]
  }
  for (const end of root.querySelectorAll(`.prose br,.prose li>:is(${parts})`)) end.before(...wrap(end.previousSibling))
  for (const item of root.querySelectorAll(`.prose li:has(>:is(${parts}))`)) item.append(...wrap(item.lastChild))
  // Between its paragraphs the page shows no selection. Color stray words there.
  const boxes = [...root.querySelectorAll('.prose,.prose :is(blockquote,div)')]
  if (root instanceof Element && root.matches('.prose')) boxes.push(root)
  for (const page of boxes) for (const node of [...page.childNodes]) {
    if (!(node instanceof Text) || !node.data.trim()) continue
    const row = document.createElement('span')
    row.dataset.row = ''
    node.replaceWith(row)
    row.append(node)
  }
  // The box behind a row would bring out spaces that the page leaves out.
  for (const row of root.querySelectorAll('.prose :is(p,h1,h2,h3,h4,h5,h6,li,[data-row])')) {
    let last = row.lastChild
    while (last instanceof Element && !last.matches('.marker,[data-row]')) last = last.lastChild
    if (!(last instanceof Text) || last.previousSibling instanceof Element && last.previousSibling.matches(parts)) continue
    const end = last.data.trimEnd().length
    if (end === last.length) continue
    const spaces = document.createElement('span')
    spaces.dataset.space = ''
    const node = end ? last.splitText(end) : last
    node.replaceWith(spaces)
    spaces.append(node)
  }
  // The line breaks of code show no selection, so its color ends there too.
  for (const code of root.querySelectorAll('.prose pre code')) for (const node of [...code.childNodes]) {
    if (!(node instanceof Text)) continue
    node.replaceWith(...node.data.split(/(\n+)/).filter(Boolean).map(part => {
      if (!part.startsWith('\n')) return part
      const end = document.createElement('span')
      end.dataset.end = ''
      end.append(part)
      return end
    }))
  }
}

// A copy carries neither the marks nor the rows.
export function withoutRows(copy: ParentNode) {
  for (const el of copy.querySelectorAll('[data-sel],[style*="--cut"]')) unmark(el)
  for (const row of copy.querySelectorAll('[data-row],[data-space],[data-end]')) row.replaceWith(...row.childNodes)
}

const unmark = (el: Element) => {
  el.removeAttribute('data-sel')
  if (el instanceof HTMLElement && el.style.getPropertyValue('--cut')) {
    el.style.removeProperty('--cut')
    if (!el.getAttribute('style')) el.removeAttribute('style')
  }
}

// To WebKit, the space below the last words of a paragraph means its end. The
// box after them takes that space up, so a line with the pointer there, or
// anywhere below the last line of a page, goes without the box. Its color
// beside those words is cut off instead.
function held(line: Element, y: number, last: boolean) {
  const box = line.getBoundingClientRect()
  if (y < box.top || y >= Math.round(box.bottom) && !last) return ''
  const range = document.createRange(), part = line.querySelector(inside)
  range.selectNodeContents(line)
  if (part) range.setEndBefore(part)
  const rects = [...range.getClientRects()].filter(rect => rect.width)
  const bottom = Math.max(...rects.map(rect => rect.bottom))
  if (!rects.length || y < bottom - 2 || part && y > part.getBoundingClientRect().top) return ''
  if (part) return 'none'
  if (getComputedStyle(line).direction === 'rtl') return 'none'
  const row = rects.filter(rect => rect.bottom > bottom - rect.height / 2)
  const top = Math.min(...row.map(rect => rect.top)) - box.top + 'px'
  const end = Math.max(...row.map(rect => rect.right)) - box.left + 'px'
  return `polygon(-9em -9em,calc(100% + 9em) -9em,calc(100% + 9em) ${top},${end} ${top},${end} calc(100% + 9em),-9em calc(100% + 9em))`
}

export function setupSelectionRows() {
  // Other engines already stop at the last word.
  if (typeof CSS === 'undefined' || !CSS.supports('font', '-apple-system-body')) return
  const marked = new Set<Element>()
  let composing = false, pointer: number | undefined

  function clear() {
    for (const el of marked) unmark(el)
    marked.clear()
  }
  function mark() {
    const selection = composing ? null : document.getSelection()
    if (!selection?.rangeCount || selection.isCollapsed) return clear()
    const range = selection.getRangeAt(0), node = range.commonAncestorContainer
    const element = node instanceof Element ? node : node.parentElement
    const within = element?.closest(pages)
    // A drag starts over with every move, so keep to the lines in view.
    const more = pointer === undefined ? innerHeight : 50, top = -more, bottom = innerHeight + more
    const near: [Element, string, boolean][] = []
    // A scene break can show a mark in place of its text, colored only when the
    // selection holds it.
    const empty = (line: Element) => line.matches('hr,.break') ? range.comparePoint(line, line.childNodes.length) !== 0 :
      !line.textContent && !line.querySelector('input')
    for (const page of within ? [within] : element?.querySelectorAll(pages) ?? []) {
      if (!range.intersectsNode(page)) continue
      const box = page.getBoundingClientRect()
      if (box.bottom < top || box.top > bottom) continue
      const reading = page.matches('.prose')
      const lines: ArrayLike<Element> = reading ? page.querySelectorAll(blocks) : page.children
      // Halving the list measures a handful of lines, however many there are.
      let first = 0, last = lines.length - 1
      while (first < last) {
        const middle = Math.ceil((first + last) / 2)
        if ((lines[middle]?.getBoundingClientRect().top ?? 0) <= top) first = middle
        else last = middle - 1
      }
      for (let i = first; i < lines.length; i++) {
        const line = lines[i]
        if (!line || line.getBoundingClientRect().top > bottom) break
        near.push([line, line.matches('pre') ? 'code' : reading && line.querySelector(inside) ? 'item' : empty(line) ? 'blank' : 'line', i === lines.length - 1])
      }
    }
    // Measure everything before changing anything.
    const y = pointer, cuts = near.map(([line, kind, last]) =>
      y !== undefined && (kind === 'line' || kind === 'item') && !line.matches('hr') ? held(line, y, last) : '')
    for (const [i, [line, kind]] of near.entries()) {
      const cut = cuts[i]
      if (cut || line.getAttribute('style')?.includes('--cut')) unmark(line)
      marked.add(line)
      if (!cut) line.setAttribute('data-sel', kind)
      else if (line instanceof HTMLElement) line.style.setProperty('--cut', cut)
    }
  }

  // WebKit looks up the place under the pointer or a line up from the cursor,
  // and edits the text, in the lines as they were. The marks are back before
  // the window is drawn again.
  let frame = 0
  const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(mark) }
  const pause = () => {
    const [line] = marked
    if (!line) return
    clear()
    line.getBoundingClientRect() // WebKit goes on with the old layout otherwise.
    soon()
  }
  document.addEventListener('selectionchange', mark)
  // That event can come after a first frame with the new selection.
  document.addEventListener('selectstart', soon)
  document.addEventListener('scroll', mark, {capture:true, passive:true})
  window.addEventListener('resize', mark)
  for (const type of ['keydown', 'dragover', 'drop', 'beforeinput']) document.addEventListener(type, pause, true)
  // While the button is down, WebKit also looks again without an event.
  document.addEventListener('mousedown', ev => { pointer = ev.button ? undefined : ev.clientY; pause() }, true)
  document.addEventListener('mousemove', ev => { if (pointer !== undefined) { pointer = ev.clientY; pause(); soon() } }, true)
  for (const type of ['mouseup', 'dragend', 'contextmenu']) document.addEventListener(type, () => { pointer = undefined; pause() }, true)
  document.addEventListener('compositionstart', () => { composing = true; clear() }, true)
  document.addEventListener('compositionend', () => { composing = false; mark() }, true)
}
