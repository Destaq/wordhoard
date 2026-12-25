import { hasText, readHtml } from './read-html.ts'
import { toFountain, toMarkdown } from './rich-text.ts'

// What Google Docs, Word (on the Mac and on the web) and Apple's own text
// apps put on the clipboard. Their pages carry headings, highlights and
// lists that a plain web page doesn't spell out the same way.
const origin = /docs-internal-guid|\bclass=["']?(?:Mso|TextRun|OutlineElement)|\bmso-|urn:schemas-microsoft-com|Cocoa HTML Writer/i

const letters = (text: string) => text.replace(/[^\p{L}]+/gu, '')
const labels = (text: string) => text.replace(/^[ \t]*\(?[a-z]{1,4}[.)][ \t]/gim, '')

export interface PastePlace { before: string, after: string, chapters: readonly string[], script: boolean }
// The notes join the ones in this manuscript, so their numbers can't clash.
export function documentPaste(text: string, html: string, {before = '', after = '', chapters = [], script = false}: Partial<PastePlace> = {}) {
  if (!text.trim() || !origin.test(html)) return
  let last = 0
  for (const source of [before, after, ...chapters]) for (const [, id] of source.matchAll(/\[\^(\d{1,9})\]/g)) last = Math.max(last, Number(id))
  try {
    const document = readHtml(html)
    if (!hasText(document)) return
    const {text:markdown} = script ? toFountain(document) : toMarkdown(document, {paste:true, notes:last})
    // Fall back to the plain text unless every letter made it across.
    const written = document.blocks.map(block => (block.rows ? block.rows.flat(2) : block.runs).map(run => run.text).join('')).join('\n')
    if (letters(written) !== letters(text) && letters(written) !== letters(labels(text)) && !document.notes.size) return
    const lead = /^ */.exec(text)?.[0] ?? '', trail = /[^ ]( +)$/.exec(text)?.[1] ?? ''
    const kept = document.blocks.filter(block => block.kind !== 'blank'), first = kept[0], final = kept.at(-1)
    const list = !!first?.list
    let body = lead + markdown.trimEnd() + trail
    // A heading or quote needs a line of its own. The editor does this for lists.
    if (!script && first && first.kind !== 'body' && before) body = (/\n[ \t]*\n[ \t]*$/.test(before) ? '' : /\n[ \t]*$/.test(before) ? '\n' : '\n\n') + body
    if (!script && final && (final.kind !== 'body' || final.list) && /^[ \t]*[^\s]/.test(after)) body += '\n\n'
    return {markdown:body, list}
  } catch {} // Too long or too deep for this. The plain text still works.
}
