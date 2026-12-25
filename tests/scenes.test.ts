import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { createEditor } from '../src/editor.ts'
import { blankEntry, countWords, dailyCount, joinChapters, projectSize, recordManuscriptEdit, replaceChapters,
  restoreChapters } from '../src/journal.ts'
import { bookDefinitions } from '../src/references.ts'
import { markdown } from '../src/markdown.ts'
import { bodyText } from '../src/prose.ts'
import { breakAt, firstHeading, scenes, splitScenes, startScene } from '../src/scenes.ts'
import type { Chapter, Project } from '../src/types.ts'

function setup(text = '') {
  const chapter: Chapter = {id:'opening', title:'', text}
  const project: Project = {id:'story', title:'The Sea', kind:'story', archived:false, chapters:[chapter], revision:1, updatedAt:0}
  const entry = blankEntry('2026-12-21')
  return {chapter, project, entry}
}

test('a story keeps the first ornament that divides it as its mark, and never changes a chosen one', () => {
  const text = 'One.\n\n***\n\nTwo.\n\n 🐑 \n\nThree.\n\n⁂\n\nFour.'
  const split = (text: string, more: Partial<Project> = {}) => {
    const {project, chapter, entry} = setup(text)
    Object.assign(project, more)
    splitScenes(project, chapter, entry)
    return {mark:project.sceneBreak, texts:project.chapters.map(c => c.text)}
  }
  assert.deepEqual(split(text), {mark:'🐑', texts:['One.', 'Two.', 'Three.', 'Four.']})
  assert.equal(split(text, {sceneBreak:'* * *'}).mark, '* * *')
  assert.equal(split(text, {kind:'book'}).mark, undefined)
  assert.equal(split('One.\n\n***\n\nTwo.\n\n---\n\nThree.').mark, undefined)
  // An ornament in the text of a scene, or too long to be a mark, isn't one.
  assert.equal(split('A • B\n\n# Two\n\nC ⁂').mark, undefined)
  assert.equal(split('One.\n\n' + '🐑'.repeat(41) + '\n\nTwo.').mark, undefined)
  for (const [line, sceneBreak, mark] of [['🐑🐑🐑', undefined, '🐑🐑🐑'], ['---', undefined, undefined], ['🐑', '❧', '❧'], ['---', '❧', '❧']] as const) {
    const {project, chapter, entry} = setup('One.\n' + line + '\nTwo.')
    if (sceneBreak) project.sceneBreak = sceneBreak
    const at = breakAt(chapter.text, chapter.text.indexOf('Two'))
    assert.ok(at)
    assert.ok(startScene(project, chapter, entry, at))
    assert.equal(project.sceneBreak, mark, line)
    assert.deepEqual(project.chapters.map(c => c.text), ['One.', 'Two.'])
  }
})

test('the outline follows every editor scene marker and uses UTF-16 caret offsets', () => {
  for (const line of ['***', ' * * * ', '---', '- - -', '___', '_ _ _', '#', '###', '# # #', '• • •', '✦ ✦ ✦', '~ ~ ~',
    '⁂', '❧', '•', '·', '🌙', '🐑', '☾', '✦', '*', '~']) {
    const text = 'A fox 🦊\n' + line + '\nThe **sea**.'
    assert.deepEqual(scenes(text), [
      {title:'A fox 🦊', words:2, start:0},
      {title:'The sea.', words:2, start:text.indexOf('The')},
    ], line)
    const {project, chapter, entry} = setup(text)
    assert.deepEqual(splitScenes(project, chapter, entry).map(c => c.text), ['A fox 🦊', 'The **sea**.'], line)
  }
})

test('Enter after a marker makes an empty destination, but splitting skips empty chapters', t => {
  const ed = createEditor()
  document.body.append(ed)
  t.after(() => {ed.dispose(); ed.remove()})
  ed.focus()
  for (const marker of ['***', '* * *', '---', '#', '⁂']) {
    ed.value = 'First\n' + marker
    ed.setSelectionRange(ed.value.length)
    assert.equal(scenes(ed.value).length, 1)
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertParagraph', bubbles:true, cancelable:true}))
    assert.equal(ed.value, 'First\n' + marker + '\n')
    const pending = {title:'Scene 2', start:ed.selectionStart, words:0}
    assert.deepEqual(scenes(ed.value).at(-1), pending)
    assert.deepEqual(scenes(ed.value + '\n  ').at(-1), pending)
    const {project, chapter, entry} = setup(ed.value)
    assert.deepEqual(splitScenes(project, chapter, entry), [])
    assert.equal(project.chapters[0], chapter)
    ed.insertText('A new scene')
    assert.deepEqual(scenes(ed.value).at(-1), {...pending, title:'A new scene', words:3})
  }
})

