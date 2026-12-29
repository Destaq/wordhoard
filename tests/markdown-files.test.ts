import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { bookSource, manuscript, type Manuscript } from '../src/manuscript.ts'
import { editedChapters, exportDay, exportPassage, importPassage, markedChapters, withoutMarkers } from '../src/scenes.ts'
import { parseFile } from '../src/transfer.ts'
import { Marked } from '../src/vendor/marked.esm.ts'

const work = (kind: Manuscript['kind'], ...texts: string[]): Manuscript =>
  ({kind, title:'Tides', chapters:texts.map(text => ({title:'', text}))})
const texts = (book: Manuscript) => book.chapters.map(({title, text}) => ({title, text}))
const elsewhere = (file: string) => {
  const page = document.createElement('article')
  page.innerHTML = new Marked().parse(file, {async:false})
  return page
}

test('other readers see the same paragraphs, lines and scene breaks in an exported story or book', () => {
  const text = 'She left.\n---\nHe did.\n\n#\n\nThree.\n*\nFour\nlines here.\n\nOne.[^1]\n[^1]: A note.\nNext one.'
  for (const kind of ['story', 'book'] as const) {
    const page = elsewhere(manuscript(work(kind, text)))
    assert.deepEqual([...page.querySelectorAll('h1, h2')].map(h => h.textContent), ['Tides', kind === 'book' ? 'Chapter 1' : 'Scene 1'])
    assert.equal(page.querySelectorAll('hr').length, 3)
    assert.equal(page.querySelectorAll('ul').length, 0)
    assert.equal(page.querySelectorAll('br').length, 1)
    assert.match(page.textContent, /Next one\./)
  }
})

test('exported stories and books reopen exactly as they were typed', () => {
  for (const text of ['One.\n#\nTwo.\n*\nThree.\n⁂\nFour\nline.', 'Two spaces  \nand three   \nand four    \nend  ', 'She said.\n--\nHe did.\n-\nOK.',
    'Windows  \r\nlines\r\n\r\n* * *\r\nold Mac\rlines', '# \n\n>  \n> - \n\n#  \nText.', '~~~\nLeft  \nalone\n~~~\n\nAfter.', '1945. We fled.\n---\nHome.', '']) {
    for (const kind of ['story', 'book'] as const) {
      const book = work(kind, text, 'And then.', text)
      assert.deepEqual(markedChapters(bookSource(manuscript(book), book.title), kind), texts(book))
    }
    const file = exportPassage(text), [passage] = markedChapters(file, 'story') ?? [{text:file}]
    assert.equal(passage?.text, text)
  }
})

test('files from versions 1.0.6 and 1.0.7 still open as they were typed', () => {
  // Written by those versions, with the corrections of their own rules.
  const files: [string, string[]][] = [
    ['[wordhoard-chapter:auto]: #2 "18:1:"\n\n## Chapter 1\n\n1945\\. We fled.\n#\nHome\nat last.\n---\nEnd.\n\n' +
      '[wordhoard-chapter:auto]: #2 "22:4:%3C"\n\n## Chapter 2\n\nBefore. &lt;!-- cut -->', ['1945. We fled.\n#\nHome\nat last.\n---\nEnd.', 'Before. <!-- cut -->']],
    ['[wordhoard-chapter:auto]: #1\n\n## Chapter 1\n\nTwo spaces  \nstay  \nhere.', ['Two spaces  \nstay  \nhere.']],
  ]
  for (const [file, was] of files) assert.deepEqual((markedChapters(file) ?? []).map(c => c.text), was)
})

