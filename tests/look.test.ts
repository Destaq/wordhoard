import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import './dom.mjs'
import {load, readPdf, readZip} from './pdf-text.ts'
import {readBook, readJournal} from '../src/book-content.ts'
import {bookPdf} from '../src/book-pdf.ts'
import {bookEpub} from '../src/epub.ts'
import {manuscript} from '../src/manuscript.ts'
import {markdown, readingPage} from '../src/markdown.ts'
import {emoji, type Drawing} from '../src/pdf.ts'
import {laterDrawings, sharedDrawings} from '../src/icon-names.ts'
import {choices} from '../src/icon-search.ts'
import {exportBackup, exportRecovery, parseProjects} from '../src/transfer.ts'
import {projectLook, type Project} from '../src/types.ts'

document.body.innerHTML = '<dialog id="modal"></dialog>'
const {ownMark, projectIcon} = await import('../src/project-look.ts')
const {icon} = await import('../src/ui.ts')

const looks: Record<'sceneBreak' | 'icon', {good: string[], bad: unknown[]}> =
  JSON.parse(await readFile(new URL('looks.json', import.meta.url), 'utf8'))
const project: Project = {id:'00000000-0000-4000-8000-000000000001', title:'Low Tide', kind:'book', archived:false, revision:1, updatedAt:1,
  chapters:[{id:'00000000-0000-4000-8000-000000000002', title:'One', text:'One\n***\ntwo'}]}
const read = (look: object) => parseProjects('backup.json', JSON.stringify({entries:[], projects:[{...project, ...look}]}))[0]

test('the look of a manuscript follows the rules of the other stores', () => {
  for (const [key, {good, bad}] of Object.entries(looks)) {
    for (const value of good) assert.deepEqual(projectLook({[key]:value}), {[key]:value})
    for (const value of [...bad, undefined, ...(key === 'sceneBreak' ? ['\ud83d', 'a\udc11'] : [])]) {
      assert.deepEqual(projectLook({[key]:value}), {}, JSON.stringify(value))
      assert.deepEqual(read({[key]:value}), project, 'a bad value never stops an import')
    }
  }
})

test('backups and recovery files carry the scene break and the icon', () => {
  const look = {sceneBreak:'🐑', icon:'a-newer-icon'}
  assert.deepEqual(read(look), {...project, ...look})
  assert.deepEqual(parseProjects('backup.json', exportBackup([], [{...project, ...look}]))[0], {...project, ...look})
  assert.deepEqual(projectLook(JSON.parse(exportRecovery([{project:{...project, ...look}, date:'2026-01-01'}])).projects[0]), look)
})

const typed = ['***', '- - -', '___', '#', '~', '*', '🐑🐑🐑', ' 🌙 ', '☾', '✦', '⁂', '❧', '•']
const source = typed.map((line, i) => `Part ${i}.\n\n${line}`).join('\n\n') + '\n\nEnd.'
const story = (sceneBreak?: string) => ({kind:'story' as const, title:'Flock', sceneBreak, chapters:[{title:'', text:source}, {title:'', text:'Joined.'}]})
const drawing: Drawing = {width:240, left:0, bottom:0, columns:1, rows:1, ink:new Uint8Array([128])}
const pdfLines = async (mark?: string) => {
  const drawn: string[] = []
  const {file} = await bookPdf(readBook(story(mark), undefined, 'en-US'), {size:'paperback', load, draw:text => { drawn.push(text); return drawing }})
  const lines = readPdf(file).pages.flatMap(p => p.lines).filter(l => l.y > 60).map(l => l.text.replaceAll('\xa0', ' ').trim())
  return {drawn, marks:lines.filter(l => l && !/^(Part|End|Joined|Flock)/i.test(l))}
}
const epubMarks = async (mark?: string) => {
  const {files} = readZip(await bookEpub(readBook(story(mark), undefined, 'en-US')))
  return Array.from(files.get('OEBPS/text001.xhtml')!.matchAll(/<p class="scene" role="separator">(.*?)<\/p>/g), m => m[1])
}
const plain = typed.slice(0, 6)

test('breaks as typed keep an ornament and turn typing marks into asterisks', async () => {
  const kept = typed.slice(6).map(line => line.trim())
  assert.deepEqual((await pdfLines()).marks, [...plain.map(() => '*   *   *'), ...kept, '*   *   *'])
  assert.deepEqual(await epubMarks(), [...plain.map(() => '*\u2003*\u2003*'), ...kept, '*\u2003*\u2003*'])
  const journal = readJournal('2026', [{month:'May', heading:'1 May', text:source}], 'en-US')
  assert.deepEqual(journal.chapters[0]!.blocks.flatMap(b => b.kind === 'break' ? [b.mark] : []), [...plain.map(() => undefined), ...kept])
})

