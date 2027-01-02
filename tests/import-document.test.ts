import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { countWords } from '../src/journal.ts'
import { leftOut, readDraft } from '../src/import-file.ts'
import { documentPaste } from '../src/paste-document.ts'
import { prepareScript, prepareSubmission } from '../src/docx.ts'
import { manuscript } from '../src/manuscript.ts'
import { plainText } from '../src/prose.ts'
import { printedRows, scriptRows } from '../src/script.ts'
import { DocumentError } from '../src/unzip.ts'
import { crc32, zip } from '../src/zip.ts'

const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const extra = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const relations = (items: string[]) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + items.join('') + '</Relationships>'

const styles = `<w:styles ${w}><w:docDefaults/>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Titel"><w:name w:val="Title"/><w:basedOn w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="berschrift2"><w:name w:val="heading 2"/><w:basedOn w:val="berschrift1"/></w:style>
  <w:style w:type="paragraph" w:styleId="MyChapter"><w:name w:val="My Chapter"/><w:basedOn w:val="berschrift1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:rPr><w:i/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Letter"><w:name w:val="Letter"/><w:rPr><w:i/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Sub"><w:name w:val="Subtitle"/><w:basedOn w:val="Titel"/></w:style>
  <w:style w:type="paragraph" w:styleId="Author"><w:name w:val="Author"/><w:basedOn w:val="Titel"/></w:style>
  <w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>
  <w:style w:type="character" w:styleId="Emphasis"><w:name w:val="Emphasis"/><w:rPr><w:i/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Loop"><w:name w:val="Loop"/><w:basedOn w:val="Loop"/></w:style>
</w:styles>`
const level = (depth: number, format: string, text: string) =>
  `<w:lvl w:ilvl="${depth}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`
const numbering = `<w:numbering ${w}>
  <w:abstractNum w:abstractNumId="0">${level(0, 'bullet', '●')}${level(1, 'lowerLetter', '%2.')}</w:abstractNum>
  <w:abstractNum w:abstractNumId="1">${level(0, 'decimal', '%1.')}</w:abstractNum>
  <w:abstractNum w:abstractNumId="2">${level(0, 'cardinalText', 'Chapter %1')}</w:abstractNum>
  <w:abstractNum w:abstractNumId="3">${level(0, 'bullet', '☐')}</w:abstractNum>
  ${[0, 1, 2, 3].map(n => `<w:num w:numId="${n + 1}"><w:abstractNumId w:val="${n}"/></w:num>`).join('')}
</w:numbering>`

interface Parts { body: string, links?: string[], more?: Record<string, string> }
function word({body, links = [], more = {}}: Parts) {
  return zip({
    '[Content_Types].xml': '<Types/>',
    '_rels/.rels': relations([`<Relationship Id="a" Type="${rel}officeDocument" Target="word/document.xml"/>`]),
    'word/_rels/document.xml.rels': relations([`<Relationship Id="s" Type="${rel}styles" Target="styles.xml"/>`,
      `<Relationship Id="n" Type="${rel}numbering" Target="numbering.xml"/>`, `<Relationship Id="f" Type="${rel}footnotes" Target="/word/footnotes.xml"/>`, ...links]),
    'word/styles.xml': styles, 'word/numbering.xml': numbering,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${w} ${extra}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    ...more,
  })
}
const p = (content: string, properties = '') => `<w:p>${properties && '<w:pPr>' + properties + '</w:pPr>'}${content}</w:p>`
const r = (text: string, look = '') => `<w:r>${look && '<w:rPr>' + look + '</w:rPr>'}<w:t xml:space="preserve">${text}</w:t></w:r>`
const style = (name: string) => `<w:pStyle w:val="${name}"/>`
const item = (id: number, depth = 0) => `<w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="${id}"/></w:numPr>`

const open = async (data: BlobPart, name = 'draft.docx') => readDraft(new File([data], name))
const text = async (body: string | Parts) => (await open(word(typeof body === 'string' ? {body} : body))).read(false).text
async function refuse(data: BlobPart, message: RegExp, name = 'draft.docx') {
  const error: unknown = await open(data, name).then(() => undefined, (error: unknown) => error)
  assert.ok(error instanceof DocumentError, String(error))
  assert.match(error.message, message)
}

test('Word headings in any language become chapters, and the title names the project', async () => {
  const draft = await open(word({body:
    p(r('Low Tide'), style('Titel')) + p(r('One'), style('berschrift1')) + p(r('It rained.')) +
    p(r('Later'), style('berschrift2')) + p(r('It stopped.')) + p(r('Two'), style('MyChapter')) + p(r('End.'))}))
  assert.deepEqual(draft.read(false), {title:'Low Tide', text:'## One\n\nIt rained.\n\n### Later\n\nIt stopped.\n\n## Two\n\nEnd.\n'})
  // A single main heading above chapters is the title.
  assert.deepEqual((await open(word({body:p(r('Low Tide'), style('berschrift1')) + p(r('One'), style('berschrift2')) +
    p(r('Rain.')) + p(r('Two'), style('berschrift2')) + p(r('Sun.'))}))).read(false), {title:'Low Tide', text:'## One\n\nRain.\n\n## Two\n\nSun.\n'})
  // Parts that only hold a name don't push the chapters down a level.
  assert.equal(await text(p(r('Part One'), style('berschrift1')) + p(r('Crows'), style('berschrift2')) + p(r('A.')) +
    p(r('Part Two'), style('berschrift1')) + p(r('Kites'), style('berschrift2')) + p(r('B.'))),
  '## Part One\n\n## Crows\n\nA.\n\n## Part Two\n\n## Kites\n\nB.\n')
  // Chapter names typed as ordinary lines.
  assert.equal(await text(p(r('CHAPTER ONE', '<w:b/>')) + p(r('She left.')) + p(r('Chapter 2: Crows')) + p(r('Chapter 2 was long, he said.'))),
    '## CHAPTER ONE\n\nShe left.\n\n## Chapter 2: Crows\n\nChapter 2 was long, he said.\n')
  // Word can number the chapters itself.
  assert.equal(await text(p('', style('berschrift1') + item(3)) + p(r('A.')) + p(r('Kites'), style('berschrift1') + item(3)) + p(r('B.'))),
    '## Chapter One\n\nA.\n\n## Chapter Two: Kites\n\nB.\n')
})

