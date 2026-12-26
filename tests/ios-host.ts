// The iPhone app around the page: its messages, and recovery files that
// outlive the page. Import before anything from src.
import './dom.mjs'
import {isRecord} from '../src/types.ts'

export const messages: Record<string, unknown>[] = []
export const files = new Map<string, {json: string, when: number}>()
export const host = {refuse: false}
export const prefs = {reminder:false, minutes:1140, nudge:false, denied:false, lock:false, lockName:'Face ID', delay:5, dictation:false}

export function installHost(idiom: 'phone' | 'pad' = 'phone', settings = true) {
  Object.assign(window, {
    wordhoardHost: {platform:'ios', idiom, version:'1.2', can:{sync:false, dictation:false, print:false, sounds:false, settings}},
    webkit: {messageHandlers: {wordhoard: {async postMessage(message: Record<string, unknown>) {
      messages.push(message)
      if (message.action === 'drafts') return [...files].map(([key, file]) => ({key, ...file}))
      if (message.action === 'draft' && typeof message.key === 'string') {
        if (host.refuse) return {saved:false}
        if (typeof message.json === 'string') files.set(message.key, {json:message.json, when:Date.now()})
        else files.delete(message.key)
        return {saved:true}
      }
      return {...prefs}
    }}}},
  })
}
export const written = () => [...files.values()].map(file => {
  const draft: unknown = JSON.parse(file.json)
  if (!isRecord(draft)) throw Error('Not a draft')
  return draft
})
export const native = (detail: Record<string, string>) =>
  window.dispatchEvent(new window.CustomEvent('wordhoard-native', {detail}))
