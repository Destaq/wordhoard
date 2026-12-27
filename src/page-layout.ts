import { focusControl } from './host.ts'
import { marginProblems, pageShape, readLayout, sizes, usesInches, type Margins, type PageLayout, type Side, type SizeName } from './pdf-pages.ts'
import { $ } from './ui.ts'

// The Page layout part of the Save as PDF window.
interface Settings {
  // The remembered choices, which can be damaged or missing.
  kept: unknown
  size: SizeName
  region: string
  // Whether the text has chapters to start on a new page.
  chapters: boolean
  // The side page 1 is on.
  opens: 'left' | 'right'
}

const sides: Side[] = ['top', 'bottom', 'inside', 'outside']
const metric = (name: SizeName, region: string) => sizes[name].metric || !usesInches(region)
// Points in one unit, and how finely it's shown.
const inches = {name:'in', points:72, parts:100}, millimeters = {name:'mm', points:72 / 25.4, parts:10}

export function layoutFields({chapters, opens}: Settings) {
  const check = (name: string, label: string, more = '') => `<label class="check"><input type="checkbox" name="${name}"${more}>${label}</label>`
  return `<details class="page-layout"><summary>Page layout</summary>
    <div class="page-sketch" aria-hidden="true"></div>
    <div class="submission-fields">
      <label>Margins<select name="margins"><option value="narrow">Narrow</option><option value="">Regular</option><option value="wide">Wide</option><option value="custom">Custom</option></select></label>
      <label>Line spacing<select name="spacing"><option value="">Regular</option><option value="1.5">1.5</option><option value="2">Double</option></select></label>
    </div>
    <div class="sides" role="group" aria-label="Custom margins" aria-describedby="margin-unit">
      ${sides.map(side => `<div><label><span></span><input name="${side}" inputmode="decimal" autocomplete="off" aria-describedby="margin-${side}"></label>
        <p id="margin-${side}" class="margin-error" aria-live="polite"></p></div>`).join('')}
      <p id="margin-unit" class="hint"></p>
    </div>
    ${check('facing', 'Different left and right pages', ' aria-describedby="page-sides"')}
    <p id="page-sides" class="hint"></p>
    ${chapters ? check('chapters', `Start each chapter on a ${opens}-hand page`) : ''}
    <button type="button" class="text-btn">Reset page layout</button>
  </details>`
}

