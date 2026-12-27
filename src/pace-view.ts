import {iOS} from './chart-values.ts'

export interface PaceBreak {from: number, to: number, ms: number, text: string}
export interface Pace {
  // Places are fractions of the chart's width.
  points: number[]
  breaks: PaceBreak[]
  text: (point: number) => string
}

const space=10
interface Label {at: number, width: number}

// Centers each label on its strip, and moves neighbors apart where they would
// touch. There is no room if one would have to move by more than a quarter of its
// width, or would end up closer to another strip.
export function spread(labels: Label[], room: number, strips: number[]=[]) {
  const centers=labels.map(({at,width})=>Math.max(0,Math.min(at-width/2,room-width)))
  const right: number[]=[], left: number[]=[]
  let edge=0
  labels.forEach(({width},i)=>{
    right[i]=Math.max(edge,centers[i] ?? 0)
    edge=right[i]+width+space
  })
  edge=room
  for (let i=labels.length-1; i>=0; i--) {
    left[i]=Math.min(edge-(labels[i]?.width ?? 0),centers[i] ?? 0)
    edge=(left[i] ?? 0)-space
  }
  // Pushing only right and only left both keep the order and the space, and so
  // does any place between them. Halfway shares the move. Then bring back in
  // what ran over an end of the chart.
  let before=0, after=labels.reduce((sum,{width})=>sum+width+space,-space)
  const starts=labels.map(({width},i)=>{
    const start=Math.max(before,Math.min(room-after,((right[i] ?? 0)+(left[i] ?? 0))/2))
    before+=width+space
    after-=width+space
    return start
  })
  return labels.every(({at,width},i)=>{
    const start=starts[i] ?? 0, middle=start+width/2
    if (strips.some(other=>Math.abs(other-middle)<Math.abs(at-middle))) return false
    return start>=0 && start+width<=room && Math.abs(start-(centers[i] ?? 0))<=width/4
  }) ? starts : null
}

interface Size {at: number, ms: number, long: number, short: number, times: number}
export interface Placed {start: number, width: number, times: boolean}
// The length of every break comes first and their times second, the longest
// break before the others. Without room for all, the word "break" goes.
// Times stop at the first break without room for them.
export function fitBreaks(sizes: Size[], room: number) {
  const order=sizes.map((_,i)=>i).sort((a,b)=>(sizes[b]?.ms ?? 0)-(sizes[a]?.ms ?? 0))
  const widths: (number | undefined)[]=[], strips=sizes.map(({at})=>at)
  const label=(i: number)=>({at:sizes[i]?.at ?? 0,width:widths[i] ?? 0})
  const shown=()=>sizes.flatMap((_,i)=>widths[i]===undefined?[]:[i])
  function add(i: number, width: number) {
    const before=widths[i]
    widths[i]=Math.max(width,before ?? 0)
    if (spread(shown().map(label),room,strips)) return true
    widths[i]=before
    return false
  }
  let brief=false
  if (!sizes.every(({long},i)=>add(i,long))) {
    brief=true
    widths.length=0
    for (const i of order) add(i,sizes[i]?.short ?? 0)
  }
  const missing=order.findIndex(i=>widths[i]===undefined || !add(i,sizes[i]?.times ?? 0))
  const timed=new Set(missing<0?order:order.slice(0,missing))
  const starts=spread(shown().map(label),room,strips) ?? []
  const labels: (Placed | undefined)[]=sizes.map(()=>undefined)
  shown().forEach((i,n)=>{ labels[i]={start:starts[n] ?? 0,width:widths[i] ?? 0,times:timed.has(i)} })
  return {brief,labels}
}

