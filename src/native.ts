import type { Editor } from './editor.ts'
import { focusControl, host, journalDevice, lockHelp, lockName, wording } from './host.ts'
import { dailyCount, done, pad, shift, writingToday } from './journal.ts'
import { followKeyboard, installQuotes, useQuotes } from './quotes.ts'
import { entries, flush, goal, projects } from './store.ts'
import { isRecord } from './types.ts'
import { $, icon, modal, tell } from './ui.ts'
import { isWidgetPage, widgetsSoon, type WidgetPage } from './widgets.ts'

interface Bridge {
  postMessage(message: Record<string, unknown>): Promise<unknown>
}
declare global {
  interface Window {
    webkit?: { messageHandlers?: { wordhoard?: Bridge } }
  }
}

const handler = window.webkit?.messageHandlers?.wordhoard
// Without the reminders and the lock, the iPhone app only takes drafts.
const bridge = host.can.settings && typeof handler?.postMessage === 'function' ? handler : undefined
const shortcut = '⌘ ⇧ D'
let lastProgress = ''
// The apps look up the words, and the page marks the misspelled ones.
export const spellingHost = bridge && ((message: Record<string, unknown>) => bridge.postMessage(message))

/** How close in meaning each word is to what was typed, from -1 to 1. Null if the app can't tell. */
export const closeness = bridge && (async (text: string, words: string[]) => {
  const answer = await bridge.postMessage({action:'closeness', text, words}).catch(() => null)
  return Array.isArray(answer) && answer.length === words.length && answer.every(n => typeof n === 'number') ? answer as number[] : null
})

// Never send the writing or titles. Three completed days through yesterday
// are enough to decide both today's and tomorrow's streak reminder.
export function nativeProgress(day = writingToday(entries), dailyCredit?: number) {
  if (!bridge) return
  const entry = entries.get(day), words = dailyCredit ?? dailyCount(entry)
  let streak = 0
  while (streak < 3 && done(entries.get(shift(day, -streak - 1)))) streak++
  // The daily count and peak include journal and manuscript credit. A
  // manuscript can also have credit for today without a matching day total.
  const wrote = words > 0 || (entry?.peakWords ?? 0) > 0 ||
    [...projects.values()].some(p => p.credit?.date === day && p.credit.words > 0)
  const message = {action: 'progress', day, words, goal: entry?.goal ?? goal, streak, met: done(entry), wrote}
  // The widgets also show what this message leaves out, such as a goal for tomorrow.
  widgetsSoon()
  const key = JSON.stringify(message)
  if (lastProgress === key) return
  lastProgress = key
  bridge.postMessage(message).catch(() => { lastProgress = '' })
}

export function printPage() {
  if (bridge) bridge.postMessage({action: 'print'}).catch(() => tell('Couldn’t open the print window. Try again.'))
  else window.print()
}

interface Settings {
  reminder: boolean
  reminderError?: boolean
  minutes: number
  nudge: boolean
  denied: boolean
  lock: boolean
  lockName?: string
  delay: number
  dictation: boolean
  quotes?: unknown
  update?: Update
  journal?: Journal & {others: Journal[]}
}
// Only the Mac App Store version sends these, because only it can switch.
// own: in the app's container. old: the folder of the downloaded app.
interface Journal {
  key: string
  path: string
  own: boolean
  old: boolean
}
const validJournal = (value: unknown): value is Journal => isRecord(value) && typeof value.key === 'string' &&
  typeof value.path === 'string' && typeof value.own === 'boolean' && typeof value.old === 'boolean'
