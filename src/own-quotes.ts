import { putQuotes, unevenQuotes } from './editor.ts'
import type { Manuscript } from './manuscript.ts'
import { marksFor, quoteKind, typesStraight } from './quotes.ts'
import { bookDefinitions } from './references.ts'

// Whole texts that come in from a file, or go out as a document, with one kind
// of quotes. Code, links and measurements such as 6'2" keep theirs. The
// writer's own text is only ever changed in the editor, a paragraph at a time.
function even(texts: readonly string[], kind: 'curly' | 'straight', script: boolean) {
  const wrong = kind === 'curly' ? /["']/ : /[“”‘’]/
  if (!texts.some(text => wrong.test(text))) return [...texts]
  const definitions = bookDefinitions([...texts]), use = kind === 'curly' ? marksFor(texts) : undefined
  return texts.map(text => {
    const source = text.replace(/\r\n?/g, '\n'), found = unevenQuotes(source, use, definitions, script)
    return found.length ? putQuotes(source, found) : text
  })
}
// A title says little about its language, so go by the text under it.
const evenTitle = (title: string, kind: 'curly' | 'straight', texts: readonly string[]) =>
  putQuotes(title, unevenQuotes(title, kind === 'curly' ? marksFor([title, ...texts]) : undefined))

/** Imported texts of one manuscript, with the quotes this writer types. */
export function ownTexts(texts: readonly string[], script = false) {
  const kind = quoteKind()
  return kind ? even(texts, kind, script) : [...texts]
}
export function ownTitle(title: string, texts: readonly string[]) {
  const kind = quoteKind()
  return kind ? evenTitle(title, kind, texts) : title
}

/** A copy for a document that others will read. A book is always set with curly
 *  quotes, and a Word document or a script unless this writer types straight ones.
 *  Those from a phone's keyboard stay as they are. */
export function printedQuotes<T extends Manuscript>(project: T, kind: 'curly' | 'straight' | undefined = quoteKind() ?? (typesStraight() ? undefined : 'curly')): T {
  if (!kind) return project
  const bodies = project.chapters.map(c => c.text), texts = even(bodies, kind, project.kind === 'script')
  return {...project, title:evenTitle(project.title, kind, bodies),
    chapters:project.chapters.map((c, i) => ({...c, title:evenTitle(c.title, kind, bodies), text:texts[i] ?? c.text}))}
}
