import { isRecord } from './types.ts'

export interface Host {
  platform: 'ios' | 'mac' | 'web'
  idiom: 'phone' | 'pad' | 'desktop'
  // Shown in Settings. The Mac app has its About window.
  version?: string
  // The Mac app from the App Store.
  store?: boolean
  // settings: the reminders and the lock.
  can: { sync: boolean, dictation: boolean, print: boolean, sounds: boolean, settings: boolean }
}
declare global {
  interface Window { wordhoardHost?: Host }
}

// The iPhone and iPad app describes itself before the page loads. The Mac app
// and the browser don't, so tell those two apart by address.
export function readHost(): Host {
  const given: unknown = typeof window === 'undefined' ? undefined : window.wordhoardHost
  if (isRecord(given) && (given.platform === 'ios' || given.platform === 'mac' || given.platform === 'web')) {
    const {platform, idiom, version, store} = given, can = isRecord(given.can) ? given.can : {}
    return {platform, idiom: platform !== 'ios' ? 'desktop' : idiom === 'pad' ? 'pad' : 'phone',
      ...(typeof version === 'string' && version ? {version} : {}), ...(store === true ? {store} : {}),
      can: {sync: can.sync === true, dictation: can.dictation === true, print: can.print === true, sounds: can.sounds === true,
        settings: can.settings === true}}
  }
  const mac = globalThis.location?.protocol === 'wordhoard:' || !!globalThis.navigator?.userAgent?.endsWith(' Wordhoard')
  // Whether a Mac can dictate still comes from its settings message.
  return {platform: mac ? 'mac' : 'web', idiom: 'desktop', can: {sync: false, dictation: true, print: true, sounds: true, settings: true}}
}
export const host = readHost()
const ios = host.platform === 'ios'

// Messages only the iPhone and iPad app understands. Nothing is sent elsewhere.
export function tellHost(message: Record<string, unknown>) {
  if (!ios) return
  try { return window.webkit?.messageHandlers?.wordhoard?.postMessage(message) } catch { return }
}

export function device() {
  if (ios) return host.idiom === 'pad' ? 'this iPad' : 'this iPhone'
  return host.platform === 'mac' ? 'this Mac' : 'this browser'
}
/** Keep the reader's place at a control. On an iPhone or iPad, a menu or a date that
 *  gets focus from the page opens by itself, so its label takes the focus. */
export function focusControl(control: HTMLElement | null | undefined, options?: FocusOptions) {
  const label = ios && control?.matches('select,input[type=date]') ? control.closest('label') : null
  if (label) label.tabIndex = -1
  ;(label ?? control)?.focus(options)
}
// In the title of a chapter kept beside another, for any device to read.
export const madeOn = { iphone: 'iPhone', ipad: 'iPad', mac: 'Mac', web: 'web' }
/** Another device, as the writer calls it: your Mac, your other iPhone. */
export function fromDevice(kind: string | undefined) {
  if (!kind || !Object.hasOwn(madeOn, kind)) return 'another device'
  const { platform, idiom } = readHost(), own = platform === 'ios' ? idiom === 'pad' ? 'ipad' : 'iphone' : platform
  return kind === 'web' ? 'a browser' : (kind === own ? 'your other ' : 'your ') + madeOn[kind as keyof typeof madeOn]
}
export const onDevice = (kind: string | undefined) => (kind === 'web' ? 'in ' : 'on ') + fromDevice(kind)
// A browser page only shows a journal that server.py keeps on the Mac.
export const journalDevice = () => ios ? device() : 'this Mac'
// The app says what unlocks this iPhone or iPad. The passcode always can.
const passcode = 'your passcode'
export const lockName = (given = passcode) => ios ? given : 'Touch ID'
export const lockHelp = (name = lockName()) => !ios ? 'You can also unlock with your Mac password. Files and backups stay unencrypted.' :
  name === passcode ? '' : 'You can also unlock with your passcode.'

// iOS shows the share sheet, where a file is saved or sent. Nothing downloads.
export const saves = (text: string) => ios ? text.replace(/\b([Dd])ownload(?=(?:ing|ed)?\b)/g, (_, d: string) => d === 'D' ? 'Sav' : 'sav')
  .replace(/\b([Ss])av\b/g, '$1ave') : text

// Where the app runs and sync reaches.
export const syncsWith = 'iPhone, iPad and Mac'
// Every other phrase that names the system. Keep them here so no Mac
// wording reaches the iPhone page.
export const wording = ios ? {
  settings: 'your settings',
  notifications: 'Settings → Notifications → Wordhoard',
  kept: (where: string) => `Your writing is saved on ${where}, with an automatic copy each day. Use Full backup to keep one somewhere else.`,
  spelling: 'Spell check',
  googleDocs: 'In Google Docs, choose Share & export → Send a copy → Word',
  googleWord: 'a Google Doc sent as Word',
  pages: 'In Pages, choose Export → Word',
  focus: 'Focus mode',
  icloud: 'the Settings app',
  joinOther: ['Nothing from another device is in iCloud yet. To see the writing from your Mac here, turn on sync on the Mac too:',
    'Open Wordhoard 1.1.0 or later on the Mac, and turn on Sync with iCloud in its Settings. Use the same Apple Account on both.',
    'Then keep Wordhoard open on both while your journal and manuscripts come here. The first time can take a few minutes.'],
  joinFirst: 'To see the writing from your Mac, turn on sync in Wordhoard’s Settings there too, with the same Apple Account.',
  joinLine: 'If you write on a Mac too, turn on sync there as well.',
} : {
  settings: 'Mac settings',
  notifications: 'System Settings → Notifications → Wordhoard',
  kept: (where: string) => `Wordhoard saves your writing on ${where}. Anyone signed in to your account can read it. A full backup includes earlier versions and your daily goal. Your files and backups are unencrypted.`,
  spelling: 'Underline misspelled words',
  googleDocs: 'In Google Docs, choose File > Download > Microsoft Word',
  googleWord: 'a Google Doc downloaded as Microsoft Word',
  pages: 'In Pages, choose File > Export To > Word',
  focus: 'Focus mode (F11)',
  icloud: 'System Settings',
  joinOther: ['Nothing from another device is in iCloud yet. On your iPhone, iPad or other Mac, open Wordhoard’s Settings and turn on Sync with iCloud there too, if you haven’t. Use the same Apple Account on both.'],
  joinFirst: '',
  joinLine: '',
}
