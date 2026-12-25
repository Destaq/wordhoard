import assert from 'node:assert/strict'
import { prepareSubmission, type Manuscript } from '../src/docx.ts'
import { createEditor } from '../src/editor.ts'
import { countWords } from '../src/journal.ts'
import { bookSource, chapterTexts, manuscript } from '../src/manuscript.ts'
import { exportMarkdown, headingTitle, markdown } from '../src/markdown.ts'
import { bookDefinitions, chapterMarkdown, withDefinitions } from '../src/references.ts'
import { markedChapters } from '../src/scenes.ts'

const story = (text: string): Manuscript => ({kind:'story', title:'Draft', chapters:[{title:'', text}]})

// Compare blocks in reading order, including their nesting, link destinations,
// reference numbers and endnotes. Escaping can change these without changing counts.
function renderedBlocks(source: string | string[], bodyOnly = false) {
  const article = document.createElement('article')
  article.innerHTML = markdown(source)
  if (bodyOnly) {
    article.querySelector('.footnotes')?.remove()
    // The first word can move onto the marker line when a note is
    // removed. Browsers collapse the continuation's leading spaces.
    for (const li of article.querySelectorAll('li')) {
      const first = li.firstChild
      if (first instanceof Text) first.data = first.data.trimStart()
    }
  }
  return Array.from(article.children, block => block.outerHTML)
}

// Reopen an excerpt as a new single-scene draft without the original book's
// definitions. A combined file already contains its titles and all endnotes.
export function roundTrip(source: string | Manuscript, only?: number) {
  const book = typeof source === 'string' ? story(source) : source
  const index = typeof source === 'string' ? 0 : only
  const first = prepareSubmission(book, index).markdown
  if (index === undefined) {
    if (book.kind !== 'script')
      assert.deepEqual(markedChapters(bookSource(first, book.title), book.kind), book.chapters.map(({title, text}) => ({title, text})))
    const editor = createEditor()
    try {
      editor.value = first
      assert.deepEqual(renderedBlocks(editor.value), renderedBlocks(['# ' + headingTitle(book.title), ...chapterTexts(book)]))
      assert.equal(countWords(editor.value), countWords(manuscript(book)))
      assert.equal(exportMarkdown(editor.value), first)
    } finally { editor.dispose() }
  } else {
    const chapters = book.chapters.map(c => c.text)
    const refs = bookDefinitions(chapters), original = chapters[index] ?? ''
    const excerpt = chapterMarkdown(chapters, index)
    const [passage] = markedChapters(first, 'story') ?? [{text:first}]
    assert.equal(passage?.text, excerpt)
    const reopened = story(excerpt)
    const second = prepareSubmission(reopened, 0).markdown
    // Dropping uncited notes may change the endnote list alone. Escaping
    // the resulting excerpt must preserve that list too.
    if (excerpt !== original)
      assert.deepEqual(renderedBlocks(excerpt, true), renderedBlocks(withDefinitions(original, refs), true))
    assert.deepEqual(renderedBlocks(first), renderedBlocks(excerpt))
    assert.equal(second, first)
    assert.equal(countWords(second), countWords(original, refs))
  }
  return first
}