test('headings, prose labels and counts use visible Markdown, skipping definitions and code examples', () => {
  const text = 'The **red** [ship][port] sailed across the sea at night.\n\n' +
    '~~~\n## Example\n***\n~~~\n\n' +
    '## *Near* &amp; far[^map]\n<!-- Ordinary words -->\n\n⁂\n\n' +
    'End\n===\nHome.\n\n[^map]: A secret map.\n\n[port]: https://example.org/city'
  assert.equal(firstHeading(text), 'Near & far')
  assert.equal(firstHeading('No title\n---\nNext'), '')
  const outline = scenes(text)
  assert.deepEqual(outline, [
    {start:0, title:'The red ship sailed across the sea…', words:10},
    {start:text.indexOf('## *'), title:'Near & far', words:4},
    {start:text.indexOf('End'), title:'End', words:2},
  ])
  assert.equal(outline.reduce((n,s) => n + s.words, 0), countWords(text))
  assert.deepEqual(scenes(text.replaceAll('\n', '\r\n')), outline)
  assert.equal(scenes('- test\n  ```\n  ***\n  ```\n  End').length, 1)
  const defs = bookDefinitions(['[port]: https://example.org/river'])
  assert.deepEqual(scenes('## [North][port]\nTravel', defs), [{start:0, title:'North', words:2}])
})

test('a break inside inline formatting closes and reopens the span without counting the destination', () => {
  for (const [text, expected] of [
    ['**first\n⁂\n*second*\n❧\nthird**', ['**first**', '***second***', '**third**']],
    ['[one\n🌙\ntwo](https://example.org)', ['[one](https://example.org)', '[two](https://example.org)']],
  ] as const) {
    const {project, chapter, entry} = setup(text)
    const size = projectSize(project)
    assert.deepEqual(splitScenes(project, chapter, entry).map(c => c.text), expected)
    assert.equal(projectSize(project), size)
    assert.ok(scenes(text).every(s => s.words === 1 && /^[a-z]+$/.test(s.title)))
  }
})

test('a passage that resembles a link definition stays visible when split from its paragraph', () => {
  const text = 'Prologue\n⁂\n[Anne]: Goodbye.\n⁂\nEpilogue'
  const {project, chapter, entry} = setup(text)
  assert.equal(projectSize(project), 4)
  assert.deepEqual(scenes(text).map(s => [s.title, s.words]), [['Prologue', 1], ['[Anne]: Goodbye.', 2], ['Epilogue', 1]])
  const parts = splitScenes(project, chapter, entry)
  assert.deepEqual(parts.map(c => bodyText(c.text)), ['Prologue', '[Anne]: Goodbye.', 'Epilogue'])
  assert.equal(projectSize(project), 4)
  assert.equal(bookDefinitions(parts).size, 0)
})

test('joining a list to indented dialogue refuses to hide the dialogue or change either chapter', () => {
  const {project, chapter, entry} = setup('- Apple')
  const next = {id:'next', title:'', text:'    [Anne]: /goodbye'}
  project.chapters.push(next)
  const before = structuredClone(project)
  assert.equal(projectSize(project), 3)
  assert.throws(() => joinChapters(chapter, next, entry.date, project.chapters), /join/i)
  assert.deepEqual(project, before)
})

test('joining also protects visible punctuation when the word count would stay the same', () => {
  const {chapter, entry} = setup('- Apple')
  const next = {id:'next', title:'', text:'    [!]: /?'}
  assert.throws(() => joinChapters(chapter, next, entry.date), /join/i)
})

test('every piece of a split link keeps the original local destination over an earlier chapter’s definition', () => {
  const {project, chapter, entry} = setup('[one\n⁂\ntwo\n❧\nthree][city]\n\n[city]: https://example.org/boston')
  project.chapters.unshift({id:'previous', title:'', text:'[city]: https://example.org/london'})
  const parts = splitScenes(project, chapter, entry)
  const article = document.createElement('article')
  article.innerHTML = markdown(project.chapters.map(c => c.text))
  assert.deepEqual([...article.querySelectorAll('a')].map(a => [a.textContent, a.href]),
    ['one', 'two', 'three'].map(word => [word, 'https://example.org/boston']))
  assert.ok(parts.every(c => c.text.includes('[city]: https://example.org/boston')))
})

