import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { blankEntry, iso } from '../src/journal.ts'
import { manuscript } from '../src/manuscript.ts'
import { markdown } from '../src/markdown.ts'
import type { Entry, ProjectUpdate } from '../src/types.ts'
import { zip } from '../src/zip.ts'

// A few lines in the shape each app gives its Word files.
const main = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const relations = (type: string, target: string) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="a" Type="${office + type}" Target="${target}"/></Relationships>`
const style = (id: string, name: string, more = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${more}</w:style>`
const word = (body: string, styles = '') => zip({
  '[Content_Types].xml':'<Types/>', '_rels/.rels':relations('officeDocument', 'word/document.xml'), 'word/_rels/document.xml.rels':relations('styles', 'styles.xml'),
  'word/styles.xml':`<w:styles ${main}>${styles}</w:styles>`, 'word/document.xml':`<w:document ${main}><w:body>${body}<w:sectPr/></w:body></w:document>`,
})
const p = (runs = '', layout = '') => `<w:p>${layout && `<w:pPr>${layout}</w:pPr>`}${runs}</w:p>`
const styled = (id: string, more = '') => `<w:pStyle w:val="${id}"/>` + more
const r = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const page = '<w:r><w:br w:type="page"/></w:r>', section = '<w:sectPr><w:type w:val="nextPage"/></w:sectPr>', center = '<w:jc w:val="center"/>'

const wordStyles = style('Heading1', 'heading 1', '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>')
const pagesStyles = style('Heading', 'Heading', '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>') + style('Body', 'Body')
// Each chapter has an empty line of its own between two paragraphs.
const prose = (layout = '') => p(r('It rained.'), layout) + p(r('Nobody came.'), layout) + p('', layout) + p(r('By noon it stopped.'), layout)
const text = 'It rained.\n\nNobody came.\n\n\nBy noon it stopped.'
const books: Record<string, Uint8Array<ArrayBuffer> | string> = {
  'Word, page breaks.docx':word(['Crows', 'Kites'].map(name => p(r(name), styled('Heading1')) + prose() + p(page)).join(''), wordStyles),
  'Word, section breaks.docx':word(['Crows', 'Kites'].map(name => p(r(name), styled('Heading1')) + p() + prose() + p('', section)).join(''), wordStyles),
  'Word, break before the heading.docx':word(['Crows', 'Kites'].map(name => p(page, styled('Heading1')) + p('<w:r><w:lastRenderedPageBreak/></w:r>' + r(name), styled('Heading1')) + prose()).join(''), wordStyles),
  'Google Docs.docx':word(['Crows', 'Kites'].map(name => p('<w:bookmarkStart w:id="0" w:name="_x"/><w:bookmarkEnd w:id="0"/>' + r(name), styled('Heading1', '<w:pageBreakBefore w:val="0"/>')) +
    p('<w:r><w:rPr><w:rtl w:val="0"/></w:rPr></w:r>') + prose() + p(page + '<w:r><w:rPr><w:rtl w:val="0"/></w:rPr></w:r>')).join(''), wordStyles),
  'Pages.docx':word(['Crows', 'Kites'].map(name => p(r(name), styled('Heading')) + p('', styled('Body')) + prose(styled('Body')) + p(page, styled('Body'))).join(''), pagesStyles),
  'LibreOffice.docx':word(['Crows', 'Kites'].map(name => p(page + r(name), styled('Heading1')) + prose() + p()).join(''), wordStyles),
  'Scrivener.docx':word(['Chapter One', 'Chapter Two'].map(name => p(page, center) + p() + p() + p(r(name), center) + p() + p() + prose()).join('')),
  'Scrivener, break in the title.docx':word(['Chapter One', 'Chapter Two'].map(name => p(page + r(name), center) + p() + prose()).join('')),
  'markdown.md':['Crows', 'Kites'].map(name => `## ${name}\n\n${text}\n`).join('\n'),
  'windows.md':['Crows', 'Kites'].map(name => `## ${name}\n  \n\n${text}\n\n\n`).join('\n').replaceAll('\n', '\r\n'),
  'tight.md':['Crows', 'Kites'].map(name => `## ${name}\n${text}\n`).join(''),
}

