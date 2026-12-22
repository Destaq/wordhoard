// The highlight never becomes part of the editable DOM, Markdown or clipboard.
// Older WebKit versions can still show a range behind the text.
export function paintMatch(range: Range) {
  if (typeof Highlight !== 'undefined' && CSS.highlights) {
    const match = new Highlight(range)
    CSS.highlights.set('match', match)
    return () => {
      if (CSS.highlights.get('match') === match) CSS.highlights.delete('match')
    }
  }
  const layer = document.createElement('div')
  layer.className = 'match-layer'
  layer.setAttribute('aria-hidden', 'true')
  const place = () => {
    layer.replaceChildren(...Array.from(range.getClientRects(), rect => {
      const box = document.createElement('span')
      Object.assign(box.style, {top:rect.top + scrollY + 'px', left:rect.left + scrollX + 'px',
        width:rect.width + 'px', height:rect.height + 'px'})
      return box
    }))
  }
  place()
  document.body.append(layer)
  window.addEventListener('resize', place)
  return () => {
    window.removeEventListener('resize', place)
    layer.remove()
  }
}

// Reader HTML adds whitespace between blocks and numbers the notes. Count
// non-space characters in the same visible prose used to find the match.
export function readerRange(article: HTMLElement, text: string, start: number, end: number) {
  const length = (s: string) => s.replace(/\s/g, '').length
  const from = length(text.slice(0, start)), to = from + length(text.slice(start, end))
  if (from === to) return
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let pos = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || node.parentElement?.closest('.hint, .marker, sup, .footnotes')) continue
    const next = pos + length(node.data)
    if (next > from && pos < to) {
      for (const m of node.data.matchAll(/\S/g)) {
        if (pos === from) range.setStart(node, m.index)
        if (++pos === to) {
          range.setEnd(node, m.index + 1)
          return range
        }
      }
    }
    pos = next
  }
}