test('a copied link definition keeps priority over a later duplicate in a footnote’s new chapter', () => {
  const {project, chapter, entry} = setup('First.\n\n[city]: https://example.org/boston\n\n⁂\n\n' +
    'Last[^1].\n\n[^1]: [Map][city].\n[city]: https://example.org/london')
  const parts = splitScenes(project, chapter, entry)
  const article = document.createElement('article')
  article.innerHTML = markdown(parts.map(c => c.text))
  assert.equal(article.querySelector<HTMLAnchorElement>('.footnotes a')?.href, 'https://example.org/boston')
  assert.ok(parts[1]?.text.includes('[city]: https://example.org/london'))
})

test('a split stops before shorter shortcut labels can redirect links without changing the prose', () => {
  for (const [a, b] of [['one', 'two'], ['☾', '✦']]) {
    const {project, chapter, entry} = setup(`[${a}\n⁂\n${b}]\n\n[${a} ⁂ ${b}]: https://example.org/boston\n` +
      `[${a}]: https://example.org/london\n[${b}]: https://example.org/paris`)
    const before = structuredClone({project, entry})
    assert.throws(() => splitScenes(project, chapter, entry), /link/i)
    assert.deepEqual({project, entry}, before)
  }
})

test('a split that turns a visible number into a list marker stops before changing the book or day', () => {
  const {project, chapter, entry} = setup('First\n⁂\n2. Chapter starts at noon.\n⁂\nLast.')
  const before = structuredClone({project, entry})
  assert.throws(() => splitScenes(project, chapter, entry), /split/i)
  assert.deepEqual({project, entry}, before)
})

test('a footnote reference on its own survives consecutive scene breaks', () => {
  const {project, chapter, entry} = setup('A\n***\n[^note]\n***\n***\nB.\n\n[^note]: words')
  const parts = splitScenes(project, chapter, entry)
  assert.equal(parts.length, 2)
  assert.match(parts[1]?.text ?? '', /^\[\^note\]\n/)
})

test('multiple cuts carry shared footnotes, nested definitions and links while preserving neighbouring chapters', () => {
  const text = 'A[^map].\n***\nB[^map][^sun].\n\n# Home\nC.\n\n' +
    '[^map]: See [this][place] and [^date].\n[^date]: In May.\n[^sun]: Early.\n[^extra]: Unused.\n\n[place]: https://example.org'
  const {project, chapter, entry} = setup(text)
  chapter.title = 'Opening'
  const first = {id:'first', title:'', text:'First.'}, last = {id:'last', title:'', text:'Last.'}
  project.chapters = [first, chapter, last]
  const size = projectSize(project)
  const parts = splitScenes(project, chapter, entry)
  assert.equal(parts.length, 3)
  assert.equal(parts[0]?.id, chapter.id)
  assert.equal(parts[0]?.title, 'Opening')
  assert.equal(new Set(parts.map(c => c.id)).size, 3)
  assert.equal(project.chapters[0], first)
  assert.equal(project.chapters.at(-1), last)
  for (const part of parts.slice(0, 2)) {
    assert.ok(part.text.includes('[^map]: See [this][place] and [^date].'))
    assert.ok(part.text.includes('[^date]: In May.'))
    assert.ok(part.text.includes('[place]: https://example.org'))
    assert.ok(!part.text.includes('Unused'))
  }
  assert.ok(!parts[0]?.text.includes('Early'))
  assert.ok(parts[1]?.text.includes('[^sun]: Early.'))
  assert.ok(parts[2]?.text.includes('[^extra]: Unused.'))
  assert.ok(!parts[2]?.text.includes('https://'))
  assert.equal(projectSize(project), size)
})

