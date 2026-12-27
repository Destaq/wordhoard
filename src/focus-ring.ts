// Show focus rings only while someone moves around with the keyboard. Browsers
// also draw them after typing or when the app moves focus itself.
const moves = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])
const fields = 'textarea,select,[contenteditable],input:not([type=checkbox],[type=radio],[type=range],[type=button])'

export function setupFocusRings() {
  const root = document.documentElement
  // Listen first, so a handler that moves focus and stops the event still counts.
  document.addEventListener('keydown', ev => {
    // On a Mac, Option-Tab reaches the buttons and menus that Tab passes over.
    if (!moves.has(ev.key) || ev.metaKey || ev.ctrlKey || ev.altKey && ev.key !== 'Tab') return
    // Arrow keys in a text field move the caret, not the focus.
    if (ev.key !== 'Tab' && ev.target instanceof Element && ev.target.closest(fields)) return
    root.dataset.keys = ''
  }, true)
  document.addEventListener('pointerdown', () => { delete root.dataset.keys }, true)
  // Typing in the page ends keyboard navigation too.
  document.addEventListener('beforeinput', ev => {
    if (ev.target instanceof Element && ev.target.closest('#editor')) delete root.dataset.keys
  }, true)
}