test('a file changed in another app keeps its chapters and shows no markers', () => {
  const book = work('book', 'One.\n#\nTwo\nlines.', 'Three.'), file = manuscript(book).replace('One.', 'One, two.')
  assert.equal(markedChapters(file), undefined)
  assert.deepEqual(editedChapters(file)?.map(c => c.text), ['One, two.\n\n***\n\nTwo\nlines.', 'Three.'])
  const cut = file.replace(/\n\n\[wordhoard[^\n]*\n\n## Chapter 2[^]*/, '')
  assert.equal(editedChapters(cut), undefined)
  assert.equal(withoutMarkers(cut), '## Chapter 1\n\nOne, two.\n\n***\n\nTwo  \nlines.')
  assert.equal(withoutMarkers('Just prose.\n\n[wordhoard-chapter:x'), 'Just prose.\n\n[wordhoard-chapter:x')
})

test('a day, a version and a draft saved as Markdown return to the journal as they were typed', () => {
  const pages = ['Woke at six. <sigh>\nMum rang.\n\n[Mum]: Okay.\n\n###\n\n1984. That was the year.', 'Woke at six.\nMum rang.\n\nSlept badly.',
    'Plain.\n\n\tA tab. \n', 'One.\n\nTwo.', '=== BODY ===\nof work', 'One.\n[wordhoard-chapter:text]: #1\n\nTwo\nlines.',
    '[wordhoard-chapter:text]: #1\n\nCopied.', '[wordhoard-chapter:x', 'Trailing  \nspaces   \nhere ']
  const titles = [undefined, 'A title', '###', 'Low <sigh> *tide* #', 'One\\', 'R&D &amp; [Mum]']
  for (const text of [...pages, '']) for (const typed of [text, '# A heading\n\n' + text, '# A heading']) {
    for (const title of titles) {
      const [day] = parseFile('2026-12-20.md', exportDay({title, text:typed}) || ' x', '2026-12-24')
      assert.equal(day?.date, '2026-12-20')
      assert.equal(day.title, title)
      if (typed || title) assert.equal(day.text, typed)
    }
    assert.equal(importPassage(exportPassage(typed)), typed)
  }
  // Other readers see the title, the heading and no marker.
  assert.equal(exportDay({title:'A title', text:'One.\n\nTwo.'}), '# A title\n\nOne.\n\nTwo.')
  assert.equal(elsewhere(exportDay({title:'Low <sigh>', text:'# Rain\n\nOne.'})).textContent, 'Low <sigh>\nRain\nOne.\n')
  assert.equal(elsewhere(exportDay({text:'# Rain\n\nOne.'})).textContent, 'Rain\nOne.\n')
  // A day that version 1.2.1 saved in this form, too.
  assert.deepEqual((({title, text}) => ({title, text}))(parseFile('2026-12-20.md', '# Low tide\n\nOne.', '2026-12-24')[0]!), {title:'Low tide', text:'One.'})
  // Neither a draft with no date nor a whole paragraph names the day.
  assert.equal(parseFile('draft.md', '# Low tide\n\nOne.', '2026-12-24')[0]?.title, undefined)
  const long = `# ${'word '.repeat(60)}\n\nOne.`
  assert.equal(parseFile('2026-12-20.md', long, '2026-12-24')[0]?.text, long)
  // Changed in another app: nothing typed there is lost, and no marker shows.
  const file = exportPassage('Woke at six.\nMum rang.')
  const edited = (text: string) => parseFile('2026-12-20.md', text, '2026-12-24')[0]?.text
  assert.equal(edited(file.replace('six', 'ten')), 'Woke at ten.\nMum rang.')
  assert.equal(edited('For Mum.\n\n' + file), 'For Mum.\n\nWoke at six.\nMum rang.')
  assert.equal(edited('# Sunday\n\n' + file), 'Woke at six.\nMum rang.')
  assert.equal(edited(file + '\n\n' + file), 'Woke at six.  \nMum rang.\n\nWoke at six.  \nMum rang.')
})

test('files from the versions up to 1.1.0 still open as they were typed, and those versions can open most new ones', () => {
  // Written by version 1.1.0, which took the second paragraph and all below it for code.
  const typed = '\tShe left.\n\n\t*"Come here,"* she said.\nAnd again.\n\n\t1945. He went.'
  const old = '[wordhoard-chapter:auto]: #1 "14:0:%09,63:0:%09,67:1:////2"\n\n## Chapter 1\n\nShe left.\n\n\t*"Come here,"* she said.\nAnd again.\n\n1945\\. He went.'
  assert.deepEqual(markedChapters(old), [{title:'', text:typed}])
  const page = '[wordhoard-chapter:text]: #1 "0:0:%09////2"\n\nShe left.\n\n\t*"Come here,"* she said.'
  assert.equal(importPassage(page), '\tShe left.\n\n\t*"Come here,"* she said.')

  const file = manuscript(work('book', typed)), marker = (text: string) => /^\[wordhoard-chapter[^\n]*$/m.exec(text)?.[0]
  assert.match(marker(file) ?? '', /\/3\/2"$/)
  assert.deepEqual(markedChapters(bookSource(file, 'Tides')), [{title:'', text:typed}])
  assert.equal(importPassage(exportPassage(typed)), typed)
  assert.equal(elsewhere(file).querySelectorAll('pre').length, 0)
  assert.equal(elsewhere(file).querySelectorAll('br').length, 1)
  // Changed in another app, it keeps every word.
  assert.deepEqual(editedChapters(bookSource(file.replace('left', 'ran'), 'Tides')),
    [{title:'', text:'She ran.\n\n*"Come here,"* she said.\nAnd again.\n\n1945\\. He went.'}])
  // Files that those versions write in the same way keep their number.
  assert.match(marker(manuscript(work('book', '\t*She* left.\nHe stayed.'))) ?? '', /[^3]\/2"$/)
  assert.match(marker(exportPassage('\tShe left.\n\n\tHe stayed.')) ?? '', /[^3]\/2"$/)
  assert.doesNotMatch(marker(manuscript(work('book', 'She left.'))) ?? '', /"/)
})

test('a file that version 1.1.0 wrote with a link to a manuscript still opens as it was typed', () => {
  // That version doesn't know such links, so it leaves them in its files.
  const link = '[Low Water](wordhoard:manuscript/a-1)', typed = `\tShe read ${link}.\n\n\t“Go.”`
  assert.equal(importPassage(`[wordhoard-chapter:text]: #1 "0:0:%09,${typed.indexOf('\t“') - 1}:0:%09////2"\n\nShe read ${link}.\n\n“Go.”`), typed)
  const file = `[wordhoard-chapter:auto]: #1 "14:0:%09,${typed.indexOf('\t“') + 13}:0:%09////2"\n\n## Chapter 1\n\nShe read ${link}.\n\n“Go.”`
  assert.deepEqual(markedChapters(file), [{title:'', text:typed}])
  assert.equal(importPassage(exportPassage(typed)), typed.replace(link, 'Low Water'))
})
