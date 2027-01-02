import { hasRight, xml } from './docx.ts'
import { plain, type Block, type Book, type Span } from './book-content.ts'
import { asterisks } from './markdown.ts'
import { namesFor, rightToLeft } from './language.ts'
import type { Script } from './script-pdf.ts'
import { zip } from './zip.ts'

// An article has no title page and no contents.
export interface EpubOptions { author?: string, id?: string, modified?: Date, article?: boolean }

// The reader chooses the typeface, size, colors and margins. This only says
// how paragraphs, breaks and titles relate to one another.
const sheet = `body { margin: 0; padding: 0; }
h1, h2, h3, h4, h5, h6 { font-weight: normal; text-align: center; line-height: 1.25; margin: 1.5em 0 .75em; text-indent: 0; hyphens: none; -webkit-hyphens: none; break-after: avoid; page-break-after: avoid; }
h1 { font-size: 1.6em; margin: 3em 0 1.5em; }
h2 { font-size: 1.3em; }
h3 { font-size: 1.15em; }
h4, h5, h6 { font-size: 1em; font-style: italic; }
h3.day { font-size: 1em; font-style: italic; }
p { margin: 0; text-indent: 1.5em; orphans: 2; widows: 2; }
p.first { text-indent: 0; }
a { color: inherit; }
blockquote p, li p { text-indent: 0; }
p.scene { text-indent: 0; text-align: center; margin: 1.2em 0; }
blockquote { margin: 1em 1.5em; }
ul, ol { margin: 1em 0; padding: 0 0 0 1.75em; }
li > ul, li > ol { margin: 0; }
li.task { list-style: none; }
li.marked { list-style: none; }
pre { margin: 1em 0; white-space: pre-wrap; font-size: .85em; }
code { font-size: .9em; }
pre code { font-size: 1em; }
mark { background-color: rgba(255, 214, 64, .4); color: inherit; }
a.note { font-size: .75em; line-height: 0; vertical-align: super; text-decoration: none; }
table { margin: 1em auto; border-collapse: collapse; }
th, td { padding: .25em .6em; text-align: start; vertical-align: top; border-bottom: 1px solid; }
.right { text-align: right; }
.center { text-align: center; }
.title-page { text-align: center; margin-top: 25%; }
.title-page h1 { font-size: 2em; margin: 0 0 1em; }
.title-page p { text-indent: 0; }
.author { font-size: 1.1em; }
.story-title { margin-bottom: .5em; }
.byline { text-align: center; text-indent: 0; margin-bottom: 2.5em; }
nav ol { list-style: none; padding: 0; }
nav li { margin: .4em 0; }
.script p { text-indent: 0; margin: 1em 0 0; }
.script .slug { font-weight: bold; }
.script .slug, .script .cue { text-transform: uppercase; break-after: avoid; page-break-after: avoid; }
.script .cue { margin-left: 36%; }
.script .paren { margin: 0 22% 0 26%; }
.script .speech { margin: 0 15%; }
.script .shift { text-align: right; }
.script .center { text-align: center; }
.script .page { border: 0; margin: 0; break-after: page; page-break-after: always; }
.script .joined { margin-top: 0; }
[dir=rtl] ul, [dir=rtl] ol, ul[dir=rtl], ol[dir=rtl] { padding: 0 1.75em 0 0; }
ul[dir=ltr], ol[dir=ltr] { padding: 0 0 0 1.75em; }
[dir=rtl] .script .cue, .script .cue[dir=rtl] { margin-left: 0; margin-right: 36%; }
[dir=rtl] .script .paren, .script .paren[dir=rtl] { margin: 0 26% 0 22%; }
.script .cue[dir=ltr] { margin-left: 36%; margin-right: 0; }
.script .paren[dir=ltr] { margin: 0 22% 0 26%; }
`

// Some e-readers drop a rule or a mark added by the style sheet, so print it.
// A blank space needs a character, or the paragraph closes up.
const sceneBreak = (mark = asterisks) =>
  `<p class="scene" role="separator">${mark === asterisks ? '*\u2003*\u2003*' : xml(mark) || '\u00a0'}</p>`
const notesFile = 'notes.xhtml'