// Reading the chart: the time and count under the pointer, or when a break
// started and ended. A finger and the arrow keys do the same.
export function bindPace(root: Element, {points,breaks,text}: Pace) {
  const figure=root.querySelector<HTMLElement>('.ins-pace'), plot=figure?.querySelector<HTMLElement>('.ins-plot')
  if (!figure || !plot) return
  const strips=[...plot.querySelectorAll<HTMLElement>('.ins-gap')]
  const peak=plot.querySelector<HTMLElement>('.ins-peak')
  const rule=document.createElement('i'), reading=document.createElement('span'), said=document.createElement('p')
  rule.className='ins-rule'
  reading.className='ins-reading'
  rule.hidden=reading.hidden=true
  plot.append(rule,reading)
  // The chart is one image to a screen reader, so the arrow keys speak here.
  said.className='quiet'
  said.setAttribute('role','status')
  figure.after(said)
  figure.tabIndex=0

  function fit() {
    const room=plot?.clientWidth
    if (!room || !figure) return
    figure.classList.remove('brief')
    const labels=strips.map(strip=>strip.querySelector('small'))
    for (const label of labels) if (label) {
      label.classList.remove('fits','timed')
      label.hidden=false
    }
    const wide=(el: Element | null | undefined)=>el?.getBoundingClientRect().width ?? 0
    const sizes=breaks.map(({from,to,ms},i)=>{
      const label=labels[i], long=wide(label?.querySelector('.ins-long'))
      return {at:(from+to)/2*room,ms,long,short:long-wide(label?.querySelector('i')),
        times:wide(label?.querySelector('.ins-times'))}
    })
    const {brief,labels:places}=fitBreaks(sizes,room)
    figure.classList.toggle('brief',brief)
    places.forEach((place,i)=>{
      const label=labels[i], from=breaks[i]?.from ?? 0
      if (!label) return
      // Left out of sight at the end of the chart, it would widen the page.
      label.hidden=!place
      if (!place) return
      label.classList.add('fits')
      label.classList.toggle('timed',place.times)
      label.style.left=place.start-from*room+'px'
      label.style.width=place.width+'px'
    })
    figure.style.setProperty('--lines',String(places.some(place=>place?.times)?2:places.some(Boolean)?1:0))
    if (at!==undefined) show(at)
  }

  let at: number | undefined
  function hide() {
    at=undefined
    rule.hidden=reading.hidden=true
    for (const strip of strips) strip.classList.remove('picked')
  }
  function show(place: number, strip=breaks.findIndex(({from,to})=>place>from && place<to)) {
    if (!plot) return
    const gap=breaks[strip]
    let point=0
    if (!gap) points.forEach((x,i)=>{ if (Math.abs(x-place)<Math.abs((points[point] ?? 0)-place)) point=i })
    at=gap?(gap.from+gap.to)/2:points[point] ?? 0
    strips.forEach((el,i)=>el.classList.toggle('picked',i===strip))
    rule.hidden=Boolean(gap)
    rule.style.left=at*100+'%'
    reading.hidden=false
    reading.textContent=gap?.text ?? text(point)
    // Keep clear of the number at the top of the scale.
    const edge=peak?peak.offsetLeft+peak.offsetWidth+space:0
    reading.style.maxWidth=plot.clientWidth-edge+'px'
    reading.style.left=Math.max(edge,Math.min(at*plot.clientWidth-reading.offsetWidth/2,plot.clientWidth-reading.offsetWidth))+'px'
  }
  const place=(event: MouseEvent)=>{
    const box=plot.getBoundingClientRect()
    return Math.max(0,Math.min(1,(event.clientX-box.left)/(box.width || 1)))
  }
  const under=(event: Event)=>{
    const strip=event.target instanceof Element && event.target.closest<HTMLElement>('.ins-gap')
    return strip?strips.indexOf(strip):-1
  }
  // A strip can be narrower than a fingertip.
  function touched(x: number) {
    const reach=12/(plot?.clientWidth || 1)
    const distance=({from,to}: PaceBreak)=>Math.abs(x-(from+to)/2)-Math.max((to-from)/2,reach)
    let best=-1, least=0
    breaks.forEach((gap,i)=>{
      const d=distance(gap)
      if (d<least) { least=d; best=i }
    })
    return best
  }
  const finger=(event: MouseEvent)=>iOS || 'pointerType' in event && event.pointerType==='touch'

  // The page keeps scrolling up and down under a finger (touch-action), and
  // the browser ends the drag when it does. Sideways the reading follows.
  let start: {x: number, y: number} | undefined, dragging=false
  figure.addEventListener('pointerdown',event=>{
    if (event.pointerType!=='touch') return
    start={x:event.clientX,y:event.clientY}
    dragging=false
  })
  figure.addEventListener('pointermove',event=>{
    if (event.pointerType!=='touch') {
      const x=place(event), strip=under(event)
      return strip<0?show(x):show(x,strip)
    }
    if (!start) return
    const dx=Math.abs(event.clientX-start.x), dy=Math.abs(event.clientY-start.y)
    dragging ||= dx>6 && dx>dy
    if (dragging) show(place(event),touched(place(event)))
  })
  for (const name of ['pointerup','pointercancel']) figure.addEventListener(name,()=>{ start=undefined })
  figure.addEventListener('pointerleave',event=>{ if (event.pointerType!=='touch') hide() })
  figure.addEventListener('click',event=>{
    const x=place(event), strip=under(event)
    if (strip>=0) show(x,strip)
    else if (finger(event)) show(x,touched(x))
    else show(x)
  })
  figure.addEventListener('blur',hide)
  figure.addEventListener('focus',()=>{ if (document.documentElement.dataset.keys!==undefined && at===undefined) show(0,-1) })
  figure.addEventListener('keydown',event=>{
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    const stops=[0,...breaks.map(({from,to})=>(from+to)/2),1], here=at ?? -1
    const last=stops.length-1
    let stop: number
    if (event.key==='Home') stop=0
    else if (event.key==='End') stop=last
    else if (event.key==='ArrowRight') stop=stops.findIndex(x=>x>here)
    else if (event.key==='ArrowLeft') stop=stops.findLastIndex(x=>x<here)
    else return
    event.preventDefault()
    if (stop<0) stop=event.key==='ArrowRight'?last:0
    show(stops[stop] ?? 0,stop>0 && stop<last?stop-1:-1)
    said.textContent=reading.textContent
  })

  fit()
  // The plot's own size doesn't depend on the labels, so this can't loop.
  new ResizeObserver(fit).observe(plot)
  document.fonts?.ready.then(fit,()=>{})
}
