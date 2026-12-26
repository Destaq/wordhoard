// While one chapter closes and the next opens, a hidden text area keeps the
// keyboard up and takes whatever is typed. It hands the words over in order,
// each part to the chapter that was chosen when it was typed. keep() gets
// everything not yet handed over on every change, so a killed app can't lose it.
export function heldText(keep: (text: string) => void) {
  let field: HTMLTextAreaElement | undefined
  let given = 0, cuts: (number | undefined)[] = []
  let composing: Promise<void> | undefined, finish: (() => void) | undefined
  const value = () => field?.value ?? ''
  const rest = () => value().slice(given)
  function ended() {
    // A word still being composed at a tap belongs to the chapter before it.
    cuts = cuts.map(at => at ?? value().length)
    composing = undefined
    finish?.()
    finish = undefined
  }
  function create() {
    const el = document.createElement('textarea')
    el.id = 'held-text'
    el.rows = 1
    el.tabIndex = -1
    el.setAttribute('aria-label', 'Writing')
    // Corrections and capitals here couldn't see the sentence around them.
    for (const [name, off] of [['autocorrect', 'off'], ['autocapitalize', 'none'], ['autocomplete', 'off'],
      ['spellcheck', 'false'], ['writingsuggestions', 'false']] as const) el.setAttribute(name, off)
    // 16px or more, or iOS zooms in on the field.
    el.style.cssText = 'position:fixed;top:40%;left:0;width:1px;height:1em;padding:0;border:0;font-size:16px;opacity:0;pointer-events:none;resize:none'
    el.addEventListener('compositionstart', () => { composing ??= new Promise(resolve => { finish = resolve }) })
    el.addEventListener('compositionend', ended)
    el.addEventListener('blur', ended)
    // Pasted words must not count as typed. They are still on the clipboard.
    el.addEventListener('beforeinput', ev => {
      if (ev.inputType === 'insertFromPaste' || ev.inputType === 'insertFromDrop') ev.preventDefault()
    })
    el.addEventListener('input', () => {
      given = Math.min(given, value().length)
      keep(rest())
    })
    el.addEventListener('keydown', ev => { if (ev.key === 'Tab') ev.preventDefault() })
    document.body.append(el)
    return el
  }
  return {
    // Call inside the tap, or iOS drops the keyboard.
    hold() {
      field ??= create()
      if (document.activeElement !== field) field.focus({preventScroll: true})
    },
    // Another chapter was chosen. What was typed so far is for the last one.
    cut() { cuts.push(composing ? undefined : value().length) },
    get divided() { return cuts.length > 0 },
    // Is there anything typed since the last choice?
    get waiting() { return value().length > Math.max(given, ...cuts.map(at => at ?? value().length)) || !!composing },
    get empty() { return !rest() },
    // The next part, once its last word is finished. Place it before anything
    // else can run, then call placed().
    async take() {
      while (composing) await composing
      const from = given, to = Math.max(from, Math.min(cuts.shift() ?? Infinity, value().length))
      given = to
      return value().slice(from, to)
    },
    placed() {
      keep(rest())
      if (field && !cuts.length && !composing && !rest()) {
        field.value = ''
        given = 0
      }
    },
  }
}