// EPUB readers treat each file as XML, so every tag has to close.
function spans(list: readonly Span[], seen?: Set<number>) {
  let out = ''
  for (const s of list) {
    if (s.note !== undefined) {
      const n = xml(s.text)
      if (!s.note) { out += `<sup>${n}</sup>`; continue }
      // The first mark for a note is where its return link leads.
      const id = seen && !seen.has(s.note) ? ` id="ref${s.note}"` : ''
      seen?.add(s.note)
      out += `<a class="note" epub:type="noteref" role="doc-noteref" href="${notesFile}#note${s.note}"${id}>${n}</a>`
      continue
    }
    let text = xml(s.text).replaceAll('\n', '<br/>')
    if (s.code) text = `<code>${text}</code>`
    if (s.mark) text = `<mark>${text}</mark>`
    if (s.strike) text = `<del>${text}</del>`
    if (s.italic) text = `<em>${text}</em>`
    if (s.bold) text = `<strong>${text}</strong>`
    if (s.href) text = `<a href="${xml(new URL(s.href).href)}">${text}</a>`
    out += text
  }
  return out
}

function blocks(list: readonly Block[], seen: Set<number>, inner = false): string {
  const out: string[] = []
  let first = true
  for (const block of list) {
    switch (block.kind) {
      case 'text': out.push(`<p${first && !inner ? ' class="first"' : ''}>${spans(block.spans, seen)}</p>`); break
      case 'heading': {
        const level = block.level ? Math.min(6, Math.max(2, block.level)) : 3
        out.push(`<h${level}${block.level ? '' : ' class="day"'}>${spans(block.spans.map(s => ({...s, bold:undefined})), seen)}</h${level}>`)
        break
      }
      case 'break': out.push(sceneBreak(block.mark)); break
      case 'quote': out.push(`<blockquote>${blocks(block.blocks, seen, true) || '<p></p>'}</blockquote>`); break
      case 'code': out.push(`<pre><code>${xml(block.text)}</code></pre>`); break
      case 'list': {
        const tag = block.ordered ? 'ol' : 'ul'
        let next = 1
        const items = block.items.map(item => {
          const only = item.blocks.length && item.blocks[0]?.kind === 'text' && item.blocks.slice(1).every(b => b.kind === 'list')
          const task = item.blocks[0]?.kind === 'text' && /^[☐☑]/.test(item.blocks[0].spans[0]?.text ?? '')
          // A list can number an item 3) as well as 3.
          const marked = item.value !== undefined && item.marker !== item.value + '.'
          const value = item.value !== undefined && item.value !== next ? ` value="${item.value}"` : ''
          next = (item.value ?? 0) + 1
          const lead = marked ? xml(item.marker) + ' ' : ''
          const [head] = item.blocks
          const body = only && head?.kind === 'text' ? spans(head.spans, seen) + blocks(item.blocks.slice(1), seen, true) : blocks(item.blocks, seen, true)
          return `<li${task ? ' class="task"' : marked ? ' class="marked"' : ''}${value}>${lead}${body}</li>`
        })
        out.push(`<${tag}>${items.join('\n')}</${tag}>`)
        break
      }
      case 'table': {
        const rows = block.rows.map(row => '<tr>' + row.cells.map(cell => {
          const tag = row.header ? 'th' : 'td', side = cell.align === 'right' || cell.align === 'center' ? ` class="${cell.align}"` : ''
          return `<${tag}${side}>${spans(cell.spans.map(s => row.header ? {...s, bold:undefined} : s), seen)}</${tag}>`
        }).join('') + '</tr>')
        const head = block.rows.findIndex(row => !row.header), split = head < 0 ? rows.length : head
        out.push('<table>' + (split ? `<thead>${rows.slice(0, split).join('')}</thead>` : '') +
          (split < rows.length ? `<tbody>${rows.slice(split).join('')}</tbody>` : '') + '</table>')
      }
    }
    first = block.kind !== 'text'
  }
  return out.join('\n')
}

