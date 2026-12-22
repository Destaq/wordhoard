import {plainTags, otherTags} from './lexicon/prose.ts'
import {scriptRows} from './script.ts'
import {proseLines, type ChapterProse} from './scenes.ts'

export type Span = [start: number, end: number]
export type Quotations = Map<number,Span[]>

// After an elision like 'em or '89, a plural possessive can look like the
// end of speech, even at the end of a sentence ("at my parents'.").
// A number or a word like "cross" can also open dialogue after a speech tag
// or punctuation, or at the start of the paragraph.
const speechLead=String.raw`(?:^|[.,:!?]|\b(?:${[...plainTags,...otherTags].join('|')}))\s*['‘]`
const elision=String.raw`(?:til|em|tis|twas|bout|fore|tween|neath|twixt|gainst|cept|(?<!${speechLead})(?:\d{2}|cross|round|cause))(?![\p{L}\p{M}\p{N}])`
const smartElision=new RegExp(String.raw`‘(?=${elision}(?:[^‘’]|’(?=\p{L}))*s’(?![\p{L}\p{M}\p{N}]))`,'gium')
const possessive=/s'(?![\p{L}\p{M}\p{N}])/u.source
const singlePart=/(?:[^']|(?<=[\p{L}\p{M}])'(?=\p{L})|(?<=\p{N})'(?=\s?\p{N}))/u.source
// Speech can start with a pause or dash. Skip rock 'n' roll and decades ('90s).
const straightSingle=/(?<![^\s\p{P}])'(?!n')(?=(?:[.…!?\p{Pd}]+\s*)?(?:\p{L}|\p{N}+(?![\p{L}\p{N}])))/u.source+
  `(?!${elision}${singlePart}*${possessive})${singlePart}+`+
  /(?<=[\p{L}\p{M}\p{N}\p{P}])'(?![\p{L}\p{M}\p{N}])/u.source
// A mark after a digit cannot open speech. Inside double quotes it can
// close speech ("at 5"). Skip heights and dimensions, including successive
// inch marks before the closing quote ("Bring a 3" bolt and a 4" nut.").
const quotations=new RegExp([
  /(?<!\p{N})"(?:[^"]|(?<=\p{N}['′] ?\p{N}{1,2})"|(?<=\p{N})"(?=\s*(?:by|x|×)\s*\p{N}|(?:[^"]*\p{N}")*[^"]*[^\s"\p{N}]"))+"/u.source,
  /„[^„“”]+[“”]|“[^“”]+”|«[^«»]+»/.source,
  /(?<![\p{L}\p{M}\p{N}])‘(?:[^’‘]|’(?=[\p{L}\p{M}\p{N}]))+’(?![\p{L}\p{M}\p{N}])/u.source,
  straightSingle,
].join('|'),'giu')

const shortened=/^(?:\d{2}s?|tis|twas|twere|twill|twould|em|til|cause|cos|bout|round|neath|fore|gainst|cept|tween|twixt|cross|n)\b/i

// The editor may choose an opening quote for an omitted century or
// syllable. Retain a paired quotation, including one with contractions.
function smartApostrophes(text: string) {
  if (!text.includes('‘')) return text
  let open=false
  return text.replace(smartElision,' ').replace(/(?<![\p{L}\p{M}\p{N}])‘|’(?![\p{L}\p{M}\p{N}])/gu,(mark,at: number)=>{
    if (mark==='’') { open=false; return mark }
    const tail=text.slice(at+1)
    if (shortened.test(tail) && (open || !/^[^‘]*’(?![\p{L}\p{M}\p{N}])/u.test(tail))) return ' '
    open=true
    return mark
  })
}

// Mask missing letters and short years without shifting offsets. A plural
// possessive inside single quotes can otherwise close the speech early.
function quoteMarks(text: string) {
  if (!/['‘’]/.test(text)) return text
  // Look through contractions and a repeated opener on the next line
  // for a closing mark after the noun ("boys’ school. I can’t…").
  const plural=/(?<=[sS])['’](?=\s+\p{L}(?:[^'‘’\n]|(?<=\p{L})['’](?=\p{L})|\n['‘]?)*['’](?![\p{L}\p{M}\p{N}]))/gu
  let inside=false
  // Ignore internal contractions. A word like 'Round can itself open a
  // quoted sentence, but never when the speaker is already talking.
  const masked=smartApostrophes(text.replace(plural,' ')).replace(/'n'/gi,' n ')
  return masked.replace(/(?<![\p{L}\p{M}\p{N}])'|'(?![\p{L}\p{M}\p{N}])/gu,(mark,at: number)=>{
    const tail=text.slice(at+1)
    if (inside && shortened.test(tail)) return ' '
    inside=!inside && /^\S/.test(tail)
    return mark
  })
}

// A speaker can repeat the opening mark at each paragraph or only use it
// once. Supply it for matching when omitted, keeping offsets in the real line.
function speech(text: string, continued: string) {
  const prefix=continued && !text.trimStart().startsWith(continued)?continued:''
  const line=prefix+text, spans: Span[]=[]
  function opener(gap: string) {
    for (const match of gap.matchAll(/(?<![\p{L}\p{M}\p{N}])(?:["„“«‘]|'(?=\S))/gu))
      if (match[0]!=="'" || !shortened.test(gap.slice(match.index+1))) return match
  }
  let end=0
  for (const match of line.matchAll(quotations)) {
    // A paired quote inside an unfinished speech belongs to that speaker.
    if (opener(line.slice(end,match.index))) break
    end=match.index+match[0].length
    spans.push([Math.max(0,match.index-prefix.length),end-prefix.length])
  }
  const open=opener(line.slice(end))
  if (open) spans.push([Math.max(0,end+open.index-prefix.length),Infinity])
  return {spans,continued:open?.[0] ?? ''}
}

// A script marks dialogue by its place on the page.
export function scriptSpeech(chapter: ChapterProse): Quotations {
  const quotes: Quotations=new Map(), rows=scriptRows(chapter.source.split('\n')), kinds=new Map<number,string>()
  let at=0
  for (const [i,line] of chapter.source.split('\n').entries()) {
    const kind=rows[i]?.kind
    if (kind) kinds.set(at,kind)
    at+=line.length+1
  }
  for (const line of proseLines(chapter)) if (kinds.get(line.from)==='speech') quotes.set(line.index,[[0,line.text.length]])
  return quotes
}

// One map per chapter, keyed by the line's offset in the visible prose.
// An unclosed speech stays out of the narration. Count its words as
// dialogue only once the speaker closes it in this scene.
export function quotationSpans(body: string, chapter?: ChapterProse): Quotations {
  const quotes: Quotations=new Map()
  if (!/["„“«‘']/.test(body)) return quotes
  function scan(from: number, to: number) {
    const lines=quoteMarks(body.slice(from,to))
    const pending: {span: Span, length: number}[]=[]
    let continued=''
    for (const line of lines.matchAll(/[^\r\n]+/g)) {
      const result=speech(line[0],continued)
      const first=result.spans[0], last=result.spans.at(-1)
      if (first && continued && first[1]!==Infinity) {
        for (const {span,length} of pending) span[1]=length
        pending.length=0
      }
      if (last?.[1]===Infinity) pending.push({span:last,length:line[0].length})
      if (first) quotes.set(from+line.index,result.spans)
      continued=result.continued
    }
  }
  let start=0, scene=0
  if (chapter?.breaks.length) for (const line of proseLines(chapter)) {
    if (scene===line.scene) continue
    scan(start,line.index)
    start=line.index
    scene=line.scene
  }
  scan(start,body.length)
  return quotes
}
