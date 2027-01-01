import { host } from './host.ts'

// Everything about typing on an iPhone or iPad that still has to be proved on
// a real one (gate G1). Change it here after the test, not where it is used.
// None of it applies to the Mac app or the browser.
const ios = host.platform === 'ios'

// For fields that hold a search or a replacement. iOS would capitalize and
// correct them, and Replace all would then write a word nobody typed.
export const asTyped = ios ? ' autocorrect="off" autocapitalize="none"' : ''

// Titles and names follow the writer's own setting, like the page.
let corrects = false
export function setCorrections(on: boolean) { corrects = on }
export function asTheWriterTypes(form: HTMLElement) {
  if (!ios) return
  for (const field of form.querySelectorAll('input,textarea'))
    if (!field.hasAttribute('autocorrect')) field.setAttribute('autocorrect', corrects ? 'on' : 'off')
}

export const glass = {
  // The starting value of the setting. Off until the device test shows that a
  // correction can't damage the text around it.
  autocorrect: false,
  // The host turns off smart dashes and Writing Tools; the page can't.
  attributes: {autocapitalize: 'sentences', writingsuggestions: 'false'},
  // iOS joins the hyphens of a scene break into a dash as they are typed.
  dashes: ios,
  // Changing chapter: a hidden text area takes the keyboard and whatever is
  // typed until the next editor is ready. Off, the writer has to tap again.
  holdTyping: ios,
  // Leave Markdown markers as they are while selection handles are dragged.
  freezeMarkers: ios,
  // With the keyboard away, iOS brings it up for a double tap or a long press,
  // but selects no word. Select it then, as it does with the keyboard there.
  firstTouch: ios,
  // Room kept between the caret and the keyboard bar, in lines of text, and
  // where the caret sits in focus mode, as a part of the visible height.
  caretLines: 2,
  focusLine: .4,
  // Fill in distant chapters only once the page has stopped for this long.
  settle: 150,
}

// Focus raises the keyboard, so a phone only gives it back to a writer who had
// it. A tap can take focus away before its click arrives, so look at the start
// of the tap as well.
const surface = 'body:not(.reading) #editor,#held-text'
const focused = () => !!document.activeElement?.matches?.(surface)
let pressed = false, finger: PointerEvent | undefined, lifted: (() => void) | undefined, later: ReturnType<typeof setTimeout>[] = [], pressedAt = 0, scrolled = 0
if (ios) {
  document.addEventListener('pointerdown', ev => { finger = ev; lifted = undefined; pressedAt = performance.now(); scrolled = window.scrollY }, true)
  // The next touch or letter comes from the writer, and nothing may move then.
  for (const type of ['pointerdown', 'beforeinput', 'keydown', 'compositionstart']) document.addEventListener(type, () => {
    later.forEach(clearTimeout)
    later = []
  }, true)
  const lift = (ev: PointerEvent) => {
    const from = finger, run = lifted
    finger = lifted = undefined
    if (!from || !run || ev.type !== 'pointerup') return
    // A finger that has moved selected something itself. One that hasn't can
    // seem to, by as far as the page is about to scroll away under it.
    const start = scrolled, down = ev.clientY - from.clientY, still = () => Math.abs(ev.screenX - from.screenX) < 10 &&
      [ev.screenY - from.screenY, down, down - (window.scrollY - start)].some(moved => Math.abs(moved) < 10)
    // iOS puts a caret of its own under the finger a moment after it has gone,
    // and later still on a busy device. Handles that are being dragged stay.
    later = [60, 250, 600].map(ms => setTimeout(() => { if (still() && (ms === 60 || document.getSelection()?.isCollapsed)) run() }, ms))
  }
  document.addEventListener('pointerup', lift, true)
  document.addEventListener('pointercancel', lift, true)
  document.addEventListener('pointerdown', () => { pressed = focused() }, true)
  // A scroll, a drag or a long press ends without a click.
  const ended = () => { pressed = false }
  document.addEventListener('pointercancel', ended, true)
  document.addEventListener('pointerup', () => setTimeout(ended, 400), true)
  document.addEventListener('click', () => setTimeout(ended), true)
}
// The long press that is going on, if there is one. The page still moves under
// it as the keyboard comes, and iOS then selects up to wherever the finger is.
// So what it was on is selected once the finger is gone.
export function longPress<T extends {lift: () => void}>(look: (press: PointerEvent) => T | undefined) {
  // iOS doesn't always tell when the finger goes. An old press says nothing.
  const held = finger && performance.now() - pressedAt < 2000 ? look(finger) : undefined
  if (held) lifted = held.lift
  return held
}
export const typing = () => !ios || focused() || pressed

let had = !ios
// Call before a dialog, panel or search bar takes focus. The answer is good for
// one return, so it can't raise the keyboard later on.
export function leaveWriting() { had = typing() }
export function returnToWriting(editor = document.querySelector<HTMLElement>('#editor')) {
  if (had || typing()) editor?.focus({preventScroll: true})
  had = !ios
}
