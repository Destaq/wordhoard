import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { createEditor } from '../src/editor.ts'
import { prepareScript } from '../src/docx.ts'
import { blankEntry, dailyCount, recordManuscriptEdit } from '../src/journal.ts'
import { breakAt, scenes, startScene } from '../src/scenes.ts'
import { fountainActs, inline, printedRows, readFountain, scriptHtml, scriptReturn, scriptRows, writeFountain } from '../src/script.ts'
import type { Chapter, Project } from '../src/types.ts'

const source = `INT. KITCHEN - NIGHT

Rain on the window.

MARA (V.O.)
(quietly)
There were six this morning.

CUT TO:

ext. harbour - dawn

GULLS.

@McAvoy
Morning.`

test('a script lays out scene headings, dialogue and transitions from plain text', () => {
  assert.deepEqual(scriptRows(source.split('\n')).filter(r => r.kind !== 'blank').map(r => r.kind),
    ['slug', 'action', 'cue', 'paren', 'speech', 'shift', 'slug', 'action', 'cue', 'speech'])
  const html = scriptHtml(source + '\n\n<b>Not markup</b>')
  assert.match(html, /<p class="cue" dir="auto">McAvoy<\/p>/)
  assert.ok(html.includes('&lt;b&gt;'))
  assert.equal(scenes(source, undefined, true).length, 2)
})

test('Return keeps a name beside its dialogue and leaves a blank line after everything else', () => {
  assert.equal(scriptReturn(['INT. KITCHEN - NIGHT'], 0, true), '\n\n')
  assert.equal(scriptReturn(['', 'MARA'], 1, true), '\n')
  assert.equal(scriptReturn(['', 'MARA', '(quietly)'], 2, true), '\n')
  assert.equal(scriptReturn(['', 'MARA', 'Six.'], 2, true), '\n\n')
})

test('a Fountain file keeps its title, acts and text through export and import', () => {
  const project = {kind:'script' as const, title:'Low tide', chapters:[{title:'', text:source}]}
  const {fountain, docx} = prepareScript(project)
  const file = fountain('Ada Reed')
  assert.match(file, /^Title: Low tide\nCredit: Written by\nAuthor: Ada Reed\n\nINT\. KITCHEN/)
  assert.deepEqual(readFountain(file), {title:'Low tide', front:'Credit: Written by\nAuthor: Ada Reed', text:source + '\n'})
  const bytes = docx({byline:'Ada Reed', legalName:'', address:'', email:'', phone:'', website:'', membership:'', paper:'A4', font:'Courier New'})
  assert.ok(bytes)
})

test('three hyphens and Return start a scene in a story without losing words or credit', t => {
  const chapter: Chapter = {id:crypto.randomUUID(), title:'', text:''}
  const project: Project = {id:crypto.randomUUID(), title:'', kind:'story', archived:false, revision:0, updatedAt:0, chapters:[chapter]}
  const entry = blankEntry('2026-12-21'), ed = createEditor()
  t.after(() => { ed.dispose(); ed.remove() })
  ed.addEventListener('input', ev => recordManuscriptEdit(entry, project, chapter, ed.value, 1, ev.inputType, ev.data, 0, ed.selectionBeforeInput))
  document.body.append(ed)
  ed.focus()
  // The break may sit right under the paragraph, without a blank line.
  ed.insertText('She shut the gate.\n---\n')
  const at = breakAt(ed.value, ed.selectionStart)
  assert.ok(at)
  const next = startScene(project, chapter, entry, at)
  assert.ok(next)
  assert.deepEqual(project.chapters.map(c => c.text), ['She shut the gate.', ''])
  assert.equal(dailyCount(entry), 4)
})

test('a break counts only right after Return on a line of its own in ordinary prose', () => {
  const caret = (text: string) => breakAt(text, text.length)
  assert.ok(caret('One.\n\n---\n'))
  assert.ok(caret('One.\n***\n'))
  for (const text of ['---\n', 'One.\n---', 'One.\n--\n', '~~~\n---\n', '> One.\n> ---\n', '| A | B |\n| --- | --- |\n'])
    assert.equal(caret(text), undefined, text)
})

test('other screenwriting apps can tell transitions and scene headings apart in a Fountain file', () => {
  const text = 'FADE IN:\n\nINT. PIER - DAY\nRain falls.\n\nCUT TO:\n\nEXT. SEA - NIGHT\n\n[[Ask Jo.]]\n\nFADE OUT.\n\nCUT TO BLACK'
  const file = writeFountain('Tides', [{title:'', text}])
  assert.equal(file, 'Title: Tides\n\nFADE IN:\n\nINT. PIER - DAY\n\nRain falls.\n\nCUT TO:\n\nEXT. SEA - NIGHT\n\n[[Ask Jo.]]\n\n> FADE OUT.\n\n> CUT TO BLACK\n')
  assert.equal(readFountain(file).text, text.replace('DAY\nRain', 'DAY\n\nRain') + '\n')
  assert.equal(readFountain('Title: Tides\n\n> Burn to white.').text, '> Burn to white.')
})

test('the acts of a script come back from its Fountain file', () => {
  const acts = [{title:'Act One', text:'INT. PIER - DAY\n\nRain.'}, {title:'Act Two', text:'#1 FAN waves.\n\n## The storm\n\nIt ends.'}]
  assert.deepEqual(fountainActs(readFountain(writeFountain('Tides', acts, 'Ada Reed')).text), acts)
  // A section from another app stays an outline line, which never prints.
  assert.deepEqual(fountainActs('Rain.\n\n# Later\n\nSun.\n'), [{title:'', text:'Rain.\n\n# Later\n\nSun.\n'}])
  assert.deepEqual(fountainActs('Rain.\n\nSun.'), [{title:'', text:'Rain.\n\nSun.'}])
  assert.deepEqual(fountainActs(''), [{title:'', text:''}])
})