test('split and join conserve origins, lifetime credit and milestones across days and history restores', () => {
  const {project, chapter, entry} = setup()
  const yesterday = blankEntry('2026-12-20')
  recordManuscriptEdit(yesterday, project, chapter, 'One two', 1, 'insertText')
  entry.goal = 4
  recordManuscriptEdit(entry, project, chapter, 'One two\n***\nThree\n⁂\nFour five six', 2, 'insertText')
  const before = structuredClone(project), day = structuredClone(entry)
  const parts = splitScenes(project, chapter, entry)
  assert.deepEqual(parts.map(c => c.written), [2, 1, 3])
  // The balance follows the scene. Salmon keeps all four words at the original ID.
  assert.deepEqual(parts.map(({credit:c}) => ({date:c?.date,words:c?.words,activity:c?.activity})), [0, 1, 3].map((n, i) => ({
    date:entry.date, words:n, activity:i ? 0 : 4,
  })))
  const split = structuredClone(project.chapters)
  const first = parts[0]
  assert.ok(first)
  for (const next of parts.slice(1)) {
    joinChapters(first, next, entry.date)
    project.chapters.splice(1, 1)
  }
  assert.deepEqual(first.credit, chapter.credit)
  assert.equal(first.written, chapter.written)
  assert.deepEqual(entry, day)
  assert.equal(dailyCount(entry), 4)
  assert.equal(project.written, before.written)
  assert.deepEqual(project.credit, before.credit)
  restoreChapters(entry, project, split)
  assert.deepEqual(project.chapters, split)
  restoreChapters(entry, project, before.chapters)
  // The mark the split kept isn't part of the text.
  assert.deepEqual(project, {...before, sceneBreak:'⁂'})
  assert.deepEqual(entry, day)
})

test('split preserves frozen credit from old formats with different balances', () => {
  for (const [entered, growth] of [
    [3,9], [9,4], [0,8], [1,-6],
  ] as const) {
    const {project, chapter, entry} = setup('One\n#\nTwo three\n***\nFour five six seven eight')
    chapter.credit = {date:entry.date, entered, growth, words:Math.max(0, Math.min(entered,growth))}
    chapter.written = 13 + chapter.credit.words
    const parts = splitScenes(project, chapter, entry)
    assert.equal(parts.reduce((n,c) => n + (c.written ?? 0), 0), chapter.written)
    assert.equal(parts.reduce((sum,c)=>sum+(c.credit?.words??0),0),chapter.credit.words)
    assert.equal(parts.reduce((n,c)=>n+(c.frozen??0),0),chapter.written)
    const first = parts[0]
    assert.ok(first)
    for (const next of parts.slice(1)) joinChapters(first, next, entry.date)
    assert.equal(first.credit?.words,chapter.credit.words)
    assert.equal(first.written, chapter.written)
  }
})

test('undoing a join restores distinct chapter balances, after an older word was cut', () => {
  const {project, chapter, entry} = setup()
  recordManuscriptEdit(blankEntry('2026-12-20'), project, chapter, 'First draft', 1)
  const next = {id:'b', title:'', text:''}
  project.chapters.push(next)
  recordManuscriptEdit(entry, project, chapter, 'First', 2, 'deleteContentBackward')
  recordManuscriptEdit(entry, project, next, 'Second chapter', 3)
  const before = structuredClone(project), day = structuredClone(entry)
  joinChapters(chapter, next, entry.date)
  project.chapters.pop()
  assert.equal(chapter.credit?.words, 2)
  assert.equal(chapter.written, 3)
  assert.deepEqual(project.credit, before.credit)
  assert.equal(project.written, before.written)
  assert.deepEqual(entry, day)
  restoreChapters(entry, project, before.chapters)
  assert.deepEqual(project, before)
  assert.deepEqual(entry, day)
})

test('notes between repeated breaks do not create or leak into scene labels, and orphan notes survive', () => {
  const source = 'First[^a].\n***\n\n[^a]: Here.\n\n⁂\n\nLast.\n***\n[^unused]: Saved.'
  const {project, chapter, entry} = setup(source)
  assert.deepEqual(scenes(source).map(s => s.title), ['First.', 'Last.'])
  assert.deepEqual(splitScenes(project, chapter, entry).map(c => c.text), [
    'First[^a].\n\n[^a]: Here.', 'Last.\n\n[^unused]: Saved.',
  ])
})