test('an imported book has no empty lines at the edges of its chapters', async t => {
  const entry = {...blankEntry(iso()), revision:1}
  document.body.innerHTML = `<header id="mast"><button data-action="switch"></button></header><main id="main"></main><div id="toast"></div><dialog id="modal"></dialog>
    <div id="dock"><div class="dock-inner"><button data-action="new"></button><button id="save" data-action="save"></button><button id="wordcount"></button><div id="tools"></div></div></div>`
  function stub(obj: object, key: string, value: unknown) {
    const original = Object.getOwnPropertyDescriptor(obj, key)
    Object.defineProperty(obj, key, {value, configurable:true})
    t.after(() => { if (original) Object.defineProperty(obj, key, original); else Reflect.deleteProperty(obj, key) })
  }
  stub(document, 'fonts', {ready:Promise.resolve()})
  stub(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (options.method !== 'PUT') return Response.json({entries:[entry], projects:[]})
    const doc: Entry | ProjectUpdate = JSON.parse(String(options.body))
    Reflect.deleteProperty(doc, 'saveId')
    doc.revision++
    if ('chapters' in doc) {
      if (doc.activity) doc.activity.revision++
      delete doc.editedChapters
      delete doc.projectSize
    }
    return Response.json(doc)
  })
  stub(globalThis, 'setInterval', () => 0)
  stub(globalThis, 'requestAnimationFrame', () => 0)
  for (const name of ['Event','matchMedia','getComputedStyle','localStorage','location','scrollY','innerHeight','HTMLFormElement','FormData'] as const) stub(globalThis, name, window[name])
  await import('../src/app.ts')
  const { projects } = await import('../src/store.ts'), timeout = setTimeout
  async function until<T>(find: () => T | undefined) {
    for (let i = 0; i < 400; i++) {
      const found = find()
      if (found) return found
      await new Promise(resolve => timeout(resolve, 5))
    }
    assert.fail(document.querySelector('#modal')?.textContent ?? 'No answer')
  }
  await until(() => document.querySelector('#editor'))
  stub(globalThis, 'setTimeout', () => 0)

  async function bring(kind: 'book' | 'story' | 'script', file: string, data: Uint8Array<ArrayBuffer> | string) {
    const name = kind + ' ' + file
    document.querySelector<HTMLButtonElement>('[data-action="new"]')?.click()
    const form = await until(() => document.querySelector('#create')), title = document.querySelector<HTMLInputElement>('#title')
    const source = document.querySelector<HTMLInputElement>('#source'), choice = document.querySelector<HTMLInputElement>(`[value=${kind}]`)
    assert.ok(title && source && choice)
    title.value = name
    choice.checked = true
    stub(source, 'files', [new File([data], file)])
    form.dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}))
    const book = await until(() => [...projects.values()].find(project => project.title === name))
    await until(() => !document.querySelector<HTMLDialogElement>('#modal')?.open || undefined)
    return book.chapters.map(({title, text}) => ({title, text}))
  }
  for (const [file, data] of Object.entries(books)) {
    const names = file.startsWith('Scrivener') ? ['Chapter One', 'Chapter Two'] : ['Crows', 'Kites']
    assert.deepEqual(await bring('book', file, data), names.map(title => ({title, text})), file)
  }
  assert.deepEqual(await bring('book', 'numbered.docx', word(['1. Rain', '2. Q&amp;A'].map(name => p(r(name), styled('Heading1')) + prose()).join(''), wordStyles)),
    ['1. Rain', '2. Q&A'].map(title => ({title, text})))
  // Only headings of level one, as Google Docs writes them in Markdown.
  assert.deepEqual(await bring('book', 'google.md', `# **Chapter One**\n\n${text}\n\n# **Chapter Two**\n\n${text}\n`), ['Chapter One', 'Chapter Two'].map(title => ({title, text})))
  assert.deepEqual(await bring('book', 'top.md', 'For Emma.\n\n# *Crows*\n\nRain.\n\n~~~\n## Code\n~~~\n\n# Kites\nSun.\n'),
    [{title:'Opening', text:'For Emma.'}, {title:'*Crows*', text:'Rain.\n\n~~~\n## Code\n~~~'}, {title:'Kites', text:'Sun.'}])
  // One of them alone, or above chapters of level two, stays where it is.
  assert.deepEqual(await bring('book', 'one.md', '# Crows\n\nRain.\n'), [{title:'', text:'# Crows\n\nRain.'}])
  assert.deepEqual(await bring('book', 'both.md', '## Crows\n\n# Dawn\n\nRain.\n\n# Dusk\n\nSun.\n'), [{title:'Crows', text:'# Dawn\n\nRain.\n\n# Dusk\n\nSun.'}])
  // Scenes in a chapter from Wordhoard, whole or damaged.
  const scenes = '# Dawn\n\nRain.\n\n# Dusk\n\nSun.', own = manuscript({kind:'book', title:'Low Tide', chapters:[{title:'', text:scenes}]})
  assert.deepEqual(await bring('book', 'own.md', own), [{title:'', text:scenes}])
  assert.equal((await bring('book', 'damaged.md', own.replace(/#1/, '#7'))).length, 1)
  // Writing before the first heading, and a book without headings.
  assert.deepEqual(await bring('book', 'opening.md', '\n\nFor Emma.\n\n## Crows\n\nRain.\n\n'), [{title:'Opening', text:'For Emma.'}, {title:'Crows', text:'Rain.'}])
  assert.deepEqual(await bring('book', 'plain.txt', '\n \n' + text + '\n\n'), [{title:'', text}])
  assert.deepEqual(await bring('story', 'plain.docx', word(p(page) + prose() + p())), [{title:'', text}])
  assert.deepEqual(await bring('script', 'plain.fountain', '\nINT. BARN - DAY\n\nRain.\n\n'), [{title:'', text:'INT. BARN - DAY\n\nRain.'}])
  // The window names what stays behind from the title page of a script.
  document.querySelector<HTMLButtonElement>('[data-action="new"]')?.click()
  await until(() => document.querySelector('#create'))
  const source = document.querySelector<HTMLInputElement>('#source'), title = document.querySelector<HTMLInputElement>('#title'), status = () => document.querySelector('#draft-status')?.textContent ?? ''
  assert.ok(source && title)
  stub(source, 'files', [new File(['Title: Big Fish\nAuthor: Jo Reed\nNotes: Ask Emma about the ending.\n\nINT. BARN - DAY\n\nRain.\n'], 'draft7.fountain')])
  source.dispatchEvent(new window.Event('change'))
  await until(() => /word/.test(status()) || undefined)
  assert.equal(title.value, 'Big Fish')
  assert.equal(status(), '4 words. The title page (“Author: Jo Reed, Notes: Ask Emma about the ending.”) won’t be imported. Imported words don’t count toward your daily goal.')
  title.value = 'Small Fish'
  title.dispatchEvent(new window.Event('change'))
  assert.match(status(), /The title page \(“Big Fish, Author: Jo Reed, Notes/)
  const story = document.querySelector<HTMLInputElement>('[value=story]')
  assert.ok(story)
  story.checked = true
  story.dispatchEvent(new window.Event('change'))
  assert.doesNotMatch(status(), /title page/)
  document.querySelector<HTMLButtonElement>('[data-action="close"]')?.click()
  // Spaces at the start of the first line stay, and so does an empty chapter.
  assert.deepEqual(await bring('book', 'indent.md', '## Crows\n\n   Rain.\n\n## Kites\n\n## Gulls\n\n~~~\n## Code\n~~~\n'),
    [{title:'Crows', text:'   Rain.'}, {title:'Kites', text:''}, {title:'Gulls', text:'~~~\n## Code\n~~~'}])
  // A novel in which every paragraph starts with a tab, and some with formatted speech.
  const lines = ['*"Come here,"* she said.', 'Nobody came.', '**“Emma?”** The barn was dark.', '*...and then it rained.*', '*—No.*', '(She laughed.)', 'By noon it stopped.']
  const chapter = lines.map(line => '\t' + line).join('\n\n')
  const novel = await bring('book', 'tabs.md', ['Crows', 'Kites'].map(name => `## ${name}\n\n${chapter}\n\n***\n\n${chapter}\n`).join('\n'))
  // It gets one kind of quotes on the way in.
  const curled = chapter.replace('"Come here,"', '“Come here,”')
  assert.deepEqual(novel, ['Crows', 'Kites'].map(title => ({title, text:curled + '\n\n***\n\n' + curled})))
  const html = markdown(novel[0]?.text ?? '')
  assert.deepEqual([html.match(/<p /g)?.length, html.match(/<hr/g)?.length, html.includes('<pre')], [lines.length * 2, 1, false])
})
