import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { createEditor } from '../src/editor.ts'
import { prepareScript } from '../src/docx.ts'
import { blankEntry, dailyCount, recordManuscriptEdit } from '../src/journal.ts'
import { breakAt, scenes, startScene } from '../src/scenes.ts'
import { readFountain, scriptHtml, scriptReturn, scriptRows } from '../src/script.ts'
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
  assert.deepEqual(readFountain(file), {title:'Low tide', text:source + '\n'})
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