test('credited words follow their scene through a save, a split and a join in either order', () => {
  const text = 'rain '.repeat(200).trim()
  for (const prepend of [false, true]) {
    const {entry, project, chapter} = setup()
    recordManuscriptEdit(entry, project, chapter, text, 1)
    const start = prepend ? 0 : text.length
    recordManuscriptEdit(entry, project, chapter, text + '\n***\n' + text, 2, 'insertFromPaste', text, 1,
      {start, end:start})
    const reopened = structuredClone(project), original = reopened.chapters[0]
    assert.ok(original)
    const parts = splitScenes(reopened, original, entry)
    const expected = prepend ? [0, 200] : [200, 0]
    for (const rows of [parts.map(c => c.written), parts.map(c => c.credit?.words)])
      assert.deepEqual(rows, expected)
    assert.deepEqual(parts.map(c => countWords(c.text)), [200, 200])
    assert.deepEqual([dailyCount(entry), reopened.written], [200, 200])
    const [left, right] = parts
    assert.ok(left && right)
    joinChapters(left, right, entry.date)
    reopened.chapters.pop()
    recordManuscriptEdit(entry, reopened, left, text + '\n⁂\n' + text, 3)
    assert.deepEqual(splitScenes(reopened, left, entry).map(c => c.written), expected)
  }
})

test('splitting after midnight retains yesterday’s writing and leaves pasted prose uncredited', () => {
  const {entry, project, chapter} = setup()
  const yesterday = blankEntry('2026-12-20'), old = 'old '.repeat(200), pasted = 'paste '.repeat(200)
  recordManuscriptEdit(yesterday, project, chapter, old, 1)
  recordManuscriptEdit(yesterday, project, chapter, old + '\n***\n' + pasted, 2, 'insertFromPaste', pasted)
  recordManuscriptEdit(entry, project, chapter, 'today '.repeat(200) + '\n***\n' + chapter.text, 3)
  const saved = structuredClone(project), first = saved.chapters[0]
  assert.ok(first)
  const parts = splitScenes(saved, first, entry)
  assert.deepEqual(parts.map(c => c.written), [200, 200, 0])
  assert.deepEqual(parts.map(c => c.credit?.words), [200, 0, 0])
  assert.deepEqual(parts.map(c => c.frozen), [0, 0, 0])
  assert.deepEqual([dailyCount(yesterday), dailyCount(entry), saved.written], [200, 200, 400])
})

test('separate replacements around a typed scene leave its writing credit in place', () => {
  const {entry, project, chapter} = setup()
  const pasted = 'Mira ' + 'paste '.repeat(100)
  recordManuscriptEdit(entry, project, chapter, pasted, 1, 'insertFromPaste', pasted)
  recordManuscriptEdit(entry, project, chapter, chapter.text + '\n***\nfresh words', 2)
  recordManuscriptEdit(entry, project, chapter, chapter.text + '\n***\n' + pasted, 3, 'insertFromPaste', pasted)
  const matches=Array.from(chapter.text.matchAll(/Mira/g),m=>({start:m.index,end:m.index+4}))
  replaceChapters(entry, project, new Map([[chapter.id, chapter.text.replaceAll('Mira', 'Dr Mira')]]),3,
    new Map([[chapter.id,{matches,replacement:'Dr Mira'}]]))
  const parts = splitScenes(project, chapter, entry)
  assert.deepEqual(parts.map(c => c.written), [0, 2, 0])
  assert.deepEqual(parts.map(c => c.credit?.words), [0, 2, 0])
})

test('a cut in a joined chapter cannot produce negative lifetime writing after midnight', () => {
  const {entry, project, chapter} = setup('Old baseline\n***')
  const next = {id:'next', title:'', text:''}
  project.chapters.push(next)
  recordManuscriptEdit(entry, project, chapter, 'Old\n***', 1, 'deleteByCut')
  recordManuscriptEdit(entry, project, next, 'new words', 2)
  joinChapters(chapter, next, entry.date)
  project.chapters.pop()
  const parts = splitScenes(project, chapter, blankEntry('2026-12-22'))
  assert.deepEqual(parts.map(c => c.written), [0, 2])
})

test('restoring a removed chapter brings back the locations of past writing', () => {
  const {entry, project, chapter} = setup()
  const yesterday = blankEntry('2026-12-20')
  const other = {id:'b', title:'', text:''}
  project.chapters.push(other)
  recordManuscriptEdit(yesterday, project, chapter, 'copy '.repeat(200), 1, 'insertFromPaste')
  recordManuscriptEdit(yesterday, project, chapter, chapter.text + '\n***\nLater on', 2)
  const version = structuredClone(project.chapters)
  restoreChapters(entry, project, [other])
  restoreChapters(entry, project, version)
  const restored = project.chapters[0]
  assert.ok(restored)
  const parts = splitScenes(project, restored, entry)
  assert.deepEqual(parts.map(c => c.written), [0, 2])
  assert.equal(dailyCount(entry), 0)
})