test('one choice draws every break in the PDF, the e-book and Reading view', async () => {
  for (const mark of ['🐑', '👨‍👩‍👧‍👦', '1️⃣', '🇨🇿', '❧', '~*~', '<b>', '"\\', '-->', '</p', '* * *']) {
    const all = Array(typed.length + 1), {marks, drawn} = await pdfLines(mark)
    assert.deepEqual(marks, all.fill(mark === '* * *' ? '*   *   *' : mark))
    // The system draws an emoji whole, once.
    if (emoji.test(mark)) assert.deepEqual(drawn, [mark])
    const escaped = mark.replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
    assert.deepEqual(await epubMarks(mark), all.fill(mark === '* * *' ? '*\u2003*\u2003*' : escaped))
    const page = document.createElement('div')
    page.innerHTML = readingPage('Flock', source, undefined, undefined, {sceneBreak:mark}).body
    assert.deepEqual([...page.querySelectorAll('hr')].map(hr => hr.getAttribute('data-mark')), typed.map(() => mark))
    assert.equal(page.querySelector('b'), null)
  }
  assert.deepEqual((await pdfLines('blank')).marks, [])
  assert.deepEqual(await epubMarks('blank'), Array(typed.length + 1).fill('\u00a0'))
  assert.match(markdown('a\n\n***\n\nb', {sceneBreak:'blank'}), /<hr data-mark="">/)
})

test('the text, its Markdown and the clipboard never change with the look', () => {
  assert.equal(manuscript(story('🐑')), manuscript(story()))
  assert.match(markdown(source), /^(?:(?!data-mark)[^])*$/)
  // Only the app sets a mark. Raw HTML in a draft can't.
  assert.doesNotMatch(markdown('<hr data-mark="x">\n\n<p title="<hr data-mark=&quot;%3Cb%3E&quot;>">a</p>', {}), /data-mark/)
  assert.doesNotMatch(markdown('***', {sceneBreak:'a\nb'}), /data-mark/)
})

test('emoji stay whole in titles, running heads and lines that wrap', async () => {
  const family = '👨‍👩‍👧‍👦', drawn = new Set<string>()
  const {file, missing} = await bookPdf(readBook({kind:'book', title:`The ${family} of 🇨🇿 Hill`, chapters:[
    {title:'🐑 Gate 1️⃣', text:family.repeat(80) + '\n\n👋🏽 ❤️ **🇪🇸🇨🇿** *1️⃣2️⃣*\n\n' + 'Many words. '.repeat(700)}, {title:'Two', text:'x'}]}, undefined, 'en-US'),
  {size:'paperback', load, draw:text => { drawn.add(text); return drawing }})
  assert.equal(missing, 0)
  assert.deepEqual([...drawn].sort(), [family, '🇨🇿', '🐑', '1️⃣', '2️⃣', '👋🏽', '❤️', '🇪🇸'].sort())
  const {pages} = readPdf(file)
  assert.ok(pages.some(p => p.lines.some(l => l.y > 540 && l.text.includes(family) && l.text.includes('🇨🇿'))), 'the running head')
  assert.equal(pages.flatMap(p => p.lines).filter(l => l.text.startsWith(family + family)).map(l => l.text).join(''), family.repeat(80))
})

test('your own mark is counted as people see it', () => {
  for (const [text, mark] of [[' 🐑 ', '🐑'], ['👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦', '👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦'], ['~*~', '~*~'], ['e\u0301', 'é'], ['abcd'], [''], ['  '], ['\u200d'], ['\u202e*'], ['\u2028']] as const)
    assert.equal(ownMark(text), mark, JSON.stringify(text))
})

test('a manuscript shows the icon of its format until the writer picks another', () => {
  assert.equal(projectIcon({kind:'book'}), 'book')
  assert.equal(projectIcon({kind:'story', icon:'sheep'}), 'sheep')
  for (const icon of ['a-newer-icon', 'constructor', 'toString']) assert.equal(projectIcon({kind:'script', icon}), 'clapperboard')
})

test('every icon has a name and one drawing in the same line weight', async () => {
  const sprites = new Map<string, string>()
  for (const file of ['icons', 'manuscript-icons']) sprites.set(file, await readFile(new URL(`../public/${file}.svg`, import.meta.url), 'utf8'))
  assert.ok(choices.length > 300)
  for (const key of ['name', 'label'] as const) assert.equal(new Set(choices.map(c => c[key])).size, choices.length, key)
  assert.equal(laterDrawings.size + sharedDrawings.size, choices.length)
  for (const {name} of choices) {
    assert.deepEqual(projectLook({icon:name}), {icon:name})
    assert.equal(projectIcon({kind:'book', icon:name}), name)
    const [, file = '', id] = /href="\/([\w-]+)\.svg#([\w-]+)"/.exec(icon(name)) ?? [], drawings = sprites.get(file)?.split(`<symbol id="${name}" viewBox="0 0 24 24">`)
    assert.equal(id, name)
    assert.equal(drawings?.length, 2, name)
    const drawing = drawings![1]!.split('</symbol>')[0]!
    assert.doesNotMatch(drawing, /stroke|style|class|<(?!(path|circle|rect|line|polyline|polygon|ellipse) )/, name)
    // Lucide fills a few dots, such as a head or the colors of a palette.
    assert.doesNotMatch(drawing.replaceAll(/<circle [^>]*r="(1|\.5)" fill="currentColor"\/>/g, ''), /fill/, name)
  }
  assert.equal(sprites.get('manuscript-icons')?.match(/<symbol /g)?.length, laterDrawings.size)
})

test('icons from earlier versions are still offered', () => {
  const first = ['feather', 'mail-open', 'heart', 'key', 'skull', 'ghost', 'sword', 'crown', 'castle', 'house', 'map', 'compass', 'ship', 'rocket',
    'mountain', 'tree-pine', 'sheep', 'bird', 'cat', 'moon', 'flame', 'music', 'hourglass']
  assert.deepEqual(choices.slice(0, first.length).map(c => c.name), first)
})
