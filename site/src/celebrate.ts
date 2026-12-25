// A single, non-modal card, using the app's paper confetti.
const badges = {
  nest: {title:'The nest', description:'Write your first words.', art:new Image(240, 240)},
  robin: {title:'Robin', description:'Meet your goal 3 days in a row.', art:new Image(240, 240)},
}
// Load both images now so reaching a word count never triggers a request.
for (const [id, {art}] of Object.entries(badges)) {
  art.alt = ''
  art.src = 'assets/badges/' + id + '.webp'
}

let dismiss: (() => void) | undefined

export function celebrate(id: keyof typeof badges, trigger: HTMLElement) {
  const template = document.querySelector<HTMLTemplateElement>('#badge')
  if (!template) return
  const card = document.importNode(template.content, true)
  const panel = card.querySelector<HTMLElement>('.earned-card')
  const title = card.querySelector('h2')
  const description = card.querySelector('.earned-description')
  const close = card.querySelector('button')
  const status = document.querySelector('#badge-status')
  if (!panel || !title || !description || !close || !status) return

  dismiss?.()
  const badge = badges[id]
  panel.prepend(badge.art)
  title.textContent = badge.title
  description.textContent = badge.description
  // The next Tab reaches the link. Showing the card never moves the caret.
  trigger.after(card)
  status.textContent = 'Badge earned. ' + badge.title + '. ' + badge.description
  // The card belongs at the bottom, as in the app. If it would cover the
  // trigger, move the page up. Without room for that, put it in the page.
  const rect = trigger.getBoundingClientRect(), overlap = rect.bottom + 8 - panel.offsetTop
  if (overlap > 0) {
    const root = document.documentElement
    if (rect.top - overlap < 8 || scrollY + overlap > root.scrollHeight - innerHeight) panel.classList.add('inline')
    else scrollBy({top: overlap, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'})
  }

  let timer: number | undefined
  function escape(event: KeyboardEvent) {
    if (event.key === 'Escape') hide()
  }
  const focus = (event: FocusEvent) => {
    // A floating card must not cover the next control on the page.
    if (event.target instanceof Node && event.target !== trigger && !panel.contains(event.target)) remove()
  }
  const remove = () => {
    clearTimeout(timer)
    document.removeEventListener('keydown', escape)
    document.removeEventListener('focusin', focus)
    panel.remove()
    status.textContent = ''
    dismiss = undefined
  }
  const hide = () => {
    if (panel.contains(document.activeElement)) {
      trigger.focus({preventScroll:true})
      trigger.scrollIntoView({block:'nearest'})
    }
    document.removeEventListener('keydown', escape)
    panel.classList.add('leaving')
    panel.inert = true
    clearTimeout(timer)
    timer = setTimeout(remove, 260)
  }
  const wait = () => {
    clearTimeout(timer)
    timer = setTimeout(hide, 8000)
  }
  dismiss = remove
  close.addEventListener('pointerdown', event => event.preventDefault())
  close.addEventListener('click', hide)
  document.addEventListener('keydown', escape)
  document.addEventListener('focusin', focus)
  panel.addEventListener('focusin', () => clearTimeout(timer))
  panel.addEventListener('focusout', wait)
  wait()

  requestAnimationFrame(() => {
    if (!panel.isConnected) return
    const box = badge.art.getBoundingClientRect()
    confetti(box.left + box.width / 2, box.top + box.height / 2)
  })
}

// Flecks of colored paper thrown up from the badge, once. Skipped entirely
// for people who ask for reduced motion, and cleaned up when done.
function confetti(x: number, y: number) {
  document.querySelector('.confetti')?.remove()
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const canvas = document.createElement('canvas')
  canvas.className = 'confetti'
  canvas.setAttribute('aria-hidden', 'true')
  document.body.append(canvas)
  const ratio = Math.min(devicePixelRatio || 1, 2), width = innerWidth, height = innerHeight
  canvas.width = width * ratio
  canvas.height = height * ratio
  const ctx = canvas.getContext('2d')
  if (!ctx) { canvas.remove(); return; }
  ctx.scale(ratio, ratio)
  const css = getComputedStyle(document.documentElement)
  const palette = ['--accent', '--mid'].map(v => css.getPropertyValue(v).trim()).filter(Boolean)
    .concat(['#d9a441', '#c86f54', '#6fa8bd', '#e9dcc0'])
  const pieces = Array.from({length: 120}, () => {
    const angle = -Math.PI / 2 + (Math.random() - .5) * 2.2, speed = 6 + Math.random() * 10
    return {
      x: x + (Math.random() - .5) * 30, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
      w: 5 + Math.random() * 6, h: 3 + Math.random() * 4, turn: Math.random() * 6.3,
      spin: (Math.random() - .5) * .3, flip: Math.random() * 6.3,
      color: palette[Math.floor(Math.random() * palette.length)] ?? '#d9a441',
    }
  })
  const life = 2400
  let start: number | undefined, last: number | undefined
  const frame = (now: number) => {
    if (!canvas.isConnected) return
    start ??= now
    const step = Math.min(3, (now - (last ?? now)) / 16.7 || 1), age = now - start
    last = now
    ctx.clearRect(0, 0, width, height)
    ctx.globalAlpha = Math.min(1, Math.max(0, (life - age) / (life * .35)))
    for (const p of pieces) {
      p.vy += .3 * step
      p.vx *= .985 ** step
      p.vy *= .985 ** step
      p.x += p.vx * step
      p.y += p.vy * step
      p.turn += p.spin * step
      p.flip += .14 * step
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.turn)
      ctx.fillStyle = p.color
      const h = p.h * Math.abs(Math.cos(p.flip))
      ctx.fillRect(-p.w / 2, -h / 2, p.w, h)
      ctx.restore()
    }
    if (age < life && !document.hidden) requestAnimationFrame(frame)
    else canvas.remove()
  }
  requestAnimationFrame(frame)
}