test('formatting survives with its exact edges', async () => {
  assert.equal(await text(p(r('He ') + r('ran ', '<w:i/>') + r('far', '<w:i w:val="1"/><w:b/>') + r('.') + r(' No', '<w:strike/>') + r(' ', '<w:strike/>') + r('way', '<w:strike/>'))),
    'He *ran **far***. ~~No way~~\n')
  // Google Docs stores a highlight as shading. White paper isn't one.
  assert.equal(await text(p(r('red', '<w:shd w:fill="ffff00" w:val="clear"/>') + r(' or ') + r('blue', '<w:highlight w:val="cyan"/>') + r(' or ') + r('none', '<w:shd w:fill="ffffff" w:val="clear"/>'))),
    '==red== or ==blue== or none\n')
  // Italics inside an italic style turn upright. A quote's own slant isn't emphasis.
  assert.equal(await text(p(r('Dear ') + r('Ann', '<w:rStyle w:val="Emphasis"/>') + r(','), style('Letter'))), '*Dear* Ann,\n')
  assert.equal(await text(p(r('Be ') + r('still', '<w:b/>'), style('Quote')) + p(r('Now.'), style('Quote'))), '> Be **still**\n>\n> Now.\n')
  assert.equal(await text(p(r('Moby-Dick', '<w:u w:val="single"/>') + r(' sank.'))), '*Moby-Dick* sank.\n')
  assert.equal(await text(p(r('gone', '<w:vanish/>') + r('kept') + '<w:r><w:noBreakHyphen/></w:r>' + r('on'))), 'kept‑on\n')
})

test('text that looks like Markdown stays text', async () => {
  const lines = ['*not italic*', '# not a heading', '- not a list', '1. not a list', '2) nor this', '> not a quote', '`code`', '[a](https://example.org)',
    '[Anne]: Goodbye.', '<b>tag</b>', '&amp; stays', 'snake_case and __init__', '~~no~~ ==no==', '| a | b |', '\\*', '1984. A year.', '===', 'a * b * c', '+ 1', '[^1]', '***bold?*** _yes_']
  const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  const out = await text(lines.map(line => p(r(xml(line)))).join(''))
  assert.deepEqual(out.trimEnd().split('\n\n').map(line => line === '***' ? '===' : plainText(line)), lines)
  // The same, with real italics in the middle of the line.
  for (const line of lines) {
    const [got = ''] = (await text(p(r(xml(line) + ' ') + r('soft', '<w:i/>')))).split('\n')
    assert.equal(plainText(got), line + ' soft')
    assert.ok(got.endsWith('*soft*'), got)
  }
})

test('a chapter keeps its name as it was written, without backslashes', async () => {
  const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  const names = ['1. Rain', '2) Sun', '- Ash -', '+ One', '> Two', '| Three', '= Four =', ': Five', '* One *', 'Q&A & more', '7 ~ 8', 'snake_case', 'a < b', '[Anne]', 'C:\\new', '1984. A year', 'Rain!']
  const read = async (runs: string[]) => (await text(runs.map(run => p(run, style('berschrift1')) + p(r('Rain.'))).join(''))).split('\n').filter(line => line.startsWith('## ')).map(line => line.slice(3))
  assert.deepEqual(await read(names.map(name => r(xml(name)))), names)
  // These would turn into something else, so they need their backslashes.
  const marked = ['The *Storm*', 'Q&amp;A', '7~8~9', '`Rain`', 'Rain #', 'One #two', '__init__', '<b>Rain</b>', '[a](https://example.org)']
  const lines = await read(marked.map(name => r(xml(name))))
  assert.deepEqual(lines.map(line => plainText('## ' + line)), marked)
  assert.deepEqual(await read([r('1. ') + r('Rain', '<w:i/>'), r('2. The *Storm* ') + r('Rain', '<w:i/>')]), ['1. *Rain*', '2. The \\*Storm* *Rain*'])
})

