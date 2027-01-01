// A line of a list that wraps goes on under its words, not under its bullet.
// CSS has no way to ask how wide the typed mark before the words is in the
// writer's font, so every kind of mark is measured once, out of sight. The
// line then gets that width as padding and the same width back as a negative
// indent, which editors such as CodeMirror rely on in every browser.
export interface Head { html: string, indent?: number }
interface Hung extends Head { kind: string, script: boolean }
const widths = new Map<string, [string, string]>(), hung = new WeakMap<Element, Hung>()

// The width while the line is at rest and while the caret is in it, when the
// marks of a quote or heading show as well.
function widthOf({html, kind, script}: Hung): [string, string] {
  const key = [script, kind, html].join('\n'), known = widths.get(key)
  if (known) return known
  const probe = document.createElement('div'), edge = '<span></span>'
  probe.className = 'chapter-copy' + (script ? ' script' : '')
  probe.ariaHidden = 'true'
  probe.style.cssText = 'position:absolute;top:0;left:0;width:100rem;height:0;overflow:hidden;visibility:hidden'
  probe.innerHTML = [kind, kind + ' on'].map(name => `<div class="${name}">${edge}${html}${edge}</div>`).join('')
  document.body.append(probe)
  const [rest = '', on = ''] = Array.from(probe.children, line => {
    const left = (edge: Element | null) => edge?.getBoundingClientRect().left ?? 0
    const width = left(line.lastElementChild) - left(line.firstElementChild)
    // Without a layout there is nothing to measure.
    if (!width) return ''
    const {fontStyle, fontWeight, fontSize, fontFamily} = getComputedStyle(line)
    onceLoaded([fontStyle, fontWeight, fontSize, fontFamily].join(' '))
    return (width / parseFloat(fontSize)).toFixed(4) + 'em'
  })
  probe.remove()
  if (rest && on) widths.set(key, [rest, on])
  return [rest, on]
}
// The first lines are measured in a stand-in while their font is on its way.
// WebKit says that it has a font which is still loading, so ask for each once.
const asked = new Set<string>()
function onceLoaded(font: string) {
  if (!document.fonts || asked.has(font)) return
  asked.add(font)
  document.fonts.load(font).then(hangAgain, () => {})
}
function draw(line: Element, head: Hung) {
  if (!(line instanceof HTMLElement)) return
  const [rest, on] = widthOf(head)
  for (const [name, value] of Object.entries({'--hang':rest, '--hang-on':on, '--in':head.indent ? head.indent + 'em' : ''}))
    if (line.style.getPropertyValue(name) !== value) line.style.setProperty(name, value)
}
export function hang(line: Element, kind: string, script: boolean, head?: Head) {
  const before = hung.get(line)
  if (head) {
    const next = {...head, kind, script}
    hung.set(line, next)
    return draw(line, next)
  }
  if (!before || !(line instanceof HTMLElement)) return
  hung.delete(line)
  for (const name of ['--hang', '--hang-on', '--in']) line.style.removeProperty(name)
  if (!line.getAttribute('style')) line.removeAttribute('style')
}
// For another font or text size, and once the font is there.
export function hangAgain() {
  if (!widths.size) return
  widths.clear()
  for (const line of document.querySelectorAll(':is(.live-editor,.chapter-copy)>:is(.item,.task)')) {
    const head = hung.get(line)
    if (head) draw(line, head)
  }
}
