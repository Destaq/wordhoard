import { escape, markdown } from './markdown.ts'

// Scripts are plain text in the Fountain format, so they open in other
// screenwriting apps. A blank line separates the parts of a scene.
export type Element = 'slug' | 'cue' | 'paren' | 'speech' | 'shift'
export interface Row { kind: Element | 'action' | 'blank', text: string, line: number }

const place = /^(?:INT|EXT|EST|INT\.?\/EXT|EXT\.?\/INT|I\/E)[. ]/i
const shift = /^(?:FADE (?:IN|OUT|TO BLACK)|CUT TO BLACK|[\p{Lu}\p{N} ]+ TO)[:.]?$/u
export const isSlug = (line: string) => place.test(line) || /^\.[^.\s]/.test(line)

// A name in capitals starts dialogue. Notes such as (V.O.) can be in any case.
function isCue(line: string) {
  if (/^@\S/.test(line)) return true
  const name = line.replace(/\([^()]*\)/g, '').trim()
  return name.length <= 40 && /^[\p{Lu}\p{N}]/u.test(name) && /\p{Lu}/u.test(name) && !/\p{Ll}/u.test(name)
}

// While someone is typing, a name with nothing after it still counts as a
// cue, so the line below is already in place for the dialogue.
export function scriptRows(lines: readonly string[], typing = false): Row[] {
  let speaking = false
  return lines.map((source, line) => {
    const text = source.trim(), next = lines[line + 1]?.trim()
    if (!text) {
      const waiting = speaking && typing && !lines[line + 1]?.trim() && !!lines[line - 1]?.trim()
      speaking = false
      return {kind:waiting ? 'speech' : 'blank', text, line}
    }
    if (speaking) return {kind:/^\(.*\)?$/.test(text) ? 'paren' : 'speech', text, line}
    if (!lines[line - 1]?.trim()) {
      if (isSlug(text)) return {kind:'slug', text, line}
      if (shift.test(text)) return {kind:'shift', text, line}
      if (isCue(text) && (next || typing && next === '' && !lines[line + 2]?.trim())) {
        speaking = true
        return {kind:'cue', text, line}
      }
    }
    return {kind:'action', text, line}
  })
}

// Return moves on to the next part of the scene. A name and its dialogue
// have no blank line between them.
export function scriptReturn(lines: readonly string[], i: number, atEnd: boolean) {
  const text = lines[i]?.trim()
  if (!text) return '\n'
  const kind = scriptRows([...lines.slice(0, i + 1), '', ''], true)[i]?.kind
  return kind === 'cue' || kind === 'paren' || kind === 'speech' && !atEnd ? '\n' : '\n\n'
}

// The characters that force a format aren't part of the script itself.
export const bare = ({kind, text}: Pick<Row, 'kind' | 'text'>) =>
  kind === 'slug' ? text.replace(/^\.(?=[^.])/, '') : kind === 'cue' ? text.replace(/^@/, '').replace(/\s*\^$/, '') :
    kind === 'action' ? text.replace(/^!/, '') : text

export function scriptHtml(source: string) {
  return scriptRows(source.replace(/\r\n?/g, '\n').split('\n')).filter(row => row.kind !== 'blank').map(row => {
    const text = bare(row)
    // Format emphasis, but never let one line become a list or a heading.
    const html = /[*_~=[`\\]/.test(text) && /^[\p{L}*_~=[`\\]/u.test(text) ? markdown(text).replace(/^<p[^>]*>|<\/p>\s*$/g, '') : escape(text)
    return `<p class="${row.kind}" dir="auto">${html}</p>`
  }).join('\n')
}

// Fountain keeps the title in a short block at the top of the file.
const field = /^(?:title|credit|authors?|source|draft date|date|contact|copyright|notes|revision)[ \t]*:/i
export function readFountain(source: string) {
  const lines = source.replace(/^\uFEFF/, '').split('\n')
  if (!field.test(lines[0] ?? '')) return {title:'', text:source}
  const end = lines.findIndex(line => !line.trim()), head = end < 0 ? lines : lines.slice(0, end)
  const at = head.findIndex(line => /^title[ \t]*:/i.test(line))
  const rest = at < 0 ? [] : head.slice(at + 1)
  const stop = rest.findIndex(line => !/^[ \t]/.test(line))
  const title = at < 0 ? '' : [head[at]?.replace(/^[^:]*:/, '') ?? '', ...(stop < 0 ? rest : rest.slice(0, stop))]
    .map(line => line.replace(/[*_]/g, '').trim()).filter(Boolean).join(' ')
  return {title, text:end < 0 ? '' : lines.slice(end + 1).join('\n').replace(/^\n+/, '')}
}

export function writeFountain(title: string, acts: readonly {title: string, text: string}[], author = '') {
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
  const head = ['Title: ' + flat(title), ...(author ? ['Credit: Written by', 'Author: ' + flat(author)] : [])]
  const body = acts.map(({title, text}) => (acts.length > 1 || title ? '# ' + flat(title) + '\n\n' : '') + text.trim())
  return head.join('\n') + '\n\n' + body.join('\n\n') + '\n'
}
