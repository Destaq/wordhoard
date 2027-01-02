import { countWords, number, plainWords } from './journal.ts'
import { bookDefinitions, chapterMarkdown } from './references.ts'
import { headingTitle, pastedBreak } from './markdown.ts'
import { chapterName, chapterTexts, manuscript, type Manuscript } from './manuscript.ts'
import { titleText, wordContent, type Paragraph, type Run, type Table } from './docx-content.ts'
import { exportPassage } from './scenes.ts'
import { bookLanguage, namesFor } from './language.ts'
import { bare, inline, printedRows, writeFountain } from './script.ts'
import { printedQuotes } from './own-quotes.ts'
import { zip } from './zip.ts'

export type { Manuscript }

export interface SubmissionDetails {
  legalName: string
  byline: string
  address: string
  phone: string
  email: string
  website: string
  membership: string
  paper: 'US Letter' | 'A4'
  font: 'Times New Roman' | 'Courier New'
}

export function roundedWords(count: number) {
  const step = count >= 10000 ? 1000 : count >= 1000 ? 100 : count >= 100 ? 10 : 1
  return Math.round(count / step) * step
}

// XML 1.0 also excludes lone surrogates and most control characters.
export function xml(text: string) {
  return text.replace(/[^\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '�')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;')
}

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkg = 'http://schemas.openxmlformats.org/package/2006'
const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
// Page measurements are in twips. Automatic line spacing uses 240 units per line.
const paperSizes = {'US Letter': {width: 12240, height: 15840}, A4: {width: 11906, height: 16838}}
const inch = 1440
const single = '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>'
const center = '<w:jc w:val="center"/>'
const keep = '<w:keepNext/>'
// Named heading styles fill the Navigation pane and let an editor build a contents list.
const heading = (level: 1 | 2) => `<w:pStyle w:val="Heading${level}"/>`

function run({text, bold, italic, strike, highlight, code, superscript, rtl}: Run & {rtl?: boolean}) {
  const style = (code ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>' : '') +
    (bold ? '<w:b/><w:bCs/>' : '') + (italic ? '<w:i/><w:iCs/>' : '') + (strike ? '<w:strike/>' : '') +
    (highlight ? '<w:highlight w:val="yellow"/>' : '') + (superscript ? '<w:vertAlign w:val="superscript"/>' : '') +
    (rtl ? '<w:rtl/>' : '')
  const content = xml(text.replace(pastedBreak, '\n')).replaceAll('\t', '</w:t><w:tab/><w:t xml:space="preserve">')
    .replace(/\r\n?|\n/g, '</w:t><w:br/><w:t xml:space="preserve">')
  return '<w:r>' + (style ? '<w:rPr>' + style + '</w:rPr>' : '') +
    '<w:t xml:space="preserve">' + content + '</w:t></w:r>'
}

function paragraph(runs: string, properties: string) {
  return '<w:p><w:pPr>' + properties + '</w:pPr>' + runs + '</w:p>'
}

// Word doesn't work out the direction of a paragraph or run by itself. Let the
// first letter decide, like dir="auto" in the reader. A phrase in the other
// direction runs from its first letter to its last letter or number.
const right = '[\\u0590-\\u08ff\\ufb1d-\\ufdff\\ufe70-\\ufefc\\u{10800}-\\u{10fff}\\u{1e800}-\\u{1efff}]'
const left = `(?!${right})\\p{L}`
const phrase = (letter: string, other: string) =>
  new RegExp(`(${letter}(?:(?:(?!${other})[^\\t\\n])*(?!${other})[\\p{L}\\p{M}\\p{N}])?)`, 'u')
const starts = `(?=[\\p{L}؟])${right}`, leftPhrase = phrase(left, right), rightPhrase = phrase(starts, left)
const opensRight = new RegExp(`^\\P{L}*${starts}`, 'u')
export const hasRight = new RegExp(right, 'u')
const plain = (runs: Run[]) => runs.map(r => r.text).join('')

function directed(runs: Run[], rtl = false) {
  const text = plain(runs)
  if (!hasRight.test(text)) return runs.map(run).join('')
  const parts = text.split(rtl ? leftPhrase : rightPhrase)
  let out = '', i = 0, room = parts[0]?.length ?? 0
  for (const r of runs) for (let text = r.text; text;) {
    while (!room && ++i < parts.length) room = parts[i]?.length ?? 0
    const piece = text.slice(0, room)
    out += run({...r, text:piece, rtl:i % 2 ? !rtl : rtl})
    room -= piece.length
    text = text.slice(piece.length)
  }
  return out
}

// Under bidi, Word mirrors the indents and swaps left and right alignment.
function prose(runs: Run[], properties: string) {
  const rtl = opensRight.test(plain(runs))
  return paragraph(directed(runs, rtl), rtl ? properties.replace(/<w:(?:spacing|ind|jc)|$/, '<w:bidi/>$&') : properties)
}

function centered(text: string, properties = '') {
  return prose([{text}], properties + center)
}

const paragraphStyles = {
  body: '<w:ind w:firstLine="720"/>',
  quote: '<w:ind w:left="720" w:right="720"/>',
  code: '<w:ind w:left="720"/>',
  heading: heading(2) + keep + center,
  break: center,
}

function bodyParagraph({runs, kind, depth}: Paragraph) {
  const extra = kind === 'list' ? ' w:hanging="360"' : kind === 'quote' ? ' w:right="720"' : ''
  const style = kind === 'list' || depth !== undefined
    ? `<w:ind w:left="${720 + (depth ?? 0) * 360}"${extra}/>` : paragraphStyles[kind]
  return prose(runs, style)
}

function table({rows}: Table, width: number) {
  const columns = rows[0]?.length ?? 0
  if (!columns) return ''
  const size = Math.floor(width / columns)
  const grid = `<w:gridCol w:w="${size}"/>`.repeat(columns)
  const content = rows.map(row => '<w:tr>' + row.map(({runs, align}) => {
    const side = align && align !== 'center' && opensRight.test(plain(runs)) ? (align === 'left' ? 'right' : 'left') : align
    const cell = prose(runs, side ? `<w:jc w:val="${side}"/>` : '')
    return `<w:tc><w:tcPr><w:tcW w:w="${size}" w:type="dxa"/></w:tcPr>${cell}</w:tc>`
  }).join('') + '</w:tr>').join('')
  return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${content}</w:tbl>`
}

function styles(font: string, line = 480) {
  return `<w:styles xmlns:w="${w}">
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
      <w:name w:val="Normal"/>
      <w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="auto"/><w:jc w:val="left"/></w:pPr>
      <w:rPr>
        <w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>
        <w:sz w:val="24"/><w:szCs w:val="24"/>
      </w:rPr>
    </w:style>${[1, 2].map(level => `
    <w:style w:type="paragraph" w:styleId="Heading${level}">
      <w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
      <w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr>
    </w:style>`).join('')}
  </w:styles>`
}

const pageNumber = (cached: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>${run({text: cached})}
    <w:r><w:fldChar w:fldCharType="end"/></w:r>`

function header(author: string, title: string) {
  const surname = author.trim().split(/\s+/).at(-1)
  const terms = plainWords(title)
  const keyword = terms.find(term => !/^(a|an|the)$/i.test(term)) || terms[0] || title
  // PAGE is recalculated by the reader. Its cached value is for the first visible header.
  const page = pageNumber('2')
  return `<w:hdr xmlns:w="${w}">${paragraph(directed([{text: surname + ' / ' + keyword + ' / '}]) + page,
    single + '<w:jc w:val="right"/>')}</w:hdr>`
}

interface Document extends ReturnType<typeof wordContent> {
  count: number
  title: string
  kind: Manuscript['kind']
}

function document(work: Document, details: SubmissionDetails, author: string) {
  const {width, height} = paperSizes[details.paper]
  const contact = [...details.address.split(/\r?\n/), details.phone, details.email, details.website, details.membership]
    .map(line => line.trim()).filter(Boolean)
  const book = work.kind === 'book'
  // Allow roughly 14 pt per contact line so the title stays near 40% of the page.
  const gap = Math.max(480, Math.round(height * .4) - inch - 280 * (contact.length + 1))
  const body = [
    ...contact.map(text => paragraph(directed([{text}]), single)),
    prose(work.cover.length ? work.cover : [{text:work.title}], keep + `<w:spacing w:before="${gap}"/>` + center),
    centered('by ' + author, (book ? '' : keep) + '<w:spacing w:after="240"/>')
  ]

  const {count, notes} = work
  let previous: Paragraph | Table | undefined
  for (const {title, blocks} of work.chapters) {
    if (book) {
      // Word can suppress space before the first line on a page. Reserve a fixed
      // height on the new page and keep that paragraph with the chapter heading.
      const drop = Math.round(height / 3) - inch
      body.push(paragraph('', keep + `<w:pageBreakBefore/><w:spacing w:line="${drop}" w:lineRule="exact"/>`),
        prose(title, (title.length ? heading(1) : '') + keep + '<w:spacing w:after="240"/>' + center))
    } else if (blocks.length && previous && previous.kind !== 'break' && blocks[0]?.kind !== 'break') {
      body.push(centered('#'))
    }
    for (const p of blocks) body.push(p.kind === 'table' ? table(p, width - 2 * inch) : bodyParagraph(p))
    if (blocks.length) previous = blocks.at(-1)
  }
  body.push(centered('END', '<w:spacing w:before="240"/>'))
  if (notes.length) {
    body.push(centered('Notes', heading(1) + keep + '<w:pageBreakBefore/>'))
    for (const note of notes) body.push(bodyParagraph(note))
  }

  const rounded = roundedWords(count)
  const label = (rounded === count ? '' : 'About ') + number(rounded) + (rounded === 1 ? ' word' : ' words')
  const tab = `<w:tabs><w:tab w:val="right" w:pos="${width - 2 * inch}"/></w:tabs>`
  body.unshift(paragraph(directed([{text: details.legalName + '\t' + label}]), tab + single))

  return `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body.join('')}
    <w:sectPr>
      <w:headerReference w:type="default" r:id="header"/>
      <w:pgSz w:w="${width}" w:h="${height}"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
      <w:titlePg/>
    </w:sectPr>
  </w:body></w:document>`
}

// Measured from a 1.5 inch left margin, the usual screenplay layout. Each
// part of a scene has a blank line above it except inside a speech.
const scriptStyles = {
  slug: keep + '<w:spacing w:before="240"/>',
  action: '<w:spacing w:before="240"/>',
  cue: keep + '<w:spacing w:before="240"/><w:ind w:left="3168"/>',
  paren: keep + '<w:ind w:left="2304" w:right="2880"/>',
  speech: '<w:ind w:left="1440" w:right="2160"/>',
  shift: '<w:spacing w:before="240"/><w:jc w:val="right"/>',
  center: '<w:spacing w:before="240"/>' + center,
}

function scriptDocument(title: string, acts: readonly {title: string, text: string}[], details: SubmissionDetails, author: string) {
  const {width, height} = paperSizes[details.paper]
  const contact = [details.legalName, ...details.address.split(/\r?\n/), details.phone, details.email, details.website]
    .map(line => line.trim()).filter(Boolean)
  const body = [centered(title.toUpperCase(), `<w:spacing w:before="${Math.round(height * .3)}"/>`),
    centered('Written by', '<w:spacing w:before="480"/>'), centered(author, '<w:spacing w:before="240"/>'),
    ...contact.map((text, i) => paragraph(directed([{text}]), i ? '' : `<w:spacing w:before="${Math.round(height * .22)}"/>`))]
  let fresh = true
  for (const act of acts) {
    if (act.title) {
      body.push(centered(act.title.toUpperCase(), heading(1) + keep + '<w:pageBreakBefore/>'))
      fresh = false
    }
    let previous = ''
    for (const row of printedRows(act.text)) {
      if (row.kind === 'page') fresh = true
      else if (row.kind !== 'blank') {
        const text = bare(row), parsed = /[*_~=[`\\&]/.test(text) ? wordContent(inline(text)).chapters[0]?.blocks : undefined
        const first = parsed?.length === 1 ? parsed[0] : undefined
        const runs = first && first.kind === 'body' ? first.runs : [{text}]
        // Lines inside one paragraph of action stay together.
        const joined = row.kind === 'action' && previous === 'action'
        const style = joined ? '' : scriptStyles[row.kind]
        const shown = row.kind === 'slug' || row.kind === 'cue' ? runs.map(r => ({...r, text:r.text.toUpperCase()})) : runs
        body.push(prose(shown, fresh ? '<w:pageBreakBefore/>' + style.replace(keep, '') : style))
        fresh = false
      }
      previous = row.kind
    }
  }
  return `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body.join('')}
    <w:sectPr>
      <w:headerReference w:type="default" r:id="header"/>
      <w:pgSz w:w="${width}" w:h="${height}"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="2160" w:header="720" w:footer="720" w:gutter="0"/>
      <w:pgNumType w:start="0"/>
      <w:titlePg/>
    </w:sectPr>
  </w:body></w:document>`
}

function scriptHeader() {
  return `<w:hdr xmlns:w="${w}">${paragraph(pageNumber('1') + run({text:'.'}), single + '<w:jc w:val="right"/>')}</w:hdr>`
}

// Scripts export as a formatted Word document or as Fountain text.
export function prepareScript(project: Manuscript, only?: number) {
  const chapters = project.chapters.map(c => ({title:project.chapters.length > 1 || c.title ? chapterName(project, c) : '', text:c.text.replaceAll('\0', '')}))
  const acts = only === undefined ? chapters : chapters.slice(only, only + 1)
  const cover = titleText(headingTitle(project.title)) || 'Untitled'
  const title = only === undefined || chapters.length < 2 ? cover : cover + ' - ' + (acts[0]?.title ?? '')
  return {
    title,
    fountain: (author?: string) => writeFountain(title, acts, author),
    docx(details: SubmissionDetails) {
      const author = details.byline.trim() || details.legalName.trim()
      // Only the document gets one kind of quotes. Fountain is the text as it is.
      const {title:name, chapters:printed} = printedQuotes({title:cover, kind:project.kind, chapters})
      return zipDocx(title, author, styles('Courier New', 240), scriptHeader(),
        scriptDocument(name, only === undefined ? printed : printed.slice(only, only + 1), details, author))
    },
  }
}

interface Submission {
  title: string
  markdownName: string
  readonly markdown: string
  docx(details: SubmissionDetails): Uint8Array<ArrayBuffer>
}
export function prepareSubmission(project: Manuscript, only?: number, printed = false): Submission {
  // Snapshot the writing when the menu opens. A novel only needs rendering
  // once the writer has chosen a format and completed the contact form.
  const source = {title:project.title, kind:project.kind, chapters:project.chapters.map(({title, text}) => ({title, text:text.replaceAll('\0', '')}))}
  const chapter = only === undefined ? undefined : source.chapters[only]
  if (only !== undefined && !chapter) throw new Error('This chapter is missing.')
  const bodies = source.chapters.map(c => c.text)
  const definitions = source.title.includes('[') || chapter?.title.includes('[') ? bookDefinitions(bodies) : undefined
  const coverTitle = headingTitle(source.title)
  const name = titleText(coverTitle, definitions) || 'Untitled'
  const subtitle = chapter ? titleText(headingTitle(chapterName(source, chapter)), definitions) : ''
  const markdownName = subtitle ? name + ' - ' + subtitle : name
  const excerpt = chapter && (source.kind === 'book' || bodies.length > 1)
  const title = excerpt ? markdownName : name
  const kind = chapter || source.kind === 'script' ? 'story' : source.kind
  return {
    title, markdownName,
    get markdown() {
      return only === undefined ? manuscript(source) : exportPassage(chapterMarkdown(bodies, only))
    },
    docx(details: SubmissionDetails) {
      // Only the document gets one kind of quotes. The Markdown is the text as it is.
      if (!printed) return prepareSubmission(printedQuotes(source), only, true).docx(details)
      // Re-parsing Word runs would count list labels and endnotes, and
      // interpret literal code twice. Count the original chapter bodies.
      const refs = definitions ?? bookDefinitions(bodies)
      const selected = chapter ? [chapter.text] : bodies
      const count = selected.reduce((sum, text) => sum + countWords(text, refs), 0)
      const layout = excerpt ? 'excerpt' : kind
      const chapters = layout === 'story' ? bodies : chapterTexts(source, true)
      const cover = '# ' + coverTitle
      const sections = only === undefined ? chapters : [chapterMarkdown(chapters, only, cover)]
      const content = wordContent([cover, ...sections], layout)
      return packageDocx({title, kind, count, ...content}, details)
    },
  }
}

export function manuscriptDocx(work: Manuscript, details: SubmissionDetails) {
  return prepareSubmission(work).docx(details)
}

/** The files of an article in one piece. */
export function prepareArticle(project: Manuscript) {
  const text = project.chapters[0]?.text ?? '', title = titleText(headingTitle(project.title), bookDefinitions([text])) || 'Untitled'
  return {title, markdown:() => manuscript(project), docx:(paper: SubmissionDetails['paper']) => entryDocx({title, date:'', text}, paper)}
}

// A journal entry or an article is an ordinary document. It has none of the
// contact details, headers and double spacing of a manuscript.
export function entryDocx({date, ...own}: {title: string, date: string, text: string}, paper: SubmissionDetails['paper']) {
  const printed = printedQuotes({title:own.title, kind:'story', chapters:[{title:'', text:own.text}]})
  const title = printed.title, text = printed.chapters[0]?.text ?? ''
  const {width, height} = paperSizes[paper], {chapters:[entry], notes} = wordContent(text.replaceAll('\0', ''))
  const after = '<w:spacing w:after="160"/>', heading = (runs: Run[], level: 1 | 2) =>
    prose(runs, `<w:pStyle w:val="Heading${level}"/>${keep}${after}`)
  const line = (p: Paragraph) => p.kind === 'body' ? prose(p.runs, after) : p.kind === 'heading' ? heading(p.runs, 2) :
    p.kind === 'break' ? centered('* * *', after) : bodyParagraph(p)
  const body = [...(title && date ? [prose([{text:date}], keep)] : []), heading([{text:title || date, bold:true}], 1),
    ...(entry?.blocks ?? []).map(p => p.kind === 'table' ? table(p, width - 2 * inch) + paragraph('', '') : line(p)),
    ...(notes.length ? [heading([{text:namesFor(bookLanguage([text])).notes, bold:true}], 2)] : []), ...notes.map(line)]
  return zipDocx(title || date, '', styles('Times New Roman', 276), '', `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body.join('')}
    <w:sectPr>
      <w:pgSz w:w="${width}" w:h="${height}"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body></w:document>`)
}

function packageDocx(work: Document, details: SubmissionDetails) {
  const author = details.byline.trim() || details.legalName.trim()
  return zipDocx(work.title, author, styles(xml(details.font)), header(author, work.title), document(work, details, author))
}

function zipDocx(title: string, author: string, styleSheet: string, head: string, body: string) {
  return zip({
    '[Content_Types].xml': `<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="${mime}.document.main+xml"/>
      <Override PartName="/word/styles.xml" ContentType="${mime}.styles+xml"/>
      <Override PartName="/word/settings.xml" ContentType="${mime}.settings+xml"/>
      ${head && `<Override PartName="/word/header1.xml" ContentType="${mime}.header+xml"/>`}
      <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${pkg}/relationships">
      <Relationship Id="document" Type="${r}/officeDocument" Target="word/document.xml"/>
      <Relationship Id="core" Type="${pkg}/relationships/metadata/core-properties" Target="docProps/core.xml"/>
    </Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${pkg}/relationships">
      <Relationship Id="styles" Type="${r}/styles" Target="styles.xml"/>
      <Relationship Id="settings" Type="${r}/settings" Target="settings.xml"/>
      ${head && `<Relationship Id="header" Type="${r}/header" Target="header1.xml"/>`}
    </Relationships>`,
    'word/styles.xml': styleSheet,
    'word/settings.xml': `<w:settings xmlns:w="${w}"><w:autoHyphenation w:val="false"/></w:settings>`,
    ...(head && {'word/header1.xml': head}),
    'word/document.xml': body,
    'docProps/core.xml': `<cp:coreProperties xmlns:cp="${pkg}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>${xml(title)}</dc:title><dc:creator>${xml(author)}</dc:creator>
    </cp:coreProperties>`,
  })
}