test('a title page with no blank line under it does not swallow the script', () => {
  assert.deepEqual(readFountain('Title: Low tide\nAuthor: Ada Reed\nINT. PIER - DAY\nRain.\n\nMARA\nSix.\n'),
    {title:'Low tide', front:'Author: Ada Reed', text:'INT. PIER - DAY\nRain.\n\nMARA\nSix.\n'})
  assert.equal(readFountain('Title: Low tide\r\nAuthor: Ada Reed\r\nFADE OUT.\r\n\r\nRain.').text, 'FADE OUT.\r\n\r\nRain.')
  assert.equal(readFountain('Title: Low tide\nFADE IN:\n\nRain.').text, 'FADE IN:\n\nRain.')
  assert.equal(readFountain('Title: Low tide\nContact:\nAda Reed\n \nRain.').text, 'Rain.')
  assert.equal(readFountain('Title: Low tide\nRain falls.\n\nSun.').text, 'Rain falls.\n\nSun.')
  assert.equal(readFountain('Title: Low tide\nContact:\n\tAda Reed\nMARA\nSix.').text, 'MARA\nSix.')
  // Indented lines belong to the field above, even when they look like a transition.
  assert.deepEqual(readFountain('Title:\n\tTHE ROAD TO\n\tNOWHERE\nFormat: Play\n\nRain.'), {title:'THE ROAD TO NOWHERE', front:'Format: Play', text:'Rain.'})
  assert.equal(readFountain('Author: _Ada Reed_\r\nTitle: Tides\r\nContact:\r\n\t12 Pier Road\r\n\tHull\r\n\r\nRain.').front, 'Author: Ada Reed\nContact: 12 Pier Road Hull')
})

test('lines inside one paragraph of action print together', () => {
  const kinds = (text: string) => Array.from(scriptHtml(text).matchAll(/class="([^"]+)"/g), m => m[1])
  assert.deepEqual(kinds('Rain falls.\nA gull lands.\n\nIt leaves.'), ['action', 'action joined', 'action'])
  assert.deepEqual(kinds('MARA\nSix.\n\nShe goes.\nHe stays.'), ['cue', 'speech', 'action', 'action joined'])
})

const reopen = (acts: {title: string, text: string}[]) => fountainActs(readFountain(writeFountain('Tides', acts, 'Ada Reed')).text)
test('sections typed in a script never become acts when its Fountain file is imported', () => {
  const texts = ['Mum waits.\n\n/*\n# Old ending\n\nINT. ATTIC - NIGHT\nThe killer is Tom.\n*/\n\nMum leaves.',
    'HOST\nOur top three:\n# 3 is the kettle.\nWhat a shock.', '# Sequence two\n\nMum leaves.']
  for (const text of texts) assert.deepEqual(reopen([{title:'', text}]), [{title:'', text:text + '\n'}])
  const acts = texts.map((text, i) => ({title:'Act ' + (i + 1), text}))
  assert.deepEqual(reopen(acts), acts)
  assert.deepEqual(reopen(acts.slice(0, 1)), acts.slice(0, 1))
  // Once a section is added elsewhere, nobody can tell which ones are acts.
  const file = writeFountain('Tides', acts).replace('Mum leaves.', 'Mum leaves.\n\n# New')
  assert.equal(fountainActs(readFountain(file).text).length, 1)
  assert.doesNotMatch(fountainActs(readFountain(file).text)[0]?.text ?? '', /Wordhoard/)
})

test('every line of a script prints the same after Fountain export and import', () => {
  const printed = (text: string) => printedRows(text).filter(row => row.kind !== 'blank').map(({kind, text}) => kind + ' ' + text.replace(/^!|^> /, ''))
  for (const text of ['INT. HALL - DAY\nBOOM!\nThe door flies open.', 'FADE OUT.\nMARA\nSix.', 'INT. HALL\n@McAvoy\nEXT. SEA', 'EXT. SEA\n[[Ask Jo.]]\nBOOM!\nIt sinks.',
    'INT. BARN [[maybe\nat night?]]\nRain.', 'Tom runs.\n> CUT TO:\n\nEXT. ROAD\n\n> FADE IN:', 'Tom runs.\n> FADE OUT.', '> CUT TO:\n\nMARA\nGo.\n> FADE OUT.'])
    assert.deepEqual(printed(reopen([{title:'', text}])[0]?.text ?? ''), printed(text), text)
  assert.equal(writeFountain('Tides', [{title:'', text:'INT. HALL - DAY\nBOOM!\nThe door opens.'}]), 'Title: Tides\n\nINT. HALL - DAY\n\n!BOOM!\nThe door opens.\n')
  // An arrow the writer typed stays where it makes the transition.
  for (const text of ['Tom runs.\n> CUT TO:', 'Go.\n\n> CUT TO:', '> FADE IN:']) assert.equal(reopen([{title:'', text}])[0]?.text, text + '\n')
})

test('an angle bracket between backticks in a script gets no backslash', () => {
  assert.equal(inline('`a < b` <ok> ``c ` <``'), '`a < b` \\<ok> ``c ` <``')
  assert.equal(inline('one ` <two>'), 'one ` \\<two>')
  assert.match(scriptHtml('`a < b` *ok*'), /<code>a &lt; b<\/code> <em>ok<\/em>/)
})
