import {host} from './host.ts'

// Hovering shows a bar's value on the Mac. A finger can't hover, so there a tap
// writes the same words under the chart. This loads in the Stats worker too.
const ios=host.platform==='ios'
export const valueHint=(text: string)=>ios?`<p class="ins-value" role="status">${text}</p>`:''

const charts='.ins-cadence,.ins-tone .ins-balance,.craft-pov,.book-scenes li,.ins-plot:has(.ins-gap)'
function words(mark: Element) {
  const title=mark.getAttribute('title')
  if (title!==null) return title
  const scene=mark.parentElement ? [...mark.parentElement.children].indexOf(mark)+1 : 0
  return 'Scene '+scene+' · '+(mark.querySelector('title')?.textContent ?? '')
}

export function showValue(event: MouseEvent) {
  const touched=ios || typeof PointerEvent!=='undefined' && event instanceof PointerEvent && event.pointerType!=='mouse'
  const chart=touched && event.target instanceof Element && event.target.closest(charts)
  if (!chart) return
  // Some bars are only a few points wide. Take the nearest one.
  let mark: Element | undefined, best=Infinity
  for (const el of chart.querySelectorAll('[title],rect')) {
    const box=el.getBoundingClientRect()
    const dx=Math.max(box.left-event.clientX,0,event.clientX-box.right)
    // Bars stand side by side, so only a wrapped list needs the height.
    const dy=chart.matches('.craft-pov')?Math.max(box.top-event.clientY,0,event.clientY-box.bottom):0
    const distance=Math.hypot(dx,dy)
    if (distance<best) { best=distance; mark=el }
  }
  if (!mark) return
  const section=chart.closest('section,.ins-fold,.ins-view')
  for (const old of section?.querySelectorAll('.picked') ?? []) old.classList.remove('picked')
  mark.classList.add('picked')
  let line: Element | null
  if (chart.matches('li')) {
    line=chart.querySelector('.ins-value')
    for (const old of chart.parentElement?.querySelectorAll('.ins-value') ?? []) if (old!==line) old.remove()
  } else {
    const end=chart.closest('figure') ?? (chart.nextElementSibling?.matches('.ins-scale')?chart.nextElementSibling:chart)
    line=end.nextElementSibling?.matches('.ins-value')?end.nextElementSibling:null
    if (!line) { line=newLine(); end.after(line) }
  }
  if (!line) { line=newLine(); chart.append(line) }
  line.textContent=words(mark)
  line.classList.add('shown')
}
function newLine() {
  const line=document.createElement('p')
  line.className='ins-value'
  line.setAttribute('role','status')
  return line
}