interface Update {
  version: string
  automatic: boolean
  status: 'idle' | 'checking' | 'current' | 'failed' | 'downloading' | 'ready'
  next?: string
}
function validUpdate(value: unknown): value is Update {
  return isRecord(value) && typeof value.version === 'string' && typeof value.automatic === 'boolean' &&
    ['idle', 'checking', 'current', 'failed', 'downloading', 'ready'].includes(String(value.status)) &&
    (value.next === undefined || typeof value.next === 'string')
}
function validSettings(value: unknown): value is Settings {
  return isRecord(value) && typeof value.reminder === 'boolean' && typeof value.nudge === 'boolean' &&
    (value.reminderError === undefined || typeof value.reminderError === 'boolean') &&
    typeof value.lock === 'boolean' && (value.lockName === undefined || typeof value.lockName === 'string') && typeof value.denied === 'boolean' && typeof value.dictation === 'boolean' &&
    typeof value.minutes === 'number' && Number.isInteger(value.minutes) && value.minutes >= 0 && value.minutes < 1440 &&
    typeof value.delay === 'number' && [0, 1, 5, 15, 60].includes(value.delay) &&
    (value.update === undefined || validUpdate(value.update)) &&
    (value.journal === undefined || (validJournal(value.journal) && 'others' in value.journal &&
      Array.isArray(value.journal.others) && value.journal.others.every(validJournal)))
}
async function settings(message: Record<string, unknown> = {action: 'settings'}) {
  const result = await bridge?.postMessage(message)
  if (!validSettings(result)) throw Error(`Couldn’t read ${wording.settings}.`)
  useQuotes(result.quotes)
  return result
}

function showJournals(main: HTMLElement, journal: Journal & {others: Journal[]}) {
  let section = main.querySelector<HTMLElement>('#journals')
  if (!section) {
    section = document.createElement('section')
    section.id = 'journals'
    $('#on-mac', main).after(section)
  }
  const send = (message: Record<string, unknown>) =>
    bridge?.postMessage(message).catch(() => tell('Couldn’t open the folder. Try again.'))
  const name = ({own, old}: Journal) => own ? 'This app’s own journal' : old ? 'The downloaded app’s journal' : 'Another journal'
  const row = (title: string, detail: string, label: string, message: Record<string, unknown>) => {
    const p = document.createElement('p'), text = document.createElement('span'), small = document.createElement('small')
    const button = document.createElement('button')
    p.className = 'pref'
    small.textContent = detail
    text.append(title, small)
    button.type = 'button'
    button.className = 'text-btn'
    button.textContent = label
    button.setAttribute('aria-label', `${label}: ${title}`)
    button.onclick = () => send(message)
    p.append(text, button)
    return p
  }
  const heading = document.createElement('h2')
  heading.textContent = 'Your journal'
  const note = document.createElement('p')
  note.textContent = 'The downloaded Wordhoard uses this journal too. If you delete that app, drag only the app to the Trash. ' +
    'Cleaning apps may offer to delete this folder as well, and your journal and its backups are in it.'
  section.replaceChildren(heading,
    row('Open now: ' + name(journal), journal.path, 'Show in Finder', {action: 'show-journal'}),
    ...journal.old ? [note] : [],
    ...journal.others.map(other => row(name(other), other.path, 'Open', {action: 'open-journal', journal: other.key})),
    row('A journal somewhere else', 'You choose its folder.', 'Find the folder…', {action: 'open-journal'}))
}