// Not every e-reader finds the direction of a paragraph by itself. Mark the
// ones whose first letter runs against the direction of the book.
function directed(body: string, rtl: boolean) {
  if (!rtl && !hasRight.test(body)) return body
  return body.replace(/<(?:p|h[1-6]|li|ul|ol|blockquote|td|th)(?=[ >])/g, (tag, at: number) => {
    const letter = /\p{L}/u.exec(body.slice(at, at + 400).replace(/<[^>]*>|&\w+;|<[^>]*$/g, ''))?.[0]
    return letter && hasRight.test(letter) !== rtl ? `${tag} dir="${rtl ? 'ltr' : 'rtl'}"` : tag
  })
}

function page(title: string, language: string, body: string, attributes = '') {
  body = directed(body, rightToLeft(language))
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}"${rightToLeft(language) ? ' dir="rtl"' : ''}>
<head><meta charset="utf-8"/><title>${xml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body${attributes}>
${body}
</body>
</html>
`
}

interface Part { file: string, title: string, body: string, attributes?: string, type?: string, listed: boolean }

export async function bookEpub(book: Book, options: EpubOptions = {}) {
  const seen = new Set<number>(), parts: Part[] = [], author = options.author?.trim() ?? ''
  const cover = book.cover.filter(s => s.note === undefined)
  const name = (i: number) => 'text' + String(i + 1).padStart(3, '0') + '.xhtml'
  if (book.kind === 'story' || book.kind === 'excerpt') {
    const title = book.kind === 'excerpt' ? book.chapters[0]?.title ?? cover : cover
    const scenes = book.kind === 'excerpt' ? book.chapters.slice(0, 1) : book.chapters.filter(c => c.blocks.length)
    let body = ''
    for (const [i, scene] of scenes.entries()) {
      if (i && scene.blocks[0]?.kind !== 'break' && scenes[i - 1]!.blocks.at(-1)?.kind !== 'break') body += '\n' + sceneBreak(book.mark) + '\n'
      body += blocks(scene.blocks, seen)
    }
    parts.push({file:name(0), title:plain(title) || book.title, listed:true, type:'bodymatter',
      body:`<h1 class="story-title">${spans(title, seen)}</h1>\n${author ? `<p class="byline">${xml(author)}</p>\n` : ''}${body}`})
  } else for (const [i, chapter] of book.chapters.entries()) {
    parts.push({file:name(i), title:plain(chapter.title) || book.title, listed:true, type:i ? undefined : 'bodymatter',
      body:`<section epub:type="chapter" role="doc-chapter">\n<h1>${spans(chapter.title, seen)}</h1>\n${blocks(chapter.blocks, seen)}\n</section>`})
  }
  if (book.notes.length) {
    const items = book.notes.map((note, i) => `<li id="note${i + 1}"><p>${spans(note)}${seen.has(i + 1) ?
      ` <a href="${parts.find(p => p.body.includes(`id="ref${i + 1}"`))?.file}#ref${i + 1}" role="doc-backlink">↩\ufe0e</a>` : ''}</p></li>`)
    parts.push({file:notesFile, title:namesFor(book.language).notes, listed:true, body:`<section class="notes" epub:type="endnotes" role="doc-endnotes">\n<h1>${namesFor(book.language).notes}</h1>\n<ol>\n${items.join('\n')}\n</ol>\n</section>`})
  }
  return pack(book.title, spans(cover), author, book.language, parts, options)
}

export async function scriptEpub(script: Script, options: EpubOptions = {}) {
  const parts = script.acts.map((act, i): Part => ({
    file:'text' + String(i + 1).padStart(3, '0') + '.xhtml', title:act.title || script.cover, listed:true, type:i ? undefined : 'bodymatter', attributes:' class="script"',
    body:act.parts.map(p => p.kind === 'act' ? `<h1>${spans(p.spans)}</h1>` : p.kind === 'page' ? '<hr class="page"/>' : `<p class="${p.kind}${p.joined ? ' joined' : ''}">${spans(p.spans)}</p>`).join('\n') || `<h1>${xml(script.cover)}</h1>`,
  }))
  return pack(script.title, xml(script.cover), options.author?.trim() ?? '', script.language, parts, options)
}

// The same manuscript keeps the same ID, so an e-reader can replace an
// older copy instead of adding another.
async function identifier(source: string) {
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(source)) return source.toLowerCase()
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))).slice(0, 16)
  bytes[6] = bytes[6]! & 15 | 0x80
  bytes[8] = bytes[8]! & 63 | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

async function pack(title: string, heading: string, author: string, language: string, parts: Part[], options: EpubOptions) {
  if (!parts.length) parts = [{file:'text001.xhtml', title, body:`<h1>${heading}</h1>`, listed:true, type:'bodymatter'}]
  const id = 'urn:uuid:' + await identifier(options.id ?? title + '\0' + author)
  const modified = (options.modified ?? new Date()).toISOString().replace(/\.\d+Z$/, 'Z')
  const front = page(title, language, `<section class="title-page" epub:type="titlepage">\n<h1>${heading || xml(title)}</h1>\n${author ? `<p class="author">${xml(author)}</p>\n` : ''}</section>`)
  const listed = parts.filter(p => p.listed), start = parts[0]!, {contents} = namesFor(language), {article} = options, toc = listed.length > 1 && !article
  const nav = page(title, language, `<nav epub:type="toc" role="doc-toc" id="toc">
<h1>${contents}</h1>
<ol>
${listed.map(p => `<li><a href="${p.file}">${xml(p.title)}</a></li>`).join('\n')}
</ol>
</nav>
<nav epub:type="landmarks" hidden="hidden">
<ol>
${article ? '' : '<li><a epub:type="titlepage" href="title.xhtml">Title page</a></li>\n'}${toc ? `<li><a epub:type="toc" href="nav.xhtml">${contents}</a></li>\n` : ''}<li><a epub:type="bodymatter" href="${start.file}">Start</a></li>
</ol>
</nav>`)
  const item = (id: string, file: string, type = 'application/xhtml+xml', more = '') => `<item id="${id}" href="${file}" media-type="${type}"${more}/>`
  const key = (file: string) => file.replace('.xhtml', '')
  return zip({
    mimetype:'application/epub+zip',
    'META-INF/container.xml':`<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>
`,
    'OEBPS/package.opf':`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" xml:lang="${language}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">${id}</dc:identifier>
<dc:title>${xml(title)}</dc:title>
<dc:language>${language}</dc:language>
${author ? `<dc:creator id="author">${xml(author)}</dc:creator>\n<meta refines="#author" property="role" scheme="marc:relators">aut</meta>\n` : ''}<meta property="dcterms:modified">${modified}</meta>
<meta property="schema:accessMode">textual</meta>
<meta property="schema:accessModeSufficient">textual</meta>
<meta property="schema:accessibilityFeature">structuralNavigation</meta>
<meta property="schema:accessibilityFeature">tableOfContents</meta>
<meta property="schema:accessibilityFeature">displayTransformability</meta>
<meta property="schema:accessibilityHazard">none</meta>
</metadata>
<manifest>
${[item('nav', 'nav.xhtml', undefined, ' properties="nav"'), item('ncx', 'toc.ncx', 'application/x-dtbncx+xml'), item('style', 'style.css', 'text/css'), ...(article ? [] : [item('title', 'title.xhtml')]),
    ...parts.map(p => item(key(p.file), p.file))].join('\n')}
</manifest>
<spine toc="ncx"${rightToLeft(language) ? ' page-progression-direction="rtl"' : ''}>
${article ? '' : '<itemref idref="title"/>\n'}${toc ? '<itemref idref="nav"/>\n' : ''}${parts.map(p => `<itemref idref="${key(p.file)}"/>`).join('\n')}
</spine>
</package>
`,
    'OEBPS/nav.xhtml':nav,
    'OEBPS/toc.ncx':`<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${language}">
<head><meta name="dtb:uid" content="${id}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${xml(title)}</text></docTitle>
<navMap>
${listed.map((p, i) => `<navPoint id="nav${i + 1}" playOrder="${i + 1}"><navLabel><text>${xml(p.title)}</text></navLabel><content src="${p.file}"/></navPoint>`).join('\n')}
</navMap>
</ncx>
`,
    'OEBPS/style.css':sheet,
    ...(!article && {'OEBPS/title.xhtml':front}),
    ...Object.fromEntries(parts.map(p => ['OEBPS/' + p.file, page(p.title, language, p.body, p.attributes)])),
  })
}
