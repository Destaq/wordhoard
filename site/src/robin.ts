// The robin on the demo page potters along the top edge of the sheet: a few
// hops this way or that, a glance back, a peck, then a rest.
// It faces left in the artwork, so facing 1 means left and -1 means right.

export type Facing = 1 | -1
export interface Perch { x: number, facing: Facing }
export type Step =
  | {kind: 'hop', x: number, lift: number, lean: number, ms: number}
  | {kind: 'turn', facing: Facing}
  | {kind: 'peck'}
  | {kind: 'wait', ms: number}

// Plan one burst of behaviour between `min` (furthest left, negative) and 0,
// its starting corner. `size` is the robin's width in px.
export function plan(perch: Perch, min: number, size: number, random = Math.random) {
  const steps: Step[] = []
  let {x, facing} = perch
  const ahead = (f: Facing) => f === 1 ? x - min : -x
  const turn = () => { facing = facing === 1 ? -1 : 1; steps.push({kind: 'turn', facing}) }
  const wait = (from: number, to: number) => steps.push({kind: 'wait', ms: from + random() * (to - from)})
  const roll = random()

  if (roll < .14) {
    // Glance over its shoulder, then turn back or carry on facing the new way.
    turn()
    wait(350, 900)
    if (random() < .6) turn()
  } else if (roll < .3) {
    steps.push({kind: 'peck'})
    if (random() < .5) { wait(150, 400); steps.push({kind: 'peck'}) }
  } else {
    if (random() < .35 || ahead(facing) < size * .2) turn()
    const hops = 1 + Math.floor(random() * random() * 4.5)
    for (let i = 0; i < hops; i++) {
      let length = size * (.12 + random() * .34)
      if (ahead(facing) < length) {
        if (ahead(facing === 1 ? -1 : 1) >= length) turn()
        else length = Math.max(0, ahead(facing))
      }
      x = Math.min(0, Math.max(min, x - facing * length))
      steps.push({kind: 'hop', x, lift: size * (.07 + random() * .17), lean: 3 + random() * 7, ms: 300 + random() * 200})
      if (i < hops - 1) {
        wait(40, 420)
        if (random() < .15) turn()
      }
    }
    if (random() < .25) { wait(200, 600); steps.push({kind: 'peck'}) }
  }
  return {steps, perch: {x, facing} as Perch}
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export function setupRobin(robin: HTMLElement, sheet: HTMLElement, avoid?: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !robin.animate) return

  let perch: Perch = {x: 0, facing: 1}
  let busy = false
  let visible = false
  let lastTyped = 0

  const transform = (x: number, y: number, facing: number, angle = 0, sx = 1, sy = 1) =>
    `translate(${x}px, ${y}px) scale(${facing * sx}, ${sy}) rotate(${angle}deg)`

  // How far left it may go: most of the sheet, but never onto the text above it.
  // The bird fills the image from about 20% down and 7% in, so measure from there.
  const limit = () => {
    let min = -Math.max(0, sheet.clientWidth * .78 - robin.clientWidth)
    if (avoid) {
      const range = document.createRange()
      range.selectNodeContents(avoid)
      const text = range.getBoundingClientRect(), r = robin.getBoundingClientRect()
      const birdTop = r.top + r.height * .2, birdLeft = r.left - perch.x + r.width * .07
      if (text.width && text.bottom + 4 > birdTop) min = Math.max(min, Math.min(0, text.right + 14 - birdLeft))
    }
    return min
  }

  async function play(step: Step) {
    const {x, facing} = perch
    let frames: Keyframe[] = [], ms = 0, easing = 'ease-out'
    if (step.kind === 'wait') return pause(step.ms)
    if (step.kind === 'turn') {
      frames = [{transform: transform(x, 0, facing)}, {transform: transform(x, 0, step.facing, 0, .9, 1.02)}, {transform: transform(x, 0, step.facing)}]
      ms = 150; easing = 'ease-in-out'
      perch = {x, facing: step.facing}
    } else if (step.kind === 'peck') {
      frames = [
        {transform: transform(x, 0, facing)},
        {transform: transform(x, 0, facing, -16, 1, .96), offset: .4},
        {transform: transform(x, 0, facing, -4), offset: .7},
        {transform: transform(x, 0, facing)},
      ]
      ms = 320
    } else {
      const mid = (x + step.x) / 2, lean = step.x === x ? 0 : step.lean
      frames = [
        {transform: transform(x, 0, facing), offset: 0},
        {transform: transform(x, step.lift * .1, facing, -lean * .5, 1.05, .92), offset: .18},
        {transform: transform(mid, -step.lift, facing, -lean, .96, 1.06), offset: .55, easing: 'ease-in'},
        {transform: transform(step.x, 0, facing, lean * .4, 1.06, .93), offset: .84},
        {transform: transform(step.x, 0, facing), offset: 1},
      ]
      ms = step.ms
      perch = {x: step.x, facing}
    }
    await robin.animate(frames, {duration: ms, easing, fill: 'forwards'}).finished
    robin.style.transform = transform(perch.x, 0, perch.facing)
    for (const animation of robin.getAnimations()) animation.cancel()
  }

  async function potter() {
    if (busy || !visible || document.hidden) return
    busy = true
    try {
      for (const step of plan(perch, limit(), robin.clientWidth).steps) await play(step)
    } finally { busy = false }
  }

  // Something happens once the demo comes into view, then now and then while it stays in view.
  let greeted = false
  new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting
    if (visible && !greeted) {
      greeted = true
      setTimeout(potter, 700)
    }
  }, {threshold: .6}).observe(sheet)

  const idle = () => setTimeout(() => { potter().finally(idle) }, 2500 + Math.random() * Math.random() * 9000)
  idle()

  // Typing in the demo sets it off, at most every few seconds.
  sheet.addEventListener('input', () => {
    const now = Date.now()
    if (now - lastTyped < 4000) return
    lastTyped = now
    potter()
  })

  addEventListener('resize', () => {
    perch = {...perch, x: Math.max(limit(), perch.x)}
    robin.style.transform = transform(perch.x, 0, perch.facing)
  })
}
