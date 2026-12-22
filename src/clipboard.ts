import { uuid } from './types.ts'

// A clipboard can outlive the editor that cut the text, or be replayed
// from clipboard history. Share only unspent move IDs between windows.
// In a private window without storage, cuts still work in this tab.
const local = new Set<string>()
const key = (token: string) => 'ink:cut-' + token

export function redoCut(token: string) {
  try { localStorage.setItem(key(token), '1') }
  catch { local.add(token) }
}

export function beginCut() {
  const token = crypto.randomUUID()
  redoCut(token)
  return token
}

export function takeCut(token?: string) {
  if (!token || !uuid.test(token)) return false
  if (local.delete(token)) return true
  try {
    if (localStorage.getItem(key(token)) !== '1') return false
    localStorage.removeItem(key(token))
    return true
  } catch { return false }
}

// Undo revokes an unspent move. Only that case can reactivate it on redo.
export const undoCut = takeCut