let refreshSettings: (() => void) | undefined
export function showNativeSettings(main: HTMLElement) {
  if (!bridge) return
  const section = document.createElement('section')
  section.id = 'on-mac'
  section.innerHTML = `<h2>On ${journalDevice()}</h2>
    <label class="pref"><span>Daily reminder<small>Only on days you haven’t reached your goal.</small></span>
      <input type="checkbox" id="reminder"></label>
    <div id="reminder-options" hidden>
      <label class="pref"><span>Remind me at</span><input id="reminder-time" type="time" required></label>
      <label class="pref"><span>Streak reminder at 9:30 pm<small>Only if you haven’t written today and your streak is at least three days.</small></span>
        <input type="checkbox" id="streak-reminder"></label>
    </div>
    <p id="permission" role="status" hidden>Allow notifications in ${wording.notifications}.</p>
    <p id="reminder-error" role="status" hidden>Wordhoard couldn’t schedule all your reminders.
      <button type="button" class="text-btn" id="retry-reminders">Try again</button></p>
    <p id="reminder-change-error" role="status" hidden>Couldn’t save your reminder settings. Try again.</p>
    <label class="pref"><span>Lock Wordhoard with <span id="lock-name">${lockName()}</span><small id="lock-help">${lockHelp()}</small></span>
      <input type="checkbox" id="lock"></label>
    <label class="pref" id="lock-options" hidden><span>Lock after</span><select id="lock-delay">
      <option value="0">Immediately</option><option value="1">1 minute</option>
      <option value="5">5 minutes</option><option value="15">15 minutes</option><option value="60">1 hour</option>
    </select></label>
    <div id="updates" hidden>
      <label class="pref"><span>Update automatically<small>Checks GitHub once a day. Updates install when you quit.</small></span>
        <input type="checkbox" id="automatic-updates"></label>
      <p class="pref"><span><span id="app-version"></span><small id="update-status" role="status"></small></span>
        <button type="button" class="text-btn" id="update-button">Check now</button></p>
    </div>`
  $('section', main).after(section)
  const input = (id: string) => $<HTMLInputElement>(id, section)
  const reminder = input('#reminder'), time = input('#reminder-time'), nudge = input('#streak-reminder')
  const retry = $<HTMLButtonElement>('#retry-reminders', section)
  const scheduleError = $('#reminder-error', section), changeError = $('#reminder-change-error', section)
  const lock = input('#lock'), delay = $<HTMLSelectElement>('#lock-delay', section)
  const automatic = input('#automatic-updates'), updateButton = $<HTMLButtonElement>('#update-button', section)
  const updates = $('#updates', section), appVersion = $('#app-version', section), updateStatus = $('#update-status', section)
  if (host.platform === 'ios') updates.remove() // The App Store updates it.
  const controls = [reminder, time, nudge, retry, lock, delay, automatic]
  let last: Settings | undefined, busy = false, pending = false
  function render(prefs: Settings) {
    reminder.checked = prefs.reminder
    time.value = pad(Math.floor(prefs.minutes / 60)) + ':' + pad(prefs.minutes % 60)
    nudge.checked = prefs.nudge
    $('#reminder-options', section).hidden = !prefs.reminder
    $('#permission', section).hidden = !prefs.denied
    scheduleError.hidden = !prefs.reminder || prefs.denied || !prefs.reminderError
    lock.checked = prefs.lock
    $('#lock-name', section).textContent = lockName(prefs.lockName)
    $('#lock-help', section).textContent = lockHelp(lockName(prefs.lockName))
    delay.value = String(prefs.delay)
    $('#lock-options', section).hidden = !prefs.lock
    const {update} = prefs
    updates.hidden = !update
    if (update) {
      const {status, next = ''} = update
      automatic.checked = update.automatic
      appVersion.textContent = 'Wordhoard ' + update.version
      updateStatus.textContent = status === 'checking' ? 'Checking…' : status === 'downloading' ? `Downloading ${next}…` :
        status === 'ready' ? next + ' is ready to install.' : status === 'current' ? 'You’re up to date.' :
        status === 'failed' ? 'Couldn’t check for updates. Try again later.' : ''
      updateButton.textContent = status === 'ready' ? 'Restart to update' : 'Check now'
      updateButton.disabled = status === 'checking' || status === 'downloading'
    }
    if (!last && prefs.dictation && host.can.dictation) {
      $('section:last-child', main).insertAdjacentHTML('beforeend',
        `<p class="pref">Start or stop dictation<kbd>${shortcut}</kbd></p>`)
    }
    if (prefs.journal) showJournals(main, prefs.journal)
    last = prefs
  }
  async function refresh(message?: Record<string, unknown>, retrying = false) {
    if (busy || !section.isConnected) return
    busy = true
    const focused = controls.find(control => control === document.activeElement)
    for (const control of controls) control.disabled = true
    try {
      const result = await settings(message)
      if (message?.action === 'reminders') changeError.hidden = true
      if (section.isConnected) render(result)
    } catch (error) {
      if (!section.isConnected) return
      if (last) render(last)
      if (message?.action === 'reminders') changeError.hidden = retrying
      else tell(error instanceof Error ? error.message : `Couldn’t save ${wording.settings}.`, 6000)
    } finally {
      busy = false
      for (const control of controls) control.disabled = !last
      if (document.activeElement === document.body) {
        const target = focused === retry && scheduleError.hidden ? reminder : focused
        focusControl(target, {preventScroll: true})
      }
      if (pending) {
        pending = false
        void refresh()
      }
    }
  }
  retry.onclick = () => {
    if (last) return refresh({action: 'reminders', reminder: last.reminder, minutes: last.minutes, nudge: last.nudge}, true)
  }
  updateButton.onclick = () => {
    const action = last?.update?.status === 'ready' ? 'install-update' : 'check-updates'
    bridge?.postMessage({action}).catch(() => tell('Couldn’t update Wordhoard. Try again.'))
  }
  section.onchange = event => {
    if (event.target === automatic) return refresh({action: 'updates', automatic: automatic.checked})
    if (event.target === delay || event.target === lock) {
      return refresh({action: 'lock', lock: lock.checked, delay: Number(delay.value)})
    }
    if (!time.validity.valid) {
      if (last) render(last)
      return
    }
    return refresh({action: 'reminders', reminder: reminder.checked,
      minutes: time.valueAsNumber / 60000, nudge: nudge.checked})
  }
  refreshSettings = () => {
    if (busy) pending = true
    else void refresh()
  }
  refreshSettings()
}