// Keep the fields in step with each other. The function this returns reads
// them, or shows what to correct and returns nothing.
export function watchLayout(form: HTMLFormElement, {kept, size, region, chapters, opens}: Settings) {
  const field = <T extends HTMLInputElement | HTMLSelectElement = HTMLInputElement>(name: string) => $<T>(`[name=${name}]`, form)
  const margins = field<HTMLSelectElement>('margins'), spacing = field<HTMLSelectElement>('spacing'), facing = field('facing')
  const recto = chapters ? field('chapters') : undefined, panel = $<HTMLDetailsElement>('.page-layout', form), reset = $('.text-btn', panel)
  const saved = readLayout(kept, size)
  // Until someone changes it, the page size decides whether pages face.
  let page = size, faces = saved.facing, preset = typeof saved.margins === 'string' ? saved.margins : ''
  let own: Margins = typeof saved.margins === 'object' ? saved.margins : pageShape(size).margins
  // Custom starts from the preset before it, until someone types a margin.
  let typed = typeof saved.margins === 'object'
  margins.value = typed ? 'custom' : preset
  spacing.value = String(saved.spacing ?? '')
  facing.checked = faces ?? sizes[size].bound
  if (recto) recto.checked = !!saved.chapters
  const large = () => !!field<HTMLSelectElement>('large').value
  const unit = () => metric(page, region) ? millimeters : inches

  const show = () => {
    const {points, parts} = unit()
    for (const side of sides) if (!Number.isNaN(own[side])) field(side).value = String(Math.round(own[side] / points * parts) / parts)
  }
  const parse = (text: string) => /^\s*-?(?:\d+[.,]?\d*|[.,]\d+)\s*$/.test(text) ? Number(text.replace(',', '.')) * unit().points : NaN
  const problems = () => margins.value === 'custom' ? marginProblems(page, own) : {}
  const layout = () => readLayout({
    margins:margins.value === 'custom' ? own : margins.value, facing:faces, spacing:Number(spacing.value),
    chapters:recto ? recto.checked : saved.chapters,
  }, page)

  // While someone types, only take back or correct what is already shown.
  function check(typing = false) {
    const found = problems(), {name, points, parts} = unit()
    for (const side of sides) {
      const input = field(side), problem = found[side], text = $('#margin-' + side, form)
      if (typing && !text.textContent) continue
      const message = !problem ? '' : Number.isNaN(own[side]) ? 'Enter a number.' : 'least' in problem ?
        `Use ${Math.ceil(problem.least / points * parts - 1e-6) / parts} ${name} or more.` :
        `Use ${Math.floor(problem.most / points * parts + 1e-6) / parts} ${name} or less.`
      if (text.textContent !== message) text.textContent = message
      if (message) input.setAttribute('aria-invalid', 'true')
      else input.removeAttribute('aria-invalid')
    }
    return found
  }

  function draw() {
    const custom = margins.value === 'custom', spread = facing.checked
    $('.sides', form).hidden = !custom
    if (recto) recto.parentElement!.hidden = !spread
    for (const [i, name] of ['Top', 'Bottom', ...spread ? ['Inside', 'Outside'] : ['Left', 'Right']].entries()) $('span', field(sides[i]!).parentElement!).textContent = name
    $('#margin-unit', form).textContent = `In ${unit() === inches ? 'inches' : 'millimeters'}, from the edge of the page to the text.`
    $('#page-sides', form).textContent = !spread ? 'Every page has the same margins.' :
      (custom ? 'The inside margin is at the spine.' : 'Pages leave more room at the spine.') + ` The text starts on a ${opens}-hand page.`
    const wanted = layout()
    // Choices that make no difference here are remembered, not shown.
    reset.hidden = !custom && !wanted.margins && !wanted.spacing && spread === sizes[page].bound && !(recto?.checked && spread)
    if (!Object.keys(problems()).length) $('.page-sketch', form).innerHTML = sketch(page, large(), wanted)
  }

  form.addEventListener('input', event => {
    const side = sides.find(side => event.target === field(side))
    if (!side) return
    typed = true
    own = {...own, [side]:parse(field(side).value)}
    check(true)
    draw()
  })
  form.addEventListener('change', event => {
    const {target} = event
    if (target === margins) {
      if (margins.value !== 'custom') preset = margins.value
      else if (!typed) own = pageShape(page, large(), readLayout({...layout(), margins:preset}, page)).margins
      show()
    }
    if (target === field('size')) {
      page = field<HTMLSelectElement>('size').value as SizeName
      facing.checked = faces ?? sizes[page].bound
      show()
    }
    if (target === facing) faces = facing.checked === sizes[page].bound ? undefined : facing.checked
    check()
    draw()
  })
  reset.onclick = () => {
    margins.value = preset = spacing.value = ''
    faces = undefined
    typed = false
    facing.checked = sizes[page].bound
    if (recto) recto.checked = false
    check()
    draw()
    focusControl(margins)
  }
  show()
  draw()
  panel.open = !reset.hidden

  return () => {
    const found = check(), wrong = sides.find(side => found[side])
    if (!wrong) return layout()
    panel.open = true
    field(wrong).focus()
  }
}

// Two pages side by side, joined at the spine when they face each other.
function sketch(name: SizeName, large: boolean, layout: PageLayout) {
  const {width, height, size, measure, inner, facing, first, depth, lead, lines, grid, head, foot} = pageShape(name, large, layout)
  const gap = facing ? 0 : width * .12, top = height - first
  const pages = [facing ? width - measure - inner : inner, width + gap + inner].map((x, i) => {
    const line = (y: number, share = 1) => `M${Math.round(x + measure * (1 - share) / 2)} ${Math.round(y - size * .25)}h${Math.round(measure * share)}`
    return `<path class="paper" d="M${i * (width + gap)} 0h${width}v${height}h${-width}z"/>
      <path d="${line(top - head, .4)}${Array.from({length:depth}, (_, n) => line(top + n * lead)).join('')}${line(top + (lines - 1) * grid + foot, .06)}"/>`
  })
  return `<svg viewBox="-8 -8 ${width * 2 + gap + 16} ${height + 16}" stroke-width="${size * .3}">${pages.join('')}</svg>`
}