test('random runs keep every letter and every style', async () => {
  let seed = 7
  const next = (n: number) => (seed = seed * 48271 % 2147483647) % n
  const bits = ['Rain', ' ', ',', '"', 'x', '.', ' a ', '*', '_', '—', '(', ')', 'é', '~', '=', '!', "'s", '1.', '\u{1f319}']
  let styled = 0, kept = 0
  for (let i = 0; i < 400; i++) {
    const runs = Array.from({length:1 + next(6)}, () => ({text:Array.from({length:1 + next(4)}, () => bits[next(bits.length)]).join(''), i:next(3) === 0, b:next(4) === 0}))
    const whole = runs.map(run => run.text).join('')
    if (!/[\p{L}\d]/u.test(whole)) continue
    const out = (await text(p(runs.map(run => r(run.text, (run.i ? '<w:i/>' : '') + (run.b ? '<w:b/>' : ''))).join('')))).trimEnd()
    if (/^#+ |^[-\d]/.test(out) && !/^\d+\\?\./.test(whole.trim())) assert.fail(out)
    const squash = (s: string) => s.replace(/\s+/g, ' ').trim()
    assert.equal(squash(plainText(out)), squash(whole), JSON.stringify(runs))
    if (runs.some(run => (run.i || run.b) && /\p{L}/u.test(run.text))) { styled++; if (/\*/.test(out.replace(/\\\*/g, ''))) kept++ }
  }
  // Markdown can't start or end emphasis at a few of these random edges.
  assert.ok(styled > 100 && kept / styled > .95, kept + ' of ' + styled)
})

test('lists, breaks, links, tables and notes', async () => {
  assert.equal(await text(p(r('Pears'), item(1)) + p(r('green'), item(1, 1)) + p(r('red'), item(1, 1)) + p(r('Plums'), item(1)) +
    p(r('First'), item(2)) + p(r('Second'), item(2)) + p(r('Buy ink'), item(4))),
  '- Pears\n  1. green\n  2. red\n- Plums\n1. First\n2. Second\n- [ ] Buy ink\n')
  const rule = '<w:r><w:pict><v:rect style="width:0;height:1.5pt" o:hr="t"/></w:pict></w:r>'
  assert.equal(await text(p(r('A.')) + p(r('* * *'), '<w:jc w:val="center"/>') + p(r('B.')) + p(r('#')) + p(r('C.')) + p(rule) +
    p(r('D.')) + p('', '<w:pBdr><w:bottom w:val="single"/></w:pBdr>') + p(r('E.')) + p(r('###')) + p(r('F.'))),
  'A.\n\n* * *\n\nB.\n\n#\n\nC.\n\n***\n\nD.\n\n***\n\nE.\n\n###\n\nF.\n')
  assert.equal(await text(p(r('Rose Cottage') + '<w:r><w:br/></w:r>' + r('Mill Lane'))), 'Rose Cottage\nMill Lane\n')
  const cell = (s: string) => '<w:tc><w:tcPr/>' + p(r(s)) + '</w:tc>'
  assert.equal(await text('<w:tbl><w:tr>' + cell('Name') + cell('Age') + '</w:tr><w:tr>' + cell('Ann') + cell('1|2') + '</w:tr></w:tbl>'),
    '| Name | Age |\n| --- | --- |\n| Ann | 1\\|2 |\n')
  assert.equal(await text('<w:tbl><w:tr><w:tc>' + p(r('One.')) + p(r('Two.')) + '</w:tc></w:tr></w:tbl>'), 'One.\n\nTwo.\n')
  const link = `<Relationship Id="l" Type="${rel}hyperlink" Target="https://example.org/map" TargetMode="External"/>`
  const bad = `<Relationship Id="j" Type="${rel}hyperlink" Target="javascript:alert(1)" TargetMode="External"/>`
  const field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://example.org/b" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + r('field') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  assert.equal(await text({links:[link, bad], body:p('<w:hyperlink r:id="l">' + r('a map', '<w:u w:val="single"/>') + '</w:hyperlink>' + r(', ') + '<w:hyperlink r:id="j">' + r('no') + '</w:hyperlink>' + r(' ') + field)}),
    '[a map](https://example.org/map), no [field](https://example.org/b)\n')
  const notes = `<w:footnotes ${w}><w:footnote w:type="separator" w:id="0">${p('<w:r><w:separator/></w:r>')}</w:footnote>` +
    `<w:footnote w:id="7">${p('<w:r><w:footnoteRef/></w:r>' + r(' See ') + r('Emma', '<w:i/>') + r('.'))}</w:footnote><w:footnote w:id="8">${p(r('Second.'))}</w:footnote></w:footnotes>`
  const ref = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`
  assert.equal(await text({more:{'word/footnotes.xml':notes}, body:p(r('One'), style('berschrift1')) + p(r('Rain') + ref(8) + r('.')) + p(r('Two'), style('berschrift1')) + p(r('Sun.') + ref(7))}),
    '## One\n\nRain[^1].\n\n[^1]: Second.\n\n## Two\n\nSun.[^2]\n\n[^2]: See *Emma*.\n')
})

test('comments and deleted text stay behind, inserted text comes along', async () => {
  const by = 'w:id="1" w:author="Ed" w:date="2026-01-01T00:00:00Z"'
  const draft = await open(word({body:
    p(r('She ') + `<w:del ${by}><w:r><w:delText>walked</w:delText></w:r></w:del><w:ins ${by}>${r('ran')}</w:ins>` + '<w:commentRangeStart w:id="0"/>' + r(' home') + '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>' + r('.')) +
    p(r('Old look', `<w:rPrChange ${by}><w:rPr><w:b/><w:i/></w:rPr></w:rPrChange>`), `<w:pPrChange ${by}><w:pPr>${style('berschrift1')}</w:pPr></w:pPrChange>`) +
    p(r('Joined '), `<w:rPr><w:del ${by}/></w:rPr>`) + p(r('up.')) +
    p(`<w:moveFrom ${by}>${r('Moved.')}</w:moveFrom>`) + p(`<w:moveTo ${by}>${r('Moved.')}</w:moveTo>`),
  more:{'word/comments.xml':`<w:comments ${w}><w:comment w:id="0">${p(r('Is this right?'))}</w:comment></w:comments>`}}))
  assert.equal(draft.read(false).text, 'She ran home.\n\nOld look\n\nJoined up.\n\n\nMoved.\n'.replace('\n\n\n', '\n\n\n'))
  assert.equal(leftOut(draft.left), 'Comments and deleted changes won’t be imported.')
})

test('contents pages are skipped, and text boxes appear once', async () => {
  const box = (s: string) => `<w:txbxContent>${p(r(s))}</w:txbxContent>`
  assert.equal(await text('<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent>' +
    p(r('Contents')) + p(r('One 1')) + '</w:sdtContent></w:sdt>' + p(r('Two 5'), style('TOC1')) +
    p(r('Before.') + `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><a:graphic><wps:txbx>${box('A letter.')}</wps:txbx></a:graphic></w:drawing></mc:Choice><mc:Fallback><w:pict>${box('A letter.')}</w:pict></mc:Fallback></mc:AlternateContent></w:r>` + r(' After.'))),
  'Before. After.\n\nA letter.\n')
})

test('Wordhoard’s own Word files come back with their words and styles', async () => {
  const details = {legalName:'Jo Marsh', byline:'', address:'', phone:'', email:'', website:'', membership:'', paper:'A4', font:'Courier New'} as const
  const body = 'She *ran* and **fell**.\n\n> A letter.\n\n***\n\nLater, ~~no~~ ==yes==.'
  const draft = await open(prepareSubmission({title:'Low Tide', kind:'story', chapters:[{title:'', text:body}]}).docx(details))
  const {text} = draft.read(false)
  for (const part of ['She *ran* and **fell**.', '> A letter.', '\n\n#\n\n', 'Later, ~~no~~ ==yes==.']) assert.ok(text.includes(part), text)
  const source = 'INT. KITCHEN - NIGHT\n\nRain.\n\nANN\n(quietly)\nYou came.\n\nBO\nI did.\n\nShe waits.'
  const script = (await open(prepareScript({title:'Low Tide', kind:'script', chapters:[{title:'', text:source}]}).docx(details))).read(true).text
  assert.ok(script.includes(source), script)
  assert.ok(scriptRows(script.split('\n')).filter(row => row.kind === 'speech').length === 2)
})

test('damaged, locked and hostile files get a clear answer', async () => {
  const good = word({body:p(r('Rain. '.repeat(500)))})
  await refuse(good.slice(0, good.length >> 1), /damaged or incomplete/)
  await refuse('not a zip', /damaged or incomplete/)
  await refuse(word({body:p(r('open')).slice(0, -6)}), /damaged or incomplete/)
  const flipped = good.slice(), at = new TextDecoder('latin1').decode(good).indexOf('Rain. Rain.')
  flipped[at] = 88
  await refuse(flipped, /damaged or incomplete/)
  await refuse(word({body:''}), /couldn’t find any writing/)

  // Word wraps a protected document in the format of its old files.
  const ole = (text: string) => new Blob([Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), new Uint8Array(3000), Array.from(text, c => c + '\0').join('')])
  await refuse(ole('EncryptedPackage'), /has a password/)
  await refuse(ole('WordDocument'), /older Word format.*\.docx/, 'old.doc')
  await refuse('{"url":"https://docs.google.com/open?id=x"}', /only a link to a Google Doc.*Download > Microsoft Word/, 'Novel.gdoc')
  await refuse(zip({'Index/Document.iwa':'x'}), /Pages, choose File > Export To > Word/, 'Novel.pages')
  await refuse(zip({'a.txt':'x'}), /Choose a Word document/, 'stuff.zip')

  const doctype = (dtd: string, body: string) => word({body:'', more:{'word/document.xml':`<?xml version="1.0"?><!DOCTYPE w:document [${dtd}]><w:document ${w}><w:body>${body}</w:body></w:document>`}})
  await refuse(doctype('<!ENTITY x SYSTEM "file:///etc/passwd">', p(r('&x;'))), /damaged/)
  await refuse(doctype('<!ENTITY a "ha"><!ENTITY b "&a;&a;&a;">', p(r('&b;'))), /damaged/)
  await refuse(word({body:'<w:sdt>'.repeat(5000) + '</w:sdt>'.repeat(5000)}), /damaged/)
  assert.equal(await text(p(r('Round.'), style('Loop'))), 'Round.\n')
  assert.ok(await text('<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="999999999"/></w:tcPr>' + p(r('a')) + '</w:tc></w:tr></w:tbl>'))
})

// A file with one entry whose stated size can be a lie.
async function bomb(size: number, stated: number) {
  const name = new TextEncoder().encode('word/document.xml'), data = new Uint8Array(size).fill(32)
  const packed = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
  const local = new DataView(new ArrayBuffer(30)), central = new DataView(new ArrayBuffer(46)), end = new DataView(new ArrayBuffer(22))
  local.setUint32(0, 0x04034b50, true); local.setUint16(8, 8, true); local.setUint16(26, name.length, true)
  central.setUint32(0, 0x02014b50, true); central.setUint16(10, 8, true); central.setUint32(16, crc32(data), true)
  central.setUint32(20, packed.length, true); central.setUint32(24, stated, true); central.setUint16(28, name.length, true)
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, 1, true); end.setUint16(10, 1, true)
  end.setUint32(12, 46 + name.length, true); end.setUint32(16, 30 + name.length + packed.length, true)
  return new Blob([local, name, packed, central, name, end])
}
test('a zip bomb stops at the limit even when it lies about its size', async () => {
  const file = await bomb(200 * 1024 ** 2, 1000)
  assert.ok(file.size < 300_000)
  await refuse(file, /too much text/)
  await refuse(await bomb(1000, 0xfffffff0), /too much text/)
  await refuse(word({body:p(r('Rain and more rain. '.repeat(900_000)))}), /too much text/)
})

test('a long novel opens quickly', async () => {
  const lines = Array.from({length:12_000}, (_, i) => i % 400 ? p(r('The rain kept on, and ') + r('nobody', '<w:i/>') + r(' in the house said a word about it until morning.')) : p(r('Night ' + i / 400), style('berschrift1')))
  const file = word({body:lines.join('')}), start = performance.now()
  const {text} = (await open(file)).read(false), took = performance.now() - start
  assert.ok(countWords(text) > 180_000)
  assert.equal(text.match(/^## /gm)?.length, 30)
  assert.ok(took < 8000, Math.round(took) + ' ms')
})

const odt = (content: string, more = {}) => zip({mimetype:'application/vnd.oasis.opendocument.text', 'content.xml':content, 'styles.xml':'<x/>', ...more})
test('OpenDocument text', async () => {
  const n = (name: string) => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`
  const content = `<office:document-content ${['office', 'text', 'style', 'table'].map(n).join(' ')} xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink">
    <office:automatic-styles><style:style style:name="T1" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>
      <style:style style:name="T2" style:family="text"><style:text-properties fo:background-color="#ffff00"/></style:style>
      <text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style></office:automatic-styles>
    <office:body><office:text><text:tracked-changes><text:changed-region><text:deletion><text:p>Cut.</text:p></text:deletion></text:changed-region></text:tracked-changes>
      <text:p text:style-name="Title">Low Tide</text:p><text:h text:outline-level="1">One</text:h>
      <text:p>It <text:span text:style-name="T1">really</text:span>
        rained<text:s text:c="2"/><text:span text:style-name="T2">hard</text:span><text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>Truly.</text:p></text:note-body></text:note>.<office:annotation><text:p>Hm.</text:p></office:annotation></text:p>
      <text:list text:style-name="L1"><text:list-item><text:p>Ink</text:p></text:list-item><text:list-item><text:p>Salt</text:p></text:list-item></text:list>
      <text:p text:style-name="Quotations">Still.</text:p><text:p><text:a xlink:href="https://example.org/">Map</text:a><text:line-break/>End.</text:p><text:h text:outline-level="1">Two</text:h><text:p>B.</text:p>
    </office:text></office:body></office:document-content>`
  const draft = await open(odt(content), 'draft.odt')
  assert.deepEqual(draft.read(false), {title:'Low Tide', text:'## One\n\nIt *really* rained  ==hard==[^1].\n\n1. Ink\n2. Salt\n\n> Still.\n\n[Map](https://example.org/)\nEnd.\n\n[^1]: Truly.\n\n## Two\n\nB.\n'})
  await refuse(odt(content, {'META-INF/manifest.xml':'<m:encryption-data/>'}), /password/, 'draft.odt')
  // LibreOffice keeps the author's name in the file's details too.
  const signed = content.replace('<text:h ', '<text:p>Ana Reyes</text:p><text:h '), meta = `<m ${n('meta')} xmlns:dc="http://purl.org/dc/elements/1.1/"><meta:initial-creator>Ana Reyes</meta:initial-creator><dc:creator>Jo Marsh</dc:creator></m>`
  assert.match((await open(odt(signed), 'draft.odt')).read(false).text, /^Ana Reyes\n\n## One/)
  assert.equal((await open(odt(signed, {'meta.xml':meta}), 'draft.odt')).read(false).text, draft.read(false).text)
})

test('RTF', async () => {
  const rtf = String.raw`{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0 Times;}}{\colortbl;\red255\green255\blue0;}{\stylesheet{\s1\outlinelevel0 heading 1;}}{\info{\author Jo}}
\pard\s1\b One\b0\par\pard \'93Rain,\'94 she {\i said}. \u8212 ? Na\'efve \{x\}{\super\chftn{\footnote\pard \chftn  See {\i Emma}.}}\par
{\field{\*\fldinst{HYPERLINK "https://example.org/"}}{\fldrslt{\ul Map}}} {\cb1 lit} {\deleted gone}{\strike cut}\par
\pard\s1 Two\par\pard{\pntext 1.\tab}\li720 Ink\par{\pntext 2.\tab}Salt\par{\pict\pngblip 89504e47}\pard End.\u-10179?\u-8447?\par}`
  const draft = await open(rtf, 'draft.rtf')
  assert.equal(draft.read(false).text, '## One\n\n“Rain,” she *said*. — Naïve {x}[^1]\n\n[Map](https://example.org/) ==lit== ~~cut~~\n\n[^1]: See *Emma*.\n\n## Two\n\n1. Ink\n2. Salt\n\nEnd.\u{1f701}\n')
  assert.equal(leftOut(draft.left), 'Deleted changes and pictures won’t be imported.')
  await refuse(rtf.slice(0, 500), /damaged/, 'draft.rtf')
})

test('RTF tables keep every cell, closed or not, and nested ones keep words apart', async () => {
  const read = async (body: string) => (await open(`{\\rtf1 ${body}}`, 'draft.rtf')).read(false).text
  assert.equal(await read(String.raw`Before\par\pard\intbl A cell\cell B cell\cell\pard After\par`), 'Before\n\nA cell\n\nB cell\n\nAfter\n')
  assert.equal(await read(String.raw`Before\par\pard\intbl Lost text\par\pard After\par`), 'Before\n\nLost text\n\nAfter\n')
  assert.equal(await read(String.raw`Before\par\pard\intbl A\cell B\cell\row\pard\intbl C\cell D`), 'Before\n\n| A | B |\n| --- | --- |\n| C | D |\n')
  assert.equal(await read(String.raw`\pard\intbl\itap2 in a\nestcell in b\nestcell{\*\nesttableprops\trowd\nestrow}{\nonesttables\par}\pard\intbl out\cell\row\pard End\par`), 'in a\n\nin b\n\nout\n\nEnd\n')
})

test('an RTF file can use other letters for each font', async () => {
  const read = async (fonts: string, body: string, page = 1252) =>
    (await open(String.raw`{\rtf1\ansi\ansicpg${page}\deff0\uc1{\fonttbl${fonts}}` + body + '}', 'draft.rtf')).read(false).text.trim()
  const samples: [number, string, string][] = [[204, String.raw`\'cf\'f0\'e8\'e2\'e5\'f2`, 'Привет'], [238, String.raw`\'e8a\'9e`, 'čaž'],
    [161, String.raw`\'e3\'e5\'e9\'e1`, 'γεια'], [162, String.raw`\'fe\'fd\'f0`, 'şığ'], [177, String.raw`\'f9\'ec\'e5\'ed`, 'שלום'],
    [178, String.raw`\'e3\'d1\'cd\'c8\'c7`, 'مرحبا'], [186, String.raw`\'f0al\'e8ius`, 'šalčius'], [222, String.raw`\'e4\'b7\'c2`, 'ไทย'],
    [128, String.raw`\'82\'a0\'83A\'95\'5c`, 'あア表'], [129, String.raw`\'b0\'a1`, '가'], [134, String.raw`\'c4\'e3`, '你'], [136, String.raw`\'a7A`, '你'],
    [0, String.raw`na\'efve`, 'naïve'], [1, String.raw`na\'efve`, 'naïve']]
  for (const [charset, letters, expected] of samples) {
    const fonts = String.raw`{\f0\froman\fcharset0 Times;}{\f41\froman\fcharset${charset}{\*\falt Caf\'e9;}Other;}`
    // The way WordPad writes it, then Word, then a file with one font.
    assert.equal(await read(fonts, String.raw`\pard\f0 Caf\'e9 \f41 ${letters}\f0  caf\'e9\par`), `Café ${expected} café`)
    assert.equal(await read(fonts, String.raw`{\hich\af0\dbch\af0\loch\f41 ${letters}} caf\'e9{\f41 ${letters}\plain  caf\'e9}\par`), `${expected} café${expected} café`)
    assert.equal(await read(String.raw`{\f0\fcharset${charset} Times;}`, letters), expected)
  }
  // A font without letters of its own uses those of the file.
  assert.equal(await read(String.raw`{\f0\fcharset0 Times;}`, String.raw`\f0 \'cf\'f0`, 1251), 'Пр')
  assert.equal(await read(String.raw`{\f0 Times;}`, String.raw`\f7 \'cf\'f0`, 1251), 'Пр')
  assert.equal(await read(String.raw`{\f0\fcharset0 Times;}{\f1\fcharset204 Times;}`, String.raw`One{\footnote\pard\f1 \'c4\'e0} caf\'e9`), 'One[^1] café\n\n[^1]: Да')
})

test('footnotes in a script become notes that never print', async () => {
  const script = async (body: string) => (await open(`{\\rtf1 ${body}}`, 'draft.rtf')).read(true).text
  assert.equal(await script(String.raw`INT. BARN - DAY\par\par Rain falls.{\footnote\pard {\super 1} Ask {\i Emma}\par about [[rain]] machines.} Hard.\par\par {\footnote Cut?}\par`),
    'INT. BARN - DAY\n\nRain falls.[[1 Ask *Emma* about [ [rain] ] machines.]] Hard.\n\n[[Cut?]]\n')
  assert.equal(await script(String.raw`Rain.{\footnote }\par`), 'Rain.\n')
  const files = {'word/footnotes.xml':`<w:footnotes ${w}><w:footnote w:id="2">${p('<w:r><w:footnoteRef/></w:r>' + r(' Ask the producer.'))}</w:footnote></w:footnotes>`}
  const body = p(r('INT. BARN - DAY')) + p(r('Rain falls.') + '<w:r><w:footnoteReference w:id="2"/></w:r>') + p(r('MARA'), '<w:ind w:left="2880"/>') + p(r('Hello.') + '<w:r><w:footnoteReference w:id="9"/></w:r>', '<w:ind w:left="1440"/>')
  const {text} = (await open(word({body, more:files}))).read(true)
  assert.equal(text, 'INT. BARN - DAY\n\nRain falls.[[Ask the producer.]]\n\nMARA\nHello.\n')
  assert.deepEqual(printedRows(text).filter(row => row.kind !== 'blank').map(row => row.text), ['INT. BARN - DAY', 'Rain falls.', 'MARA', 'Hello.'])
})

test('the headings of a play in a Word file start its acts and scenes', async () => {
  const read = async (body: string) => (await open(word({body}))).read(true)
  const scene = p(r('SCENE 1. The garden.'), style('berschrift2')) + p(r('Mara digs.')) + p(r('Scene 2'), style('berschrift2')) + p(r('Rain.'))
  const play = 'ACT ONE\n\nSCENE 1. The garden.\n\nMara digs.\n\nScene 2\n\nRain.\n'
  // The only main heading of the file is an act, not the title.
  assert.deepEqual(await read(p(r('ACT ONE'), style('berschrift1')) + scene), {title:'', text:play})
  assert.deepEqual(await read(p(r('Six'), style('Titel')) + p(r('ACT ONE', '<w:b/><w:u w:val="single"/>')) + scene), {title:'Six', text:play})
  assert.equal((await read(p(r('PROLOGUE')) + p(r('Night.')))).text, 'PROLOGUE\n\nNight.\n')
  // Other headings stay notes for the writer.
  assert.equal((await read(p(r('Characters'), style('berschrift1')) + p(r('Mara')) + p(r('SCENE 1'), style('berschrift1')) + p(r('INT. HALL'), style('berschrift1')))).text,
    '# Characters\n\nMara\n\nSCENE 1\n\nINT. HALL\n')
  // A heading Wordhoard wouldn't see on its own gets the full stop that makes it one.
  assert.equal((await read(p(r('ACT ONE'), style('berschrift1')) + p(r('SCENE 1, THE GARDEN'), style('berschrift2')) + p(r('Rain.')) + p(r('Scene 2 The kitchen'), style('berschrift2')))).text,
    'ACT ONE\n\n.SCENE 1, THE GARDEN\n\nRain.\n\n.Scene 2 The kitchen\n')
  // A heading ends the speech above it, even without an empty line.
  const gap = p(''), typed = gap + gap + p(r('IVO')) + p(r('No.')) + gap
  assert.equal((await read(p(r('MARA')) + p(r('Six.')) + p(r('SCENE 2'), style('berschrift2')) + p(r('Rain.')) + typed)).text, 'MARA\nSix.\n\nSCENE 2\nRain.\n\nIVO\nNo.\n')
  // Inside a speech the words keep their italics. Below an act, SCENE 1 is a heading in bold.
  const bold = '<w:b/>', italic = '<w:i/>'
  assert.equal((await read(p(r('ACT ONE', bold)) + p(r('SCENE 1', bold)) + gap + p(r('MARA')) + p(r('Interlude', italic)) + typed)).text, 'ACT ONE\nSCENE 1\n\nMARA\n*Interlude*\n\nIVO\nNo.\n')
  // A script can have the name Interlude.
  assert.deepEqual(await read(p(r('Interlude'), style('Titel')) + p(r('INT. BAR - DAY'))), {title:'Interlude', text:'INT. BAR - DAY\n'})
  assert.deepEqual(await read(p(r('Six'), style('Titel')) + p(r('ACT ONE'), style('Titel')) + p(r('Rain.'))), {title:'Six', text:'ACT ONE\n\nRain.\n'})
})

test('invisible hyphens inside words stay behind', async () => {
  const soft = 'An extra\u00adordinary har\u00adbour.', plain = 'An extraordinary harbour.'
  assert.equal((await open(soft, 'draft.txt')).read(false).text, plain)
  assert.equal((await open(soft, 'draft.fountain')).read(true).text, plain)
  assert.equal((await open(`<html><body><h1>Chap\u00adter One</h1><p>${soft}</p></body></html>`, 'draft.html')).read(false).text, `## Chapter One\n\n${plain}\n`)
  assert.equal((await open(String.raw`{\rtf1 An extra\'adordinary har\-bour.}`, 'draft.rtf')).read(false).text, plain + '\n')
  const row = (cell: string) => `<w:tr><w:tc>${p(r(cell))}</w:tc><w:tc>${p(r('x'))}</w:tc></w:tr>`
  const files = {'word/footnotes.xml':`<w:footnotes ${w}><w:footnote w:id="2">${p(r(soft))}</w:footnote></w:footnotes>`}
  assert.equal(await text({body:p(r(soft) + '<w:r><w:footnoteReference w:id="2"/></w:r>') + `<w:tbl>${row(soft)}${row('y')}</w:tbl>`, more:files}),
    `${plain}[^1]\n\n| ${plain} | x |\n| --- | --- |\n| y | x |\n\n[^1]: ${plain}\n`)
  // A manuscript that Wordhoard exported comes back letter for letter.
  const own = manuscript({kind:'book', title:'Low Tide', chapters:[{title:'One', text:soft}]})
  assert.equal((await open(own, 'own.md')).read(false).text, own)
})

test('an RTF file never brings in a null character', async () => {
  const draft = await open(String.raw`{\rtf1 Before \u0 ?after\par Ne\'00xt}`, 'draft.rtf')
  assert.equal(draft.read(false).text, 'Before after\n\nNext\n')
})

test('a Word field that never ends hides nothing', async () => {
  const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`, code = (text: string) => `<w:r><w:instrText>${text}</w:instrText></w:r>`
  assert.equal(await text(p(r('One')) + p(mark('begin') + code(' TOC ') + mark('separate')) + p(r('Two')) + p(r('Three'))), 'One\n\n\nTwo\n\nThree\n')
  const draft = await open(word({body:p(r('One')) + p(r('Page ') + mark('begin') + code(' PAGE ') + '<w:del>' + mark('separate') + r('1') + mark('end') + '</w:del>') + p(r('Two'))}))
  assert.equal(draft.read(false).text, 'One\n\nPage\n\nTwo\n')
  assert.equal(draft.left?.deletions, 1)
  // A contents list that does end is still left out.
  assert.equal(await text(p(mark('begin') + code(' TOC ') + mark('separate') + r('One 1')) + p(mark('end')) + p(mark('begin') + code(' DATE ')) + p(r('Two'))), 'Two\n')
})

test('a note in a web page never takes the writing around it', async () => {
  const read = async (body: string) => (await open(`<html><body>${body}</body></html>`, 'draft.html')).read(false)
  const story = '<h1>Story</h1><p>First.<a href="#fn1" id="fnref1">1</a></p><p>Second.</p>', note = '<p><a href="#fnref1">^</a> The note.</p>'
  const expected = {title:'Story', text:'First.[^1]\n\nSecond.\n\n[^1]: The note.\n'}
  assert.deepEqual(await read(`<div class="content">${story}${note}</div>`), expected)
  assert.deepEqual(await read(`<div>${story}</div><div id="fn1"><p>The <a href="#fnref1">^</a>note.</p></div>`), expected)
  assert.deepEqual(await read(`<div>${story}</div><ol><li id="fn1"><p>The note. <a href="#fnref1">^</a></p></li></ol>`), expected)
  assert.match((await read(`<div>${story}</div><div><p>Third.</p>${note}</div>`)).text, /Third\.[^]*\[\^1\]: The note\./)
  // Without its number in the text, a note stays where it was.
  assert.match((await read(`<div><p>First.</p>${note}</div>`)).text, /First\.[^]*The note\./)
  const pasted = '<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><div><p class=MsoNormal>Rain<a href="#_ftn1" name="_ftnref1">[1]</a></p><p class=MsoFootnoteText><a href="#_ftnref1" name="_ftn1">[1]</a> Truly.</p></div></body></html>'
  assert.equal(documentPaste('Rain[1]\n[1] Truly.', pasted)?.markdown, 'Rain[^1]\n\n[^1]: Truly.')
})

test('a short title page is set aside, and anything else before the first chapter stays', async () => {
  const cover = (...lines: string[]) => p(r('Low Tide'), style('Titel')) + lines.map(line => p(r(line))).join('') + p(r('One'), style('berschrift1')) + p(r('It rained.'))
  const read = async (body: string) => (await open(word({body}))).read(false)
  assert.deepEqual(await read(cover('A novel', 'by Ana Reyes')), {title:'Low Tide', text:'## One\n\nIt rained.\n', front:'A novel\n\nby Ana Reyes'})
  for (const line of ['For Emma.', 'By the river it rained all night and nobody came to the door until the morning, when the water had gone down again.'])
    assert.match((await read(cover('A novel', line))).text, /^A novel\n\n(?:For|By)[^]*## One/)
})

test('the author’s name belongs to the title page, and other short lines don’t', async () => {
  const core = `<Relationship Id="c" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
  const cover = async (lines: string[], details = '') => (await open(word({body:p(r('Low Tide'), style('Titel')) + lines.join('') + p(r('One'), style('berschrift1')) + p(r('It rained.')),
    more:details ? {'docProps/core.xml':details, '_rels/.rels':relations([`<Relationship Id="a" Type="${rel}officeDocument" Target="word/document.xml"/>`, core])} : {}}))).read(false)
  const chapter = '## One\n\nIt rained.\n', plainLines = (...lines: string[]) => lines.map(line => p(r(line)))
  const by = (name: string) => `<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>${name}</dc:creator></cp:coreProperties>`
  // Word keeps the author's name in the details of the file.
  assert.deepEqual(await cover(plainLines('Ana  Reyes'), by('Jo Marsh;ana reyes')), {title:'Low Tide', text:chapter, front:'Ana Reyes'})
  for (const details of ['', by('Jo Marsh'), by(''), '<broken']) assert.equal((await cover(plainLines('Ana Reyes'), details)).text, 'Ana Reyes\n\n' + chapter)
  // The name can be below “by”, in the same paragraph or after the kind of book.
  assert.equal((await cover(plainLines('A novel', 'by', 'Ana Reyes'))).text, chapter)
  assert.equal((await cover([p(r('A sea story') + '<w:r><w:br/></w:r>' + r('by Ana Reyes'))])).text, chapter)
  assert.equal((await cover([p(r('by') + '<w:r><w:br/><w:br/></w:r>' + r('Ana Reyes'))])).text, chapter)
  assert.equal((await cover([p(r('by'), style('Sub')), ...plainLines('Ana Reyes')])).text, chapter)
  for (const line of ['A first novel by Ana Reyes', 'by Ana Reyes Jr.', 'by Ana R.']) assert.equal((await cover(plainLines(line))).text, chapter)
  assert.equal((await cover([p(r('A novel in two parts'), style('Sub')), p(r('Ana Reyes'), style('Author'))])).title, 'Low Tide')
  assert.equal((await cover([p(r('A novel in two parts'), style('Sub')), p(r('Ana Reyes'), style('Author'))])).text, chapter)
  // An epigraph is writing.
  for (const line of ['By the river it rained.', 'By Monday the rain had stopped.', 'A story about rain', 'For Ana Reyes']) assert.equal((await cover(plainLines(line), by('Ana Reyes'))).text, line + '\n\n' + chapter)
})

test('empty lines around headings don’t hide the ones inside a chapter', async () => {
  const chapter = (name: string) => p(r(name), style('berschrift1')) + p('') + p(r('It rained.')) + p(r('It stopped.')) + p('') + p(r('She left.')) + p('')
  const out = 'It rained.\n\nIt stopped.\n\n\nShe left.\n'
  assert.equal(await text(chapter('One') + chapter('Two')), `## One\n\n${out}\n## Two\n\n${out}`)
  // After every paragraph they are only a habit.
  assert.equal(await text(['One.', 'Two.', 'Three.'].map(line => p(r(line)) + p('')).join('')), 'One.\n\nTwo.\n\nThree.\n')
  // Also in short scenes, where many paragraphs stand beside a break or a quotation.
  assert.equal(await text(['One.', 'Two.', '***', 'Three.', '***', 'Four.'].map(line => p(r(line)) + p('')).join('') + p(r('Said.'), style('Quote'))), 'One.\n\nTwo.\n\n***\n\nThree.\n\n***\n\nFour.\n\n> Said.\n')
})

// The structure of File > Download > Web page in Google Docs.
const googlePage = `<html><head><meta content="text/html; charset=UTF-8" http-equiv="content-type"><style type="text/css">.lst-kix_a-0 > li:before{content:"\\0025cf  "}.c1{font-style:italic}.c2{font-weight:700}.c3{background-color:#ffff00}.c4{margin-left:36pt}.c5{text-decoration:line-through}</style></head><body class="c9 doc-content"><p class="c0 title" id="h.x"><span>Low Tide</span></p><h1 class="c0"><span class="c2">One</span></h1><p class="c0"><span>It </span><span class="c1">really</span><span>&nbsp;rained </span><span class="c3">hard</span><span class="c5">er</span><sup><a href="#ftnt1" id="ftnt_ref1">[1]</a></sup><sup><a href="#cmnt1" id="cmnt_ref1">[a]</a></sup><span>. </span><span><a href="https://www.google.com/url?q=https://example.org/map&amp;sa=D&amp;source=editors">Map</a></span></p><ul class="lst-kix_a-0 start"><li class="c4 li-bullet-0"><span>Ink</span></li></ul><ul class="lst-kix_a-1 start"><li class="c4"><span>Black</span></li></ul><ul class="lst-kix_a-0"><li class="c4"><span>Salt</span></li></ul><hr><h1><span>Two</span></h1><p><span>End.</span><span><img alt="" src="images/image1.png"></span></p><hr class="c7"><div><p class="c0"><a href="#ftnt1" id="ftnt1"></a><a href="#ftnt_ref1" id="ftnt1">[1]</a><span>&nbsp;Truly.</span></p></div><div class="c8"><p><a href="#cmnt_ref1" id="cmnt1">[a]</a><span>Hm.</span></p></div></body></html>`
test('a Google Doc downloaded as a web page, zipped or not', async () => {
  const expected = {title:'Low Tide', text:'## One\n\nIt *really* rained ==hard==~~er~~[^1]. [Map](https://example.org/map)\n\n- Ink\n  - Black\n- Salt\n\n***\n\n[^1]: Truly.\n\n## Two\n\nEnd.\n'}
  const draft = await open(googlePage, 'LowTide.html')
  assert.deepEqual(draft.read(false), expected)
  assert.equal(leftOut(draft.left), 'Comments and pictures won’t be imported.')
  assert.deepEqual((await open(zip({'images/a.svg':'<svg/>', 'LowTide.html':googlePage}), 'LowTide.zip')).read(false), expected)
})

const span = (text: string, css = 'font-weight:400;font-style:normal;text-decoration:none') => `<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;${css};white-space:pre;white-space:pre-wrap;">${text}</span>`
const guid = (body: string) => `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b">${body}</b>`
test('a paste from Google Docs keeps headings, italics, highlights and lists', () => {
  const html = guid(`<h2 dir="ltr" style="line-height:1.38">${span('Night one', 'font-weight:700')}</h2><p dir="ltr">${span('It ')}${span('really', 'font-style:italic')}${span(' rained ')}${span('hard', 'background-color:#ffff00')}${span('er', 'text-decoration:line-through')}${span('.')}</p><br /><p dir="ltr">${span('* * *')}</p><ul style="margin-top:0"><li dir="ltr" style="list-style-type:disc" aria-level="1"><p dir="ltr" role="presentation">${span('Ink')}</p></li><ul><li dir="ltr" aria-level="2"><p role="presentation">${span('Black')}</p></li></ul></ul>`)
  const text = 'Night one\nIt really rained harder.\n\n* * *\nInk\nBlack'
  assert.deepEqual(documentPaste(text, html), {markdown:'## Night one\n\nIt *really* rained ==hard==~~er~~.\n\n* * *\n\n- Ink\n  - Black', list:false})
  // Words from the middle of a sentence keep their spaces.
  assert.equal(documentPaste(' really ', guid(span(' ') + span('really', 'font-style:italic') + span(' ')))?.markdown, ' *really* ')
  assert.equal(documentPaste('other words', html), undefined)
  assert.equal(documentPaste('Ink', '<p><em>Ink</em></p>'), undefined)
})

test('a paste from Word drops its list labels, comments and deletions', () => {
  const li = (text: string, n: string) => `<p class=MsoListParagraph style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>${n}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span><![endif]>${text}<o:p></o:p></p>`
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta name=Generator content="Microsoft Word 15"><style><!-- p.MsoNormal {margin:0in;} --></style></head><body><!--StartFragment--><h1>One<o:p></o:p></h1><p class=MsoNormal>It <i>really</i>
    rained <span style='background:yellow;mso-highlight:yellow'>hard</span><del cite="mailto:Ed" datetime="2026-01-01">er</del>.<o:p></o:p></p><p class=MsoQuote><i>Still.</i></p>${li('Ink', '1.')}${li('Salt', '2.')}<!--EndFragment--></body></html>`
  assert.deepEqual(documentPaste('One\nIt really rained hard.\nStill.\n1.\tInk\n2.\tSalt', html), {markdown:'# One\n\nIt *really* rained ==hard==.\n\n> *Still.*\n\n1. Ink\n2. Salt', list:false})
  const note = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><p class=MsoNormal>Rain<a style='mso-footnote-id:ftn1' href="#_ftn1" name="_ftnref1"><span class=MsoFootnoteReference>[1]</span></a></p><div style='mso-element:footnote-list'><div style='mso-element:footnote' id=ftn1><p class=MsoFootnoteText><a href="#_ftnref1" name="_ftn1">[1]</a> Truly.</p></div></div></body></html>`
  assert.equal(documentPaste('Rain[1]', note, {before:'Sun[^4]\n\n[^4]: x'})?.markdown, 'Rain[^5]\n\n[^5]: Truly.')
})

test('a damaged style sheet in a web page takes no time, and comments in it are skipped', async () => {
  const started = performance.now()
  for (const junk of ['a'.repeat(2 ** 20), '/*'.repeat(2 ** 19)])
    assert.equal((await open(`<style>${junk}</style><p>Rain.</p>`, 'page.html')).read(false).text.trim(), 'Rain.')
  assert.ok(performance.now() - started < 2000)
  assert.equal((await open('<style>/* .x{} */ @media print{.c1{font-style:italic}} .c2{font-weight:700}</style><p><span class="c1">Salt</span> <span class="c2">ink</span></p>', 'page.html')).read(false).text.trim(), '*Salt* **ink**')
})