// The app captures the actual document and editor together. The closure
// can still apply an edit to the original store object if the view goes away.
interface SpeechTarget {
  editor: Editor
  insert(phrase: string, start: number, end: number): number
}
type GetTarget = () => SpeechTarget | undefined
interface Session {
  id: string
  editor: Editor
  start: number
  end: number
  ended: boolean
  stop(): Promise<boolean>
  stopping(): void
  insert(phrase: string): void
  finish(warning?: string): void
}
let current: Session | undefined

export const dictating = () => !!current
export function stopDictation() {
  return current?.stop()
}

function installDictation(app: Bridge, getTarget: GetTarget) {
  const mic = document.createElement('button')
  mic.type = 'button'
  mic.className = 'ib'
  mic.id = 'dictate'
  mic.setAttribute('aria-keyshortcuts', 'Meta+Shift+D')
  const symbol = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
    <rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg>`
  const status = document.createElement('span')
  status.id = 'dictation-status'
  status.setAttribute('role', 'status')
  const preview = document.createElement('div')
  preview.id = 'dictation-preview'
  preview.setAttribute('aria-hidden', 'true')
  document.body.append(preview)
  $('#tools').prepend(mic, status)

  function button(recording: boolean) {
    mic.title = (recording ? 'Stop' : 'Start') + ' dictation (' + shortcut + ')'
    mic.setAttribute('aria-label', mic.title)
    mic.classList.toggle('tool-active', recording)
    mic.innerHTML = recording ? icon('square') : symbol
  }
  button(false)

  // The preview is outside the editor, never part of its DOM, word
  // count, clipboard, undo stack or autosave. Anchor it to the phrase.
  function place() {
    if (!current || !preview.textContent) return
    const rect = current.editor.caretRect(current.end)
    const bottom = Math.min(innerHeight, $('#dock').getBoundingClientRect().top)
    const limit = status.textContent ? Math.min(bottom, status.getBoundingClientRect().top) : bottom
    const above = rect.top - 3, below = limit - rect.bottom - 3
    const room = Math.floor(Math.max(above, below))
    preview.hidden = rect.bottom <= 0 || rect.top >= bottom || room <= 0
    if (preview.hidden) return
    // Prefer below the caret. If neither side fits, show the latest words
    // on the roomier side, measuring afresh after scrolling or zooming.
    preview.style.height = ''
    const height = preview.offsetHeight
    if (height > room) preview.style.height = room + 'px'
    preview.style.left = Math.max(8, Math.min(rect.left, innerWidth - preview.offsetWidth - 8)) + 'px'
    preview.style.top = (height <= below || below >= above ? rect.bottom + 3 : above - Math.min(height, room)) + 'px'
    preview.scrollTop = preview.scrollHeight
  }
  document.addEventListener('selectionchange', place)
  window.addEventListener('scroll', place)
  window.addEventListener('resize', place)

  function toggle() {
    if (current) return current.stop()
    if (modal.open || document.hidden) return
    const target = getTarget()
    if (!target) return
    const {editor} = target
    editor.focus({preventScroll: true})
    const id = crypto.randomUUID()
    const {promise: finished, resolve} = Promise.withResolvers<boolean>()
    let timeout: number | undefined
    const session: Session = {
      id, editor, ended: false, start: editor.selectionStart, end: editor.selectionEnd,
      insert(phrase) {
        if (!/[^ \t]/.test(phrase)) return
        session.start = session.end = target.insert(phrase, session.start, session.end)
      },
      stopping() {
        if (session.ended || timeout !== undefined) return
        status.textContent = 'Finishing dictation…'
        place()
        timeout = setTimeout(() => session.finish('Dictation timed out. Check the last phrase.'), 3000)
      },
      stop() {
        if (!session.ended && timeout === undefined) {
          session.stopping()
          app.postMessage({action: 'stop', session: id}).catch(() =>
            session.finish('Couldn’t finish dictation. Check the last phrase.'))
        }
        return finished
      },
      finish(warning) {
        if (session.ended) return
        session.ended = true
        clearTimeout(timeout)
        // Final events remove their own preview. On failure or timeout,
        // commit exactly the remaining draft before acknowledging a save.
        session.insert(preview.textContent || '')
        status.textContent = preview.textContent = ''
        editor.setReadOnly(false)
        button(false)
        if (warning) tell(warning, 8000)
        resolve(flush())
        finished.then(() => { if (current === session) current = undefined })
      },
    }
    current = session
    editor.setReadOnly(true)
    button(true)
    status.textContent = 'Preparing dictation…'
    app.postMessage({action: 'start', session: id}).catch(error => {
      session.finish(error instanceof Error ? error.message : 'Couldn’t start dictation.')
    })
  }
  mic.onmousedown = event => event.preventDefault()
  mic.onclick = toggle
  document.addEventListener('keydown', event => {
    if (event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey && !event.isComposing &&
        event.key.toLowerCase() === 'd' && !modal.open && document.querySelector('#editor')) {
      event.preventDefault()
      if (!event.repeat) toggle()
    }
  })
  window.addEventListener('wordhoard-native', event => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : null
    if (!current || current.ended || !isRecord(detail) || detail.session !== current.id || typeof detail.text !== 'string') return
    switch (detail.kind) {
      case 'status': status.textContent = detail.text; place(); break
      case 'preview': preview.textContent = detail.text; place(); break
      case 'final':
        current.insert(detail.text)
        preview.textContent = typeof detail.preview === 'string' ? detail.preview : ''
        place()
        break
      case 'stopping': current.stopping(); break
      case 'error': current.finish(detail.text); break
      case 'stopped': current.finish(); break
    }
  })
}

export function setupNative(openToday: () => void, getTarget: GetTarget, openSettings: () => void,
    find?: (action: 'find' | 'replace' | 'search-all') => void, openFromWidget?: (page: WidgetPage, id: string) => void) {
  installQuotes()
  // An iPhone or iPad keyboard has its own setting for smart quotes.
  if (host.platform === 'ios') followKeyboard()
  if (!handler) useQuotes({on: true})
  if (!bridge) return
  const app = bridge
  window.addEventListener('focus', () => refreshSettings?.())
  window.addEventListener('wordhoard-native', event => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : null
    if (isRecord(detail) && detail.kind === 'today') openToday()
    if (isRecord(detail) && isWidgetPage(detail.kind)) openFromWidget?.(detail.kind, String(detail.id))
    if (isRecord(detail) && detail.kind === 'settings') openSettings()
    if (isRecord(detail) && (detail.kind === 'find' || detail.kind === 'replace' || detail.kind === 'search-all')) find?.(detail.kind)
    if (isRecord(detail) && detail.kind === 'quotes') settings().catch(() => {})
    if (isRecord(detail) && (detail.kind === 'reminders' || detail.kind === 'updates')) refreshSettings?.()
  })
  settings().then(prefs => { if (prefs.dictation && host.can.dictation) installDictation(app, getTarget) })
    .catch(() => tell(`Couldn’t load ${wording.settings}.`))
}
