import { isWhole } from './articles.ts'
import { blocks } from './blocks.ts'
import { exportMarkdown, headingTitle } from './markdown.ts'
import { combineChapters } from './references.ts'
import { exportChapters, exportDay, unitTitle } from './scenes.ts'
import type { Chapter, Project } from './types.ts'

export interface Manuscript {
  title: string
  kind: Project['kind']
  icon?: string
  chapters: Pick<Chapter, 'title' | 'text'>[]
  sceneBreak?: string
}

export { chapterName } from './scenes.ts'

// A submission has its own title line on each chapter's first page.
// The reader and Markdown can reuse a heading already in the prose.
export function chapterTexts(book: Manuscript, submission = false) {
  if (isWhole(book)) return book.chapters.map(c => c.text)
  const chapters = book.chapters.map(({title, text}) => ({title:headingTitle(title), text}))
  if (!submission) return exportChapters({...book, chapters}, false)
  const unit = unitTitle(book) + ' '
  return chapters.map((c, i) => '## ' + (c.title || unit + (i + 1)) + '\n\n' + c.text)
}

export function manuscript(book: Manuscript) {
  if (isWhole(book)) return exportDay({title:book.title, text:book.chapters[0]?.text ?? ''})
  const cover = '# ' + headingTitle(book.title)
  if (book.kind !== 'script') return [exportMarkdown(cover), ...exportChapters(book)].join('\n\n')
  return exportMarkdown(combineChapters([cover, ...chapterTexts(book)]))
}

// Preserve an ordinary opening section. Only consume a book cover if
// its title already matches or its first boundary and count agree.
export function bookSource(source: string, title: string) {
  const cover = /^# ([^\n]+)\n\n(?=(?:[ \t]*\n)*## [ \t]*\S)/.exec(source)
  if (!cover) return source
  const body = source.slice(cover[0].length)
  if (!body.includes(':cover]: #')) return cover[1] === title ? body : source
  const lines = body.split('\n'), context = blocks(lines)
  const headings = lines.flatMap((line, i) => context[i]?.heading === 2 && /^## [ \t]*\S/.test(line) ? [i] : [])
  let at = (headings[1] ?? 0) - 1
  while (at > 0 && !lines[at]?.trim()) at--
  const marker = /^\[wordhoard-chapter(?:-\d+)?:cover\]: #(\d+)$/.exec(lines[at] ?? '')
  if (!marker || headings.length !== Number(marker[1]) || lines[at - 1] !== '' || lines[at + 1] !== '') return source
  lines.splice(at, 2)
  return lines.join('\n')
}
